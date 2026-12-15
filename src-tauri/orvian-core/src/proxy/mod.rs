use crate::api::client::KDriveClient;
use crate::error::AppError;
use crate::DRIVE_ID;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use rand::Rng;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;
use tokio::process::Command;
use tokio::sync::Semaphore;
use tokio_util::io::ReaderStream;

const MAX_FFMPEG_CONCURRENT: usize = 3;
const MAX_PROBE_CONCURRENT: usize = 2;
const MAX_PROBE_STDERR_BYTES: u64 = 256 * 1024;
const INTERNAL_TOKEN_TTL: Duration = Duration::from_secs(7200);

#[derive(Clone)]
struct ProxyState {
    client: Arc<KDriveClient>,
    nonce: String,
    upscale_cache_dir: PathBuf,
    port: u16,
    internal_tokens: Arc<Mutex<HashMap<String, (u64, Instant)>>>,
    ffmpeg_sem: Arc<Semaphore>,
    probe_sem: Arc<Semaphore>,
}

struct InternalTokenGuard {
    tokens: Arc<Mutex<HashMap<String, (u64, Instant)>>>,
    token: String,
}

impl Drop for InternalTokenGuard {
    fn drop(&mut self) {
        self.tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.token);
    }
}

impl ProxyState {
    fn issue_internal_token(&self, file_id: u64) -> (String, InternalTokenGuard) {
        let mut bytes = [0u8; 16];
        rand::rng().fill(&mut bytes);
        let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let now = Instant::now();
        {
            let mut map = self.internal_tokens.lock().unwrap_or_else(|e| e.into_inner());
            map.retain(|_, (_, created)| now.duration_since(*created) < INTERNAL_TOKEN_TTL);
            map.insert(token.clone(), (file_id, now));
        }
        let guard = InternalTokenGuard {
            tokens: self.internal_tokens.clone(),
            token: token.clone(),
        };
        (token, guard)
    }

    fn resolve_internal_token(&self, token: &str) -> Option<u64> {
        let now = Instant::now();
        let map = self.internal_tokens.lock().unwrap_or_else(|e| e.into_inner());
        map.get(token)
            .filter(|(_, created)| now.duration_since(*created) < INTERNAL_TOKEN_TTL)
            .map(|(file_id, _)| *file_id)
    }
}

fn allowed_cors_origin(headers: &HeaderMap) -> Option<HeaderValue> {
    let origin = headers.get("origin")?.to_str().ok()?;
    let allowed = matches!(
        origin,
        "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost"
    ) || {
        #[cfg(debug_assertions)]
        {
            matches!(origin, "http://localhost:5173" | "http://127.0.0.1:5173")
        }
        #[cfg(not(debug_assertions))]
        {
            false
        }
    };
    allowed.then(|| HeaderValue::from_str(origin).ok()).flatten()
}

fn with_security_and_cors(
    mut builder: axum::http::response::Builder,
    headers: &HeaderMap,
) -> axum::http::response::Builder {
    builder = builder
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "no-referrer");
    if let Some(origin) = allowed_cors_origin(headers) {
        builder = builder
            .header("access-control-allow-origin", origin)
            .header("vary", "Origin");
    }
    builder
}

fn sanitize_media_content_type(raw: Option<&HeaderValue>) -> (String, bool) {
    let ct = raw
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream");
    let mime = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let is_active = matches!(
        mime.as_str(),
        "text/html"
            | "application/xhtml+xml"
            | "image/svg+xml"
            | "application/javascript"
            | "text/javascript"
            | "application/x-javascript"
            | "text/xml"
            | "application/xml"
    );
    if is_active {
        return ("application/octet-stream".to_string(), true);
    }
    let needs_sandbox = !(mime.starts_with("video/")
        || mime.starts_with("audio/")
        || mime.starts_with("image/")
        || mime == "application/pdf");
    (ct.to_string(), needs_sandbox)
}

