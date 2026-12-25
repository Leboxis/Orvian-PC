use crate::state::AppState;
use orvian_core::error::AppError;
use orvian_core::proxy::VideoMeta;
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Semaphore;

const MAX_BACKGROUND_PROBES_PER_CALL: usize = 40;

fn inflight_probes() -> &'static Mutex<HashSet<u64>> {
    static SET: OnceLock<Mutex<HashSet<u64>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

fn probe_semaphore() -> &'static std::sync::Arc<Semaphore> {
    static SEM: OnceLock<std::sync::Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| std::sync::Arc::new(Semaphore::new(10)))
}

#[derive(Clone, serde::Serialize)]
pub struct VideoMetaUpdate {
    pub file_id: u64,
    pub meta: VideoMeta,
}

#[tauri::command]
pub async fn get_video_metadata(
    app: AppHandle,
    state: State<'_, AppState>,
    file_ids: Vec<u64>,
) -> Result<HashMap<u64, VideoMeta>, AppError> {
    if file_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let cached = state.db.get_video_meta_batch(&file_ids)?;
    let mut to_probe = Vec::new();
    {
        let mut inflight = inflight_probes().lock().unwrap_or_else(|e| e.into_inner());
        for &fid in &file_ids {
            if cached.contains_key(&fid) {
                continue;
            }
            if inflight.insert(fid) {
                to_probe.push(fid);
                if to_probe.len() >= MAX_BACKGROUND_PROBES_PER_CALL {
                    break;
                }
            }
        }
    }

    for fid in to_probe {
        let proxy = state.proxy.clone();
        let db = state.db.clone();
        let app_bg = app.clone();
        let sem = probe_semaphore().clone();
        tokio::spawn(async move {
            struct InflightProbeGuard(u64);
            impl Drop for InflightProbeGuard {
                fn drop(&mut self) {
                    inflight_probes()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&self.0);
                }
            }
            let _guard = InflightProbeGuard(fid);
            let _permit = sem.acquire_owned().await;
            if let Some(meta) = proxy.probe_video_meta(fid).await {
                let _ = db.set_video_meta(fid, &meta);
                let _ = app_bg.emit(
                    "video-meta-updated",
                    VideoMetaUpdate {
                        file_id: fid,
                        meta,
                    },
                );
            }
        });
    }

    Ok(cached)
}

#[tauri::command]
pub async fn save_video_metadata(
    state: State<'_, AppState>,
    file_id: u64,
    duration_secs: Option<f64>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<(), AppError> {
    if duration_secs.is_none() && width.is_none() && height.is_none() {
        return Ok(());
    }
    let existing = state
        .db
        .get_video_meta_batch(&[file_id])
        .ok()
        .and_then(|mut m| m.remove(&file_id));
    let meta = VideoMeta {
        duration_secs: duration_secs.or_else(|| existing.as_ref().and_then(|e| e.duration_secs)),
        width: width.or_else(|| existing.as_ref().and_then(|e| e.width)),
        height: height.or_else(|| existing.as_ref().and_then(|e| e.height)),
    };
    state.db.set_video_meta(file_id, &meta)
}
