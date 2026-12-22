use crate::error::AppError;
use crate::proxy::{resolve_ffmpeg_binary, MediaProxy};
use crate::subtitles::models::{
    ensure_asset_downloaded, ensure_llama_runtime_binary, ensure_runtime_binary, COHERE_MODEL,
    CRISPASR_RUNTIME_ZIP, LANGUAGE_MODEL, LLAMA_CUDA_RUNTIME_ZIP, LLAMA_RUNTIME_ZIP, TRANSLATOR_MODEL,
};
use crate::subtitles::vtt::{
    parse_crispasr_vtt, parse_vtt_metadata, render_vtt, wrap_subtitle_line, Cue, VttMetadata,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::process::{Child, Command};
use tokio::sync::Semaphore;

const MODEL_LABEL_COHERE: &str = "Cohere Transcribe 2 Nano Q8";
const MODEL_LABEL_HYBRID: &str = "Cohere Transcribe 2 Nano Q8 + Hy-MT3 1.8B Q8";
const MODEL_LABEL_TRANSLATOR: &str = "Hy-MT3 1.8B Q8";
const SEG_DELIMITER: &str = "<<<ORVIAN_SEG>>>";
const TRANSLATE_BATCH_SIZE: usize = 8;
const TRANSLATE_BATCH_MAX_CHARS: usize = 1200;
const SUBTITLE_LINE_MAX_CHARS: usize = 46;

fn is_current_cache(meta: &VttMetadata) -> bool {
    let expected = if meta.translated {
        MODEL_LABEL_HYBRID
    } else {
        MODEL_LABEL_COHERE
    };
    meta.model_name == expected
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubtitleInfo {
    pub file_id: u64,
    pub subtitle_url: String,
    pub source_language: Option<String>,
    pub translated: bool,
    pub cue_count: usize,
    pub model_name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubtitleProgressEvent {
    pub file_id: u64,
    pub file_name: String,
    pub stage: String,
    pub percent: u8,
    pub detail: String,
    pub error: Option<String>,
    pub info: Option<SubtitleInfo>,
}

struct TempPathGuard {
    paths: Vec<PathBuf>,
}

impl Drop for TempPathGuard {
    fn drop(&mut self) {
        for p in &self.paths {
            let _ = std::fs::remove_file(p);
        }
    }
}

struct ActiveJobGuard {
    map: Arc<Mutex<HashMap<u64, Arc<AtomicBool>>>>,
    file_id: u64,
}

impl Drop for ActiveJobGuard {
    fn drop(&mut self) {
        self.map
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.file_id);
    }
}

struct ChildKillGuard {
    child: Option<Child>,
}

impl ChildKillGuard {
    fn new(child: Child) -> Self {
        Self { child: Some(child) }
    }

    async fn shutdown(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = c.start_kill();
            let _ = tokio::time::timeout(Duration::from_secs(5), c.wait()).await;
        }
    }
}

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = c.start_kill();
        }
    }
}

pub struct SubtitleManager {
    models_dir: PathBuf,
    cache_dir: PathBuf,
    http: reqwest::Client,
    job_sem: Arc<Semaphore>,
    active: Arc<Mutex<HashMap<u64, Arc<AtomicBool>>>>,
}

