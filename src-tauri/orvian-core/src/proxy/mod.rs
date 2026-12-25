use crate::api::client::KDriveClient;
use crate::error::AppError;
use crate::DRIVE_ID;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use bytes::Bytes;
use futures_util::StreamExt;
use lru::LruCache;
use rand::Rng;
use reqwest::redirect::Policy;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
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
const MAX_PREWARM_CONCURRENT: usize = 2;
const MAX_PROBE_STDERR_BYTES: u64 = 256 * 1024;
const INTERNAL_TOKEN_TTL: Duration = Duration::from_secs(7200);
const REDIRECT_URL_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_REDIRECT_CACHE_ENTRIES: usize = 256;
const HEAD_CACHE_CHUNK_BYTES: usize = 512 * 1024;
const HEAD_CACHE_MAX_TOTAL_BYTES: usize = 32 * 1024 * 1024;
const HEAD_CACHE_TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Clone)]
struct HeadCacheEntry {
    bytes: Bytes,
    total_size: u64,
    content_type: String,
    created_at: Instant,
}

struct HeadCache {
    map: LruCache<u64, HeadCacheEntry>,
    total_bytes: usize,
}

impl HeadCache {
    fn new() -> Self {
        Self {
            map: LruCache::new(NonZeroUsize::new(128).expect("non-zero capacity")),
            total_bytes: 0,
        }
    }

    fn get_fresh(&mut self, file_id: u64) -> Option<HeadCacheEntry> {
        let now = Instant::now();
        if let Some(entry) = self.map.get(&file_id) {
            if now.duration_since(entry.created_at) < HEAD_CACHE_TTL {
                return Some(entry.clone());
            }
        }
        if let Some(removed) = self.map.pop(&file_id) {
            self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
        }
        None
    }

    fn insert(&mut self, file_id: u64, entry: HeadCacheEntry) {
        if entry.bytes.len() > HEAD_CACHE_CHUNK_BYTES || entry.bytes.is_empty() {
            return;
        }
        if let Some(prev) = self.map.pop(&file_id) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes.len());
        }
        while self.total_bytes.saturating_add(entry.bytes.len()) > HEAD_CACHE_MAX_TOTAL_BYTES {
            let Some((_, evicted)) = self.map.pop_lru() else {
                break;
            };
            self.total_bytes = self.total_bytes.saturating_sub(evicted.bytes.len());
        }
        self.total_bytes = self.total_bytes.saturating_add(entry.bytes.len());
        if let Some((_, evicted)) = self.map.push(file_id, entry) {
            self.total_bytes = self.total_bytes.saturating_sub(evicted.bytes.len());
        }
    }

    fn is_fresh(&mut self, file_id: u64) -> bool {
        self.get_fresh(file_id).is_some()
    }

    fn clear(&mut self) {
        self.map.clear();
        self.total_bytes = 0;
    }
}

struct InflightPrewarmGuard {
    set: Arc<Mutex<HashSet<u64>>>,
    file_id: u64,
}

impl Drop for InflightPrewarmGuard {
    fn drop(&mut self) {
        self.set
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.file_id);
    }
}

#[derive(Clone)]
struct ProxyState {
    client: Arc<KDriveClient>,
    no_redirect_http: reqwest::Client,
    nonce: String,
    upscale_cache_dir: PathBuf,
    subtitle_cache_dir: PathBuf,
    port: u16,
    internal_tokens: Arc<Mutex<HashMap<String, (u64, Instant)>>>,
    redirect_cache: Arc<Mutex<LruCache<u64, (String, Instant)>>>,
    head_cache: Arc<Mutex<HeadCache>>,
    ffmpeg_sem: Arc<Semaphore>,
    probe_sem: Arc<Semaphore>,
    prewarm_sem: Arc<Semaphore>,
    inflight_prewarm: Arc<Mutex<HashSet<u64>>>,
}

pub struct InternalTokenGuard {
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

    fn get_cached_redirect(&self, file_id: u64) -> Option<String> {
        let now = Instant::now();
        let mut cache = self.redirect_cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((url, created)) = cache.get(&file_id) {
            if now.duration_since(*created) < REDIRECT_URL_TTL {
                return Some(url.clone());
            }
        }
        cache.pop(&file_id);
        None
    }

    fn invalidate_redirect(&self, file_id: u64) {
        self.redirect_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pop(&file_id);
    }

