import { classifyPreview } from '../lib/format';
import type {
  Category,
  DriveInfo,
  FileItem,
  PagedFiles,
  TransferEvent,
  UserProfile,
  VideoMeta,
  ViewTotalSummary,
} from '../lib/tauri';

export type NavView = 'drive' | 'recents' | 'favorites' | 'categories' | 'trash' | 'search' | 'storage';
export type SearchScope = 'all' | 'folder' | 'favorites' | 'trash';

export interface SearchOrigin {
  view: Exclude<NavView, 'search'>;
  activeCategoryId: number | null;
  activeCategoryIds: number[];
}

export interface FolderOrigin {
  view: 'favorites' | 'recents' | 'categories' | 'search';
  categoryId: number | null;
  categoryIds: number[];
  searchQuery: string;
}

export const FAVORITES_ROOT_CRUMB_ID = -2;
export type SortField = 'default' | 'added_at' | 'last_modified_at' | 'name' | 'size' | 'type';
export type FileTypeFilter = 'all' | 'video' | 'image' | 'dir' | 'other';
export type VideoOrientation = 'landscape' | 'portrait' | 'square';
export type VideoOrientationFilter = 'all' | VideoOrientation;
export type VideoQualityFilter = 'all' | 'hd' | '4k';

export function classifyVideoQuality(meta?: VideoMeta | null): '4k' | 'hd' | null {
  if (!meta?.width || !meta?.height) return null;
  const longSide = Math.max(meta.width, meta.height);
  const shortSide = Math.min(meta.width, meta.height);
  if (longSide >= 3840 || shortSide >= 2160) return '4k';
  if (longSide >= 1280 || shortSide >= 720) return 'hd';
  return null;
}

export function classifyFileFilterType(item: FileItem): Exclude<FileTypeFilter, 'all'> {
  if (item.type === 'dir' || item.extension_type === 'dir') return 'dir';
  if (item.extension_type === 'video') return 'video';
  if (item.extension_type === 'image') return 'image';
  const kind = classifyPreview(item.name, item.mime_type);
  if (kind === 'video') return 'video';
  if (kind === 'image') return 'image';
  return 'other';
}

export function isTrashViewContext(
  view: NavView,
  searchScope: SearchScope,
  searchOrigin: SearchOrigin | null,
): boolean {
  return (
    view === 'trash' ||
    (view === 'search' &&
      (searchScope === 'trash' || (searchScope === 'folder' && searchOrigin?.view === 'trash')))
  );
}

export function apiTypesForFilter(
  fileType: FileTypeFilter,
  orientation: VideoOrientationFilter,
  quality: VideoQualityFilter = 'all',
): string[] | null {
  if (orientation !== 'all' || quality !== 'all') return ['video'];
  if (fileType === 'video') return ['video'];
  if (fileType === 'image') return ['image'];
  if (fileType === 'dir') return ['dir'];
  return null;
}

export interface ApiErrorToast {
  message: string;
  retry?: () => void;
}

export interface BreadcrumbNode {
  id: number;
  name: string;
}

export interface ActiveTransfer {
  id: string;
  name: string;
  kind: 'upload' | 'download' | string;
  loaded: number;
  total: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  error?: string;
  localPath?: string;
  localPaths?: string[];
  fileId?: number;
  inTrash?: boolean;
  startedAt?: number;
  lastProgressAt?: number;
  lastLoaded?: number;
  speedBps?: number;
}

export interface UndoEntry {
  label: string;
  cancelIds: string[];
}

