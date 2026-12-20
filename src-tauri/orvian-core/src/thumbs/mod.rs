use crate::api::client::KDriveClient;
use crate::error::AppError;
use bytes::Bytes;
use lru::LruCache;
use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::{watch, Semaphore};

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ThumbRequest {
    pub file_id: u64,
    pub width: u32,
    pub height: u32,
    pub hd_image: bool,
    pub trash: bool,
    pub prefetch: bool,
}

/// Parses the `kdrive-thumb` protocol URI. `pre=1` marks an overscan/prefetch
/// request; everything else is for a row the user is looking at.
pub fn parse_thumb_request(uri: &str) -> Option<ThumbRequest> {
    let parsed = url::Url::parse(uri)
        .or_else(|_| url::Url::parse(&format!("http://kdrive-thumb.localhost{uri}")))
        .ok()?;
    let file_id = parsed.path().trim_start_matches('/').parse::<u64>().ok()?;
    let mut request = ThumbRequest {
        file_id,
        width: 400,
        height: 400,
        hd_image: false,
        trash: false,
        prefetch: false,
    };
    for (key, value) in parsed.query_pairs() {
        match key.as_ref() {
            "w" => {
                if let Ok(n) = value.parse::<u32>() {
                    request.width = n.clamp(32, 2048);
                }
            }
            "h" => {
                if let Ok(n) = value.parse::<u32>() {
                    request.height = n.clamp(32, 2048);
                }
            }
            "hd" => request.hd_image = value == "1" || value == "true",
            "trash" => request.trash = value == "1" || value == "true",
            "pre" => request.prefetch = value == "1" || value == "true",
            _ => {}
        }
    }
    Some(request)
}

struct RamCache {
    lru: LruCache<ThumbKey, (Bytes, String)>,
    bytes: usize,
}

impl RamCache {
    fn new() -> Self {
        Self {
            lru: LruCache::new(NonZeroUsize::new(L1_MAX_ENTRIES).unwrap()),
            bytes: 0,
        }
    }

    fn get(&mut self, key: &ThumbKey) -> Option<(Bytes, String)> {
        self.lru.get(key).cloned()
    }

