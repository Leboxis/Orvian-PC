use crate::error::AppError;
use crate::upscale::color::{
    align_up, compute_tiles, crop_nchw, decode_preserving_color_for_scale, encode_png_with_icc,
    extract_tile_nchw_padded, upscale_alpha, validate_output_dimensions, TileAccumulator, OVERLAP,
    TILE_SIZE,
};
use crate::upscale::models::{ensure_model_downloaded, model_spec, UpscaleScale};
use ort::environment::Environment;
use ort::ep::DirectML;
use ort::session::Session;
use ort::value::Tensor;
use rand::Rng;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

static ORT_ENV: OnceLock<Environment> = OnceLock::new();

fn ort_environment() -> Result<&'static Environment, AppError> {
    if let Some(env) = ORT_ENV.get() {
        return Ok(env);
    }
    let env = ort::init()
        .with_name("orvian-upscaler")
        .build()
        .map_err(|e| AppError::Io(format!("Initialisation ONNX Runtime échouée: {e}")))?;
    let _ = ORT_ENV.set(env);
    ORT_ENV
        .get()
        .ok_or_else(|| AppError::Io("Environnement ONNX Runtime indisponible.".into()))
}

const MAX_CACHED_RESULTS: usize = 8;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum UpscaleEvent {
    DownloadingModel {
        percent: u8,
    },
    Running {
        tile: usize,
        total_tiles: usize,
        percent: u8,
        backend: String,
    },
    Encoding,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpscaleOutput {
    pub token: String,
    #[serde(skip)]
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
    pub orig_width: u32,
    pub orig_height: u32,
    pub scale: u8,
    pub backend: String,
    pub elapsed_ms: u64,
    pub bytes_len: u64,
}

struct CachedSession {
    session: Session,
    backend: String,
}

pub struct Upscaler {
    models_dir: PathBuf,
    cache_dir: PathBuf,
    http: reqwest::Client,
    sessions: Arc<Mutex<HashMap<UpscaleScale, Arc<Mutex<CachedSession>>>>>,
    active_cancel: Arc<Mutex<Option<Arc<AtomicBool>>>>,
}

impl Upscaler {
    pub fn new(models_dir: PathBuf, cache_dir: PathBuf) -> Self {
        let _ = std::fs::remove_dir_all(&cache_dir);
        let _ = std::fs::create_dir_all(&cache_dir);
        let _ = std::fs::create_dir_all(&models_dir);
        let http = reqwest::Client::builder()
            .user_agent("Orvian/0.1")
            .connect_timeout(std::time::Duration::from_secs(15))
            .read_timeout(std::time::Duration::from_secs(60))
            .build()
            .unwrap_or_default();
        Self {
            models_dir,
            cache_dir,
            http,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            active_cancel: Arc::new(Mutex::new(None)),
        }
    }

    pub fn validate_token(token: &str) -> Result<(), AppError> {
        if token.len() == 32 && token.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            Ok(())
        } else {
            Err(AppError::InvalidInput("Jeton d'image upscalée invalide.".into()))
        }
    }

    pub fn resolve_cached_path(&self, token: &str) -> Result<PathBuf, AppError> {
        Self::validate_token(token)?;
        let path = self.cache_dir.join(format!("{token}.png"));
        if !path.exists() {
            return Err(AppError::InvalidInput(
                "L'image upscalée n'est plus en cache. Relancez l'amélioration.".into(),
            ));
        }
        Ok(path)
    }

    pub fn cancel_active(&self) {
        if let Ok(guard) = self.active_cancel.lock() {
            if let Some(flag) = guard.as_ref() {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }

    pub fn clear_cache(&self) {
        self.cancel_active();
        if let Ok(entries) = std::fs::read_dir(&self.cache_dir) {
            for e in entries.flatten() {
                if e.path().is_file() {
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
    }

    fn begin_job(&self) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.active_cancel.lock() {
            if let Some(prev) = guard.replace(flag.clone()) {
                prev.store(true, Ordering::Relaxed);
            }
        }
        flag
    }

    pub async fn upscale_bytes<F>(
        &self,
        bytes: Vec<u8>,
        scale: UpscaleScale,
        on_event: F,
    ) -> Result<UpscaleOutput, AppError>
    where
        F: Fn(UpscaleEvent) + Send + Sync + 'static,
    {
        let start = Instant::now();
        let cancel = self.begin_job();
        let on_event = Arc::new(on_event);
        let spec = model_spec(scale);

        let cb_dl = on_event.clone();
        let model_path = ensure_model_downloaded(
            &self.models_dir,
            spec,
            &self.http,
            &cancel,
            move |percent| cb_dl(UpscaleEvent::DownloadingModel { percent }),
        )
        .await?;

        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }

        let sessions = self.sessions.clone();
        let cache_dir = self.cache_dir.clone();
        let cancel_bg = cancel.clone();
        let on_event_bg = on_event.clone();

        tokio::task::spawn_blocking(move || {
            let factor = scale.factor();
            let decoded = decode_preserving_color_for_scale(&bytes, factor)?;
            let (out_w, out_h) = validate_output_dimensions(decoded.width, decoded.height, factor)?;

            let session_arc =
                get_or_load_session(&sessions, scale, &model_path, spec.supports_directml)?;
            let mut cached = session_arc
                .lock()
                .map_err(|_| AppError::Io("Session ONNX verrouillée.".into()))?;
            let mut backend = cached.backend.clone();

            let tiles = compute_tiles(decoded.width, decoded.height, TILE_SIZE, OVERLAP);
            let total_tiles = tiles.len();
            let mut acc = TileAccumulator::new(out_w, out_h);

            for (idx, tile) in tiles.iter().enumerate() {
                if cancel_bg.load(Ordering::Relaxed) {
                    return Err(AppError::Cancelled);
                }
                let pad_w = align_up(tile.w, spec.dim_multiple);
                let pad_h = align_up(tile.h, spec.dim_multiple);
                let input_data = extract_tile_nchw_padded(&decoded, tile, pad_w, pad_h);
                let run_tile = |session: &mut Session, data: Vec<f32>| -> Result<Vec<f32>, AppError> {
                    let input_tensor = Tensor::from_array((
                        [1usize, 3, pad_h as usize, pad_w as usize],
                        data,
                    ))
                    .map_err(|e| AppError::Io(format!("Tenseur d'entrée ONNX invalide: {e}")))?;

                    let outputs = session
                        .run(ort::inputs![input_tensor])
                        .map_err(|e| AppError::Io(format!("Inférence ONNX échouée: {e}")))?;

                    let (_, out_slice) = outputs[0]
                        .try_extract_tensor::<f32>()
                        .map_err(|e| AppError::Io(format!("Extraction tenseur ONNX échouée: {e}")))?;

                    let expected_len = 3 * (pad_w * factor) as usize * (pad_h * factor) as usize;
                    if out_slice.len() != expected_len {
                        return Err(AppError::Io(format!(
                            "Sortie ONNX inattendue ({} valeurs, attendu {expected_len}).",
                            out_slice.len()
                        )));
                    }
                    if pad_w != tile.w || pad_h != tile.h {
                        Ok(crop_nchw(
                            out_slice,
                            (pad_w * factor) as usize,
                            (pad_h * factor) as usize,
                            (tile.w * factor) as usize,
                            (tile.h * factor) as usize,
                        ))
                    } else {
                        Ok(out_slice.to_vec())
                    }
                };

                let out_vec = if cached.backend == "CPU" {
                    run_tile(&mut cached.session, input_data)?
                } else {
                    match run_tile(&mut cached.session, input_data) {
                        Ok(v) => v,
                        Err(_) => {
                            let cpu = load_cpu_session(&model_path)?;
                            cached.session = cpu.session;
                            cached.backend = cpu.backend;
                            backend = cached.backend.clone();
                            let retry_input = extract_tile_nchw_padded(&decoded, tile, pad_w, pad_h);
                            run_tile(&mut cached.session, retry_input)?
                        }
                    }
                };

                acc.blend_tile(tile, factor, OVERLAP, &out_vec);

                let done = idx + 1;
                let percent = ((done * 100) / total_tiles.max(1)).min(100) as u8;
                on_event_bg(UpscaleEvent::Running {
                    tile: done,
                    total_tiles,
                    percent,
                    backend: backend.clone(),
                });
            }

            if cancel_bg.load(Ordering::Relaxed) {
                return Err(AppError::Cancelled);
            }

            on_event_bg(UpscaleEvent::Encoding);
            let orig_width = decoded.width;
            let orig_height = decoded.height;
            let decoded_alpha = decoded.alpha;
            let decoded_icc = decoded.icc_profile;
            drop(decoded.rgb);
            let rgb8 = acc.finalize_rgb8();
            let alpha_up = decoded_alpha
                .as_deref()
                .map(|a| upscale_alpha(a, orig_width, orig_height, out_w, out_h));
            let png_bytes = encode_png_with_icc(
                out_w,
                out_h,
                &rgb8,
                alpha_up.as_deref(),
                decoded_icc.as_deref(),
            )?;

            std::fs::create_dir_all(&cache_dir)?;
            let mut raw = [0u8; 16];
            rand::rng().fill(&mut raw);
            let token = hex::encode(raw);
            let path = cache_dir.join(format!("{token}.png"));
            std::fs::write(&path, &png_bytes)?;
            prune_cache_dir(&cache_dir, MAX_CACHED_RESULTS);

            Ok(UpscaleOutput {
                token,
                path,
                width: out_w,
                height: out_h,
                orig_width,
                orig_height,
                scale: scale.as_u8(),
                backend,
                elapsed_ms: start.elapsed().as_millis() as u64,
                bytes_len: png_bytes.len() as u64,
            })
        })
        .await
        .map_err(|e| AppError::Io(format!("Tâche d'upscale interrompue: {e}")))?
    }
}

fn get_or_load_session(
    sessions: &Arc<Mutex<HashMap<UpscaleScale, Arc<Mutex<CachedSession>>>>>,
    scale: UpscaleScale,
    model_path: &Path,
    supports_directml: bool,
) -> Result<Arc<Mutex<CachedSession>>, AppError> {
    let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = map.get(&scale) {
        return Ok(existing.clone());
    }
    let loaded = load_session(model_path, supports_directml)?;
    let arc = Arc::new(Mutex::new(loaded));
    map.insert(scale, arc.clone());
    Ok(arc)
}

fn load_session(model_path: &Path, supports_directml: bool) -> Result<CachedSession, AppError> {
    let env = ort_environment()?;
    if supports_directml {
        let dml_attempt = (|| -> Result<Session, ort::Error> {
            let mut builder = Session::builder(env)?;
            builder = builder.with_execution_providers([DirectML::default().build()])?;
            builder.commit_from_file(model_path)
        })();

        if let Ok(session) = dml_attempt {
            return Ok(CachedSession {
                session,
                backend: "GPU (DirectML)".to_string(),
            });
        }
    }

    load_cpu_session(model_path)
}

fn load_cpu_session(model_path: &Path) -> Result<CachedSession, AppError> {
    let env = ort_environment()?;
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().min(8))
        .unwrap_or(4);
    let session = (|| -> Result<Session, ort::Error> {
        let mut builder = Session::builder(env)?;
        builder = builder.with_intra_threads(threads)?;
        builder.commit_from_file(model_path)
    })()
    .map_err(|e| AppError::Io(format!("Chargement session ONNX échoué: {e}")))?;

    Ok(CachedSession {
        session,
        backend: "CPU".to_string(),
    })
}

pub fn prune_cache_dir(cache_dir: &Path, max_files: usize) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) != Some("png") {
                return None;
            }
            let modified = e.metadata().ok()?.modified().ok()?;
            Some((modified, p))
        })
        .collect();
    if files.len() <= max_files {
        return;
    }
    files.sort_by_key(|(t, _)| *t);
    let to_remove = files.len() - max_files;
    for (_, path) in files.into_iter().take(to_remove) {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_cache_token() {
        assert!(Upscaler::validate_token("../etc/passwd").is_err());
        assert!(Upscaler::validate_token("").is_err());
        assert!(Upscaler::validate_token("abc").is_err());
        assert!(Upscaler::validate_token("0123456789abcdef0123456789abcdeZ").is_err());
        assert!(Upscaler::validate_token("0123456789abcdef0123456789abcdef").is_ok());
    }

    #[test]
    fn enforces_cache_cap_of_eight_files() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..10 {
            let p = dir.path().join(format!("{i:032x}.png"));
            std::fs::write(&p, b"png").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        prune_cache_dir(dir.path(), MAX_CACHED_RESULTS);
        let remaining = std::fs::read_dir(dir.path()).unwrap().count();
        assert_eq!(remaining, MAX_CACHED_RESULTS);
    }
}
