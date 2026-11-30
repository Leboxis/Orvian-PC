use orvian_core::api::client::KDriveClient;
use orvian_core::cache::db::CacheDb;
use orvian_core::mpv::MpvManager;
use orvian_core::proxy::MediaProxy;
use orvian_core::thumbs::ThumbCache;
use orvian_core::transfers::TransferManager;
use std::sync::Arc;

pub struct AppState {
    pub client: Arc<KDriveClient>,
    pub db: Arc<CacheDb>,
    pub thumbs: Arc<ThumbCache>,
    pub proxy: Arc<MediaProxy>,
    pub transfers: Arc<TransferManager>,
    pub mpv: Arc<MpvManager>,
}
