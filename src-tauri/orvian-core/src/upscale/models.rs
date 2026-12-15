use crate::error::AppError;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::AsyncWriteExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum UpscaleScale {
    X2 = 2,
    X4 = 4,
}

impl UpscaleScale {
    pub fn from_u8(scale: u8) -> Result<Self, AppError> {
        match scale {
            2 => Ok(Self::X2),
            4 => Ok(Self::X4),
            _ => Err(AppError::InvalidInput(format!(
                "Facteur d'upscale non supporté: ×{scale} (attendu 2 ou 4)."
            ))),
        }
    }

    pub fn factor(self) -> u32 {
        self as u32
    }

    pub fn as_u8(self) -> u8 {
        self as u8
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ModelSpec {
    pub scale: UpscaleScale,
    pub filename: &'static str,
    pub url: &'static str,
    pub expected_bytes: u64,
    pub sha256: &'static str,
    pub dim_multiple: u32,
    pub supports_directml: bool,
}

pub const SPAN_X2: ModelSpec = ModelSpec {
    scale: UpscaleScale::X2,
    filename: "nomosuni_span_x2.onnx",
    url: "https://huggingface.co/kortique/photoview-ai-models/resolve/main/permissive/nomosuni_span_x2.onnx",
    expected_bytes: 1_656_604,
    sha256: "c62d8a06c1c80101f51e5dcbe103b1bd5cbdcf312dac330ebabbaa6d45202fce",
    dim_multiple: 1,
    supports_directml: true,
};

pub const REALESR_X4: ModelSpec = ModelSpec {
    scale: UpscaleScale::X4,
    filename: "realesr-general-x4v3.onnx",
    url: "https://huggingface.co/CoderViking/realesr-general-x4v3-onnx/resolve/main/realesr-general-x4v3.onnx",
    expected_bytes: 4_866_417,
    sha256: "1940a93ee08283a0a7286183186357b1688fe9fa8ede74604b424586aaddf112",
    dim_multiple: 1,
    supports_directml: true,
};

pub fn model_spec(scale: UpscaleScale) -> &'static ModelSpec {
    match scale {
        UpscaleScale::X2 => &SPAN_X2,
        UpscaleScale::X4 => &REALESR_X4,
    }
}

pub fn verify_sha256(path: &Path, expected_hex: &str) -> Result<bool, AppError> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let actual = hex::encode(hasher.finalize());
    Ok(actual.eq_ignore_ascii_case(expected_hex))
}

pub async fn ensure_model_downloaded<F>(
    models_dir: &Path,
    spec: &ModelSpec,
    http: &reqwest::Client,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<PathBuf, AppError>
where
    F: Fn(u8) + Send + Sync,
{
    tokio::fs::create_dir_all(models_dir).await?;
    let target = models_dir.join(spec.filename);
    if target.exists() {
        let target_clone = target.clone();
        let expected = spec.sha256.to_string();
        let valid = tokio::task::spawn_blocking(move || verify_sha256(&target_clone, &expected))
            .await
            .map_err(|e| AppError::Io(e.to_string()))??;
        if valid {
            return Ok(target);
        }
        let _ = tokio::fs::remove_file(&target).await;
    }

    if cancel.load(Ordering::Relaxed) {
        return Err(AppError::Cancelled);
    }

    static PART_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = PART_SEQ.fetch_add(1, Ordering::Relaxed);
    let part_path = models_dir.join(format!("{}.{}.{seq}.part", spec.filename, std::process::id()));

    let resp = http
        .get(spec.url)
        .send()
        .await?
        .error_for_status()
        .map_err(|e| AppError::Network(format!("Téléchargement du modèle échoué: {e}")))?;

    let total = resp.content_length().unwrap_or(spec.expected_bytes).max(1);
    let mut file = tokio::fs::File::create(&part_path).await?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_pct: u8 = 0;
    on_progress(0);

    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(AppError::Cancelled);
        }
        let bytes = match chunk {
            Ok(b) => b,
            Err(e) => {
                drop(file);
                let _ = tokio::fs::remove_file(&part_path).await;
                return Err(AppError::Network(e.to_string()));
            }
        };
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
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(AppError::Io(format!(
            "Empreinte SHA-256 invalide pour {} (attendu {}, reçu {}).",
            spec.filename, spec.sha256, actual_hex
        )));
    }

    tokio::fs::rename(&part_path, &target).await?;
    on_progress(100);
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn downloads_and_verifies_valid_model() {
        let server = MockServer::start().await;
        let payload = b"fake-span-onnx-model-bytes-1234567890".to_vec();
        let expected_sha = hex::encode(Sha256::digest(&payload));

        Mock::given(method("GET"))
            .and(path("/model.onnx"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(payload.clone()))
            .expect(1)
            .mount(&server)
            .await;

        let url: &'static str = Box::leak(format!("{}/model.onnx", server.uri()).into_boxed_str());
        let sha: &'static str = Box::leak(expected_sha.into_boxed_str());
        let spec = ModelSpec {
            scale: UpscaleScale::X2,
            filename: "test_span.onnx",
            url,
            expected_bytes: payload.len() as u64,
            sha256: sha,
            dim_multiple: 1,
            supports_directml: true,
        };

        let dir = tempfile::tempdir().unwrap();
        let http = reqwest::Client::new();
        let cancel = AtomicBool::new(false);

        let p1 = ensure_model_downloaded(dir.path(), &spec, &http, &cancel, |_| {})
            .await
            .expect("first download");
        assert!(p1.exists());
        assert!(!dir.path().join("test_span.onnx.part").exists());

        // Second call must hit cache and not trigger a second HTTP request (wiremock expect(1)).
        let p2 = ensure_model_downloaded(dir.path(), &spec, &http, &cancel, |_| {})
            .await
            .expect("cached hit");
        assert_eq!(p1, p2);
    }

    #[tokio::test]
    async fn rejects_corrupted_sha256_and_cleans_part() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/bad.onnx"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(b"corrupted".to_vec()))
            .mount(&server)
            .await;

        let url: &'static str = Box::leak(format!("{}/bad.onnx", server.uri()).into_boxed_str());
        let spec = ModelSpec {
            scale: UpscaleScale::X4,
            filename: "bad_span.onnx",
            url,
            expected_bytes: 9,
            sha256: "0000000000000000000000000000000000000000000000000000000000000000",
            dim_multiple: 8,
            supports_directml: false,
        };

        let dir = tempfile::tempdir().unwrap();
        let http = reqwest::Client::new();
        let cancel = AtomicBool::new(false);

        let err = ensure_model_downloaded(dir.path(), &spec, &http, &cancel, |_| {})
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Io(_)));
        assert!(!dir.path().join("bad_span.onnx").exists());
        assert!(!dir.path().join("bad_span.onnx.part").exists());
    }
}
