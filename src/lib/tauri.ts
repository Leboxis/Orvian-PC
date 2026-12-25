import { invoke, Channel } from '@tauri-apps/api/core';

export interface UserProfile {
  id: number;
  display_name: string;
  email: string;
  avatar: string | null;
}

export interface DriveInfo {
  id: number;
  name: string;
  size: number;
  used_size: number;
}

export interface Category {
  id: number;
  name: string;
  color: string | null;
  is_predefined: boolean;
  user_uses?: number | null;
}

export interface FileCategoryRef {
  category_id?: number | null;
  id?: number | null;
}

export interface FileItem {
  id: number;
  name: string;
  sorted_name?: string | null;
  path?: string | null;
  type: 'dir' | 'file' | string;
  parent_id?: number | null;
  size?: number | null;
  added_at?: number | null;
  created_at?: number | null;
  last_modified_at?: number | null;
  has_thumbnail: boolean;
  mime_type?: string | null;
  extension_type?: string | null;
  is_favorite: boolean;
  color?: string | null;
  categories: FileCategoryRef[];
  etag?: string | null;
}

export interface PagedFiles {
  files: FileItem[];
  cursor: string | null;
  has_more: boolean;
  total_count?: number | null;
  total_complete?: boolean | null;
}

export interface ViewTotalSummary {
  key: string;
  total: number;
  complete: boolean;
  elapsed_ms: number;
}

export interface PinnedSpace {
  folder_id: number;
  label: string;
  color: string;
  sort_order: number;
}

export interface VideoPlayerPrefs {
  controls_position: 'floating' | 'bottom' | 'top' | string;
  layout: 'minimal' | 'standard' | 'pro' | string;
  controls_order: string[];
  auto_hide: boolean;
  volume?: number;
  muted?: boolean;
}

export interface UserPreferences {
  theme: 'dark' | 'light' | 'system' | string;
  accent: string;
  card_width: number;
  card_aspect: '4:3' | '16:10' | '1:1' | string;
  show_size: boolean;
  show_date: boolean;
  show_categories: boolean;
  show_extension: boolean;
  default_view: 'grid' | 'mosaic' | 'list' | string;
  double_click_action: 'quicklook' | 'download_open' | string;
  conflict_policy: 'rename' | 'version' | 'error' | string;
  download_dir: string;
  thumb_cache_mb: number;
  tabs_enabled: boolean;
  tabs_folder_behavior: 'current' | 'new' | string;
  tabs_show_close: boolean;
  shortcuts: Record<string, string>;
  video_player: VideoPlayerPrefs;
}

export interface AuthStatus {
  authenticated: boolean;
  drive_id: number;
}

export interface CacheStats {
  disk_bytes: number;
  limit_mb: number;
}

export interface QuickLookInfo {
  preview_url: string;
  media_url: string;
  transcode_url: string;
}

export type SubtitleStage =
  | 'queued'
  | 'downloading_model'
  | 'extracting_audio'
  | 'transcribing'
  | 'downloading_translator'
  | 'translating'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface SubtitleInfo {
  file_id: number;
  subtitle_url: string;
  source_language: string | null;
  translated: boolean;
  cue_count: number;
  model_name: string;
}

export interface SubtitleProgressEvent {
  file_id: number;
  file_name: string;
  stage: SubtitleStage;
  percent: number;
  detail: string;
  error: string | null;
  info: SubtitleInfo | null;
}

export type UpscaleEvent =
  | { event: 'DownloadingModel'; data: { percent: number } }
  | { event: 'Running'; data: { tile: number; total_tiles: number; percent: number; backend: string } }
  | { event: 'Encoding' };

export interface UpscaleResult {
  token: string;
  preview_url: string;
  width: number;
  height: number;
  orig_width: number;
  orig_height: number;
  scale: 2 | 4;
  backend: string;
  elapsed_ms: number;
  bytes_len: number;
}

