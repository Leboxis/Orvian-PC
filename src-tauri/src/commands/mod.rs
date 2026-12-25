mod cleanup;
mod media;
mod storage;
mod subtitles;
pub use cleanup::*;
pub use media::*;
pub use storage::*;
pub use subtitles::*;

use crate::state::AppState;
use orvian_core::api::client::{KDriveClient, ViewIndexQuery};
use orvian_core::api::models::{
    Category, DriveInfo, FileItem, PagedFiles, TrashCount, UserProfile, ViewTotalSummary,
};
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

pub(super) fn handle_auth_err<T>(app: &AppHandle, res: Result<T, AppError>) -> Result<T, AppError> {
    if let Err(AppError::AuthRequired) = &res {
        let _ = app.emit("auth-required", ());
    }
    res
}

/// Clear every account-scoped cache before replacing or removing a token.
/// Preferences are intentionally retained by `CacheDb::clear_user_data`.
fn clear_session_caches(state: &AppState) -> Result<(), AppError> {
    invalidate_storage_analytics_cache();
    invalidate_cleanup_report_cache();
    state.db.clear_user_data()?;
    state.thumbs.clear()?;
    state.upscaler.clear_cache();
    state.subtitles.cancel_all();
    state.subtitles.clear_cache();
    state.client.invalidate_shuffle_cache();
    state.proxy.clear_caches();
    state.folder_refreshes.clear();
    Ok(())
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
    pub cancel_ids: Vec<String>,
}

