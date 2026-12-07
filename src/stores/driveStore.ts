import { create } from 'zustand';
import { classifyPreview } from '../lib/format';
import {
  matchesExcludesAndExtensions,
  matchesSearchQuery,
  parseSearchQuery,
  scoreSearchResult,
} from '../lib/searchQuery';
import {
  api,
  type Category,
  type DriveInfo,
  type FileItem,
  type PagedFiles,
  type TransferEvent,
  type UserProfile,
  type ViewTotalSummary,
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

export function classifyFileFilterType(item: FileItem): Exclude<FileTypeFilter, 'all'> {
  if (item.type === 'dir' || item.extension_type === 'dir') return 'dir';
  if (item.extension_type === 'video') return 'video';
  if (item.extension_type === 'image') return 'image';
  const kind = classifyPreview(item.name, item.mime_type);
  if (kind === 'video') return 'video';
  if (kind === 'image') return 'image';
  return 'other';
}

function apiTypesForFilter(
  fileType: FileTypeFilter,
  orientation: VideoOrientationFilter,
): string[] | null {
  if (orientation !== 'all') return ['video'];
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

interface DriveState {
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
  videoOrientations: Record<number, VideoOrientation>;
  viewMode: 'grid' | 'list';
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
    files: FileItem[],
    expectedSort?: { sortBy: SortField; sortDir: 'asc' | 'desc' },
  ) => void;
  applyCachedSpecialView: (key: string, page: PagedFiles) => void;
  applyViewTotal: (summary: ViewTotalSummary) => void;
  recomputeFilteredTotal: () => Promise<void>;
  failTransfer: (id: string, error: string) => void;
  setSort: (field: SortField, dir?: 'asc' | 'desc') => Promise<void>;
  setFileTypeFilter: (filter: FileTypeFilter) => Promise<void>;
  setVideoOrientationFilter: (orientation: VideoOrientationFilter) => Promise<void>;
  resetFilters: () => Promise<void>;
  recordVideoOrientation: (fileId: number, width: number, height: number) => void;
  resolveVisibleVideoOrientations: () => Promise<void>;
  setViewMode: (mode: 'grid' | 'list') => void;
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

interface CachedViewEntry {
  files: FileItem[];
  cursor: string | null;
  hasMore: boolean;
  totalCount?: number | null;
  totalComplete?: boolean;
  fetchedAt: number;
}

const memoryViewCache = new Map<string, CachedViewEntry>();
const inflightPrefetches = new Set<string>();
const inflightSpecialPrefetches = new Map<string, Promise<PagedFiles | null>>();
const MAX_MEMORY_VIEWS = 160;
const VIEW_CACHE_TTL_MS = 45_000;
const FAVORITES_INITIAL_LIMIT = 100;
const FAVORITES_MORE_LIMIT = 200;
const DEFAULT_ROOT_STORAGE_KEY = 'orvian:default-root';

function cacheView(key: string, entry: Omit<CachedViewEntry, 'fetchedAt'>) {
  memoryViewCache.delete(key);
  memoryViewCache.set(key, { ...entry, fetchedAt: Date.now() });
  while (memoryViewCache.size > MAX_MEMORY_VIEWS) {
    const oldest = memoryViewCache.keys().next().value;
    if (oldest === undefined) break;
    memoryViewCache.delete(oldest);
  }
}

function specialCacheKey(
  view: NavView,
  categoryId: number | null,
  sortBy: SortField,
  sortDir: 'asc' | 'desc',
): string {
  const base = activeCacheKey(view, categoryId);
  return sortBy === 'default' ? base : `${base}:${sortBy}:${sortDir}`;
}

function sortItems(files: FileItem[], field: SortField, dir: 'asc' | 'desc'): FileItem[] {
  if (field === 'default') return files;
  const sign = dir === 'asc' ? 1 : -1;
  return [...files].sort((a, b) => {
    const dirOrder = (b.type === 'dir' ? 1 : 0) - (a.type === 'dir' ? 1 : 0);
    if (dirOrder !== 0) return dirOrder;
    let ord: number;
    switch (field) {
      case 'size':
        ord = (a.size ?? 0) - (b.size ?? 0);
        break;
      case 'added_at':
        ord = (a.added_at ?? a.created_at ?? 0) - (b.added_at ?? b.created_at ?? 0);
        break;
      case 'last_modified_at':
        ord = (a.last_modified_at ?? 0) - (b.last_modified_at ?? 0);
        break;
      case 'type':
        ord = (a.extension_type ?? '').localeCompare(b.extension_type ?? '');
        if (ord === 0) ord = a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
        break;
      default:
        ord = a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
    }
    return ord * sign;
  });
}

function invalidateMemoryKeys(predicate: (key: string) => boolean) {
  for (const key of Array.from(memoryViewCache.keys())) {
    if (predicate(key)) memoryViewCache.delete(key);
  }
  for (const key of Array.from(inflightPrefetches)) {
    if (predicate(key)) inflightPrefetches.delete(key);
  }
  for (const key of Array.from(inflightSpecialPrefetches.keys())) {
    if (predicate(key)) inflightSpecialPrefetches.delete(key);
  }
}

function patchMemoryCacheFiles(updater: (files: FileItem[]) => FileItem[]) {
  for (const [key, entry] of memoryViewCache.entries()) {
    memoryViewCache.set(key, { ...entry, files: updater(entry.files) });
  }
}

function activeCacheKey(view: NavView, categoryId: number | null): string {
  return view === 'categories' && categoryId != null ? `category:${categoryId}` : view;
}

function buildViewIndexParams(s: DriveState): {
  key: string;
  params: Parameters<typeof api.getViewAllItems>[0];
} | null {
  if (s.view === 'recents' || s.view === 'storage') return null;
  if (s.view === 'drive') {
    const dirId = s.breadcrumbs.at(-1)?.id ?? s.rootFolder.id;
    return { key: `drive:${dirId}`, params: { view: 'drive', dirId } };
  }
  if (s.view === 'favorites') {
    return { key: 'favorites', params: { view: 'favorites' } };
  }
  if (s.view === 'trash') {
    const dirId = s.trashBreadcrumbs.at(-1)?.id ?? 0;
    return { key: `trash:${dirId}`, params: { view: 'trash', dirId: dirId > 0 ? dirId : null } };
  }
  if (s.view === 'categories') {
    if (s.activeCategoryIds.length > 1) {
      const ids = [...s.activeCategoryIds].sort((a, b) => a - b);
      const types = apiTypesForFilter(s.fileTypeFilter, s.videoOrientationFilter);
      const sortedTypes = types ? [...types].sort().join(',') : '';
      return {
        key: `categories-cross:${ids.join('&')}:${sortedTypes}`,
        params: { view: 'categories_cross', categoryIds: ids, types },
      };
    }
    if (s.activeCategoryId != null) {
      return {
        key: `category:${s.activeCategoryId}`,
        params: { view: 'category', categoryId: s.activeCategoryId },
      };
    }
    return null;
  }
  if (s.view === 'search' && s.searchQuery.trim()) {
    const parsed = parseSearchQuery(s.searchQuery);
    if (parsed.branches.length > 1) return null;
    const apiScope =
      s.searchScope === 'folder'
        ? s.searchOrigin?.view === 'favorites'
          ? 'favorites'
          : s.searchOrigin?.view === 'trash'
            ? 'trash'
            : null
        : s.searchScope === 'all'
          ? null
          : s.searchScope;
    const dirId = s.searchScope === 'folder' && apiScope == null ? s.searchDirectoryId : null;
    const types = apiTypesForFilter(s.fileTypeFilter, s.videoOrientationFilter);
    const exts = parsed.extensions.length > 0 ? parsed.extensions : null;
    const q = (s.searchApiQuery || parsed.branches[0]?.apiQuery || s.searchQuery).trim();
    const sortedTypes = types ? [...types].sort().join(',') : '';
    const sortedExts = exts ? [...exts].sort().join(',') : '';
    return {
      key: `search:${apiScope ?? 'all'}:${dirId ?? 0}:${q}:${sortedTypes}:${sortedExts}`,
      params: {
        view: 'search',
        dirId,
        query: q,
        searchScope: apiScope,
        types,
        extensions: exts,
      },
    };
  }
  return null;
}

function applyClientFilters(list: FileItem[], s: DriveState): FileItem[] {
  let out = list;
  if (s.view === 'search' && s.searchQuery.trim()) {
    const parsed = parseSearchQuery(s.searchQuery);
    const strict = s.searchClientMatch || (parsed.branches[0]?.phrases.length ?? 0) > 0;
    out = out.filter((f) =>
      strict ? matchesSearchQuery(f.name, parsed) : matchesExcludesAndExtensions(f.name, parsed),
    );
  }
  const parsedLocal =
    s.view !== 'search' && s.localFilter.trim() ? parseSearchQuery(s.localFilter) : null;
  const hasType = s.fileTypeFilter !== 'all';
  const hasOrient = s.videoOrientationFilter !== 'all';
  if (!parsedLocal && !hasType && !hasOrient) return out;
  return out.filter((item) => {
    if (parsedLocal && !matchesSearchQuery(item.name, parsedLocal)) return false;
    const itemType = classifyFileFilterType(item);
    if (hasOrient) {
      if (itemType !== 'video') return false;
      return s.videoOrientations[item.id] === s.videoOrientationFilter;
    }
    if (hasType && itemType !== s.fileTypeFilter) return false;
    return true;
  });
}

function hasActiveClientFilter(s: DriveState): boolean {
  return (
    s.fileTypeFilter !== 'all' ||
    s.videoOrientationFilter !== 'all' ||
    (s.view !== 'search' && s.localFilter.trim().length > 0)
  );
}

let undoToastTimer: number | null = null;
const pendingOrientations = new Map<number, VideoOrientation>();
let orientationFlushTimer: number | null = null;

function flushPendingOrientations() {
  orientationFlushTimer = null;
  if (pendingOrientations.size === 0) return;
  const batch = Object.fromEntries(pendingOrientations);
  pendingOrientations.clear();
  useDriveStore.setState((s) => ({
    videoOrientations: { ...s.videoOrientations, ...batch },
  }));
}

const batchUploadPaths = new Map<string, string[]>();
const inFlightVideoOrientations = new Set<number>();
let viewRequestSeq = 0;
let isPaginated = false;

export const useDriveStore = create<DriveState>((set, get) => ({
  authenticated: false,
  authChecked: false,
  profile: null,
  driveInfo: null,
  categories: [],
  view: 'drive',
  activeCategoryId: null,
  activeCategoryIds: [],
  rootFolder: { id: 1, name: 'Mon Drive' },
  breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
  folderOrigin: null,
  trashBreadcrumbs: [{ id: 0, name: 'Corbeille' }],
  trashCount: 0,
  undoStack: [],
  undoToast: null,
  items: [],
  loading: false,
  loadingMore: false,
  hasMore: false,
  nextCursor: null,
  totalCount: null,
  totalCountComplete: false,
  totalCountKey: null,
  filteredTotalCount: null,
  error: null,
  sortBy: 'default',
  sortDir: 'desc',
  fileTypeFilter: 'all',
  videoOrientationFilter: 'all',
  videoOrientations: {},
  viewMode: 'grid',
  visibleColumns: 1,
  selectedIds: new Set(),
  selectAllMode: false,
  excludedIds: new Set(),
  resolvingSelection: false,
  focusedId: null,
  revealItemId: null,
  localFilter: '',
  searchQuery: '',
  searchApiQuery: '',
  searchClientMatch: false,
  searchScope: 'all',
  searchDirectoryId: null,
  searchDirectoryName: null,
  searchOrigin: null,
  quickLookId: null,
  quickLookAdHoc: null,
  pickingRandom: false,
  transfers: {},
  apiError: null,

  setAuthenticated: (authenticated) => {
    if (authenticated) {
      set({ authenticated: true, authChecked: true });
      return;
    }
    viewRequestSeq += 1;
    isPaginated = false;
    memoryViewCache.clear();
    inflightPrefetches.clear();
    inflightSpecialPrefetches.clear();
    batchUploadPaths.clear();
    if (undoToastTimer != null) {
      window.clearTimeout(undoToastTimer);
      undoToastTimer = null;
    }
    if (orientationFlushTimer != null) {
      window.clearTimeout(orientationFlushTimer);
      orientationFlushTimer = null;
    }
    try {
      window.localStorage.removeItem(DEFAULT_ROOT_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    set({
      authenticated: false,
      authChecked: true,
      profile: null,
      driveInfo: null,
      categories: [],
      view: 'drive',
      activeCategoryId: null,
      activeCategoryIds: [],
      rootFolder: { id: 1, name: 'Mon Drive' },
      breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
      folderOrigin: null,
      trashBreadcrumbs: [{ id: 0, name: 'Corbeille' }],
      trashCount: 0,
      undoStack: [],
      undoToast: null,
      items: [],
      loading: false,
      loadingMore: false,
      hasMore: false,
      nextCursor: null,
      totalCount: null,
      totalCountComplete: false,
      totalCountKey: null,
      filteredTotalCount: null,
      error: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
      resolvingSelection: false,
      focusedId: null,
      localFilter: '',
      searchQuery: '',
      quickLookId: null,
      quickLookAdHoc: null,
      videoOrientations: {},
      transfers: {},
      apiError: null,
    });
  },

  setSessionData: (profile, driveInfo) =>
    set({ authenticated: true, authChecked: true, profile, driveInfo }),

  bootstrap: async () => {
    try {
      const status = await api.authStatus();
      if (!status?.authenticated) {
        set({ authenticated: false, authChecked: true });
        return;
      }
      const [profile, driveInfo, categories, trashCount] = await Promise.all([
        api.getProfile(),
        api.getDriveInfo(),
        api.listCategories().catch(() => []),
        api.getTrashCount().catch(() => null),
      ]);
      set({
        authenticated: true,
        authChecked: true,
        profile,
        driveInfo,
        categories: categories ?? [],
        trashCount: trashCount?.count ?? 0,
      });
      await get().resolveDefaultRoot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isAuthErr = /authentication required|unauthorized|\b401\b/i.test(msg);
      if (isAuthErr) {
        set({ authenticated: false, authChecked: true });
      } else {
        set({
          authenticated: true,
          authChecked: true,
          apiError: {
            message: `Impossible de joindre kDrive : ${msg}`,
            retry: () => void get().bootstrap(),
          },
        });
      }
    }
  },

  resolveDefaultRoot: async () => {
    const { sortBy, sortDir } = get();
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DEFAULT_ROOT_STORAGE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw) as { id?: number; name?: string };
        if (typeof parsed?.id === 'number' && typeof parsed?.name === 'string' && parsed.name) {
          const cachedRoot = { id: parsed.id, name: parsed.name };
          set({ rootFolder: cachedRoot, breadcrumbs: [cachedRoot] });
          await get().openFolder(cachedRoot.id, cachedRoot.name, false);
          if (!get().error) {
            get().prefetchCommonViews();
            return;
          }
          localStorage.removeItem(DEFAULT_ROOT_STORAGE_KEY);
        }
      }
    } catch {
      // ignore storage/parse failures and probe root 1
    }
    try {
      const rootPage = await api.listFolder(1, sortBy, sortDir, false);
      const firstDir = (rootPage?.files ?? []).find((f) => f.type === 'dir');
      if (firstDir) {
        const nextRoot = { id: firstDir.id, name: firstDir.name };
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(DEFAULT_ROOT_STORAGE_KEY, JSON.stringify(nextRoot));
          }
        } catch {
          // ignore storage quota errors
        }
        set({ rootFolder: nextRoot, breadcrumbs: [nextRoot] });
        await get().openFolder(nextRoot.id, nextRoot.name, false);
        get().prefetchCommonViews();
        return;
      }
    } catch {
      // fallback to virtual root 1
    }
    const fallback = { id: 1, name: 'Mon Drive' };
    set({ rootFolder: fallback, breadcrumbs: [fallback] });
    await get().openFolder(1, 'Mon Drive', false);
    get().prefetchCommonViews();
  },

  prefetchFolder: (dirId) => {
    const { sortBy, sortDir } = get();
    const key = `folder:${dirId}:${sortBy}:${sortDir}`;
    if (memoryViewCache.has(key) || inflightPrefetches.has(key)) return;
    inflightPrefetches.add(key);
    void api
      .listFolder(dirId, sortBy, sortDir, false)
      .then((page) => {
        if (page?.files) {
          cacheView(key, {
            files: page.files,
            cursor: page.cursor ?? null,
            hasMore: Boolean(page.has_more),
            totalCount: page.total_count ?? (!page.has_more ? page.files.length : null),
            totalComplete: page.total_complete ?? !page.has_more,
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        inflightPrefetches.delete(key);
      });
  },

  prefetchCommonViews: () => {
    const prefetchSpecial = (key: string, apiView: string, limit: number | null) => {
      if (memoryViewCache.has(key) || inflightSpecialPrefetches.has(key)) return;
      const promise = api
        .listSpecialView(apiView, null, null, limit, false)
        .then((page) => {
          if (page?.files) {
            const files = apiView === 'recents' ? page.files.slice(0, 24) : page.files;
            cacheView(key, {
              files,
              cursor: page.cursor ?? null,
              hasMore: Boolean(page.has_more && page.cursor),
              totalCount:
                apiView === 'recents'
                  ? null
                  : (page.total_count ?? (!page.has_more ? files.length : null)),
              totalComplete: apiView === 'recents' ? false : (page.total_complete ?? !page.has_more),
            });
          }
          return page ?? null;
        })
        .catch(() => null)
        .finally(() => {
          if (inflightSpecialPrefetches.get(key) === promise) {
            inflightSpecialPrefetches.delete(key);
          }
        });
      inflightSpecialPrefetches.set(key, promise);
    };

    prefetchSpecial('recents', 'recents', 24);
    prefetchSpecial('favorites', 'favorites', FAVORITES_INITIAL_LIMIT);
  },

  openStorageView: () => {
    set({
      view: 'storage',
      folderOrigin: null,
      totalCount: null,
      totalCountComplete: false,
      totalCountKey: null,
      filteredTotalCount: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
      focusedId: null,
      localFilter: '',
      error: null,
    });
  },

  openFolder: async (dirId, name, forceRefresh = false, resetOrigin = false) => {
    const {
      view,
      sortBy,
      sortDir,
      breadcrumbs,
      rootFolder,
      folderOrigin,
      activeCategoryId,
      activeCategoryIds,
      searchQuery,
    } = get();
    let nextCrumbs = breadcrumbs;
    let nextOrigin: FolderOrigin | null = folderOrigin;

    if (dirId === rootFolder.id || resetOrigin) {
      nextOrigin = null;
      nextCrumbs =
        dirId === rootFolder.id
          ? [rootFolder]
          : [rootFolder, { id: dirId, name: name ?? 'Dossier' }];
    } else if (
      view === 'favorites' ||
      view === 'recents' ||
      view === 'categories' ||
      view === 'search'
    ) {
      const originLabel =
        view === 'favorites'
          ? 'Favoris'
          : view === 'recents'
            ? 'Récents'
            : view === 'categories'
              ? 'Catégories'
              : `Recherche : ${searchQuery}`;
      nextOrigin = {
        view,
        categoryId: activeCategoryId,
        categoryIds: activeCategoryIds,
        searchQuery,
      };
      nextCrumbs = [
        { id: FAVORITES_ROOT_CRUMB_ID, name: originLabel },
        { id: dirId, name: name ?? 'Dossier' },
      ];
    } else if (name) {
      const idx = breadcrumbs.findIndex((b) => b.id === dirId);
      nextCrumbs = idx >= 0 ? breadcrumbs.slice(0, idx + 1) : [...breadcrumbs, { id: dirId, name }];
    }
    const reqSeq = ++viewRequestSeq;
    isPaginated = false;
    const cacheKey = `folder:${dirId}:${sortBy}:${sortDir}`;
    const cached = !forceRefresh ? memoryViewCache.get(cacheKey) : undefined;
    const isFresh = Boolean(cached && Date.now() - cached.fetchedAt < VIEW_CACHE_TTL_MS);
    const indexKey = `drive:${dirId}`;
    set({
      view: 'drive',
      activeCategoryId: null,
      activeCategoryIds: [],
      breadcrumbs: nextCrumbs,
      folderOrigin: nextOrigin,
      items: cached ? cached.files : [],
      hasMore: cached ? cached.hasMore : false,
      nextCursor: cached ? cached.cursor : null,
      totalCount: cached ? (cached.totalCount ?? (!cached.hasMore ? cached.files.length : null)) : null,
      totalCountComplete: cached ? Boolean(cached.totalComplete ?? !cached.hasMore) : false,
      totalCountKey: indexKey,
      filteredTotalCount: null,
      loading: !cached,
      loadingMore: false,
      error: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
      focusedId: null,
      localFilter: '',
    });
    if (isFresh && cached) {
      for (const sub of cached.files.filter((f) => f.type === 'dir').slice(0, 2)) {
        get().prefetchFolder(sub.id);
      }
      return;
    }
    try {
      const page = await api.listFolder(dirId, sortBy, sortDir, forceRefresh);
      const files = page?.files ?? [];
      const hasMore = Boolean(page?.has_more);
      const totalCount = page?.total_count ?? (!hasMore ? files.length : null);
      const totalComplete = page?.total_complete ?? !hasMore;
      cacheView(cacheKey, {
        files,
        cursor: page?.cursor ?? null,
        hasMore,
        totalCount,
        totalComplete,
      });
      if (reqSeq !== viewRequestSeq) return;
      const latest = get();
      if (latest.view === 'drive' && latest.breadcrumbs.at(-1)?.id === dirId) {
        set({
          items: files,
          hasMore,
          nextCursor: page?.cursor ?? null,
          totalCount,
          totalCountComplete: Boolean(totalComplete),
          loading: false,
          error: null,
        });
        for (const sub of files.filter((f) => f.type === 'dir').slice(0, 2)) {
          get().prefetchFolder(sub.id);
        }
      }
    } catch (e) {
      if (reqSeq !== viewRequestSeq) return;
      const latest = get();
      if (latest.view === 'drive' && latest.breadcrumbs.at(-1)?.id === dirId) {
        set({ loading: false, error: String(e) });
      }
    }
  },

  navigateBreadcrumb: async (index) => {
    const { breadcrumbs, folderOrigin } = get();
    const target = breadcrumbs[index];
    if (!target) return;
    if (index === 0 && folderOrigin) {
      set({ folderOrigin: null });
      if (folderOrigin.view === 'categories' && folderOrigin.categoryIds.length > 1) {
        await get().openCrossCategories(folderOrigin.categoryIds);
      } else if (folderOrigin.view === 'search') {
        await get().runRemoteSearch(folderOrigin.searchQuery);
      } else {
        await get().openSpecialView(folderOrigin.view, folderOrigin.categoryId);
      }
      return;
    }
    set({ breadcrumbs: breadcrumbs.slice(0, index + 1) });
    await get().openFolder(target.id);
  },

  goUp: async () => {
    const crumbs = get().breadcrumbs;
    if (crumbs.length <= 1) return;
    await get().navigateBreadcrumb(crumbs.length - 2);
  },

  openSpecialView: async (view, categoryId = null, forceRefresh = false) => {
    const reqSeq = ++viewRequestSeq;
    isPaginated = false;
    const { sortBy, sortDir } = get();
    const cacheKey = specialCacheKey(view, categoryId, sortBy, sortDir);
    const cached = !forceRefresh ? memoryViewCache.get(cacheKey) : undefined;
    const isFresh = Boolean(cached && Date.now() - cached.fetchedAt < VIEW_CACHE_TTL_MS);
    const indexKey =
      view === 'recents'
        ? null
        : view === 'favorites'
          ? 'favorites'
          : view === 'trash'
            ? 'trash:0'
            : view === 'categories' && categoryId != null
              ? `category:${categoryId}`
              : null;
    const catHint =
      view === 'categories' && categoryId != null
        ? get().categories.find((c) => c.id === categoryId)?.user_uses ?? null
        : null;
    const trashHint = view === 'trash' && get().trashCount > 0 ? get().trashCount : null;
    const cachedTotal =
      view === 'recents'
        ? null
        : cached
          ? (cached.totalCount ?? (!cached.hasMore ? cached.files.length : (catHint ?? trashHint)))
          : (catHint ?? trashHint);
    const cachedComplete =
      view === 'recents' ? false : Boolean(cached && (cached.totalComplete ?? !cached.hasMore));
    set({
      view,
      folderOrigin: null,
      activeCategoryId: categoryId,
      activeCategoryIds: categoryId != null ? [categoryId] : [],
      trashBreadcrumbs: view === 'trash' ? [{ id: 0, name: 'Corbeille' }] : get().trashBreadcrumbs,
      items: cached ? cached.files : [],
      loading: !cached,
      loadingMore: false,
      hasMore: cached ? cached.hasMore : false,
      nextCursor: cached ? cached.cursor : null,
      totalCount: cachedTotal,
      totalCountComplete: cachedComplete,
      totalCountKey: indexKey,
      filteredTotalCount: null,
      error: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
      focusedId: null,
      localFilter: '',
    });
    if (view === 'categories' && categoryId == null) {
      const cats = await api.listCategories().catch(() => get().categories);
      if (reqSeq === viewRequestSeq) {
        set({ categories: cats ?? [], items: [], loading: false, totalCount: null, totalCountKey: null });
      } else {
        set({ categories: cats ?? [] });
      }
      return;
    }
    if (isFresh) {
      if (view === 'trash') {
        void get().refreshTrashCount();
      }
      if (hasActiveClientFilter(get())) {
        void get().recomputeFilteredTotal();
      }
      return;
    }
    try {
      const apiView = view === 'categories' ? 'category' : view;
      const limit =
        view === 'recents' ? 24 : view === 'favorites' ? FAVORITES_INITIAL_LIMIT : 1000;
      const pending = !forceRefresh ? inflightSpecialPrefetches.get(cacheKey) : undefined;
      const page =
        (pending ? await pending : null) ??
        (await api.listSpecialView(
          apiView,
          categoryId,
          null,
          limit,
          forceRefresh,
          sortBy !== 'default' ? sortBy : null,
          sortBy !== 'default' ? sortDir : null,
        ));
      const raw = view === 'recents' ? (page?.files ?? []).slice(0, 24) : (page?.files ?? []);
      const files = view === 'recents' ? sortItems(raw, sortBy, sortDir) : raw;
      const hasMore = Boolean(page?.has_more && page?.cursor);
      const nextCursor = page?.cursor ?? null;
      const totalCount =
        view === 'recents'
          ? null
          : (page?.total_count ?? (!hasMore ? files.length : (catHint ?? trashHint)));
      const totalComplete =
        view === 'recents' ? false : Boolean(page?.total_complete ?? !hasMore);
      cacheView(cacheKey, { files, cursor: nextCursor, hasMore, totalCount, totalComplete });
      if (reqSeq !== viewRequestSeq) return;
      const latest = get();
      if (latest.view === view && latest.activeCategoryId === categoryId) {
        const keepHigherTotal =
          latest.totalCountKey === indexKey &&
          latest.totalCountComplete &&
          latest.totalCount != null &&
          !totalComplete;
        set({
          items: files,
          hasMore,
          nextCursor,
          totalCount: keepHigherTotal ? latest.totalCount : totalCount,
          totalCountComplete: keepHigherTotal ? true : totalComplete,
          loading: false,
          error: null,
        });
        if (hasActiveClientFilter(get())) {
          void get().recomputeFilteredTotal();
        }
      }
      if (view === 'trash') {
        void get().refreshTrashCount();
      }
    } catch (e) {
      if (reqSeq !== viewRequestSeq) return;
      const latest = get();
      if (latest.view === view && latest.activeCategoryId === categoryId) {
        set({ loading: false, error: String(e) });
      }
    }
  },

  openCrossCategories: async (categoryIds, forceRefresh = false) => {
    const unique = Array.from(new Set(categoryIds)).sort((a, b) => a - b);
    if (unique.length === 0) {
      await get().openSpecialView('categories', null);
      return;
    }
    if (unique.length === 1) {
      await get().openSpecialView('categories', unique[0], forceRefresh);
      return;
    }
    const reqSeq = ++viewRequestSeq;
    isPaginated = false;
    const { fileTypeFilter, videoOrientationFilter, sortBy, sortDir } = get();
    const cacheKey = `categories-cross:${unique.join('&')}:${sortBy}:${sortDir}:${fileTypeFilter}:${videoOrientationFilter}`;
    const cached = !forceRefresh ? memoryViewCache.get(cacheKey) : undefined;
    const isFresh = Boolean(cached && Date.now() - cached.fetchedAt < VIEW_CACHE_TTL_MS);
    const typesForKey = apiTypesForFilter(fileTypeFilter, videoOrientationFilter);
    const indexKey = `categories-cross:${unique.join('&')}:${typesForKey ? [...typesForKey].sort().join(',') : ''}`;
    set({
      view: 'categories',
      activeCategoryId: unique[0],
      activeCategoryIds: unique,
      items: cached ? cached.files : [],
      loading: !cached,
      loadingMore: false,
      hasMore: cached ? cached.hasMore : false,
      nextCursor: cached ? cached.cursor : null,
      totalCount: cached ? (cached.totalCount ?? (!cached.hasMore ? cached.files.length : null)) : null,
      totalCountComplete: cached ? Boolean(cached.totalComplete ?? !cached.hasMore) : false,
      totalCountKey: indexKey,
      filteredTotalCount: null,
      error: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
      focusedId: null,
      localFilter: '',
    });
    if (isFresh) return;
    try {
      const types = apiTypesForFilter(fileTypeFilter, videoOrientationFilter);
      const page = await api.listCrossCategoryFiles(unique, null, 1000, types);
      const files = sortItems(page?.files ?? [], sortBy, sortDir);
      const hasMore = Boolean(page?.has_more && page?.cursor);
      const nextCursor = page?.cursor ?? null;
      const totalCount = page?.total_count ?? (!hasMore ? files.length : null);
      const totalComplete = Boolean(page?.total_complete ?? !hasMore);
      cacheView(cacheKey, { files, cursor: nextCursor, hasMore, totalCount, totalComplete });
      if (reqSeq !== viewRequestSeq) return;
      const latest = get();
      if (
        latest.view === 'categories' &&
        latest.activeCategoryIds.join('&') === unique.join('&')
      ) {
        set({
          items: files,
          hasMore,
          nextCursor,
          totalCount,
          totalCountComplete: totalComplete,
          loading: false,
          error: null,
        });
      }
    } catch (e) {
      if (reqSeq !== viewRequestSeq) return;
      const latest = get();
      if (
        latest.view === 'categories' &&
        latest.activeCategoryIds.join('&') === unique.join('&')
      ) {
        set({ loading: false, error: String(e) });
      }
    }
  },

  openTrashFolder: async (dirId, name, forceRefresh = false) => {
    const { trashBreadcrumbs, sortBy, sortDir } = get();
    let nextCrumbs = trashBreadcrumbs;
    if (dirId === 0) {
      await get().openSpecialView('trash', null, forceRefresh);
      return;
    }
    const reqSeq = ++viewRequestSeq;
    isPaginated = false;
    if (name) {
      const idx = trashBreadcrumbs.findIndex((b) => b.id === dirId);
      nextCrumbs =
        idx >= 0 ? trashBreadcrumbs.slice(0, idx + 1) : [...trashBreadcrumbs, { id: dirId, name }];
    }
    const cacheKey = `trash-dir:${dirId}:${sortBy}:${sortDir}`;
    const cached = !forceRefresh ? memoryViewCache.get(cacheKey) : undefined;
    const isFresh = Boolean(cached && Date.now() - cached.fetchedAt < VIEW_CACHE_TTL_MS);
    const indexKey = `trash:${dirId}`;
    set({
      view: 'trash',
      trashBreadcrumbs: nextCrumbs,
      items: cached ? cached.files : [],
      loading: !cached,
      loadingMore: false,
      hasMore: cached ? cached.hasMore : false,
      nextCursor: cached ? cached.cursor : null,
      totalCount: cached ? (cached.totalCount ?? (!cached.hasMore ? cached.files.length : null)) : null,
      totalCountComplete: cached ? Boolean(cached.totalComplete ?? !cached.hasMore) : false,
      totalCountKey: indexKey,
      filteredTotalCount: null,
      error: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
      focusedId: null,
      localFilter: '',
    });
    if (isFresh) return;
    try {
      const page = await api.listTrashFolder(
        dirId,
        null,
        1000,
        sortBy !== 'default' ? sortBy : null,
        sortBy !== 'default' ? sortDir : null,
      );
      const files = page?.files ?? [];
      const hasMore = Boolean(page?.has_more && page?.cursor);
      const nextCursor = page?.cursor ?? null;
      const totalCount = page?.total_count ?? (!hasMore ? files.length : null);
      const totalComplete = Boolean(page?.total_complete ?? !hasMore);
      cacheView(cacheKey, { files, cursor: nextCursor, hasMore, totalCount, totalComplete });
      if (reqSeq !== viewRequestSeq) return;
      const latest = get();
      if (latest.view === 'trash' && latest.trashBreadcrumbs.at(-1)?.id === dirId) {
        set({
          items: files,
          hasMore,
          nextCursor,
          totalCount,
          totalCountComplete: totalComplete,
          loading: false,
          error: null,
        });
      }
    } catch (e) {
      if (reqSeq !== viewRequestSeq) return;
      const latest = get();
      if (latest.view === 'trash' && latest.trashBreadcrumbs.at(-1)?.id === dirId) {
        set({ loading: false, error: String(e) });
      }
    }
  },

  navigateTrashBreadcrumb: async (index) => {
    const target = get().trashBreadcrumbs[index];
    if (!target) return;
    if (index === 0 || target.id === 0) {
      await get().openSpecialView('trash');
      return;
    }
    set({ trashBreadcrumbs: get().trashBreadcrumbs.slice(0, index + 1) });
    await get().openTrashFolder(target.id);
  },

  refreshTrashCount: async () => {
    try {
      const res = await api.getTrashCount();
      if (res && typeof res.count === 'number') {
        set({ trashCount: res.count });
      }
    } catch {
      // ignore transient trash count errors
    }
  },

  emptyTrash: async () => {
    await api.emptyTrash();
    invalidateMemoryKeys(
      (k) => k === 'trash' || k.startsWith('trash:') || k.startsWith('trash-dir:'),
    );
    set((s) => ({
      trashCount: 0,
      trashBreadcrumbs: [{ id: 0, name: 'Corbeille' }],
      ...(s.view === 'trash'
        ? {
            items: [],
            selectedIds: new Set<number>(),
            selectAllMode: false,
            excludedIds: new Set<number>(),
            hasMore: false,
            nextCursor: null,
            totalCount: 0,
            totalCountComplete: true,
            filteredTotalCount: null,
          }
        : {}),
    }));
  },

  recordUndo: (label, cancelIds) => {
    const valid = cancelIds.filter(Boolean);
    if (valid.length === 0) return;
    set((s) => ({ undoStack: [...s.undoStack, { label, cancelIds: valid }].slice(-10) }));
  },

  dismissUndoToast: () => set({ undoToast: null }),

  undoLastAction: async () => {
    const stack = get().undoStack;
    const entry = stack[stack.length - 1];
    if (!entry || entry.cancelIds.length === 0) return;
    set((s) => ({ undoStack: s.undoStack.slice(0, -1) }));
    try {
      await api.cancelActions(entry.cancelIds);
      invalidateMemoryKeys(() => true);
      if (undoToastTimer != null) window.clearTimeout(undoToastTimer);
      set({ undoToast: `Action annulée : ${entry.label}` });
      undoToastTimer = window.setTimeout(() => {
        set({ undoToast: null });
      }, 3200);
      await Promise.all([get().refreshCurrent(), get().refreshTrashCount()]);
    } catch {
      if (undoToastTimer != null) window.clearTimeout(undoToastTimer);
      set({ undoToast: "Impossible d'annuler cette action" });
      undoToastTimer = window.setTimeout(() => {
        set({ undoToast: null });
      }, 3200);
    }
  },

  createCategory: async (name, color) => {
    const created = await api.createCategory(name, color);
    set((s) => ({
      categories: s.categories.some((c) => c.id === created.id)
        ? s.categories
        : [...s.categories, created],
    }));
    return created;
  },

  updateCategory: async (categoryId, name, color) => {
    const updated = await api.updateCategory(categoryId, name, color);
    set((s) => ({
      categories: s.categories.map((c) => (c.id === updated.id ? updated : c)),
    }));
    return updated;
  },

  deleteCategory: async (categoryId) => {
    await api.deleteCategory(categoryId);
    invalidateMemoryKeys(
      (k) => k === `category:${categoryId}` || k.startsWith('categories-cross:'),
    );
    const stripCat = (list: FileItem[]) =>
      list.map((f) => ({
        ...f,
        categories: f.categories.filter((c) => (c.category_id ?? c.id) !== categoryId),
      }));
    patchMemoryCacheFiles(stripCat);
    set((s) => ({
      categories: s.categories.filter((c) => c.id !== categoryId),
      items: stripCat(s.items),
      activeCategoryId: s.activeCategoryId === categoryId ? null : s.activeCategoryId,
      activeCategoryIds: s.activeCategoryIds.filter((id) => id !== categoryId),
    }));
  },

  loadMore: async () => {
    const reqSeq = viewRequestSeq;
    const {
      view,
      activeCategoryId,
      activeCategoryIds,
      trashBreadcrumbs,
      searchQuery,
      loading,
      loadingMore,
      hasMore,
      nextCursor,
      sortBy,
      sortDir,
    } = get();
    if (view === 'drive' || loading || loadingMore || !hasMore || !nextCursor) return;
    set({ loadingMore: true });
    try {
      const { fileTypeFilter, videoOrientationFilter } = get();
      const types = apiTypesForFilter(fileTypeFilter, videoOrientationFilter);
      const ob = sortBy !== 'default' ? sortBy : null;
      const od = sortBy !== 'default' ? sortDir : null;
      let page: PagedFiles | null = null;
      if (view === 'recents') {
        page = await api.listSpecialView('recents', null, nextCursor, 24);
      } else if (view === 'favorites') {
        page = await api.listSpecialView(
          'favorites',
          null,
          nextCursor,
          FAVORITES_MORE_LIMIT,
          false,
          ob,
          od,
        );
      } else if (view === 'trash') {
        const curTrashId = trashBreadcrumbs.at(-1)?.id ?? 0;
        page =
          curTrashId > 0
            ? await api.listTrashFolder(curTrashId, nextCursor, 1000, ob, od)
            : await api.listSpecialView('trash', null, nextCursor, 1000, false, ob, od);
      } else if (view === 'categories') {
        if (activeCategoryIds.length > 1) {
          page = await api.listCrossCategoryFiles(activeCategoryIds, nextCursor, 1000, types);
        } else if (activeCategoryId != null) {
          page = await api.listSpecialView('category', activeCategoryId, nextCursor, 1000, false, ob, od);
        }
      } else if (view === 'search' && searchQuery.trim()) {
        const { searchScope, searchOrigin, searchDirectoryId, searchApiQuery } = get();
        const parsed = parseSearchQuery(searchQuery);
        const apiScope =
          searchScope === 'folder'
            ? searchOrigin?.view === 'favorites'
              ? 'favorites'
              : searchOrigin?.view === 'trash'
                ? 'trash'
                : null
            : searchScope === 'all'
              ? null
              : searchScope;
        const dirId = searchScope === 'folder' && apiScope == null ? searchDirectoryId : null;
        const exts = parsed.extensions.length > 0 ? parsed.extensions : null;
        page = await api.searchFiles(
          searchApiQuery,
          apiScope,
          nextCursor,
          100,
          types,
          ob,
          od,
          dirId,
          exts,
        );
      }
      if (reqSeq !== viewRequestSeq) return;
      if (!page) {
        set({ loadingMore: false });
        return;
      }
      const currentItems = get().items;
      const existingIds = new Set(currentItems.map((i) => i.id));
      let rawFresh = (page.files ?? []).filter((f) => !existingIds.has(f.id));
      if (view === 'search' && searchQuery.trim()) {
        const parsed = parseSearchQuery(searchQuery);
        const strictMatch = get().searchClientMatch;
        rawFresh = rawFresh.filter((f) =>
          strictMatch
            ? matchesSearchQuery(f.name, parsed)
            : matchesExcludesAndExtensions(f.name, parsed),
        );
      }
      const fresh = view === 'recents' ? rawFresh.slice(0, 24) : rawFresh;
      isPaginated = true;
      const combined = [...currentItems, ...fresh];
      const nextItems =
        view === 'search' && sortBy === 'default'
          ? (() => {
              const parsed = parseSearchQuery(searchQuery);
              return [...combined].sort(
                (a, b) => scoreSearchResult(b.name, parsed) - scoreSearchResult(a.name, parsed),
              );
            })()
          : sortItems(combined, sortBy, sortDir);
      const nextHasMore = Boolean(page.has_more && page.cursor && (page.files?.length ?? 0) > 0);
      set((s) => {
        const nextSel = s.selectAllMode
          ? new Set(nextItems.filter((i) => !s.excludedIds.has(i.id)).map((i) => i.id))
          : s.selectedIds;
        return {
          items: nextItems,
          selectedIds: nextSel,
          hasMore: nextHasMore,
          nextCursor: page.cursor ?? null,
          totalCount:
            s.view === 'recents'
              ? null
              : !nextHasMore
                ? nextItems.length
                : s.totalCount != null
                  ? Math.max(s.totalCount, nextItems.length)
                  : null,
          totalCountComplete: s.view === 'recents' ? false : !nextHasMore || s.totalCountComplete,
          loadingMore: false,
        };
      });
    } catch {
      if (reqSeq === viewRequestSeq) {
        set({ loadingMore: false });
      }
    }
  },

  loadMoreRecents: async () => {
    await get().loadMore();
  },

  runRemoteSearch: async (query) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const prev = get();
    const nextSearchOrigin: SearchOrigin | null =
      prev.view === 'search'
        ? prev.searchOrigin
        : {
            view: prev.view,
            activeCategoryId: prev.activeCategoryId,
            activeCategoryIds: prev.activeCategoryIds,
          };

    let apiScope: string | null = null;
    let dirId: number | null = null;
    let dirName: string | null = null;

    if (prev.searchScope === 'folder') {
      const originView = nextSearchOrigin?.view ?? 'drive';
      if (originView === 'favorites') {
        apiScope = 'favorites';
        dirName = 'Favoris';
      } else if (originView === 'trash') {
        apiScope = 'trash';
        dirName = 'Corbeille';
      } else if (originView === 'drive') {
        const cur = prev.breadcrumbs[prev.breadcrumbs.length - 1] ?? prev.rootFolder;
        if (cur.id !== prev.rootFolder.id) {
          dirId = cur.id;
          dirName = cur.name;
        } else {
          // Root folder in "Dossier actuel" mode: filter root direct items locally.
          if (prev.view === 'search') {
            set({ searchQuery: '', searchOrigin: null, searchDirectoryId: null, searchDirectoryName: null });
            await get().openFolder(cur.id, cur.name);
          }
          set({ localFilter: trimmed });
          return;
        }
      } else {
        // Recents / Categories / Storage in "Dossier actuel" mode: filter locally.
        if (prev.view === 'search' && nextSearchOrigin) {
          set({ searchQuery: '', searchOrigin: null, searchDirectoryId: null, searchDirectoryName: null });
          if (nextSearchOrigin.view === 'storage') {
            get().openStorageView();
          } else if (
            nextSearchOrigin.view === 'categories' &&
            nextSearchOrigin.activeCategoryIds.length > 1
          ) {
            await get().openCrossCategories(nextSearchOrigin.activeCategoryIds);
          } else if (nextSearchOrigin.view !== 'drive') {
            await get().openSpecialView(nextSearchOrigin.view, nextSearchOrigin.activeCategoryId);
          }
        }
        set({ localFilter: trimmed });
        return;
      }
    } else if (prev.searchScope !== 'all') {
      apiScope = prev.searchScope;
    }

    const reqSeq = ++viewRequestSeq;
    isPaginated = false;
    set({
      view: 'search',
      folderOrigin: null,
      searchOrigin: nextSearchOrigin,
      searchQuery: trimmed,
      searchDirectoryId: dirId,
      searchDirectoryName: dirName,
      localFilter: trimmed,
      items: [],
      loading: true,
      loadingMore: false,
      hasMore: false,
      nextCursor: null,
      totalCount: null,
      totalCountComplete: false,
      totalCountKey: null,
      filteredTotalCount: null,
      error: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
      resolvingSelection: false,
      focusedId: null,
    });
    try {
      const { fileTypeFilter, videoOrientationFilter, sortBy, sortDir } = get();
      const parsed = parseSearchQuery(trimmed);
      const types = apiTypesForFilter(fileTypeFilter, videoOrientationFilter);
      const ob = sortBy !== 'default' ? sortBy : null;
      const od = sortBy !== 'default' ? sortDir : null;
      const exts = parsed.extensions.length > 0 ? parsed.extensions : null;

      let files: FileItem[] = [];
      let nextCursor: string | null = null;
      let hasMore = false;
      let usedApiQuery = parsed.branches[0]?.apiQuery ?? trimmed;
      let usedClientMatch = false;

      let totalCount: number | null = null;
      let totalComplete = false;
      let indexKey: string | null = null;

      if (parsed.branches.length > 1) {
        const branchPages = await Promise.all(
          parsed.branches.slice(0, 3).map(async (b) => {
            let p = await api.searchFiles(b.apiQuery, apiScope, null, 100, types, ob, od, dirId, exts);
            if ((p?.files?.length ?? 0) === 0 && b.fallbackToken) {
              p = await api.searchFiles(b.fallbackToken, apiScope, null, 100, types, ob, od, dirId, exts);
            }
            return p?.files ?? [];
          }),
        );
        const seen = new Set<number>();
        for (const list of branchPages) {
          for (const item of list) {
            if (!seen.has(item.id) && matchesSearchQuery(item.name, parsed)) {
              seen.add(item.id);
              files.push(item);
            }
          }
        }
        usedClientMatch = true;
        totalCount = files.length;
        totalComplete = true;
      } else {
        const branch = parsed.branches[0];
        let page = await api.searchFiles(
          branch.apiQuery,
          apiScope,
          null,
          100,
          types,
          ob,
          od,
          dirId,
          exts,
        );
        if ((page?.files?.length ?? 0) === 0 && branch.fallbackToken) {
          usedApiQuery = branch.fallbackToken;
          usedClientMatch = true;
          page = await api.searchFiles(
            branch.fallbackToken,
            apiScope,
            null,
            100,
            types,
            ob,
            od,
            dirId,
            exts,
          );
          files = (page?.files ?? []).filter((f) => matchesSearchQuery(f.name, parsed));
        } else {
          files = (page?.files ?? []).filter((f) =>
            branch.phrases.length > 0
              ? matchesSearchQuery(f.name, parsed)
              : matchesExcludesAndExtensions(f.name, parsed),
          );
        }
        nextCursor = page?.cursor ?? null;
        hasMore = Boolean(page?.has_more && page?.cursor);
        const sortedTypes = types ? [...types].sort().join(',') : '';
        const sortedExts = exts ? [...exts].sort().join(',') : '';
        indexKey = `search:${apiScope ?? 'all'}:${dirId ?? 0}:${usedApiQuery.trim()}:${sortedTypes}:${sortedExts}`;
        const clientFiltered = usedClientMatch || branch.phrases.length > 0 || parsed.excludes.length > 0;
        if (!hasMore) {
          totalCount = files.length;
          totalComplete = true;
        } else if (!clientFiltered && page?.total_count != null) {
          totalCount = page.total_count;
          totalComplete = Boolean(page.total_complete);
        }
      }

      if (sortBy === 'default' && files.length > 1) {
        files = [...files].sort(
          (a, b) => scoreSearchResult(b.name, parsed) - scoreSearchResult(a.name, parsed),
        );
      }

      if (reqSeq !== viewRequestSeq) return;
      set({
        items: files,
        searchApiQuery: usedApiQuery,
        searchClientMatch: usedClientMatch,
        hasMore,
        nextCursor,
        totalCount,
        totalCountComplete: totalComplete,
        totalCountKey: indexKey,
        loading: false,
      });
    } catch (e) {
      if (reqSeq !== viewRequestSeq) return;
      set({ loading: false, error: String(e) });
    }
  },

  refreshCurrent: async () => {
    const { view, breadcrumbs, trashBreadcrumbs, activeCategoryId, activeCategoryIds, searchQuery } =
      get();
    if (view === 'drive') {
      const cur = breadcrumbs[breadcrumbs.length - 1] ?? { id: 1, name: 'Mon Drive' };
      await get().openFolder(cur.id, undefined, true);
    } else if (view === 'search') {
      await get().runRemoteSearch(searchQuery);
    } else if (view === 'categories' && activeCategoryIds.length > 1) {
      await get().openCrossCategories(activeCategoryIds, true);
    } else if (view === 'trash' && (trashBreadcrumbs.at(-1)?.id ?? 0) > 0) {
      await get().openTrashFolder(trashBreadcrumbs.at(-1)!.id, undefined, true);
    } else if (view === 'storage') {
      return;
    } else {
      await get().openSpecialView(view, activeCategoryId, true);
    }
  },

  refreshAfterMutation: async (opts) => {
    if (opts?.fullReset) {
      memoryViewCache.clear();
      inflightPrefetches.clear();
      inflightSpecialPrefetches.clear();
    } else {
      const curDir = get().breadcrumbs.at(-1)?.id;
      const destId = opts?.invalidateFolderId;
      invalidateMemoryKeys(
        (k) =>
          !k.startsWith('folder:') ||
          (curDir != null && k.startsWith(`folder:${curDir}:`)) ||
          (destId != null && k.startsWith(`folder:${destId}:`)),
      );
    }
    await get().refreshCurrent();
  },

  optimisticRename: (fileId, newName) => {
    const patch = (list: FileItem[]) =>
      list.map((f) =>
        f.id === fileId ? { ...f, name: newName, sorted_name: newName.toLowerCase() } : f,
      );
    patchMemoryCacheFiles(patch);
    set((s) => ({ items: patch(s.items) }));
  },

  optimisticColor: (fileIds, color) => {
    const idSet = new Set(fileIds);
    const patch = (list: FileItem[]) =>
      list.map((f) => (idSet.has(f.id) ? { ...f, color } : f));
    patchMemoryCacheFiles(patch);
    set((s) => ({ items: patch(s.items) }));
  },

  optimisticFavorite: (fileIds, favorite) => {
    const idSet = new Set(fileIds);
    const patch = (list: FileItem[]) =>
      list.map((f) => (idSet.has(f.id) ? { ...f, is_favorite: favorite } : f));
    patchMemoryCacheFiles(patch);
    invalidateMemoryKeys((k) => k === 'favorites' || k.startsWith('favorites:'));
    set((s) => {
      const removing = s.view === 'favorites' && !favorite;
      const nextItems = removing ? s.items.filter((f) => !idSet.has(f.id)) : patch(s.items);
      const nextTotal =
        removing && s.totalCount != null ? Math.max(0, s.totalCount - fileIds.length) : s.totalCount;
      const nextFiltered =
        removing && s.filteredTotalCount != null
          ? Math.max(0, s.filteredTotalCount - fileIds.length)
          : s.filteredTotalCount;
      return {
        items: nextItems,
        totalCount: nextTotal,
        filteredTotalCount: nextFiltered,
        ...(removing && s.selectAllMode ? { selectAllMode: false, excludedIds: new Set<number>(), selectedIds: new Set<number>() } : {}),
      };
    });
  },

  optimisticCategory: (fileIds, categoryId, assign) => {
    const idSet = new Set(fileIds);
    const patch = (list: FileItem[]) =>
      list.map((f) => {
        if (!idSet.has(f.id)) return f;
        const nextCats = assign
          ? f.categories.some((c) => (c.category_id ?? c.id) === categoryId)
            ? f.categories
            : [...f.categories, { category_id: categoryId, id: categoryId }]
          : f.categories.filter((c) => (c.category_id ?? c.id) !== categoryId);
        return { ...f, categories: nextCats };
      });
    patchMemoryCacheFiles(patch);
    invalidateMemoryKeys((k) => k.startsWith('category:') || k.startsWith('categories-cross:'));
    set((s) => {
      const removing = s.view === 'categories' && !assign && s.activeCategoryIds.includes(categoryId);
      const nextItems = removing ? s.items.filter((f) => !idSet.has(f.id)) : patch(s.items);
      const nextTotal =
        removing && s.totalCount != null ? Math.max(0, s.totalCount - fileIds.length) : s.totalCount;
      const nextFiltered =
        removing && s.filteredTotalCount != null
          ? Math.max(0, s.filteredTotalCount - fileIds.length)
          : s.filteredTotalCount;
      return {
        items: nextItems,
        totalCount: nextTotal,
        filteredTotalCount: nextFiltered,
        ...(removing && s.selectAllMode ? { selectAllMode: false, excludedIds: new Set<number>(), selectedIds: new Set<number>() } : {}),
      };
    });
  },

  optimisticRemove: (fileIds, opts) => {
    const idSet = new Set(fileIds);
    const filterOut = (list: FileItem[]) => list.filter((f) => !idSet.has(f.id));
    patchMemoryCacheFiles(filterOut);
    invalidateMemoryKeys(
      (k) =>
        k === 'recents' ||
        k.startsWith('recents:') ||
        k === 'favorites' ||
        k.startsWith('favorites:') ||
        k === 'trash' ||
        k.startsWith('trash:') ||
        k.startsWith('trash-dir:') ||
        k.startsWith('category:') ||
        k.startsWith('categories-cross:') ||
        (opts?.invalidateDestId != null && k.startsWith(`folder:${opts.invalidateDestId}:`)),
    );
    set((s) => {
      const nextSel = new Set(s.selectedIds);
      const nextExcl = new Set(s.excludedIds);
      for (const id of fileIds) {
        nextSel.delete(id);
        nextExcl.delete(id);
      }
      const nextItems = filterOut(s.items);
      const nextTotal =
        s.totalCount != null ? Math.max(0, s.totalCount - fileIds.length) : null;
      const nextFiltered =
        s.filteredTotalCount != null ? Math.max(0, s.filteredTotalCount - fileIds.length) : null;
      return {
        items: nextItems,
        selectedIds: s.selectAllMode ? new Set<number>() : nextSel,
        selectAllMode: false,
        excludedIds: s.selectAllMode ? new Set<number>() : nextExcl,
        totalCount: nextTotal,
        filteredTotalCount: nextFiltered,
      };
    });
  },

  updateFileItem: (updated) => {
    const patch = (list: FileItem[]) =>
      list.map((f) => (f.id === updated.id ? { ...f, ...updated } : f));
    patchMemoryCacheFiles(patch);
    set((s) => ({
      items: patch(s.items),
      quickLookAdHoc:
        s.quickLookAdHoc?.id === updated.id ? { ...s.quickLookAdHoc, ...updated } : s.quickLookAdHoc,
    }));
  },

  applyCachedFolder: (dirId, files, expectedSort) => {
    const latest = get();
    const sortBy = expectedSort?.sortBy ?? latest.sortBy;
    const sortDir = expectedSort?.sortDir ?? latest.sortDir;
    cacheView(`folder:${dirId}:${sortBy}:${sortDir}`, {
      files,
      cursor: null,
      hasMore: false,
      totalCount: files.length,
      totalComplete: true,
    });
    if (
      latest.view === 'drive' &&
      latest.breadcrumbs.at(-1)?.id === dirId &&
      latest.sortBy === sortBy &&
      latest.sortDir === sortDir
    ) {
      set({
        items: files,
        hasMore: false,
        nextCursor: null,
        totalCount: files.length,
        totalCountComplete: true,
        loading: false,
        error: null,
      });
    }
  },

  applyCachedSpecialView: (key, page) => {
    const rawFiles = page.files ?? [];
    const files = key === 'recents' ? rawFiles.slice(0, 24) : rawFiles;
    const hasMore = Boolean(page.has_more && page.cursor);
    const totalCount =
      key === 'recents' ? null : (page.total_count ?? (!hasMore ? files.length : null));
    const totalComplete = key === 'recents' ? false : Boolean(page.total_complete ?? !hasMore);
    cacheView(key, {
      files,
      cursor: page.cursor ?? null,
      hasMore,
      totalCount,
      totalComplete,
    });
    const latest = get();
    if (latest.activeCategoryIds.length > 1) return;
    if (latest.view === 'trash' && latest.trashBreadcrumbs.length > 1) return;
    if (
      activeCacheKey(latest.view, latest.activeCategoryId) === key &&
      latest.sortBy === 'default' &&
      !isPaginated
    ) {
      set({
        items: files,
        hasMore,
        nextCursor: page.cursor ?? null,
        ...(totalCount != null ? { totalCount, totalCountComplete: totalComplete } : {}),
        loading: false,
        error: null,
      });
    }
  },

  applyViewTotal: (summary) => {
    const latest = get();
    if (latest.totalCountKey !== summary.key) return;
    set({
      totalCount: summary.total,
      totalCountComplete: summary.complete,
    });
    if (hasActiveClientFilter(get())) {
      void get().recomputeFilteredTotal();
    }
  },

  recomputeFilteredTotal: async () => {
    const s = get();
    if (!hasActiveClientFilter(s) || !s.hasMore || s.view === 'recents') {
      if (s.filteredTotalCount !== null) set({ filteredTotalCount: null });
      return;
    }
    const desc = buildViewIndexParams(s);
    if (!desc) return;
    const reqSeq = viewRequestSeq;
    const keySnapshot = desc.key;
    try {
      const all = await api.getViewAllItems(desc.params);
      if (reqSeq !== viewRequestSeq) return;
      const cur = get();
      if (cur.totalCountKey !== keySnapshot || !hasActiveClientFilter(cur)) return;
      const filtered = applyClientFilters(all, cur);
      set({
        filteredTotalCount: filtered.length,
        totalCount: cur.totalCount ?? all.length,
      });
    } catch {
      // keep loaded count fallback
    }
  },

  failTransfer: (id, error) =>
    set((s) => {
      const cur = s.transfers[id];
      return {
        transfers: {
          ...s.transfers,
          [id]: {
            id,
            name: cur?.name ?? 'Transfert',
            kind: cur?.kind ?? 'upload',
            loaded: cur?.loaded ?? 0,
            total: cur?.total ?? 0,
            status: 'failed',
            error,
          },
        },
      };
    }),

  setSort: async (field, dir) => {
    const nextDir =
      field === 'default'
        ? 'desc'
        : (dir ?? (get().sortBy === field && get().sortDir === 'desc' ? 'asc' : 'desc'));
    set({ sortBy: field, sortDir: nextDir });
    const { view, breadcrumbs, trashBreadcrumbs, activeCategoryId, activeCategoryIds } = get();
    if (view === 'drive') {
      const cur = breadcrumbs[breadcrumbs.length - 1] ?? { id: 1, name: 'Mon Drive' };
      await get().openFolder(cur.id, undefined, false);
    } else if (
      view === 'favorites' ||
      view === 'trash' ||
      (view === 'categories' && activeCategoryIds.length <= 1 && activeCategoryId != null)
    ) {
      // Native server-side sort supported by kDrive v3 for favorites, trash, and single category.
      if (view === 'trash' && (trashBreadcrumbs.at(-1)?.id ?? 0) > 0) {
        await get().openTrashFolder(trashBreadcrumbs.at(-1)!.id, undefined, true);
      } else {
        await get().openSpecialView(view, activeCategoryId, true);
      }
    } else if (view === 'search') {
      const { searchQuery } = get();
      if (searchQuery.trim()) {
        await get().runRemoteSearch(searchQuery);
      }
    } else if (field === 'default') {
      await get().refreshCurrent();
    } else {
      set((s) => ({ items: sortItems(s.items, field, nextDir) }));
    }
  },

  setFileTypeFilter: async (filter) => {
    const prevOrient = get().videoOrientationFilter;
    const nextOrient = filter !== 'all' && filter !== 'video' ? 'all' : prevOrient;
    set({
      fileTypeFilter: filter,
      videoOrientationFilter: nextOrient,
      filteredTotalCount: null,
      selectAllMode: false,
      excludedIds: new Set(),
    });
    const { view, searchQuery, activeCategoryIds } = get();
    if (view === 'search' && searchQuery.trim()) {
      await get().runRemoteSearch(searchQuery);
    } else if (view === 'categories' && activeCategoryIds.length > 1) {
      await get().openCrossCategories(activeCategoryIds, true);
    } else {
      void get().recomputeFilteredTotal();
    }
  },

  setVideoOrientationFilter: async (orientation) => {
    set((s) => ({
      videoOrientationFilter: orientation,
      fileTypeFilter:
        orientation !== 'all' && s.fileTypeFilter !== 'all' && s.fileTypeFilter !== 'video'
          ? 'video'
          : s.fileTypeFilter,
      filteredTotalCount: null,
      selectAllMode: false,
      excludedIds: new Set(),
    }));
    const { view, searchQuery, activeCategoryIds } = get();
    if (view === 'search' && searchQuery.trim()) {
      await get().runRemoteSearch(searchQuery);
    } else if (view === 'categories' && activeCategoryIds.length > 1) {
      await get().openCrossCategories(activeCategoryIds, true);
    }
    if (orientation !== 'all') {
      await get().resolveVisibleVideoOrientations();
    }
  },

  resetFilters: async () => {
    if (get().fileTypeFilter === 'all' && get().videoOrientationFilter === 'all') return;
    set({
      fileTypeFilter: 'all',
      videoOrientationFilter: 'all',
      filteredTotalCount: null,
      selectAllMode: false,
      excludedIds: new Set(),
    });
    const { view, searchQuery, activeCategoryIds } = get();
    if (view === 'search' && searchQuery.trim()) {
      await get().runRemoteSearch(searchQuery);
    } else if (view === 'categories' && activeCategoryIds.length > 1) {
      await get().openCrossCategories(activeCategoryIds, true);
    }
  },

  recordVideoOrientation: (fileId, width, height) => {
    if (width <= 0 || height <= 0) return;
    const ratio = width / height;
    const orient: VideoOrientation =
      ratio > 1.08 ? 'landscape' : ratio < 1 / 1.08 ? 'portrait' : 'square';
    if (get().videoOrientations[fileId] === orient) return;
    pendingOrientations.set(fileId, orient);
    if (pendingOrientations.size >= 24) {
      if (orientationFlushTimer != null) window.clearTimeout(orientationFlushTimer);
      flushPendingOrientations();
      return;
    }
    if (orientationFlushTimer == null) {
      orientationFlushTimer = window.setTimeout(flushPendingOrientations, 200);
    }
  },

  resolveVisibleVideoOrientations: async () => {
    const { items, videoOrientations, view, searchScope } = get();
    const missing = items
      .filter(
        (i) =>
          classifyFileFilterType(i) === 'video' &&
          !videoOrientations[i.id] &&
          !inFlightVideoOrientations.has(i.id),
      )
      .map((i) => i.id);
    if (missing.length === 0) return;
    for (const id of missing) inFlightVideoOrientations.add(id);
    try {
      const { searchOrigin } = get();
      const inTrash =
        view === 'trash' ||
        (view === 'search' &&
          (searchScope === 'trash' ||
            (searchScope === 'folder' && searchOrigin?.view === 'trash')));
      const resolved = await api.getVideoOrientations(missing, inTrash);
      if (resolved && Object.keys(resolved).length > 0) {
        set((s) => ({
          videoOrientations: { ...s.videoOrientations, ...resolved },
        }));
      }
    } catch {
      // ignore transient thumbnail errors
    } finally {
      for (const id of missing) inFlightVideoOrientations.delete(id);
    }
  },

  setViewMode: (viewMode) => set({ viewMode }),
  setVisibleColumns: (visibleColumns) =>
    set((s) => (s.visibleColumns === visibleColumns ? s : { visibleColumns })),
  requestRevealItem: (revealItemId) => set({ revealItemId }),
  clearRevealItem: () => set({ revealItemId: null }),
  setLocalFilter: (localFilter) => {
    set({ localFilter, filteredTotalCount: null, selectAllMode: false, excludedIds: new Set() });
    void get().recomputeFilteredTotal();
  },
  setSearchScope: (searchScope) => {
    set({ searchScope });
    const { view, searchQuery, localFilter } = get();
    const active = (view === 'search' ? searchQuery : localFilter).trim();
    if (active) {
      void get().runRemoteSearch(active);
    }
  },
  clearSearch: () => {
    const { view, searchOrigin, breadcrumbs, rootFolder } = get();
    if (view !== 'search') {
      set({ localFilter: '' });
      return;
    }
    set({
      localFilter: '',
      searchQuery: '',
      searchOrigin: null,
      searchDirectoryId: null,
      searchDirectoryName: null,
    });
    if (searchOrigin?.view === 'storage') {
      get().openStorageView();
    } else if (
      searchOrigin?.view === 'categories' &&
      searchOrigin.activeCategoryIds.length > 1
    ) {
      void get().openCrossCategories(searchOrigin.activeCategoryIds);
    } else if (
      searchOrigin &&
      searchOrigin.view !== 'drive'
    ) {
      void get().openSpecialView(searchOrigin.view, searchOrigin.activeCategoryId);
    } else {
      const cur = breadcrumbs[breadcrumbs.length - 1] ?? rootFolder;
      void get().openFolder(cur.id, cur.name);
    }
  },
  setApiError: (apiError) => set({ apiError }),
  clearApiError: () => set({ apiError: null }),
  selectOnly: (id) =>
    set({ selectedIds: new Set([id]), selectAllMode: false, excludedIds: new Set(), focusedId: id }),
  toggleSelect: (id) =>
    set((s) => {
      if (s.selectAllMode) {
        const nextExcl = new Set(s.excludedIds);
        const nextSel = new Set(s.selectedIds);
        if (nextExcl.has(id)) {
          nextExcl.delete(id);
          nextSel.add(id);
        } else {
          nextExcl.add(id);
          nextSel.delete(id);
        }
        return { excludedIds: nextExcl, selectedIds: nextSel, focusedId: id };
      }
      const next = new Set(s.selectedIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { selectedIds: next, focusedId: id };
    }),
  selectRange: (targetId, orderedIds) =>
    set((s) => {
      const anchor = s.focusedId ?? Array.from(s.selectedIds).at(-1) ?? targetId;
      const aIdx = orderedIds.indexOf(anchor);
      const bIdx = orderedIds.indexOf(targetId);
      if (aIdx < 0 || bIdx < 0) {
        return {
          selectedIds: new Set([targetId]),
          selectAllMode: false,
          excludedIds: new Set(),
          focusedId: targetId,
        };
      }
      const [lo, hi] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
      const next = new Set(s.selectedIds);
      const nextExcl = new Set(s.excludedIds);
      for (let i = lo; i <= hi; i += 1) {
        next.add(orderedIds[i]);
        nextExcl.delete(orderedIds[i]);
      }
      return { selectedIds: next, excludedIds: nextExcl, focusedId: targetId };
    }),
  setSelection: (ids) =>
    set({
      selectedIds: new Set(ids),
      selectAllMode: false,
      excludedIds: new Set(),
      focusedId: ids[ids.length - 1] ?? null,
    }),
  selectAll: (visibleItems) =>
    set((s) => {
      const ids = visibleItems.map((i) => i.id);
      const canVirtualize =
        s.view !== 'recents' &&
        (s.hasMore || (s.totalCount != null && s.totalCount > s.items.length));
      if (!canVirtualize) {
        return {
          selectedIds: new Set(ids),
          selectAllMode: false,
          excludedIds: new Set(),
          focusedId: ids[ids.length - 1] ?? null,
        };
      }
      return {
        selectedIds: new Set(ids),
        selectAllMode: true,
        excludedIds: new Set(),
        focusedId: ids[ids.length - 1] ?? null,
      };
    }),
  clearSelection: () => set({ selectedIds: new Set(), selectAllMode: false, excludedIds: new Set() }),
  resolveSelectedItems: async (visibleItems) => {
    const s = get();
    if (!s.selectAllMode) {
      return s.items.filter((i) => s.selectedIds.has(i.id));
    }
    if (!s.hasMore || s.view === 'recents') {
      return visibleItems.filter((i) => !s.excludedIds.has(i.id));
    }
    const desc = buildViewIndexParams(s);
    if (!desc) {
      return visibleItems.filter((i) => !s.excludedIds.has(i.id));
    }
    set({ resolvingSelection: true });
    try {
      const all = await api.getViewAllItems(desc.params);
      const latest = get();
      const filtered = applyClientFilters(all, latest);
      const out = filtered.filter((i) => !latest.excludedIds.has(i.id));
      if (latest.totalCountKey === desc.key) {
        set({
          totalCount: all.length,
          totalCountComplete: true,
          filteredTotalCount: hasActiveClientFilter(latest) ? filtered.length : null,
        });
      }
      return out;
    } finally {
      set({ resolvingSelection: false });
    }
  },
  setFocusedId: (focusedId) => set({ focusedId }),
  openQuickLook: (quickLookId) => set({ quickLookId, quickLookAdHoc: null }),

  openRandomMedia: async () => {
    const {
      view,
      breadcrumbs,
      rootFolder,
      activeCategoryId,
      searchQuery,
      pickingRandom,
      items,
      hasMore,
      quickLookId,
    } = get();
    if (pickingRandom) return;
    if (view === 'categories' && activeCategoryId == null) return;

    if (!hasMore && items.length > 0) {
      const media = items.filter((i) => {
        const t = classifyFileFilterType(i);
        return t === 'image' || t === 'video';
      });
      const basePool = media.length > 0 ? media : items.filter((i) => i.type !== 'dir');
      if (basePool.length > 0) {
        const pool =
          basePool.length > 1 && quickLookId != null
            ? basePool.filter((i) => i.id !== quickLookId)
            : basePool;
        const picked = pool[Math.floor(Math.random() * pool.length)];
        set({ quickLookId: picked.id, quickLookAdHoc: picked });
        return;
      }
    }

    const reqSeq = viewRequestSeq;
    set({ pickingRandom: true });
    try {
      const apiView = view === 'categories' ? 'category' : view;
      const dirId = view === 'drive' ? (breadcrumbs.at(-1)?.id ?? rootFolder.id) : null;
      const picked = await api.pickRandomMedia(
        apiView,
        dirId,
        activeCategoryId,
        view === 'search' ? searchQuery : null,
        view === 'search' && get().searchScope !== 'all' ? get().searchScope : null,
      );
      if (picked && reqSeq === viewRequestSeq) {
        set({ quickLookId: picked.id, quickLookAdHoc: picked });
      }
    } catch {
      // ignore if folder has no media
    } finally {
      set({ pickingRandom: false });
    }
  },

  startOptimisticTransfer: (id, name, kind, opts) =>
    set((s) => {
      const now = Date.now();
      if (opts?.localPaths?.length) {
        batchUploadPaths.set(id, opts.localPaths);
      }
      return {
        transfers: {
          ...s.transfers,
          [id]: {
            id,
            name,
            kind,
            loaded: 0,
            total: 0,
            status: 'running',
            localPaths: opts?.localPaths,
            fileId: opts?.fileId,
            inTrash: opts?.inTrash,
            startedAt: now,
            lastProgressAt: now,
            lastLoaded: 0,
            speedBps: 0,
          },
        },
      };
    }),

  handleTransferEvent: (ev) =>
    set((s) => {
      const next = { ...s.transfers };
      const now = Date.now();
      const baseId = ev.data.id.includes('#') ? ev.data.id.split('#')[0] : ev.data.id;
      if (ev.event === 'Started') {
        if (baseId !== ev.data.id) {
          delete next[baseId];
        }
        const prev = next[ev.data.id];
        next[ev.data.id] = {
          id: ev.data.id,
          name: ev.data.name,
          kind: ev.data.kind,
          loaded: 0,
          total: ev.data.total,
          status: 'running',
          localPath: ev.data.local_path ?? prev?.localPath,
          localPaths: prev?.localPaths ?? batchUploadPaths.get(baseId),
          fileId: prev?.fileId,
          inTrash: prev?.inTrash,
          startedAt: now,
          lastProgressAt: now,
          lastLoaded: 0,
          speedBps: prev?.speedBps ?? 0,
        };
      } else if (ev.event === 'Progress') {
        const prev = next[ev.data.id];
        const prevLoaded = prev?.lastLoaded ?? prev?.loaded ?? 0;
        const prevTime = prev?.lastProgressAt ?? prev?.startedAt ?? now;
        const dtSec = (now - prevTime) / 1000;
        const deltaBytes = ev.data.loaded - prevLoaded;
        let speedBps = prev?.speedBps ?? 0;
        if (dtSec >= 0.2 && deltaBytes > 0) {
          const instant = deltaBytes / dtSec;
          speedBps = speedBps > 0 ? speedBps * 0.7 + instant * 0.3 : instant;
        } else if (prev?.startedAt && ev.data.loaded > 0 && speedBps === 0) {
          const totalSec = Math.max(0.15, (now - prev.startedAt) / 1000);
          speedBps = ev.data.loaded / totalSec;
        }
        next[ev.data.id] = {
          id: ev.data.id,
          name: ev.data.name,
          kind: ev.data.kind,
          loaded: ev.data.loaded,
          total: ev.data.total,
          status: 'running',
          localPath: prev?.localPath,
          localPaths: prev?.localPaths,
          fileId: prev?.fileId,
          inTrash: prev?.inTrash,
          startedAt: prev?.startedAt ?? now,
          lastProgressAt: dtSec >= 0.2 ? now : prevTime,
          lastLoaded: dtSec >= 0.2 ? ev.data.loaded : prevLoaded,
          speedBps,
        };
      } else if (ev.event === 'Completed') {
        const cur = next[ev.data.id];
        if (cur) {
          next[ev.data.id] = {
            ...cur,
            loaded: cur.total || cur.loaded,
            status: 'completed',
          };
        }
      } else if (ev.event === 'Failed') {
        const cur = next[ev.data.id];
        next[ev.data.id] = {
          ...cur,
          id: ev.data.id,
          name: cur?.name ?? 'Transfert',
          kind: cur?.kind ?? 'upload',
          loaded: cur?.loaded ?? 0,
          total: cur?.total ?? 0,
          status: 'failed',
          error: ev.data.error,
        };
      } else if (ev.event === 'Cancelled') {
        const cur = next[ev.data.id];
        if (cur) next[ev.data.id] = { ...cur, status: 'cancelled' };
      }
      if (ev.event === 'Completed' || ev.event === 'Failed' || ev.event === 'Cancelled') {
        const hasRunningInBatch = Object.values(next).some(
          (t) =>
            t.status === 'running' &&
            (t.id === baseId || t.id.startsWith(`${baseId}#`)),
        );
        if (!hasRunningInBatch) batchUploadPaths.delete(baseId);
      }
      return { transfers: next };
    }),

  dismissTransfer: (id) =>
    set((s) => {
      const next = { ...s.transfers };
      delete next[id];
      const baseId = id.includes('#') ? id.split('#')[0] : id;
      const hasRemaining = Object.keys(next).some(
        (k) => k === baseId || k.startsWith(`${baseId}#`),
      );
      if (!hasRemaining) batchUploadPaths.delete(baseId);
      return { transfers: next };
    }),
}));
