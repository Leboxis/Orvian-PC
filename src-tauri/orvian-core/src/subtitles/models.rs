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

pub const COHERE_MODEL: AssetSpec = AssetSpec {
    rel_path: "cohere-transcribe-2-nano-q8_0.gguf",
    label: "Cohere Transcribe 2 Nano Q8",
    url: "https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/e6ea048e799a67d0d41085ccb48d72f34a6aaecb/cohere-transcribe-2-nano-q8_0.gguf",
    expected_bytes: 504_498_240,
    sha256: "190d17c4cc5eb57cea55d4b8dae41ec1c033c6f7e8a7bd1efcd526d0cc4e9037",
};

pub const LANGUAGE_MODEL: AssetSpec = AssetSpec {
    rel_path: "ecapa-lid-107-f16.gguf",
    label: "ECAPA language detection",
    url: "https://huggingface.co/cstr/ecapa-lid-107-GGUF/resolve/4b58255b784cb053591bf10991ef80ff5cc032fb/ecapa-lid-107-f16.gguf",
    expected_bytes: 42_838_944,
    sha256: "59db30ba67cec2f36304f794420779c181124332246f75fc66c349f184110340",
};

pub const TRANSLATOR_MODEL: AssetSpec = AssetSpec {
    rel_path: "Hy-MT3-1.8B-Q8_0.gguf",
    label: "Hy-MT3 1.8B Q8",
    url: "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/Hy-MT3-1.8B-Q8_0.gguf",
    expected_bytes: 1_908_528_448,
    sha256: "03e246991a57d31fe01ac203331e032eabd327ffd0098e570411b811f6119af8",
};

pub const CRISPASR_RUNTIME_ZIP: AssetSpec = AssetSpec {
    rel_path: "bin/crispasr-0.8.61-cuda13.zip",
    label: "moteur CrispASR CUDA 13",
    url: "https://github.com/CrispStrobe/CrispASR/releases/download/v0.8.61/crispasr-windows-x86_64-cuda13.zip",
    expected_bytes: 615_309_198,
    sha256: "3de98a08ba70cc2f4ff89faba7c421eda56b12bd042307db2f2483b4cd316009",
};

pub const LLAMA_RUNTIME_ZIP: AssetSpec = AssetSpec {
    rel_path: "bin/llama-b13584-cuda13.zip",
    label: "moteur Hy-MT3 CUDA 13",
    url: "https://github.com/ggml-org/llama.cpp/releases/download/b13584/llama-b13584-bin-win-cuda-13.5-x64.zip",
    expected_bytes: 239_833_341,
    sha256: "3517d60026fdd97df5e972770d32ac14096fe00934a475dadf09d3ad52d573cd",
};

