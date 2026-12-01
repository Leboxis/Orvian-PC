use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct UserProfile {
    pub id: u64,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DriveInfo {
    pub id: u64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub used_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Category {
    pub id: u64,
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub is_predefined: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FileCategoryRef {
    pub category_id: Option<u64>,
    pub id: Option<u64>,
}

impl FileCategoryRef {
    pub fn resolved_id(&self) -> Option<u64> {
        self.category_id.or(self.id)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FileItem {
    pub id: u64,
    pub name: String,
    #[serde(default)]
    pub sorted_name: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub parent_id: Option<u64>,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub added_at: Option<i64>,
    #[serde(default)]
    pub created_at: Option<i64>,
    #[serde(default)]
    pub last_modified_at: Option<i64>,
    #[serde(default)]
    pub has_thumbnail: bool,
    #[serde(default)]
    pub supported_by: Vec<String>,
    #[serde(default)]
    pub mime_type: Option<String>,
    #[serde(default)]
    pub extension_type: Option<String>,
    #[serde(default)]
    pub is_favorite: bool,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub categories: Vec<FileCategoryRef>,
    #[serde(default)]
    pub etag: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PagedFiles {
    pub files: Vec<FileItem>,
    pub cursor: Option<String>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ArchiveRef {
    pub uuid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TrashCount {
    #[serde(default)]
    pub count: u64,
    #[serde(default)]
    pub files: u64,
    #[serde(default)]
    pub directories: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CancelResource {
    pub cancel_id: String,
    #[serde(default)]
    pub valid_until: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadSession {
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub session_token: Option<String>,
    #[serde(default)]
    pub upload_session_token: Option<String>,
    #[serde(default)]
    pub upload_url: Option<String>,
    #[serde(default)]
    pub result: Option<bool>,
    #[serde(default)]
    pub message: Option<String>,
}

impl UploadSession {
    pub fn resolved_token(&self) -> Option<String> {
        if let Some(t) = self
            .session_token
            .as_deref()
            .or(self.token.as_deref())
            .or(self.upload_session_token.as_deref())
        {
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
        if let Some(url) = self.upload_url.as_deref() {
            if let Some(rest) = url.split("/upload/session/").nth(1) {
                if let Some(tok) = rest.split('/').next() {
                    if !tok.is_empty() {
                        return Some(tok.to_string());
                    }
                }
            }
        }
        None
    }

    pub fn upload_origin(&self) -> Option<String> {
        let raw = self.upload_url.as_deref()?;
        let parsed = url::Url::parse(raw).ok()?;
        let scheme = parsed.scheme();
        let host = parsed.host_str()?;
        match parsed.port() {
            Some(port) => Some(format!("{scheme}://{host}:{port}")),
            None => Some(format!("{scheme}://{host}")),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct ActivityFileEntry {
    #[serde(default)]
    pub added_at: Option<i64>,
    #[serde(default)]
    pub created_at: Option<i64>,
    #[serde(default)]
    pub file: Option<FileItem>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UploadFinishResponse {
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub file: Option<FileItem>,
    #[serde(default)]
    pub result: Option<bool>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApiErrorBody {
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AsyncTask {
    pub uuid: String,
    pub status: String,
    #[serde(default)]
    pub response: Option<serde_json::Value>,
    #[serde(default)]
    pub error: Option<ApiErrorBody>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApiEnvelope<T> {
    pub result: String,
    pub data: Option<T>,
    pub error: Option<ApiErrorBody>,
    #[serde(default)]
    pub cursor: Option<String>,
    #[serde(default)]
    pub has_more: Option<bool>,
}