impl SubtitleManager {
    pub fn new(models_dir: PathBuf, cache_dir: PathBuf) -> Self {
        let http = reqwest::Client::builder()
            .user_agent("Orvian/0.1")
            .connect_timeout(Duration::from_secs(20))
            .read_timeout(Duration::from_secs(60))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            models_dir,
            cache_dir,
            http,
            job_sem: Arc::new(Semaphore::new(1)),
            active: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn vtt_path(&self, file_id: u64) -> PathBuf {
        self.cache_dir.join(format!("{file_id}.fr.vtt"))
    }

    pub fn get_cached_info(&self, file_id: u64, proxy: &MediaProxy) -> Option<SubtitleInfo> {
        let path = self.vtt_path(file_id);
        let content = std::fs::read_to_string(&path).ok()?;
        if !content.trim_start().starts_with("WEBVTT") {
            return None;
        }
        let meta = parse_vtt_metadata(&content);
        if meta.cue_count == 0 || !is_current_cache(&meta) {
            return None;
        }
        Some(SubtitleInfo {
            file_id,
            subtitle_url: proxy.url_for_subtitle(file_id),
            source_language: meta.source_language,
            translated: meta.translated,
            cue_count: meta.cue_count,
            model_name: meta.model_name,
        })
    }

    pub fn get_cached_vtt(&self, file_id: u64) -> Option<String> {
        let content = std::fs::read_to_string(self.vtt_path(file_id)).ok()?;
        if !content.trim_start().starts_with("WEBVTT") {
            return None;
        }
        is_current_cache(&parse_vtt_metadata(&content)).then_some(content)
    }

    pub fn clear_cache(&self) {
        if let Ok(entries) = std::fs::read_dir(&self.cache_dir) {
            for entry in entries.flatten() {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    pub fn cancel(&self, file_id: u64) -> bool {
        if let Some(flag) = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&file_id)
        {
            flag.store(true, Ordering::Relaxed);
            return true;
        }
        false
    }

    pub fn cancel_all(&self) {
        let map = self.active.lock().unwrap_or_else(|e| e.into_inner());
        for flag in map.values() {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Registers an active job flag for `file_id`, returning `None` if already running.
    pub fn try_begin(&self, file_id: u64) -> Option<Arc<AtomicBool>> {
        let mut map = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if map.contains_key(&file_id) {
            return None;
        }
        let flag = Arc::new(AtomicBool::new(false));
        map.insert(file_id, flag.clone());
        Some(flag)
    }

    pub async fn run_job<F>(
        &self,
        file_id: u64,
        file_name: String,
        proxy: Arc<MediaProxy>,
        cancel: Arc<AtomicBool>,
        on_event: F,
    ) -> Result<SubtitleInfo, AppError>
    where
        F: Fn(SubtitleProgressEvent) + Send + Sync,
    {
        let active_guard = ActiveJobGuard {
            map: self.active.clone(),
            file_id,
        };

        let emit = |stage: &str, percent: u8, detail: &str, error: Option<String>, info: Option<SubtitleInfo>| {
            on_event(SubtitleProgressEvent {
                file_id,
                file_name: file_name.clone(),
                stage: stage.to_string(),
                percent: percent.min(100),
                detail: detail.to_string(),
                error,
                info,
            });
        };

        if let Some(cached) = self.get_cached_info(file_id, &proxy) {
            drop(active_guard);
            emit("completed", 100, "Sous-titres FR prêts", None, Some(cached.clone()));
            return Ok(cached);
        }

        if cancel.load(Ordering::Relaxed) {
            drop(active_guard);
            emit("cancelled", 0, "Annulé", None, None);
            return Err(AppError::Cancelled);
        }

        emit("queued", 0, "En file d'attente…", None, None);
        let _permit = self
            .job_sem
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| AppError::Cancelled)?;

        if cancel.load(Ordering::Relaxed) {
            drop(active_guard);
            emit("cancelled", 0, "Annulé", None, None);
            return Err(AppError::Cancelled);
        }

        if let Some(cached) = self.get_cached_info(file_id, &proxy) {
            drop(active_guard);
            emit("completed", 100, "Sous-titres FR prêts", None, Some(cached.clone()));
            return Ok(cached);
        }

        let res = self
            .execute_pipeline(file_id, &proxy, &cancel, &emit)
            .await;

        // Release the active slot before emitting the terminal event so an immediate retry succeeds.
        drop(active_guard);
        match res {
            Ok(info) => {
                emit("completed", 100, "Sous-titres FR prêts", None, Some(info.clone()));
                Ok(info)
            }
            Err(AppError::Cancelled) => {
                emit("cancelled", 0, "Annulé", None, None);
                Err(AppError::Cancelled)
            }
            Err(err) => {
                emit("failed", 0, "Échec de la génération", Some(err.to_string()), None);
                Err(err)
            }
        }
    }

    async fn execute_pipeline<F>(
        &self,
        file_id: u64,
        proxy: &MediaProxy,
        cancel: &AtomicBool,
        emit: &F,
    ) -> Result<SubtitleInfo, AppError>
    where
        F: Fn(&str, u8, &str, Option<String>, Option<SubtitleInfo>) + Send + Sync,
    {
        tokio::fs::create_dir_all(&self.cache_dir).await?;
        tokio::fs::create_dir_all(&self.models_dir).await?;

        let crispasr_exe = ensure_runtime_binary(
            &self.models_dir,
            "crispasr-0.8.61-cuda13",
            "crispasr.exe",
            &CRISPASR_RUNTIME_ZIP,
            &self.http,
            cancel,
            |pct| {
                if pct < 100 {
                    emit(
                        "downloading_model",
                        pct / 10,
                        &format!("Moteur CrispASR… {pct}%"),
                        None,
                        None,
                    );
                }
            },
        )
        .await?;

        let cohere_model =
            ensure_asset_downloaded(&self.models_dir, &COHERE_MODEL, &self.http, cancel, |pct| {
                if pct < 100 {
                    let overall = 10u8.saturating_add((u16::from(pct) * 80 / 100) as u8);
                    emit(
                        "downloading_model",
                        overall,
                        &format!("Téléchargement de Cohere Transcribe 2 Nano Q8… {pct}%"),
                        None,
                        None,
                    );
                }
            })
            .await?;

        let language_model = ensure_asset_downloaded(
            &self.models_dir,
            &LANGUAGE_MODEL,
            &self.http,
            cancel,
            |pct| {
                if pct < 100 {
                    emit(
                        "downloading_model",
                        90u8.saturating_add(pct / 10),
                        &format!("Téléchargement de la détection de langue… {pct}%"),
                        None,
                        None,
                    );
                }
            },
        )
        .await?;

        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }

        emit("extracting_audio", 5, "Extraction de l'audio…", None, None);
        let work_dir = std::env::temp_dir().join("orvian_subtitles");
        tokio::fs::create_dir_all(&work_dir).await?;
        let stamp = format!("{}_{}_{}", file_id, std::process::id(), rand::random::<u32>());
        let wav_path = work_dir.join(format!("{stamp}.wav"));
        let out_prefix = work_dir.join(format!("{stamp}_out"));
        let source_vtt_path = work_dir.join(format!("{stamp}_out.vtt"));
        let _temp_guard = TempPathGuard {
            paths: vec![wav_path.clone(), source_vtt_path.clone()],
        };

        extract_audio_wav(proxy, file_id, &wav_path, cancel).await?;
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }

        emit("transcribing", 8, "Détection de la langue…", None, None);
        let detected_lang =
            run_crispasr_detect_language(&crispasr_exe, &language_model, &wav_path, cancel).await?;

        emit(
            "transcribing",
            10,
            "Transcription (Cohere Transcribe 2 Nano Q8)…",
            None,
            None,
        );
        let mut cues = run_crispasr_transcribe(
            &crispasr_exe,
            &cohere_model,
            &wav_path,
            &out_prefix,
            &source_vtt_path,
            &detected_lang,
            cancel,
        )
        .await?;

        let _ = tokio::fs::remove_file(&wav_path).await;

        if cues.is_empty() {
            return Err(AppError::Io("Aucune parole détectée dans cette vidéo.".into()));
        }

        let is_french = detected_lang == "fr" || detected_lang.starts_with("fr-");
        let (translated, model_label) = if is_french {
            for cue in &mut cues {
                cue.text = wrap_subtitle_line(&cue.text, SUBTITLE_LINE_MAX_CHARS);
            }
            (false, MODEL_LABEL_COHERE)
        } else {
            let llama_exe = ensure_llama_runtime_binary(
                &self.models_dir,
                "llama-b13584-cuda13",
                "llama-server.exe",
                &LLAMA_RUNTIME_ZIP,
                &LLAMA_CUDA_RUNTIME_ZIP,
                &self.http,
                cancel,
                |pct| {
                    if pct < 100 {
                        emit(
                            "downloading_translator",
                            pct,
                            &format!("Moteur Hy-MT3… {pct}%"),
                            None,
                            None,
                        );
                    }
                },
            )
            .await?;

            let translator_model = ensure_asset_downloaded(
                &self.models_dir,
                &TRANSLATOR_MODEL,
                &self.http,
                cancel,
                |pct| {
                    if pct < 100 {
                        emit(
                            "downloading_translator",
                            pct,
                            &format!("Téléchargement de Hy-MT3 1.8B Q8… {pct}%"),
                            None,
                            None,
                        );
                    }
                },
            )
            .await?;

            if cancel.load(Ordering::Relaxed) {
                return Err(AppError::Cancelled);
            }

            emit(
                "translating",
                60,
                &format!("Traduction en français ({MODEL_LABEL_TRANSLATOR})…"),
                None,
                None,
            );
            let total = cues.len().max(1);
            translate_cues_with_llama(
                &llama_exe,
                &translator_model,
                &mut cues,
                &self.http,
                cancel,
                |done| {
                    let pct = 60u8.saturating_add(((done * 38) / total) as u8).min(98);
                    emit(
                        "translating",
                        pct,
                        &format!("Traduction FR ({done}/{total})…"),
                        None,
                        None,
                    );
                },
            )
            .await?;
            (true, MODEL_LABEL_HYBRID)
        };

        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }

        // 4. Write WebVTT atomically to cache (guard removes .part if write or rename fails).
        let vtt = render_vtt(&cues, &detected_lang, translated, &model_label.replace(' ', "_"));
        let target = self.vtt_path(file_id);
        let part = target.with_extension(format!("vtt.{}.part", std::process::id()));
        let _part_guard = TempPathGuard {
            paths: vec![part.clone()],
        };
        tokio::fs::write(&part, vtt.as_bytes()).await?;
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        tokio::fs::rename(&part, &target).await?;

        Ok(SubtitleInfo {
            file_id,
            subtitle_url: proxy.url_for_subtitle(file_id),
            source_language: if detected_lang.is_empty() {
                None
            } else {
                Some(detected_lang)
            },
            translated,
            cue_count: cues.len(),
            model_name: model_label.to_string(),
        })
    }
}

async fn extract_audio_wav(
    proxy: &MediaProxy,
    file_id: u64,
    wav_path: &Path,
    cancel: &AtomicBool,
) -> Result<(), AppError> {
    let (source_url, _token_guard) = proxy.issue_internal_raw_url(file_id);
    let ffmpeg = resolve_ffmpeg_binary();
    let mut cmd = Command::new(&ffmpeg);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            &source_url,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            "-f",
            "wav",
        ])
        .arg(wav_path);

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::Io(format!("ffmpeg introuvable : {e}")))?;
    let mut stderr = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(s) = stderr.take() {
            let _ = s.take(64 * 1024).read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).to_string()
    });

    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(AppError::Cancelled);
        }
        match child.try_wait()? {
            Some(status) => {
                let err_txt = stderr_task.await.unwrap_or_default();
                if !status.success() {
                    let detail = err_txt.trim();
                    return Err(AppError::Io(if detail.is_empty() {
                        "Extraction audio ffmpeg échouée.".into()
                    } else {
                        format!("Extraction audio échouée : {detail}")
                    }));
                }
                return Ok(());
            }
            None => tokio::time::sleep(Duration::from_millis(120)).await,
        }
    }
}

