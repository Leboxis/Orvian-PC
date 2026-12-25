mod mutations;
mod uploads;
#[cfg(test)]
mod tests;

use crate::api::models::*;
use crate::error::AppError;
use crate::DRIVE_ID;
use futures_util::StreamExt;
use reqwest::{Client, Method, RequestBuilder, Response};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio_util::io::ReaderStream;

const FILE_WITH_FIELDS: &str = "categories,is_favorite,supported_by";
const FAVORITES_WITH_FIELDS: &str = "categories,supported_by";

/// Thumbnails are disposable: a stalled fetch must not hold a slot for the
/// client-wide 60 s read timeout while the user is scrolling.
const THUMBNAIL_TIMEOUT: Duration = Duration::from_secs(10);

fn normalize_items(items: &mut [FileItem]) {
    for item in items {
        if !item.has_thumbnail && item.supported_by.iter().any(|s| s == "thumbnail") {
            item.has_thumbnail = true;
        }
    }
}

fn pick_random_from(items: Arc<Vec<FileItem>>) -> Option<FileItem> {
    use rand::Rng;

    let media: Vec<&FileItem> = items.iter().filter(|f| is_media_file(f)).collect();
    let pool: Vec<&FileItem> = if media.is_empty() {
        items.iter().filter(|f| f.kind != "dir").collect()
    } else {
        media
    };
    if pool.is_empty() {
        return None;
    }
    let idx = rand::rng().random_range(0..pool.len());
    Some(pool[idx].clone())
}

fn is_media_file(item: &FileItem) -> bool {
    if item.kind == "dir" {
        return false;
    }
    if let Some(mime) = item.mime_type.as_deref() {
        if mime.starts_with("image/") || mime.starts_with("video/") || mime.starts_with("audio/") {
            return true;
        }
    }
    let ext = item
        .name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "bmp"
            | "svg"
            | "mp4"
            | "webm"
            | "mov"
            | "mkv"
            | "avi"
            | "mpeg"
            | "mpg"
            | "m4v"
            | "flv"
            | "wmv"
            | "ts"
            | "mp3"
            | "wav"
            | "ogg"
            | "flac"
            | "m4a"
            | "aac"
    )
}

const MAX_VIEW_INDEX_ENTRIES: usize = 32;
const VIEW_INDEX_CACHE_TTL: Duration = Duration::from_secs(300);
const MAX_VIEW_INDEX_PAGES: usize = 15;
const MAX_SEARCH_INDEX_PAGES: usize = 5;
const MAX_VIEW_INDEX_ITEMS: usize = 15_000;

#[derive(Debug, Clone)]
pub struct ViewIndexQuery {
    pub view: String,
    pub dir_id: Option<u64>,
    pub category_id: Option<u64>,
    pub category_ids: Option<Vec<u64>>,
    pub query: Option<String>,
    pub search_scope: Option<String>,
    pub types: Option<Vec<String>>,
    pub extensions: Option<Vec<String>>,
}

impl ViewIndexQuery {
    pub fn cache_key(&self) -> String {
        match self.view.as_str() {
            "drive" => format!("drive:{}", self.dir_id.unwrap_or(1)),
            "favorites" => "favorites".to_string(),
            "trash" => format!("trash:{}", self.dir_id.unwrap_or(0)),
            "category" => format!("category:{}", self.category_id.unwrap_or(0)),
            "categories_cross" => {
                let mut ids = self.category_ids.clone().unwrap_or_default();
                ids.sort_unstable();
                ids.dedup();
                let id_part = ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join("&");
                let mut ts = self.types.clone().unwrap_or_default();
                ts.sort();
                format!("categories-cross:{id_part}:{}", ts.join(","))
            }
            "search" => {
                let scope = self.search_scope.as_deref().unwrap_or("all");
                let dir = self.dir_id.unwrap_or(0);
                let q = self.query.as_deref().unwrap_or("").trim();
                let mut ts = self.types.clone().unwrap_or_default();
                ts.sort();
                let mut exts = self.extensions.clone().unwrap_or_default();
                exts.sort();
                format!("search:{scope}:{dir}:{q}:{}:{}", ts.join(","), exts.join(","))
            }
            other => format!(
                "{other}:{}:{}:{}:{}",
                self.dir_id.unwrap_or(0),
                self.category_id.unwrap_or(0),
                self.query.as_deref().unwrap_or(""),
                self.search_scope.as_deref().unwrap_or("all")
            ),
        }
    }
}

#[derive(Debug, Clone)]
enum InflightIndexErr {
    AuthRequired,
    Other(String),
}

type InflightIndexRx =
    tokio::sync::watch::Receiver<Option<Result<(Arc<Vec<FileItem>>, bool), InflightIndexErr>>>;

struct InflightEntry {
    id: u64,
    rx: InflightIndexRx,
}

pub struct KDriveClient {
    base_url: String,
    http: Client,
    token: RwLock<Option<String>>,
    preferred_page_limit: AtomicU32,
    view_index_gen: std::sync::atomic::AtomicU64,
    next_inflight_id: std::sync::atomic::AtomicU64,
    view_index_cache: std::sync::Mutex<HashMap<String, (Instant, bool, Arc<Vec<FileItem>>)>>,
    inflight_view_index: std::sync::Mutex<HashMap<String, InflightEntry>>,
}

const URL_PATH_SEGMENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

