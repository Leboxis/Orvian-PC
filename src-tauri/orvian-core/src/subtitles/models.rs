use crate::error::AppError;
use crate::upscale::models::verify_sha256;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[derive(Debug, Clone, Copy)]
pub struct AssetSpec {
    pub rel_path: &'static str,
    pub label: &'static str,
    pub url: &'static str,
    pub expected_bytes: u64,
    pub sha256: &'static str,
}

pub const WHISPER_MODEL: AssetSpec = AssetSpec {
    rel_path: "ggml-large-v3.bin",
    label: "Whisper Large-v3",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin",
    expected_bytes: 3_095_033_483,
    sha256: "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2",
};

pub const TRANSLATOR_MODEL: AssetSpec = AssetSpec {
    rel_path: "Hy-MT3-7B-Q4_K_M.gguf",
    label: "Hy-MT3 7B",
    url: "https://huggingface.co/tencent/Hy-MT3-7B-GGUF/resolve/main/Hy-MT3-7B-Q4_K_M.gguf",
    expected_bytes: 5_145_531_232,
    sha256: "e08a5098918c6615e1a84fbe714637237bfdc832e17761bdde4bb65878eb17c9",
};

pub const WHISPER_RUNTIME_ZIP: AssetSpec = AssetSpec {
    rel_path: "bin/whisper.zip",
    label: "moteur Whisper CUDA",
    url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip",
    expected_bytes: 735_571_214,
    sha256: "34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039",
};

pub const LLAMA_RUNTIME_ZIP: AssetSpec = AssetSpec {
    rel_path: "bin/llama.zip",
    label: "moteur Hy-MT3 Vulkan",
    url: "https://github.com/ggml-org/llama.cpp/releases/download/b13584/llama-b13584-bin-win-vulkan-x64.zip",
    expected_bytes: 31_125_428,
    sha256: "7d4e626f47b5e200819ab21745386cd745dbcf0e8fc5015418ee30740eb5cf0f",
};

struct PartFileGuard {
    path: PathBuf,
    armed: bool,
}

impl Drop for PartFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

fn sha_marker_path(target: &Path) -> PathBuf {
    let mut name = target.file_name().unwrap_or_default().to_os_string();
    name.push(".sha256");
    target.with_file_name(name)
}

fn is_valid_cached_file(target: &Path, spec: &AssetSpec) -> Result<bool, AppError> {
    let Ok(meta) = std::fs::metadata(target) else {
        return Ok(false);
    };
    if !meta.is_file() || meta.len() != spec.expected_bytes {
        return Ok(false);
    }
    let marker = sha_marker_path(target);
    if let Ok(saved) = std::fs::read_to_string(&marker) {
        if saved.trim().eq_ignore_ascii_case(spec.sha256) {
            return Ok(true);
        }
    }
    // File exists with expected size (e.g. pre-seeded) without marker: verify once and record marker.
    if verify_sha256(target, spec.sha256)? {
        let _ = std::fs::write(&marker, spec.sha256);
        return Ok(true);
    }
    Ok(false)
}

pub async fn ensure_asset_downloaded<F>(
    models_dir: &Path,
    spec: &AssetSpec,
    http: &reqwest::Client,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<PathBuf, AppError>
where
    F: Fn(u8) + Send + Sync,
{
    let target = models_dir.join(spec.rel_path);
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }

    if target.exists() {
        let target_check = target.clone();
        let spec_copy = *spec;
        let valid = tokio::task::spawn_blocking(move || is_valid_cached_file(&target_check, &spec_copy))
            .await
            .map_err(|e| AppError::Io(e.to_string()))??;
        if valid {
            on_progress(100);
            return Ok(target);
        }
        let _ = tokio::fs::remove_file(&target).await;
        let _ = tokio::fs::remove_file(sha_marker_path(&target)).await;
    }

    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::Cancelled);
    }

    static PART_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = PART_SEQ.fetch_add(1, Ordering::Relaxed);
    let part_path = target.with_extension(format!("part.{}.{seq}", std::process::id()));

    let resp = http
        .get(spec.url)
        .header("User-Agent", "Orvian/0.1")
        .send()
        .await?
        .error_for_status()
        .map_err(|e| AppError::Network(format!("Téléchargement de {} échoué : {e}", spec.label)))?;

    let total = resp.content_length().unwrap_or(spec.expected_bytes).max(1);
    let mut part_guard = PartFileGuard {
        path: part_path.clone(),
        armed: true,
    };
    let mut file = tokio::fs::File::create(&part_path).await?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_pct: u8 = 0;
    on_progress(0);

    let mut stream = resp.bytes_stream();
    loop {
        if cancel.load(Ordering::Relaxed) {
            drop(file);
            return Err(AppError::Cancelled);
        }
        let next = tokio::time::timeout(std::time::Duration::from_millis(250), stream.next()).await;
        let Some(chunk) = (match next {
            Ok(item) => item,
            Err(_) => continue,
        }) else {
            break;
        };
        let bytes = chunk.map_err(|e| AppError::Network(e.to_string()))?;
        file.write_all(&bytes).await?;
        hasher.update(&bytes);
        downloaded += bytes.len() as u64;
        let pct = ((downloaded.saturating_mul(100)) / total).min(100) as u8;
        if pct != last_pct {
            last_pct = pct;
            on_progress(pct);
        }
    }

    file.flush().await?;
    drop(file);

    let actual_hex = hex::encode(hasher.finalize());
    if !actual_hex.eq_ignore_ascii_case(spec.sha256) {
        return Err(AppError::Io(format!(
            "Empreinte SHA-256 invalide pour {} (attendu {}, reçu {}).",
            spec.label, spec.sha256, actual_hex
        )));
    }

    tokio::fs::rename(&part_path, &target).await?;
    part_guard.armed = false;
    let _ = tokio::fs::write(sha_marker_path(&target), spec.sha256).await;
    on_progress(100);
    Ok(target)
}

