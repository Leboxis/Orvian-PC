use crate::state::AppState;
use orvian_core::api::models::{Category, DriveInfo, FileItem, PagedFiles, UserProfile};
use orvian_core::auth;
use orvian_core::cache::db::{PinnedSpace, UserPreferences};
use orvian_core::error::AppError;
use orvian_core::transfers::TransferEvent;
use orvian_core::DRIVE_ID;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Semaphore;

const TEXT_PREVIEW_MAX_BYTES: u64 = 2 * 1024 * 1024;

fn handle_auth_err<T>(app: &AppHandle, res: Result<T, AppError>) -> Result<T, AppError> {
    if let Err(AppError::AuthRequired) = &res {
        let _ = app.emit("auth-required", ());
    }
    res
}

#[derive(Serialize)]
pub struct AuthStatus {
    pub authenticated: bool,
    pub drive_id: u64,
}

#[derive(Serialize)]
pub struct CacheStats {
    pub disk_bytes: u64,
    pub limit_mb: u64,
}

#[derive(Serialize)]
pub struct QuickLookInfo {
    pub preview_url: String,
    pub media_url: String,
    pub transcode_url: String,
}

#[derive(Serialize)]
pub struct TextPreviewResult {
    pub too_large: bool,
    pub size: u64,
    pub content: Option<String>,
}

#[derive(Serialize)]
pub struct BulkResult {
    pub succeeded: Vec<u64>,
    pub failed: Vec<(u64, String)>,
}

#[tauri::command]
pub async fn auth_status(state: State<'_, AppState>) -> Result<AuthStatus, AppError> {
    Ok(AuthStatus {
        authenticated: state.client.token().is_some(),
        drive_id: DRIVE_ID,
    })
}

#[tauri::command]
pub async fn auth_save_token(
    state: State<'_, AppState>,
    token: String,
) -> Result<(UserProfile, DriveInfo), AppError> {
    let trimmed = token.trim().to_string();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("Le token ne peut pas être vide.".into()));
    }
    state.client.set_token(Some(trimmed.clone()));
    let profile = match state.client.get_profile().await {
        Ok(p) => p,
        Err(e) => {
            state.client.set_token(auth::get_token().ok().flatten());
            return Err(e);
        }
    };
    let drive = match state.client.get_drive_info().await {
        Ok(d) => d,
        Err(e) => {
            state.client.set_token(auth::get_token().ok().flatten());
            return Err(e);
        }
    };
    auth::set_token(&trimmed)?;
    Ok((profile, drive))
}

#[tauri::command]
pub async fn auth_clear_token(state: State<'_, AppState>) -> Result<(), AppError> {
    auth::delete_token()?;
    state.client.set_token(None);
    Ok(())
}