fn extract_cancel_id(val: &serde_json::Value) -> Option<String> {
    val.get("cancel_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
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
    if trimmed.bytes().any(|b| b <= 0x1f || b == 0x7f) {
        return Err(AppError::InvalidInput(
            "Le token contient des caractères de contrôle invalides.".into(),
        ));
    }
    let probe = KDriveClient::new(state.client.base_url().to_string(), Some(trimmed.clone()))?;
    let profile = probe.get_profile().await?;
    let drive = probe.get_drive_info().await?;
    // A token can be replaced after an auth-required event without going
    // through auth_clear_token. Never let the previous account's disk cache
    // survive that path.
    clear_session_caches(&state)?;
    auth::set_token(&trimmed)?;
    state.client.set_token(Some(trimmed));
    Ok((profile, drive))
}

#[tauri::command]
pub async fn auth_clear_token(state: State<'_, AppState>) -> Result<(), AppError> {
    // Fail before deleting the credential if the account-scoped data cannot
    // be cleared, so the UI cannot believe logout succeeded while data remains.
    clear_session_caches(&state)?;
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

/// A folder refresh walks up to 10 pages of 1 000 entries (10 000 entries total)
/// instead of silently truncating large folders or doing 50 small requests.
const MAX_DIRECTORY_PAGES: usize = 10;
const DEFAULT_PAGE_LIMIT: u32 = 1000;
const FOLDER_REFRESH_TTL: std::time::Duration = std::time::Duration::from_secs(45);

fn attach_or_spawn_view_index(
    app: &AppHandle,
    client: &Arc<KDriveClient>,
    query: ViewIndexQuery,
    page: &mut PagedFiles,
    force_refresh: bool,
) {
    let key = query.cache_key();
    if !page.has_more {
        client.seed_view_index(&key, page.files.clone(), true);
        page.total_count = Some(page.files.len());
        page.total_complete = Some(true);
        return;
    }
    if !force_refresh {
        if let Some((cached, complete)) = client.get_cached_view_index(&key) {
            page.total_count = Some(cached.len());
            page.total_complete = Some(complete);
            return;
        }
    }
    let client_bg = Arc::clone(client);
    let app_bg = app.clone();
    let seed = Some((page.files.clone(), page.cursor.clone()));
    tokio::spawn(async move {
        if let Ok((items, complete, elapsed_ms)) =
            client_bg.ensure_view_index(&query, seed, force_refresh).await
        {
            let _ = app_bg.emit(
                "view-total-updated",
                ViewTotalSummary {
                    key,
                    total: items.len(),
                    complete,
                    elapsed_ms,
                },
            );
        }
    });
}

async fn fetch_remaining_directory_pages(
    client: &orvian_core::api::client::KDriveClient,
    dir_id: u64,
    order_by: &str,
    order_dir: &str,
    mut all: Vec<FileItem>,
    mut cursor: Option<String>,
    mut has_more: bool,
) -> Result<PagedFiles, AppError> {
    for _ in 0..MAX_DIRECTORY_PAGES.saturating_sub(1) {
        if !has_more {
            break;
        }
        let Some(c) = cursor.clone() else { break };
        let page = client
            .list_directory(dir_id, Some(&c), DEFAULT_PAGE_LIMIT, order_by, order_dir)
            .await?;
        all.extend(page.files);
        cursor = page.cursor;
        has_more = page.has_more;
    }
    Ok(PagedFiles::from_page(all, cursor, has_more, None))
}

async fn fetch_all_directory_pages(
    client: &orvian_core::api::client::KDriveClient,
    dir_id: u64,
    order_by: &str,
    order_dir: &str,
) -> Result<PagedFiles, AppError> {
    let first = client
        .list_directory(dir_id, None, DEFAULT_PAGE_LIMIT, order_by, order_dir)
        .await?;
    fetch_remaining_directory_pages(
        client,
        dir_id,
        order_by,
        order_dir,
        first.files,
        first.cursor,
        first.has_more,
    )
    .await
}

#[tauri::command]
pub async fn get_cached_folder(
    state: State<'_, AppState>,
    dir_id: u64,
    order_by: String,
    order_dir: String,
) -> Result<Option<PagedFiles>, AppError> {
    let desc = order_dir.eq_ignore_ascii_case("desc");
    let files = state.db.get_directory_files(dir_id, &order_by, desc)?;
    if files.is_empty() {
        return Ok(None);
    }
    let next_cursor = state.db.get_directory_cursor(dir_id, &order_by, &order_dir)?;
    let has_more = next_cursor.is_some();
    Ok(Some(PagedFiles::from_page(files, next_cursor, has_more, None)))
}

#[tauri::command]
pub async fn get_cached_special_view(
    state: State<'_, AppState>,
    view: String,
    category_id: Option<u64>,
) -> Result<Option<PagedFiles>, AppError> {
    let key = match (view.as_str(), category_id) {
        ("category", Some(cid)) => format!("category:{cid}"),
        (v, _) => v.to_string(),
    };
    state.db.get_cached_special_view(&key)
}

fn should_emit_folder_updated(
    cached: &[FileItem],
    normalized: &[FileItem],
    complete: bool,
) -> bool {
    (complete || normalized.len() >= cached.len()) && normalized != cached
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
    let is_default_sort = order_by.is_empty() || order_by == "default";
    if !force_refresh {
        let cached = state.db.get_directory_files(dir_id, &order_by, desc)?;
        if !cached.is_empty() {
            let refresh_key = format!("folder:{dir_id}:{order_by}:{order_dir}");
            let permit = state
                .folder_refreshes
                .try_start(refresh_key, FOLDER_REFRESH_TTL, true);
            if let Some(permit) = permit {
                let client = state.client.clone();
                let db = state.db.clone();
                let app_bg = app.clone();
                let ob = order_by.clone();
                let od = order_dir.clone();
                let cached_snapshot = cached.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    let started = std::time::Instant::now();
                    let save_default_order = ob.is_empty() || ob == "default";
                    match fetch_all_directory_pages(&client, dir_id, &ob, &od).await {
                        Ok(fresh) => {
                            let complete = !fresh.has_more;
                            let key = format!("drive:{dir_id}");
                            client.seed_view_index(&key, fresh.files.clone(), complete);
                            let _ = app_bg.emit(
                                "view-total-updated",
                                ViewTotalSummary {
                                    key,
                                    total: fresh.files.len(),
                                    complete,
                                    elapsed_ms: started.elapsed().as_millis() as u64,
                                },
                            );
                            let _ = db.upsert_directory_files_with_order(
                                dir_id,
                                &fresh.files,
                                complete,
                                save_default_order,
                            );
                            if !fresh.has_more {
                                let _ = db.set_directory_cursor(dir_id, &ob, &od, None);
                            } else if cached_snapshot.len() <= fresh.files.len() {
                                let _ = db.set_directory_cursor(
                                    dir_id,
                                    &ob,
                                    &od,
                                    fresh.cursor.as_deref(),
                                );
                            }
                            let normalized = db
                                .get_directory_files(dir_id, &ob, desc)
                                .unwrap_or(fresh.files);
                            if should_emit_folder_updated(&cached_snapshot, &normalized, complete) {
                                let _ = app_bg.emit("folder-updated", dir_id);
                            }
                        }
                        Err(AppError::AuthRequired) => {
                            let _ = app_bg.emit("auth-required", ());
                        }
                        Err(_) => {}
                    }
                });
            }
            let next_cursor = state.db.get_directory_cursor(dir_id, &order_by, &order_dir)?;
            let has_more = next_cursor.is_some();
            let mut res = PagedFiles::from_page(cached.clone(), next_cursor, has_more, None);
            let key = format!("drive:{dir_id}");
            if let Some((idx_items, complete)) = state.client.get_cached_view_index(&key) {
                res.total_count = Some(idx_items.len());
                res.total_complete = Some(complete);
            } else {
                state.client.seed_view_index(&key, cached, !has_more);
            }
            return Ok(res);
        }
    }

    let mut page1 = handle_auth_err(
        &app,
        state
            .client
            .list_directory(dir_id, None, DEFAULT_PAGE_LIMIT, &order_by, &order_dir)
            .await,
    )?;
    state.db.upsert_directory_files_with_order(
        dir_id,
        &page1.files,
        !page1.has_more,
        is_default_sort,
    )?;
    state.db.set_directory_cursor(
        dir_id,
        &order_by,
        &order_dir,
        if page1.has_more {
            page1.cursor.as_deref()
        } else {
            None
        },
    )?;

    let key = format!("drive:{dir_id}");
    if !page1.has_more {
        state.client.seed_view_index(&key, page1.files.clone(), true);
        page1.total_count = Some(page1.files.len());
        page1.total_complete = Some(true);
    } else if page1.cursor.is_some() {
        let refresh_key = format!("folder:{dir_id}:{order_by}:{order_dir}");
        let permit = state
            .folder_refreshes
            .try_start(refresh_key, FOLDER_REFRESH_TTL, false);
        if let Some(permit) = permit {
            let client = state.client.clone();
            let db = state.db.clone();
            let app_bg = app.clone();
            let ob = order_by.clone();
            let od = order_dir.clone();
            let all = page1.files.clone();
            let cur = page1.cursor.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let started = std::time::Instant::now();
                let save_default_order = ob.is_empty() || ob == "default";
                if let Ok(full) =
                    fetch_remaining_directory_pages(&client, dir_id, &ob, &od, all, cur, true).await
                {
                    let complete = !full.has_more;
                    client.seed_view_index(&key, full.files.clone(), complete);
                    let _ = app_bg.emit(
                        "view-total-updated",
                        ViewTotalSummary {
                            key,
                            total: full.files.len(),
                            complete,
                            elapsed_ms: started.elapsed().as_millis() as u64,
                        },
                    );
                    let _ = db.upsert_directory_files_with_order(
                        dir_id,
                        &full.files,
                        complete,
                        save_default_order,
                    );
                    let _ = db.set_directory_cursor(
                        dir_id,
                        &ob,
                        &od,
                        if full.has_more {
                            full.cursor.as_deref()
                        } else {
                            None
                        },
                    );
                    let _ = app_bg.emit("folder-updated", dir_id);
                }
            });
        }
    }
    Ok(page1)
}