pub fn find_file_recursive(root: &Path, filename: &str) -> Option<PathBuf> {
    if !root.is_dir() {
        return None;
    }
    for entry in walkdir::WalkDir::new(root).max_depth(4).into_iter().flatten() {
        if entry.file_type().is_file()
            && entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(filename)
        {
            return Some(entry.path().to_path_buf());
        }
    }
    None
}

fn resolve_tar_binary() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(root) = std::env::var("SystemRoot") {
            let sys_tar = PathBuf::from(root).join("System32").join("tar.exe");
            if sys_tar.is_file() {
                return sys_tar;
            }
        }
    }
    PathBuf::from("tar")
}

async fn extract_zip(zip_path: &Path, dest_dir: &Path, cancel: &AtomicBool) -> Result<(), AppError> {
    let staging = dest_dir.with_extension(format!("staging.{}", std::process::id()));
    let _ = tokio::fs::remove_dir_all(&staging).await;
    tokio::fs::create_dir_all(&staging).await?;
    let mut cmd = Command::new(resolve_tar_binary());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .arg("-xf")
        .arg(zip_path)
        .arg("-C")
        .arg(&staging)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::Io(format!("Extraction ZIP impossible (tar) : {e}")))?;

    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.start_kill();
            let _ = child.wait().await;
            let _ = tokio::fs::remove_dir_all(&staging).await;
            return Err(AppError::Cancelled);
        }
        if let Some(st) = child.try_wait()? {
            break st;
        }
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
    };

    if !status.success() {
        let mut stderr_buf = Vec::new();
        if let Some(mut err) = child.stderr.take() {
            use tokio::io::AsyncReadExt;
            let _ = err.read_to_end(&mut stderr_buf).await;
        }
        let _ = tokio::fs::remove_dir_all(&staging).await;
        let stderr = String::from_utf8_lossy(&stderr_buf);
        return Err(AppError::Io(format!(
            "Extraction ZIP échouée : {}",
            stderr.trim()
        )));
    }

    if dest_dir.exists() {
        let _ = tokio::fs::remove_dir_all(dest_dir).await;
    }
    if let Err(err) = tokio::fs::rename(&staging, dest_dir).await {
        let _ = tokio::fs::remove_dir_all(&staging).await;
        return Err(err.into());
    }
    Ok(())
}

pub async fn ensure_runtime_binary<F>(
    models_dir: &Path,
    subdir: &str,
    exe_name: &str,
    zip_spec: &AssetSpec,
    http: &reqwest::Client,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<PathBuf, AppError>
where
    F: Fn(u8) + Send + Sync,
{
    let bin_dir = models_dir.join("bin").join(subdir);
    if let Some(found) = find_file_recursive(&bin_dir, exe_name) {
        on_progress(100);
        return Ok(found);
    }
    let zip_path = ensure_asset_downloaded(models_dir, zip_spec, http, cancel, on_progress).await?;
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::Cancelled);
    }
    extract_zip(&zip_path, &bin_dir, cancel).await?;
    let _ = tokio::fs::remove_file(&zip_path).await;
    let _ = tokio::fs::remove_file(sha_marker_path(&zip_path)).await;
    find_file_recursive(&bin_dir, exe_name).ok_or_else(|| {
        AppError::Io(format!(
            "Exécutable {exe_name} introuvable après extraction de {}.",
            zip_spec.label
        ))
    })
}