#[tauri::command]
pub async fn get_profile(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UserProfile, AppError> {
    handle_auth_err(&app, state.client.get_profile().await)
}

#[tauri::command]
pub async fn get_drive_info(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DriveInfo, AppError> {
    handle_auth_err(&app, state.client.get_drive_info().await)
}

async fn fetch_all_directory_pages(
    client: &orvian_core::api::client::KDriveClient,
    dir_id: u64,
    order_by: &str,
    order_dir: &str,
) -> Result<PagedFiles, AppError> {
    let mut all = Vec::new();
    let mut cursor: Option<String> = None;
    let mut has_more = false;
    for _ in 0..5 {
        let page = client
            .list_directory(dir_id, cursor.as_deref(), 200, order_by, order_dir)
            .await?;
        all.extend(page.files);
        cursor = page.cursor;
        has_more = page.has_more;
        if !has_more || cursor.is_none() {
            break;
        }
    }
    Ok(PagedFiles {
        files: all,
        cursor,
        has_more,
    })
}

#[tauri::command]
pub async fn list_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    dir_id: u64,
    order_by: String,
    order_dir: String,
    force_refresh: bool,
) -> Result<PagedFiles, AppError> {
    let desc = order_dir.eq_ignore_ascii_case("desc");
    if !force_refresh {
        let cached = state.db.get_directory_files(dir_id, &order_by, desc)?;
        if !cached.is_empty() {
            let client = state.client.clone();
            let db = state.db.clone();
            let app_bg = app.clone();
            let ob = order_by.clone();
            let od = order_dir.clone();
            let cached_snapshot = cached.clone();
            tokio::spawn(async move {
                match fetch_all_directory_pages(&client, dir_id, &ob, &od).await {
                    Ok(fresh) => {
                        let _ = db.upsert_directory_files(dir_id, &fresh.files, !fresh.has_more);
                        if fresh.files != cached_snapshot {
                            let _ = app_bg.emit("folder-updated", dir_id);
                        }
                    }
                    Err(AppError::AuthRequired) => {
                        let _ = app_bg.emit("auth-required", ());
                    }
                    Err(_) => {}
                }
            });
            return Ok(PagedFiles {
                files: cached,
                cursor: None,
                has_more: false,
            });
        }
    }

    let fresh = handle_auth_err(
        &app,
        fetch_all_directory_pages(&state.client, dir_id, &order_by, &order_dir).await,
    )?;
    state
        .db
        .upsert_directory_files(dir_id, &fresh.files, !fresh.has_more)?;
    Ok(fresh)
}

#[tauri::command]
pub async fn list_special_view(
    app: AppHandle,
    state: State<'_, AppState>,
    view: String,
    category_id: Option<u64>,
    cursor: Option<String>,
    limit: Option<u32>,
) -> Result<PagedFiles, AppError> {
    let res = match view.as_str() {
        "recents" => state
            .client
            .list_recent_files(cursor.as_deref(), limit.unwrap_or(24))
            .await,
        "favorites" => state
            .client
            .list_special("files/favorites", cursor.as_deref(), limit.unwrap_or(200))
            .await,
        "trash" => state
            .client
            .list_special("trash", cursor.as_deref(), limit.unwrap_or(200))
            .await,
        "category" => {
            let cid = category_id
                .ok_or_else(|| AppError::InvalidInput("category_id requis".into()))?;
            state
                .client
                .list_category_files(cid, cursor.as_deref(), limit.unwrap_or(200))
                .await
        }
        _ => return Err(AppError::InvalidInput(format!("Vue inconnue: {view}"))),
    };
    handle_auth_err(&app, res)
}

#[tauri::command]
pub async fn search_files(
    app: AppHandle,
    state: State<'_, AppState>,
    query: String,
    scope: Option<String>,
) -> Result<PagedFiles, AppError> {
    handle_auth_err(
        &app,
        state
            .client
            .search_files(&query, scope.as_deref(), None, 100)
            .await,
    )
}

#[tauri::command]
pub async fn list_categories(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<Category>, AppError> {
    let cats = handle_auth_err(&app, state.client.list_categories().await)?;
    let _ = state.db.upsert_categories(&cats);
    Ok(cats)
}

#[tauri::command]
pub async fn get_quicklook_info(
    state: State<'_, AppState>,
    file_id: u64,
) -> Result<QuickLookInfo, AppError> {
    Ok(QuickLookInfo {
        preview_url: state.proxy.url_for_file(file_id, "preview"),
        media_url: state.proxy.url_for_file(file_id, "download"),
        transcode_url: state.proxy.url_for_file(file_id, "transcode"),
    })
}

#[tauri::command]
pub async fn read_text_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    size: u64,
) -> Result<TextPreviewResult, AppError> {
    if size > TEXT_PREVIEW_MAX_BYTES {
        return Ok(TextPreviewResult {
            too_large: true,
            size,
            content: None,
        });
    }
    let (too_large, actual_size, content) = handle_auth_err(
        &app,
        state
            .client
            .read_text_preview(file_id, TEXT_PREVIEW_MAX_BYTES)
            .await,
    )?;
    Ok(TextPreviewResult {
        too_large,
        size: actual_size,
        content,
    })
}

#[tauri::command]
pub async fn create_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    parent_id: u64,
    name: String,
) -> Result<FileItem, AppError> {
    let item = handle_auth_err(&app, state.client.create_directory(parent_id, &name).await)?;
    let _ = state.db.upsert_directory_files(parent_id, &[item.clone()], false);
    Ok(item)
}

#[tauri::command]
pub async fn rename_item(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    name: String,
) -> Result<(), AppError> {
    handle_auth_err(&app, state.client.rename_file(file_id, &name).await)?;
    Ok(())
}

