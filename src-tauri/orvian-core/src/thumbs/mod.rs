use crate::api::client::KDriveClient;
use crate::error::AppError;
use lru::LruCache;
use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::{Notify, Semaphore};

const L1_MAX_BYTES: usize = 64 * 1024 * 1024;
const L1_MAX_ENTRIES: usize = 2048;
const NEGATIVE_ENTRIES: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct ThumbKey {
    file_id: u64,
    width: u32,
    height: u32,
    hd_image: bool,
    trash: bool,
}

struct RamCache {
    lru: LruCache<ThumbKey, (Vec<u8>, String)>,
    bytes: usize,
}

impl RamCache {
    fn new() -> Self {
        Self {
            lru: LruCache::new(NonZeroUsize::new(L1_MAX_ENTRIES).unwrap()),
            bytes: 0,
        }
    }

    fn get(&mut self, key: &ThumbKey) -> Option<(Vec<u8>, String)> {
        self.lru.get(key).cloned()
    }

    fn put(&mut self, key: ThumbKey, val: (Vec<u8>, String)) {
        let sz = val.0.len();
        if let Some(prev) = self.lru.put(key, val) {
            self.bytes = self.bytes.saturating_sub(prev.0.len());
        }
        self.bytes += sz;
        while self.bytes > L1_MAX_BYTES {
            if let Some((_, evicted)) = self.lru.pop_lru() {
                self.bytes = self.bytes.saturating_sub(evicted.0.len());
            } else {
                break;
            }
        }
    }

    fn clear(&mut self) {
        self.lru.clear();
        self.bytes = 0;
    }
}

pub struct ThumbCache {
    disk_dir: PathBuf,
    max_disk_bytes: AtomicU64,
    disk_bytes: Arc<AtomicU64>,
    evicting: Arc<AtomicBool>,
    client: Arc<KDriveClient>,
    ram: Mutex<RamCache>,
    inflight: Mutex<HashMap<ThumbKey, Arc<Notify>>>,
    missing: Mutex<LruCache<ThumbKey, ()>>,
    semaphore: Arc<Semaphore>,
}

impl ThumbCache {
    pub fn new(disk_dir: PathBuf, max_disk_bytes: u64, client: Arc<KDriveClient>) -> Self {
        let _ = std::fs::create_dir_all(&disk_dir);
        let initial_bytes = dir_size(&disk_dir);
        Self {
            disk_dir,
            max_disk_bytes: AtomicU64::new(max_disk_bytes),
            disk_bytes: Arc::new(AtomicU64::new(initial_bytes)),
            evicting: Arc::new(AtomicBool::new(false)),
            client,
            ram: Mutex::new(RamCache::new()),
            inflight: Mutex::new(HashMap::new()),
            missing: Mutex::new(LruCache::new(NonZeroUsize::new(NEGATIVE_ENTRIES).unwrap())),
            semaphore: Arc::new(Semaphore::new(6)),
        }
    }

    fn disk_path(&self, key: ThumbKey) -> PathBuf {
        let suffix = match (key.hd_image, key.trash) {
            (_, true) => "_trash",
            (true, false) => "_hd",
            (false, false) => "",
        };
        self.disk_dir.join(format!(
            "{}_{}x{}{}.bin",
            key.file_id, key.width, key.height, suffix
        ))
    }

