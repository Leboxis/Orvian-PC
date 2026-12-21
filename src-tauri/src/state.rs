use orvian_core::api::client::KDriveClient;
use orvian_core::cache::db::CacheDb;
use orvian_core::proxy::MediaProxy;
use orvian_core::subtitles::SubtitleManager;
use orvian_core::thumbs::ThumbCache;
use orvian_core::transfers::TransferManager;
use orvian_core::upscale::Upscaler;
use std::sync::Arc;
use tokio::sync::Semaphore;

pub struct AppState {
    pub client: Arc<KDriveClient>,
    pub db: Arc<CacheDb>,
    pub thumbs: Arc<ThumbCache>,
    pub proxy: Arc<MediaProxy>,
    pub transfers: Arc<TransferManager>,
    pub upscaler: Arc<Upscaler>,
    pub subtitles: Arc<SubtitleManager>,
    pub local_thumb_sem: Arc<Semaphore>,
}