impl KDriveClient {
    pub fn new(base_url: String, token: Option<String>) -> Result<Self, AppError> {
        let http = Client::builder()
            .user_agent("Orvian/0.1")
            .gzip(true)
            .brotli(true)
            .pool_max_idle_per_host(12)
            .tcp_keepalive(Duration::from_secs(30))
            .http2_keep_alive_interval(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(15))
            // Per-read watchdog: a stalled connection fails instead of hanging forever,
            // while long but active uploads/downloads keep streaming.
            .read_timeout(Duration::from_secs(60))
            .build()?;
        Ok(Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            http,
            token: RwLock::new(token),
            preferred_page_limit: AtomicU32::new(1000),
            view_index_gen: std::sync::atomic::AtomicU64::new(0),
            next_inflight_id: std::sync::atomic::AtomicU64::new(1),
            view_index_cache: std::sync::Mutex::new(HashMap::new()),
            inflight_view_index: std::sync::Mutex::new(HashMap::new()),
        })
    }

    pub fn set_token(&self, token: Option<String>) {
        if let Ok(mut guard) = self.token.write() {
            *guard = token;
        }
        self.invalidate_shuffle_cache();
    }

    pub fn token(&self) -> Option<String> {
        self.token.read().ok().and_then(|g| g.clone())
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn http(&self) -> &Client {
        &self.http
    }

    pub fn authed(&self, method: Method, path: &str) -> Result<RequestBuilder, AppError> {
        let tok = self.token().ok_or(AppError::AuthRequired)?;
        let url = format!("{}{}", self.base_url, path);
        Ok(self.http.request(method, url).bearer_auth(tok))
    }

    async fn send_with_retry<F>(&self, build: F) -> Result<Response, AppError>
    where
        F: Fn() -> Result<RequestBuilder, AppError>,
    {
        const MAX_RETRIES: u32 = 3;
        let mut attempt = 0u32;
        loop {
            let req = build()?;
            match req.send().await {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    if matches!(status, 429 | 502 | 503 | 504) && attempt < MAX_RETRIES {
                        let retry_after = resp
                            .headers()
                            .get("retry-after")
                            .and_then(|v| v.to_str().ok())
                            .and_then(|s| s.trim().parse::<u64>().ok())
                            .map(|secs| Duration::from_secs(secs.min(15)));
                        let backoff = retry_after.unwrap_or_else(|| {
                            let base_ms = 300u64.saturating_mul(1u64 << attempt);
                            let jitter_ms = (attempt as u64 * 73 + 41) % 150;
                            Duration::from_millis(base_ms + jitter_ms)
                        });
                        attempt += 1;
                        tokio::time::sleep(backoff).await;
                        continue;
                    }
                    return Ok(resp);
                }
                Err(e) if (e.is_timeout() || e.is_connect()) && attempt < MAX_RETRIES => {
                    let base_ms = 300u64.saturating_mul(1u64 << attempt);
                    attempt += 1;
                    tokio::time::sleep(Duration::from_millis(base_ms)).await;
                }
                Err(e) => return Err(AppError::from(e)),
            }
        }
    }

    async fn parse_envelope<T: DeserializeOwned>(
        &self,
        resp: Response,
    ) -> Result<(T, Option<String>, bool), AppError> {
        let status = resp.status().as_u16();
        if status == 401 {
            return Err(AppError::AuthRequired);
        }
        let body = resp.bytes().await?;
        let raw: Value = match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(e) => {
                if !(200..300).contains(&status) {
                    let snippet = String::from_utf8_lossy(&body[..body.len().min(200)])
                        .trim()
                        .to_string();
                    return Err(AppError::Api {
                        code: format!("http_{status}"),
                        description: if snippet.is_empty() {
                            format!("HTTP {status}")
                        } else {
                            snippet
                        },
                        status,
                    });
                }
                return Err(AppError::Network(format!("Decode error: {e}")));
            }
        };
        let env: ApiEnvelope<Value> = match serde_json::from_value(raw) {
            Ok(v) => v,
            Err(e) => {
                if !(200..300).contains(&status) {
                    return Err(AppError::Api {
                        code: format!("http_{status}"),
                        description: format!("HTTP {status}: {e}"),
                        status,
                    });
                }
                return Err(AppError::Network(e.to_string()));
            }
        };

        match env.result.as_str() {
            "success" => {
                let data_val = env.data.unwrap_or(Value::Null);
                let data: T = serde_json::from_value(data_val)
                    .map_err(|e| AppError::Network(format!("Decode error: {e}")))?;
                Ok((data, env.cursor, env.has_more.unwrap_or(false)))
            }
            "asynchronous" => {
                let uuid = env
                    .data
                    .as_ref()
                    .and_then(|d| d.get("uuid"))
                    .and_then(|u| u.as_str())
                    .ok_or_else(|| AppError::Network("Missing async task uuid".into()))?
                    .to_string();
                let resolved = self.poll_async_task(&uuid).await?;
                let data: T = serde_json::from_value(resolved)
                    .map_err(|e| AppError::Network(format!("Async decode error: {e}")))?;
                Ok((data, None, false))
            }
            _ => {
                let err = env.error.unwrap_or(ApiErrorBody {
                    code: format!("http_{status}"),
                    description: "Unknown Infomaniak API error".into(),
                });
                Err(AppError::Api {
                    code: err.code,
                    description: err.description,
                    status,
                })
            }
        }
    }

    pub async fn poll_async_task(&self, task_uuid: &str) -> Result<Value, AppError> {
        let mut delay_ms = 250u64;
        for _ in 0..80 {
            let resp = self
                .authed(Method::GET, &format!("/1/async/tasks/{task_uuid}"))?
                .send()
                .await?;
            let (task, _, _): (AsyncTask, _, _) = Box::pin(self.parse_envelope(resp)).await?;
            match task.status.as_str() {
                "executed" => return Ok(task.response.unwrap_or(Value::Null)),
                "failed" => {
                    let err = task.error.unwrap_or(ApiErrorBody {
                        code: "async_failed".into(),
                        description: "Asynchronous task failed".into(),
                    });
                    return Err(AppError::Api {
                        code: err.code,
                        description: err.description,
                        status: 500,
                    });
                }
                _ => {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    delay_ms = (delay_ms * 2).min(2000);
                }
            }
        }
        Err(AppError::Network("Async task polling timed out".into()))
    }

    pub async fn get_profile(&self) -> Result<UserProfile, AppError> {
        let resp = self.authed(Method::GET, "/2/profile")?.send().await?;
        let (profile, _, _) = self.parse_envelope(resp).await?;
        Ok(profile)
    }

    pub async fn get_drive_info(&self) -> Result<DriveInfo, AppError> {
        let resp = self
            .authed(Method::GET, &format!("/2/drive/{DRIVE_ID}"))?
            .send()
            .await?;
        let (info, _, _) = self.parse_envelope(resp).await?;
        Ok(info)
    }

    pub async fn list_directory(
        &self,
        dir_id: u64,
        cursor: Option<&str>,
        limit: u32,
        order_by: &str,
        order_dir: &str,
    ) -> Result<PagedFiles, AppError> {
        let mut active_limit = limit.min(self.preferred_page_limit.load(Ordering::Relaxed));
        loop {
            let resp = self
                .send_with_retry(|| {
                    let mut req = self
                        .authed(
                            Method::GET,
                            &format!("/3/drive/{DRIVE_ID}/files/{dir_id}/files"),
                        )?
                        .query(&[
                            ("with", FILE_WITH_FIELDS),
                            ("limit", &active_limit.to_string()),
                        ]);
                    if !order_by.is_empty() && order_by != "default" {
                        req = req.query(&[
                            ("order_by[]", order_by),
                            (&format!("order_for[{order_by}]"), order_dir),
                        ]);
                    }
                    if let Some(c) = cursor {
                        req = req.query(&[("cursor", c)]);
                    }
                    Ok(req)
                })
                .await?;
            match self.parse_envelope::<Vec<FileItem>>(resp).await {
                Ok((mut files, next_cursor, has_more)) => {
                    normalize_items(&mut files);
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more, cursor));
                }
                Err(AppError::Api {
                    status: 400 | 422, ..
                }) if active_limit > 200 => {
                    self.preferred_page_limit.store(200, Ordering::Relaxed);
                    active_limit = 200;
                }
                Err(e) => return Err(e),
            }
        }
    }

    pub async fn list_directory_light(
        &self,
        dir_id: u64,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<PagedFiles, AppError> {
        let resp = self
            .send_with_retry(|| {
                let mut req = self
                    .authed(
                        Method::GET,
                        &format!("/3/drive/{DRIVE_ID}/files/{dir_id}/files"),
                    )?
                    .query(&[("with", "supported_by"), ("limit", &limit.to_string())]);
                if let Some(c) = cursor {
                    req = req.query(&[("cursor", c)]);
                }
                Ok(req)
            })
            .await?;
        let (mut files, next_cursor, has_more): (Vec<FileItem>, _, _) =
            self.parse_envelope(resp).await?;
        normalize_items(&mut files);
        Ok(PagedFiles::from_page(files, next_cursor, has_more, cursor))
    }

    pub async fn list_directory_for_cleanup(
        &self,
        dir_id: u64,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<PagedFiles, AppError> {
        let resp = self
            .send_with_retry(|| {
                let mut req = self
                    .authed(
                        Method::GET,
                        &format!("/3/drive/{DRIVE_ID}/files/{dir_id}/files"),
                    )?
                    .query(&[
                        ("with", "supported_by,is_favorite"),
                        ("limit", &limit.to_string()),
                    ]);
                if let Some(c) = cursor {
                    req = req.query(&[("cursor", c)]);
                }
                Ok(req)
            })
            .await?;
        let (mut files, next_cursor, has_more): (Vec<FileItem>, _, _) =
            self.parse_envelope(resp).await?;
        normalize_items(&mut files);
        Ok(PagedFiles::from_page(files, next_cursor, has_more, cursor))
    }

    pub async fn get_file(&self, file_id: u64) -> Result<FileItem, AppError> {
        let resp = self
            .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/{file_id}"))?
            .query(&[("with", FILE_WITH_FIELDS)])
            .send()
            .await?;
        let (item, _, _) = self.parse_envelope(resp).await?;
        Ok(item)
    }

    pub async fn list_special(
        &self,
        endpoint: &str,
        cursor: Option<&str>,
        limit: u32,
        order_by: Option<&str>,
        order_dir: Option<&str>,
    ) -> Result<PagedFiles, AppError> {
        let is_favorites = endpoint == "files/favorites";
        let with_fields = if is_favorites {
            FAVORITES_WITH_FIELDS
        } else {
            FILE_WITH_FIELDS
        };
        let mut active_limit = limit;
        loop {
            let mut req = self
                .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/{endpoint}"))?
                .query(&[
                    ("with", with_fields),
                    ("limit", &active_limit.to_string()),
                ]);
            if let Some(ob) = order_by {
                if !ob.is_empty() && ob != "default" {
                    let od = order_dir.unwrap_or("desc");
                    req = req.query(&[
                        ("order_by[]", ob),
                        (&format!("order_for[{ob}]"), od),
                    ]);
                }
            }
            if let Some(c) = cursor {
                req = req.query(&[("cursor", c)]);
            }
            match self.parse_envelope::<Vec<FileItem>>(req.send().await?).await {
                Ok((mut files, next_cursor, has_more)) => {
                    if is_favorites {
                        for item in &mut files {
                            item.is_favorite = true;
                        }
                    }
                    normalize_items(&mut files);
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more, cursor));
                }
                Err(AppError::Api {
                    status: 400 | 422, ..
                }) if active_limit > 200 => {
                    active_limit = 200;
                }
                Err(e) => return Err(e),
            }
        }
    }

    pub async fn list_recent_files(
        &self,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<PagedFiles, AppError> {
        let capped = limit.clamp(5, 200) as usize;
        let mut attempts = 0u32;
        let mut failures = 0u32;
        let mut last_err: Option<AppError> = None;

        let is_fallback_cursor = cursor.map(|c| c.starts_with("lm:")).unwrap_or(false);

        if !is_fallback_cursor {
            // 1) Primary source (same as Orvian web app): v3 file activities filtered on file_create
            attempts += 1;
            let activities_res = async {
                let mut seen = std::collections::HashSet::new();
                let mut out = Vec::new();
                let mut cur: Option<String> = cursor.map(|s| s.to_string());
                let mut has_more = false;

                for _ in 0..3 {
                    let probe = (capped * 2).clamp(50, 100);
                    let resp = self
                        .send_with_retry(|| {
                            let mut req = self
                                .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/activities"))?
                                .query(&[
                                    ("limit", probe.to_string()),
                                    ("depth", "unlimited".to_string()),
                                    ("order_by", "created_at".to_string()),
                                    ("order", "desc".to_string()),
                                    ("with", "file,file.categories".to_string()),
                                    ("actions[]", "file_create".to_string()),
                                ]);
                            if let Some(ref c) = cur {
                                req = req.query(&[("cursor", c.as_str())]);
                            }
                            Ok(req)
                        })
                        .await?;
                    let (entries, next_cur, more): (Vec<ActivityFileEntry>, _, _) =
                        self.parse_envelope(resp).await?;
                    cur = next_cur;
                    has_more = more;

                    for entry in entries {
                        let Some(mut file) = entry.file else { continue };
                        if file.kind == "dir" || file.name.is_empty() {
                            continue;
                        }
                        if !seen.insert(file.id) {
                            continue;
                        }
                        if file.created_at.is_none() {
                            file.created_at = entry.created_at;
                        }
                        out.push(file);
                    }

                    if out.len() >= capped || !has_more || cur.is_none() {
                        break;
                    }
                }

                normalize_items(&mut out);
                Ok::<PagedFiles, AppError>(PagedFiles::from_page(out, cur, has_more, cursor))
            }
            .await;

            match activities_res {
                Ok(page) if !page.files.is_empty() || cursor.is_some() => {
                    return Ok(page);
                }
                Ok(_) => {}
                Err(AppError::AuthRequired) => return Err(AppError::AuthRequired),
                Err(e) if cursor.is_some() => return Err(e),
                Err(e) => {
                    failures += 1;
                    last_err = Some(e);
                }
            }
        }

        // 2) Fallback: paginated files/last_modified with lightweight `with=categories`
        attempts += 1;
        let lm_cursor = cursor.and_then(|c| c.strip_prefix("lm:"));
        let lm_res = async {
            let mut req = self
                .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/last_modified"))?
                .query(&[("limit", capped.to_string()), ("with", "categories".to_string())]);
            if let Some(c) = lm_cursor {
                req = req.query(&[("cursor", c)]);
            }
            let (mut files, next_cur, has_more): (Vec<FileItem>, _, _) =
                self.parse_envelope(req.send().await?).await?;
            files.retain(|f| f.kind != "dir" && !f.name.is_empty());
            normalize_items(&mut files);
            Ok::<PagedFiles, AppError>(PagedFiles::from_page(
                files,
                next_cur.map(|c| format!("lm:{c}")),
                has_more,
                cursor,
            ))
        }
        .await;

        match lm_res {
            Ok(page) => Ok(page),
            Err(AppError::AuthRequired) => Err(AppError::AuthRequired),
            Err(e) => {
                failures += 1;
                if failures == attempts {
                    Err(last_err.unwrap_or(e))
                } else {
                    Ok(PagedFiles::from_page(Vec::new(), None, false, cursor))
                }
            }
        }
    }

    pub async fn list_categories(&self) -> Result<Vec<Category>, AppError> {
        let resp = self
            .authed(Method::GET, &format!("/2/drive/{DRIVE_ID}/categories"))?
            .send()
            .await?;
        let (cats, _, _) = self.parse_envelope(resp).await?;
        Ok(cats)
    }

    pub async fn create_category(&self, name: &str, color: &str) -> Result<Category, AppError> {
        let resp = self
            .authed(Method::POST, &format!("/2/drive/{DRIVE_ID}/categories"))?
            .json(&json!({ "name": name, "color": color }))
            .send()
            .await?;
        let (cat, _, _) = self.parse_envelope(resp).await?;
        self.invalidate_shuffle_cache();
        Ok(cat)
    }

    pub async fn update_category(
        &self,
        cat_id: u64,
        name: &str,
        color: Option<&str>,
    ) -> Result<Category, AppError> {
        let mut body = serde_json::Map::new();
        body.insert("name".into(), json!(name));
        if let Some(c) = color {
            if !c.trim().is_empty() {
                body.insert("color".into(), json!(c.trim()));
            }
        }
        let resp = self
            .authed(
                Method::PUT,
                &format!("/2/drive/{DRIVE_ID}/categories/{cat_id}"),
            )?
            .json(&Value::Object(body))
            .send()
            .await?;
        let (cat, _, _) = self.parse_envelope(resp).await?;
        self.invalidate_shuffle_cache();
        Ok(cat)
    }

    pub async fn delete_category(&self, cat_id: u64) -> Result<Value, AppError> {
        let resp = self
            .authed(
                Method::DELETE,
                &format!("/2/drive/{DRIVE_ID}/categories/{cat_id}"),
            )?
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        self.invalidate_shuffle_cache();
        Ok(val)
    }

    pub async fn list_category_files(
        &self,
        cat_id: u64,
        cursor: Option<&str>,
        limit: u32,
        order_by: Option<&str>,
        order_dir: Option<&str>,
    ) -> Result<PagedFiles, AppError> {
        self.list_special(
            &format!("categories/{cat_id}/files"),
            cursor,
            limit,
            order_by,
            order_dir,
        )
        .await
    }

    pub async fn list_cross_category_files(
        &self,
        category_ids: &[u64],
        cursor: Option<&str>,
        limit: u32,
        types: Option<&[String]>,
    ) -> Result<PagedFiles, AppError> {
        if category_ids.is_empty() {
            return Ok(PagedFiles::from_page(Vec::new(), None, false, None));
        }
        if category_ids.len() == 1 && types.map(|t| t.is_empty()).unwrap_or(true) {
            return self
                .list_category_files(category_ids[0], cursor, limit, None, None)
                .await;
        }
        let pattern = category_ids
            .iter()
            .map(|id| id.to_string())
            .collect::<Vec<_>>()
            .join("&");
        let mut active_limit = limit;
        loop {
            let mut req = self
                .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/search"))?
                .query(&[
                    ("category", pattern.as_str()),
                    ("with", FILE_WITH_FIELDS),
                    ("limit", &active_limit.to_string()),
                ]);
            if let Some(ts) = types {
                for t in ts {
                    req = req.query(&[("types[]", t.as_str())]);
                }
            }
            if let Some(c) = cursor {
                req = req.query(&[("cursor", c)]);
            }
            match self.parse_envelope::<Vec<FileItem>>(req.send().await?).await {
                Ok((mut files, next_cursor, has_more)) => {
                    normalize_items(&mut files);
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more, cursor));
                }
                Err(AppError::Api {
                    status: 400 | 422, ..
                }) if active_limit > 200 => {
                    active_limit = 200;
                }
                Err(e) => return Err(e),
            }
        }
    }

    pub async fn empty_trash(&self) -> Result<bool, AppError> {
        let resp = self
            .authed(Method::DELETE, &format!("/2/drive/{DRIVE_ID}/trash"))?
            .send()
            .await?;
        let (ok, _, _) = self.parse_envelope(resp).await?;
        if ok {
            self.invalidate_shuffle_cache();
        }
        Ok(ok)
    }

    pub async fn get_trash_count(&self) -> Result<TrashCount, AppError> {
        let resp = self
            .authed(Method::GET, &format!("/2/drive/{DRIVE_ID}/trash/count"))?
            .send()
            .await?;
        let (count, _, _) = self.parse_envelope(resp).await?;
        Ok(count)
    }

    pub async fn list_trash_directory(
        &self,
        dir_id: u64,
        cursor: Option<&str>,
        limit: u32,
        order_by: Option<&str>,
        order_dir: Option<&str>,
    ) -> Result<PagedFiles, AppError> {
        let mut active_limit = limit;
        loop {
            let mut req = self
                .authed(
                    Method::GET,
                    &format!("/3/drive/{DRIVE_ID}/trash/{dir_id}/files"),
                )?
                .query(&[
                    ("with", FILE_WITH_FIELDS),
                    ("limit", &active_limit.to_string()),
                ]);
            if let Some(ob) = order_by {
                if !ob.is_empty() && ob != "default" {
                    let od = order_dir.unwrap_or("desc");
                    req = req.query(&[
                        ("order_by[]", ob),
                        (&format!("order_for[{ob}]"), od),
                    ]);
                }
            }
            if let Some(c) = cursor {
                req = req.query(&[("cursor", c)]);
            }
            match self.parse_envelope::<Vec<FileItem>>(req.send().await?).await {
                Ok((mut files, next_cursor, has_more)) => {
                    normalize_items(&mut files);
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more, cursor));
                }
                Err(AppError::Api {
                    status: 400 | 422, ..
                }) if active_limit > 200 => {
                    active_limit = 200;
                }
                Err(e) => return Err(e),
            }
        }
    }

    pub async fn fetch_trash_thumbnail(
        &self,
        file_id: u64,
        width: u32,
        height: u32,
    ) -> Result<(Vec<u8>, String), AppError> {
        let w = width.clamp(10, 400);
        let h = height.clamp(10, 400);
        let resp = self
            .authed(
                Method::GET,
                &format!("/2/drive/{DRIVE_ID}/trash/{file_id}/thumbnail"),
            )?
            .query(&[("width", w.to_string()), ("height", h.to_string())])
            .timeout(THUMBNAIL_TIMEOUT)
            .send()
            .await?;
        if resp.status().as_u16() == 401 {
            return Err(AppError::AuthRequired);
        }
        if !resp.status().is_success() {
            return Err(AppError::Api {
                code: "thumbnail_error".into(),
                description: format!("HTTP {}", resp.status()),
                status: resp.status().as_u16(),
            });
        }
        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("image/jpeg")
            .to_string();
        let bytes = resp.bytes().await?.to_vec();
        Ok((bytes, ct))
    }

    pub async fn cancel_actions(&self, cancel_ids: &[String]) -> Result<Value, AppError> {
        if cancel_ids.is_empty() {
            return Ok(Value::Null);
        }
        let body = if cancel_ids.len() == 1 {
            json!({ "cancel_id": cancel_ids[0] })
        } else {
            json!({ "cancel_ids": cancel_ids })
        };
        let resp = self
            .authed(Method::POST, &format!("/2/drive/{DRIVE_ID}/cancel"))?
            .json(&body)
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        self.invalidate_shuffle_cache();
        Ok(val)
    }

    pub async fn search_files(
        &self,
        query: &str,
        scope: Option<&str>,
        cursor: Option<&str>,
        limit: u32,
        types: Option<&[String]>,
        order_by: Option<&str>,
        order_dir: Option<&str>,
        directory_id: Option<u64>,
        extensions: Option<&[String]>,
    ) -> Result<PagedFiles, AppError> {
        let path = match scope {
            Some("favorites") => format!("/3/drive/{DRIVE_ID}/files/search/favorites"),
            Some("trash") => format!("/3/drive/{DRIVE_ID}/files/search/trash"),
            Some("shared_with_me") => format!("/3/drive/{DRIVE_ID}/files/search/shared_with_me"),
            _ => format!("/3/drive/{DRIVE_ID}/files/search"),
        };
        let mut active_limit = limit;
        loop {
            let mut req = self.authed(Method::GET, &path)?.query(&[
                ("with", FILE_WITH_FIELDS),
                ("limit", &active_limit.to_string()),
            ]);
            if !query.trim().is_empty() {
                req = req.query(&[("query", query)]);
            }
            if let Some(exts) = extensions {
                for ext in exts {
                    req = req.query(&[("extensions[]", ext.as_str())]);
                }
            }
            if let Some(dir_id) = directory_id {
                if scope.is_none() || scope == Some("all") {
                    req = req.query(&[
                        ("directory_id", dir_id.to_string()),
                        ("depth", "unlimited".to_string()),
                    ]);
                }
            }
            if let Some(ob) = order_by {
                if !ob.is_empty() && ob != "default" {
                    let od = order_dir.unwrap_or("desc");
                    req = req.query(&[
                        ("order_by[]", ob),
                        (&format!("order_for[{ob}]"), od),
                    ]);
                }
            }
            if let Some(ts) = types {
                for t in ts {
                    req = req.query(&[("types[]", t.as_str())]);
                }
            }
            if let Some(c) = cursor {
                req = req.query(&[("cursor", c)]);
            }
            match self.parse_envelope::<Vec<FileItem>>(req.send().await?).await {
                Ok((mut files, next_cursor, has_more)) => {
                    normalize_items(&mut files);
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more, cursor));
                }
                Err(AppError::Api {
                    status: 400 | 422, ..
                }) if active_limit > 200 => {
                    self.preferred_page_limit.store(200, Ordering::Relaxed);
                    active_limit = 200;
                }
                Err(e) => return Err(e),
            }
        }
    }

    pub async fn list_largest_files(&self, max_files: u32) -> Result<Vec<FileItem>, AppError> {
        let target = max_files.max(1) as usize;
        let mut active_limit = max_files.clamp(1, 1000);
        let mut cursor: Option<String> = None;
        let mut collected: Vec<FileItem> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let started = Instant::now();
        let mut pages = 0u32;

        loop {
            let mut req = self
                .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/largest"))?
                .query(&[
                    ("with", FAVORITES_WITH_FIELDS),
                    ("limit", &active_limit.to_string()),
                ]);
            if let Some(c) = cursor.as_deref() {
                req = req.query(&[("cursor", c)]);
            }
            match self.parse_envelope::<Vec<FileItem>>(req.send().await?).await {
                Ok((mut files, next_cursor, has_more)) => {
                    pages += 1;
                    files.retain(|f| f.kind != "dir");
                    normalize_items(&mut files);
                    for file in files {
                        if seen.insert(file.id) {
                            collected.push(file);
                            if collected.len() >= target {
                                break;
                            }
                        }
                    }
                    if !has_more
                        || next_cursor.is_none()
                        || collected.len() >= target
                        || pages >= 15
                        || started.elapsed() >= Duration::from_secs(12)
                    {
                        return Ok(collected);
                    }
                    cursor = next_cursor;
                }
                Err(AppError::Api {
                    status: 400 | 422, ..
                }) if active_limit > 200 => {
                    active_limit = 200;
                }
                Err(e) => {
                    if !collected.is_empty() {
                        return Ok(collected);
                    }
                    return Err(e);
                }
            }
        }
    }

    pub async fn list_largest_by_types(
        &self,
        types: &[&str],
        limit: u32,
    ) -> Result<Vec<FileItem>, AppError> {
        let mut active_limit = 200u32;
        let max_keep = limit.max(60) as usize;
        loop {
            let mut req = self
                .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/search"))?
                .query(&[
                    ("with", FAVORITES_WITH_FIELDS),
                    ("limit", &active_limit.to_string()),
                    ("order_by[]", "last_modified_at"),
                    ("order_for[last_modified_at]", "desc"),
                ]);
            for t in types {
                req = req.query(&[("types[]", *t)]);
            }
            match self.parse_envelope::<Vec<FileItem>>(req.send().await?).await {
                Ok((mut files, _, _)) => {
                    files.retain(|f| f.kind != "dir");
                    normalize_items(&mut files);
                    files.sort_by(|a, b| b.size.unwrap_or(0).cmp(&a.size.unwrap_or(0)));
                    files.truncate(max_keep);
                    return Ok(files);
                }
                Err(AppError::Api {
                    status: 400 | 422, ..
                }) if active_limit > 50 => {
                    active_limit = 50;
                }
                Err(e) => return Err(e),
            }
        }
    }

    pub async fn get_size_statistics(&self, days: u64) -> Result<Vec<StorageHistoryPoint>, AppError> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let from = now.saturating_sub((days * 86_400) as i64);
        let resp = self
            .authed(
                Method::GET,
                &format!("/2/drive/{DRIVE_ID}/statistics/sizes"),
            )?
            .query(&[
                ("from", from.to_string()),
                ("until", now.to_string()),
                ("interval", "24".to_string()),
                ("metrics[]", "files".to_string()),
                ("metrics[]", "trash".to_string()),
                ("metrics[]", "versions".to_string()),
            ])
            .send()
            .await?;
        let (val, _, _): (Value, _, _) = self.parse_envelope(resp).await?;
        let mut points = Vec::new();
        if let Some(arr) = val.as_array() {
            for entry in arr {
                let ts = entry
                    .get("date")
                    .or_else(|| entry.get("timestamp"))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let files_b = entry.get("files").and_then(|v| v.as_u64()).unwrap_or(0);
                let trash_b = entry.get("trash").and_then(|v| v.as_u64()).unwrap_or(0);
                let versions_b = entry.get("versions").and_then(|v| v.as_u64()).unwrap_or(0);
                if ts > 0 || files_b > 0 {
                    points.push(StorageHistoryPoint {
                        timestamp: ts,
                        files_bytes: files_b,
                        trash_bytes: trash_b,
                        versions_bytes: versions_b,
                    });
                }
            }
        } else if let Some(obj) = val.as_object() {
            let labels = obj.get("labels").and_then(|v| v.as_array());
            let series = obj
                .get("series")
                .or_else(|| obj.get("datasets"))
                .and_then(|v| v.as_array());
            if let (Some(labels), Some(series)) = (labels, series) {
                let extract = |name: &str| -> Vec<u64> {
                    series
                        .iter()
                        .find(|s| {
                            s.get("name")
                                .or_else(|| s.get("label"))
                                .and_then(|v| v.as_str())
                                .map(|n| n.eq_ignore_ascii_case(name))
                                .unwrap_or(false)
                        })
                        .and_then(|s| s.get("data").and_then(|d| d.as_array()))
                        .map(|arr| arr.iter().map(|v| v.as_u64().unwrap_or(0)).collect())
                        .unwrap_or_default()
                };
                let f_vals = extract("files");
                let t_vals = extract("trash");
                let v_vals = extract("versions");
                for (i, lbl) in labels.iter().enumerate() {
                    let ts = lbl.as_i64().unwrap_or(from + (i as i64) * 86_400);
                    points.push(StorageHistoryPoint {
                        timestamp: ts,
                        files_bytes: f_vals.get(i).copied().unwrap_or(0),
                        trash_bytes: t_vals.get(i).copied().unwrap_or(0),
                        versions_bytes: v_vals.get(i).copied().unwrap_or(0),
                    });
                }
            }
        }
        Ok(points)
    }

    pub async fn list_activities(
        &self,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<(Vec<Value>, Option<String>, bool), AppError> {
        let mut req = self
            .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/activities"))?
            .query(&[("limit", &limit.to_string())]);
        if let Some(c) = cursor {
            req = req.query(&[("cursor", c)]);
        }
        self.parse_envelope(req.send().await?).await
    }

    pub fn invalidate_shuffle_cache(&self) {
        self.view_index_gen.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut guard) = self.view_index_cache.lock() {
            guard.clear();
        }
        if let Ok(mut guard) = self.inflight_view_index.lock() {
            guard.clear();
        }
    }

    pub fn seed_view_index(&self, key: &str, files: Vec<FileItem>, complete: bool) {
        let shared = Arc::new(files);
        if let Ok(mut guard) = self.view_index_cache.lock() {
            let now = Instant::now();
            guard.retain(|_, (ts, _, _)| now.duration_since(*ts) < VIEW_INDEX_CACHE_TTL);
            if guard.len() >= MAX_VIEW_INDEX_ENTRIES && !guard.contains_key(key) {
                if let Some(oldest_key) = guard
                    .iter()
                    .min_by_key(|(_, (ts, _, _))| *ts)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&oldest_key);
                }
            }
            guard.insert(key.to_string(), (now, complete, shared));
        }
    }

    pub fn get_cached_view_index(&self, key: &str) -> Option<(Arc<Vec<FileItem>>, bool)> {
        self.view_index_cache.lock().ok().and_then(|mut guard| {
            let now = Instant::now();
            guard.retain(|_, (ts, _, _)| now.duration_since(*ts) < VIEW_INDEX_CACHE_TTL);
            guard
                .get(key)
                .map(|(_, complete, items)| (Arc::clone(items), *complete))
        })
    }

    async fn fetch_view_index_pages(
        &self,
        q: &ViewIndexQuery,
        seed: Option<(Vec<FileItem>, Option<String>)>,
        limit: u32,
    ) -> Result<(Vec<FileItem>, bool), AppError> {
        let mut all: Vec<FileItem> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut cursor: Option<String> = None;

        if let Some((seed_files, seed_cursor)) = seed {
            for item in seed_files {
                if seen.insert(item.id) {
                    all.push(item);
                }
            }
            cursor = seed_cursor;
            if cursor.is_none() {
                return Ok((all, false));
            }
        }

        let max_pages = if q.view == "search" {
            MAX_SEARCH_INDEX_PAGES
        } else {
            MAX_VIEW_INDEX_PAGES
        };
        let mut complete = false;
        for _ in 0..max_pages {
            let page = match q.view.as_str() {
                "drive" => {
                    let did = q.dir_id.unwrap_or(1);
                    self.list_directory(did, cursor.as_deref(), limit, "default", "desc")
                        .await?
                }
                "recents" => self.list_recent_files(cursor.as_deref(), 100).await?,
                "favorites" => {
                    self.list_special("files/favorites", cursor.as_deref(), limit, None, None)
                        .await?
                }
                "trash" => {
                    if let Some(did) = q.dir_id.filter(|&d| d > 0) {
                        self.list_trash_directory(did, cursor.as_deref(), limit, None, None)
                            .await?
                    } else {
                        self.list_special("trash", cursor.as_deref(), limit, None, None)
                            .await?
                    }
                }
                "category" => {
                    let cid = q
                        .category_id
                        .ok_or_else(|| AppError::InvalidInput("category_id requis".into()))?;
                    self.list_category_files(cid, cursor.as_deref(), limit, None, None)
                        .await?
                }
                "categories_cross" => {
                    let ids = q.category_ids.as_deref().unwrap_or(&[]);
                    self.list_cross_category_files(
                        ids,
                        cursor.as_deref(),
                        limit,
                        q.types.as_deref(),
                    )
                    .await?
                }
                "search" => {
                    let text = q.query.as_deref().unwrap_or("");
                    self.search_files(
                        text,
                        q.search_scope.as_deref(),
                        cursor.as_deref(),
                        limit,
                        q.types.as_deref(),
                        None,
                        None,
                        q.dir_id,
                        q.extensions.as_deref(),
                    )
                    .await?
                }
                _ => {
                    complete = true;
                    break;
                }
            };

            for item in page.files {
                if seen.insert(item.id) {
                    all.push(item);
                }
            }
            let next_cursor = page.cursor;
            let cursor_advanced = next_cursor != cursor;
            cursor = next_cursor;
            if !page.has_more {
                complete = true;
                break;
            }
            if cursor.is_none() || !cursor_advanced {
                complete = false;
                break;
            }
            if all.len() >= MAX_VIEW_INDEX_ITEMS {
                complete = false;
                break;
            }
        }

        Ok((all, complete))
    }

    pub async fn ensure_view_index(
        &self,
        q: &ViewIndexQuery,
        seed: Option<(Vec<FileItem>, Option<String>)>,
        force_refresh: bool,
    ) -> Result<(Arc<Vec<FileItem>>, bool, u64), AppError> {
        let started = Instant::now();
        let cache_key = q.cache_key();
        let mut force_next = force_refresh;

        loop {
            if !force_next {
                if let Some((items, complete)) = self.get_cached_view_index(&cache_key) {
                    return Ok((items, complete, started.elapsed().as_millis() as u64));
                }
            }

            let (existing_rx, leader_opt) = {
                let mut guard = self
                    .inflight_view_index
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if !force_next {
                    if let Some(entry) = guard.get(&cache_key) {
                        (Some(entry.rx.clone()), None)
                    } else {
                        let start_gen = self.view_index_gen.load(Ordering::Acquire);
                        let id = self.next_inflight_id.fetch_add(1, Ordering::Relaxed);
                        let (tx, rx) = tokio::sync::watch::channel(None);
                        guard.insert(cache_key.clone(), InflightEntry { id, rx });
                        (None, Some((id, start_gen, tx)))
                    }
                } else {
                    let start_gen = self.view_index_gen.fetch_add(1, Ordering::AcqRel) + 1;
                    let id = self.next_inflight_id.fetch_add(1, Ordering::Relaxed);
                    let (tx, rx) = tokio::sync::watch::channel(None);
                    guard.insert(cache_key.clone(), InflightEntry { id, rx });
                    (None, Some((id, start_gen, tx)))
                }
            };

            if let Some((id, start_gen, tx)) = leader_opt {
                return self
                    .run_view_index_leader(q, seed, cache_key, id, start_gen, tx, started)
                    .await;
            }

            let mut rx = existing_rx.expect("waiter watch receiver present");
            loop {
                if let Some(res) = rx.borrow().clone() {
                    return res
                        .map(|(items, complete)| {
                            (items, complete, started.elapsed().as_millis() as u64)
                        })
                        .map_err(|e| match e {
                            InflightIndexErr::AuthRequired => AppError::AuthRequired,
                            InflightIndexErr::Other(msg) => AppError::Network(msg),
                        });
                }
                if rx.changed().await.is_err() {
                    break;
                }
            }
            // Leader was cancelled or invalidated; re-arbitrate leadership under mutex.
            force_next = false;
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_view_index_leader(
        &self,
        q: &ViewIndexQuery,
        seed: Option<(Vec<FileItem>, Option<String>)>,
        cache_key: String,
        leader_id: u64,
        start_gen: u64,
        tx: tokio::sync::watch::Sender<
            Option<Result<(Arc<Vec<FileItem>>, bool), InflightIndexErr>>,
        >,
        started: Instant,
    ) -> Result<(Arc<Vec<FileItem>>, bool, u64), AppError> {
        struct InflightViewGuard<'a> {
            map: &'a std::sync::Mutex<HashMap<String, InflightEntry>>,
            key: String,
            id: u64,
        }
        impl Drop for InflightViewGuard<'_> {
            fn drop(&mut self) {
                let mut guard = self.map.lock().unwrap_or_else(|e| e.into_inner());
                if guard.get(&self.key).is_some_and(|e| e.id == self.id) {
                    guard.remove(&self.key);
                }
            }
        }
        let _guard = InflightViewGuard {
            map: &self.inflight_view_index,
            key: cache_key.clone(),
            id: leader_id,
        };

        let initial_limit = self.preferred_page_limit.load(Ordering::Relaxed);
        let fetch_res = match self
            .fetch_view_index_pages(q, seed.clone(), initial_limit)
            .await
        {
            Ok(res) => Ok(res),
            Err(AppError::Api {
                status: 400 | 422, ..
            }) if initial_limit > 200 => {
                self.preferred_page_limit.store(200, Ordering::Relaxed);
                self.fetch_view_index_pages(q, seed, 200).await
            }
            Err(e) => Err(e),
        };

        drop(_guard);

        match fetch_res {
            Ok((files, complete)) => {
                let shared = Arc::new(files);
                if let Ok(mut guard) = self.view_index_cache.lock() {
                    if self.view_index_gen.load(Ordering::Acquire) == start_gen {
                        let now = Instant::now();
                        guard
                            .retain(|_, (ts, _, _)| now.duration_since(*ts) < VIEW_INDEX_CACHE_TTL);
                        if guard.len() >= MAX_VIEW_INDEX_ENTRIES && !guard.contains_key(&cache_key)
                        {
                            if let Some(oldest_key) = guard
                                .iter()
                                .min_by_key(|(_, (ts, _, _))| *ts)
                                .map(|(k, _)| k.clone())
                            {
                                guard.remove(&oldest_key);
                            }
                        }
                        guard.insert(cache_key, (now, complete, Arc::clone(&shared)));
                        let _ = tx.send(Some(Ok((Arc::clone(&shared), complete))));
                    }
                }
                Ok((shared, complete, started.elapsed().as_millis() as u64))
            }
            Err(e) => {
                if self.view_index_gen.load(Ordering::Acquire) == start_gen {
                    let err_payload = match &e {
                        AppError::AuthRequired => InflightIndexErr::AuthRequired,
                        _ => InflightIndexErr::Other(e.to_string()),
                    };
                    let _ = tx.send(Some(Err(err_payload)));
                }
                Err(e)
            }
        }
    }

    pub async fn pick_random_media(
        &self,
        view: &str,
        dir_id: Option<u64>,
        category_id: Option<u64>,
        query: Option<&str>,
        search_scope: Option<&str>,
    ) -> Result<Option<FileItem>, AppError> {
        let q = ViewIndexQuery {
            view: view.to_string(),
            dir_id,
            category_id,
            category_ids: None,
            query: query.map(|s| s.to_string()),
            search_scope: search_scope.map(|s| s.to_string()),
            types: None,
            extensions: None,
        };
        let (items, _, _) = self.ensure_view_index(&q, None, false).await?;
        Ok(pick_random_from(items))
    }
}
