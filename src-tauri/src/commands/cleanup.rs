use crate::state::AppState;
use orvian_core::api::models::{CleanupFileItem, CleanupReport, EmptyFolderItem};
use orvian_core::cleanup::{
    build_duplicate_groups, compute_dhash_64, exact_duplicate_ids, is_image_item,
    is_visual_candidate,
};
use orvian_core::error::AppError;
use serde::Serialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use super::handle_auth_err;

const MAX_DIRS: u64 = 5_000;
const MAX_FILES: u64 = 100_000;
const MAX_VISUAL_THUMBS: usize = 1_500;
const DIR_CONCURRENCY: usize = 8;
const THUMB_CONCURRENCY: usize = 8;
const PAGE_LIMIT: u32 = 200;
const PROGRESS_THROTTLE: Duration = Duration::from_millis(120);

fn active_cleanup_cancel() -> &'static Mutex<Option<Arc<AtomicBool>>> {
    static ACTIVE: OnceLock<Mutex<Option<Arc<AtomicBool>>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(None))
}

fn begin_cleanup_scan_token(slot: &Mutex<Option<Arc<AtomicBool>>>) -> Arc<AtomicBool> {
    let mut active = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = active.as_ref() {
        prev.store(true, Ordering::SeqCst);
    }
    let token = Arc::new(AtomicBool::new(false));
    *active = Some(Arc::clone(&token));
    token
}

fn cancel_active_cleanup_token(slot: &Mutex<Option<Arc<AtomicBool>>>) {
    let active = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(token) = active.as_ref() {
        token.store(true, Ordering::SeqCst);
    }
}

fn clear_cleanup_scan_token_if_current(
    slot: &Mutex<Option<Arc<AtomicBool>>>,
    token: &Arc<AtomicBool>,
) {
    let mut active = slot.lock().unwrap_or_else(|e| e.into_inner());
    if active.as_ref().is_some_and(|t| Arc::ptr_eq(t, token)) {
        *active = None;
    }
}

fn finish_and_cache_cleanup_report(
    slot: &Mutex<Option<Arc<AtomicBool>>>,
    cache: &Mutex<Option<CleanupReport>>,
    token: &Arc<AtomicBool>,
    report: &CleanupReport,
) -> bool {
    let mut active = slot.lock().unwrap_or_else(|e| e.into_inner());
    let is_current = active.as_ref().is_some_and(|t| Arc::ptr_eq(t, token));
    if is_current {
        *active = None;
    }
    if is_current && !report.cancelled && !token.load(Ordering::SeqCst) {
        let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(report.clone());
        return true;
    }
    false
}

fn cleanup_report_cache() -> &'static Mutex<Option<CleanupReport>> {
    static CACHE: OnceLock<Mutex<Option<CleanupReport>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub(super) fn invalidate_cleanup_report_cache() {
    cancel_active_cleanup_token(active_cleanup_cancel());
    if let Ok(mut guard) = cleanup_report_cache().lock() {
        *guard = None;
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum CleanupScanEvent {
    Progress {
        phase: String,
        scanned_dirs: u64,
        scanned_files: u64,
        processed_thumbs: u64,
        total_thumbs: u64,
    },
}

struct DirTask {
    id: u64,
    name: String,
    parent_id: Option<u64>,
    parent_path: String,
    last_modified_at: Option<i64>,
    color: Option<String>,
    is_root: bool,
}

struct DirScanOutcome {
    task: DirTask,
    child_dirs: Vec<DirTask>,
    files: Vec<CleanupFileItem>,
    total_entries: usize,
    failed: bool,
    page_truncated: bool,
    error: Option<AppError>,
}

fn take_fatal_dir_error(outcome: &mut DirScanOutcome, cancelled: bool) -> Option<AppError> {
    if matches!(outcome.error, Some(AppError::AuthRequired)) {
        return outcome.error.take();
    }
    if outcome.task.is_root && outcome.failed && !cancelled {
        return outcome.error.take();
    }
    None
}

fn join_path(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent} / {name}")
    }
}

