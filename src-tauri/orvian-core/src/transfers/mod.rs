use crate::api::client::KDriveClient;
use crate::error::AppError;
use crate::DRIVE_ID;
use bytes::Bytes;
use futures_util::StreamExt;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use walkdir::WalkDir;

pub const DIRECT_UPLOAD_THRESHOLD: u64 = 95 * 1024 * 1024;
pub const CHUNK_SIZE: usize = 8 * 1024 * 1024;
const CHUNK_MAX_ATTEMPTS: u32 = 3;
const MAX_CONCURRENT_FILES: usize = 3;
const MAX_CONCURRENT_CHUNKS: usize = 4;
const PROGRESS_EMIT_INTERVAL_MS: u64 = 60;

fn file_last_modified_secs(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0)
        })
}

fn is_transient_upload_err(err: &AppError) -> bool {
    match err {
        AppError::Network(_) => true,
        AppError::Api { status, .. } => *status == 0 || *status == 408 || *status == 429 || *status >= 500,
        _ => false,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum TransferEvent {
    Started {
        id: String,
        name: String,
        kind: String,
        total: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        local_path: Option<String>,
    },
    Progress {
        id: String,
        name: String,
        kind: String,
        loaded: u64,
        total: u64,
    },
    Completed {
        id: String,
        saved_path: Option<String>,
    },
    Failed {
        id: String,
        error: String,
    },
    Cancelled {
        id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlannedEntry {
    Dir {
        root_idx: usize,
        rel_path: PathBuf,
    },
    File {
        root_idx: usize,
        abs_path: PathBuf,
        rel_parent: PathBuf,
        name: String,
        size: u64,
    },
}

#[derive(Debug)]
struct PlanIssue {
    root_idx: usize,
    path: PathBuf,
    error: String,
}

impl PlanIssue {
    fn app_error(&self) -> AppError {
        AppError::Io(format!("Impossible de lire {}: {}", self.path.display(), self.error))
    }
}

fn plan_local_tree_partial(roots: &[PathBuf]) -> (Vec<PlannedEntry>, Vec<PlanIssue>) {
    let mut issues = Vec::new();
    let mut dirs: Vec<(usize, usize, PathBuf)> = Vec::new();
    let mut files: Vec<PlannedEntry> = Vec::new();

    for (root_idx, root) in roots.iter().enumerate() {
        let meta = match std::fs::metadata(root) {
            Ok(meta) => meta,
            Err(error) => {
                issues.push(PlanIssue {
                    root_idx,
                    path: root.clone(),
                    error: error.to_string(),
                });
                continue;
            }
        };
        if meta.is_file() {
            let name = root
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("file")
                .to_string();
            files.push(PlannedEntry::File {
                root_idx,
                abs_path: root.clone(),
                rel_parent: PathBuf::new(),
                name,
                size: meta.len(),
            });
            continue;
        }

        let base_parent = root.parent().unwrap_or_else(|| Path::new(""));
        for entry in WalkDir::new(root) {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    issues.push(PlanIssue {
                        root_idx,
                        path: error.path().unwrap_or(root).to_path_buf(),
                        error: error.to_string(),
                    });
                    continue;
                }
            };
            let rel = entry
                .path()
                .strip_prefix(base_parent)
                .unwrap_or(entry.path())
                .to_path_buf();
            if entry.file_type().is_dir() {
                dirs.push((entry.depth(), root_idx, rel));
            } else if entry.file_type().is_file() {
                let sz = match entry.metadata() {
                    Ok(metadata) => metadata.len(),
                    Err(error) => {
                        issues.push(PlanIssue {
                            root_idx,
                            path: entry.path().to_path_buf(),
                            error: error.to_string(),
                        });
                        continue;
                    }
                };
                let name = entry.file_name().to_string_lossy().to_string();
                let rel_parent = rel.parent().unwrap_or_else(|| Path::new("")).to_path_buf();
                files.push(PlannedEntry::File {
                    root_idx,
                    abs_path: entry.path().to_path_buf(),
                    rel_parent,
                    name,
                    size: sz,
                });
            }
        }
    }

    dirs.sort_by_key(|(d, r, p)| (*d, *r, p.clone()));
    let mut plan: Vec<PlannedEntry> = dirs
        .into_iter()
        .map(|(_, root_idx, rel_path)| PlannedEntry::Dir { root_idx, rel_path })
        .collect();
    plan.extend(files);
    (plan, issues)
}

pub fn plan_local_tree(roots: &[PathBuf]) -> Result<Vec<PlannedEntry>, AppError> {
    let (plan, issues) = plan_local_tree_partial(roots);
    if let Some(issue) = issues.first() {
        return Err(issue.app_error());
    }
    Ok(plan)
}

pub fn should_use_session_upload(size: u64) -> bool {
    size > DIRECT_UPLOAD_THRESHOLD
}

fn combine_upload_errors(mut errors: Vec<AppError>) -> AppError {
    if errors
        .iter()
        .any(|error| matches!(error, AppError::AuthRequired))
    {
        return AppError::AuthRequired;
    }
    if errors.len() == 1 {
        return errors.remove(0);
    }
    let details = errors
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(" | ");
    AppError::Io(format!(
        "{} envois ont échoué ; les autres fichiers ont été traités : {details}",
        errors.len()
    ))
}

pub fn sanitize_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        return "download".to_string();
    }
    let stem = trimmed.split('.').next().unwrap_or("").to_ascii_uppercase();
    let is_reserved = matches!(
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
    );
    if is_reserved {
        format!("_{trimmed}")
    } else {
        trimmed.to_string()
    }
}