#[tauri::command]
pub async fn move_items(
    app: AppHandle,
    state: State<'_, AppState>,
    file_ids: Vec<u64>,
    dest_dir_id: u64,
) -> Result<BulkResult, AppError> {
    let raw_conflict = state.db.get_preferences()?.conflict_policy;
    let conflict = if raw_conflict == "error" {
        "error".to_string()
    } else {
        "rename".to_string()
    };
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();
    for id in file_ids {
        let client = state.client.clone();
        let sem = sem.clone();
        let c = conflict.clone();
        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.unwrap();
            (id, client.move_file(id, dest_dir_id, &c).await)
        }));
    }
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    for h in handles {
        let (id, res) = h.await.map_err(|e| AppError::Network(e.to_string()))?;
        match res {
            Ok(_) => succeeded.push(id),
            Err(AppError::AuthRequired) => {
                let _ = app.emit("auth-required", ());
                return Err(AppError::AuthRequired);
            }
            Err(e) => failed.push((id, e.to_string())),
        }
    }
    let _ = state.db.remove_files(&succeeded);
    Ok(BulkResult { succeeded, failed })
}

#[tauri::command]
pub async fn copy_items(
    app: AppHandle,
    state: State<'_, AppState>,
    file_ids: Vec<u64>,
    dest_dir_id: u64,
) -> Result<BulkResult, AppError> {
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();
    for id in file_ids {
        let client = state.client.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.unwrap();
            (id, client.copy_file(id, dest_dir_id).await)
        }));
    }
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    for h in handles {
        let (id, res) = h.await.map_err(|e| AppError::Network(e.to_string()))?;
        match res {
            Ok(_) => succeeded.push(id),
            Err(AppError::AuthRequired) => {
                let _ = app.emit("auth-required", ());
                return Err(AppError::AuthRequired);
            }
            Err(e) => failed.push((id, e.to_string())),
        }
    }
    Ok(BulkResult { succeeded, failed })
}

#[tauri::command]
pub async fn duplicate_item(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    name: Option<String>,
) -> Result<FileItem, AppError> {
    handle_auth_err(
        &app,
        state.client.duplicate_file(file_id, name.as_deref()).await,
    )
}

#[tauri::command]
pub async fn trash_items(
    app: AppHandle,
    state: State<'_, AppState>,
    file_ids: Vec<u64>,
) -> Result<BulkResult, AppError> {
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();
    for id in file_ids {
        let client = state.client.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.unwrap();
            (id, client.trash_file(id).await)
        }));
    }
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    for h in handles {
        let (id, res) = h.await.map_err(|e| AppError::Network(e.to_string()))?;
        match res {
            Ok(_) => succeeded.push(id),
            Err(AppError::AuthRequired) => {
                let _ = app.emit("auth-required", ());
                return Err(AppError::AuthRequired);
            }
            Err(e) => failed.push((id, e.to_string())),
        }
    }
    let _ = state.db.remove_files(&succeeded);
    Ok(BulkResult { succeeded, failed })
}

#[tauri::command]
pub async fn restore_trash_items(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<(u64, u64)>,
) -> Result<BulkResult, AppError> {
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();
    for (id, dest_dir_id) in items {
        let client = state.client.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.unwrap();
            (id, client.restore_trashed_file(id, dest_dir_id).await)
        }));
    }
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    for h in handles {
        let (id, res) = h.await.map_err(|e| AppError::Network(e.to_string()))?;
        match res {
            Ok(_) => succeeded.push(id),
            Err(AppError::AuthRequired) => {
                let _ = app.emit("auth-required", ());
                return Err(AppError::AuthRequired);
            }
            Err(e) => failed.push((id, e.to_string())),
        }
    }
    Ok(BulkResult { succeeded, failed })
}

#[tauri::command]
pub async fn permanently_delete_trash_items(
    app: AppHandle,
    state: State<'_, AppState>,
    file_ids: Vec<u64>,
) -> Result<BulkResult, AppError> {
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();
    for id in file_ids {
        let client = state.client.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.unwrap();
            (id, client.permanently_delete_trashed_file(id).await)
        }));
    }
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    for h in handles {
        let (id, res) = h.await.map_err(|e| AppError::Network(e.to_string()))?;
        match res {
            Ok(_) => succeeded.push(id),
            Err(AppError::AuthRequired) => {
                let _ = app.emit("auth-required", ());
                return Err(AppError::AuthRequired);
            }
            Err(e) => failed.push((id, e.to_string())),
        }
    }
    let _ = state.db.remove_files(&succeeded);
    Ok(BulkResult { succeeded, failed })
}