#[tauri::command]
pub async fn scan_drive_cleanup(
    app: AppHandle,
    state: State<'_, AppState>,
    root_dir_id: Option<u64>,
    root_name: Option<String>,
    include_visual: bool,
    min_similarity_pct: Option<u8>,
    on_event: Channel<CleanupScanEvent>,
) -> Result<CleanupReport, AppError> {
    let cancel_token = begin_cleanup_scan_token(active_cleanup_cancel());

    let root_id = root_dir_id.unwrap_or(1);
    let root_label = root_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Mon Drive".to_string());
    let min_sim = min_similarity_pct.unwrap_or(90).clamp(50, 100);

    let mut queue: VecDeque<DirTask> = VecDeque::new();
    let mut visited: HashSet<u64> = HashSet::new();
    visited.insert(root_id);
    queue.push_back(DirTask {
        id: root_id,
        name: root_label.clone(),
        parent_id: None,
        parent_path: String::new(),
        last_modified_at: None,
        color: None,
        is_root: true,
    });

    let dir_sem = Arc::new(Semaphore::new(DIR_CONCURRENCY));
    let mut join_set: JoinSet<DirScanOutcome> = JoinSet::new();
    let mut all_files: Vec<CleanupFileItem> = Vec::new();
    let mut empty_folders: Vec<EmptyFolderItem> = Vec::new();
    let mut scanned_dirs: u64 = 0;
    let mut scanned_files: u64 = 0;
    let mut truncated = false;
    let mut cancelled = false;
    let mut last_emit = Instant::now() - PROGRESS_THROTTLE;

    let _ = on_event.send(CleanupScanEvent::Progress {
        phase: "scanning".into(),
        scanned_dirs: 0,
        scanned_files: 0,
        processed_thumbs: 0,
        total_thumbs: 0,
    });

    loop {
        if cancel_token.load(Ordering::Relaxed) {
            cancelled = true;
            join_set.abort_all();
            break;
        }

        while join_set.len() < DIR_CONCURRENCY {
            if scanned_dirs + (join_set.len() as u64) >= MAX_DIRS {
                if !queue.is_empty() {
                    truncated = true;
                }
                break;
            }
            let Some(task) = queue.pop_front() else {
                break;
            };
            let client = state.client.clone();
            let sem = dir_sem.clone();
            let task_cancel = Arc::clone(&cancel_token);
            join_set.spawn(async move {
                let _permit = match sem.acquire_owned().await {
                    Ok(p) => p,
                    Err(_) => {
                        return DirScanOutcome {
                            task,
                            child_dirs: Vec::new(),
                            files: Vec::new(),
                            total_entries: 0,
                            failed: true,
                            page_truncated: false,
                            error: None,
                        };
                    }
                };

                let full_path = join_path(&task.parent_path, &task.name);
                let mut cursor: Option<String> = None;
                let mut child_dirs = Vec::new();
                let mut files = Vec::new();
                let mut total_entries: usize = 0;
                let mut failed = false;
                let mut page_truncated = false;
                let mut error: Option<AppError> = None;
                let mut pages = 0u32;

                loop {
                    if task_cancel.load(Ordering::Relaxed) {
                        failed = true;
                        break;
                    }
                    pages += 1;
                    if pages > 50 {
                        page_truncated = true;
                        break;
                    }
                    match client
                        .list_directory_for_cleanup(task.id, cursor.as_deref(), PAGE_LIMIT)
                        .await
                    {
                        Ok(page) => {
                            total_entries += page.files.len();
                            for item in page.files {
                                if item.kind == "dir" {
                                    child_dirs.push(DirTask {
                                        id: item.id,
                                        name: item.name,
                                        parent_id: Some(task.id),
                                        parent_path: full_path.clone(),
                                        last_modified_at: item.last_modified_at,
                                        color: item.color,
                                        is_root: false,
                                    });
                                } else {
                                    files.push(CleanupFileItem {
                                        id: item.id,
                                        name: item.name,
                                        parent_id: Some(task.id),
                                        parent_path: full_path.clone(),
                                        size: item.size.unwrap_or(0),
                                        last_modified_at: item.last_modified_at,
                                        has_thumbnail: item.has_thumbnail,
                                        mime_type: item.mime_type,
                                        extension_type: item.extension_type,
                                        is_favorite: item.is_favorite,
                                        hash: item.hash,
                                    });
                                }
                            }
                            if page.has_more && page.cursor.is_some() {
                                cursor = page.cursor;
                            } else {
                                break;
                            }
                        }
                        Err(err) => {
                            failed = true;
                            error = Some(err);
                            break;
                        }
                    }
                }

                DirScanOutcome {
                    task,
                    child_dirs,
                    files,
                    total_entries,
                    failed,
                    page_truncated,
                    error,
                }
            });
        }

        let Some(joined) = join_set.join_next().await else {
            break;
        };

        let Ok(mut outcome) = joined else {
            continue;
        };

        if let Some(err) = take_fatal_dir_error(&mut outcome, cancel_token.load(Ordering::SeqCst)) {
            join_set.abort_all();
            clear_cleanup_scan_token_if_current(active_cleanup_cancel(), &cancel_token);
            if matches!(err, AppError::AuthRequired) {
                let _: Result<(), AppError> = handle_auth_err(&app, Err(AppError::AuthRequired));
            }
            return Err(err);
        }

        if cancel_token.load(Ordering::Relaxed) {
            cancelled = true;
            join_set.abort_all();
            break;
        }

        scanned_dirs += 1;
        if outcome.page_truncated {
            truncated = true;
        }

        if !outcome.failed {
            if !outcome.task.is_root && outcome.total_entries == 0 {
                empty_folders.push(EmptyFolderItem {
                    id: outcome.task.id,
                    name: outcome.task.name,
                    parent_id: outcome.task.parent_id,
                    parent_path: outcome.task.parent_path,
                    last_modified_at: outcome.task.last_modified_at,
                    color: outcome.task.color,
                });
            }

            for dir in outcome.child_dirs {
                if visited.insert(dir.id) {
                    if scanned_dirs + (join_set.len() as u64) + (queue.len() as u64) < MAX_DIRS {
                        queue.push_back(dir);
                    } else {
                        truncated = true;
                    }
                }
            }

            for file in outcome.files {
                if scanned_files >= MAX_FILES {
                    truncated = true;
                    break;
                }
                scanned_files += 1;
                all_files.push(file);
            }
        }

        if last_emit.elapsed() >= PROGRESS_THROTTLE {
            last_emit = Instant::now();
            let _ = on_event.send(CleanupScanEvent::Progress {
                phase: "scanning".into(),
                scanned_dirs,
                scanned_files,
                processed_thumbs: 0,
                total_thumbs: 0,
            });
        }

        if scanned_files >= MAX_FILES {
            truncated = true;
            queue.clear();
        }
    }

    let mut visual_hashes: HashMap<u64, u64> = HashMap::new();
    let mut visual_compared: u64 = 0;

    if !cancelled && include_visual {
        let already_exact = exact_duplicate_ids(&all_files);
        let mut candidates: Vec<(u64, u64, bool)> = all_files
            .iter()
            .filter(|f| !already_exact.contains(&f.id) && f.size > 0 && is_visual_candidate(f))
            .map(|f| (f.id, f.size, is_image_item(f)))
            .collect();
        candidates.sort_by(|a, b| b.1.cmp(&a.1));
        if candidates.len() > MAX_VISUAL_THUMBS {
            candidates.truncate(MAX_VISUAL_THUMBS);
            truncated = true;
        }
        let total_thumbs = candidates.len() as u64;
        if total_thumbs > 0 {
            let _ = on_event.send(CleanupScanEvent::Progress {
                phase: "visual".into(),
                scanned_dirs,
                scanned_files,
                processed_thumbs: 0,
                total_thumbs,
            });

            let thumb_sem = Arc::new(Semaphore::new(THUMB_CONCURRENCY));
            let mut thumb_jobs: JoinSet<Option<(u64, u64)>> = JoinSet::new();
            let mut iter = candidates.into_iter();
            let mut processed_thumbs: u64 = 0;
            last_emit = Instant::now() - PROGRESS_THROTTLE;

            loop {
                if cancel_token.load(Ordering::Relaxed) {
                    cancelled = true;
                    thumb_jobs.abort_all();
                    break;
                }
                while thumb_jobs.len() < THUMB_CONCURRENCY {
                    let Some((fid, _sz, is_img)) = iter.next() else {
                        break;
                    };
                    let thumbs = state.thumbs.clone();
                    let sem = thumb_sem.clone();
                    let task_cancel = Arc::clone(&cancel_token);
                    thumb_jobs.spawn(async move {
                        let _permit = sem.acquire_owned().await.ok()?;
                        if task_cancel.load(Ordering::Relaxed) {
                            return None;
                        }
                        let (bytes, _ct) = thumbs
                            .get_or_fetch_ex(fid, 400, 400, is_img, false)
                            .await
                            .ok()?;
                        let hash = tokio::task::spawn_blocking(move || compute_dhash_64(&bytes))
                            .await
                            .ok()??;
                        Some((fid, hash))
                    });
                }

                let Some(res) = thumb_jobs.join_next().await else {
                    break;
                };
                processed_thumbs += 1;
                if let Ok(Some((fid, hash))) = res {
                    visual_hashes.insert(fid, hash);
                    visual_compared += 1;
                }
                if last_emit.elapsed() >= PROGRESS_THROTTLE || processed_thumbs == total_thumbs {
                    last_emit = Instant::now();
                    let _ = on_event.send(CleanupScanEvent::Progress {
                        phase: "visual".into(),
                        scanned_dirs,
                        scanned_files,
                        processed_thumbs,
                        total_thumbs,
                    });
                }
            }
        }
    }

    let duplicate_groups = build_duplicate_groups(all_files, &visual_hashes, min_sim);
    let total_reclaimable_bytes = duplicate_groups
        .iter()
        // Name + size groups are unverified candidates and must not contribute
        // to the space presented as safely reclaimable.
        .filter(|g| g.match_kind != "name_size")
        .map(|g| g.reclaimable_bytes)
        .fold(0u64, u64::saturating_add);

    empty_folders.sort_by(|a, b| {
        a.parent_path
            .cmp(&b.parent_path)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let scanned_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    if cancel_token.load(Ordering::SeqCst) {
        cancelled = true;
    }

    let report = CleanupReport {
        root_dir_id: root_id,
        root_name: root_label,
        scanned_dirs,
        scanned_files,
        visual_compared,
        total_reclaimable_bytes,
        duplicate_groups,
        empty_folders,
        truncated,
        cancelled,
        scanned_at,
    };

    finish_and_cache_cleanup_report(
        active_cleanup_cancel(),
        cleanup_report_cache(),
        &cancel_token,
        &report,
    );

    Ok(report)
}

#[tauri::command]
pub async fn cancel_cleanup_scan() -> Result<(), AppError> {
    cancel_active_cleanup_token(active_cleanup_cancel());
    Ok(())
}

#[tauri::command]
pub async fn get_cached_cleanup_report() -> Result<Option<CleanupReport>, AppError> {
    let report = cleanup_report_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_report(root_dir_id: u64, scanned_files: u64, cancelled: bool) -> CleanupReport {
        CleanupReport {
            root_dir_id,
            root_name: "Mon Drive".into(),
            scanned_dirs: 1,
            scanned_files,
            visual_compared: 0,
            total_reclaimable_bytes: 0,
            duplicate_groups: vec![],
            empty_folders: vec![],
            truncated: false,
            cancelled,
            scanned_at: 1,
        }
    }

    fn sample_outcome(is_root: bool, failed: bool, error: Option<AppError>) -> DirScanOutcome {
        DirScanOutcome {
            task: DirTask {
                id: if is_root { 1 } else { 2 },
                name: if is_root { "Mon Drive" } else { "Sub" }.into(),
                parent_id: if is_root { None } else { Some(1) },
                parent_path: String::new(),
                last_modified_at: None,
                color: None,
                is_root,
            },
            child_dirs: vec![],
            files: vec![],
            total_entries: 0,
            failed,
            error,
        }
    }

    #[test]
    fn cleanup_cancel_is_per_scan_and_superseded_scan_cannot_overwrite_cache() {
        let slot = Mutex::new(None);
        let cache = Mutex::new(Some(sample_report(1, 42, false)));

        let tok1 = begin_cleanup_scan_token(&slot);
        assert!(!tok1.load(Ordering::SeqCst));

        // Starting scan 2 must cancel scan 1 and issue an independent active token.
        let tok2 = begin_cleanup_scan_token(&slot);
        assert!(tok1.load(Ordering::SeqCst));
        assert!(!tok2.load(Ordering::SeqCst));

        // Even if scan 1 tries to commit an uncancelled report, it must NOT overwrite
        // the cache or clear scan 2's active token.
        assert!(!finish_and_cache_cleanup_report(
            &slot,
            &cache,
            &tok1,
            &sample_report(1, 1, false),
        ));
        assert_eq!(cache.lock().unwrap().as_ref().unwrap().scanned_files, 42);
        assert!(Arc::ptr_eq(slot.lock().unwrap().as_ref().unwrap(), &tok2));

        // Explicit cancel flips only the active token (tok2), and a cancelled report
        // must not overwrite the cache.
        cancel_active_cleanup_token(&slot);
        assert!(tok2.load(Ordering::SeqCst));
        assert!(!finish_and_cache_cleanup_report(
            &slot,
            &cache,
            &tok2,
            &sample_report(1, 5, false),
        ));
        assert_eq!(cache.lock().unwrap().as_ref().unwrap().scanned_files, 42);
        assert!(slot.lock().unwrap().is_none());

        // A fresh scan 3 that completes without cancellation updates the cache cleanly.
        let tok3 = begin_cleanup_scan_token(&slot);
        assert!(finish_and_cache_cleanup_report(
            &slot,
            &cache,
            &tok3,
            &sample_report(1, 99, false),
        ));
        assert_eq!(cache.lock().unwrap().as_ref().unwrap().scanned_files, 99);
        assert!(slot.lock().unwrap().is_none());
    }

    #[test]
    fn root_dir_failure_returns_error_without_affecting_sub_dir_resilience() {
        let mut root_net_err =
            sample_outcome(true, true, Some(AppError::Network("timeout".into())));
        let err = take_fatal_dir_error(&mut root_net_err, false)
            .expect("root directory error must propagate");
        assert!(matches!(err, AppError::Network(_)));

        let mut root_cancelled =
            sample_outcome(true, true, Some(AppError::Network("aborted".into())));
        assert!(take_fatal_dir_error(&mut root_cancelled, true).is_none());

        let mut sub_net_err =
            sample_outcome(false, true, Some(AppError::Network("timeout".into())));
        assert!(take_fatal_dir_error(&mut sub_net_err, false).is_none());

        let mut sub_auth_err = sample_outcome(false, true, Some(AppError::AuthRequired));
        assert!(matches!(
            take_fatal_dir_error(&mut sub_auth_err, false),
            Some(AppError::AuthRequired)
        ));
    }
}
