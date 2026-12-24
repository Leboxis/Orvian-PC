use orvian_core::api::client::KDriveClient;
use orvian_core::cache::db::CacheDb;
use orvian_core::proxy::MediaProxy;
use orvian_core::subtitles::SubtitleManager;
use orvian_core::thumbs::ThumbCache;
use orvian_core::transfers::TransferManager;
use orvian_core::upscale::Upscaler;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

#[derive(Default)]
struct RefreshEntry {
    inflight: bool,
    last_finished: Option<Instant>,
}

#[derive(Default)]
struct RefreshRegistryInner {
    generation: u64,
    entries: HashMap<String, RefreshEntry>,
}

/// Coordinates background refreshes without changing the API pagination policy.
/// A permit always releases its in-flight marker when dropped.
pub struct FolderRefreshRegistry {
    inner: Mutex<RefreshRegistryInner>,
}

impl Default for FolderRefreshRegistry {
    fn default() -> Self {
        Self {
            inner: Mutex::new(RefreshRegistryInner::default()),
        }
    }
}

pub struct FolderRefreshPermit {
    registry: Arc<FolderRefreshRegistry>,
    key: String,
    generation: u64,
}

impl FolderRefreshRegistry {
    pub fn try_start(
        self: &Arc<Self>,
        key: String,
        ttl: Duration,
        respect_ttl: bool,
    ) -> Option<FolderRefreshPermit> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let generation = inner.generation;
        let entry = inner.entries.entry(key.clone()).or_default();
        if entry.inflight
            || (respect_ttl
                && entry
                    .last_finished
                    .is_some_and(|finished| finished.elapsed() < ttl))
        {
            return None;
        }
        entry.inflight = true;
        Some(FolderRefreshPermit {
            registry: Arc::clone(self),
            key,
            generation,
        })
    }

    pub fn clear(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.generation = inner.generation.wrapping_add(1);
        inner.entries.clear();
    }
}

impl Drop for FolderRefreshPermit {
    fn drop(&mut self) {
        let mut inner = self
            .registry
            .inner
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        // A permit from a previous account must not alter the new session's
        // registry after clear() has invalidated it.
        if inner.generation != self.generation {
            return;
        }
        if let Some(entry) = inner.entries.get_mut(&self.key) {
            entry.inflight = false;
            entry.last_finished = Some(Instant::now());
        }
    }
}

pub struct AppState {
    pub client: Arc<KDriveClient>,
    pub db: Arc<CacheDb>,
    pub thumbs: Arc<ThumbCache>,
    pub proxy: Arc<MediaProxy>,
    pub transfers: Arc<TransferManager>,
    pub upscaler: Arc<Upscaler>,
    pub subtitles: Arc<SubtitleManager>,
    pub local_thumb_sem: Arc<Semaphore>,
    pub folder_refreshes: Arc<FolderRefreshRegistry>,
}

#[cfg(test)]
mod tests {
    use super::FolderRefreshRegistry;
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn refresh_permit_deduplicates_and_enforces_ttl() {
        let registry = Arc::new(FolderRefreshRegistry::default());
        let permit = registry
            .try_start("folder:1:name:asc".into(), Duration::from_secs(60), true)
            .unwrap();
        assert!(registry
            .try_start("folder:1:name:asc".into(), Duration::from_secs(60), true)
            .is_none());
        drop(permit);
        assert!(registry
            .try_start("folder:1:name:asc".into(), Duration::from_secs(60), true)
            .is_none());
        let after_ttl = registry
            .try_start("folder:1:name:asc".into(), Duration::ZERO, true)
            .unwrap();
        drop(after_ttl);
    }

    #[test]
    fn clearing_session_invalidates_old_permits() {
        let registry = Arc::new(FolderRefreshRegistry::default());
        let old = registry
            .try_start("folder:1:name:asc".into(), Duration::ZERO, false)
            .unwrap();
        registry.clear();
        let current = registry
            .try_start("folder:1:name:asc".into(), Duration::ZERO, false)
            .unwrap();
        drop(old);
        assert!(registry
            .try_start("folder:1:name:asc".into(), Duration::ZERO, false)
            .is_none());
        drop(current);
    }
}