fn parse_crispasr_language(output: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("lang=")?;
        let language = rest.split('\t').next()?.trim();
        if language.is_empty()
            || language.eq_ignore_ascii_case("auto")
            || language.len() > 16
            || !language
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return None;
        }
        Some(language.to_ascii_lowercase())
    })
}

fn crispasr_command(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.kill_on_drop(true).stdin(Stdio::null());
    cmd
}

async fn run_crispasr_process(
    cmd: &mut Command,
    cancel: &AtomicBool,
    capture_stdout: bool,
    operation: &str,
) -> Result<String, AppError> {
    let mut child = cmd
        .stdout(if capture_stdout {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Io(format!("Lancement de {operation} échoué : {e}")))?;

    let stdout = child.stdout.take();
    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut output) = stdout {
            output.read_to_end(&mut buf).await?;
        }
        Ok::<String, std::io::Error>(String::from_utf8_lossy(&buf).to_string())
    });

    let stderr = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut tail = String::new();
        if let Some(mut stderr) = stderr {
            let mut buf = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let chunk = String::from_utf8_lossy(&buf[..n]);
                tail.push_str(&chunk);
                if tail.len() > 8192 {
                    let keep = tail.len() - 4096;
                    let safe = tail
                        .char_indices()
                        .find(|(idx, _)| *idx >= keep)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    tail.drain(..safe);
                }
            }
        }
        tail
    });

    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.start_kill();
            let _ = child.wait().await;
            return Err(AppError::Cancelled);
        }
        if let Some(status) = child.try_wait()? {
            let stdout = stdout_task
                .await
                .map_err(|e| AppError::Io(format!("Lecture de {operation} impossible : {e}")))??;
            let stderr = stderr_task.await.map_err(|e| {
                AppError::Io(format!("Lecture des logs de {operation} impossible : {e}"))
            })?;
            if !status.success() {
                let detail = stderr
                    .lines()
                    .rev()
                    .take(6)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join(" | ");
                return Err(AppError::Io(if detail.is_empty() {
                    format!("{operation} échouée ({status}).")
                } else {
                    format!("{operation} échouée ({status}) : {detail}")
                }));
            }
            return Ok(stdout);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn run_crispasr_detect_language(
    exe: &Path,
    model_path: &Path,
    wav_path: &Path,
    cancel: &AtomicBool,
) -> Result<String, AppError> {
    let mut cmd = crispasr_command(exe);
    cmd.arg("--detect-language")
        .arg("--lid-backend")
        .arg("ecapa")
        .arg("--lid-model")
        .arg(model_path)
        .arg("-f")
        .arg(wav_path);
    let output =
        run_crispasr_process(&mut cmd, cancel, true, "Détection de la langue CrispASR").await?;
    parse_crispasr_language(&output).ok_or_else(|| {
        AppError::Io("La détection de langue CrispASR n'a renvoyé aucun code valide.".into())
    })
}

async fn run_crispasr_transcribe(
    exe: &Path,
    model_path: &Path,
    wav_path: &Path,
    out_prefix: &Path,
    vtt_path: &Path,
    language: &str,
    cancel: &AtomicBool,
) -> Result<Vec<Cue>, AppError> {
    let mut cmd = crispasr_command(exe);
    cmd.arg("--backend")
        .arg("cohere_v2")
        .arg("--gpu-backend")
        .arg("cuda")
        .arg("-m")
        .arg(model_path)
        .arg("-f")
        .arg(wav_path)
        .arg("-l")
        .arg(language)
        .arg("-ovtt")
        .arg("-of")
        .arg(out_prefix)
        .arg("-ml")
        .arg("92")
        .arg("--split-on-punct");
    run_crispasr_process(&mut cmd, cancel, false, "Transcription Cohere").await?;
    let raw_vtt = tokio::fs::read_to_string(vtt_path)
        .await
        .map_err(|e| AppError::Io(format!("Fichier VTT CrispASR introuvable : {e}")))?;
    parse_crispasr_vtt(&raw_vtt)
}

async fn pick_free_loopback_port() -> Result<u16, AppError> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    Ok(listener.local_addr()?.port())
}