pub struct TransferManager {
    client: Arc<KDriveClient>,
    active: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

impl TransferManager {
    pub fn new(client: Arc<KDriveClient>) -> Self {
        Self {
            client,
            active: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn register(&self, id: &str) -> CancellationToken {
        let tok = CancellationToken::new();
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_string(), tok.clone());
        tok
    }

    fn unregister(&self, id: &str) {
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
    }

    pub fn cancel(&self, transfer_id: &str) -> bool {
        if let Some(tok) = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(transfer_id)
        {
            tok.cancel();
            true
        } else {
            false
        }
    }

    pub async fn upload_paths<F>(
        &self,
        transfer_id: String,
        paths: Vec<PathBuf>,
        dest_dir_id: u64,
        conflict: String,
        emit: F,
    ) -> Result<(), AppError>
    where
        F: Fn(TransferEvent) + Send + Sync + 'static,
    {
        let cancel = self.register(&transfer_id);
        let emit = Arc::new(emit);
        let per_file_emitted = Arc::new(AtomicBool::new(false));
        let res = self
            .upload_paths_inner(
                &transfer_id,
                paths,
                dest_dir_id,
                &conflict,
                &cancel,
                &emit,
                &per_file_emitted,
            )
            .await;
        self.unregister(&transfer_id);
        if !per_file_emitted.load(Ordering::Relaxed) {
            let emit_event = |ev| (emit.as_ref())(ev);
            match &res {
                Ok(()) => emit_event(TransferEvent::Completed {
                    id: transfer_id,
                    saved_path: None,
                }),
                Err(AppError::Cancelled) => {
                    emit_event(TransferEvent::Cancelled { id: transfer_id })
                }
                Err(e) => emit_event(TransferEvent::Failed {
                    id: transfer_id,
                    error: e.to_string(),
                }),
            }
        }
        res
    }

    async fn upload_paths_inner<F>(
        &self,
        transfer_id: &str,
        paths: Vec<PathBuf>,
        dest_dir_id: u64,
        conflict: &str,
        cancel: &CancellationToken,
        emit: &Arc<F>,
        per_file_emitted: &Arc<AtomicBool>,
    ) -> Result<(), AppError>
    where
        F: Fn(TransferEvent) + Send + Sync + 'static,
    {
        let paths_for_plan = paths.clone();
        let (plan, plan_issues) =
            tokio::task::spawn_blocking(move || plan_local_tree_partial(&paths_for_plan))
                .await
                .map_err(|e| AppError::Io(format!("Planification d'envoi interrompue: {e}")))?;
        let mut errors: Vec<AppError> = Vec::new();
        for (issue_idx, issue) in plan_issues.into_iter().enumerate() {
            let issue_id = format!("{transfer_id}#plan-{}-{}", issue.root_idx, issue_idx);
            let issue_name = issue
                .path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("Fichier illisible")
                .to_string();
            per_file_emitted.store(true, Ordering::Relaxed);
            (emit.as_ref())(TransferEvent::Started {
                id: issue_id.clone(),
                name: issue_name,
                kind: "upload".into(),
                total: 0,
                local_path: Some(issue.path.to_string_lossy().to_string()),
            });
            let error = issue.app_error();
            (emit.as_ref())(TransferEvent::Failed {
                id: issue_id,
                error: error.to_string(),
            });
            errors.push(error);
        }
        let mut dir_map: HashMap<(usize, PathBuf), u64> = HashMap::new();
        let mut planned_files = Vec::new();

        for entry in plan {
            if cancel.is_cancelled() {
                return Err(AppError::Cancelled);
            }
            match entry {
                PlannedEntry::Dir { root_idx, rel_path } => {
                    let parent_rel = rel_path.parent().unwrap_or_else(|| Path::new("")).to_path_buf();
                    let parent_id = if parent_rel.as_os_str().is_empty() {
                        dest_dir_id
                    } else {
                        *dir_map.get(&(root_idx, parent_rel)).unwrap_or(&dest_dir_id)
                    };
                    let name = rel_path
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Dossier");
                    let created = tokio::select! {
                        _ = cancel.cancelled() => return Err(AppError::Cancelled),
                        r = self.client.create_directory(parent_id, name, None) => r?,
                    };
                    dir_map.insert((root_idx, rel_path), created.id);
                }
                PlannedEntry::File {
                    root_idx,
                    abs_path,
                    rel_parent,
                    name,
                    size,
                } => {
                    let parent_id = if rel_parent.as_os_str().is_empty() {
                        dest_dir_id
                    } else {
                        *dir_map.get(&(root_idx, rel_parent)).unwrap_or(&dest_dir_id)
                    };
                    planned_files.push((abs_path, parent_id, name, size));
                }
            }
        }

        if planned_files.is_empty() {
            if !errors.is_empty() {
                return Err(combine_upload_errors(errors));
            }
            let label = paths
                .first()
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str())
                .unwrap_or("Import")
                .to_string();
            (emit.as_ref())(TransferEvent::Started {
                id: transfer_id.into(),
                name: label,
                kind: "upload".into(),
                total: 0,
                local_path: None,
            });
            return Ok(());
        }

        let file_count = planned_files.len();
        let file_sem = Arc::new(Semaphore::new(MAX_CONCURRENT_FILES));
        let mut file_tasks = tokio::task::JoinSet::new();

        for (idx, (abs_path, parent_id, name, size)) in planned_files.into_iter().enumerate() {
            let client = self.client.clone();
            let active_map = self.active.clone();
            let batch_cancel = cancel.clone();
            let file_cancel = cancel.child_token();
            let emit = emit.clone();
            let per_file_emitted = per_file_emitted.clone();
            let file_sem = file_sem.clone();
            let file_tx_id = if file_count > 1 {
                format!("{transfer_id}#{idx}")
            } else {
                transfer_id.to_string()
            };
            let conflict = conflict.to_string();

            file_tasks.spawn(async move {
                let _permit = tokio::select! {
                    biased;
                    _ = batch_cancel.cancelled() => return Err(AppError::Cancelled),
                    p = file_sem.acquire_owned() => p.map_err(|e| AppError::Network(e.to_string()))?,
                };
                if file_cancel.is_cancelled() {
                    return Err(AppError::Cancelled);
                }

                active_map
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(file_tx_id.clone(), file_cancel.clone());
                per_file_emitted.store(true, Ordering::Relaxed);
                (emit.as_ref())(TransferEvent::Started {
                    id: file_tx_id.clone(),
                    name: name.clone(),
                    kind: "upload".into(),
                    total: size,
                    local_path: Some(abs_path.to_string_lossy().to_string()),
                });

                let file_loaded = Arc::new(AtomicU64::new(0));
                let upload_outcome: Result<(), AppError> = async {
                    let meta_path = abs_path.clone();
                    let last_modified_at =
                        tokio::task::spawn_blocking(move || file_last_modified_secs(&meta_path))
                            .await
                            .unwrap_or(0);
                    let mut use_session = should_use_session_upload(size);

                    if !use_session {
                        let progress_emit = emit.clone();
                        let progress_id = file_tx_id.clone();
                        let progress_name = name.clone();
                        let loaded_ref = file_loaded.clone();
                        let last_sent = Arc::new(AtomicU64::new(0));
                        let start_instant = std::time::Instant::now();
                        let last_emit_ms = Arc::new(AtomicU64::new(0));
                        let direct_res = tokio::select! {
                            _ = file_cancel.cancelled() => return Err(AppError::Cancelled),
                            r = client.upload_direct_stream(
                                parent_id,
                                &name,
                                &conflict,
                                last_modified_at,
                                &abs_path,
                                size,
                                move |sent| {
                                    let prev = last_sent.swap(sent, Ordering::Relaxed);
                                    let delta = sent.saturating_sub(prev);
                                    let cur = loaded_ref.fetch_add(delta, Ordering::Relaxed) + delta;
                                    let elapsed_ms = start_instant.elapsed().as_millis() as u64;
                                    let prev_emit = last_emit_ms.load(Ordering::Relaxed);
                                    if elapsed_ms.saturating_sub(prev_emit) >= PROGRESS_EMIT_INTERVAL_MS
                                        && last_emit_ms
                                            .compare_exchange(
                                                prev_emit,
                                                elapsed_ms,
                                                Ordering::Relaxed,
                                                Ordering::Relaxed,
                                            )
                                            .is_ok()
                                    {
                                        (progress_emit.as_ref())(TransferEvent::Progress {
                                            id: progress_id.clone(),
                                            name: progress_name.clone(),
                                            kind: "upload".into(),
                                            loaded: cur.min(size.saturating_sub(1)),
                                            total: size,
                                        });
                                    }
                                },
                            ) => r,
                        };
                        match direct_res {
                            Ok(_) => {
                                (emit.as_ref())(TransferEvent::Progress {
                                    id: file_tx_id.clone(),
                                    name: name.clone(),
                                    kind: "upload".into(),
                                    loaded: size,
                                    total: size,
                                });
                                return Ok(());
                            }
                            Err(AppError::Api { status: 413, .. }) => {
                                file_loaded.store(0, Ordering::Relaxed);
                                use_session = true;
                            }
                            Err(e) => return Err(e),
                        }
                    }

                    if use_session {
                        let mut file = tokio::fs::File::open(&abs_path).await?;
                        let actual_size = file.metadata().await.map(|m| m.len()).unwrap_or(size);
                        let total_chunks = actual_size.div_ceil(CHUNK_SIZE as u64).max(1) as u32;
                        let session = tokio::select! {
                            biased;
                            _ = file_cancel.cancelled() => return Err(AppError::Cancelled),
                            r = client.start_upload_session(parent_id, &name, actual_size, total_chunks, &conflict, last_modified_at) => r?,
                        };
                        if session.result == Some(false) {
                            return Err(AppError::Api {
                                code: "upload_session_rejected".into(),
                                description: session.message.unwrap_or_else(|| "Upload session rejected".into()),
                                status: 409,
                            });
                        }
                        let session_token = session.resolved_token().ok_or_else(|| AppError::Api {
                            code: "upload_session_rejected".into(),
                            description: session.message.clone().unwrap_or_else(|| "Missing upload session token".into()),
                            status: 409,
                        })?;
                        let upload_origin = session.upload_origin();

                        let chunk_sem = Arc::new(Semaphore::new(MAX_CONCURRENT_CHUNKS));
                        let mut chunk_tasks = tokio::task::JoinSet::new();
                        let session_cancel = file_cancel.child_token();
                        let mut chunk_num = 1u32;

                        let upload_res: Result<(), AppError> = async {
                            loop {
                                if session_cancel.is_cancelled() {
                                    return Err(AppError::Cancelled);
                                }
                                // Fail-fast on any completed chunk error while acquiring the next permit.
                                let permit = loop {
                                    tokio::select! {
                                        biased;
                                        _ = session_cancel.cancelled() => return Err(AppError::Cancelled),
                                        Some(joined) = chunk_tasks.join_next(), if !chunk_tasks.is_empty() => {
                                            match joined {
                                                Ok(Ok(())) => continue,
                                                Ok(Err(e)) => {
                                                    session_cancel.cancel();
                                                    chunk_tasks.abort_all();
                                                    return Err(e);
                                                }
                                                Err(e) => {
                                                    session_cancel.cancel();
                                                    chunk_tasks.abort_all();
                                                    return Err(AppError::Network(e.to_string()));
                                                }
                                            }
                                        }
                                        p = chunk_sem.clone().acquire_owned() => {
                                            break p.map_err(|e| AppError::Network(e.to_string()))?;
                                        }
                                    }
                                };
                                let mut buf = vec![0u8; CHUNK_SIZE];
                                let mut filled = 0usize;
                                while filled < CHUNK_SIZE {
                                    let n = file.read(&mut buf[filled..]).await?;
                                    if n == 0 {
                                        break;
                                    }
                                    filled += n;
                                }
                                if filled == 0 {
                                    drop(permit);
                                    break;
                                }
                                buf.truncate(filled);
                                // Bytes::from is zero-copy; cloning Bytes on retry only bumps refcount.
                                let chunk_bytes = Bytes::from(buf);
                                let c_num = chunk_num;
                                chunk_num += 1;

                                let client = client.clone();
                                let cancel = session_cancel.clone();
                                let emit = emit.clone();
                                let loaded = file_loaded.clone();
                                let upload_origin = upload_origin.clone();
                                let session_token = session_token.clone();
                                let progress_id = file_tx_id.clone();
                                let progress_name = name.clone();

                                chunk_tasks.spawn(async move {
                                    let _permit = permit;
                                    let mut attempt = 1u32;
                                    loop {
                                        let res = tokio::select! {
                                            biased;
                                            _ = cancel.cancelled() => return Err(AppError::Cancelled),
                                            r = client.upload_session_chunk(upload_origin.as_deref(), &session_token, c_num, chunk_bytes.clone()) => r,
                                        };
                                        match res {
                                            Ok(()) => {
                                                let cur = loaded.fetch_add(filled as u64, Ordering::Relaxed) + filled as u64;
                                                (emit.as_ref())(TransferEvent::Progress {
                                                    id: progress_id,
                                                    name: progress_name,
                                                    kind: "upload".into(),
                                                    loaded: cur.min(actual_size.saturating_sub(1)),
                                                    total: actual_size,
                                                });
                                                return Ok(());
                                            }
                                            Err(e) if attempt < CHUNK_MAX_ATTEMPTS && is_transient_upload_err(&e) => {
                                                let delay = std::time::Duration::from_millis(700 * u64::from(attempt));
                                                attempt += 1;
                                                tokio::select! {
                                                    biased;
                                                    _ = cancel.cancelled() => return Err(AppError::Cancelled),
                                                    _ = tokio::time::sleep(delay) => {}
                                                }
                                            }
                                            Err(e) => return Err(e),
                                        }
                                    }
                                });
                            }

                            while let Some(joined) = chunk_tasks.join_next().await {
                                match joined {
                                    Ok(Ok(())) => {}
                                    Ok(Err(e)) => {
                                        session_cancel.cancel();
                                        chunk_tasks.abort_all();
                                        return Err(e);
                                    }
                                    Err(e) => {
                                        session_cancel.cancel();
                                        chunk_tasks.abort_all();
                                        return Err(AppError::Network(e.to_string()));
                                    }
                                }
                            }
                            Ok(())
                        }
                        .await;

                        if let Err(e) = upload_res {
                            let _ = client
                                .cancel_upload_session(upload_origin.as_deref(), &session_token)
                                .await;
                            return Err(e);
                        }

                        tokio::select! {
                            biased;
                            _ = file_cancel.cancelled() => {
                                let _ = client
                                    .cancel_upload_session(upload_origin.as_deref(), &session_token)
                                    .await;
                                return Err(AppError::Cancelled);
                            }
                            r = client.finish_upload_session(upload_origin.as_deref(), &session_token, last_modified_at) => { r?; }
                        }
                        (emit.as_ref())(TransferEvent::Progress {
                            id: file_tx_id.clone(),
                            name: name.clone(),
                            kind: "upload".into(),
                            loaded: actual_size,
                            total: actual_size,
                        });
                    }
                    Ok(())
                }
                .await;

                active_map
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&file_tx_id);
                match upload_outcome {
                    Ok(()) => {
                        (emit.as_ref())(TransferEvent::Completed {
                            id: file_tx_id,
                            saved_path: None,
                        });
                        Ok(())
                    }
                    Err(AppError::Cancelled) => {
                        (emit.as_ref())(TransferEvent::Cancelled { id: file_tx_id });
                        if batch_cancel.is_cancelled() || file_count == 1 {
                            Err(AppError::Cancelled)
                        } else {
                            Ok(())
                        }
                    }
                    Err(e) => {
                        (emit.as_ref())(TransferEvent::Failed {
                            id: file_tx_id,
                            error: e.to_string(),
                        });
                        Err(e)
                    }
                }
            });
        }