#[derive(Deserialize)]
struct MediaQuery {
    nonce: Option<String>,
    mode: Option<String>,
    start: Option<f64>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct VideoMeta {
    pub duration_secs: Option<f64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

pub struct MediaProxy {
    port: u16,
    nonce: String,
    state: ProxyState,
}

impl MediaProxy {
    pub async fn start(client: Arc<KDriveClient>, upscale_cache_dir: PathBuf) -> Result<Self, AppError> {
        let mut bytes = [0u8; 16];
        rand::rng().fill(&mut bytes);
        let nonce: String = bytes.iter().map(|b| format!("{b:02x}")).collect();

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();

        let state = ProxyState {
            client,
            nonce: nonce.clone(),
            upscale_cache_dir,
            port,
            internal_tokens: Arc::new(Mutex::new(HashMap::new())),
            ffmpeg_sem: Arc::new(Semaphore::new(MAX_FFMPEG_CONCURRENT)),
            probe_sem: Arc::new(Semaphore::new(MAX_PROBE_CONCURRENT)),
        };
        let app = Router::new()
            .route("/media/{file_id}", get(handle_media).head(handle_media))
            .route("/upscaled/{token}", get(handle_upscaled).head(handle_upscaled))
            .route("/internal/raw/{token}", get(handle_internal_raw).head(handle_internal_raw))
            .with_state(state.clone());

        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        Ok(Self { port, nonce, state })
    }

    pub async fn probe_video_meta(&self, file_id: u64) -> Option<VideoMeta> {
        if self.state.client.token().is_none() {
            return None;
        }
        // Fast path: pure-Rust HTTP Range MP4/MOV moov parser (64KB head / 256KB tail, ~80-150ms, no ffmpeg spawn).
        if let Some(meta) = self.probe_mp4_meta_fast(file_id).await {
            return Some(meta);
        }

        // Fallback for MKV/WebM/AVI or oversized moov atoms: lightweight ffmpeg probe.
        let _permit = self.state.probe_sem.clone().acquire_owned().await.ok()?;
        let (internal_tok, _token_guard) = self.state.issue_internal_token(file_id);
        let source_url = format!("http://127.0.0.1:{}/internal/raw/{internal_tok}", self.port);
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
                "-hide_banner",
                "-probesize",
                "65536",
                "-analyzeduration",
                "0",
                "-i",
                &source_url,
            ]);

        let mut child = cmd.spawn().ok()?;
        let stderr = child.stderr.take()?;
        let read = tokio::time::timeout(Duration::from_secs(8), async {
            let mut buf = Vec::new();
            let mut limited = stderr.take(MAX_PROBE_STDERR_BYTES);
            let _ = limited.read_to_end(&mut buf).await;
            String::from_utf8_lossy(&buf).to_string()
        })
        .await;
        let _ = child.start_kill();
        let _ = child.wait().await;

        let text = read.ok()?;
        let duration_secs = parse_ffmpeg_duration(&text);
        let (width, height) = match parse_ffmpeg_resolution(&text) {
            Some((w, h)) => (Some(w), Some(h)),
            None => (None, None),
        };
        if duration_secs.is_none() && width.is_none() {
            return None;
        }
        Some(VideoMeta {
            duration_secs,
            width,
            height,
        })
    }

