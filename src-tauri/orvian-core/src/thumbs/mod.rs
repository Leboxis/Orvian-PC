use crate::api::client::KDriveClient;
use crate::error::AppError;
use lru::LruCache;
use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::{Notify, Semaphore};

const L1_MAX_BYTES: usize = 64 * 1024 * 1024;
const L1_MAX_ENTRIES: usize = 2048;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct ThumbKey {
    file_id: u64,
    width: u32,
    height: u32,
    hd_image: bool,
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
    client: Arc<KDriveClient>,
    ram: Mutex<RamCache>,
    inflight: Mutex<HashMap<ThumbKey, Arc<Notify>>>,
    semaphore: Arc<Semaphore>,
}

impl ThumbCache {
    pub fn new(disk_dir: PathBuf, max_disk_bytes: u64, client: Arc<KDriveClient>) -> Self {
        let _ = std::fs::create_dir_all(&disk_dir);
        Self {
            disk_dir,
            max_disk_bytes: AtomicU64::new(max_disk_bytes),
            client,
            ram: Mutex::new(RamCache::new()),
            inflight: Mutex::new(HashMap::new()),
            semaphore: Arc::new(Semaphore::new(6)),
        }
    }

    fn disk_path(&self, key: ThumbKey) -> PathBuf {
        let suffix = if key.hd_image { "_hd" } else { "" };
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
        let key = ThumbKey {
            file_id,
            width,
            height,
            hd_image,
        };

        if let Some(hit) = self.ram.lock().unwrap().get(&key) {
            return Ok(hit);
        }

        let path = self.disk_path(key);
        if let Ok(bytes) = tokio::fs::read(&path).await {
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
        let (bytes, ct) = if hd_image {
            match self
                .client
                .fetch_hd_preview_image(file_id, width.max(800), height.max(800), 100)
                .await
            {
                Ok(v) => v,
                Err(AppError::AuthRequired) => return Err(AppError::AuthRequired),
                Err(_) => self.client.fetch_thumbnail(file_id, 400, 400).await?,
            }
        } else {
            self.client
                .fetch_thumbnail(file_id, width.min(400), height.min(400))
                .await?
        };
        let _ = tokio::fs::create_dir_all(&self.disk_dir).await;
        let _ = tokio::fs::write(&path, &bytes).await;
        self.evict_disk_if_needed();
        self.ram.lock().unwrap().put(key, (bytes.clone(), ct.clone()));
        Ok((bytes, ct))
    }

    fn evict_disk_if_needed(&self) {
        let cap = self.max_disk_bytes.load(Ordering::Relaxed);
        let Ok(entries) = std::fs::read_dir(&self.disk_dir) else {
            return;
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

        let mut total: u64 = files.iter().map(|f| f.1).sum();
        if total <= cap {
            return;
        }
        files.sort_by_key(|f| f.2);
        for (p, sz, _) in files {
            if total <= cap {
                break;
            }
            if std::fs::remove_file(&p).is_ok() {
                total = total.saturating_sub(sz);
            }
        }
    }

    pub fn clear(&self) -> Result<u64, AppError> {
        self.ram.lock().unwrap().clear();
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
        Ok(freed)
    }

    pub fn disk_usage_bytes(&self) -> u64 {
        std::fs::read_dir(&self.disk_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| e.metadata().ok())
            .filter(|m| m.is_file())
            .map(|m| m.len())
            .sum()
    }

    pub fn set_max_disk_bytes(&self, bytes: u64) {
        self.max_disk_bytes.store(bytes, Ordering::Relaxed);
        self.evict_disk_if_needed();
    }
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
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        cache.get_or_fetch(2, 200, 120).await.unwrap();
        assert!(cache.disk_usage_bytes() <= 100);
    }
}