    fn put(&mut self, key: ThumbKey, val: (Bytes, String)) {
        let sz = val.0.len();
        if let Some((_, prev)) = self.lru.push(key, val) {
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

const NEGATIVE_TTL: std::time::Duration = std::time::Duration::from_secs(60);

pub struct ThumbCache {
    disk_dir: PathBuf,
    max_disk_bytes: AtomicU64,
    disk_bytes: Arc<AtomicU64>,
    evicting: Arc<AtomicBool>,
    client: Arc<KDriveClient>,
    ram: Mutex<RamCache>,
    inflight: Mutex<HashMap<(ThumbKey, bool), watch::Sender<bool>>>,
    missing: Mutex<LruCache<ThumbKey, std::time::Instant>>,
    semaphore: Arc<Semaphore>,
    priority_semaphore: Arc<Semaphore>,
}

impl ThumbCache {
    pub fn new(disk_dir: PathBuf, max_disk_bytes: u64, client: Arc<KDriveClient>) -> Self {
        let _ = std::fs::create_dir_all(&disk_dir);
        let disk_bytes = Arc::new(AtomicU64::new(0));
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let scan_dir = disk_dir.clone();
            let scan_bytes = disk_bytes.clone();
            handle.spawn_blocking(move || {
                scan_bytes.store(dir_size(&scan_dir), Ordering::Relaxed);
            });
        }
        Self {
            disk_dir,
            max_disk_bytes: AtomicU64::new(max_disk_bytes),
            disk_bytes,
            evicting: Arc::new(AtomicBool::new(false)),
            client,
            ram: Mutex::new(RamCache::new()),
            inflight: Mutex::new(HashMap::new()),
            missing: Mutex::new(LruCache::new(NonZeroUsize::new(NEGATIVE_ENTRIES).unwrap())),
            // 6 for on-screen rows + 2 for prefetch. Prefetch also lives on its
            // own origin, so its long queue cannot hold the browser connections
            // used by visible thumbnails.
            semaphore: Arc::new(Semaphore::new(2)),
            priority_semaphore: Arc::new(Semaphore::new(6)),
        }
    }

    pub fn recompute_disk_bytes(&self) {
        self.disk_bytes
            .store(dir_size(&self.disk_dir), Ordering::Relaxed);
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
    ) -> Result<(Bytes, String), AppError> {
        self.get_or_fetch_with_mode(file_id, width, height, false)
            .await
    }

    pub async fn get_or_fetch_with_mode(
        &self,
        file_id: u64,
        width: u32,
        height: u32,
        hd_image: bool,
    ) -> Result<(Bytes, String), AppError> {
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
    ) -> Result<(Bytes, String), AppError> {
        self.get_or_fetch_inner(file_id, width, height, hd_image, trash, false)
            .await
    }

    pub async fn get_or_fetch_priority(
        &self,
        file_id: u64,
        width: u32,
        height: u32,
        hd_image: bool,
        trash: bool,
    ) -> Result<(Bytes, String), AppError> {
        self.get_or_fetch_inner(file_id, width, height, hd_image, trash, true)
            .await
    }

    async fn get_or_fetch_inner(
        &self,
        file_id: u64,
        width: u32,
        height: u32,
        hd_image: bool,
        trash: bool,
        priority: bool,
    ) -> Result<(Bytes, String), AppError> {
        let key = ThumbKey {
            file_id,
            width,
            height,
            hd_image,
            trash,
        };

        if let Some(hit) = self.ram.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
            return Ok(hit);
        }

        {
            let mut missing = self.missing.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ts) = missing.get(&key).copied() {
                if ts.elapsed() < NEGATIVE_TTL {
                    return Err(Self::unavailable());
                }
                missing.pop(&key);
            }
        }

        let path = self.disk_path(key);
        if let Ok(raw) = tokio::fs::read(&path).await {
            if raw.is_empty() {
                self.missing
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .put(key, std::time::Instant::now());
                return Err(Self::unavailable());
            }
            let ct = Self::detect_content_type(&raw);
            let bytes = Bytes::from(raw);
            self.ram
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .put(key, (bytes.clone(), ct.clone()));
            return Ok((bytes, ct));
        }

        // In-flight deduplication is per lane: a visible thumb must never wait on
        // an already-queued prefetch for the same file. Duplicate work is bounded
        // to the handful of rows on screen.
        const MAX_LEADER_RETRIES: u8 = 4;
        let mut leader_retries = 0u8;
        let inflight_key = (key, priority);
        loop {
            let existing = {
                let mut map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(tx) = map.get(&inflight_key) {
                    Some(tx.subscribe())
                } else {
                    let (tx, _) = watch::channel(false);
                    map.insert(inflight_key, tx);
                    None
                }
            };

            if let Some(mut rx) = existing {
                let _ = rx.wait_for(|done| *done).await;
                if self.client.token().is_none() {
                    return Err(AppError::AuthRequired);
                }
                if let Some(hit) = self.ram.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
                    return Ok(hit);
                }
                {
                    let mut missing = self.missing.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(ts) = missing.get(&key).copied() {
                        if ts.elapsed() < NEGATIVE_TTL {
                            return Err(Self::unavailable());
                        }
                        missing.pop(&key);
                    }
                }
                if let Ok(raw) = tokio::fs::read(&path).await {
                    if !raw.is_empty() {
                        let ct = Self::detect_content_type(&raw);
                        let bytes = Bytes::from(raw);
                        self.ram
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .put(key, (bytes.clone(), ct.clone()));
                        return Ok((bytes, ct));
                    }
                }
                // Leader was likely cancelled before populating cache or missing; retry fetch.
                if leader_retries < MAX_LEADER_RETRIES {
                    leader_retries += 1;
                    continue;
                }
                return Err(Self::unavailable());
            }
            break;
        }

