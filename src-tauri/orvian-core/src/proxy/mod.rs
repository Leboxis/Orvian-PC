use crate::api::client::KDriveClient;
use crate::error::AppError;
use crate::DRIVE_ID;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use rand::Rng;
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;
use tokio::process::Command;
use tokio_util::io::ReaderStream;

#[derive(Clone)]
struct ProxyState {
    client: Arc<KDriveClient>,
    nonce: String,
    upscale_cache_dir: PathBuf,
}

#[derive(Deserialize)]
struct MediaQuery {
    nonce: Option<String>,
    mode: Option<String>,
    start: Option<f64>,
}

pub struct MediaProxy {
    port: u16,
    nonce: String,
}

impl MediaProxy {
    pub async fn start(client: Arc<KDriveClient>, upscale_cache_dir: PathBuf) -> Result<Self, AppError> {
        let mut bytes = [0u8; 16];
        rand::rng().fill(&mut bytes);
        let nonce: String = bytes.iter().map(|b| format!("{b:02x}")).collect();

        let state = ProxyState {
            client,
            nonce: nonce.clone(),
            upscale_cache_dir,
        };
        let app = Router::new()
            .route("/media/{file_id}", get(handle_media).head(handle_media))
            .route("/upscaled/{token}", get(handle_upscaled).head(handle_upscaled))
            .with_state(state);

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        Ok(Self { port, nonce })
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
}

async fn handle_transcode(state: &ProxyState, file_id: u64, start_sec: Option<f64>) -> Response {
    let Some(token) = state.client.token() else {
        return (StatusCode::UNAUTHORIZED, "Auth required").into_response();
    };
    let source_url = format!(
        "{}/2/drive/{DRIVE_ID}/files/{file_id}/download",
        state.client.base_url()
    );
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
        "-headers".into(),
        format!("Authorization: Bearer {token}\r\n"),
    ];
    if let Some(sec) = start_sec {
        if sec > 0.1 {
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

    // Keep child alive inside the stream so dropping the HTTP response kills ffmpeg cleanly.
    let stream = futures_util::stream::unfold(
        (ReaderStream::new(stdout), child),
        |(mut reader, child)| async move {
            use futures_util::StreamExt;
            reader.next().await.map(|chunk| (chunk, (reader, child)))
        },
    );

    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "video/mp4")
        .header("cache-control", "no-store")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response())
}

fn parse_ffmpeg_duration(stderr: &str) -> Option<f64> {
    let idx = stderr.find("Duration: ")?;
    let rest = &stderr[idx + "Duration: ".len()..];
    let stamp = rest.split(',').next()?.trim();
    let mut parts = stamp.split(':');
    let hours: f64 = parts.next()?.parse().ok()?;
    let minutes: f64 = parts.next()?.parse().ok()?;
    let seconds: f64 = parts.next()?.parse().ok()?;
    let total = hours * 3600.0 + minutes * 60.0 + seconds;
    (total.is_finite() && total > 0.0).then_some(total)
}

/// Reads the real duration of the upstream media with `ffmpeg -i`, so the player can
/// seek in transcoded streams whose fragmented MP4 header carries no duration.
async fn handle_probe(state: &ProxyState, file_id: u64) -> Response {
    let Some(token) = state.client.token() else {
        return (StatusCode::UNAUTHORIZED, "Auth required").into_response();
    };
    let source_url = format!(
        "{}/2/drive/{DRIVE_ID}/files/{file_id}/download",
        state.client.base_url()
    );
    let ffmpeg = resolve_ffmpeg_binary();

    let mut cmd = Command::new(&ffmpeg);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let args: Vec<String> = vec![
        "-hide_banner".into(),
        "-headers".into(),
        format!("Authorization: Bearer {token}\r\n"),
        "-i".into(),
        source_url,
    ];
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .args(&args);

    let Ok(mut child) = cmd.spawn() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "ffmpeg unavailable").into_response();
    };
    let Some(mut stderr) = child.stderr.take() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "ffmpeg stderr error").into_response();
    };

    let read = tokio::time::timeout(Duration::from_secs(15), async {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf).await;
        String::from_utf8_lossy(&buf).to_string()
    })
    .await;
    let _ = child.start_kill();
    let _ = child.wait().await;

    match read {
        Ok(text) => match parse_ffmpeg_duration(&text) {
            Some(seconds) => Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "text/plain; charset=utf-8")
                .header("cache-control", "no-store")
                .body(Body::from(format!("{seconds:.3}")))
                .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response()),
            None => (StatusCode::UNPROCESSABLE_ENTITY, "Duration unavailable").into_response(),
        },
        Err(_) => (StatusCode::GATEWAY_TIMEOUT, "Probe timeout").into_response(),
    }
}

async fn handle_media(
    State(state): State<ProxyState>,
    Path(file_id): Path<u64>,
    Query(query): Query<MediaQuery>,
    headers: HeaderMap,
) -> Response {
    if query.nonce.as_deref() != Some(state.nonce.as_str()) {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }

    if query.mode.as_deref() == Some("probe") {
        return handle_probe(&state, file_id).await;
    }

    if query.mode.as_deref() == Some("transcode") {
        return handle_transcode(&state, file_id, query.start).await;
    }

    let endpoint = match query.mode.as_deref() {
        Some("preview") => format!("/2/drive/{DRIVE_ID}/files/{file_id}/preview"),
        _ => format!("/2/drive/{DRIVE_ID}/files/{file_id}/download"),
    };

    let Ok(mut req) = state.client.authed(reqwest::Method::GET, &endpoint) else {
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
    for name in [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
    ] {
        if let Some(val) = upstream.headers().get(name) {
            builder = builder.header(name, val);
        }
    }
    let stream = upstream.bytes_stream();
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Body error").into_response())
}

async fn handle_upscaled(
    State(state): State<ProxyState>,
    Path(token): Path<String>,
    Query(q): Query<MediaQuery>,
) -> Response {
    if q.nonce.as_deref() != Some(state.nonce.as_str()) {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }
    if crate::upscale::Upscaler::validate_token(&token).is_err() {
        return (StatusCode::BAD_REQUEST, "Invalid token").into_response();
    }
    let path = state.upscale_cache_dir.join(format!("{token}.png"));
    let Ok(file) = tokio::fs::File::open(&path).await else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let len = file.metadata().await.map(|m| m.len()).ok();
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "image/png")
        .header("cache-control", "private, max-age=3600");
    if let Some(n) = len {
        builder = builder.header("content-length", n.to_string());
    }
    builder
        .body(Body::from_stream(ReaderStream::new(file)))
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
