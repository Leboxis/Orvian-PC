use crate::state::AppState;
use orvian_core::api::client::KDriveClient;
use orvian_core::api::models::{FileItem, StorageAnalytics, StorageCategoryStats};
use orvian_core::cache::db::CacheDb;
use orvian_core::error::AppError;
use orvian_core::transfers::TransferEvent;
use orvian_core::upscale::{UpscaleEvent, UpscaleScale};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, State};

use super::handle_auth_err;

const STORAGE_ANALYTICS_TTL: std::time::Duration = std::time::Duration::from_secs(60);

fn storage_analytics_cache(
) -> &'static std::sync::Mutex<Option<(std::time::Instant, StorageAnalytics)>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<Option<(std::time::Instant, StorageAnalytics)>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(None))
}

fn storage_refresh_inflight() -> &'static AtomicBool {
    static INFLIGHT: AtomicBool = AtomicBool::new(false);
    &INFLIGHT
}

pub(super) fn invalidate_storage_analytics_cache() {
    if let Ok(mut guard) = storage_analytics_cache().lock() {
        *guard = None;
    }
}

fn classify_storage_bucket(item: &FileItem) -> &'static str {
    if let Some(ext_type) = item.extension_type.as_deref() {
        match ext_type {
            "video" => return "video",
            "image" => return "image",
            "audio" => return "audio",
            "archive" => return "archive",
            "pdf" | "text" | "spreadsheet" | "presentation" | "code" | "diagram" | "ebook" => {
                return "documents";
            }
            _ => {}
        }
    }
    if let Some(mime) = item.mime_type.as_deref() {
        if mime.starts_with("video/") {
            return "video";
        }
        if mime.starts_with("image/") {
            return "image";
        }
        if mime.starts_with("audio/") {
            return "audio";
        }
        if mime == "application/pdf"
            || mime.starts_with("text/")
            || mime.contains("word")
            || mime.contains("excel")
            || mime.contains("spreadsheet")
            || mime.contains("presentation")
            || mime.contains("document")
        {
            return "documents";
        }
        if mime.contains("zip")
            || mime.contains("tar")
            || mime.contains("rar")
            || mime.contains("7z")
            || mime.contains("gzip")
            || mime.contains("compressed")
        {
            return "archive";
        }
    }
    let ext = item
        .name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v" | "wmv" | "flv" | "mpeg" | "mpg" | "ts" => {
            "video"
        }
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "avif" | "bmp" | "svg" | "heic" | "tiff"
        | "raw" | "cr2" | "nef" | "psd" => "image",
        "mp3" | "wav" | "flac" | "ogg" | "m4a" | "aac" | "opus" | "wma" => "audio",
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "iso" | "dmg" => "archive",
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp"
        | "txt" | "md" | "csv" | "json" | "xml" | "html" | "epub" | "rtf" => "documents",
        _ => "other",
    }
}

