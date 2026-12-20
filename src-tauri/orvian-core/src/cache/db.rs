use crate::api::models::{Category, FileCategoryRef, FileItem, PagedFiles, StorageAnalytics};
use crate::error::AppError;
use crate::proxy::VideoMeta;
use redb::{Database, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;

const FILES_TABLE: TableDefinition<u64, &str> = TableDefinition::new("files");
const PARENT_IDX_TABLE: TableDefinition<(u64, u64), ()> = TableDefinition::new("parent_idx");
const META_TABLE: TableDefinition<&str, &str> = TableDefinition::new("meta");

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PinnedSpace {
    pub folder_id: u64,
    pub label: String,
    pub color: String,
    pub sort_order: i32,
}

fn default_video_volume() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct VideoPlayerPrefs {
    pub controls_position: String,
    pub layout: String,
    pub controls_order: Vec<String>,
    pub auto_hide: bool,
    #[serde(default = "default_video_volume")]
    pub volume: f64,
    #[serde(default)]
    pub muted: bool,
}

impl Default for VideoPlayerPrefs {
    fn default() -> Self {
        Self {
            controls_position: "floating".into(),
            layout: "standard".into(),
            controls_order: vec![
                "play".into(),
                "skip_back".into(),
                "skip_forward".into(),
                "volume".into(),
                "speed".into(),
                "pip".into(),
                "fullscreen".into(),
            ],
            auto_hide: true,
            volume: 1.0,
            muted: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct UserPreferences {
    pub theme: String,
    pub accent: String,
    pub card_width: u32,
    pub card_aspect: String,
    pub show_size: bool,
    pub show_date: bool,
    pub show_categories: bool,
    pub show_extension: bool,
    pub default_view: String,
    pub double_click_action: String,
    pub conflict_policy: String,
    pub download_dir: String,
    pub thumb_cache_mb: u64,
    pub shortcuts: std::collections::HashMap<String, String>,
    pub video_player: VideoPlayerPrefs,
}

impl Default for UserPreferences {
    fn default() -> Self {
        let mut shortcuts = std::collections::HashMap::new();
        shortcuts.insert("search".into(), "Ctrl+K".into());
        shortcuts.insert("quicklook".into(), "Space".into());
        shortcuts.insert("rename".into(), "F2".into());
        shortcuts.insert("trash".into(), "Delete".into());
        shortcuts.insert("new_folder".into(), "Ctrl+Shift+N".into());
        Self {
            theme: "dark".into(),
            accent: "#FF007A".into(),
            card_width: 200,
            card_aspect: "4:3".into(),
            show_size: true,
            show_date: false,
            show_categories: true,
            show_extension: false,
            default_view: "grid".into(),
            double_click_action: "quicklook".into(),
            conflict_policy: "rename".into(),
            download_dir: String::new(),
            thumb_cache_mb: 512,
            shortcuts,
            video_player: VideoPlayerPrefs::default(),
        }
    }
}

pub struct CacheDb {
    db: Database,
}

fn db_err(e: impl std::fmt::Display) -> AppError {
    AppError::Db(e.to_string())
}

impl CacheDb {
    pub fn open(path: &Path) -> Result<Self, AppError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let db = Database::create(path).map_err(db_err)?;
        let cache = Self { db };
        cache.init_tables()?;
        Ok(cache)
    }

    pub fn open_in_memory() -> Result<Self, AppError> {
        let db = Database::builder()
            .create_with_backend(redb::backends::InMemoryBackend::new())
            .map_err(db_err)?;
        let cache = Self { db };
        cache.init_tables()?;
        Ok(cache)
    }

    fn init_tables(&self) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let _ = txn.open_table(FILES_TABLE).map_err(db_err)?;
            let _ = txn.open_table(PARENT_IDX_TABLE).map_err(db_err)?;
            let _ = txn.open_table(META_TABLE).map_err(db_err)?;
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn upsert_directory_files(
        &self,
        parent_id: u64,
        items: &[FileItem],
        replace_parent: bool,
    ) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            let mut pidx = txn.open_table(PARENT_IDX_TABLE).map_err(db_err)?;

            if replace_parent {
                let incoming_ids: HashSet<u64> = items.iter().map(|i| i.id).collect();
                let existing: Vec<u64> = pidx
                    .range((parent_id, 0u64)..=(parent_id, u64::MAX))
                    .map_err(db_err)?
                    .filter_map(|r| r.ok().map(|(k, _)| k.value().1))
                    .collect();
                for old_id in existing {
                    if !incoming_ids.contains(&old_id) {
                        pidx.remove((parent_id, old_id)).map_err(db_err)?;
                        let still_owned_here = files
                            .get(old_id)
                            .map_err(db_err)?
                            .and_then(|g| serde_json::from_str::<FileItem>(g.value()).ok())
                            .map(|f| f.parent_id.is_none() || f.parent_id == Some(parent_id))
                            .unwrap_or(true);
                        if still_owned_here {
                            files.remove(old_id).map_err(db_err)?;
                        }
                    }
                }
            }

            for item in items {
                let old_parent = files
                    .get(item.id)
                    .map_err(db_err)?
                    .and_then(|g| serde_json::from_str::<FileItem>(g.value()).ok())
                    .and_then(|f| f.parent_id);
                if let Some(old_pid) = old_parent {
                    if old_pid != parent_id {
                        pidx.remove((old_pid, item.id)).map_err(db_err)?;
                    }
                }
                let mut cloned = item.clone();
                cloned.parent_id = Some(parent_id);
                let json = serde_json::to_string(&cloned).map_err(db_err)?;
                files.insert(cloned.id, json.as_str()).map_err(db_err)?;
                pidx.insert((parent_id, cloned.id), ()).map_err(db_err)?;
            }
            if replace_parent {
                let mut meta = txn.open_table(META_TABLE).map_err(db_err)?;
                let order_ids: Vec<u64> = items.iter().map(|i| i.id).collect();
                let order_json = serde_json::to_string(&order_ids).map_err(db_err)?;
                let key = format!("dir_order:{parent_id}");
                meta.insert(key.as_str(), order_json.as_str()).map_err(db_err)?;
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn get_directory_files(
        &self,
        parent_id: u64,
        order_by: &str,
        desc: bool,
    ) -> Result<Vec<FileItem>, AppError> {
        let txn = self.db.begin_read().map_err(db_err)?;
        let files = txn.open_table(FILES_TABLE).map_err(db_err)?;
        let pidx = txn.open_table(PARENT_IDX_TABLE).map_err(db_err)?;
        let meta = txn.open_table(META_TABLE).map_err(db_err)?;

        let mut result = Vec::new();
        for entry in pidx
            .range((parent_id, 0u64)..=(parent_id, u64::MAX))
            .map_err(db_err)?
        {
            let (key, _) = entry.map_err(db_err)?;
            let file_id = key.value().1;
            if let Some(val) = files.get(file_id).map_err(db_err)? {
                if let Ok(item) = serde_json::from_str::<FileItem>(val.value()) {
                    result.push(item);
                }
            }
        }

        if order_by.is_empty() || order_by == "default" {
            let key = format!("dir_order:{parent_id}");
            if let Some(raw) = meta.get(key.as_str()).map_err(db_err)? {
                if let Ok(order_ids) = serde_json::from_str::<Vec<u64>>(raw.value()) {
                    let rank: std::collections::HashMap<u64, usize> = order_ids
                        .into_iter()
                        .enumerate()
                        .map(|(idx, id)| (id, idx))
                        .collect();
                    result.sort_by_key(|item| rank.get(&item.id).copied().unwrap_or(usize::MAX));
                }
            }
            return Ok(result);
        }

        let mut keyed: Vec<(String, FileItem)> = result
            .into_iter()
            .map(|item| {
                let lower = if matches!(order_by, "type" | "name") || !matches!(order_by, "size" | "added_at" | "last_modified_at") {
                    item.name.to_lowercase()
                } else {
                    String::new()
                };
                (lower, item)
            })
            .collect();
        keyed.sort_by(|(la, a), (lb, b)| {
            let dir_ord = (b.kind == "dir").cmp(&(a.kind == "dir"));
            if dir_ord != std::cmp::Ordering::Equal {
                return dir_ord;
            }
            let ord = match order_by {
                "size" => a.size.unwrap_or(0).cmp(&b.size.unwrap_or(0)),
                "added_at" => a
                    .added_at
                    .or(a.created_at)
                    .unwrap_or(0)
                    .cmp(&b.added_at.or(b.created_at).unwrap_or(0)),
                "last_modified_at" => a
                    .last_modified_at
                    .unwrap_or(0)
                    .cmp(&b.last_modified_at.unwrap_or(0)),
                "type" => a.kind.cmp(&b.kind).then_with(|| la.cmp(lb)),
                _ => la.cmp(lb),
            };
            if desc { ord.reverse() } else { ord }
        });
        Ok(keyed.into_iter().map(|(_, item)| item).collect())
    }

    pub fn remove_files(&self, ids: &[u64]) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            let mut pidx = txn.open_table(PARENT_IDX_TABLE).map_err(db_err)?;
            for &id in ids {
                let parent = files
                    .get(id)
                    .map_err(db_err)?
                    .and_then(|v| serde_json::from_str::<FileItem>(v.value()).ok())
                    .and_then(|f| f.parent_id);
                files.remove(id).map_err(db_err)?;
                if let Some(pid) = parent {
                    pidx.remove((pid, id)).map_err(db_err)?;
                }
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn update_file_favorite(&self, file_id: u64, favorite: bool) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            let existing = files
                .get(file_id)
                .map_err(db_err)?
                .and_then(|v| serde_json::from_str::<FileItem>(v.value()).ok());
            if let Some(mut item) = existing {
                item.is_favorite = favorite;
                let json = serde_json::to_string(&item).map_err(db_err)?;
                files.insert(file_id, json.as_str()).map_err(db_err)?;
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn update_file_name(&self, file_id: u64, name: &str) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            let existing = files
                .get(file_id)
                .map_err(db_err)?
                .and_then(|v| serde_json::from_str::<FileItem>(v.value()).ok());
            if let Some(mut item) = existing {
                item.name = name.to_string();
                if item.sorted_name.is_some() {
                    item.sorted_name = Some(name.to_lowercase());
                }
                let json = serde_json::to_string(&item).map_err(db_err)?;
                files.insert(file_id, json.as_str()).map_err(db_err)?;
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn update_file_color(&self, file_id: u64, color: &str) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            let existing = files
                .get(file_id)
                .map_err(db_err)?
                .and_then(|v| serde_json::from_str::<FileItem>(v.value()).ok());
            if let Some(mut item) = existing {
                item.color = Some(color.to_string());
                let json = serde_json::to_string(&item).map_err(db_err)?;
                files.insert(file_id, json.as_str()).map_err(db_err)?;
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    /// Drops every cached special view (favorites, trash, recents, category): any file
    /// mutation can change those lists, so they must be refetched on next open.
    pub fn invalidate_special_views(&self) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut meta = txn.open_table(META_TABLE).map_err(db_err)?;
            let keys: Vec<String> = {
                let iter = meta.iter().map_err(db_err)?;
                iter.filter_map(|r| r.ok().map(|(k, _)| k.value().to_string()))
                    .filter(|k| k.starts_with("special_view:"))
                    .collect()
            };
            for key in keys {
                meta.remove(key.as_str()).map_err(db_err)?;
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    /// Forgets the cached listing of one directory so the next read hits the network.
    pub fn invalidate_directory_files(&self, parent_id: u64) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut pidx = txn.open_table(PARENT_IDX_TABLE).map_err(db_err)?;
            let ids: Vec<u64> = pidx
                .range((parent_id, 0u64)..=(parent_id, u64::MAX))
                .map_err(db_err)?
                .filter_map(|r| r.ok().map(|(k, _)| k.value().1))
                .collect();
            for id in ids {
                pidx.remove((parent_id, id)).map_err(db_err)?;
            }
            let mut meta = txn.open_table(META_TABLE).map_err(db_err)?;
            let order_key = format!("dir_order:{parent_id}");
            meta.remove(order_key.as_str()).map_err(db_err)?;
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn clear_user_data(&self) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            let file_ids: Vec<u64> = files
                .iter()
                .map_err(db_err)?
                .filter_map(|r| r.ok().map(|(k, _)| k.value()))
                .collect();
            for id in file_ids {
                files.remove(id).map_err(db_err)?;
            }

            let mut pidx = txn.open_table(PARENT_IDX_TABLE).map_err(db_err)?;
            let pidx_keys: Vec<(u64, u64)> = pidx
                .iter()
                .map_err(db_err)?
                .filter_map(|r| r.ok().map(|(k, _)| k.value()))
                .collect();
            for k in pidx_keys {
                pidx.remove(k).map_err(db_err)?;
            }

            let mut meta = txn.open_table(META_TABLE).map_err(db_err)?;
            let meta_keys: Vec<String> = meta
                .iter()
                .map_err(db_err)?
                .filter_map(|r| r.ok().map(|(k, _)| k.value().to_string()))
                .filter(|k| k != "preferences")
                .collect();
            for k in meta_keys {
                meta.remove(k.as_str()).map_err(db_err)?;
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn update_files_favorite(&self, file_ids: &[u64], favorite: bool) -> Result<(), AppError> {
        if file_ids.is_empty() {
            return Ok(());
        }
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            for &file_id in file_ids {
                let existing = files
                    .get(file_id)
                    .map_err(db_err)?
                    .and_then(|v| serde_json::from_str::<FileItem>(v.value()).ok());
                if let Some(mut item) = existing {
                    item.is_favorite = favorite;
                    let json = serde_json::to_string(&item).map_err(db_err)?;
                    files.insert(file_id, json.as_str()).map_err(db_err)?;
                }
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn update_files_category(
        &self,
        file_ids: &[u64],
        cat_id: u64,
        assign: bool,
    ) -> Result<(), AppError> {
        if file_ids.is_empty() {
            return Ok(());
        }
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            for &file_id in file_ids {
                let existing = files
                    .get(file_id)
                    .map_err(db_err)?
                    .and_then(|v| serde_json::from_str::<FileItem>(v.value()).ok());
                if let Some(mut item) = existing {
                    if assign {
                        if !item.categories.iter().any(|c| c.resolved_id() == Some(cat_id)) {
                            item.categories.push(FileCategoryRef {
                                category_id: Some(cat_id),
                                id: Some(cat_id),
                            });
                        }
                    } else {
                        item.categories.retain(|c| c.resolved_id() != Some(cat_id));
                    }
                    let json = serde_json::to_string(&item).map_err(db_err)?;
                    files.insert(file_id, json.as_str()).map_err(db_err)?;
                }
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn update_file_category(
        &self,
        file_id: u64,
        cat_id: u64,
        assign: bool,
    ) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut files = txn.open_table(FILES_TABLE).map_err(db_err)?;
            let existing = files
                .get(file_id)
                .map_err(db_err)?
                .and_then(|v| serde_json::from_str::<FileItem>(v.value()).ok());
            if let Some(mut item) = existing {
                if assign {
                    if !item.categories.iter().any(|c| c.resolved_id() == Some(cat_id)) {
                        item.categories.push(FileCategoryRef {
                            category_id: Some(cat_id),
                            id: Some(cat_id),
                        });
                    }
                } else {
                    item.categories.retain(|c| c.resolved_id() != Some(cat_id));
                }
                let json = serde_json::to_string(&item).map_err(db_err)?;
                files.insert(file_id, json.as_str()).map_err(db_err)?;
            }
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    fn get_meta<T: for<'de> Deserialize<'de>>(&self, key: &str) -> Result<Option<T>, AppError> {
        let txn = self.db.begin_read().map_err(db_err)?;
        let meta = txn.open_table(META_TABLE).map_err(db_err)?;
        match meta.get(key).map_err(db_err)? {
            Some(v) => serde_json::from_str(v.value()).map(Some).map_err(db_err),
            None => Ok(None),
        }
    }

    fn set_meta<T: Serialize>(&self, key: &str, value: &T) -> Result<(), AppError> {
        let json = serde_json::to_string(value).map_err(db_err)?;
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut meta = txn.open_table(META_TABLE).map_err(db_err)?;
            meta.insert(key, json.as_str()).map_err(db_err)?;
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn get_pinned_spaces(&self) -> Result<Vec<PinnedSpace>, AppError> {
        Ok(self.get_meta("pinned_spaces")?.unwrap_or_default())
    }

    pub fn save_pinned_spaces(&self, spaces: &[PinnedSpace]) -> Result<(), AppError> {
        self.set_meta("pinned_spaces", &spaces)
    }

    pub fn get_preferences(&self) -> Result<UserPreferences, AppError> {
        Ok(self.get_meta("preferences")?.unwrap_or_default())
    }

    pub fn save_preferences(&self, prefs: &UserPreferences) -> Result<(), AppError> {
        self.set_meta("preferences", prefs)
    }

    pub fn upsert_categories(&self, cats: &[Category]) -> Result<(), AppError> {
        self.set_meta("categories", &cats)
    }

    pub fn get_categories(&self) -> Result<Vec<Category>, AppError> {
        Ok(self.get_meta("categories")?.unwrap_or_default())
    }

    pub fn get_activity_cursor(&self) -> Result<Option<String>, AppError> {
        self.get_meta("activity_cursor")
    }

    pub fn set_activity_cursor(&self, cursor: &str) -> Result<(), AppError> {
        self.set_meta("activity_cursor", &cursor)
    }

    pub fn get_cached_special_view(&self, key: &str) -> Result<Option<PagedFiles>, AppError> {
        self.get_meta(&format!("special_view:{key}"))
    }

    pub fn set_cached_special_view(&self, key: &str, page: &PagedFiles) -> Result<(), AppError> {
        self.set_meta(&format!("special_view:{key}"), page)
    }

    pub fn get_storage_analytics(&self) -> Result<Option<StorageAnalytics>, AppError> {
        self.get_meta("storage_analytics")
    }

    pub fn set_storage_analytics(&self, analytics: &StorageAnalytics) -> Result<(), AppError> {
        self.set_meta("storage_analytics", analytics)
    }

    pub fn clear_storage_analytics(&self) -> Result<(), AppError> {
        let txn = self.db.begin_write().map_err(db_err)?;
        {
            let mut meta = txn.open_table(META_TABLE).map_err(db_err)?;
            meta.remove("storage_analytics").map_err(db_err)?;
        }
        txn.commit().map_err(db_err)?;
        Ok(())
    }

    pub fn get_video_meta_batch(
        &self,
        file_ids: &[u64],
    ) -> Result<std::collections::HashMap<u64, VideoMeta>, AppError> {
        let mut out = std::collections::HashMap::new();
        let txn = self.db.begin_read().map_err(db_err)?;
        let meta = txn.open_table(META_TABLE).map_err(db_err)?;
        for &fid in file_ids {
            let key = format!("video_meta:{fid}");
            if let Some(guard) = meta.get(key.as_str()).map_err(db_err)? {
                if let Ok(vm) = serde_json::from_str::<VideoMeta>(guard.value()) {
                    out.insert(fid, vm);
                }
            }
        }
        Ok(out)
    }

    pub fn set_video_meta(&self, file_id: u64, vm: &VideoMeta) -> Result<(), AppError> {
        self.set_meta(&format!("video_meta:{file_id}"), vm)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_file(id: u64, name: &str, parent_id: u64) -> FileItem {
        FileItem {
            id,
            name: name.into(),
            sorted_name: Some(name.to_lowercase()),
            path: None,
            kind: "file".into(),
            parent_id: Some(parent_id),
            size: Some(id * 100),
            added_at: Some(1000),
            created_at: Some(1000),
            last_modified_at: Some(2000 + id as i64),
            has_thumbnail: false,
            supported_by: vec![],
            mime_type: None,
            extension_type: None,
            is_favorite: false,
            color: None,
            categories: vec![],
            etag: None,
            hash: None,
        }
    }

    #[test]
    fn test_swr_directory_upsert_and_stale_pruning() {
        let db = CacheDb::open_in_memory().unwrap();
        let initial = vec![
            sample_file(1, "a.txt", 10),
            sample_file(2, "b.txt", 10),
            sample_file(3, "c.txt", 10),
        ];
        db.upsert_directory_files(10, &initial, true).unwrap();
        assert_eq!(db.get_directory_files(10, "name", false).unwrap().len(), 3);

        let refreshed = vec![sample_file(1, "a.txt", 10), sample_file(3, "c.txt", 10)];
        db.upsert_directory_files(10, &refreshed, true).unwrap();
        let rows = db.get_directory_files(10, "name", false).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, 1);
        assert_eq!(rows[1].id, 3);
    }

    #[test]
    fn test_pinned_spaces_and_preferences_roundtrip() {
        let db = CacheDb::open_in_memory().unwrap();
        let mut prefs = UserPreferences::default();
        prefs.accent = "#389BFF".into();
        prefs.card_width = 240;
        prefs.conflict_policy = "rename".into();
        db.save_preferences(&prefs).unwrap();
        assert_eq!(db.get_preferences().unwrap(), prefs);

        let spaces = vec![PinnedSpace {
            folder_id: 55,
            label: "Marketing".into(),
            color: "#FF007A".into(),
            sort_order: 0,
        }];
        db.save_pinned_spaces(&spaces).unwrap();
        assert_eq!(db.get_pinned_spaces().unwrap(), spaces);
    }

    #[test]
    fn test_special_view_and_directory_invalidation() {
        let db = CacheDb::open_in_memory().unwrap();
        let items = vec![sample_file(1, "a.txt", 10)];
        db.upsert_directory_files(10, &items, true).unwrap();
        let page = PagedFiles::from_page(items, None, false);
        db.set_cached_special_view("favorites", &page).unwrap();
        assert!(db.get_cached_special_view("favorites").unwrap().is_some());

        db.invalidate_special_views().unwrap();
        assert!(db.get_cached_special_view("favorites").unwrap().is_none());

        db.invalidate_directory_files(10).unwrap();
        assert!(db.get_directory_files(10, "name", false).unwrap().is_empty());
    }

    #[test]
    fn test_partial_failure_reconciliation() {
        let db = CacheDb::open_in_memory().unwrap();
        let items = vec![
            sample_file(1, "a.txt", 10),
            sample_file(2, "b.txt", 10),
            sample_file(3, "c.txt", 10),
        ];
        db.upsert_directory_files(10, &items, true).unwrap();
        db.remove_files(&[2]).unwrap();
        let rows = db.get_directory_files(10, "name", false).unwrap();
        assert_eq!(rows.iter().map(|f| f.id).collect::<Vec<_>>(), vec![1, 3]);
    }

    #[test]
    fn test_video_player_audio_prefs_default_and_roundtrip() {
        // Legacy JSON without volume/muted must default cleanly to 1.0 and false.
        let legacy: VideoPlayerPrefs = serde_json::from_str(
            r#"{"controls_position":"floating","layout":"standard","controls_order":["play"],"auto_hide":true}"#,
        )
        .unwrap();
        assert!((legacy.volume - 1.0).abs() < f64::EPSILON);
        assert!(!legacy.muted);

        let db = CacheDb::open_in_memory().unwrap();
        let mut prefs = UserPreferences::default();
        prefs.video_player.volume = 0.35;
        prefs.video_player.muted = true;
        db.save_preferences(&prefs).unwrap();

        let loaded = db.get_preferences().unwrap();
        assert!((loaded.video_player.volume - 0.35).abs() < f64::EPSILON);
        assert!(loaded.video_player.muted);
    }
}