#[tauri::command]
pub async fn list_folder_page(
    app: AppHandle,
    state: State<'_, AppState>,
    dir_id: u64,
    cursor: String,
    order_by: String,
    order_dir: String,
    limit: Option<u32>,
) -> Result<PagedFiles, AppError> {
    let page = handle_auth_err(
        &app,
        state
            .client
            .list_directory(
                dir_id,
                Some(&cursor),
                limit.unwrap_or(DEFAULT_PAGE_LIMIT),
                &order_by,
                &order_dir,
            )
            .await,
    )?;
    let is_default_sort = order_by.is_empty() || order_by == "default";
    let _ = state
        .db
        .upsert_directory_files_with_order(dir_id, &page.files, false, is_default_sort);
    let _ = state.db.set_directory_cursor(
        dir_id,
        &order_by,
        &order_dir,
        if page.has_more {
            page.cursor.as_deref()
        } else {
            None
        },
    );
    Ok(page)
}

async fn fetch_special_view_page(
    client: &orvian_core::api::client::KDriveClient,
    view: &str,
    category_id: Option<u64>,
    cursor: Option<&str>,
    limit: Option<u32>,
    order_by: Option<&str>,
    order_dir: Option<&str>,
) -> Result<PagedFiles, AppError> {
    match view {
        "recents" => client.list_recent_files(cursor, limit.unwrap_or(24)).await,
        "favorites" => {
            client
                .list_special(
                    "files/favorites",
                    cursor,
                    limit.unwrap_or(DEFAULT_PAGE_LIMIT),
                    order_by,
                    order_dir,
                )
                .await
        }
        "trash" => {
            client
                .list_special(
                    "trash",
                    cursor,
                    limit.unwrap_or(DEFAULT_PAGE_LIMIT),
                    order_by,
                    order_dir,
                )
                .await
        }
        "category" => {
            let cid = category_id
                .ok_or_else(|| AppError::InvalidInput("category_id requis".into()))?;
            client
                .list_category_files(
                    cid,
                    cursor,
                    limit.unwrap_or(DEFAULT_PAGE_LIMIT),
                    order_by,
                    order_dir,
                )
                .await
        }
        _ => Err(AppError::InvalidInput(format!("Vue inconnue: {view}"))),
    }
}

#[tauri::command]
pub async fn list_special_view(
    app: AppHandle,
    state: State<'_, AppState>,
    view: String,
    category_id: Option<u64>,
    cursor: Option<String>,
    limit: Option<u32>,
    force_refresh: Option<bool>,
    order_by: Option<String>,
    order_dir: Option<String>,
) -> Result<PagedFiles, AppError> {
    let force = force_refresh.unwrap_or(false);
    let has_custom_sort = order_by
        .as_deref()
        .map(|s| !s.is_empty() && s != "default")
        .unwrap_or(false);
    let cache_key = match (view.as_str(), category_id) {
        ("category", Some(cid)) => format!("category:{cid}"),
        (v, _) => v.to_string(),
    };

    if cursor.is_none() && !force && !has_custom_sort {
        if let Ok(Some(mut cached)) = state.db.get_cached_special_view(&cache_key) {
            if !cached.files.is_empty() {
                if view != "recents" {
                    let q = ViewIndexQuery {
                        view: view.clone(),
                        dir_id: None,
                        category_id,
                        category_ids: None,
                        query: None,
                        search_scope: None,
                        types: None,
                        extensions: None,
                    };
                    attach_or_spawn_view_index(&app, &state.client, q, &mut cached, false);
                }
                let client = state.client.clone();
                let db = state.db.clone();
                let app_bg = app.clone();
                let view_bg = view.clone();
                let key_bg = cache_key.clone();
                let cached_snapshot = cached.files.clone();
                tokio::spawn(async move {
                    match fetch_special_view_page(&client, &view_bg, category_id, None, limit, None, None).await {
                        Ok(mut fresh) => {
                            if view_bg != "recents" {
                                let q = ViewIndexQuery {
                                    view: view_bg.clone(),
                                    dir_id: None,
                                    category_id,
                                    category_ids: None,
                                    query: None,
                                    search_scope: None,
                                    types: None,
                                    extensions: None,
                                };
                                attach_or_spawn_view_index(&app_bg, &client, q, &mut fresh, false);
                            }
                            let _ = db.set_cached_special_view(&key_bg, &fresh);
                            if fresh.files != cached_snapshot {
                                let _ = app_bg.emit("special-view-updated", key_bg);
                            }
                        }
                        Err(AppError::AuthRequired) => {
                            let _ = app_bg.emit("auth-required", ());
                        }
                        Err(_) => {}
                    }
                });
                return Ok(cached);
            }
        }
    }

    let mut fresh = handle_auth_err(
        &app,
        fetch_special_view_page(
            &state.client,
            &view,
            category_id,
            cursor.as_deref(),
            limit,
            order_by.as_deref(),
            order_dir.as_deref(),
        )
        .await,
    )?;
    if cursor.is_none() && view != "recents" {
        let q = ViewIndexQuery {
            view: view.clone(),
            dir_id: None,
            category_id,
            category_ids: None,
            query: None,
            search_scope: None,
            types: None,
            extensions: None,
        };
        attach_or_spawn_view_index(&app, &state.client, q, &mut fresh, force);
    }
    if cursor.is_none() && !has_custom_sort {
        let _ = state.db.set_cached_special_view(&cache_key, &fresh);
    }
    Ok(fresh)
}

