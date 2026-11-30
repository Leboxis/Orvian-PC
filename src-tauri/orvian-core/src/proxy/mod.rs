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
use std::sync::Arc;
use tokio::net::TcpListener;

#[derive(Clone)]
struct ProxyState {
    client: Arc<KDriveClient>,
    nonce: String,
}

#[derive(Deserialize)]
struct MediaQuery {
    nonce: Option<String>,
    mode: Option<String>,
}

pub struct MediaProxy {
    port: u16,
    nonce: String,
}

impl MediaProxy {
    pub async fn start(client: Arc<KDriveClient>) -> Result<Self, AppError> {
        let mut bytes = [0u8; 16];
        rand::rng().fill(&mut bytes);
        let nonce: String = bytes.iter().map(|b| format!("{b:02x}")).collect();

        let state = ProxyState {
            client,
            nonce: nonce.clone(),
        };
        let app = Router::new()
            .route("/media/{file_id}", get(handle_media))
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

    pub fn port(&self) -> u16 {
        self.port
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

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn test_proxy_rejects_missing_or_wrong_nonce_with_403() {
        let server = MockServer::start().await;
        let client = Arc::new(KDriveClient::new(server.uri(), Some("secret-tok".into())).unwrap());
        let proxy = MediaProxy::start(client).await.unwrap();

        let resp = reqwest::get(format!(
            "http://127.0.0.1:{}/media/99?nonce=wrong",
            proxy.port()
        ))
        .await
        .unwrap();
        assert_eq!(resp.status().as_u16(), 403);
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
        let proxy = MediaProxy::start(client).await.unwrap();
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