async fn spawn_llama_server(
    llama_exe: &Path,
    model_path: &Path,
    port: u16,
    ngl: i32,
    http: &reqwest::Client,
    cancel: &AtomicBool,
) -> Result<ChildKillGuard, AppError> {
    let mut cmd = Command::new(llama_exe);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if let Some(dir) = llama_exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .arg("-m")
        .arg(model_path)
        .args([
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "-ngl",
            &ngl.to_string(),
            "-c",
            "4096",
            "--jinja",
            "-np",
            "1",
        ]);

    let mut child = cmd
        .spawn()
        .map_err(|e| AppError::Io(format!("Lancement de Hy-MT3 échoué : {e}")))?;
    // Continuously drain stderr into a bounded tail buffer so llama-server can never block on pipe writes.
    let stderr_tail = Arc::new(Mutex::new(String::new()));
    let stderr_tail_bg = stderr_tail.clone();
    if let Some(mut stderr) = child.stderr.take() {
        tokio::spawn(async move {
            let mut buf = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let chunk = String::from_utf8_lossy(&buf[..n]);
                let mut t = stderr_tail_bg.lock().unwrap_or_else(|e| e.into_inner());
                t.push_str(&chunk);
                if t.len() > 8192 {
                    let keep = t.len() - 4096;
                    let safe = t
                        .char_indices()
                        .find(|(idx, _)| *idx >= keep)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    t.drain(..safe);
                }
            }
        });
    }
    let mut guard = ChildKillGuard::new(child);
    let health_url = format!("http://127.0.0.1:{port}/health");
    let deadline = Instant::now() + Duration::from_secs(90);

    while Instant::now() < deadline {
        if cancel.load(Ordering::Relaxed) {
            guard.shutdown().await;
            return Err(AppError::Cancelled);
        }
        if let Some(ref mut c) = guard.child {
            if let Some(status) = c.try_wait()? {
                let detail = stderr_tail.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let snippet = detail
                    .lines()
                    .rev()
                    .take(4)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join(" | ");
                return Err(AppError::Io(format!(
                    "Hy-MT3 arrêté prématurément ({status}) : {snippet}"
                )));
            }
        }
        if let Ok(resp) = tokio::time::timeout(Duration::from_secs(2), http.get(&health_url).send()).await {
            if resp.is_ok_and(|r| r.status().is_success()) {
                return Ok(guard);
            }
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }

    guard.shutdown().await;
    Err(AppError::Io(format!(
        "Délai dépassé au chargement de {MODEL_LABEL_TRANSLATOR}."
    )))
}