    async fn send_download_upstream(
        &self,
        file_id: u64,
        method: reqwest::Method,
        range: Option<&str>,
    ) -> Result<reqwest::Response, StatusCode> {
        let tok = self.client.token().ok_or(StatusCode::UNAUTHORIZED)?;
        let had_cached = self.get_cached_redirect(file_id).is_some();
        if had_cached {
            if let Some(signed_url) = self.get_cached_redirect(file_id) {
                let mut req = self
                    .client
                    .http()
                    .request(method.clone(), &signed_url)
                    .header("Accept-Encoding", "identity");
                if let Some(r) = range {
                    req = req.header("Range", r);
                }
                let resp = req.send().await.map_err(|_| StatusCode::BAD_GATEWAY)?;
                let code = resp.status().as_u16();
                if !matches!(code, 401 | 403 | 404 | 410) {
                    return Ok(resp);
                }
                self.invalidate_redirect(file_id);
            }
        }

        let api_url = format!(
            "{}/2/drive/{DRIVE_ID}/files/{file_id}/download",
            self.client.base_url()
        );
        let mut req = self
            .no_redirect_http
            .request(method.clone(), &api_url)
            .bearer_auth(tok)
            .header("Accept-Encoding", "identity");
        if let Some(r) = range {
            req = req.header("Range", r);
        }
        let resp = req.send().await.map_err(|_| StatusCode::BAD_GATEWAY)?;
        let status = resp.status();
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err(StatusCode::UNAUTHORIZED);
        }
        if status.is_redirection() {
            if let Some(loc) = resp.headers().get("location").and_then(|v| v.to_str().ok()) {
                let resolved = if let Ok(base) = reqwest::Url::parse(&api_url) {
                    base.join(loc)
                        .map(|u| u.to_string())
                        .unwrap_or_else(|_| loc.to_string())
                } else {
                    loc.to_string()
                };
                self.redirect_cache
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .put(file_id, (resolved.clone(), Instant::now()));
                let mut cdn_req = self
                    .client
                    .http()
                    .request(method, &resolved)
                    .header("Accept-Encoding", "identity");
                if let Some(r) = range {
                    cdn_req = cdn_req.header("Range", r);
                }
                return cdn_req.send().await.map_err(|_| StatusCode::BAD_GATEWAY);
            }
        }
        Ok(resp)
    }
}

fn parse_single_byte_range(header: &str) -> Option<(u64, Option<u64>)> {
    let trimmed = header.trim();
    let rest = trimmed.strip_prefix("bytes=")?;
    if rest.contains(',') {
        return None;
    }
    let (start_s, end_s) = rest.split_once('-')?;
    if start_s.is_empty() {
        return None;
    }
    let start = start_s.trim().parse::<u64>().ok()?;
    let end = if end_s.trim().is_empty() {
        None
    } else {
        let e = end_s.trim().parse::<u64>().ok()?;
        if e < start {
            return None;
        }
        Some(e)
    };
    Some((start, end))
}

fn parse_content_range_total(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.rsplit('/').next())
        .and_then(|n| n.trim().parse::<u64>().ok())
}

fn parse_content_range_bounds(headers: &reqwest::header::HeaderMap) -> Option<(u64, u64, u64)> {
    let raw = headers.get("content-range")?.to_str().ok()?;
    let rest = raw.trim().strip_prefix("bytes ")?;
    let (range_part, total_part) = rest.split_once('/')?;
    let total = total_part.trim().parse::<u64>().ok()?;
    let (start_s, end_s) = range_part.split_once('-')?;
    let start = start_s.trim().parse::<u64>().ok()?;
    let end = end_s.trim().parse::<u64>().ok()?;
    Some((start, end, total))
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
    runtime: tokio::runtime::Handle,
}

impl MediaProxy {
    pub async fn start(
        client: Arc<KDriveClient>,
        upscale_cache_dir: PathBuf,
        subtitle_cache_dir: PathBuf,
    ) -> Result<Self, AppError> {
        let mut bytes = [0u8; 16];
        rand::rng().fill(&mut bytes);
        let nonce: String = bytes.iter().map(|b| format!("{b:02x}")).collect();

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();

        let no_redirect_http = reqwest::Client::builder()
            .user_agent("Orvian/0.1")
            .redirect(Policy::none())
            .pool_max_idle_per_host(8)
            .tcp_keepalive(Duration::from_secs(30))
            .http2_keep_alive_interval(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(20))
            .build()?;

        let state = ProxyState {
            client,
            no_redirect_http,
            nonce: nonce.clone(),
            upscale_cache_dir,
            subtitle_cache_dir,
            port,
            internal_tokens: Arc::new(Mutex::new(HashMap::new())),
            redirect_cache: Arc::new(Mutex::new(LruCache::new(
                NonZeroUsize::new(MAX_REDIRECT_CACHE_ENTRIES).expect("non-zero capacity"),
            ))),
            head_cache: Arc::new(Mutex::new(HeadCache::new())),
            ffmpeg_sem: Arc::new(Semaphore::new(MAX_FFMPEG_CONCURRENT)),
            probe_sem: Arc::new(Semaphore::new(MAX_PROBE_CONCURRENT)),
            prewarm_sem: Arc::new(Semaphore::new(MAX_PREWARM_CONCURRENT)),
            inflight_prewarm: Arc::new(Mutex::new(HashSet::new())),
        };
        let app = Router::new()
            .route("/media/{file_id}", get(handle_media).head(handle_media))
            .route("/upscaled/{token}", get(handle_upscaled).head(handle_upscaled))
            .route("/subtitles/{file_id}", get(handle_subtitle).head(handle_subtitle))
            .route("/internal/raw/{token}", get(handle_internal_raw).head(handle_internal_raw))
            .with_state(state.clone());

        let runtime = tokio::runtime::Handle::current();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        Ok(Self {
            port,
            nonce,
            state,
            runtime,
        })
    }