#[tauri::command]
pub async fn list_cross_category_files(
    app: AppHandle,
    state: State<'_, AppState>,
    category_ids: Vec<u64>,
    cursor: Option<String>,
    limit: Option<u32>,
    types: Option<Vec<String>>,
) -> Result<PagedFiles, AppError> {
    let mut page = handle_auth_err(
        &app,
        state
            .client
            .list_cross_category_files(
                &category_ids,
                cursor.as_deref(),
                limit.unwrap_or(DEFAULT_PAGE_LIMIT),
                types.as_deref(),
            )
            .await,
    )?;
    if cursor.is_none() {
        let q = ViewIndexQuery {
            view: "categories_cross".to_string(),
            dir_id: None,
            category_id: None,
            category_ids: Some(category_ids),
            query: None,
            search_scope: None,
            types,
            extensions: None,
        };
        attach_or_spawn_view_index(&app, &state.client, q, &mut page, false);
    }
    Ok(page)
}

#[tauri::command]
pub async fn list_trash_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    dir_id: u64,
    cursor: Option<String>,
    limit: Option<u32>,
    order_by: Option<String>,
    order_dir: Option<String>,
) -> Result<PagedFiles, AppError> {
    let mut page = handle_auth_err(
        &app,
        state
            .client
            .list_trash_directory(
                dir_id,
                cursor.as_deref(),
                limit.unwrap_or(DEFAULT_PAGE_LIMIT),
                order_by.as_deref(),
                order_dir.as_deref(),
            )
            .await,
    )?;
    if cursor.is_none() {
        let q = ViewIndexQuery {
            view: "trash".to_string(),
            dir_id: Some(dir_id),
            category_id: None,
            category_ids: None,
            query: None,
            search_scope: None,
            types: None,
            extensions: None,
        };
        attach_or_spawn_view_index(&app, &state.client, q, &mut page, false);
    }
    Ok(page)
}