pub const LLAMA_CUDA_RUNTIME_ZIP: AssetSpec = AssetSpec {
    rel_path: "bin/llama-b13584-cudart-cuda13.zip",
    label: "runtime NVIDIA CUDA 13",
    url: "https://github.com/ggml-org/llama.cpp/releases/download/b13584/cudart-llama-bin-win-cuda-13.5-x64.zip",
    expected_bytes: 426_314_199,
    sha256: "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba",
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

    let stderr_task = child.stderr.take().map(|mut err| {
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            const MAX_STDERR_BYTES: usize = 64 * 1024;
            let mut collected = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                match err.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let remaining = MAX_STDERR_BYTES.saturating_sub(collected.len());
                        if remaining > 0 {
                            collected.extend_from_slice(&chunk[..n.min(remaining)]);
                        }
                    }
                }
            }
            collected
        })
    });

    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.start_kill();
            let _ = child.wait().await;
            if let Some(task) = stderr_task {
                task.abort();
            }
            let _ = tokio::fs::remove_dir_all(&staging).await;
            return Err(AppError::Cancelled);
        }
        if let Some(st) = child.try_wait()? {
            break st;
        }
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
    };

    if !status.success() {
        let stderr_buf = match stderr_task {
            Some(task) => task.await.unwrap_or_default(),
            None => Vec::new(),
        };
        let _ = tokio::fs::remove_dir_all(&staging).await;
        let stderr = String::from_utf8_lossy(&stderr_buf);
        return Err(AppError::Io(format!(
            "Extraction ZIP échouée : {}",
            stderr.trim()
        )));
    }
    if let Some(task) = stderr_task {
        task.abort();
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

const LLAMA_CUDA_DLLS: [&str; 3] = ["cublas64_13.dll", "cublasLt64_13.dll", "cudart64_13.dll"];

fn find_ready_llama_runtime(bin_dir: &Path, exe_name: &str) -> Option<PathBuf> {
    let exe = find_file_recursive(bin_dir, exe_name)?;
    LLAMA_CUDA_DLLS
        .iter()
        .all(|dll| find_file_recursive(bin_dir, dll).is_some())
        .then_some(exe)
}

async fn extract_llama_cuda_runtime(
    zip_path: &Path,
    bin_dir: &Path,
    cancel: &AtomicBool,
) -> Result<(), AppError> {
    let staging = bin_dir.with_extension(format!("cuda-runtime.{}", std::process::id()));
    let _ = tokio::fs::remove_dir_all(&staging).await;
    let result = async {
        extract_zip(zip_path, &staging, cancel).await?;
        for dll in LLAMA_CUDA_DLLS {
            let source = find_file_recursive(&staging, dll).ok_or_else(|| {
                AppError::Io(format!("Runtime CUDA incomplet : {dll} est introuvable."))
            })?;
            let target = bin_dir.join(dll);
            let _ = tokio::fs::remove_file(&target).await;
            tokio::fs::rename(source, target).await?;
        }
        Ok(())
    }
    .await;
    let _ = tokio::fs::remove_dir_all(&staging).await;
    result
}

pub async fn ensure_llama_runtime_binary<F>(
    models_dir: &Path,
    subdir: &str,
    exe_name: &str,
    zip_spec: &AssetSpec,
    cuda_zip_spec: &AssetSpec,
    http: &reqwest::Client,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<PathBuf, AppError>
where
    F: Fn(u8) + Send + Sync,
{
    let bin_dir = models_dir.join("bin").join(subdir);
    if let Some(exe) = find_ready_llama_runtime(&bin_dir, exe_name) {
        on_progress(100);
        return Ok(exe);
    }

    let exe = ensure_runtime_binary(
        models_dir,
        subdir,
        exe_name,
        zip_spec,
        http,
        cancel,
        |pct| on_progress(pct / 2),
    )
    .await?;
    let cuda_zip = ensure_asset_downloaded(
        models_dir,
        cuda_zip_spec,
        http,
        cancel,
        |pct| on_progress(50u8.saturating_add(pct / 2)),
    )
    .await?;
    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::Cancelled);
    }
    extract_llama_cuda_runtime(&cuda_zip, &bin_dir, cancel).await?;
    let _ = tokio::fs::remove_file(&cuda_zip).await;
    let _ = tokio::fs::remove_file(sha_marker_path(&cuda_zip)).await;

    find_ready_llama_runtime(&bin_dir, exe_name)
        .map(|_| exe)
        .ok_or_else(|| {
            AppError::Io(format!(
                "Installation de {} incomplète : exécutable ou DLL CUDA 13 manquante.",
                zip_spec.label
            ))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn llama_runtime_requires_executable_and_all_cuda_dlls() {
        let temp = tempfile::tempdir().unwrap();
        let bin_dir = temp.path().join("llama");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let exe = bin_dir.join("llama-server.exe");
        std::fs::write(&exe, b"exe").unwrap();
        for dll in &LLAMA_CUDA_DLLS[..2] {
            std::fs::write(bin_dir.join(dll), b"dll").unwrap();
        }
        assert!(find_ready_llama_runtime(&bin_dir, "llama-server.exe").is_none());
        std::fs::write(bin_dir.join(LLAMA_CUDA_DLLS[2]), b"dll").unwrap();
        assert_eq!(
            find_ready_llama_runtime(&bin_dir, "llama-server.exe"),
            Some(exe)
        );
    }
}