async fn fetch_fresh_storage_analytics(
    app: &AppHandle,
    client: &Arc<KDriveClient>,
    db: &Arc<CacheDb>,
) -> Result<StorageAnalytics, AppError> {
    let (
        drive_res,
        largest_res,
        top_video,
        top_image,
        top_docs,
        top_archive,
        top_audio,
        history_res,
    ) = tokio::join!(
        client.get_drive_info(),
        client.list_largest_files(10_000),
        client.list_largest_by_types(&["video"], 100),
        client.list_largest_by_types(&["image"], 100),
        client.list_largest_by_types(
            &[
                "pdf",
                "text",
                "spreadsheet",
                "presentation",
                "code",
                "diagram",
                "ebook"
            ],
            100
        ),
        client.list_largest_by_types(&["archive"], 100),
        client.list_largest_by_types(&["audio"], 100),
        client.get_size_statistics(30),
    );

    let drive = handle_auth_err(app, drive_res)?;
    let largest = handle_auth_err(app, largest_res)?;
    let history = history_res.unwrap_or_default();

    let meta: [(&str, &str, &str); 6] = [
        ("video", "Vidéos", "#389BFF"),
        ("image", "Images", "#FF007A"),
        ("documents", "Documents", "#10B981"),
        ("archive", "Archives", "#E85D22"),
        ("audio", "Audio", "#8B5CF6"),
        ("other", "Autres", "#6B7280"),
    ];

    let mut buckets: std::collections::HashMap<&str, (u64, u64, Vec<FileItem>)> =
        std::collections::HashMap::new();
    for (k, _, _) in &meta {
        buckets.insert(*k, (0, 0, Vec::new()));
    }

    let mut seen_ids = std::collections::HashSet::new();
    let mut analyzed_bytes = 0u64;
    let mut analyzed_files = 0u64;

    for item in largest {
        if !seen_ids.insert(item.id) {
            continue;
        }
        let sz = item.size.unwrap_or(0);
        analyzed_bytes = analyzed_bytes.saturating_add(sz);
        analyzed_files += 1;
        let bkey = classify_storage_bucket(&item);
        if let Some(entry) = buckets.get_mut(bkey) {
            entry.0 = entry.0.saturating_add(sz);
            entry.1 += 1;
            entry.2.push(item);
        }
    }

    let per_type_top: [(&str, Vec<FileItem>); 5] = [
        ("video", top_video.unwrap_or_default()),
        ("image", top_image.unwrap_or_default()),
        ("documents", top_docs.unwrap_or_default()),
        ("archive", top_archive.unwrap_or_default()),
        ("audio", top_audio.unwrap_or_default()),
    ];

    for (bkey, extra_files) in per_type_top {
        if let Some(entry) = buckets.get_mut(bkey) {
            for item in extra_files {
                let sz = item.size.unwrap_or(0);
                if seen_ids.insert(item.id) {
                    analyzed_bytes = analyzed_bytes.saturating_add(sz);
                    analyzed_files += 1;
                    entry.0 = entry.0.saturating_add(sz);
                    entry.1 += 1;
                }
                if !entry.2.iter().any(|existing| existing.id == item.id) {
                    entry.2.push(item);
                }
            }
        }
    }

    let mut categories: Vec<StorageCategoryStats> = meta
        .iter()
        .map(|(k, label, color)| {
            let (total_bytes, file_count, mut files) = buckets.remove(*k).unwrap_or_default();
            files.sort_by(|a, b| b.size.unwrap_or(0).cmp(&a.size.unwrap_or(0)));
            files.truncate(6);
            StorageCategoryStats {
                key: (*k).to_string(),
                label: (*label).to_string(),
                color: (*color).to_string(),
                total_bytes,
                file_count,
                top_files: files,
            }
        })
        .collect();

    categories.sort_by_key(|a| std::cmp::Reverse(a.total_bytes));

    let analytics = StorageAnalytics {
        drive_size: drive.size,
        used_size: drive.used_size,
        analyzed_bytes,
        analyzed_files,
        categories,
        history,
    };
    if let Ok(mut guard) = storage_analytics_cache().lock() {
        *guard = Some((std::time::Instant::now(), analytics.clone()));
    }
    let _ = db.set_storage_analytics(&analytics);
    Ok(analytics)
}

#[tauri::command]
pub async fn get_storage_analytics(
    app: AppHandle,
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<StorageAnalytics, AppError> {
    let force = force_refresh.unwrap_or(false);
    if !force {
        if let Ok(guard) = storage_analytics_cache().lock() {
            if let Some((ts, cached)) = guard.as_ref() {
                if ts.elapsed() < STORAGE_ANALYTICS_TTL {
                    return Ok(cached.clone());
                }
            }
        }

        if let Ok(Some(persisted)) = state.db.get_storage_analytics() {
            if !storage_refresh_inflight().swap(true, Ordering::AcqRel) {
                let app_bg = app.clone();
                let client_bg = state.client.clone();
                let db_bg = state.db.clone();
                tokio::spawn(async move {
                    struct RefreshGuard;
                    impl Drop for RefreshGuard {
                        fn drop(&mut self) {
                            storage_refresh_inflight().store(false, Ordering::Release);
                        }
                    }
                    let _guard = RefreshGuard;
                    let res = fetch_fresh_storage_analytics(&app_bg, &client_bg, &db_bg).await;
                    if let Ok(fresh) = res {
                        let _ = app_bg.emit("storage-analytics-updated", fresh);
                    }
                });
            }
            return Ok(persisted);
        }
    }

    fetch_fresh_storage_analytics(&app, &state.client, &state.db).await
}

#[derive(Serialize)]
pub struct UpscaleResult {
    pub token: String,
    pub preview_url: String,
    pub width: u32,
    pub height: u32,
    pub orig_width: u32,
    pub orig_height: u32,
    pub scale: u8,
    pub backend: String,
    pub elapsed_ms: u64,
    pub bytes_len: u64,
}

#[tauri::command]
pub async fn upscale_image(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: u64,
    scale: u8,
    on_event: Channel<UpscaleEvent>,
) -> Result<UpscaleResult, AppError> {
    let parsed_scale = UpscaleScale::from_u8(scale)?;
    let raw_bytes = handle_auth_err(&app, state.client.fetch_raw_file_bytes(file_id).await)?;
    let out = state
        .upscaler
        .upscale_bytes(raw_bytes, parsed_scale, move |ev| {
            let _ = on_event.send(ev);
        })
        .await?;
    let preview_url = state.proxy.url_for_upscaled(&out.token);
    Ok(UpscaleResult {
        token: out.token,
        preview_url,
        width: out.width,
        height: out.height,
        orig_width: out.orig_width,
        orig_height: out.orig_height,
        scale: out.scale,
        backend: out.backend,
        elapsed_ms: out.elapsed_ms,
        bytes_len: out.bytes_len,
    })
}

#[tauri::command]
pub async fn cancel_upscale(state: State<'_, AppState>) -> Result<(), AppError> {
    state.upscaler.cancel_active();
    Ok(())
}

#[tauri::command]
pub async fn save_upscaled_local(
    state: State<'_, AppState>,
    token: String,
    dest_path: String,
) -> Result<(), AppError> {
    let trimmed = dest_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::InvalidInput("Chemin de destination vide ou invalide.".into()));
    }
    let dest = PathBuf::from(trimmed);
    if !dest.is_absolute() {
        return Err(AppError::InvalidInput("Le chemin de destination doit être absolu.".into()));
    }
    let is_png = dest
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if !is_png {
        return Err(AppError::InvalidInput("Le fichier de destination doit être un .png.".into()));
    }
    let Some(parent) = dest.parent() else {
        return Err(AppError::InvalidInput("Dossier parent invalide.".into()));
    };
    if !tokio::fs::metadata(parent).await.is_ok_and(|m| m.is_dir()) {
        return Err(AppError::InvalidInput("Le dossier de destination n'existe pas.".into()));
    }
    let src = state.upscaler.resolve_cached_path(&token)?;
    tokio::fs::copy(&src, dest).await?;
    Ok(())
}