#[tauri::command]
pub async fn get_trash_count(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TrashCount, AppError> {
    handle_auth_err(&app, state.client.get_trash_count().await)
}

#[tauri::command]
pub async fn empty_trash(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    handle_auth_err(&app, state.client.empty_trash().await)?;
    let _ = state.db.invalidate_special_views();
    Ok(())
}

fn invalidate_after_cancel(db: &orvian_core::cache::db::CacheDb) {
    let _ = db.invalidate_all_directories();
    let _ = db.invalidate_special_views();
}

#[tauri::command]
pub async fn cancel_actions(
    app: AppHandle,
    state: State<'_, AppState>,
    cancel_ids: Vec<String>,
) -> Result<(), AppError> {
    if cancel_ids.is_empty() {
        return Ok(());
    }
    handle_auth_err(&app, state.client.cancel_actions(&cancel_ids).await)?;
    invalidate_after_cancel(&state.db);
    Ok(())
}

#[tauri::command]
pub async fn search_files(
    app: AppHandle,
    state: State<'_, AppState>,
    query: String,
    scope: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
    types: Option<Vec<String>>,
    order_by: Option<String>,
    order_dir: Option<String>,
    directory_id: Option<u64>,
    extensions: Option<Vec<String>>,
) -> Result<PagedFiles, AppError> {
    let mut page = handle_auth_err(
        &app,
        state
            .client
            .search_files(
                &query,
                scope.as_deref(),
                cursor.as_deref(),
                limit.unwrap_or(100),
                types.as_deref(),
                order_by.as_deref(),
                order_dir.as_deref(),
                directory_id,
                extensions.as_deref(),
            )
            .await,
    )?;
    if cursor.is_none() {
        let q = ViewIndexQuery {
            view: "search".to_string(),
            dir_id: directory_id,
            category_id: None,
            category_ids: None,
            query: Some(query),
            search_scope: scope,
            types,
            extensions,
        };
        attach_or_spawn_view_index(&app, &state.client, q, &mut page, false);
    }
    Ok(page)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ViewAllItemsResult {
    pub items: Vec<FileItem>,
    pub complete: bool,
}

#[tauri::command]
pub async fn get_view_all_items(
    app: AppHandle,
    state: State<'_, AppState>,
    view: String,
    dir_id: Option<u64>,
    category_id: Option<u64>,
    category_ids: Option<Vec<u64>>,
    query: Option<String>,
    search_scope: Option<String>,
    types: Option<Vec<String>>,
    extensions: Option<Vec<String>>,
    force_refresh: Option<bool>,
) -> Result<ViewAllItemsResult, AppError> {
    let q = ViewIndexQuery {
        view,
        dir_id,
        category_id,
        category_ids,
        query,
        search_scope,
        types,
        extensions,
    };
    let (items, complete, _) = handle_auth_err(
        &app,
        state
            .client
            .ensure_view_index(&q, None, force_refresh.unwrap_or(false))
            .await,
    )?;
    Ok(ViewAllItemsResult {
        items: (*items).clone(),
        complete,
    })
}

#[tauri::command]
pub async fn get_video_orientations(
    state: State<'_, AppState>,
    file_ids: Vec<u64>,
    in_trash: Option<bool>,
) -> Result<std::collections::HashMap<u64, String>, AppError> {
    let trash = in_trash.unwrap_or(false);
    let sem = Arc::new(Semaphore::new(8));
    let mut handles = Vec::with_capacity(file_ids.len());
    for id in file_ids {
        let thumbs = state.thumbs.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let _p = sem.acquire().await.ok()?;
            let orient = thumbs.get_orientation(id, trash).await?;
            Some((id, orient.to_string()))
        }));
    }
    let mut out = std::collections::HashMap::new();
    for h in handles {
        if let Ok(Some((id, orient))) = h.await {
            out.insert(id, orient);
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn pick_random_media(
    app: AppHandle,
    state: State<'_, AppState>,
    view: String,
    dir_id: Option<u64>,
    category_id: Option<u64>,
    query: Option<String>,
    search_scope: Option<String>,
) -> Result<Option<FileItem>, AppError> {
    handle_auth_err(
        &app,
        state
            .client
            .pick_random_media(
                &view,
                dir_id,
                category_id,
                query.as_deref(),
                search_scope.as_deref(),
            )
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
pub async fn create_category(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    color: String,
) -> Result<Category, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("Le nom de la catégorie est requis.".into()));
    }
    let cat = handle_auth_err(&app, state.client.create_category(trimmed, color.trim()).await)?;
    if let Ok(mut cached) = state.db.get_categories() {
        cached.push(cat.clone());
        let _ = state.db.upsert_categories(&cached);
    }
    let _ = state.db.invalidate_special_views();
    Ok(cat)
}

#[tauri::command]
pub async fn update_category(
    app: AppHandle,
    state: State<'_, AppState>,
    category_id: u64,
    name: String,
    color: Option<String>,
) -> Result<Category, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("Le nom de la catégorie est requis.".into()));
    }
    let cat = handle_auth_err(
        &app,
        state
            .client
            .update_category(category_id, trimmed, color.as_deref())
            .await,
    )?;
    if let Ok(mut cached) = state.db.get_categories() {
        if let Some(slot) = cached.iter_mut().find(|c| c.id == cat.id) {
            *slot = cat.clone();
        }
        let _ = state.db.upsert_categories(&cached);
    }
    let _ = state.db.invalidate_special_views();
    Ok(cat)
}

#[tauri::command]
pub async fn delete_category(
    app: AppHandle,
    state: State<'_, AppState>,
    category_id: u64,
) -> Result<(), AppError> {
    handle_auth_err(&app, state.client.delete_category(category_id).await)?;
    if let Ok(mut cached) = state.db.get_categories() {
        cached.retain(|c| c.id != category_id);
        let _ = state.db.upsert_categories(&cached);
    }
    let _ = state.db.invalidate_special_views();
    Ok(())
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
pub async fn prewarm_video(state: State<'_, AppState>, file_id: u64) -> Result<(), AppError> {
    let proxy = state.proxy.clone();
    tokio::spawn(async move {
        proxy.prewarm_video(file_id).await;
    });
    Ok(())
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
pub async fn save_text_file(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    content: String,
) -> Result<FileItem, AppError> {
    let bytes = content.as_bytes();
    if (bytes.len() as u64) > TEXT_PREVIEW_MAX_BYTES {
        return Err(AppError::InvalidInput(
            "Le document texte dépasse la limite de 2 Mo.".into(),
        ));
    }
    let item = handle_auth_err(&app, state.client.update_text_file(file_id, bytes).await)?;
    if let Some(parent_id) = item.parent_id {
        let _ = state
            .db
            .upsert_directory_files(parent_id, std::slice::from_ref(&item), false);
    }
    let _ = state.db.invalidate_special_views();
    Ok(item)
}

#[tauri::command]
pub async fn create_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    parent_id: u64,
    name: String,
    color: Option<String>,
) -> Result<FileItem, AppError> {
    let item = handle_auth_err(
        &app,
        state
            .client
            .create_directory(parent_id, &name, color.as_deref())
            .await,
    )?;
    let _ = state.db.upsert_directory_files(parent_id, std::slice::from_ref(&item), false);
    Ok(item)
}

#[tauri::command]
pub async fn set_folder_color(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    color: String,
) -> Result<(), AppError> {
    let trimmed = color.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("Couleur invalide.".into()));
    }
    handle_auth_err(&app, state.client.update_folder_color(file_id, trimmed).await)?;
    let _ = state.db.update_file_color(file_id, trimmed);
    let _ = state.db.invalidate_special_views();
    Ok(())
}