    async fn fetch_range_chunk(&self, file_id: u64, start: u64, end: u64) -> Option<(Vec<u8>, Option<u64>)> {
        let path = format!("/2/drive/{DRIVE_ID}/files/{file_id}/download");
        let req = self
            .state
            .client
            .authed(reqwest::Method::GET, &path)
            .ok()?
            .header("Range", format!("bytes={start}-{end}"));
        let resp = tokio::time::timeout(Duration::from_secs(6), req.send())
            .await
            .ok()?
            .ok()?;
        if !resp.status().is_success() && resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            return None;
        }
        let total_len = resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.rsplit('/').next())
            .and_then(|n| n.trim().parse::<u64>().ok());
        let bytes = tokio::time::timeout(Duration::from_secs(6), resp.bytes())
            .await
            .ok()?
            .ok()?;
        Some((bytes.to_vec(), total_len))
    }

    async fn probe_mp4_meta_fast(&self, file_id: u64) -> Option<VideoMeta> {
        let (head, total_len) = self.fetch_range_chunk(file_id, 0, 65_535).await?;
        // Only treat as ISO-BMFF (MP4/MOV/M4V) if ftyp/moov/mdat/wide/free header is present.
        if head.len() < 12 {
            return None;
        }
        let tag = &head[4..8];
        if !matches!(tag, b"ftyp" | b"moov" | b"mdat" | b"wide" | b"free") {
            return None;
        }
        if let Some(meta) = parse_mp4_buffer(&head) {
            return Some(meta);
        }
        let total = total_len?;
        if total <= 65_536 {
            return None;
        }
        let tail_start = total.saturating_sub(262_144);
        let (tail, _) = self.fetch_range_chunk(file_id, tail_start, total - 1).await?;
        parse_mp4_buffer(&tail)
    }

    pub fn url_for_file(&self, file_id: u64, mode: &str) -> String {
        format!(
            "http://127.0.0.1:{}/media/{file_id}?mode={mode}&nonce={}",
            self.port, self.nonce
        )
    }

    pub fn url_for_upscaled(&self, token: &str) -> String {
        format!(
            "http://127.0.0.1:{}/upscaled/{token}?nonce={}",
            self.port, self.nonce
        )
    }

    pub fn port(&self) -> u16 {
        self.port
    }
}

pub fn resolve_ffmpeg_binary() -> PathBuf {
    static FFMPEG_PATH: OnceLock<PathBuf> = OnceLock::new();
    FFMPEG_PATH
        .get_or_init(|| {
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    for name in ["ffmpeg.exe", "ffmpeg-x86_64-pc-windows-msvc.exe"] {
                        let candidate = dir.join(name);
                        if candidate.exists() {
                            return candidate;
                        }
                    }
                    if let Some(dev_bin) = dir
                        .parent()
                        .and_then(|p| p.parent())
                        .map(|p| p.join("binaries").join("ffmpeg-x86_64-pc-windows-msvc.exe"))
                    {
                        if dev_bin.exists() {
                            return dev_bin;
                        }
                    }
                }
            }
            let cwd_bin = PathBuf::from("src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe");
            if cwd_bin.exists() {
                return cwd_bin;
            }
            PathBuf::from("ffmpeg")
        })
        .clone()
}

async fn handle_internal_raw(
    State(state): State<ProxyState>,
    method: Method,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(file_id) = state.resolve_internal_token(&token) else {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    };
    let endpoint = format!("/2/drive/{DRIVE_ID}/files/{file_id}/download");
    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let Ok(mut req) = state.client.authed(req_method, &endpoint) else {
        return (StatusCode::UNAUTHORIZED, "Auth required").into_response();
    };
    req = req.header("Accept-Encoding", "identity");
    if let Some(range) = headers.get("range").and_then(|v| v.to_str().ok()) {
        req = req.header("Range", range);
    }
    let Ok(upstream) = req.send().await else {
        return (StatusCode::BAD_GATEWAY, "Upstream error").into_response();
    };
    let status = StatusCode::from_u16(upstream.status().as_u16())
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let mut builder = Response::builder().status(status);
    for name in ["content-type", "content-length", "content-range", "accept-ranges"] {
        if let Some(val) = upstream.headers().get(name) {
            builder = builder.header(name, val);
        }
    }
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from_stream(upstream.bytes_stream())
    };
    builder
        .body(body)
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response())
}