export interface TextPreviewResult {
  too_large: boolean;
  size: number;
  content: string | null;
}

export interface BulkResult {
  succeeded: number[];
  failed: [number, string][];
  cancel_ids?: string[];
}

export interface VideoMeta {
  duration_secs?: number | null;
  width?: number | null;
  height?: number | null;
}

export interface TrashCount {
  count: number;
  files: number;
  directories: number;
}

export interface StorageCategoryStats {
  key: string;
  label: string;
  color: string;
  total_bytes: number;
  file_count: number;
  top_files: FileItem[];
}

export interface StorageHistoryPoint {
  timestamp: number;
  files_bytes: number;
  trash_bytes: number;
  versions_bytes: number;
}

export interface StorageAnalytics {
  drive_size: number;
  used_size: number;
  analyzed_bytes: number;
  analyzed_files: number;
  categories: StorageCategoryStats[];
  history: StorageHistoryPoint[];
}

export interface CleanupFileItem {
  id: number;
  name: string;
  parent_id: number | null;
  parent_path: string;
  size: number;
  last_modified_at: number | null;
  has_thumbnail: boolean;
  mime_type: string | null;
  extension_type: string | null;
  is_favorite: boolean;
  hash: string | null;
}

export interface DuplicateGroup {
  id: string;
  match_kind: 'hash' | 'name_size' | 'visual' | string;
  similarity_pct: number;
  reclaimable_bytes: number;
  items: CleanupFileItem[];
}

export interface EmptyFolderItem {
  id: number;
  name: string;
  parent_id: number | null;
  parent_path: string;
  last_modified_at: number | null;
  color: string | null;
}

export interface CleanupReport {
  root_dir_id: number;
  root_name: string;
  scanned_dirs: number;
  scanned_files: number;
  visual_compared: number;
  total_reclaimable_bytes: number;
  duplicate_groups: DuplicateGroup[];
  empty_folders: EmptyFolderItem[];
  truncated: boolean;
  cancelled: boolean;
  scanned_at: number;
}

export type CleanupScanEvent = {
  event: 'Progress';
  data: {
    phase: 'scanning' | 'visual' | string;
    scanned_dirs: number;
    scanned_files: number;
    processed_thumbs: number;
    total_thumbs: number;
  };
};

export type TransferEvent =
  | {
      event: 'Started';
      data: { id: string; name: string; kind: string; total: number; local_path?: string | null };
    }
  | { event: 'Progress'; data: { id: string; name: string; kind: string; loaded: number; total: number } }
  | { event: 'Completed'; data: { id: string; saved_path: string | null } }
  | { event: 'Failed'; data: { id: string; error: string } }
  | { event: 'Cancelled'; data: { id: string } };

export interface ViewAllItemsResult {
  items: FileItem[];
  complete: boolean;
}