#[tauri::command]
pub async fn rename_item(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    name: String,
) -> Result<Option<String>, AppError> {
    let val = handle_auth_err(&app, state.client.rename_file(file_id, &name).await)?;
    let _ = state.db.update_file_name(file_id, &name);
    let _ = state.db.invalidate_special_views();
    Ok(extract_cancel_id(&val))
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
            let Ok(_p) = sem.acquire().await else {
                return (id, Err(AppError::Cancelled));
            };
            (id, client.move_file(id, dest_dir_id, &c).await)
        }));
    }
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    let mut cancel_ids = Vec::new();
    for h in handles {
        let (id, res) = h.await.map_err(|e| AppError::Network(e.to_string()))?;
        match res {
            Ok(val) => {
                succeeded.push(id);
                if let Some(cid) = extract_cancel_id(&val) {
                    cancel_ids.push(cid);
                }
            }
            Err(AppError::AuthRequired) => {
                let _ = app.emit("auth-required", ());
                return Err(AppError::AuthRequired);
            }
            Err(e) => failed.push((id, e.to_string())),
        }
    }
    let db = state.db.clone();
    let succ_clone = succeeded.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = db.remove_files(&succ_clone);
        let _ = db.invalidate_directory_files(dest_dir_id);
        let _ = db.invalidate_special_views();
    })
    .await;
    Ok(BulkResult {
        succeeded,
        failed,
        cancel_ids,
    })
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
            let Ok(_p) = sem.acquire().await else {
                return (id, Err(AppError::Cancelled));
            };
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
    let _ = state.db.invalidate_directory_files(dest_dir_id);
    let _ = state.db.invalidate_special_views();
    Ok(BulkResult {
        succeeded,
        failed,
        cancel_ids: Vec::new(),
    })
}

#[tauri::command]
pub async fn duplicate_item(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    name: Option<String>,
) -> Result<FileItem, AppError> {
    let item = handle_auth_err(
        &app,
        state.client.duplicate_file(file_id, name.as_deref()).await,
    )?;
    if let Some(parent_id) = item.parent_id {
        let _ = state.db.invalidate_directory_files(parent_id);
    }
    let _ = state.db.invalidate_special_views();
    Ok(item)
}

#[tauri::command]
pub async fn duplicate_items(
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
            let Ok(_p) = sem.acquire().await else {
                return (id, Err(AppError::Cancelled));
            };
            (id, client.duplicate_file(id, None).await)
        }));
    }
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    let mut parents = std::collections::HashSet::new();
    for h in handles {
        let (id, res) = h.await.map_err(|e| AppError::Network(e.to_string()))?;
        match res {
            Ok(item) => {
                succeeded.push(id);
                if let Some(pid) = item.parent_id {
                    parents.insert(pid);
                }
            }
            Err(AppError::AuthRequired) => {
                let _ = app.emit("auth-required", ());
                return Err(AppError::AuthRequired);
            }
            Err(e) => failed.push((id, e.to_string())),
        }
    }
    let db = state.db.clone();
    let _ = tokio::task::spawn_blocking(move || {
        for pid in parents {
            let _ = db.invalidate_directory_files(pid);
        }
        let _ = db.invalidate_special_views();
    })
    .await;
    Ok(BulkResult {
        succeeded,
        failed,
        cancel_ids: Vec::new(),
    })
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
            let Ok(_p) = sem.acquire().await else {
                return (id, Err(AppError::Cancelled));
            };
            (id, client.trash_file(id).await)
        }));
    }
    let mut succeeded = Vec::new();
    let mut failed = Vec::new();
    let mut cancel_ids = Vec::new();
    for h in handles {
        let (id, res) = h.await.map_err(|e| AppError::Network(e.to_string()))?;
        match res {
            Ok(val) => {
                succeeded.push(id);
                if let Some(cid) = extract_cancel_id(&val) {
                    cancel_ids.push(cid);
                }
            }
            Err(AppError::AuthRequired) => {
                let _ = app.emit("auth-required", ());
                return Err(AppError::AuthRequired);
            }
            Err(e) => failed.push((id, e.to_string())),
        }
    }
    let db = state.db.clone();
    let succ_clone = succeeded.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = db.remove_files(&succ_clone);
        let _ = db.invalidate_special_views();
    })
    .await;
    Ok(BulkResult {
        succeeded,
        failed,
        cancel_ids,
    })
}

#[tauri::command]
pub async fn restore_trash_items(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<(u64, u64)>,
) -> Result<BulkResult, AppError> {
    let dests: std::collections::HashSet<u64> = items.iter().map(|(_, dest)| *dest).collect();
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();
    for (id, dest_dir_id) in items {
        let client = state.client.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let Ok(_p) = sem.acquire().await else {
                return (id, Err(AppError::Cancelled));
            };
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
    let db = state.db.clone();
    let _ = tokio::task::spawn_blocking(move || {
        for dest in dests {
            let _ = db.invalidate_directory_files(dest);
        }
        let _ = db.invalidate_special_views();
    })
    .await;
    Ok(BulkResult {
        succeeded,
        failed,
        cancel_ids: Vec::new(),
    })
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
            let Ok(_p) = sem.acquire().await else {
                return (id, Err(AppError::Cancelled));
            };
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
    let db = state.db.clone();
    let succ_clone = succeeded.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = db.remove_files(&succ_clone);
        let _ = db.invalidate_special_views();
    })
    .await;
    Ok(BulkResult {
        succeeded,
        failed,
        cancel_ids: Vec::new(),
    })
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
    let _ = state.db.invalidate_special_views();
    Ok(())
}

