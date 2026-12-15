mod commands;
mod state;

use orvian_core::api::client::KDriveClient;
use orvian_core::auth;
use orvian_core::cache::db::CacheDb;
use orvian_core::proxy::MediaProxy;
use orvian_core::thumbs::ThumbCache;
use orvian_core::transfers::TransferManager;
use orvian_core::upscale::Upscaler;
use orvian_core::INFOMANIAK_API_BASE;
use state::AppState;
use std::sync::Arc;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("kdrive-thumb", |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let uri = req.uri().to_string();
                let parsed = url::Url::parse(&uri)
                    .or_else(|_| url::Url::parse(&format!("http://kdrive-thumb.localhost{uri}")))
                    .ok();
                let file_id = parsed
                    .as_ref()
                    .and_then(|u| u.path().trim_start_matches('/').parse::<u64>().ok());
                let (mut w, mut h, mut hd, mut trash) = (400u32, 400u32, false, false);
                if let Some(u) = &parsed {
                    for (k, v) in u.query_pairs() {
                        if k == "w" {
                            if let Ok(n) = v.parse::<u32>() {
                                w = n.clamp(32, 2048);
                            }
                        } else if k == "h" {
                            if let Ok(n) = v.parse::<u32>() {
                                h = n.clamp(32, 2048);
                            }
                        } else if k == "hd" {
                            hd = v == "1" || v == "true";
                        } else if k == "trash" {
                            trash = v == "1" || v == "true";
                        }
                    }
                }
                let Some(fid) = file_id else {
                    if let Ok(resp) = tauri::http::Response::builder().status(400).body(Vec::new()) {
                        responder.respond(resp);
                    }
                    return;
                };
                let state = app.state::<AppState>();
                if state.client.token().is_none() {
                    if let Ok(resp) = tauri::http::Response::builder().status(401).body(Vec::new()) {
                        responder.respond(resp);
                    }
                    return;
                }
                match state.thumbs.get_or_fetch_ex(fid, w, h, hd, trash).await {
                    Ok((bytes, ct)) => {
                        let safe_ct = if ct.bytes().all(|b| (0x20..=0x7e).contains(&b)) {
                            ct.as_str()
                        } else {
                            "application/octet-stream"
                        };
                        #[cfg(debug_assertions)]
                        let cors = "*";
                        #[cfg(not(debug_assertions))]
                        let cors = "http://tauri.localhost";
                        if let Ok(resp) = tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", safe_ct)
                            .header("Access-Control-Allow-Origin", cors)
                            .header("Cache-Control", "public, max-age=86400")
                            .body(bytes.to_vec())
                        {
                            responder.respond(resp);
                        }
                    }
                    Err(_) => {
                        if let Ok(resp) = tauri::http::Response::builder().status(404).body(Vec::new()) {
                            responder.respond(resp);
                        }
                    }
                }
            });
        })
        .setup(|app| {
            let data_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("Orvian"));
            std::fs::create_dir_all(&data_dir)?;

            let db = Arc::new(
                CacheDb::open(&data_dir.join("orvian.redb"))
                    .map_err(|e| format!("failed to open Orvian local cache: {e}"))?,
            );
            let prefs = db.get_preferences().unwrap_or_default();
            let token = auth::get_token().ok().flatten();
            let client = Arc::new(
                KDriveClient::new(INFOMANIAK_API_BASE.to_string(), token)
                    .map_err(|e| format!("failed to build kDrive HTTP client: {e}"))?,
            );
            let thumbs = Arc::new(ThumbCache::new(
                data_dir.join("thumbs"),
                prefs.thumb_cache_mb.clamp(16, 65_536).saturating_mul(1024 * 1024),
                client.clone(),
            ));
            let thumbs_scan = thumbs.clone();
            tauri::async_runtime::spawn_blocking(move || {
                thumbs_scan.recompute_disk_bytes();
            });
            let upscale_cache_dir = data_dir.join("upscale_cache");
            let upscaler = Arc::new(Upscaler::new(
                data_dir.join("models"),
                upscale_cache_dir.clone(),
            ));
            let proxy = Arc::new(
                tauri::async_runtime::block_on(MediaProxy::start(
                    client.clone(),
                    upscale_cache_dir,
                ))
                .map_err(|e| format!("failed to start QuickLook media proxy: {e}"))?,
            );
            let transfers = Arc::new(TransferManager::new(client.clone()));
            let local_thumb_sem = Arc::new(tokio::sync::Semaphore::new(3));

            app.manage(AppState {
                client,
                db,
                thumbs,
                proxy,
                transfers,
                upscaler,
                local_thumb_sem,
            });
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::auth_status,
            commands::auth_save_token,
            commands::auth_clear_token,
            commands::get_profile,
            commands::get_drive_info,
            commands::list_folder,
            commands::get_cached_folder,
            commands::get_cached_special_view,
            commands::list_special_view,
            commands::list_cross_category_files,
            commands::list_trash_folder,
            commands::get_trash_count,
            commands::empty_trash,
            commands::cancel_actions,
            commands::get_video_orientations,
            commands::get_video_metadata,
            commands::save_video_metadata,
            commands::search_files,
            commands::get_view_all_items,
            commands::pick_random_media,
            commands::list_categories,
            commands::create_category,
            commands::update_category,
            commands::delete_category,
            commands::get_quicklook_info,
            commands::read_text_preview,
            commands::save_text_file,
            commands::create_folder,
            commands::set_folder_color,
            commands::rename_item,
            commands::move_items,
            commands::copy_items,
            commands::duplicate_item,
            commands::duplicate_items,
            commands::trash_items,
            commands::restore_trash_items,
            commands::permanently_delete_trash_items,
            commands::toggle_favorite,
            commands::set_items_favorite,
            commands::set_item_category,
            commands::set_items_category,
            commands::upload_local_paths,
            commands::download_items,
            commands::download_and_open,
            commands::cancel_transfer,
            commands::get_local_thumbnail,
            commands::get_preferences,
            commands::save_preferences,
            commands::get_pinned_spaces,
            commands::save_pinned_spaces,
            commands::get_cache_stats,
            commands::clear_thumb_cache,
            commands::get_storage_analytics,
            commands::upscale_image,
            commands::cancel_upscale,
            commands::save_upscaled_local,
            commands::upload_upscaled_kdrive,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Orvian");
}