fn sanitize_upscaled_filename(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim().trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.chars().any(|c| {
            matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0')
                || (c as u32) < 0x20
        })
    {
        return Err(AppError::InvalidInput("Nom de fichier invalide.".into()));
    }
    let stem = trimmed.split('.').next().unwrap_or("").to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    ) {
        return Err(AppError::InvalidInput("Nom de fichier réservé par le système.".into()));
    }
    Ok(trimmed.to_string())
}

struct StageDirGuard(PathBuf);

impl Drop for StageDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn stage_upscaled_file(
    src: &std::path::Path,
    stage_dir: &std::path::Path,
    safe_name: &str,
) -> Result<(PathBuf, StageDirGuard), AppError> {
    tokio::fs::create_dir_all(stage_dir).await?;
    let guard = StageDirGuard(stage_dir.to_path_buf());
    let staged_file = stage_dir.join(safe_name);
    tokio::fs::copy(src, &staged_file).await?;
    Ok((staged_file, guard))
}

#[tauri::command]
pub async fn upload_upscaled_kdrive(
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
    parent_id: u64,
    filename: String,
    transfer_id: String,
    on_event: Channel<TransferEvent>,
) -> Result<(), AppError> {
    let src = state.upscaler.resolve_cached_path(&token)?;
    let safe_name = sanitize_upscaled_filename(&filename)?;
    let conflict = state.db.get_preferences()?.conflict_policy;

    static STAGE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = STAGE_SEQ.fetch_add(1, Ordering::Relaxed);
    let stage_dir = std::env::temp_dir().join(format!("orvian-up-{token}-{seq}"));
    let (staged_file, _stage_guard) = stage_upscaled_file(&src, &stage_dir, &safe_name).await?;

    let res = handle_auth_err(
        &app,
        state
            .transfers
            .upload_paths(
                transfer_id,
                vec![staged_file],
                parent_id,
                conflict,
                move |ev| {
                    let _ = on_event.send(ev);
                },
            )
            .await,
    );

    drop(_stage_guard);
    if res.is_ok() {
        let _ = state.db.invalidate_directory_files(parent_id);
        let _ = state.db.invalidate_special_views();
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sanitize_upscaled_filename_allows_double_dot_inside_name() {
        assert_eq!(
            sanitize_upscaled_filename("vacances..2024_x2.png").unwrap(),
            "vacances..2024_x2.png"
        );
        assert!(sanitize_upscaled_filename(".").is_err());
        assert!(sanitize_upscaled_filename("..").is_err());
        assert!(sanitize_upscaled_filename("").is_err());
        assert!(sanitize_upscaled_filename("a/b.png").is_err());
        assert!(sanitize_upscaled_filename("a\\b.png").is_err());
    }

    #[tokio::test]
    async fn test_stage_upscaled_file_cleans_stage_dir_on_copy_error() {
        let base = std::env::temp_dir().join(format!("orvian-test-stage-{}", std::process::id()));
        let stage_dir = base.join("stage");
        let missing_src = base.join("does-not-exist.png");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();

        let err = stage_upscaled_file(&missing_src, &stage_dir, "out.png").await;
        let existed_after_err = stage_dir.exists();
        let _ = std::fs::remove_dir_all(&base);

        assert!(err.is_err());
        assert!(
            !existed_after_err,
            "stage_dir should be removed when copy fails"
        );
    }
}