#[tauri::command]
pub async fn set_items_favorite(
    app: AppHandle,
    state: State<'_, AppState>,
    file_ids: Vec<u64>,
    favorite: bool,
) -> Result<BulkResult, AppError> {
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();
    for id in file_ids {
        let client = state.client.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let Ok(_p) = sem.acquire().await else {
                return (id, Err(AppError::Cancelled));
            };
            (id, client.set_favorite(id, favorite).await)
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
    let db = state.db.clone();
    let succ_clone = succeeded.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = db.update_files_favorite(&succ_clone, favorite);
        let _ = db.invalidate_special_views();
    })
    .await;
    Ok(BulkResult {
        succeeded,
        failed,
        cancel_ids: Vec::new(),
    })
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
    let _ = state.db.invalidate_special_views();
    Ok(())
}

#[tauri::command]
pub async fn set_items_category(
    app: AppHandle,
    state: State<'_, AppState>,
    file_ids: Vec<u64>,
    category_id: u64,
    assign: bool,
) -> Result<(), AppError> {
    if file_ids.is_empty() {
        return Ok(());
    }
    handle_auth_err(
        &app,
        state
            .client
            .set_files_category(&file_ids, category_id, assign)
            .await,
    )?;
    let db = state.db.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = db.update_files_category(&file_ids, category_id, assign);
        let _ = db.invalidate_special_views();
    })
    .await;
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
    let res = handle_auth_err(
        &app,
        state
            .transfers
            .upload_paths(transfer_id, pb, dest_dir_id, conflict, move |ev| {
                let _ = on_event.send(ev);
            })
            .await,
    );
    // A batch can return an error after some files succeeded. Invalidate in
    // that case too, so the UI never hides those successful uploads.
    let may_have_succeeded = !matches!(
        &res,
        Err(AppError::AuthRequired | AppError::Cancelled)
    );
    if may_have_succeeded {
        let _ = state.db.invalidate_directory_files(dest_dir_id);
        let _ = state.db.invalidate_special_views();
        let _ = app.emit("special-view-updated", "recents");
    }
    res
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

fn is_blocked_executable_extension(path: &std::path::Path) -> bool {
    let cleaned_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.trim_end_matches(|c: char| c == '.' || c.is_whitespace()))
        .unwrap_or("");
    let ext = std::path::Path::new(cleaned_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "exe"
            | "bat"
            | "cmd"
            | "ps1"
            | "psm1"
            | "vbs"
            | "vbe"
            | "js"
            | "jse"
            | "wsf"
            | "wsh"
            | "msi"
            | "msp"
            | "lnk"
            | "scr"
            | "com"
            | "pif"
            | "reg"
            | "hta"
            | "cpl"
            | "jar"
    )
}

fn map_open_path_result<E: std::fmt::Display>(res: Result<(), E>) -> Result<(), AppError> {
    res.map_err(|e| AppError::Io(format!("Failed to open downloaded file: {e}")))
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
    if is_blocked_executable_extension(std::path::Path::new(&name)) {
        return Err(AppError::InvalidInput(
            "Ouverture directe bloquée pour ce fichier exécutable par sécurité. Utilisez « Télécharger »."
                .into(),
        ));
    }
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
    if is_blocked_executable_extension(&saved) {
        return Err(AppError::InvalidInput(
            "Ouverture directe bloquée pour ce fichier exécutable par sécurité.".into(),
        ));
    }
    let path_str = saved.to_string_lossy().to_string();
    map_open_path_result(
        tauri_plugin_opener::OpenerExt::opener(&app).open_path(&path_str, None::<&str>),
    )?;
    Ok(path_str)
}

#[tauri::command]
pub async fn cancel_transfer(
    state: State<'_, AppState>,
    transfer_id: String,
) -> Result<bool, AppError> {
    Ok(state.transfers.cancel(&transfer_id))
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

async fn run_ffmpeg_thumb(path: &std::path::Path, seek: Option<&str>) -> Option<Vec<u8>> {
    let ffmpeg = orvian_core::proxy::resolve_ffmpeg_binary();
    let mut cmd = tokio::process::Command::new(&ffmpeg);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.args(["-hide_banner", "-loglevel", "error"]);
    if let Some(s) = seek {
        cmd.args(["-ss", s]);
    }
    cmd.arg("-i")
        .arg(path)
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale=96:96:force_original_aspect_ratio=increase,crop=96:96",
            "-f",
            "image2pipe",
            "-vcodec",
            "mjpeg",
            "-q:v",
            "5",
            "-",
        ])
        .kill_on_drop(true)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());

    let output = tokio::time::timeout(std::time::Duration::from_secs(4), cmd.output())
        .await
        .ok()?
        .ok()?;
    if output.status.success() && !output.stdout.is_empty() {
        Some(output.stdout)
    } else {
        None
    }
}