async fn handle_transcode(
    state: &ProxyState,
    method: &Method,
    file_id: u64,
    start_sec: Option<f64>,
    headers: &HeaderMap,
) -> Response {
    if state.client.token().is_none() {
        return (StatusCode::UNAUTHORIZED, "Auth required").into_response();
    }
    if *method == Method::HEAD {
        return with_security_and_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "video/mp4")
                .header("cache-control", "no-store"),
            headers,
        )
        .body(Body::empty())
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response());
    }
    let Ok(permit) = state.ffmpeg_sem.clone().acquire_owned().await else {
        return (StatusCode::SERVICE_UNAVAILABLE, "Transcoder busy").into_response();
    };
    // Pull from loopback proxy with an ephemeral per-request token so the kDrive Bearer never appears in CLI args.
    let (internal_tok, token_guard) = state.issue_internal_token(file_id);
    let source_url = format!("http://127.0.0.1:{}/internal/raw/{internal_tok}", state.port);
    let ffmpeg = resolve_ffmpeg_binary();

    let mut cmd = Command::new(&ffmpeg);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-reconnect".into(),
        "1".into(),
        "-reconnect_streamed".into(),
        "1".into(),
        "-reconnect_delay_max".into(),
        "2".into(),
    ];
    if let Some(sec) = start_sec {
        if sec.is_finite() && sec > 0.1 && sec < 86_400.0 * 7.0 {
            args.push("-ss".into());
            args.push(format!("{sec:.2}"));
        }
    }
    args.extend([
        "-i".into(),
        source_url,
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "ultrafast".into(),
        "-tune".into(),
        "zerolatency".into(),
        "-crf".into(),
        "22".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "192k".into(),
        "-movflags".into(),
        "frag_keyframe+empty_moov+default_base_moof".into(),
        "-f".into(),
        "mp4".into(),
        "pipe:1".into(),
    ]);
    cmd.kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .args(&args);

    let Ok(mut child) = cmd.spawn() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "ffmpeg unavailable").into_response();
    };
    let Some(stdout) = child.stdout.take() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "ffmpeg stdout error").into_response();
    };

    // Keep child, semaphore permit, and ephemeral token guard alive for the lifetime of the response stream.
    let stream = futures_util::stream::unfold(
        (
            ReaderStream::with_capacity(stdout, 64 * 1024),
            child,
            permit,
            token_guard,
        ),
        |(mut reader, child, permit, token_guard)| async move {
            use futures_util::StreamExt;
            reader
                .next()
                .await
                .map(|chunk| (chunk, (reader, child, permit, token_guard)))
        },
    );

    with_security_and_cors(
        Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "video/mp4")
            .header("cache-control", "no-store"),
        headers,
    )
    .body(Body::from_stream(stream))
    .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response())
}