export interface DriveState {
  authenticated: boolean;
  authChecked: boolean;
  profile: UserProfile | null;
  driveInfo: DriveInfo | null;
  categories: Category[];
  view: NavView;
  activeCategoryId: number | null;
  activeCategoryIds: number[];
  rootFolder: BreadcrumbNode;
  breadcrumbs: BreadcrumbNode[];
  folderOrigin: FolderOrigin | null;
  trashBreadcrumbs: BreadcrumbNode[];
  trashCount: number;
  undoStack: UndoEntry[];
  undoToast: string | null;
  items: FileItem[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  nextCursor: string | null;
  totalCount: number | null;
  totalCountComplete: boolean;
  totalCountKey: string | null;
  filteredTotalCount: number | null;
  error: string | null;
  sortBy: SortField;
  sortDir: 'asc' | 'desc';
  fileTypeFilter: FileTypeFilter;
  videoOrientationFilter: VideoOrientationFilter;
  videoQualityFilter: VideoQualityFilter;
  videoOrientations: Record<number, VideoOrientation>;
  videoMeta: Record<number, VideoMeta>;
  viewMode: 'grid' | 'mosaic' | 'list';
  visibleColumns: number;
  selectedIds: Set<number>;
  selectAllMode: boolean;
  excludedIds: Set<number>;
  resolvingSelection: boolean;
  focusedId: number | null;
  revealItemId: number | null;
  localFilter: string;
  searchQuery: string;
  searchApiQuery: string;
  searchClientMatch: boolean;
  searchScope: SearchScope;
  searchDirectoryId: number | null;
  searchDirectoryName: string | null;
  searchOrigin: SearchOrigin | null;
  quickLookId: number | null;
  quickLookAdHoc: FileItem | null;
  pickingRandom: boolean;
  transfers: Record<string, ActiveTransfer>;
  apiError: ApiErrorToast | null;

  setAuthenticated: (auth: boolean) => void;
  invalidatePendingRequests: () => void;
  setSessionData: (profile: UserProfile, drive: DriveInfo) => void;
  bootstrap: () => Promise<void>;
  resolveDefaultRoot: () => Promise<void>;
  openFolder: (
    dirId: number,
    name?: string,
    forceRefresh?: boolean,
    resetOrigin?: boolean,
  ) => Promise<void>;
  openStorageView: () => void;
  prefetchFolder: (dirId: number) => void;
  prefetchCommonViews: () => void;
  navigateBreadcrumb: (index: number) => Promise<void>;
  goUp: () => Promise<void>;
  openSpecialView: (
    view: Exclude<NavView, 'drive' | 'search' | 'storage'>,
    categoryId?: number | null,
    forceRefresh?: boolean,
  ) => Promise<void>;
  openCrossCategories: (categoryIds: number[], forceRefresh?: boolean) => Promise<void>;
  openTrashFolder: (dirId: number, name?: string, forceRefresh?: boolean) => Promise<void>;
  navigateTrashBreadcrumb: (index: number) => Promise<void>;
  refreshTrashCount: () => Promise<void>;
  emptyTrash: () => Promise<void>;
  recordUndo: (label: string, cancelIds: string[]) => void;
  undoLastAction: () => Promise<void>;
  dismissUndoToast: () => void;
  createCategory: (name: string, color: string) => Promise<Category>;
  updateCategory: (categoryId: number, name: string, color?: string | null) => Promise<Category>;
  deleteCategory: (categoryId: number) => Promise<void>;
  loadMore: () => Promise<void>;
  loadMoreRecents: () => Promise<void>;
  runRemoteSearch: (query: string) => Promise<void>;
  refreshCurrent: () => Promise<void>;
  refreshAfterMutation: (opts?: { invalidateFolderId?: number | null; fullReset?: boolean }) => Promise<void>;
  optimisticRename: (fileId: number, newName: string) => void;
  optimisticColor: (fileIds: number[], color: string) => void;
  optimisticFavorite: (fileIds: number[], favorite: boolean) => void;
  optimisticCategory: (fileIds: number[], categoryId: number, assign: boolean) => void;
  optimisticRemove: (fileIds: number[], opts?: { affectsTrash?: boolean; invalidateDestId?: number }) => void;
  updateFileItem: (item: FileItem) => void;
  applyCachedFolder: (
    dirId: number,
    pageOrFiles: PagedFiles | FileItem[],
    expectedSort?: { sortBy: SortField; sortDir: 'asc' | 'desc' },
  ) => void;
  applyCachedSpecialView: (key: string, page: PagedFiles) => void;
  applyViewTotal: (summary: ViewTotalSummary) => void;
  recomputeFilteredTotal: () => Promise<void>;
  failTransfer: (id: string, error: string) => void;
  setSort: (field: SortField, dir?: 'asc' | 'desc') => Promise<void>;
  setFileTypeFilter: (filter: FileTypeFilter) => Promise<void>;
  setVideoOrientationFilter: (orientation: VideoOrientationFilter) => Promise<void>;
  setVideoQualityFilter: (quality: VideoQualityFilter) => Promise<void>;
  resetFilters: () => Promise<void>;
  recordVideoOrientation: (fileId: number, width: number, height: number) => void;
  resolveVisibleVideoOrientations: () => Promise<void>;
  applyVideoMeta: (fileId: number, meta: VideoMeta) => void;
  fetchVideoMetadata: (fileIds: number[]) => Promise<void>;
  setViewMode: (mode: 'grid' | 'mosaic' | 'list') => void;
  setVisibleColumns: (columns: number) => void;
  setLocalFilter: (filter: string) => void;
  setSearchScope: (scope: SearchScope) => void;
  clearSearch: () => void;
  setApiError: (error: ApiErrorToast) => void;
  clearApiError: () => void;
  selectOnly: (id: number) => void;
  toggleSelect: (id: number) => void;
  selectRange: (targetId: number, orderedIds: number[]) => void;
  setSelection: (ids: number[]) => void;
  selectAll: (visibleItems: FileItem[]) => void;
  clearSelection: () => void;
  resolveSelectedItems: (visibleItems: FileItem[]) => Promise<FileItem[]>;
  setFocusedId: (id: number | null) => void;
  openQuickLook: (id: number | null) => void;
  requestRevealItem: (id: number | null) => void;
  clearRevealItem: () => void;
  openRandomMedia: () => Promise<void>;
  startOptimisticTransfer: (
    id: string,
    name: string,
    kind: 'upload' | 'download',
    opts?: { localPaths?: string[]; fileId?: number; inTrash?: boolean },
  ) => void;
  handleTransferEvent: (ev: TransferEvent) => void;
  dismissTransfer: (id: string) => void;
}