#[tauri::command]
pub async fn get_local_thumbnail(
    state: State<'_, AppState>,
    path: String,
) -> Result<Option<String>, AppError> {
    if path.contains('\0') {
        return Ok(None);
    }
    let Ok(p) = tokio::fs::canonicalize(&path).await else {
        return Ok(None);
    };
    let Ok(meta) = tokio::fs::metadata(&p).await else {
        return Ok(None);
    };
    if !meta.is_file() {
        return Ok(None);
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let is_image = matches!(
        ext.as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "avif"
    );
    let is_video = matches!(
        ext.as_str(),
        "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v" | "wmv" | "flv"
    );
    if !is_image && !is_video {
        return Ok(None);
    }

    let _permit = state
        .local_thumb_sem
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| AppError::Cancelled)?;

    if is_image {
        const MAX_DIRECT_BYTES: u64 = 256 * 1024;
        if meta.len() <= MAX_DIRECT_BYTES {
            if let Ok(file) = tokio::fs::File::open(&p).await {
                use tokio::io::AsyncReadExt;
                let mut bytes = Vec::with_capacity(meta.len() as usize);
                if file
                    .take(MAX_DIRECT_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .await
                    .is_ok()
                    && (bytes.len() as u64) <= MAX_DIRECT_BYTES
                {
                    let mime = match ext.as_str() {
                        "png" => "image/png",
                        "webp" => "image/webp",
                        "gif" => "image/gif",
                        "bmp" => "image/bmp",
                        "avif" => "image/avif",
                        _ => "image/jpeg",
                    };
                    return Ok(Some(format!("data:{mime};base64,{}", encode_base64(&bytes))));
                }
            }
        }
        if let Some(jpeg) = run_ffmpeg_thumb(&p, None).await {
            return Ok(Some(format!("data:image/jpeg;base64,{}", encode_base64(&jpeg))));
        }
        return Ok(None);
    }

    if is_video {
        let jpeg = match run_ffmpeg_thumb(&p, Some("00:00:00.5")).await {
            Some(bytes) => Some(bytes),
            None => run_ffmpeg_thumb(&p, None).await,
        };
        if let Some(bytes) = jpeg {
            return Ok(Some(format!("data:image/jpeg;base64,{}", encode_base64(&bytes))));
        }
    }

    Ok(None)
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
    let trimmed = prefs.download_dir.trim();
    if !trimmed.is_empty()
        && (trimmed.contains('\0') || !std::path::Path::new(trimmed).is_absolute())
    {
        return Err(AppError::InvalidInput(
            "Le dossier de téléchargement doit être un chemin absolu valide.".into(),
        ));
    }
    state.thumbs.set_max_disk_bytes(
        prefs
            .thumb_cache_mb
            .clamp(16, 65_536)
            .saturating_mul(1024 * 1024),
    );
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
    let thumbs = state.thumbs.clone();
    tokio::task::spawn_blocking(move || thumbs.clear())
        .await
        .map_err(|e| AppError::Io(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use orvian_core::cache::db::CacheDb;

    fn sample_file(id: u64, name: &str, parent_id: u64) -> FileItem {
        FileItem {
            id,
            name: name.into(),
            sorted_name: Some(name.to_lowercase()),
            path: None,
            kind: "file".into(),
            parent_id: Some(parent_id),
            size: Some(128),
            added_at: Some(1),
            created_at: Some(1),
            last_modified_at: Some(1),
            has_thumbnail: false,
            supported_by: vec![],
            mime_type: None,
            extension_type: None,
            is_favorite: false,
            color: None,
            categories: vec![],
            etag: None,
            hash: None,
        }
    }

    #[test]
    fn test_invalidate_after_cancel_clears_dirs_and_special_views_but_keeps_prefs() {
        let db = CacheDb::open_in_memory().unwrap();
        let mut prefs = UserPreferences::default();
        prefs.card_width = 260;
        db.save_preferences(&prefs).unwrap();
        let spaces = vec![PinnedSpace {
            folder_id: 42,
            label: "Work".into(),
            color: "#389BFF".into(),
            sort_order: 0,
        }];
        db.save_pinned_spaces(&spaces).unwrap();

        let items = vec![sample_file(1, "doc.txt", 10)];
        db.upsert_directory_files(10, &items, true).unwrap();
        db.set_directory_cursor(10, "name", "asc", Some("cur-10"))
            .unwrap();
        let page = PagedFiles::from_page(items, None, false, None);
        db.set_cached_special_view("favorites", &page).unwrap();

        invalidate_after_cancel(&db);

        assert!(db.get_cached_special_view("favorites").unwrap().is_none());
        assert!(db.get_directory_files(10, "default", false).unwrap().is_empty());
        assert_eq!(db.get_directory_cursor(10, "name", "asc").unwrap(), None);
        assert_eq!(db.get_preferences().unwrap().card_width, 260);
        assert_eq!(db.get_pinned_spaces().unwrap(), spaces);
    }

    #[test]
    fn test_should_emit_folder_updated_when_complete_and_items_removed() {
        let a = sample_file(1, "a.txt", 10);
        let b = sample_file(2, "b.txt", 10);
        let cached = vec![a.clone(), b];
        let normalized_shrunk = vec![a.clone()];

        // When complete == true and items were deleted/moved out, UI must update.
        assert!(should_emit_folder_updated(&cached, &normalized_shrunk, true));
        // When complete == false (partial fetch), don't shrink yet.
        assert!(!should_emit_folder_updated(&cached, &normalized_shrunk, false));
        // Unchanged snapshot must not emit.
        assert!(!should_emit_folder_updated(&cached, &cached, true));
        // Growth / replacement must emit.
        let mut modified = cached.clone();
        modified[0] = sample_file(3, "c.txt", 10);
        assert!(should_emit_folder_updated(&cached, &modified, false));
    }

    #[test]
    fn test_map_open_path_result_propagates_error() {
        assert!(map_open_path_result::<&str>(Ok(())).is_ok());
        let err = map_open_path_result(Err("no associated application")).unwrap_err();
        match err {
            AppError::Io(msg) => {
                assert_eq!(msg, "Failed to open downloaded file: no associated application");
            }
            other => panic!("expected AppError::Io, got {other:?}"),
        }
    }
}