        // RAII guard ensures cancelled fetches always remove their inflight key and wake waiters.
        struct InflightGuard<'a> {
            inflight: &'a Mutex<HashMap<(ThumbKey, bool), watch::Sender<bool>>>,
            key: (ThumbKey, bool),
        }
        impl Drop for InflightGuard<'_> {
            fn drop(&mut self) {
                if let Some(tx) = self
                    .inflight
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&self.key)
                {
                    let _ = tx.send(true);
                }
            }
        }
        let _guard = InflightGuard {
            inflight: &self.inflight,
            key: inflight_key,
        };

        let semaphore = if priority {
            &self.priority_semaphore
        } else {
            &self.semaphore
        };
        let _permit = semaphore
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
                    self.missing
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .put(key, std::time::Instant::now());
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
                        self.missing
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .put(key, std::time::Instant::now());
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
                    self.missing
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .put(key, std::time::Instant::now());
                    return Err(e);
                }
            }
        };
        let (raw, ct) = fetched;
        let max_dim = width.max(height).clamp(128, 420);
        let (bytes, ct) = tokio::task::spawn_blocking(move || compact_thumbnail(raw, ct, max_dim))
            .await
            .unwrap_or_else(|_| (Bytes::new(), "image/jpeg".to_string()));
        if bytes.is_empty() {
            self.missing
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .put(key, std::time::Instant::now());
            return Err(Self::unavailable());
        }
        let _ = tokio::fs::create_dir_all(&self.disk_dir).await;
        let prev_len = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0);
        static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
        let tmp_path = path.with_extension(format!(
            "tmp.{}",
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        struct TempFileGuard {
            path: PathBuf,
            armed: bool,
        }
        impl Drop for TempFileGuard {
            fn drop(&mut self) {
                if self.armed {
                    let _ = std::fs::remove_file(&self.path);
                }
            }
        }
        let disk_bytes = self.disk_bytes.clone();
        let write_path = path.clone();
        let write_bytes = bytes.clone();
        let renamed = tokio::task::spawn_blocking(move || {
            let mut tmp_guard = TempFileGuard {
                path: tmp_path,
                armed: true,
            };
            std::fs::write(&tmp_guard.path, &write_bytes).ok()?;
            std::fs::rename(&tmp_guard.path, &write_path).ok()?;
            tmp_guard.armed = false;
            let new_len = write_bytes.len() as u64;
            if new_len >= prev_len {
                disk_bytes.fetch_add(new_len - prev_len, Ordering::Relaxed);
            } else {
                sub_disk_bytes_saturating(&disk_bytes, prev_len - new_len);
            }
            Some(())
        })
        .await
        .ok()
        .flatten()
        .is_some();
        if renamed {
            self.schedule_disk_eviction();
        }
        self.ram
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .put(key, (bytes.clone(), ct.clone()));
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
            sub_disk_bytes_saturating(&disk_bytes, freed);
            evicting.store(false, Ordering::Release);
        });
    }

    pub fn clear(&self) -> Result<u64, AppError> {
        self.ram.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.missing.lock().unwrap_or_else(|e| e.into_inner()).clear();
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

    pub async fn get_orientation(&self, file_id: u64, trash: bool) -> Option<&'static str> {
        // Orientation is only requested for rows currently on screen.
        let (bytes, _) = self
            .get_or_fetch_priority(file_id, 400, 400, false, trash)
            .await
            .ok()?;
        let (w, h) = parse_image_dimensions(&bytes)?;
        Some(classify_orientation(w, h))
    }
}

pub fn classify_orientation(w: u32, h: u32) -> &'static str {
    if w == 0 || h == 0 {
        return "square";
    }
    let ratio = w as f64 / h as f64;
    if ratio > 1.08 {
        "landscape"
    } else if ratio < 1.0 / 1.08 {
        "portrait"
    } else {
        "square"
    }
}

