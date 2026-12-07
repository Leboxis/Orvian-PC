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

fn normalize_items(items: &mut [FileItem]) {
    for item in items {
        if !item.has_thumbnail && item.supported_by.iter().any(|s| s == "thumbnail") {
            item.has_thumbnail = true;
        }
    }
}

fn pick_random_from(items: Arc<Vec<FileItem>>) -> Option<FileItem> {
    use rand::Rng;

    let media: Vec<FileItem> = items.iter().filter(|f| is_media_file(f)).cloned().collect();
    let mut pool: Vec<FileItem> = if media.is_empty() {
        items.iter().filter(|f| f.kind != "dir").cloned().collect()
    } else {
        media
    };
    if pool.is_empty() {
        return None;
    }
    let idx = rand::rng().random_range(0..pool.len());
    Some(pool.swap_remove(idx))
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
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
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

type InflightIndexRx =
    tokio::sync::watch::Receiver<Option<Result<(Arc<Vec<FileItem>>, bool), String>>>;

pub struct KDriveClient {
    base_url: String,
    http: Client,
    token: RwLock<Option<String>>,
    preferred_page_limit: AtomicU32,
    view_index_cache: std::sync::Mutex<HashMap<String, (Instant, bool, Arc<Vec<FileItem>>)>>,
    inflight_view_index: std::sync::Mutex<HashMap<String, InflightIndexRx>>,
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
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more));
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
        Ok(PagedFiles::from_page(files, next_cursor, has_more))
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
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more));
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
                        if out.len() >= capped {
                            break;
                        }
                    }

                    if out.len() >= capped || !has_more || cur.is_none() {
                        break;
                    }
                }

                normalize_items(&mut out);
                Ok::<PagedFiles, AppError>(PagedFiles::from_page(out, cur, has_more))
            }
            .await;

            match activities_res {
                Ok(page) if !page.files.is_empty() || cursor.is_some() => {
                    return Ok(page);
                }
                Ok(_) => {}
                Err(AppError::AuthRequired) => return Err(AppError::AuthRequired),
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
                    Ok(PagedFiles::from_page(Vec::new(), None, false))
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
            return Ok(PagedFiles::from_page(Vec::new(), None, false));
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
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more));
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
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(Method::DELETE, &format!("/2/drive/{DRIVE_ID}/trash"))?
            .send()
            .await?;
        let (ok, _, _) = self.parse_envelope(resp).await?;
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
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more));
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
                    return Ok(PagedFiles::from_page(files, next_cursor, has_more));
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

    pub async fn list_largest_files(&self, limit: u32) -> Result<Vec<FileItem>, AppError> {
        let mut active_limit = limit;
        loop {
            let req = self
                .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/largest"))?
                .query(&[
                    ("with", FAVORITES_WITH_FIELDS),
                    ("limit", &active_limit.to_string()),
                ]);
            match self.parse_envelope::<Vec<FileItem>>(req.send().await?).await {
                Ok((mut files, _, _)) => {
                    files.retain(|f| f.kind != "dir");
                    normalize_items(&mut files);
                    return Ok(files);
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

    pub async fn list_largest_by_types(
        &self,
        types: &[&str],
        limit: u32,
    ) -> Result<Vec<FileItem>, AppError> {
        let mut req = self
            .authed(Method::GET, &format!("/3/drive/{DRIVE_ID}/files/search"))?
            .query(&[
                ("with", FAVORITES_WITH_FIELDS),
                ("limit", &limit.to_string()),
                ("order_by[]", "size"),
                ("order_for[size]", "desc"),
            ]);
        for t in types {
            req = req.query(&[("types[]", *t)]);
        }
        let (mut files, _, _): (Vec<FileItem>, _, _) =
            self.parse_envelope(req.send().await?).await?;
        files.retain(|f| f.kind != "dir");
        normalize_items(&mut files);
        Ok(files)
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
        if let Ok(mut guard) = self.view_index_cache.lock() {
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

    pub async fn create_directory(
        &self,
        parent_id: u64,
        name: &str,
        color: Option<&str>,
    ) -> Result<FileItem, AppError> {
        self.invalidate_shuffle_cache();
        let mut body = serde_json::Map::new();
        body.insert("name".into(), json!(name));
        if let Some(c) = color {
            let trimmed = c.trim();
            if !trimmed.is_empty() {
                body.insert("color".into(), json!(trimmed));
            }
        }
        let resp = self
            .authed(
                Method::POST,
                &format!("/3/drive/{DRIVE_ID}/files/{parent_id}/directory"),
            )?
            .json(&Value::Object(body))
            .send()
            .await?;
        let (item, _, _) = self.parse_envelope(resp).await?;
        Ok(item)
    }

    pub async fn update_folder_color(
        &self,
        file_id: u64,
        color: &str,
    ) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(
                Method::POST,
                &format!("/2/drive/{DRIVE_ID}/files/{file_id}/color"),
            )?
            .json(&json!({ "color": color }))
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn rename_file(&self, file_id: u64, name: &str) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(
                Method::POST,
                &format!("/2/drive/{DRIVE_ID}/files/{file_id}/rename"),
            )?
            .json(&json!({ "name": name }))
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn move_file(
        &self,
        file_id: u64,
        dest_dir_id: u64,
        conflict: &str,
    ) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(
                Method::POST,
                &format!("/3/drive/{DRIVE_ID}/files/{file_id}/move/{dest_dir_id}"),
            )?
            .json(&json!({ "conflict": conflict }))
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn copy_file(&self, file_id: u64, dest_dir_id: u64) -> Result<FileItem, AppError> {
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(
                Method::POST,
                &format!("/3/drive/{DRIVE_ID}/files/{file_id}/copy/{dest_dir_id}"),
            )?
            .send()
            .await?;
        let (item, _, _) = self.parse_envelope(resp).await?;
        Ok(item)
    }

    pub async fn duplicate_file(&self, file_id: u64, name: Option<&str>) -> Result<FileItem, AppError> {
        self.invalidate_shuffle_cache();
        let mut req = self.authed(
            Method::POST,
            &format!("/3/drive/{DRIVE_ID}/files/{file_id}/duplicate"),
        )?;
        if let Some(n) = name {
            req = req.json(&json!({ "name": n }));
        }
        let (item, _, _) = self.parse_envelope(req.send().await?).await?;
        Ok(item)
    }

    pub async fn trash_file(&self, file_id: u64) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(Method::DELETE, &format!("/2/drive/{DRIVE_ID}/files/{file_id}"))?
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn restore_trashed_file(
        &self,
        file_id: u64,
        destination_directory_id: u64,
    ) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(
                Method::POST,
                &format!("/2/drive/{DRIVE_ID}/trash/{file_id}/restore"),
            )?
            .json(&json!({ "destination_directory_id": destination_directory_id }))
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn permanently_delete_trashed_file(&self, file_id: u64) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(Method::DELETE, &format!("/2/drive/{DRIVE_ID}/trash/{file_id}"))?
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn set_favorite(&self, file_id: u64, favorite: bool) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let method = if favorite { Method::POST } else { Method::DELETE };
        let resp = self
            .authed(
                method,
                &format!("/2/drive/{DRIVE_ID}/files/{file_id}/favorite"),
            )?
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn set_file_category(
        &self,
        file_id: u64,
        cat_id: u64,
        assign: bool,
    ) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let method = if assign { Method::POST } else { Method::DELETE };
        let resp = self
            .authed(
                method,
                &format!("/2/drive/{DRIVE_ID}/files/{file_id}/categories/{cat_id}"),
            )?
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn set_files_category(
        &self,
        file_ids: &[u64],
        cat_id: u64,
        assign: bool,
    ) -> Result<Value, AppError> {
        self.invalidate_shuffle_cache();
        let method = if assign { Method::POST } else { Method::DELETE };
        let resp = self
            .authed(
                method,
                &format!("/2/drive/{DRIVE_ID}/files/categories/{cat_id}"),
            )?
            .json(&json!({ "file_ids": file_ids }))
            .send()
            .await?;
        let (val, _, _) = self.parse_envelope(resp).await?;
        Ok(val)
    }

    pub async fn build_archive(&self, file_ids: &[u64]) -> Result<ArchiveRef, AppError> {
        self.invalidate_shuffle_cache();
        let resp = self
            .authed(Method::POST, &format!("/3/drive/{DRIVE_ID}/files/archives"))?
            .json(&json!({ "file_ids": file_ids }))
            .send()
            .await?;
        let (archive, _, _) = self.parse_envelope(resp).await?;
        Ok(archive)
    }

    pub async fn read_text_preview(
        &self,
        file_id: u64,
        max_bytes: u64,
    ) -> Result<(bool, u64, Option<String>), AppError> {
        let resp = self
            .authed(
                Method::GET,
                &format!("/2/drive/{DRIVE_ID}/files/{file_id}/download"),
            )?
            .send()
            .await?;
        let status = resp.status().as_u16();
        if status == 401 {
            return Err(AppError::AuthRequired);
        }
        if !resp.status().is_success() {
            return Err(AppError::Api {
                code: format!("http_{status}"),
                description: format!("Failed to read file preview (HTTP {status})"),
                status,
            });
        }
        if let Some(len) = resp.content_length() {
            if len > max_bytes {
                return Ok((true, len, None));
            }
        }
        let mut buf: Vec<u8> = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk?;
            if (buf.len() as u64) + (bytes.len() as u64) > max_bytes {
                return Ok((true, (buf.len() + bytes.len()) as u64, None));
            }
            buf.extend_from_slice(&bytes);
        }
        let len = buf.len() as u64;
        Ok((false, len, Some(String::from_utf8_lossy(&buf).to_string())))
    }

    pub async fn fetch_thumbnail(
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
                &format!("/2/drive/{DRIVE_ID}/files/{file_id}/thumbnail"),
            )?
            .query(&[("width", w.to_string()), ("height", h.to_string())])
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

    pub async fn fetch_hd_preview_image(
        &self,
        file_id: u64,
        width: u32,
        height: u32,
        quality: u32,
    ) -> Result<(Vec<u8>, String), AppError> {
        let w = width.clamp(10, 10000);
        let h = height.clamp(10, 10000);
        let q = quality.clamp(1, 100);
        let resp = self
            .authed(
                Method::GET,
                &format!("/2/drive/{DRIVE_ID}/files/{file_id}/preview"),
            )?
            .query(&[
                ("width", w.to_string()),
                ("height", h.to_string()),
                ("quality", q.to_string()),
            ])
            .send()
            .await?;
        if resp.status().as_u16() == 401 {
            return Err(AppError::AuthRequired);
        }
        if !resp.status().is_success() {
            return Err(AppError::Api {
                code: "preview_error".into(),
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

    pub async fn fetch_raw_file_bytes(&self, file_id: u64) -> Result<Vec<u8>, AppError> {
        let resp = self
            .authed(
                Method::GET,
                &format!("/2/drive/{DRIVE_ID}/files/{file_id}/download"),
            )?
            .send()
            .await?;
        if resp.status().as_u16() == 401 {
            return Err(AppError::AuthRequired);
        }
        if !resp.status().is_success() {
            return Err(AppError::Api {
                code: "download_error".into(),
                description: format!("HTTP {}", resp.status()),
                status: resp.status().as_u16(),
            });
        }
        const MAX_RAW_BYTES: u64 = 100 * 1024 * 1024;
        if let Some(len) = resp.content_length() {
            if len > MAX_RAW_BYTES {
                return Err(AppError::InvalidInput(format!(
                    "Fichier trop volumineux pour le traitement ({len} octets, max 100 Mo)"
                )));
            }
        }
        let mut out = Vec::with_capacity(
            resp.content_length()
                .map(|n| (n as usize).min(MAX_RAW_BYTES as usize))
                .unwrap_or(0),
        );
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            if (out.len() as u64).saturating_add(chunk.len() as u64) > MAX_RAW_BYTES {
                return Err(AppError::InvalidInput(
                    "Fichier trop volumineux pour le traitement (max 100 Mo)".into(),
                ));
            }
            out.extend_from_slice(&chunk);
        }
        Ok(out)
    }

    fn validate_upload_origin(&self, origin: &str) -> Result<String, AppError> {
        let trimmed = origin.trim_end_matches('/');
        if trimmed.eq_ignore_ascii_case(self.base_url.trim_end_matches('/')) {
            return Ok(trimmed.to_string());
        }
        let parsed = url::Url::parse(trimmed)
            .map_err(|_| AppError::InvalidInput("Invalid upload origin URL".into()))?;
        let host = parsed
            .host_str()
            .ok_or_else(|| AppError::InvalidInput("Missing host in upload origin".into()))?
            .to_ascii_lowercase();
        let allowed_infomaniak = parsed.scheme() == "https"
            && (host == "infomaniak.com"
                || host.ends_with(".infomaniak.com")
                || host.ends_with(".infomaniak.ch"));
        if !allowed_infomaniak {
            return Err(AppError::InvalidInput(format!(
                "Untrusted upload origin rejected: {trimmed}"
            )));
        }
        Ok(trimmed.to_string())
    }

    pub fn authed_at(
        &self,
        method: Method,
        origin: Option<&str>,
        path: &str,
    ) -> Result<RequestBuilder, AppError> {
        let tok = self.token().ok_or(AppError::AuthRequired)?;
        let base = match origin {
            Some(o) => self.validate_upload_origin(o)?,
            None => self.base_url.trim_end_matches('/').to_string(),
        };
        let url = format!("{base}{path}");
        Ok(self.http.request(method, url).bearer_auth(tok))
    }

    /// Streams a local file as the request body while reporting sent bytes, so
    /// progress advances smoothly and the file is never fully buffered in RAM.
    pub async fn upload_direct_stream<F>(
        &self,
        parent_id: u64,
        file_name: &str,
        conflict: &str,
        last_modified_at: i64,
        path: &Path,
        total_size: u64,
        on_progress: F,
    ) -> Result<FileItem, AppError>
    where
        F: Fn(u64) + Send + Sync + 'static,
    {
        self.invalidate_shuffle_cache();
        let file = tokio::fs::File::open(path).await?;
        let on_progress = Arc::new(on_progress);
        let mut sent = 0u64;
        let stream = ReaderStream::new(file).map(move |chunk| {
            if let Ok(ref bytes) = chunk {
                sent = sent.saturating_add(bytes.len() as u64);
                on_progress(sent);
            }
            chunk
        });
        let body = reqwest::Body::wrap_stream(stream);
        let resp = self
            .authed(Method::POST, &format!("/3/drive/{DRIVE_ID}/upload"))?
            .query(&[
                ("directory_id", parent_id.to_string()),
                ("file_name", file_name.to_string()),
                ("total_size", total_size.to_string()),
                ("conflict", conflict.to_string()),
                ("last_modified_at", last_modified_at.to_string()),
            ])
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .header(reqwest::header::ACCEPT, "application/json")
            .body(body)
            .send()
            .await?;
        let (item, _, _) = self.parse_envelope(resp).await?;
        Ok(item)
    }

    /// Overwrites an existing file's content as a new version using the v3 direct upload endpoint.
    pub async fn update_text_file(&self, file_id: u64, content: &[u8]) -> Result<FileItem, AppError> {
        self.invalidate_shuffle_cache();
        let last_modified = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let resp = self
            .authed(Method::POST, &format!("/3/drive/{DRIVE_ID}/upload"))?
            .query(&[
                ("file_id", file_id.to_string()),
                ("total_size", content.len().to_string()),
                ("last_modified_at", last_modified.to_string()),
                ("with", FILE_WITH_FIELDS.to_string()),
            ])
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .header(reqwest::header::ACCEPT, "application/json")
            .body(content.to_vec())
            .send()
            .await?;
        let (mut item, _, _): (FileItem, _, _) = self.parse_envelope(resp).await?;
        normalize_items(std::slice::from_mut(&mut item));
        Ok(item)
    }

    pub async fn start_upload_session(
        &self,
        parent_id: u64,
        file_name: &str,
        total_size: u64,
        total_chunks: u32,
        conflict: &str,
        last_modified_at: i64,
    ) -> Result<UploadSession, AppError> {
        let resp = self
            .authed(
                Method::POST,
                &format!("/3/drive/{DRIVE_ID}/upload/session/start"),
            )?
            .json(&json!({
                "directory_id": parent_id,
                "file_name": file_name,
                "total_size": total_size,
                "total_chunks": total_chunks,
                "conflict": conflict,
                "last_modified_at": last_modified_at,
            }))
            .send()
            .await?;
        let (session, _, _) = self.parse_envelope(resp).await?;
        Ok(session)
    }

    pub async fn upload_session_chunk(
        &self,
        upload_origin: Option<&str>,
        session_token: &str,
        chunk_number: u32,
        chunk_bytes: bytes::Bytes,
    ) -> Result<(), AppError> {
        let encoded_token =
            percent_encoding::utf8_percent_encode(session_token, URL_PATH_SEGMENT);
        let resp = self
            .authed_at(
                Method::POST,
                upload_origin,
                &format!("/3/drive/{DRIVE_ID}/upload/session/{encoded_token}/chunk"),
            )?
            .query(&[
                ("chunk_number", chunk_number.to_string()),
                ("chunk_size", chunk_bytes.len().to_string()),
            ])
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .header(reqwest::header::ACCEPT, "application/json")
            .body(chunk_bytes)
            .send()
            .await?;
        let (val, _, _): (Value, _, _) = self.parse_envelope(resp).await?;
        if let Some(status) = val.get("status").and_then(|s| s.as_str()) {
            if status != "ok" {
                return Err(AppError::Api {
                    code: "chunk_rejected".into(),
                    description: format!("Chunk {chunk_number} rejected ({status})"),
                    status: 503,
                });
            }
        }
        Ok(())
    }

    pub async fn finish_upload_session(
        &self,
        upload_origin: Option<&str>,
        session_token: &str,
        last_modified_at: i64,
    ) -> Result<FileItem, AppError> {
        self.invalidate_shuffle_cache();
        let encoded_token =
            percent_encoding::utf8_percent_encode(session_token, URL_PATH_SEGMENT);
        let resp = self
            .authed_at(
                Method::POST,
                upload_origin,
                &format!("/3/drive/{DRIVE_ID}/upload/session/{encoded_token}/finish"),
            )?
            .json(&json!({ "last_modified_at": last_modified_at }))
            .send()
            .await?;
        let (res, _, _): (UploadFinishResponse, _, _) = self.parse_envelope(resp).await?;
        res.file.ok_or_else(|| AppError::Api {
            code: "upload_finish_failed".into(),
            description: res
                .message
                .unwrap_or_else(|| "Upload session finished without file payload".into()),
            status: 422,
        })
    }

    pub async fn cancel_upload_session(
        &self,
        upload_origin: Option<&str>,
        session_token: &str,
    ) -> Result<(), AppError> {
        let encoded_token =
            percent_encoding::utf8_percent_encode(session_token, URL_PATH_SEGMENT);
        let _ = self
            .authed_at(
                Method::DELETE,
                upload_origin,
                &format!("/3/drive/{DRIVE_ID}/upload/session/{encoded_token}"),
            )?
            .send()
            .await;
        Ok(())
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
                return Ok((all, true));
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
                    if text.trim().is_empty() && q.extensions.as_ref().map(|e| e.is_empty()).unwrap_or(true) {
                        complete = true;
                        break;
                    }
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

            let mut added = 0usize;
            for item in page.files {
                if seen.insert(item.id) {
                    all.push(item);
                    added += 1;
                }
            }
            cursor = page.cursor;
            if !page.has_more || cursor.is_none() || added == 0 {
                complete = true;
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

        if !force_refresh {
            if let Some((items, complete)) = self.get_cached_view_index(&cache_key) {
                return Ok((items, complete, started.elapsed().as_millis() as u64));
            }
        }

        let existing_rx = if !force_refresh {
            self.inflight_view_index
                .lock()
                .ok()
                .and_then(|g| g.get(&cache_key).cloned())
        } else {
            None
        };

        if let Some(mut rx) = existing_rx {
            loop {
                if let Some(res) = rx.borrow().clone() {
                    return res
                        .map(|(items, complete)| {
                            (items, complete, started.elapsed().as_millis() as u64)
                        })
                        .map_err(AppError::Network);
                }
                if rx.changed().await.is_err() {
                    break;
                }
            }
            if let Some((items, complete)) = self.get_cached_view_index(&cache_key) {
                return Ok((items, complete, started.elapsed().as_millis() as u64));
            }
        }

        let (tx, rx) = tokio::sync::watch::channel(None);
        if let Ok(mut guard) = self.inflight_view_index.lock() {
            guard.insert(cache_key.clone(), rx);
        }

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

        if let Ok(mut guard) = self.inflight_view_index.lock() {
            guard.remove(&cache_key);
        }

        match fetch_res {
            Ok((files, complete)) => {
                let shared = Arc::new(files);
                if let Ok(mut guard) = self.view_index_cache.lock() {
                    let now = Instant::now();
                    guard.retain(|_, (ts, _, _)| now.duration_since(*ts) < VIEW_INDEX_CACHE_TTL);
                    if guard.len() >= MAX_VIEW_INDEX_ENTRIES && !guard.contains_key(&cache_key) {
                        if let Some(oldest_key) = guard
                            .iter()
                            .min_by_key(|(_, (ts, _, _))| *ts)
                            .map(|(k, _)| k.clone())
                        {
                            guard.remove(&oldest_key);
                        }
                    }
                    guard.insert(cache_key, (now, complete, Arc::clone(&shared)));
                }
                let _ = tx.send(Some(Ok((Arc::clone(&shared), complete))));
                Ok((shared, complete, started.elapsed().as_millis() as u64))
            }
            Err(e) => {
                let _ = tx.send(Some(Err(e.to_string())));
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

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn test_envelope_success_and_cursor_pagination() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{
                    "id": 10,
                    "name": "Roadmap.pdf",
                    "type": "file",
                    "parent_id": 1,
                    "size": 4096,
                    "has_thumbnail": true,
                    "is_favorite": true,
                    "categories": [{ "category_id": 3 }]
                }],
                "cursor": "abc",
                "has_more": true
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let page = client
            .list_directory(1, None, 100, "last_modified_at", "desc")
            .await
            .unwrap();
        assert_eq!(page.files.len(), 1);
        assert_eq!(page.files[0].id, 10);
        assert_eq!(page.files[0].name, "Roadmap.pdf");
        assert!(page.files[0].has_thumbnail);
        assert!(page.files[0].is_favorite);
        assert_eq!(page.files[0].categories[0].resolved_id(), Some(3));
        assert_eq!(page.cursor.as_deref(), Some("abc"));
        assert!(page.has_more);
    }

    #[tokio::test]
    async fn test_http_401_maps_to_auth_required() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043"))
            .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "not_authorized", "description": "Invalid token" }
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("bad".into())).unwrap();
        let err = client.get_drive_info().await.unwrap_err();
        assert!(matches!(err, AppError::AuthRequired));
    }

    #[tokio::test]
    async fn test_async_envelope_polls_until_executed() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/files/archives"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "asynchronous",
                "data": { "uuid": "t-1" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/1/async/tasks/t-1"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {
                    "uuid": "t-1",
                    "status": "executed",
                    "response": { "uuid": "arch-99" }
                }
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let archive = client.build_archive(&[10, 11]).await.unwrap();
        assert_eq!(archive.uuid, "arch-99");
    }

    #[tokio::test]
    async fn test_api_error_envelope_preserves_code_and_description() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043"))
            .respond_with(ResponseTemplate::new(422).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "object_not_found", "description": "Missing" }
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let err = client.get_drive_info().await.unwrap_err();
        match err {
            AppError::Api {
                code,
                description,
                status,
            } => {
                assert_eq!(code, "object_not_found");
                assert_eq!(description, "Missing");
                assert_eq!(status, 422);
            }
            other => panic!("expected Api error, got {:?}", other),
        }
    }

    #[tokio::test]
    async fn test_build_archive_sends_file_ids_key_and_v3_supported_by_sets_thumbnail() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/files/archives"))
            .and(wiremock::matchers::body_json(serde_json::json!({ "file_ids": [10, 11] })))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": { "uuid": "zip-1" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(wiremock::matchers::query_param("order_by[]", "name"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [{
                    "id": 22,
                    "name": "shot.png",
                    "type": "file",
                    "supported_by": ["thumbnail", "preview"]
                }]
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        assert_eq!(client.build_archive(&[10, 11]).await.unwrap().uuid, "zip-1");
        let page = client.list_directory(1, None, 200, "name", "asc").await.unwrap();
        assert!(page.files[0].has_thumbnail);
    }

    #[tokio::test]
    async fn test_finish_upload_session_parses_nested_file_and_text_preview_caps_size() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload/session/sess-1/finish"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {
                    "token": "sess-1",
                    "result": true,
                    "file": { "id": 99, "name": "big.bin", "type": "file" }
                }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/2/drive/871043/files/50/download"))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![b'a'; 128]))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let file = client.finish_upload_session(None, "sess-1", 1_700_000_000).await.unwrap();
        assert_eq!(file.id, 99);
        let preview = client.read_text_preview(50, 64).await.unwrap();
        assert!(preview.0);
    }

    #[tokio::test]
    async fn test_list_recent_files_prefers_v3_activities_and_falls_back() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/activities"))
            .and(wiremock::matchers::query_param("actions[]", "file_create"))
            .and(wiremock::matchers::query_param("depth", "unlimited"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    {
                        "created_at": 1_700_000_100,
                        "file": { "id": 77, "name": "recent.mp4", "type": "file", "supported_by": ["thumbnail"] }
                    },
                    {
                        "created_at": 1_700_000_050,
                        "file": null
                    }
                ]
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok".into())).unwrap();
        let page = client.list_recent_files(None, 24).await.unwrap();
        assert_eq!(page.files.len(), 1);
        assert_eq!(page.files[0].id, 77);
        assert!(page.files[0].has_thumbnail);
    }

    #[tokio::test]
    async fn test_shuffle_uses_limit_1000_and_caches_until_mutation() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        let files_body = serde_json::json!({
            "result": "success",
            "data": [
                { "id": 10, "name": "Clip.mp4", "type": "file", "parent_id": 1, "size": 4096, "mime_type": "video/mp4" },
                { "id": 11, "name": "Photo.jpg", "type": "file", "parent_id": 1, "size": 2048, "mime_type": "image/jpeg" }
            ],
            "has_more": false
        });
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(query_param("limit", "1000"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(200).set_body_json(files_body))
            .mount(&server)
            .await;
        Mock::given(method("DELETE"))
            .and(path("/2/drive/871043/files/10"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {}
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let list_hits = || async {
            server
                .received_requests()
                .await
                .unwrap_or_default()
                .iter()
                    .filter(|r| r.url.as_str().contains("/files/1/files"))
                    .filter(|r| r.url.as_str().contains("limit=1000"))
                    .count()
        };

        let first = client
            .pick_random_media("drive", Some(1), None, None, None)
            .await
            .unwrap()
            .expect("expected a picked media");
        assert!(first.id == 10 || first.id == 11);
        assert_eq!(list_hits().await, 1);

        let second = client
            .pick_random_media("drive", Some(1), None, None, None)
            .await
            .unwrap()
            .expect("expected a picked media");
        assert!(second.id == 10 || second.id == 11);
        assert_eq!(
            list_hits().await, 1,
            "second pick must be served from the shuffle cache without a new API call"
        );

        client.trash_file(10).await.unwrap();
        let third = client
            .pick_random_media("drive", Some(1), None, None, None)
            .await
            .unwrap()
            .expect("expected a picked media");
        assert_eq!(
            list_hits().await, 2,
            "mutation must invalidate the shuffle cache so the next pick refetches"
        );
        assert!(third.id == 10 || third.id == 11);
    }

    #[tokio::test]
    async fn test_shuffle_falls_back_to_200_when_limit_1000_rejected() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(query_param("limit", "1000"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "invalid_limit", "description": "limit must be <= 200" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/1/files"))
            .and(query_param("limit", "200"))
            .and(header("authorization", "Bearer tok-123"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    { "id": 12, "name": "Movie.mp4", "type": "file", "parent_id": 1, "size": 8192, "mime_type": "video/mp4" }
                ],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let picked = client
            .pick_random_media("drive", Some(1), None, None, None)
            .await
            .unwrap()
            .expect("expected a picked media despite rejected limit=1000");
        assert_eq!(picked.id, 12);
    }

    #[tokio::test]
    async fn test_update_text_file_uses_file_id_without_conflict() {
        use wiremock::matchers::{body_bytes, query_param, query_param_is_missing};

        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/3/drive/871043/upload"))
            .and(query_param("file_id", "42"))
            .and(query_param("total_size", "11"))
            .and(query_param_is_missing("conflict"))
            .and(header("authorization", "Bearer tok-123"))
            .and(body_bytes(b"hello world"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": {
                    "id": 42,
                    "name": "notes.txt",
                    "type": "file",
                    "parent_id": 1,
                    "size": 11,
                    "supported_by": []
                }
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let updated = client.update_text_file(42, b"hello world").await.unwrap();
        assert_eq!(updated.id, 42);
        assert_eq!(updated.size, Some(11));
    }

    #[tokio::test]
    async fn test_list_special_falls_back_from_1000_to_200() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/favorites"))
            .and(query_param("limit", "1000"))
            .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
                "result": "error",
                "error": { "code": "invalid_limit", "description": "limit must be <= 200" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/favorites"))
            .and(query_param("limit", "200"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    { "id": 5, "name": "Fav.txt", "type": "file", "is_favorite": true }
                ],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let page = client
            .list_special("files/favorites", None, 1000, None, None)
            .await
            .unwrap();
        assert_eq!(page.files.len(), 1);
        assert_eq!(page.files[0].id, 5);
    }

    #[tokio::test]
    async fn test_favorites_omits_capabilities_and_marks_items_favorite() {
        use wiremock::matchers::query_param;

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/3/drive/871043/files/favorites"))
            .and(query_param("with", "categories,supported_by"))
            .and(query_param("limit", "100"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "result": "success",
                "data": [
                    { "id": 8, "name": "Star.png", "type": "file", "supported_by": ["thumbnail"] }
                ],
                "has_more": false
            })))
            .mount(&server)
            .await;

        let client = KDriveClient::new(server.uri(), Some("tok-123".into())).unwrap();
        let page = client
            .list_special("files/favorites", None, 100, None, None)
            .await
            .unwrap();
        assert_eq!(page.files.len(), 1);
        assert!(page.files[0].is_favorite);
        assert!(page.files[0].has_thumbnail);
    }
}