export const api = {
  authStatus: () => invoke<AuthStatus>('auth_status'),
  authSaveToken: (token: string) => invoke<[UserProfile, DriveInfo]>('auth_save_token', { token }),
  authClearToken: () => invoke<void>('auth_clear_token'),
  getProfile: () => invoke<UserProfile>('get_profile'),
  getDriveInfo: () => invoke<DriveInfo>('get_drive_info'),
  listFolder: (dirId: number, orderBy: string, orderDir: string, forceRefresh = false) =>
    invoke<PagedFiles>('list_folder', { dirId, orderBy, orderDir, forceRefresh }),
  listFolderPage: (
    dirId: number,
    cursor: string,
    orderBy: string,
    orderDir: string,
    limit?: number | null,
  ) =>
    invoke<PagedFiles>('list_folder_page', {
      dirId,
      cursor,
      orderBy,
      orderDir,
      limit: limit ?? null,
    }),
  getCachedFolder: (dirId: number, orderBy: string, orderDir: string) =>
    invoke<PagedFiles | null>('get_cached_folder', { dirId, orderBy, orderDir }),
  getCachedSpecialView: (view: string, categoryId?: number | null) =>
    invoke<PagedFiles | null>('get_cached_special_view', {
      view,
      categoryId: categoryId ?? null,
    }),
  listSpecialView: (
    view: string,
    categoryId?: number | null,
    cursor?: string | null,
    limit?: number | null,
    forceRefresh = false,
    orderBy?: string | null,
    orderDir?: string | null,
  ) =>
    invoke<PagedFiles>('list_special_view', {
      view,
      categoryId: categoryId ?? null,
      cursor: cursor ?? null,
      limit: limit ?? null,
      forceRefresh,
      orderBy: orderBy ?? null,
      orderDir: orderDir ?? null,
    }),
  listCrossCategoryFiles: (
    categoryIds: number[],
    cursor?: string | null,
    limit?: number | null,
    types?: string[] | null,
  ) =>
    invoke<PagedFiles>('list_cross_category_files', {
      categoryIds,
      cursor: cursor ?? null,
      limit: limit ?? null,
      types: types ?? null,
    }),
  listTrashFolder: (
    dirId: number,
    cursor?: string | null,
    limit?: number | null,
    orderBy?: string | null,
    orderDir?: string | null,
  ) =>
    invoke<PagedFiles>('list_trash_folder', {
      dirId,
      cursor: cursor ?? null,
      limit: limit ?? null,
      orderBy: orderBy ?? null,
      orderDir: orderDir ?? null,
    }),
  getTrashCount: () => invoke<TrashCount>('get_trash_count'),
  emptyTrash: () => invoke<void>('empty_trash'),
  cancelActions: (cancelIds: string[]) => invoke<void>('cancel_actions', { cancelIds }),
  getVideoOrientations: (fileIds: number[], inTrash = false) =>
    invoke<Record<number, 'landscape' | 'portrait' | 'square'>>('get_video_orientations', {
      fileIds,
      inTrash,
    }),
  getVideoMetadata: (fileIds: number[]) =>
    invoke<Record<number, VideoMeta>>('get_video_metadata', { fileIds }),
  saveVideoMetadata: (
    fileId: number,
    durationSecs: number | null,
    width: number | null,
    height: number | null,
  ) =>
    invoke<void>('save_video_metadata', { fileId, durationSecs, width, height }),
  searchFiles: (
    query: string,
    scope?: string | null,
    cursor?: string | null,
    limit?: number | null,
    types?: string[] | null,
    orderBy?: string | null,
    orderDir?: string | null,
    directoryId?: number | null,
    extensions?: string[] | null,
  ) =>
    invoke<PagedFiles>('search_files', {
      query,
      scope: scope ?? null,
      cursor: cursor ?? null,
      limit: limit ?? null,
      types: types ?? null,
      orderBy: orderBy ?? null,
      orderDir: orderDir ?? null,
      directoryId: directoryId ?? null,
      extensions: extensions ?? null,
    }),
  getViewAllItems: (params: {
    view: string;
    dirId?: number | null;
    categoryId?: number | null;
    categoryIds?: number[] | null;
    query?: string | null;
    searchScope?: string | null;
    types?: string[] | null;
    extensions?: string[] | null;
    forceRefresh?: boolean;
  }) =>
    invoke<ViewAllItemsResult>('get_view_all_items', {
      view: params.view,
      dirId: params.dirId ?? null,
      categoryId: params.categoryId ?? null,
      categoryIds: params.categoryIds ?? null,
      query: params.query ?? null,
      searchScope: params.searchScope ?? null,
      types: params.types ?? null,
      extensions: params.extensions ?? null,
      forceRefresh: params.forceRefresh ?? false,
    }),
  pickRandomMedia: (
    view: string,
    dirId?: number | null,
    categoryId?: number | null,
    query?: string | null,
    searchScope?: string | null,
  ) =>
    invoke<FileItem | null>('pick_random_media', {
      view,
      dirId: dirId ?? null,
      categoryId: categoryId ?? null,
      query: query ?? null,
      searchScope: searchScope ?? null,
    }),
  listCategories: () => invoke<Category[]>('list_categories'),
  createCategory: (name: string, color: string) =>
    invoke<Category>('create_category', { name, color }),
  updateCategory: (categoryId: number, name: string, color?: string | null) =>
    invoke<Category>('update_category', { categoryId, name, color: color ?? null }),
  deleteCategory: (categoryId: number) => invoke<void>('delete_category', { categoryId }),
  getQuicklookInfo: (fileId: number) => invoke<QuickLookInfo>('get_quicklook_info', { fileId }),
  prewarmVideo: (fileId: number) => invoke<void>('prewarm_video', { fileId }),
  getSubtitleStatus: (fileId: number) =>
    invoke<SubtitleInfo | null>('get_subtitle_status', { fileId }),
  getSubtitleVtt: (fileId: number) => invoke<string | null>('get_subtitle_vtt', { fileId }),
  startSubtitleGeneration: (fileId: number, fileName: string) =>
    invoke<SubtitleInfo | null>('start_subtitle_generation', { fileId, fileName }),
  cancelSubtitleJob: (fileId: number) => invoke<boolean>('cancel_subtitle_job', { fileId }),
  readTextPreview: (fileId: number, size: number) =>
    invoke<TextPreviewResult>('read_text_preview', { fileId, size }),
  saveTextFile: (fileId: number, content: string) =>
    invoke<FileItem>('save_text_file', { fileId, content }),
  createFolder: (parentId: number, name: string, color?: string | null) =>
    invoke<FileItem>('create_folder', { parentId, name, color: color ?? null }),
  setFolderColor: (fileId: number, color: string) =>
    invoke<void>('set_folder_color', { fileId, color }),
  renameItem: (fileId: number, name: string) =>
    invoke<string | null>('rename_item', { fileId, name }),
  moveItems: (fileIds: number[], destDirId: number) =>
    invoke<BulkResult>('move_items', { fileIds, destDirId }),
  copyItems: (fileIds: number[], destDirId: number) =>
    invoke<BulkResult>('copy_items', { fileIds, destDirId }),
  duplicateItem: (fileId: number, name?: string | null) =>
    invoke<FileItem>('duplicate_item', { fileId, name: name ?? null }),
  duplicateItems: (fileIds: number[]) => invoke<BulkResult>('duplicate_items', { fileIds }),
  trashItems: (fileIds: number[]) => invoke<BulkResult>('trash_items', { fileIds }),
  restoreTrashItems: (items: [number, number][]) =>
    invoke<BulkResult>('restore_trash_items', { items }),
  permanentlyDeleteTrashItems: (fileIds: number[]) =>
    invoke<BulkResult>('permanently_delete_trash_items', { fileIds }),
  toggleFavorite: (fileId: number, favorite: boolean) =>
    invoke<void>('toggle_favorite', { fileId, favorite }),
  setItemsFavorite: (fileIds: number[], favorite: boolean) =>
    invoke<BulkResult>('set_items_favorite', { fileIds, favorite }),
  setItemCategory: (fileId: number, categoryId: number, assign: boolean) =>
    invoke<void>('set_item_category', { fileId, categoryId, assign }),
  setItemsCategory: (fileIds: number[], categoryId: number, assign: boolean) =>
    invoke<void>('set_items_category', { fileIds, categoryId, assign }),
  uploadLocalPaths: (
    transferId: string,
    paths: string[],
    destDirId: number,
    onEvent: (ev: TransferEvent) => void,
  ) => {
    const channel = new Channel<TransferEvent>();
    channel.onmessage = onEvent;
    return invoke<void>('upload_local_paths', { transferId, paths, destDirId, onEvent: channel });
  },
  downloadItems: (
    transferId: string,
    items: [number, string, boolean][],
    onEvent: (ev: TransferEvent) => void,
  ) => {
    const channel = new Channel<TransferEvent>();
    channel.onmessage = onEvent;
    return invoke<string>('download_items', { transferId, items, onEvent: channel });
  },
  downloadAndOpen: (
    transferId: string,
    fileId: number,
    name: string,
    onEvent: (ev: TransferEvent) => void,
  ) => {
    const channel = new Channel<TransferEvent>();
    channel.onmessage = onEvent;
    return invoke<string>('download_and_open', { transferId, fileId, name, onEvent: channel });
  },
  cancelTransfer: (transferId: string) => invoke<boolean>('cancel_transfer', { transferId }),
  getLocalThumbnail: (path: string) => invoke<string | null>('get_local_thumbnail', { path }),
  getPreferences: () => invoke<UserPreferences>('get_preferences'),
  savePreferences: (prefs: UserPreferences) => invoke<void>('save_preferences', { prefs }),
  getPinnedSpaces: () => invoke<PinnedSpace[]>('get_pinned_spaces'),
  savePinnedSpaces: (spaces: PinnedSpace[]) => invoke<void>('save_pinned_spaces', { spaces }),
  getCacheStats: () => invoke<CacheStats>('get_cache_stats'),
  clearThumbCache: () => invoke<number>('clear_thumb_cache'),
  getStorageAnalytics: (forceRefresh = false) =>
    invoke<StorageAnalytics>('get_storage_analytics', { forceRefresh }),
  scanDriveCleanup: (
    opts: {
      rootDirId?: number | null;
      rootName?: string | null;
      includeVisual?: boolean;
      minSimilarityPct?: number;
    },
    onEvent: (ev: CleanupScanEvent) => void,
  ) => {
    const channel = new Channel<CleanupScanEvent>();
    channel.onmessage = onEvent;
    return invoke<CleanupReport>('scan_drive_cleanup', {
      rootDirId: opts.rootDirId ?? null,
      rootName: opts.rootName ?? null,
      includeVisual: opts.includeVisual ?? true,
      minSimilarityPct: opts.minSimilarityPct ?? 90,
      onEvent: channel,
    });
  },
  cancelCleanupScan: () => invoke<void>('cancel_cleanup_scan'),
  getCachedCleanupReport: () => invoke<CleanupReport | null>('get_cached_cleanup_report'),
  upscaleImage: (fileId: number, scale: 2 | 4, onEvent: (ev: UpscaleEvent) => void) => {
    const channel = new Channel<UpscaleEvent>();
    channel.onmessage = onEvent;
    return invoke<UpscaleResult>('upscale_image', { fileId, scale, onEvent: channel });
  },
  cancelUpscale: () => invoke<void>('cancel_upscale'),
  saveUpscaledLocal: (token: string, destPath: string) =>
    invoke<void>('save_upscaled_local', { token, destPath }),
  uploadUpscaledKdrive: (
    token: string,
    parentId: number,
    filename: string,
    transferId: string,
    onEvent: (ev: TransferEvent) => void,
  ) => {
    const channel = new Channel<TransferEvent>();
    channel.onmessage = onEvent;
    return invoke<void>('upload_upscaled_kdrive', {
      token,
      parentId,
      filename,
      transferId,
      onEvent: channel,
    });
  },
};

export function thumbUrl(fileId: number, isImage = false, inTrash = false, _priority = true): string {
  // Always use the canonical origin so browser cache hits survive scrolling
  // and navigation without aborting or refetching thumbnails.
  if (inTrash) {
    return `http://kdrive-thumb.localhost/${fileId}?w=400&h=400&trash=1`;
  }
  return isImage
    ? `http://kdrive-thumb.localhost/${fileId}?w=400&h=400&hd=1`
    : `http://kdrive-thumb.localhost/${fileId}?w=400&h=400`;
}