/// Re-encodes oversized thumbnails (> max_dim or > 38 KiB) into compact 82%-quality JPEG
/// so WebView2 never decodes multi-megapixel previews into large GPU textures for 200px cards.
fn compact_thumbnail(raw: Vec<u8>, orig_ct: String, max_dim: u32) -> (Bytes, String) {
    if raw.len() <= 38 * 1024 {
        if let Some((w, h)) = parse_image_dimensions(&raw) {
            if w <= max_dim && h <= max_dim {
                return (Bytes::from(raw), orig_ct);
            }
        } else {
            return (Bytes::from(raw), orig_ct);
        }
    }
    let Ok(img) = image::load_from_memory(&raw) else {
        return (Bytes::from(raw), orig_ct);
    };
    let (w, h) = (img.width(), img.height());
    let resized = if w > max_dim || h > max_dim {
        img.resize(max_dim, max_dim, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let mut out = Vec::with_capacity(24 * 1024);
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82);
    if enc.encode_image(&resized.to_rgb8()).is_ok()
        && !out.is_empty()
        && (w > max_dim || h > max_dim || out.len() < raw.len())
    {
        return (Bytes::from(out), "image/jpeg".to_string());
    }
    (Bytes::from(raw), orig_ct)
}

/// Reads pixel dimensions from PNG, JPEG, or WebP headers without full image decoding.
pub fn parse_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // PNG: 8-byte signature + IHDR chunk (width at 16..20, height at 20..24)
    if bytes.len() >= 24 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        return (w > 0 && h > 0).then_some((w, h));
    }
    // WebP: RIFF....WEBP
    if bytes.len() >= 30 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        let chunk = &bytes[12..16];
        if chunk == b"VP8X" && bytes.len() >= 30 {
            let w = 1 + (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
            let h = 1 + (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
            return (w > 0 && h > 0).then_some((w, h));
        }
        if chunk == b"VP8 " && bytes.len() >= 30 {
            let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
            let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
            return (w > 0 && h > 0).then_some((w, h));
        }
        if chunk == b"VP8L" && bytes.len() >= 25 {
            let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
            let w = (bits & 0x3FFF) + 1;
            let h = ((bits >> 14) & 0x3FFF) + 1;
            return (w > 0 && h > 0).then_some((w, h));
        }
    }
    // JPEG: scan SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15 markers
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 4 <= bytes.len() {
            while i < bytes.len() && bytes[i] != 0xFF {
                i += 1;
            }
            while i < bytes.len() && bytes[i] == 0xFF {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            let is_sof = matches!(
                marker,
                0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
            );
            if is_sof && seg_len >= 7 {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                return (w > 0 && h > 0).then_some((w, h));
            }
            i += seg_len;
        }
    }
    None
}

