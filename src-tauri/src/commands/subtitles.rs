use crate::state::AppState;
use orvian_core::error::AppError;
use orvian_core::subtitles::SubtitleInfo;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub async fn get_subtitle_status(
    state: State<'_, AppState>,
    file_id: u64,
) -> Result<Option<SubtitleInfo>, AppError> {
    if state.client.token().is_none() {
        return Err(AppError::AuthRequired);
    }
    Ok(state.subtitles.get_cached_info(file_id, &state.proxy))
}

#[tauri::command]
pub async fn get_subtitle_vtt(
    state: State<'_, AppState>,
    file_id: u64,
) -> Result<Option<String>, AppError> {
    if state.client.token().is_none() {
        return Err(AppError::AuthRequired);
    }
    Ok(state.subtitles.get_cached_vtt(file_id))
}

#[tauri::command]
pub async fn start_subtitle_generation(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    file_name: String,
) -> Result<Option<SubtitleInfo>, AppError> {
    if state.client.token().is_none() {
        let _ = app.emit("auth-required", ());
        return Err(AppError::AuthRequired);
    }
    if let Some(cached) = state.subtitles.get_cached_info(file_id, &state.proxy) {
        return Ok(Some(cached));
    }
    let Some(cancel) = state.subtitles.try_begin(file_id) else {
        return Ok(None);
    };

    let subtitles = state.subtitles.clone();
    let proxy = state.proxy.clone();
    let app_bg = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = subtitles
            .run_job(file_id, file_name, proxy, cancel, move |ev| {
                let _ = app_bg.emit("subtitle-job-progress", ev);
            })
            .await;
    });
    Ok(None)
}

#[tauri::command]
pub async fn cancel_subtitle_job(
    state: State<'_, AppState>,
    file_id: u64,
) -> Result<bool, AppError> {
    Ok(state.subtitles.cancel(file_id))
}