fn read_be_u32(data: &[u8], off: usize) -> Option<u32> {
    let s = data.get(off..off + 4)?;
    Some(u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

fn read_be_u64(data: &[u8], off: usize) -> Option<u64> {
    let s = data.get(off..off + 8)?;
    Some(u64::from_be_bytes([
        s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
    ]))
}

fn parse_moov_children(moov: &[u8]) -> Option<VideoMeta> {
    let mut duration_secs: Option<f64> = None;
    let mut best_dim: Option<(u32, u32)> = None;
    let mut pos = 0usize;
    while pos + 8 <= moov.len() {
        let size32 = read_be_u32(moov, pos)? as usize;
        let box_type = &moov[pos + 4..pos + 8];
        let (hdr, box_end) = if size32 == 1 {
            let sz64 = read_be_u64(moov, pos + 8)? as usize;
            if sz64 < 16 {
                break;
            }
            (16usize, pos.saturating_add(sz64).min(moov.len()))
        } else if size32 == 0 {
            (8usize, moov.len())
        } else if size32 < 8 {
            break;
        } else {
            (8usize, pos.saturating_add(size32).min(moov.len()))
        };
        let Some(payload) = moov.get(pos + hdr..box_end) else {
            break;
        };
        if box_type == b"mvhd" && !payload.is_empty() {
            let ver = payload[0];
            if ver == 0 && payload.len() >= 20 {
                let ts = read_be_u32(payload, 12).unwrap_or(0);
                let dur = read_be_u32(payload, 16).unwrap_or(0);
                if ts > 0 && dur > 0 {
                    duration_secs = Some(dur as f64 / ts as f64);
                }
            } else if ver == 1 && payload.len() >= 32 {
                let ts = read_be_u32(payload, 20).unwrap_or(0);
                let dur = read_be_u64(payload, 24).unwrap_or(0);
                if ts > 0 && dur > 0 {
                    duration_secs = Some(dur as f64 / ts as f64);
                }
            }
        } else if box_type == b"trak" {
            let mut tpos = 0usize;
            while tpos + 8 <= payload.len() {
                let tsz = read_be_u32(payload, tpos).unwrap_or(0) as usize;
                let ttype = &payload[tpos + 4..tpos + 8];
                if tsz < 8 {
                    break;
                }
                let tend = tpos.saturating_add(tsz).min(payload.len());
                if ttype == b"tkhd" {
                    let tp = &payload[tpos + 8..tend];
                    if !tp.is_empty() {
                        let ver = tp[0];
                        let (w_off, h_off) = if ver == 1 { (88, 92) } else { (76, 80) };
                        if tp.len() >= h_off + 4 {
                            let mut w = read_be_u32(tp, w_off).unwrap_or(0) >> 16;
                            let mut h = read_be_u32(tp, h_off).unwrap_or(0) >> 16;
                            if w_off >= 36 {
                                let m = w_off - 36;
                                let a = read_be_u32(tp, m).unwrap_or(0) as i32;
                                let b = read_be_u32(tp, m + 4).unwrap_or(0) as i32;
                                let c = read_be_u32(tp, m + 12).unwrap_or(0) as i32;
                                let d = read_be_u32(tp, m + 16).unwrap_or(0) as i32;
                                if a == 0 && d == 0 && b != 0 && c != 0 {
                                    std::mem::swap(&mut w, &mut h);
                                }
                            }
                            if (64..=16384).contains(&w) && (64..=16384).contains(&h) {
                                let area = (w as u64) * (h as u64);
                                let prev_area = best_dim
                                    .map(|(pw, ph)| (pw as u64) * (ph as u64))
                                    .unwrap_or(0);
                                if area > prev_area {
                                    best_dim = Some((w, h));
                                }
                            }
                        }
                    }
                }
                if tend <= tpos {
                    break;
                }
                tpos = tend;
            }
        }
        if box_end <= pos {
            break;
        }
        pos = box_end;
    }
    if duration_secs.is_none() && best_dim.is_none() {
        return None;
    }
    Some(VideoMeta {
        duration_secs,
        width: best_dim.map(|(w, _)| w),
        height: best_dim.map(|(_, h)| h),
    })
}

/// Scans an MP4/MOV byte slice (head or tail chunk) for a `moov` box and extracts duration + dimensions.
fn parse_mp4_buffer(buf: &[u8]) -> Option<VideoMeta> {
    let mut i = 0usize;
    while i + 8 <= buf.len() {
        if &buf[i + 4..i + 8] == b"moov" {
            let size32 = read_be_u32(buf, i).unwrap_or(0) as usize;
            let (hdr, end) = if size32 == 1 {
                let sz64 = read_be_u64(buf, i + 8).unwrap_or(0) as usize;
                (16usize, i.saturating_add(sz64).min(buf.len()))
            } else if size32 >= 8 {
                (8usize, i.saturating_add(size32).min(buf.len()))
            } else {
                i += 1;
                continue;
            };
            if end > i + hdr {
                if let Some(meta) = parse_moov_children(&buf[i + hdr..end]) {
                    return Some(meta);
                }
            }
        }
        i += 1;
    }
    None
}

fn parse_ffmpeg_resolution(stderr: &str) -> Option<(u32, u32)> {
    for line in stderr.lines() {
        if !line.contains("Video:") {
            continue;
        }
        for part in line.split(',') {
            let token = part.trim().split_whitespace().next().unwrap_or("");
            if let Some((w_str, h_str)) = token.split_once('x') {
                if let (Ok(w), Ok(h)) = (w_str.parse::<u32>(), h_str.parse::<u32>()) {
                    if (64..=16384).contains(&w) && (64..=16384).contains(&h) {
                        return Some((w, h));
                    }
                }
            }
        }
    }
    None
}

fn parse_ffmpeg_duration(stderr: &str) -> Option<f64> {
    let mut search = stderr;
    while let Some(idx) = search.find("Duration: ") {
        let rest = &search[idx + "Duration: ".len()..];
        if let Some(stamp) = rest.split(',').next().map(str::trim) {
            let mut parts = stamp.split(':');
            if let (Some(h), Some(m), Some(s)) = (parts.next(), parts.next(), parts.next()) {
                if let (Ok(hours), Ok(minutes), Ok(seconds)) =
                    (h.parse::<f64>(), m.parse::<f64>(), s.parse::<f64>())
                {
                    let total = hours * 3600.0 + minutes * 60.0 + seconds;
                    if total.is_finite() && total > 0.0 {
                        return Some(total);
                    }
                }
            }
        }
        search = rest;
    }
    None
}

/// Reads the real duration of the upstream media with `ffmpeg -i`, so the player can
/// seek in transcoded streams whose fragmented MP4 header carries no duration.
async fn handle_probe(state: &ProxyState, method: &Method, file_id: u64, headers: &HeaderMap) -> Response {
    if state.client.token().is_none() {
        return (StatusCode::UNAUTHORIZED, "Auth required").into_response();
    }
    if *method == Method::HEAD {
        return with_security_and_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "text/plain; charset=utf-8")
                .header("cache-control", "no-store"),
            headers,
        )
        .body(Body::empty())
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response());
    }
    let Ok(_permit) = state.ffmpeg_sem.clone().acquire_owned().await else {
        return (StatusCode::SERVICE_UNAVAILABLE, "Probe busy").into_response();
    };
    let (internal_tok, _token_guard) = state.issue_internal_token(file_id);
    let source_url = format!("http://127.0.0.1:{}/internal/raw/{internal_tok}", state.port);
    let ffmpeg = resolve_ffmpeg_binary();

    let mut cmd = Command::new(&ffmpeg);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let args: Vec<String> = vec!["-hide_banner".into(), "-i".into(), source_url];
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .args(&args);

    let Ok(mut child) = cmd.spawn() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "ffmpeg unavailable").into_response();
    };
    let Some(stderr) = child.stderr.take() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "ffmpeg stderr error").into_response();
    };

    let read = tokio::time::timeout(Duration::from_secs(15), async {
        let mut buf = Vec::new();
        let mut limited = stderr.take(MAX_PROBE_STDERR_BYTES);
        let _ = limited.read_to_end(&mut buf).await;
        String::from_utf8_lossy(&buf).to_string()
    })
    .await;
    let _ = child.start_kill();
    let _ = child.wait().await;

    match read {
        Ok(text) => match parse_ffmpeg_duration(&text) {
            Some(seconds) => with_security_and_cors(
                Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "text/plain; charset=utf-8")
                    .header("cache-control", "no-store"),
                headers,
            )
            .body(Body::from(format!("{seconds:.3}")))
            .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response()),
            None => with_security_and_cors(
                Response::builder().status(StatusCode::UNPROCESSABLE_ENTITY),
                headers,
            )
            .body(Body::from("Duration unavailable"))
            .unwrap_or_else(|_| (StatusCode::UNPROCESSABLE_ENTITY, "Duration unavailable").into_response()),
        },
        Err(_) => with_security_and_cors(
            Response::builder().status(StatusCode::GATEWAY_TIMEOUT),
            headers,
        )
        .body(Body::from("Probe timeout"))
        .unwrap_or_else(|_| (StatusCode::GATEWAY_TIMEOUT, "Probe timeout").into_response()),
    }
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn handle_media(
    State(state): State<ProxyState>,
    method: Method,
    Path(file_id): Path<u64>,
    Query(query): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response {
    if !query
        .nonce
        .as_deref()
        .is_some_and(|n| constant_time_eq(n, state.nonce.as_str()))
    {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }

    if query.mode.as_deref() == Some("probe") {
        return handle_probe(&state, &method, file_id, &headers).await;
    }

    if query.mode.as_deref() == Some("transcode") {
        return handle_transcode(&state, &method, file_id, query.start, &headers).await;
    }

    let endpoint = match query.mode.as_deref() {
        Some("preview") => format!("/2/drive/{DRIVE_ID}/files/{file_id}/preview"),
        _ => format!("/2/drive/{DRIVE_ID}/files/{file_id}/download"),
    };

    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let Ok(mut req) = state.client.authed(req_method, &endpoint) else {
        return (StatusCode::UNAUTHORIZED, "Auth required").into_response();
    };
    req = req.header("Accept-Encoding", "identity");
    if let Some(range) = headers.get("range").and_then(|v| v.to_str().ok()) {
        req = req.header("Range", range);
    }

    let Ok(upstream) = req.send().await else {
        return (StatusCode::BAD_GATEWAY, "Upstream error").into_response();
    };

    let status = StatusCode::from_u16(upstream.status().as_u16())
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let (safe_ct, needs_sandbox) = sanitize_media_content_type(upstream.headers().get("content-type"));
    let mut builder = with_security_and_cors(Response::builder().status(status), &headers)
        .header("content-type", safe_ct);
    if needs_sandbox {
        builder = builder.header("content-security-policy", "default-src 'none'; sandbox");
    }
    for name in ["content-length", "content-range", "accept-ranges"] {
        if let Some(val) = upstream.headers().get(name) {
            builder = builder.header(name, val);
        }
    }
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        Body::from_stream(upstream.bytes_stream())
    };
    builder
        .body(body)
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response())
}