    pub fn clear_caches(&self) {
        self.state
            .redirect_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.state
            .head_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.state
            .internal_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    pub fn warmup_connections(&self) {
        if self.state.client.token().is_none() {
            return;
        }
        let state = self.state.clone();
        self.runtime.spawn(async move {
            let Some(tok) = state.client.token() else {
                return;
            };
            let url = format!("{}/2/drive/{DRIVE_ID}/files/1", state.client.base_url());
            let _ = tokio::time::timeout(
                Duration::from_secs(5),
                state.no_redirect_http.head(&url).bearer_auth(&tok).send(),
            )
            .await;
            let _ = tokio::time::timeout(
                Duration::from_secs(5),
                state.client.http().head(&url).bearer_auth(&tok).send(),
            )
            .await;
        });
    }

    pub async fn prewarm_video(&self, file_id: u64) {
        if self.state.client.token().is_none() {
            return;
        }
        let has_redirect = self.state.get_cached_redirect(file_id).is_some();
        let has_head = self
            .state
            .head_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_fresh(file_id);
        if has_redirect && has_head {
            return;
        }
        {
            let mut inflight = self
                .state
                .inflight_prewarm
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if !inflight.insert(file_id) {
                return;
            }
        }
        let _guard = InflightPrewarmGuard {
            set: self.state.inflight_prewarm.clone(),
            file_id,
        };
        let Ok(_permit) = self.state.prewarm_sem.clone().acquire_owned().await else {
            return;
        };
        let range = format!("bytes=0-{}", HEAD_CACHE_CHUNK_BYTES - 1);
        let Ok(resp) = self
            .state
            .send_download_upstream(file_id, reqwest::Method::GET, Some(&range))
            .await
        else {
            return;
        };
        let status = resp.status();
        if status != reqwest::StatusCode::PARTIAL_CONTENT && status != reqwest::StatusCode::OK {
            return;
        }
        let (safe_ct, _) = sanitize_media_content_type(resp.headers().get("content-type"));
        let total_size = parse_content_range_total(resp.headers()).or_else(|| {
            if status == reqwest::StatusCode::OK {
                resp.content_length()
            } else {
                None
            }
        });
        let Some(total_size) = total_size else {
            return;
        };
        if status == reqwest::StatusCode::OK && total_size > HEAD_CACHE_CHUNK_BYTES as u64 {
            return;
        }
        let body = match tokio::time::timeout(Duration::from_secs(10), async {
            let mut stream = resp.bytes_stream();
            let mut buf = Vec::new();
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.ok()?;
                if buf.len().saturating_add(chunk.len()) > HEAD_CACHE_CHUNK_BYTES {
                    return None;
                }
                buf.extend_from_slice(&chunk);
            }
            Some(Bytes::from(buf))
        })
        .await
        {
            Ok(Some(bytes)) => bytes,
            _ => return,
        };
        if !body.is_empty() && body.len() <= HEAD_CACHE_CHUNK_BYTES {
            self.state
                .head_cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .insert(
                    file_id,
                    HeadCacheEntry {
                        bytes: body,
                        total_size,
                        content_type: safe_ct,
                        created_at: Instant::now(),
                    },
                );
        }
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
        if start == 0 {
            let cached = self
                .state
                .head_cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_fresh(file_id);
            if let Some(entry) = cached {
                let want_end = end.min(entry.total_size.saturating_sub(1));
                if want_end < entry.bytes.len() as u64 {
                    let slice = &entry.bytes[..=(want_end as usize)];
                    return Some((slice.to_vec(), Some(entry.total_size)));
                }
            }
        }
        let range = format!("bytes={start}-{end}");
        let resp = tokio::time::timeout(
            Duration::from_secs(6),
            self.state
                .send_download_upstream(file_id, reqwest::Method::GET, Some(&range)),
        )
        .await
        .ok()?
        .ok()?;
        if !resp.status().is_success() && resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            return None;
        }
        let total_len = parse_content_range_total(resp.headers());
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

    pub fn url_for_subtitle(&self, file_id: u64) -> String {
        format!(
            "http://127.0.0.1:{}/subtitles/{file_id}?nonce={}",
            self.port, self.nonce
        )
    }