        while let Some(joined) = file_tasks.join_next().await {
            match joined {
                Ok(Ok(())) => {}
                Ok(Err(e)) => errors.push(e),
                Err(e) => errors.push(AppError::Network(e.to_string())),
            }
        }
        // Only an explicit cancellation stops the batch. Individual failures
        // are reported after every other file has had a chance to finish.
        if cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(combine_upload_errors(errors))
        }
    }

    pub async fn download_items<F>(
        &self,
        transfer_id: String,
        items: Vec<(u64, String, bool)>,
        dest_dir: PathBuf,
        emit: F,
    ) -> Result<PathBuf, AppError>
    where
        F: Fn(TransferEvent) + Send + Sync + 'static,
    {
        if items.is_empty() {
            return Err(AppError::InvalidInput("No items selected".into()));
        }
        let cancel = self.register(&transfer_id);
        let res = self
            .download_items_inner(&transfer_id, items, dest_dir, &cancel, &emit)
            .await;
        self.unregister(&transfer_id);
        match &res {
            Ok(p) => emit(TransferEvent::Completed {
                id: transfer_id,
                saved_path: Some(p.to_string_lossy().to_string()),
            }),
            Err(AppError::Cancelled) => emit(TransferEvent::Cancelled { id: transfer_id }),
            Err(e) => emit(TransferEvent::Failed {
                id: transfer_id,
                error: e.to_string(),
            }),
        }
        res
    }

    async fn download_items_inner<F>(
        &self,
        transfer_id: &str,
        items: Vec<(u64, String, bool)>,
        dest_dir: PathBuf,
        cancel: &CancellationToken,
        emit: &F,
    ) -> Result<PathBuf, AppError>
    where
        F: Fn(TransferEvent),
    {
        tokio::fs::create_dir_all(&dest_dir).await?;
        let (endpoint, out_name) = if items.len() == 1 && !items[0].2 {
            let (id, ref name, _) = items[0];
            (
                format!("/2/drive/{DRIVE_ID}/files/{id}/download"),
                sanitize_filename(name),
            )
        } else {
            let ids: Vec<u64> = items.iter().map(|i| i.0).collect();
            let archive = tokio::select! {
                _ = cancel.cancelled() => return Err(AppError::Cancelled),
                r = self.client.build_archive(&ids) => r?,
            };
            let zip_name = if items.len() == 1 {
                format!("{}.zip", sanitize_filename(&items[0].1))
            } else {
                let short_id: String = archive.uuid.chars().take(8).collect();
                format!("orvian-archive-{short_id}.zip")
            };
            (
                format!("/2/drive/{DRIVE_ID}/files/archives/{}", archive.uuid),
                zip_name,
            )
        };

        let resp = tokio::select! {
            _ = cancel.cancelled() => return Err(AppError::Cancelled),
            r = self.client.authed(reqwest::Method::GET, &endpoint)?.send() => r?,
        };
        if resp.status().as_u16() == 401 {
            return Err(AppError::AuthRequired);
        }
        if !resp.status().is_success() {
            return Err(AppError::Api {
                code: "download_error".into(),
                description: format!("HTTP {}", resp.status()),
                status: resp.status().as_u16(),
            });
        }

        let total = resp.content_length().unwrap_or(0);
        emit(TransferEvent::Started {
            id: transfer_id.into(),
            name: out_name.clone(),
            kind: "download".into(),
            total,
            local_path: None,
        });

        let stem = Path::new(&out_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("file");
        let ext = Path::new(&out_name).extension().and_then(|s| s.to_str());
        let mut target_path = dest_dir.join(&out_name);
        let mut file = match tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target_path)
            .await
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let mut n = 1u64;
                loop {
                    let candidate = match ext {
                        Some(e) => dest_dir.join(format!("{stem} ({n}).{e}")),
                        None => dest_dir.join(format!("{stem} ({n})")),
                    };
                    match tokio::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&candidate)
                        .await
                    {
                        Ok(f) => {
                            target_path = candidate;
                            break f;
                        }
                        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                            n += 1;
                        }
                        Err(err) => return Err(AppError::from(err)),
                    }
                }
            }
            Err(e) => return Err(AppError::from(e)),
        };
        let mut stream = resp.bytes_stream();
        let mut loaded = 0u64;
        let mut last_emit = std::time::Instant::now();

        let write_res: Result<(), AppError> = async {
            while let Some(chunk) = tokio::select! {
                _ = cancel.cancelled() => return Err(AppError::Cancelled),
                next = stream.next() => next,
            } {
                let bytes = chunk?;
                file.write_all(&bytes).await?;
                loaded += bytes.len() as u64;
                if last_emit.elapsed().as_millis() as u64 >= PROGRESS_EMIT_INTERVAL_MS {
                    last_emit = std::time::Instant::now();
                    emit(TransferEvent::Progress {
                        id: transfer_id.into(),
                        name: out_name.clone(),
                        kind: "download".into(),
                        loaded,
                        total,
                    });
                }
            }
            file.flush().await?;
            Ok(())
        }
        .await;
        if let Err(e) = write_res {
            drop(file);
            let _ = tokio::fs::remove_file(&target_path).await;
            return Err(e);
        }
        emit(TransferEvent::Progress {
            id: transfer_id.into(),
            name: out_name,
            kind: "download".into(),
            loaded,
            total: total.max(loaded),
        });
        Ok(target_path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn test_walk_folder_tree_includes_empty_dirs_bfs_order() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir_all(root.join("empty_sub")).unwrap();
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub").join("a.txt"), b"hello").unwrap();

        let entries = plan_local_tree(&[root]).unwrap();
        let dir_paths: Vec<String> = entries
            .iter()
            .filter_map(|e| match e {
                PlannedEntry::Dir { rel_path, .. } => {
                    Some(rel_path.to_string_lossy().replace('\\', "/"))
                }
                _ => None,
            })
            .collect();
        assert_eq!(dir_paths[0], "project");
        assert!(dir_paths.contains(&"project/empty_sub".to_string()));
        assert!(dir_paths.contains(&"project/sub".to_string()));
        assert!(entries
            .iter()
            .any(|e| matches!(e, PlannedEntry::File { name, size: 5, .. } if name == "a.txt")));
    }

    #[tokio::test]
    async fn test_upload_selects_direct_under_10mib_and_session_over_10mib() {
        assert!(!should_use_session_upload(1024));
        assert!(!should_use_session_upload(DIRECT_UPLOAD_THRESHOLD));
        assert!(should_use_session_upload(DIRECT_UPLOAD_THRESHOLD + 1));

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .and(query_param("conflict", "rename"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": { "id": 77, "name": "note.txt", "type": "file" }
            })))
            .expect(1)
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        std::fs::write(&file, b"hi").unwrap();

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let mgr = TransferManager::new(client);
        mgr.upload_paths("tx-1".into(), vec![file], 1, "rename".into(), |_| {})
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn test_cancel_token_aborts_active_transfer() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(std::time::Duration::from_secs(5))
                    .set_body_json(serde_json::json!({
                        "result": "success",
                        "data": { "id": 78, "name": "slow.txt", "type": "file" }
                    })),
            )
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("slow.txt");
        std::fs::write(&file, b"slow").unwrap();

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let mgr = Arc::new(TransferManager::new(client));
        let mgr2 = mgr.clone();
        let handle = tokio::spawn(async move {
            mgr2.upload_paths("tx-cancel".into(), vec![file], 1, "rename".into(), |_| {})
                .await
        });
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(mgr.cancel("tx-cancel"));
        let res = handle.await.unwrap();
        assert!(matches!(res, Err(AppError::Cancelled)));
    }

    #[tokio::test]
    async fn test_upload_continues_after_an_unreadable_root() {
        struct CountingResponder {
            calls: Arc<AtomicU64>,
        }
        impl wiremock::Respond for CountingResponder {
            fn respond(&self, _request: &wiremock::Request) -> ResponseTemplate {
                self.calls.fetch_add(1, Ordering::Relaxed);
                ResponseTemplate::new(200).set_body_json(serde_json::json!({
                    "result": "success",
                    "data": { "id": 88, "name": "good.txt", "type": "file" }
                }))
            }
        }

        let server = MockServer::start().await;
        let calls = Arc::new(AtomicU64::new(0));
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .respond_with(CountingResponder { calls: calls.clone() })
            .expect(1)
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let good = dir.path().join("good.txt");
        let missing = dir.path().join("missing.txt");
        std::fs::write(&good, b"good").unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let mgr = TransferManager::new(client);
        let events = Arc::new(Mutex::new(Vec::new()));
        let events_for_callback = events.clone();
        let result = mgr
            .upload_paths(
                "tx-partial-plan".into(),
                vec![missing, good],
                1,
                "rename".into(),
                move |event| events_for_callback.lock().unwrap().push(event),
            )
            .await;

        assert!(result.is_err());
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert!(events.lock().unwrap().iter().any(|event| matches!(
            event,
            TransferEvent::Completed { id, .. }
                if id == "tx-partial-plan" || id.starts_with("tx-partial-plan#")
        )));
    }

    #[tokio::test]
    async fn test_file_error_does_not_cancel_other_files() {
        struct PartialResponder;
        impl wiremock::Respond for PartialResponder {
            fn respond(&self, request: &wiremock::Request) -> ResponseTemplate {
                let query = request.url.query().unwrap_or("");
                if query.contains("file_name=bad.txt") {
                    ResponseTemplate::new(400).set_body_json(serde_json::json!({
                        "error": { "code": "invalid_file", "description": "bad file" }
                    }))
                } else {
                    ResponseTemplate::new(200)
                        .set_delay(std::time::Duration::from_millis(250))
                        .set_body_json(serde_json::json!({
                            "result": "success",
                            "data": { "id": 89, "name": "good.txt", "type": "file" }
                        }))
                }
            }
        }

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .respond_with(PartialResponder)
            .expect(2)
            .mount(&server)
            .await;
        let dir = tempfile::tempdir().unwrap();
        let good = dir.path().join("good.txt");
        let bad = dir.path().join("bad.txt");
        std::fs::write(&good, b"good").unwrap();
        std::fs::write(&bad, b"bad").unwrap();
        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let mgr = TransferManager::new(client);
        let events = Arc::new(Mutex::new(Vec::new()));
        let events_for_callback = events.clone();
        let result = mgr
            .upload_paths(
                "tx-partial-file".into(),
                vec![good, bad],
                1,
                "rename".into(),
                move |event| events_for_callback.lock().unwrap().push(event),
            )
            .await;

        assert!(result.is_err());
        let events = events.lock().unwrap();
        assert!(events.iter().any(|event| matches!(
            event,
            TransferEvent::Completed { id, .. } if id.starts_with("tx-partial-file#")
        )));
        assert!(events.iter().any(|event| matches!(
            event,
            TransferEvent::Failed { id, .. } if id.starts_with("tx-partial-file#")
        )));
    }

    #[test]
    fn test_sanitize_filename_windows_and_ntfs() {
        assert_eq!(sanitize_filename("CON"), "_CON");
        assert_eq!(sanitize_filename("nul.txt"), "_nul.txt");
        assert_eq!(sanitize_filename("a<b>c:d\"e|f?g*h.txt"), "a_b_c_d_e_f_g_h.txt");
        assert_eq!(sanitize_filename("trailing... "), "trailing");
        assert_eq!(sanitize_filename("../secret.pdf"), "secret.pdf");
    }

    #[tokio::test]
    async fn test_upload_paths_same_basename_roots_do_not_collide_in_dir_map() {
        use std::sync::atomic::AtomicU64;

        struct SeqDirResponder {
            next_id: AtomicU64,
        }
        impl wiremock::Respond for SeqDirResponder {
            fn respond(&self, _request: &wiremock::Request) -> ResponseTemplate {
                let id = self.next_id.fetch_add(1, Ordering::Relaxed);
                ResponseTemplate::new(200).set_body_json(serde_json::json!({
                    "result": "success",
                    "data": { "id": id, "name": "photos", "type": "dir" }
                }))
            }
        }

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/files/1/directory"))
            .respond_with(SeqDirResponder {
                next_id: AtomicU64::new(101),
            })
            .expect(2)
            .mount(&server)
            .await;

        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .and(query_param("directory_id", "101"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": { "id": 201, "name": "from_a.txt", "type": "file" }
            })))
            .expect(1)
            .mount(&server)
            .await;

        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .and(query_param("directory_id", "102"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": { "id": 202, "name": "from_b.txt", "type": "file" }
            })))
            .expect(1)
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let a_photos = dir.path().join("a").join("photos");
        let b_photos = dir.path().join("b").join("photos");
        std::fs::create_dir_all(&a_photos).unwrap();
        std::fs::create_dir_all(&b_photos).unwrap();
        std::fs::write(a_photos.join("from_a.txt"), b"aaa").unwrap();
        std::fs::write(b_photos.join("from_b.txt"), b"bbb").unwrap();

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let mgr = TransferManager::new(client);
        mgr.upload_paths(
            "tx-dup-roots".into(),
            vec![a_photos, b_photos],
            1,
            "rename".into(),
            |_| {},
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn test_download_never_overwrites_after_1000_name_collisions() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/1/download"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"new".to_vec()))
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("report.txt");
        std::fs::write(&original, b"keep").unwrap();
        for n in 1..1000 {
            std::fs::write(dir.path().join(format!("report ({n}).txt")), b"existing").unwrap();
        }

        let client = Arc::new(KDriveClient::new(server.uri(), Some("tok".into())).unwrap());
        let mgr = TransferManager::new(client);
        let saved = mgr
            .download_items(
                "tx-collisions".into(),
                vec![(1, "report.txt".into(), false)],
                dir.path().to_path_buf(),
                |_| {},
            )
            .await
            .unwrap();

        assert_eq!(saved, dir.path().join("report (1000).txt"));
        assert_eq!(std::fs::read(&original).unwrap(), b"keep");
        assert_eq!(std::fs::read(saved).unwrap(), b"new");
    }
}