async fn handle_upscaled(
    State(state): State<ProxyState>,
    method: Method,
    Path(token): Path<String>,
    Query(q): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response {
    if !q
        .nonce
        .as_deref()
        .is_some_and(|n| constant_time_eq(n, state.nonce.as_str()))
    {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }
    if state.client.token().is_none() {
        return (StatusCode::UNAUTHORIZED, "Auth required").into_response();
    }
    if crate::upscale::Upscaler::validate_token(&token).is_err() {
        return (StatusCode::BAD_REQUEST, "Invalid token").into_response();
    }
    let path = state.upscale_cache_dir.join(format!("{token}.png"));
    if method == Method::HEAD {
        let Ok(meta) = tokio::fs::metadata(&path).await else {
            return (StatusCode::NOT_FOUND, "Not found").into_response();
        };
        return with_security_and_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "image/png")
                .header("cache-control", "private, max-age=3600")
                .header("content-length", meta.len().to_string()),
            &headers,
        )
        .body(Body::empty())
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response());
    }
    let Ok(file) = tokio::fs::File::open(&path).await else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let len = file.metadata().await.map(|m| m.len()).ok();
    let mut builder = with_security_and_cors(
        Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "image/png")
            .header("cache-control", "private, max-age=3600"),
        &headers,
    );
    if let Some(n) = len {
        builder = builder.header("content-length", n.to_string());
    }
    builder
        .body(Body::from_stream(ReaderStream::with_capacity(file, 64 * 1024)))
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn test_proxy_rejects_missing_or_wrong_nonce_with_403() {
        let server = MockServer::start().await;
        let client = Arc::new(KDriveClient::new(server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client, std::env::temp_dir()).await.unwrap();

        let resp = reqwest::get(format!(
            "http://127.0.0.1:{}/media/99?nonce=wrong",
            proxy.port()
        ))
        .await
        .unwrap();
        assert_eq!(resp.status().as_u16(), 403);
    }

    #[test]
    fn test_parse_ffmpeg_duration() {
        assert_eq!(
            parse_ffmpeg_duration("  Duration: 00:12:34.56, start: 0.000000, bitrate: 1234 kb/s"),
            Some(754.56)
        );
        assert_eq!(parse_ffmpeg_duration("  Duration: 01:00:00.00, start: 0"), Some(3600.0));
        assert_eq!(parse_ffmpeg_duration("  Duration: N/A, bitrate: N/A"), None);
        assert_eq!(parse_ffmpeg_duration("no metadata here"), None);
    }

    #[tokio::test]
    async fn test_proxy_forwards_range_header_and_streams_206() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/99/download"))
            .and(header("authorization", "Bearer secret-tok"))
            .and(header("range", "bytes=0-9"))
            .respond_with(
                ResponseTemplate::new(206)
                    .insert_header("content-type", "video/mp4")
                    .insert_header("content-range", "bytes 0-9/100")
                    .insert_header("accept-ranges", "bytes")
                    .set_body_bytes(b"0123456789".to_vec()),
            )
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client, std::env::temp_dir()).await.unwrap();
        let url = proxy.url_for_file(99, "download");

        let resp = reqwest::Client::new()
            .get(&url)
            .header("Range", "bytes=0-9")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status().as_u16(), 206);
        assert_eq!(resp.headers().get("content-range").unwrap(), "bytes 0-9/100");
        assert_eq!(resp.bytes().await.unwrap().as_ref(), b"0123456789");
    }
}