    pub fn issue_internal_raw_url(&self, file_id: u64) -> (String, InternalTokenGuard) {
        let (tok, guard) = self.state.issue_internal_token(file_id);
        (
            format!("http://127.0.0.1:{}/internal/raw/{tok}", self.port),
            guard,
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
    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let range = headers.get("range").and_then(|v| v.to_str().ok());
    let upstream = match state.send_download_upstream(file_id, req_method, range).await {
        Ok(r) => r,
        Err(st) => {
            let msg = if st == StatusCode::UNAUTHORIZED {
                "Auth required"
            } else {
                "Upstream error"
            };
            return (st, msg).into_response();
        }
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

    if state.client.token().is_none() {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }

    if query.mode.as_deref() == Some("probe") {
        return handle_probe(&state, &method, file_id, &headers).await;
    }

    if query.mode.as_deref() == Some("transcode") {
        return handle_transcode(&state, &method, file_id, query.start, &headers).await;
    }

    let is_download = query.mode.as_deref() != Some("preview");
    let req_range_header = headers.get("range").and_then(|v| v.to_str().ok());
    let parsed_range = req_range_header.and_then(parse_single_byte_range);

    if is_download && method == Method::GET {
        let cached_entry = state
            .head_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_fresh(file_id);
        if let Some(entry) = cached_entry {
            if entry.total_size > 0 {
                let (req_start, req_end_opt) = match (req_range_header, parsed_range) {
                    (None, _) => (0u64, None),
                    (Some(_), Some((s, e))) => (s, e),
                    (Some(_), None) => (u64::MAX, None),
                };
                if req_start < entry.bytes.len() as u64 && req_start < entry.total_size {
                    let max_end = entry.total_size.saturating_sub(1);
                    let eff_end = req_end_opt.unwrap_or(max_end).min(max_end);
                    let cached_len = entry.bytes.len() as u64;
                    let total_out = eff_end.saturating_sub(req_start).saturating_add(1);
                    let status = if req_range_header.is_some() {
                        StatusCode::PARTIAL_CONTENT
                    } else {
                        StatusCode::OK
                    };
                    let mut builder =
                        with_security_and_cors(Response::builder().status(status), &headers)
                            .header("content-type", entry.content_type.as_str())
                            .header("accept-ranges", "bytes")
                            .header("content-length", total_out.to_string());
                    if req_range_header.is_some() {
                        builder = builder.header(
                            "content-range",
                            format!("bytes {req_start}-{eff_end}/{}", entry.total_size),
                        );
                    }
                    if eff_end < cached_len {
                        let slice = entry
                            .bytes
                            .slice((req_start as usize)..=(eff_end as usize));
                        return builder
                            .body(Body::from(slice))
                            .unwrap_or_else(|_| {
                                (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response()
                            });
                    }
                    let head_slice = entry.bytes.slice((req_start as usize)..);
                    let tail_range = format!("bytes={cached_len}-{eff_end}");
                    if let Ok(tail_resp) = state
                        .send_download_upstream(file_id, reqwest::Method::GET, Some(&tail_range))
                        .await
                    {
                        if tail_resp.status() == reqwest::StatusCode::PARTIAL_CONTENT
                            && matches!(
                                parse_content_range_bounds(tail_resp.headers()),
                                Some((start, end, total))
                                    if start == cached_len
                                        && end == eff_end
                                        && total == entry.total_size
                            )
                        {
                            let head_stream = futures_util::stream::once(async move {
                                Ok::<Bytes, reqwest::Error>(head_slice)
                            });
                            let combined = head_stream.chain(tail_resp.bytes_stream());
                            return builder
                                .body(Body::from_stream(combined))
                                .unwrap_or_else(|_| {
                                    (StatusCode::INTERNAL_SERVER_ERROR, "Body error")
                                        .into_response()
                                });
                        }
                    }
                }
            }
        }
    }

    let read_ahead_req_end: Option<u64> = if is_download && method == Method::GET {
        match parsed_range {
            Some((0, Some(e))) if e >= 4095 && e < (HEAD_CACHE_CHUNK_BYTES as u64 - 1) => Some(e),
            _ => None,
        }
    } else {
        None
    };
    let read_ahead_header =
        read_ahead_req_end.map(|_| format!("bytes=0-{}", HEAD_CACHE_CHUNK_BYTES - 1));

    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let upstream = if is_download {
        let send_range = read_ahead_header.as_deref().or(req_range_header);
        match state
            .send_download_upstream(file_id, req_method, send_range)
            .await
        {
            Ok(r) => r,
            Err(st) => {
                let msg = if st == StatusCode::UNAUTHORIZED {
                    "Auth required"
                } else {
                    "Upstream error"
                };
                return (st, msg).into_response();
            }
        }
    } else {
        let endpoint = format!("/2/drive/{DRIVE_ID}/files/{file_id}/preview");
        let Ok(mut req) = state.client.authed(req_method, &endpoint) else {
            return (StatusCode::UNAUTHORIZED, "Auth required").into_response();
        };
        req = req.header("Accept-Encoding", "identity");
        if let Some(range) = req_range_header {
            req = req.header("Range", range);
        }
        let Ok(resp) = req.send().await else {
            return (StatusCode::BAD_GATEWAY, "Upstream error").into_response();
        };
        resp
    };

    let status = StatusCode::from_u16(upstream.status().as_u16())
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let (safe_ct, needs_sandbox) = sanitize_media_content_type(upstream.headers().get("content-type"));
    let mut builder = with_security_and_cors(Response::builder().status(status), &headers)
        .header("content-type", safe_ct.clone());
    if needs_sandbox {
        builder = builder.header("content-security-policy", "default-src 'none'; sandbox");
    }
    for name in ["content-length", "content-range", "accept-ranges"] {
        if let Some(val) = upstream.headers().get(name) {
            builder = builder.header(name, val);
        }
    }

    if is_download
        && method == Method::GET
        && status == StatusCode::PARTIAL_CONTENT
        && matches!(parsed_range, Some((0, Some(end))) if end < HEAD_CACHE_CHUNK_BYTES as u64)
    {
        if let Some((0, end, total_size)) = parse_content_range_bounds(upstream.headers()) {
            let expected_len = end.saturating_add(1) as usize;
            if expected_len > 0 && expected_len <= HEAD_CACHE_CHUNK_BYTES {
                if let Ok(buf) = upstream.bytes().await {
                    if !buf.is_empty() && buf.len() <= HEAD_CACHE_CHUNK_BYTES {
                        let should_insert = {
                            let mut hc = state
                                .head_cache
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            hc.get_fresh(file_id)
                                .map(|e| buf.len() > e.bytes.len())
                                .unwrap_or(true)
                        };
                        if should_insert {
                            state
                                .head_cache
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .insert(
                                    file_id,
                                    HeadCacheEntry {
                                        bytes: buf.clone(),
                                        total_size,
                                        content_type: safe_ct.clone(),
                                        created_at: Instant::now(),
                                    },
                                );
                        }
                    }
                    let safe_ct_header = safe_ct;
                    if let Some(req_end) = read_ahead_req_end {
                        if !buf.is_empty() {
                            let slice_end = req_end.min(buf.len().saturating_sub(1) as u64);
                            let out_len = slice_end.saturating_add(1);
                            let mut ra_builder = with_security_and_cors(
                                Response::builder().status(StatusCode::PARTIAL_CONTENT),
                                &headers,
                            )
                            .header("content-type", safe_ct_header.as_str())
                            .header("accept-ranges", "bytes")
                            .header("content-range", format!("bytes 0-{slice_end}/{total_size}"))
                            .header("content-length", out_len.to_string());
                            if needs_sandbox {
                                ra_builder = ra_builder
                                    .header("content-security-policy", "default-src 'none'; sandbox");
                            }
                            return ra_builder
                                .body(Body::from(buf.slice(..=(slice_end as usize))))
                                .unwrap_or_else(|_| {
                                    (StatusCode::INTERNAL_SERVER_ERROR, "Body error")
                                        .into_response()
                                });
                        }
                    }
                    return builder
                        .body(Body::from(buf))
                        .unwrap_or_else(|_| {
                            (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response()
                        });
                }
                return (StatusCode::BAD_GATEWAY, "Upstream error").into_response();
            }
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

async fn handle_subtitle(
    State(state): State<ProxyState>,
    method: Method,
    Path(file_id): Path<u64>,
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
    let path = state.subtitle_cache_dir.join(format!("{file_id}.fr.vtt"));
    if method == Method::HEAD {
        let Ok(meta) = tokio::fs::metadata(&path).await else {
            return (StatusCode::NOT_FOUND, "Not found").into_response();
        };
        return with_security_and_cors(
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "text/vtt; charset=utf-8")
                .header("cache-control", "private, no-cache")
                .header("content-length", meta.len().to_string()),
            &headers,
        )
        .body(Body::empty())
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response());
    }
    let Ok(bytes) = tokio::fs::read(&path).await else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    with_security_and_cors(
        Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/vtt; charset=utf-8")
            .header("cache-control", "private, no-cache")
            .header("content-length", bytes.len().to_string()),
        &headers,
    )
    .body(Body::from(bytes))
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
        let proxy = MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap();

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
        let proxy = MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap();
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

    #[tokio::test]
    async fn test_proxy_caches_302_redirect_and_retries_on_403() {
        let api_server = MockServer::start().await;
        let cdn_server = MockServer::start().await;

        let cdn_v1 = format!("{}/signed-v1", cdn_server.uri());
        let cdn_v2 = format!("{}/signed-v2", cdn_server.uri());

        // First call returns v1, second call (after 403 retry) returns v2.
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let calls_ref = calls.clone();
        let v1_ref = cdn_v1.clone();
        let v2_ref = cdn_v2.clone();
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/123/download"))
            .and(header("authorization", "Bearer secret-tok"))
            .respond_with(move |_req: &wiremock::Request| {
                let n = calls_ref.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let loc = if n == 0 { &v1_ref } else { &v2_ref };
                ResponseTemplate::new(302).insert_header("location", loc.as_str())
            })
            .mount(&api_server)
            .await;

        let v1_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let v1_hits_ref = v1_hits.clone();
        Mock::given(method("GET"))
            .and(path("/signed-v1"))
            .respond_with(move |req: &wiremock::Request| {
                let hit = v1_hits_ref.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let range = req.headers.get("range").and_then(|v| v.to_str().ok()).unwrap_or("");
                if hit >= 2 {
                    return ResponseTemplate::new(403);
                }
                if range == "bytes=10-19" {
                    ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 10-19/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(b"abcdefghij".to_vec())
                } else {
                    ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 20-29/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(b"0123456789".to_vec())
                }
            })
            .mount(&cdn_server)
            .await;

        Mock::given(method("GET"))
            .and(path("/signed-v2"))
            .respond_with(
                ResponseTemplate::new(206)
                    .insert_header("content-type", "video/mp4")
                    .insert_header("content-range", "bytes 30-39/100")
                    .insert_header("accept-ranges", "bytes")
                    .set_body_bytes(b"RETRYWORKS".to_vec()),
            )
            .mount(&cdn_server)
            .await;

        let client = Arc::new(KDriveClient::new(api_server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap();
        let url = proxy.url_for_file(123, "download");
        let http = reqwest::Client::new();

        // Request 1: resolves 302 (calls=1) and hits signed-v1 (hit=0).
        let r1 = http.get(&url).header("Range", "bytes=10-19").send().await.unwrap();
        assert_eq!(r1.status().as_u16(), 206);
        assert_eq!(r1.bytes().await.unwrap().as_ref(), b"abcdefghij");
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);

        // Request 2: reuses cached 302 (calls STILL 1!) and hits signed-v1 (hit=1).
        let r2 = http.get(&url).header("Range", "bytes=20-29").send().await.unwrap();
        assert_eq!(r2.status().as_u16(), 206);
        assert_eq!(r2.bytes().await.unwrap().as_ref(), b"0123456789");
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);

        // Request 3: signed-v1 returns 403 -> transparent invalidation + re-resolve 302 (calls=2) + retry on signed-v2.
        let r3 = http.get(&url).header("Range", "bytes=30-39").send().await.unwrap();
        assert_eq!(r3.status().as_u16(), 206);
        assert_eq!(r3.bytes().await.unwrap().as_ref(), b"RETRYWORKS");
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn test_proxy_head_cache_serves_range_and_streams_tail() {
        let server = MockServer::start().await;
        let full_data: Vec<u8> = (0u8..100).collect();

        let head_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let head_hits_ref = head_hits.clone();
        let full_ref = full_data.clone();
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/777/download"))
            .and(header("authorization", "Bearer secret-tok"))
            .respond_with(move |req: &wiremock::Request| {
                let range = req.headers.get("range").and_then(|v| v.to_str().ok()).unwrap_or("");
                if range.starts_with("bytes=0-") {
                    head_hits_ref.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    return ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 0-39/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(full_ref[0..40].to_vec());
                }
                if range == "bytes=40-99" {
                    return ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 40-99/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(full_ref[40..100].to_vec());
                }
                ResponseTemplate::new(416)
            })
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap();
        proxy.prewarm_video(777).await;
        assert_eq!(head_hits.load(std::sync::atomic::Ordering::SeqCst), 1);

        let url = proxy.url_for_file(777, "download");
        let http = reqwest::Client::new();

        // Fully served from RAM head cache: upstream head_hits stays 1.
        let r1 = http.get(&url).header("Range", "bytes=0-9").send().await.unwrap();
        assert_eq!(r1.status().as_u16(), 206);
        assert_eq!(r1.headers().get("content-range").unwrap(), "bytes 0-9/100");
        assert_eq!(r1.bytes().await.unwrap().as_ref(), &full_data[0..10]);
        assert_eq!(head_hits.load(std::sync::atomic::Ordering::SeqCst), 1);

        // Full open range chains RAM head (0..40) + upstream tail (40..100).
        let r2 = http.get(&url).header("Range", "bytes=0-").send().await.unwrap();
        assert_eq!(r2.status().as_u16(), 206);
        assert_eq!(r2.headers().get("content-range").unwrap(), "bytes 0-99/100");
        assert_eq!(r2.bytes().await.unwrap().as_ref(), full_data.as_slice());
        assert_eq!(head_hits.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn test_proxy_read_ahead_upgrades_64k_to_512k_head_cache() {
        let server = MockServer::start().await;
        let full_data: Vec<u8> = (0..16_384u32).map(|i| (i % 251) as u8).collect();
        let seen_ranges = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen_ref = seen_ranges.clone();
        let full_ref = full_data.clone();

        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/888/download"))
            .and(header("authorization", "Bearer secret-tok"))
            .respond_with(move |req: &wiremock::Request| {
                let range = req
                    .headers
                    .get("range")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                seen_ref.lock().unwrap().push(range);
                ResponseTemplate::new(206)
                    .insert_header("content-type", "video/mp4")
                    .insert_header("content-range", "bytes 0-16383/16384")
                    .insert_header("accept-ranges", "bytes")
                    .set_body_bytes(full_ref.clone())
            })
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap();
        let url = proxy.url_for_file(888, "download");
        let http = reqwest::Client::new();

        // Request 1: client asks for 0-4095; proxy upgrades to 0-524287 and returns 0-4095.
        let r1 = http.get(&url).header("Range", "bytes=0-4095").send().await.unwrap();
        assert_eq!(r1.status().as_u16(), 206);
        assert_eq!(r1.headers().get("content-range").unwrap(), "bytes 0-4095/16384");
        assert_eq!(r1.bytes().await.unwrap().as_ref(), &full_data[0..4096]);
        assert_eq!(*seen_ranges.lock().unwrap(), vec!["bytes=0-524287".to_string()]);

        // Request 2: 4096-8191 served directly from RAM head cache with zero extra upstream call.
        let r2 = http.get(&url).header("Range", "bytes=4096-8191").send().await.unwrap();
        assert_eq!(r2.status().as_u16(), 206);
        assert_eq!(r2.headers().get("content-range").unwrap(), "bytes 4096-8191/16384");
        assert_eq!(r2.bytes().await.unwrap().as_ref(), &full_data[4096..8192]);
        assert_eq!(seen_ranges.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn test_warmup_connections_safe_outside_tokio_runtime() {
        let server = MockServer::start().await;
        let client = Arc::new(KDriveClient::new(server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = Arc::new(MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap());
        let proxy_thread = proxy.clone();
        let handle = std::thread::spawn(move || {
            proxy_thread.warmup_connections();
        });
        assert!(handle.join().is_ok());
    }

    #[tokio::test]
    async fn test_proxy_head_cache_does_not_chain_on_200_ok_or_wrong_content_range() {
        let server = MockServer::start().await;
        let full_data: Vec<u8> = (0u8..100).collect();

        // File 2041: tail request returns 200 OK with full file from byte 0.
        let full_2041 = full_data.clone();
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/2041/download"))
            .and(header("authorization", "Bearer secret-tok"))
            .respond_with(move |req: &wiremock::Request| {
                let range = req.headers.get("range").and_then(|v| v.to_str().ok()).unwrap_or("");
                if range.starts_with("bytes=0-524287") {
                    return ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 0-39/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(full_2041[0..40].to_vec());
                }
                ResponseTemplate::new(200)
                    .insert_header("content-type", "video/mp4")
                    .set_body_bytes(full_2041.clone())
            })
            .mount(&server)
            .await;

        // File 2042: tail request returns 206 with mismatched Content-Range start (0 instead of 40).
        let full_2042 = full_data.clone();
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/2042/download"))
            .and(header("authorization", "Bearer secret-tok"))
            .respond_with(move |req: &wiremock::Request| {
                let range = req.headers.get("range").and_then(|v| v.to_str().ok()).unwrap_or("");
                if range.starts_with("bytes=0-524287") {
                    return ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 0-39/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(full_2042[0..40].to_vec());
                }
                if range == "bytes=40-99" {
                    return ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 0-99/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(full_2042.clone());
                }
                ResponseTemplate::new(200)
                    .insert_header("content-type", "video/mp4")
                    .set_body_bytes(full_2042.clone())
            })
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap();
        let http = reqwest::Client::new();

        proxy.prewarm_video(2041).await;
        let r1 = http
            .get(proxy.url_for_file(2041, "download"))
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(r1.status().as_u16(), 200);
        let b1 = r1.bytes().await.unwrap();
        assert_eq!(b1.as_ref(), full_data.as_slice());

        proxy.prewarm_video(2042).await;
        let r2 = http
            .get(proxy.url_for_file(2042, "download"))
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(r2.status().as_u16(), 200);
        let b2 = r2.bytes().await.unwrap();
        assert_eq!(b2.as_ref(), full_data.as_slice());
    }

    #[tokio::test]
    async fn test_proxy_head_cache_rejects_tail_with_wrong_end_or_total() {
        let server = MockServer::start().await;
        let full_data: Vec<u8> = (0u8..100).collect();
        let full_ref = full_data.clone();
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/2043/download"))
            .and(header("authorization", "Bearer secret-tok"))
            .respond_with(move |req: &wiremock::Request| {
                let range = req.headers.get("range").and_then(|v| v.to_str().ok()).unwrap_or("");
                if range.starts_with("bytes=0-524287") {
                    return ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 0-39/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(full_ref[0..40].to_vec());
                }
                if range == "bytes=40-99" {
                    return ResponseTemplate::new(206)
                        .insert_header("content-type", "video/mp4")
                        .insert_header("content-range", "bytes 40-89/100")
                        .insert_header("accept-ranges", "bytes")
                        .set_body_bytes(full_ref[40..90].to_vec());
                }
                ResponseTemplate::new(206)
                    .insert_header("content-type", "video/mp4")
                    .insert_header("content-range", "bytes 0-99/100")
                    .insert_header("accept-ranges", "bytes")
                    .set_body_bytes(full_ref.clone())
            })
            .mount(&server)
            .await;

        let client = Arc::new(KDriveClient::new(server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap();
        proxy.prewarm_video(2043).await;

        let resp = reqwest::Client::new()
            .get(proxy.url_for_file(2043, "download"))
            .header("Range", "bytes=0-")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status().as_u16(), 206);
        assert_eq!(resp.bytes().await.unwrap().as_ref(), full_data.as_slice());
    }

    #[test]
    fn test_head_cache_capacity_eviction_does_not_leak_total_bytes() {
        let mut cache = HeadCache::new();
        let entry_size = 200 * 1024;
        let shared = Bytes::from(vec![0xABu8; entry_size]);

        for file_id in 0..200u64 {
            cache.insert(
                file_id,
                HeadCacheEntry {
                    bytes: shared.clone(),
                    total_size: entry_size as u64,
                    content_type: "video/mp4".to_string(),
                    created_at: Instant::now(),
                },
            );
        }

        assert_eq!(cache.map.len(), 128);
        assert_eq!(cache.total_bytes, 128 * entry_size);
    }

    #[tokio::test]
    async fn test_prewarm_video_skips_oversized_200_ok_and_bounds_stream() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut req_buf = [0u8; 4096];
                    let n = socket.read(&mut req_buf).await.unwrap_or(0);
                    let req_text = String::from_utf8_lossy(&req_buf[..n]);
                    if req_text.contains("/files/333/download") {
                        let resp = "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 2097152\r\nConnection: close\r\n\r\n";
                        let _ = socket.write_all(resp.as_bytes()).await;
                        let _ = socket.write_all(&vec![1u8; 16 * 1024]).await;
                        tokio::time::sleep(Duration::from_secs(12)).await;
                    } else if req_text.contains("/files/334/download") {
                        let resp = "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-524287/2097152\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
                        let _ = socket.write_all(resp.as_bytes()).await;
                        let chunk = vec![2u8; 32 * 1024];
                        let chunk_hdr = format!("{:x}\r\n", chunk.len());
                        // Send 17 * 32 KiB = 544 KiB (> HEAD_CACHE_CHUNK_BYTES = 512 KiB), then stall.
                        for _ in 0..17 {
                            if socket.write_all(chunk_hdr.as_bytes()).await.is_err() {
                                return;
                            }
                            if socket.write_all(&chunk).await.is_err() {
                                return;
                            }
                            if socket.write_all(b"\r\n").await.is_err() {
                                return;
                            }
                        }
                        tokio::time::sleep(Duration::from_secs(12)).await;
                    }
                });
            }
        });

        let base_url = format!("http://{addr}");
        let client = Arc::new(KDriveClient::new(base_url, Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client, std::env::temp_dir(), std::env::temp_dir()).await.unwrap();

        let res_200 = tokio::time::timeout(Duration::from_secs(2), proxy.prewarm_video(333)).await;
        assert!(
            res_200.is_ok(),
            "prewarm_video must reject oversized 200 OK immediately without reading body"
        );
        assert!(
            !proxy.state.head_cache.lock().unwrap().is_fresh(333),
            "oversized 200 OK must not be cached"
        );

        let res_206 = tokio::time::timeout(Duration::from_secs(2), proxy.prewarm_video(334)).await;
        assert!(
            res_206.is_ok(),
            "prewarm_video must stop reading oversized stream immediately"
        );
        assert!(
            !proxy.state.head_cache.lock().unwrap().is_fresh(334),
            "oversized 206 stream must not be cached"
        );

        server_task.abort();
    }
}
