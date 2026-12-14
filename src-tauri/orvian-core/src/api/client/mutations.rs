use super::*;

impl KDriveClient {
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

}