async fn call_llama_translate(
    http: &reqwest::Client,
    port: u16,
    prompt: String,
    max_tokens: u32,
    cancel: &AtomicBool,
) -> Result<String, AppError> {
    let url = format!("http://127.0.0.1:{port}/v1/chat/completions");
    let body = json!({
        "messages": [{ "role": "user", "content": prompt }],
        "temperature": 0.7,
        "top_p": 0.6,
        "top_k": 20,
        "repeat_penalty": 1.05,
        "max_tokens": max_tokens,
    });
    let req_fut = http.post(&url).json(&body).send();
    let cancel_fut = async {
        while !cancel.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    };
    let resp = tokio::select! {
        _ = cancel_fut => return Err(AppError::Cancelled),
        res = tokio::time::timeout(Duration::from_secs(120), req_fut) => {
            res.map_err(|_| AppError::Io("Délai dépassé pendant la traduction Hy-MT3.".into()))??
                .error_for_status()
                .map_err(|e| AppError::Io(format!("Erreur serveur Hy-MT3 : {e}")))?
        }
    };

    let val: serde_json::Value = resp.json().await?;
    val.pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .ok_or_else(|| AppError::Io("Réponse Hy-MT3 vide ou invalide.".into()))
}

pub fn split_translated_batch(raw: &str, expected: usize) -> Option<Vec<String>> {
    let parts: Vec<String> = raw
        .split(SEG_DELIMITER)
        .map(|s| s.trim().to_string())
        .collect();
    if parts.len() != expected || parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    Some(parts)
}