    fn detect_content_type(bytes: &[u8]) -> String {
        if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
            "image/png".into()
        } else if bytes.starts_with(b"RIFF") && bytes.len() > 12 && &bytes[8..12] == b"WEBP" {
            "image/webp".into()
        } else {
            "image/jpeg".into()
        }
    }

    pub async fn get_or_fetch(
        &self,
        file_id: u64,
        width: u32,
        height: u32,
    ) -> Result<(Vec<u8>, String), AppError> {
        self.get_or_fetch_with_mode(file_id, width, height, false)
            .await
    }

    pub async fn get_or_fetch_with_mode(
        &self,
        file_id: u64,
        width: u32,
        height: u32,
        hd_image: bool,
    ) -> Result<(Vec<u8>, String), AppError> {
        self.get_or_fetch_ex(file_id, width, height, hd_image, false)
            .await
    }

    pub async fn get_or_fetch_ex(
        &self,
        file_id: u64,
        width: u32,
        height: u32,
        hd_image: bool,
        trash: bool,
    ) -> Result<(Vec<u8>, String), AppError> {
        let key = ThumbKey {
            file_id,
            width,
            height,
            hd_image,
            trash,
        };

        if let Some(hit) = self.ram.lock().unwrap().get(&key) {
            return Ok(hit);
        }

        if self.missing.lock().unwrap().get(&key).is_some() {
            return Err(Self::unavailable());
        }

        let path = self.disk_path(key);
        if let Ok(bytes) = tokio::fs::read(&path).await {
            if bytes.is_empty() {
                self.missing.lock().unwrap().put(key, ());
                return Err(Self::unavailable());
            }
            let ct = Self::detect_content_type(&bytes);
            self.ram.lock().unwrap().put(key, (bytes.clone(), ct.clone()));
            return Ok((bytes, ct));
        }

        // In-flight deduplication so concurrent grid cards share one upstream fetch.
        loop {
            let existing = {
                let mut map = self.inflight.lock().unwrap();
                if let Some(n) = map.get(&key) {
                    Some(n.clone())
                } else {
                    map.insert(key, Arc::new(Notify::new()));
                    None
                }
            };

            if let Some(notify) = existing {
                notify.notified().await;
                if let Some(hit) = self.ram.lock().unwrap().get(&key) {
                    return Ok(hit);
                }
                if let Ok(bytes) = tokio::fs::read(&path).await {
                    let ct = Self::detect_content_type(&bytes);
                    self.ram.lock().unwrap().put(key, (bytes.clone(), ct.clone()));
                    return Ok((bytes, ct));
                }
                continue;
            }
            break;
        }

        // RAII guard ensures cancelled fetches always remove their inflight key and wake waiters.
        struct InflightGuard<'a> {
            inflight: &'a Mutex<HashMap<ThumbKey, Arc<Notify>>>,
            key: ThumbKey,
        }
        impl Drop for InflightGuard<'_> {
            fn drop(&mut self) {
                if let Some(notify) = self.inflight.lock().unwrap().remove(&self.key) {
                    notify.notify_waiters();
                }
            }
        }
        let _guard = InflightGuard {
            inflight: &self.inflight,
            key,
        };

        let _permit = self
            .semaphore
            .acquire()
            .await
            .map_err(|e| AppError::Network(e.to_string()))?;
        let fetched = if trash {
            match self
                .client
                .fetch_trash_thumbnail(file_id, width.min(400), height.min(400))
                .await
            {
                Ok(v) => v,
                Err(AppError::AuthRequired) => return Err(AppError::AuthRequired),
                Err(e) => {
                    self.missing.lock().unwrap().put(key, ());
                    return Err(e);
                }
            }
        } else if hd_image {
            match self
                .client
                .fetch_hd_preview_image(file_id, width.max(400), height.max(400), 85)
                .await
            {
                Ok(v) => v,
                Err(AppError::AuthRequired) => return Err(AppError::AuthRequired),
                Err(_) => match self.client.fetch_thumbnail(file_id, 400, 400).await {
                    Ok(v) => v,
                    Err(AppError::AuthRequired) => return Err(AppError::AuthRequired),
                    Err(e) => {
                        self.missing.lock().unwrap().put(key, ());
                        return Err(e);
                    }
                },
            }
        } else {
            match self
                .client
                .fetch_thumbnail(file_id, width.min(400), height.min(400))
                .await
            {
                Ok(v) => v,
                Err(AppError::AuthRequired) => return Err(AppError::AuthRequired),
                Err(e) => {
                    self.missing.lock().unwrap().put(key, ());
                    return Err(e);
                }
            }
        };
        let (bytes, ct) = fetched;
        let _ = tokio::fs::create_dir_all(&self.disk_dir).await;
        if tokio::fs::write(&path, &bytes).await.is_ok() {
            self.disk_bytes
                .fetch_add(bytes.len() as u64, Ordering::Relaxed);
            self.schedule_disk_eviction();
        }
        self.ram.lock().unwrap().put(key, (bytes.clone(), ct.clone()));
        Ok((bytes, ct))
    }

    fn unavailable() -> AppError {
        AppError::Api {
            code: "thumbnail_unavailable".into(),
            description: "No thumbnail available for this file".into(),
            status: 404,
        }
    }

    /// Evicts the oldest on-disk thumbnails once the tracked byte total exceeds the cap.
    /// Runs on a blocking thread and never blocks thumbnail serving; concurrent calls coalesce.
    pub fn schedule_disk_eviction(&self) {
        let cap = self.max_disk_bytes.load(Ordering::Relaxed);
        if self.disk_bytes.load(Ordering::Relaxed) <= cap {
            return;
        }
        if self.evicting.swap(true, Ordering::AcqRel) {
            return;
        }
        let dir = self.disk_dir.clone();
        let disk_bytes = self.disk_bytes.clone();
        let evicting = self.evicting.clone();
        tokio::task::spawn_blocking(move || {
            let freed = evict_disk_entries(&dir, cap);
            if freed > 0 {
                let current = disk_bytes.load(Ordering::Relaxed);
                disk_bytes.fetch_sub(freed.min(current), Ordering::Relaxed);
            }
            evicting.store(false, Ordering::Release);
        });
    }

    pub fn clear(&self) -> Result<u64, AppError> {
        self.ram.lock().unwrap().clear();
        self.missing.lock().unwrap().clear();
        let mut freed = 0u64;
        if let Ok(entries) = std::fs::read_dir(&self.disk_dir) {
            for e in entries.flatten() {
                if let Ok(meta) = e.metadata() {
                    if meta.is_file() && std::fs::remove_file(e.path()).is_ok() {
                        freed += meta.len();
                    }
                }
            }
        }
        self.disk_bytes.store(0, Ordering::Relaxed);
        Ok(freed)
    }

    pub fn disk_usage_bytes(&self) -> u64 {
        self.disk_bytes.load(Ordering::Relaxed)
    }

    pub fn set_max_disk_bytes(&self, bytes: u64) {
        self.max_disk_bytes.store(bytes, Ordering::Relaxed);
        self.schedule_disk_eviction();
    }
}