fn sub_disk_bytes_saturating(counter: &AtomicU64, amount: u64) {
    if amount > 0 {
        let _ = counter.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |cur| {
            Some(cur.saturating_sub(amount))
        });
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
    use std::sync::atomic::AtomicUsize;
    use std::time::{Duration, Instant};
    use wiremock::matchers::{method, path, path_regex};
    use wiremock::{Mock, MockServer, Respond, ResponseTemplate};

    #[test]
    fn test_parse_thumb_request_prefetch_and_clamps() {
        let req = parse_thumb_request("/42?w=5000&h=1&hd=1&trash=1&pre=1").unwrap();
        assert_eq!(req.file_id, 42);
        assert_eq!(req.width, 2048);
        assert_eq!(req.height, 32);
        assert!(req.hd_image);
        assert!(req.trash);
        assert!(req.prefetch);

        let plain = parse_thumb_request("http://kdrive-thumb.localhost/7?w=400&h=400").unwrap();
        assert_eq!((plain.file_id, plain.width, plain.height), (7, 400, 400));
        assert!(!plain.prefetch);

        assert!(parse_thumb_request("/not-a-number").is_none());
    }

    #[tokio::test]
    async fn test_priority_thumb_skips_prefetch_backlog() {
        let server = MockServer::start().await;
        let payload = vec![0x89, b'P', b'N', b'G', 9, 9, 9, 9];

        // Two slow prefetch requests fully occupy the normal lane.
        Mock::given(method("GET"))
            .and(path_regex(r"^/2/drive/871043/files/[1-2]/thumbnail$"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(700))
                    .set_body_bytes(payload.clone()),
            )
            .mount(&server)
            .await;

        // The on-screen row answers immediately.
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/99/thumbnail"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(payload.clone()))
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let cache = Arc::new(ThumbCache::new(
            dir.path().to_path_buf(),
            1024 * 1024,
            client,
        ));

        let mut handles = Vec::new();
        for id in 1..=2u64 {
            let c = cache.clone();
            handles.push(tokio::spawn(async move { c.get_or_fetch(id, 400, 400).await }));
        }
        tokio::time::sleep(Duration::from_millis(120)).await;

        let started = Instant::now();
        let result = cache.get_or_fetch_priority(99, 400, 400, false, false).await;
        let elapsed = started.elapsed();
        assert!(result.is_ok());
        assert!(
            elapsed < Duration::from_millis(400),
            "priority thumb waited {elapsed:?} behind the prefetch backlog"
        );

        for handle in handles {
            handle.await.unwrap().unwrap();
        }
    }

    struct SlowFirst(Arc<AtomicUsize>, Vec<u8>);

    impl Respond for SlowFirst {
        fn respond(&self, _request: &wiremock::Request) -> ResponseTemplate {
            if self.0.fetch_add(1, Ordering::SeqCst) == 0 {
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(700))
                    .set_body_bytes(self.1.clone())
            } else {
                ResponseTemplate::new(200).set_body_bytes(self.1.clone())
            }
        }
    }

    #[tokio::test]
    async fn test_priority_thumb_not_deduplicated_against_prefetch() {
        let server = MockServer::start().await;
        let payload = vec![0x89, b'P', b'N', b'G', 5, 5, 5, 5];
        let calls = Arc::new(AtomicUsize::new(0));
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/99/thumbnail"))
            .respond_with(SlowFirst(calls.clone(), payload))
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let cache = Arc::new(ThumbCache::new(
            dir.path().to_path_buf(),
            1024 * 1024,
            client,
        ));

        let prefetch = {
            let c = cache.clone();
            tokio::spawn(async move { c.get_or_fetch_ex(99, 400, 400, false, false).await })
        };
        tokio::time::sleep(Duration::from_millis(100)).await;

        let started = Instant::now();
        let result = cache.get_or_fetch_priority(99, 400, 400, false, false).await;
        let elapsed = started.elapsed();
        assert!(result.is_ok());
        assert!(
            elapsed < Duration::from_millis(400),
            "visible thumb waited {elapsed:?} on the queued prefetch fetch"
        );
        prefetch.await.unwrap().unwrap();
        assert!(calls.load(Ordering::SeqCst) >= 2);
    }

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

    // Bug 2.3: concurrent zeroing (like clear()) between load and fetch_sub in schedule_disk_eviction
    // must never wrap disk_bytes around to ~u64::MAX.
    #[tokio::test]
    async fn test_bug_2_3_disk_bytes_no_underflow_on_concurrent_clear() {
        let server = MockServer::start().await;
        let dir = tempfile::tempdir().unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let cache = Arc::new(ThumbCache::new(dir.path().to_path_buf(), 0, client));

        let file_size = 4096u64;
        let mut underflowed = false;
        for iter in 0..2000u64 {
            let p = dir.path().join(format!("{iter}_400x400.bin"));
            std::fs::write(&p, vec![7u8; file_size as usize]).unwrap();
            cache.disk_bytes.store(file_size, Ordering::Relaxed);

            let db = cache.disk_bytes.clone();
            let stop = Arc::new(AtomicBool::new(false));
            let stop_t = stop.clone();
            let p_check = p.clone();
            let clearer = std::thread::spawn(move || {
                while p_check.exists() && !stop_t.load(Ordering::Relaxed) {
                    std::hint::spin_loop();
                }
                while !stop_t.load(Ordering::Relaxed) {
                    if db
                        .compare_exchange(
                            file_size,
                            0,
                            Ordering::Relaxed,
                            Ordering::Relaxed,
                        )
                        .is_ok()
                    {
                        break;
                    }
                    std::hint::spin_loop();
                }
            });

            cache.schedule_disk_eviction();
            while cache.evicting.load(Ordering::Acquire) {
                std::hint::spin_loop();
            }
            stop.store(true, Ordering::Relaxed);
            clearer.join().unwrap();

            let usage = cache.disk_usage_bytes();
            if usage > file_size {
                underflowed = true;
                assert!(
                    usage <= file_size,
                    "disk_bytes underflowed on iter {iter}: {usage}"
                );
            }
        }
        assert!(!underflowed);
    }

    // Bug 3.4: when the coalesced leader is aborted before populating cache/missing,
    // waiters must retry and fetch instead of returning a bogus 404.
    #[tokio::test]
    async fn test_bug_3_4_waiter_retries_when_leader_cancelled() {
        let server = MockServer::start().await;
        let payload = vec![0x89, b'P', b'N', b'G', 7, 8, 9, 10];
        let calls = Arc::new(AtomicUsize::new(0));
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/77/thumbnail"))
            .respond_with(SlowFirst(calls.clone(), payload.clone()))
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let cache = Arc::new(ThumbCache::new(
            dir.path().to_path_buf(),
            1024 * 1024,
            client,
        ));

        let leader = {
            let c = cache.clone();
            tokio::spawn(async move { c.get_or_fetch(77, 400, 400).await })
        };
        tokio::time::sleep(Duration::from_millis(80)).await;

        let waiter = {
            let c = cache.clone();
            tokio::spawn(async move { c.get_or_fetch(77, 400, 400).await })
        };
        tokio::time::sleep(Duration::from_millis(80)).await;

        leader.abort();
        let _ = leader.await;

        let res = waiter.await.unwrap();
        assert!(
            res.is_ok(),
            "waiter got error instead of retrying after leader cancellation: {res:?}"
        );
        let (bytes, _) = res.unwrap();
        assert_eq!(bytes, payload);
        assert!(calls.load(Ordering::SeqCst) >= 2);
    }

    // Bug 4.5: aborting get_or_fetch mid-write/rename must not leave .tmp.<seq> files on disk.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn test_bug_4_5_no_tmp_file_leak_on_cancel() {
        let server = MockServer::start().await;
        // Non-image payload so compact_thumbnail returns it untouched and disk write creates .tmp.<seq>.
        let payload = vec![0x42u8; 4 * 1024 * 1024];
        Mock::given(method("GET"))
            .and(path_regex(r"^/2/drive/871043/files/\d+/thumbnail$"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(payload))
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let cache = Arc::new(ThumbCache::new(
            dir.path().to_path_buf(),
            512 * 1024 * 1024,
            client,
        ));

        let mut aborted_on_tmp = 0usize;
        for id in 1..=20u64 {
            let c = cache.clone();
            let handle = tokio::spawn(async move { c.get_or_fetch(id, 400, 400).await });
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline && !handle.is_finished() {
                let has_tmp = std::fs::read_dir(dir.path())
                    .map(|rd| {
                        rd.filter_map(|e| e.ok())
                            .any(|e| e.file_name().to_string_lossy().contains(".tmp."))
                    })
                    .unwrap_or(false);
                if has_tmp {
                    handle.abort();
                    aborted_on_tmp += 1;
                    break;
                }
                std::hint::spin_loop();
            }
            let _ = handle.await;
            if aborted_on_tmp >= 3 {
                break;
            }
        }
        // Let any blocking threads finish.
        tokio::time::sleep(Duration::from_millis(300)).await;

        assert!(aborted_on_tmp > 0, "never observed a .tmp. file to abort on");
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp."))
            .collect();
        assert!(
            leftovers.is_empty(),
            "leaked temp files after cancellation: {:?}",
            leftovers.iter().map(|e| e.file_name()).collect::<Vec<_>>()
        );
    }
}