async fn translate_cues_with_llama<F>(
    llama_exe: &Path,
    model_path: &Path,
    cues: &mut [Cue],
    http: &reqwest::Client,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<(), AppError>
where
    F: Fn(usize) + Send + Sync,
{
    let mut port = pick_free_loopback_port().await?;
    let mut server = match spawn_llama_server(llama_exe, model_path, port, 99, http, cancel).await {
        Ok(g) => g,
        Err(AppError::Cancelled) => return Err(AppError::Cancelled),
        Err(_) => {
            port = pick_free_loopback_port().await?;
            spawn_llama_server(llama_exe, model_path, port, 0, http, cancel).await?
        }
    };

    let mut idx = 0usize;
    let res: Result<(), AppError> = async {
        while idx < cues.len() {
            if cancel.load(Ordering::Relaxed) {
                return Err(AppError::Cancelled);
            }
            let mut end = idx;
            let mut char_sum = 0usize;
            while end < cues.len() && end - idx < TRANSLATE_BATCH_SIZE {
                let len = cues[end].text.chars().count();
                if end > idx && char_sum + len > TRANSLATE_BATCH_MAX_CHARS {
                    break;
                }
                char_sum += len;
                end += 1;
            }

            let batch = &mut cues[idx..end];
            if batch.len() == 1 {
                let prompt = format!(
                    "Translate the following text into French. Note that you should only output the translated result without any additional explanation:\n\n{}",
                    batch[0].text
                );
                let fr = call_llama_translate(http, port, prompt, 512, cancel).await?;
                batch[0].text = wrap_subtitle_line(&fr.replace(SEG_DELIMITER, " "), SUBTITLE_LINE_MAX_CHARS);
            } else {
                let joined = batch
                    .iter()
                    .map(|c| c.text.as_str())
                    .collect::<Vec<_>>()
                    .join(&format!("\n{SEG_DELIMITER}\n"));
                let prompt = format!(
                    "Please accurately translate the following text into French.\nYou must retain the exact same number of delimiters ({SEG_DELIMITER}) in the translation. Strictly do not omit, escape, or translate these symbols, and pay close attention to their placement.\n\n{joined}"
                );
                let max_tokens = (char_sum as u32).saturating_mul(2).clamp(512, 2048);
                let raw = call_llama_translate(http, port, prompt, max_tokens, cancel).await?;
                if let Some(parts) = split_translated_batch(&raw, batch.len()) {
                    for (cue, fr) in batch.iter_mut().zip(parts) {
                        cue.text = wrap_subtitle_line(&fr, SUBTITLE_LINE_MAX_CHARS);
                    }
                } else {
                    // Safe per-cue fallback preserves 1:1 timestamp alignment.
                    for cue in batch.iter_mut() {
                        if cancel.load(Ordering::Relaxed) {
                            return Err(AppError::Cancelled);
                        }
                        let single_prompt = format!(
                            "Translate the following text into French. Note that you should only output the translated result without any additional explanation:\n\n{}",
                            cue.text
                        );
                        let fr = call_llama_translate(http, port, single_prompt, 512, cancel).await?;
                        cue.text = wrap_subtitle_line(&fr.replace(SEG_DELIMITER, " "), SUBTITLE_LINE_MAX_CHARS);
                    }
                }
            }

            idx = end;
            on_progress(idx);
        }
        Ok(())
    }
    .await;

    server.shutdown().await;
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_translated_batch_accepts_exact_count_and_rejects_mismatch() {
        let ok = split_translated_batch(
            "Bonjour. <<<ORVIAN_SEG>>> Comment allez-vous ? <<<ORVIAN_SEG>>> Très bien.",
            3,
        )
        .unwrap();
        assert_eq!(ok, vec!["Bonjour.", "Comment allez-vous ?", "Très bien."]);
        assert!(split_translated_batch("Bonjour. <<<ORVIAN_SEG>>> Très bien.", 3).is_none());
        assert!(split_translated_batch("Bonjour. <<<ORVIAN_SEG>>>   <<<ORVIAN_SEG>>> OK", 3).is_none());
    }

    #[test]
    fn parses_crispasr_language_output() {
        assert_eq!(
            parse_crispasr_language("lang=en\tconfidence=0.870357\tsource=ecapa\tfile=jfk.wav\n"),
            Some("en".into())
        );
        assert_eq!(
            parse_crispasr_language("lang=FR-fp\n"),
            Some("fr-fp".into())
        );
        assert_eq!(parse_crispasr_language("lang=auto\n"), None);
        assert_eq!(parse_crispasr_language("no language here\n"), None);
    }

    #[test]
    fn cache_accepts_only_the_current_models() {
        let metadata = |model_name: &str, translated: bool| VttMetadata {
            source_language: Some("en".into()),
            translated,
            cue_count: 2,
            model_name: model_name.into(),
        };
        assert!(is_current_cache(&metadata(MODEL_LABEL_COHERE, false)));
        assert!(is_current_cache(&metadata(MODEL_LABEL_HYBRID, true)));
        assert!(!is_current_cache(&metadata(
            "Whisper Large-v3 + Hy-MT3 7B",
            true
        )));
        assert!(!is_current_cache(&metadata(MODEL_LABEL_HYBRID, false)));
        assert!(!is_current_cache(&metadata("", false)));
    }
}