fn dir_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

/// Deletes oldest-first entries until `total <= cap`. Returns the number of freed bytes.
fn evict_disk_entries(dir: &Path, cap: u64) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut files: Vec<(PathBuf, u64, std::time::SystemTime)> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
            Some((e.path(), meta.len(), mtime))
        })
        .collect();

    let total: u64 = files.iter().map(|f| f.1).sum();
    if total <= cap {
        return 0;
    }
    let mut remaining = total;
    files.sort_by_key(|f| f.2);
    for (p, sz, _) in files {
        if remaining <= cap {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            remaining = remaining.saturating_sub(sz);
        }
    }
    total.saturating_sub(remaining)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn test_thumb_l1_l2_cache_and_dedup() {
        let server = MockServer::start().await;
        let payload = vec![0x89, b'P', b'N', b'G', 1, 2, 3, 4];
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/42/thumbnail"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("content-type", "image/png")
                    .set_body_bytes(payload.clone()),
            )
            .expect(1)
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let cache = Arc::new(ThumbCache::new(
            dir.path().to_path_buf(),
            1024 * 1024,
            client.clone(),
        ));

        let mut handles = Vec::new();
        for _ in 0..4 {
            let c = cache.clone();
            handles.push(tokio::spawn(async move { c.get_or_fetch(42, 360, 240).await }));
        }
        for h in handles {
            let (bytes, ct) = h.await.unwrap().unwrap();
            assert_eq!(bytes, payload);
            assert_eq!(ct, "image/png");
        }

        let cold_cache = ThumbCache::new(dir.path().to_path_buf(), 1024 * 1024, client);
        let (bytes, _) = cold_cache.get_or_fetch(42, 360, 240).await.unwrap();
        assert_eq!(bytes, payload);
    }

    #[tokio::test]
    async fn test_thumb_disk_eviction_respects_cap() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/1/thumbnail"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![1u8; 70]))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/2/thumbnail"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![2u8; 70]))
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let cache = ThumbCache::new(dir.path().to_path_buf(), 100, client);
        cache.get_or_fetch(1, 200, 120).await.unwrap();
        cache.get_or_fetch(2, 200, 120).await.unwrap();
        for _ in 0..100 {
            if dir_size(dir.path()) <= 100 && cache.disk_usage_bytes() <= 100 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(dir_size(dir.path()) <= 100);
        assert!(cache.disk_usage_bytes() <= 100);
    }
}