#[tauri::command]
pub async fn toggle_favorite(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    favorite: bool,
) -> Result<(), AppError> {
    handle_auth_err(&app, state.client.set_favorite(file_id, favorite).await)?;
    let _ = state.db.update_file_favorite(file_id, favorite);
    Ok(())
}

#[tauri::command]
pub async fn set_item_category(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    category_id: u64,
    assign: bool,
) -> Result<(), AppError> {
    handle_auth_err(
        &app,
        state
            .client
            .set_file_category(file_id, category_id, assign)
            .await,
    )?;
    let _ = state.db.update_file_category(file_id, category_id, assign);
    Ok(())
}

#[tauri::command]
pub async fn upload_local_paths(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    paths: Vec<String>,
    dest_dir_id: u64,
    on_event: Channel<TransferEvent>,
) -> Result<(), AppError> {
    let conflict = state.db.get_preferences()?.conflict_policy;
    let pb: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    handle_auth_err(
        &app,
        state
            .transfers
            .upload_paths(transfer_id, pb, dest_dir_id, conflict, move |ev| {
                let _ = on_event.send(ev);
            })
            .await,
    )
}

fn resolve_download_dir(app: &AppHandle, state: &AppState) -> PathBuf {
    if let Ok(prefs) = state.db.get_preferences() {
        if !prefs.download_dir.trim().is_empty() {
            return PathBuf::from(prefs.download_dir);
        }
    }
    app.path()
        .download_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("Orvian"))
}

#[tauri::command]
pub async fn download_items(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    items: Vec<(u64, String, bool)>,
    on_event: Channel<TransferEvent>,
) -> Result<String, AppError> {
    let dest = resolve_download_dir(&app, &state);
    let saved = handle_auth_err(
        &app,
        state
            .transfers
            .download_items(transfer_id, items, dest, move |ev| {
                let _ = on_event.send(ev);
            })
            .await,
    )?;
    Ok(saved.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn download_and_open(
    app: AppHandle,
    state: State<'_, AppState>,
    transfer_id: String,
    file_id: u64,
    name: String,
    on_event: Channel<TransferEvent>,
) -> Result<String, AppError> {
    let dest = resolve_download_dir(&app, &state);
    let saved = handle_auth_err(
        &app,
        state
            .transfers
            .download_items(transfer_id, vec![(file_id, name, false)], dest, move |ev| {
                let _ = on_event.send(ev);
            })
            .await,
    )?;
    let path_str = saved.to_string_lossy().to_string();
    let _ = tauri_plugin_opener::OpenerExt::opener(&app).open_path(&path_str, None::<&str>);
    Ok(path_str)
}

#[tauri::command]
pub async fn cancel_transfer(
    state: State<'_, AppState>,
    transfer_id: String,
) -> Result<bool, AppError> {
    Ok(state.transfers.cancel(&transfer_id))
}

#[tauri::command]
pub async fn get_preferences(state: State<'_, AppState>) -> Result<UserPreferences, AppError> {
    state.db.get_preferences()
}

#[tauri::command]
pub async fn save_preferences(
    state: State<'_, AppState>,
    prefs: UserPreferences,
) -> Result<(), AppError> {
    state
        .thumbs
        .set_max_disk_bytes(prefs.thumb_cache_mb * 1024 * 1024);
    state.db.save_preferences(&prefs)
}

#[tauri::command]
pub async fn get_pinned_spaces(state: State<'_, AppState>) -> Result<Vec<PinnedSpace>, AppError> {
    state.db.get_pinned_spaces()
}

#[tauri::command]
pub async fn save_pinned_spaces(
    state: State<'_, AppState>,
    spaces: Vec<PinnedSpace>,
) -> Result<(), AppError> {
    state.db.save_pinned_spaces(&spaces)
}

#[tauri::command]
pub async fn get_cache_stats(state: State<'_, AppState>) -> Result<CacheStats, AppError> {
    let prefs = state.db.get_preferences()?;
    Ok(CacheStats {
        disk_bytes: state.thumbs.disk_usage_bytes(),
        limit_mb: prefs.thumb_cache_mb,
    })
}

#[tauri::command]
pub async fn clear_thumb_cache(state: State<'_, AppState>) -> Result<u64, AppError> {
    state.thumbs.clear()
}
