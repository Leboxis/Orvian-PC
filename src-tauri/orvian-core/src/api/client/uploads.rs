use super::*;

impl KDriveClient {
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
            .timeout(THUMBNAIL_TIMEOUT)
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
            return Ok(self.base_url.trim_end_matches('/').to_string());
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
        if !parsed.username().is_empty()
            || parsed.password().is_some()
            || (!parsed.path().is_empty() && parsed.path() != "/")
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(AppError::InvalidInput(format!(
                "Invalid upload origin URL: {trimmed}"
            )));
        }
        let canonical = match parsed.port() {
            Some(port) => format!("https://{host}:{port}"),
            None => format!("https://{host}"),
        };
        Ok(canonical)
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
        self.invalidate_shuffle_cache();
        Ok(item)
    }

    /// Overwrites an existing file's content as a new version using the v3 direct upload endpoint.
    pub async fn update_text_file(&self, file_id: u64, content: &[u8]) -> Result<FileItem, AppError> {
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
        self.invalidate_shuffle_cache();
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
        let file = res.file.ok_or_else(|| AppError::Api {
            code: "upload_finish_failed".into(),
            description: res
                .message
                .unwrap_or_else(|| "Upload session finished without file payload".into()),
            status: 422,
        })?;
        self.invalidate_shuffle_cache();
        Ok(file)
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
}
