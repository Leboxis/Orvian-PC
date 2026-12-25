import { create } from 'zustand';
import {
  matchesExcludesAndExtensions,
  matchesSearchQuery,
  parseSearchQuery,
  scoreSearchResult,
  type ParsedSearchQuery,
} from '../lib/searchQuery';
import {
  api,
  type FileItem,
  type PagedFiles,
  type VideoMeta,
  type ViewAllItemsResult,
} from '../lib/tauri';
import {
  activeCacheKey,
  cacheView,
  clearMemoryCache,
  DEFAULT_ROOT_STORAGE_KEY,
  FAVORITES_INITIAL_LIMIT,
  FAVORITES_MORE_LIMIT,
  getCacheGeneration,
  inflightPrefetches,
  inflightSpecialPrefetches,
  invalidateMemoryKeys,
  memoryViewCache,
  patchMemoryCacheFiles,
  runSessionResetHooks,
  sortItems,
  specialCacheKey,
  VIEW_CACHE_TTL_MS,
} from './driveCache';
import {
  apiTypesForFilter,
  classifyFileFilterType,
  classifyVideoQuality,
  FAVORITES_ROOT_CRUMB_ID,
  type ActiveTransfer,
  type ApiErrorToast,
  type BreadcrumbNode,
  type DriveState,
  type FileTypeFilter,
  type FolderOrigin,
  type NavView,
  type SearchOrigin,
  type SearchScope,
  type SortField,
  type UndoEntry,
  type VideoOrientation,
  type VideoOrientationFilter,
  type VideoQualityFilter,
} from './driveTypes';

export {
  classifyFileFilterType,
  classifyVideoQuality,
  FAVORITES_ROOT_CRUMB_ID,
  type ActiveTransfer,
  type ApiErrorToast,
  type BreadcrumbNode,
  type FileTypeFilter,
  type FolderOrigin,
  type NavView,
  type SearchOrigin,
  type SearchScope,
  type SortField,
  type UndoEntry,
  type VideoOrientation,
  type VideoOrientationFilter,
  type VideoQualityFilter,
};

interface SearchBranchCursor {
  query: string;
  cursor: string | null;
  hasMore: boolean;
  extensions: string[] | null;
}

function encodeSearchBranchCursors(branches: SearchBranchCursor[]): string | null {
  return branches.some((branch) => Boolean(branch.hasMore && branch.cursor))
    ? JSON.stringify(branches)
    : null;
}

function decodeSearchBranchCursors(raw: string): SearchBranchCursor[] | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return null;
    const branches: SearchBranchCursor[] = [];
    for (const entry of value) {
      if (typeof entry !== 'object' || entry === null) return null;
      const candidate = entry as Record<string, unknown>;
      const query = candidate.query;
      const cursor = candidate.cursor;
      const hasMore = candidate.hasMore;
      const rawExts = candidate.extensions;
      if (
        typeof query !== 'string' ||
        (typeof cursor !== 'string' && cursor !== null) ||
        typeof hasMore !== 'boolean'
      ) {
        return null;
      }
      const extensions =
        Array.isArray(rawExts) && rawExts.every((e) => typeof e === 'string')
          ? rawExts
          : null;
      branches.push({ query, cursor, hasMore, extensions });
    }
    return branches;
  } catch {
    return null;
  }
}

function unwrapViewAllItems(res: ViewAllItemsResult | FileItem[]): {
  items: FileItem[];
  complete: boolean;
} {
  if (Array.isArray(res)) {
    return { items: res, complete: false };
  }
  return { items: res?.items ?? [], complete: Boolean(res?.complete) };
}

function needsStrictSearchMatch(parsed: ParsedSearchQuery, searchClientMatch: boolean): boolean {
  return (
    searchClientMatch ||
    parsed.branches.length > 1 ||
    parsed.branches.some((b) => b.phrases.length > 0)
  );
}

function isLocalOnlySort(
  view: NavView,
  sortBy: SortField,
  activeCategoryIds: number[],
): boolean {
  if (view === 'search' && sortBy !== 'default' && sortBy !== 'last_modified_at') {
    return true;
  }
  if (view === 'categories' && activeCategoryIds.length > 1 && sortBy !== 'default') {
    return true;
  }
  return false;
}

function searchSortParams(sortBy: SortField, sortDir: 'asc' | 'desc'): [string | null, string | null] {
  return sortBy === 'last_modified_at' ? [sortBy, sortDir] : [null, null];
}

function resolveSearchApiScopeAndDir(s: DriveState): {
  apiScope: string | null;
  dirId: number | null;
} {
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
  return { apiScope, dirId };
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
      const types = apiTypesForFilter(s.fileTypeFilter, s.videoOrientationFilter, s.videoQualityFilter);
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
    const { apiScope, dirId } = resolveSearchApiScopeAndDir(s);
    const types = apiTypesForFilter(s.fileTypeFilter, s.videoOrientationFilter, s.videoQualityFilter);
    const branchExts = parsed.branches[0]?.extensions ?? [];
    const exts = branchExts.length > 0 ? branchExts : null;
    const defaultApiQuery = parsed.branches[0]?.apiQuery ?? '';
    const q = (s.searchApiQuery.length > 0 ? s.searchApiQuery : defaultApiQuery).trim();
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

function buildMultiBranchViewIndexParams(
  s: DriveState,
): Parameters<typeof api.getViewAllItems>[0][] | null {
  if (s.view !== 'search' || !s.searchQuery.trim()) return null;
  const parsed = parseSearchQuery(s.searchQuery);
  if (parsed.branches.length <= 1) return null;
  const { apiScope, dirId } = resolveSearchApiScopeAndDir(s);
  const types = apiTypesForFilter(s.fileTypeFilter, s.videoOrientationFilter, s.videoQualityFilter);
  const decodedCursors = s.nextCursor ? decodeSearchBranchCursors(s.nextCursor) : null;
  return parsed.branches.map((branch, idx) => {
    const cursorEntry = decodedCursors && decodedCursors.length === parsed.branches.length
      ? decodedCursors[idx]
      : null;
    const query = (cursorEntry ? cursorEntry.query : branch.apiQuery).trim();
    const branchExts = cursorEntry?.extensions ?? (branch.extensions.length > 0 ? branch.extensions : null);
    return {
      view: 'search',
      dirId,
      query,
      searchScope: apiScope,
      types,
      extensions: branchExts,
    };
  });
}

async function fetchViewAllItemsForState(
  s: DriveState,
): Promise<{ items: FileItem[]; complete: boolean; key: string | null } | null> {
  const singleDesc = buildViewIndexParams(s);
  if (singleDesc) {
    const res = unwrapViewAllItems(await api.getViewAllItems(singleDesc.params));
    return { ...res, key: singleDesc.key };
  }
  const multiParams = buildMultiBranchViewIndexParams(s);
  if (!multiParams) return null;
  const results = await Promise.all(
    multiParams.map((params) => api.getViewAllItems(params).then(unwrapViewAllItems)),
  );
  const seen = new Set<number>();
  const merged: FileItem[] = [];
  for (const r of results) {
    for (const item of r.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }
  }
  const complete = results.every((r) => r.complete);
  return { items: merged, complete, key: null };
}

async function resolveGlobalLocalSort(reqSeq: number): Promise<void> {
  const s = useDriveStore.getState();
  if (!s.hasMore || !isLocalOnlySort(s.view, s.sortBy, s.activeCategoryIds)) return;
  try {
    const res = await fetchViewAllItemsForState(s);
    if (!res || reqSeq !== viewRequestSeq) return;
    const latest = useDriveStore.getState();
    if (!isLocalOnlySort(latest.view, latest.sortBy, latest.activeCategoryIds)) return;
    if (res.key !== null && latest.totalCountKey !== res.key) return;
    if (res.items.length === 0) return;
    const baseItems = applySearchQueryFilter(res.items, latest);
    const filtered = applyClientFilters(res.items, latest);
    if (!res.complete) {
      useDriveStore.setState({
        totalCount: res.key === null ? baseItems.length : res.items.length,
        totalCountComplete: false,
        filteredTotalCount: hasActiveClientFilter(latest) ? filtered.length : null,
      });
      return;
    }
    const sorted = sortItems(baseItems, latest.sortBy, latest.sortDir);
    viewRequestSeq += 1;
    useDriveStore.setState({
      items: sorted,
      totalCount: res.key === null ? baseItems.length : res.items.length,
      totalCountComplete: true,
      filteredTotalCount: hasActiveClientFilter(latest) ? filtered.length : null,
      loadingMore: false,
      hasMore: false,
      nextCursor: null,
    });
  } catch {
    // Keep local sort fallback on loaded items.
  }
}

function applySearchQueryFilter(list: FileItem[], s: DriveState): FileItem[] {
  if (s.view !== 'search' || !s.searchQuery.trim()) return list;
  const parsed = parseSearchQuery(s.searchQuery);
  const strict = needsStrictSearchMatch(parsed, s.searchClientMatch);
  return list.filter((f) =>
    strict ? matchesSearchQuery(f.name, parsed) : matchesExcludesAndExtensions(f.name, parsed),
  );
}

function applyClientFilters(list: FileItem[], s: DriveState): FileItem[] {
  const out = applySearchQueryFilter(list, s);
  const parsedLocal =
    s.view !== 'search' && s.localFilter.trim() ? parseSearchQuery(s.localFilter) : null;
  const hasType = s.fileTypeFilter !== 'all';
  const hasOrient = s.videoOrientationFilter !== 'all';
  const hasQuality = s.videoQualityFilter !== 'all';
  if (!parsedLocal && !hasType && !hasOrient && !hasQuality) return out;
  return out.filter((item) => {
    if (parsedLocal && !matchesSearchQuery(item.name, parsedLocal)) return false;
    const itemType = classifyFileFilterType(item);
    if (hasOrient) {
      if (itemType !== 'video') return false;
      if (s.videoOrientations[item.id] !== s.videoOrientationFilter) return false;
    }
    if (hasQuality) {
      if (itemType !== 'video') return false;
      if (classifyVideoQuality(s.videoMeta[item.id]) !== s.videoQualityFilter) return false;
    }
    if (hasType && itemType !== s.fileTypeFilter) return false;
    return true;
  });
}

function hasActiveClientFilter(s: DriveState): boolean {
  return (
    s.fileTypeFilter !== 'all' ||
    s.videoOrientationFilter !== 'all' ||
    s.videoQualityFilter !== 'all' ||
    (s.view !== 'search' && s.localFilter.trim().length > 0)
  );
}

let filteredTotalRecomputeTimer: number | null = null;

function scheduleFilteredTotalRecompute() {
  if (filteredTotalRecomputeTimer != null) return;
  filteredTotalRecomputeTimer = window.setTimeout(() => {
    filteredTotalRecomputeTimer = null;
    void useDriveStore.getState().recomputeFilteredTotal();
  }, 200);
}

let undoToastTimer: number | null = null;
const pendingOrientations = new Map<number, VideoOrientation>();
let orientationFlushTimer: number | null = null;
const pendingVideoMeta = new Map<number, VideoMeta>();
let videoMetaFlushTimer: number | null = null;

function flushPendingOrientations() {
  orientationFlushTimer = null;
  if (pendingOrientations.size === 0) return;
  const batch = Object.fromEntries(pendingOrientations);
  pendingOrientations.clear();
  useDriveStore.setState((s) => ({
    videoOrientations: { ...s.videoOrientations, ...batch },
  }));
  scheduleFilteredTotalRecompute();
}

function flushPendingVideoMeta() {
  videoMetaFlushTimer = null;
  if (pendingVideoMeta.size === 0) return;
  const batch = Object.fromEntries(pendingVideoMeta);
  pendingVideoMeta.clear();
  useDriveStore.setState((s) => ({
    videoMeta: { ...s.videoMeta, ...batch },
  }));
  scheduleFilteredTotalRecompute();
}

const batchUploadPaths = new Map<string, string[]>();
const inFlightVideoOrientations = new Set<number>();
let viewRequestSeq = 0;
let sessionGeneration = 0;
let isPaginated = false;

export function getIsPaginated(): boolean {
  return isPaginated;
}

export function setIsPaginated(value: boolean): void {
  isPaginated = value;
}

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
  videoQualityFilter: 'all',
  videoOrientations: {},
  videoMeta: {},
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
    sessionGeneration += 1;
    isPaginated = false;
    clearMemoryCache();
    batchUploadPaths.clear();
    pendingOrientations.clear();
    pendingVideoMeta.clear();
    inFlightVideoOrientations.clear();
    runSessionResetHooks();
    if (undoToastTimer != null) {
      window.clearTimeout(undoToastTimer);
      undoToastTimer = null;
    }
    if (orientationFlushTimer != null) {
      window.clearTimeout(orientationFlushTimer);
      orientationFlushTimer = null;
    }
    if (videoMetaFlushTimer != null) {
      window.clearTimeout(videoMetaFlushTimer);
      videoMetaFlushTimer = null;
    }
    if (filteredTotalRecomputeTimer != null) {
      window.clearTimeout(filteredTotalRecomputeTimer);
      filteredTotalRecomputeTimer = null;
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
      fileTypeFilter: 'all',
      videoOrientationFilter: 'all',
      videoQualityFilter: 'all',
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
      videoOrientations: {},
      videoMeta: {},
      transfers: {},
      apiError: null,
    });
  },

  invalidatePendingRequests: () => {
    viewRequestSeq += 1;
    isPaginated = false;
  },

  setSessionData: (profile, driveInfo) => {
    // Token onboarding also handles token replacement after an auth-required
    // event. Reset all account-scoped memory before exposing the new session.
    get().setAuthenticated(false);
    set({ authenticated: true, authChecked: true, profile, driveInfo });
  },

  bootstrap: async () => {
    const startSeq = viewRequestSeq;
    try {
      const status = await api.authStatus();
      if (startSeq !== viewRequestSeq) return;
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
      if (startSeq !== viewRequestSeq) return;
      set({
        authenticated: true,
        authChecked: true,
        loading: true,
        profile,
        driveInfo,
        categories: categories ?? [],
        trashCount: trashCount?.count ?? 0,
      });
      await get().resolveDefaultRoot();
    } catch (err) {
      if (startSeq !== viewRequestSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      const isAuthErr = /authentication required|unauthorized|\b401\b/i.test(msg);
      if (isAuthErr) {
        set({ authenticated: false, authChecked: true });
      } else {
        set({
          authenticated: true,
          authChecked: true,
          loading: false,
          apiError: {
            message: `Impossible de joindre kDrive : ${msg}`,
            retry: () => void get().bootstrap(),
          },
        });
      }
    }
  },

  resolveDefaultRoot: async () => {
    const startSeq = viewRequestSeq;
    const { sortBy, sortDir } = get();
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DEFAULT_ROOT_STORAGE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw) as { id?: number; name?: string };
        if (typeof parsed?.id === 'number' && typeof parsed?.name === 'string' && parsed.name) {
          const cachedRoot = { id: parsed.id, name: parsed.name };
          set({ rootFolder: cachedRoot, breadcrumbs: [cachedRoot] });
          await get().openFolder(cachedRoot.id, cachedRoot.name, false);
          if (!get().authenticated) return;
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
    const probeSeq = viewRequestSeq;
    try {
      const rootPage = await api.listFolder(1, sortBy, sortDir, false);
      if (!get().authenticated || viewRequestSeq !== probeSeq) return;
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
        if (!get().authenticated) return;
        get().prefetchCommonViews();
        return;
      }
    } catch {
      // fallback to virtual root 1
    }
    if (!get().authenticated || (viewRequestSeq !== probeSeq && viewRequestSeq !== startSeq)) return;
    const fallback = { id: 1, name: 'Mon Drive' };
    set({ rootFolder: fallback, breadcrumbs: [fallback] });
    await get().openFolder(1, 'Mon Drive', false);
    if (get().authenticated) get().prefetchCommonViews();
  },

  prefetchFolder: (dirId) => {
    if (!get().authenticated) return;
    const { sortBy, sortDir } = get();
    const key = `folder:${dirId}:${sortBy}:${sortDir}`;
    if (memoryViewCache.has(key) || inflightPrefetches.has(key)) return;
    const cacheGen = getCacheGeneration();
    inflightPrefetches.add(key);
    void api
      .listFolder(dirId, sortBy, sortDir, false)
      .then((page) => {
        if (!get().authenticated || cacheGen !== getCacheGeneration()) return;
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
    if (!get().authenticated) return;
    const prefetchSpecial = (key: string, apiView: string, limit: number | null) => {
      if (memoryViewCache.has(key) || inflightSpecialPrefetches.has(key)) return;
      const cacheGen = getCacheGeneration();
      const promise = api
        .listSpecialView(apiView, null, null, limit, false)
        .then((page) => {
          if (!get().authenticated || cacheGen !== getCacheGeneration()) return null;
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
    viewRequestSeq += 1;
    isPaginated = false;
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
    const cacheGen = getCacheGeneration();
    try {
      const page = await api.listFolder(dirId, sortBy, sortDir, forceRefresh);
      if (reqSeq !== viewRequestSeq) return;
      const files = page?.files ?? [];
      const hasMore = Boolean(page?.has_more && page?.cursor);
      const totalCount = page?.total_count ?? (!hasMore ? files.length : null);
      const totalComplete = page?.total_complete ?? !hasMore;
      if (get().authenticated && cacheGen === getCacheGeneration()) {
        cacheView(cacheKey, {
          files,
          cursor: page?.cursor ?? null,
          hasMore,
          totalCount,
          totalComplete,
        });
      }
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
      const gen = sessionGeneration;
      const cats = await api.listCategories().catch(() => get().categories);
      if (gen !== sessionGeneration) return;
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
    const cacheGen = getCacheGeneration();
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
      if (reqSeq !== viewRequestSeq) return;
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
      if (get().authenticated && cacheGen === getCacheGeneration()) {
        cacheView(cacheKey, { files, cursor: nextCursor, hasMore, totalCount, totalComplete });
      }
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
    const { fileTypeFilter, videoOrientationFilter, videoQualityFilter, sortBy, sortDir } = get();
    const cacheKey = `categories-cross:${unique.join('&')}:${sortBy}:${sortDir}:${fileTypeFilter}:${videoOrientationFilter}:${videoQualityFilter}`;
    const cached = !forceRefresh ? memoryViewCache.get(cacheKey) : undefined;
    const isFresh = Boolean(cached && Date.now() - cached.fetchedAt < VIEW_CACHE_TTL_MS);
    const typesForKey = apiTypesForFilter(fileTypeFilter, videoOrientationFilter, videoQualityFilter);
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
    const cacheGen = getCacheGeneration();
    try {
      const types = apiTypesForFilter(fileTypeFilter, videoOrientationFilter, videoQualityFilter);
      const page = await api.listCrossCategoryFiles(unique, null, 1000, types);
      if (reqSeq !== viewRequestSeq) return;
      const files = sortItems(page?.files ?? [], sortBy, sortDir);
      const hasMore = Boolean(page?.has_more && page?.cursor);
      const nextCursor = page?.cursor ?? null;
      const totalCount = page?.total_count ?? (!hasMore ? files.length : null);
      const totalComplete = Boolean(page?.total_complete ?? !hasMore);
      if (get().authenticated && cacheGen === getCacheGeneration()) {
        cacheView(cacheKey, { files, cursor: nextCursor, hasMore, totalCount, totalComplete });
      }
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
        if (hasMore && isLocalOnlySort(latest.view, latest.sortBy, latest.activeCategoryIds)) {
          void resolveGlobalLocalSort(reqSeq);
        }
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
    const cacheGen = getCacheGeneration();
    try {
      const page = await api.listTrashFolder(
        dirId,
        null,
        1000,
        sortBy !== 'default' ? sortBy : null,
        sortBy !== 'default' ? sortDir : null,
      );
      if (reqSeq !== viewRequestSeq) return;
      const files = page?.files ?? [];
      const hasMore = Boolean(page?.has_more && page?.cursor);
      const nextCursor = page?.cursor ?? null;
      const totalCount = page?.total_count ?? (!hasMore ? files.length : null);
      const totalComplete = Boolean(page?.total_complete ?? !hasMore);
      if (get().authenticated && cacheGen === getCacheGeneration()) {
        cacheView(cacheKey, { files, cursor: nextCursor, hasMore, totalCount, totalComplete });
      }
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
    const gen = sessionGeneration;
    const prevTrashCount = get().trashCount;
    try {
      const res = await api.getTrashCount();
      if (gen !== sessionGeneration) return;
      if (res && typeof res.count === 'number') {
        // Avoid restoring a stale non-zero count right after emptyTrash() resolved.
        if (get().trashCount !== prevTrashCount && get().trashCount === 0 && res.count > 0) return;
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
      breadcrumbs,
      rootFolder,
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
    if (loading || loadingMore || !hasMore || !nextCursor) return;
    set({ loadingMore: true, error: null });
    try {
      const { fileTypeFilter, videoOrientationFilter, videoQualityFilter } = get();
      const types = apiTypesForFilter(fileTypeFilter, videoOrientationFilter, videoQualityFilter);
      const ob = sortBy !== 'default' ? sortBy : null;
      const od = sortBy !== 'default' ? sortDir : null;
      let page: PagedFiles | null = null;
      if (view === 'drive') {
        const curDirId = breadcrumbs.at(-1)?.id ?? rootFolder.id;
        page = await api.listFolderPage(curDirId, nextCursor, sortBy, sortDir, 1000);
      } else if (view === 'recents') {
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
        const singleBranchExts = parsed.branches[0]?.extensions ?? [];
        const exts = singleBranchExts.length > 0 ? singleBranchExts : null;
        const [searchOb, searchOd] = searchSortParams(sortBy, sortDir);
        if (parsed.branches.length > 1) {
          const branchCursors = decodeSearchBranchCursors(nextCursor);
          if (!branchCursors || branchCursors.length !== parsed.branches.length) {
            if (reqSeq !== viewRequestSeq) return;
            set({ loadingMore: false, error: 'Curseur de recherche OU invalide.' });
            return;
          }
          const branchFiles: FileItem[] = [];
          let branchProgress = false;
          for (let idx = 0; idx < branchCursors.length; idx += 1) {
            const branch = branchCursors[idx];
            if (!branch.hasMore || !branch.cursor) continue;
            const prevCursor = branch.cursor;
            const parsedExts = parsed.branches[idx]?.extensions ?? [];
            const branchExts =
              branch.extensions ?? (parsedExts.length > 0 ? parsedExts : null);
            const branchPage = await api.searchFiles(
              branch.query,
              apiScope,
              branch.cursor,
              100,
              types,
              searchOb,
              searchOd,
              dirId,
              branchExts,
            );
            const returned = branchPage?.files ?? [];
            branchFiles.push(...returned);
            const nextBranchCursor = branchPage?.cursor ?? null;
            const nextBranchHasMore = Boolean(branchPage?.has_more && nextBranchCursor);
            if (returned.length > 0 || (nextBranchHasMore && nextBranchCursor !== prevCursor)) {
              branchProgress = true;
            }
            branch.cursor = nextBranchCursor;
            branch.hasMore = nextBranchHasMore && (returned.length > 0 || nextBranchCursor !== prevCursor);
            branch.extensions = branchExts;
          }
          const encodedCursors = branchProgress ? encodeSearchBranchCursors(branchCursors) : null;
          page = {
            files: branchFiles,
            cursor: encodedCursors,
            has_more: encodedCursors !== null,
            total_count: null,
            total_complete: encodedCursors === null,
          };
        } else {
          page = await api.searchFiles(
            searchApiQuery,
            apiScope,
            nextCursor,
            100,
            types,
            searchOb,
            searchOd,
            dirId,
            exts,
          );
        }
      }
      if (reqSeq !== viewRequestSeq) return;
      if (!page) {
        set({ loadingMore: false });
        return;
      }
      const currentState = get();
      const currentItems = currentState.items;
      const curSortBy = currentState.sortBy;
      const curSortDir = currentState.sortDir;
      const existingIds = new Set(currentItems.map((i) => i.id));
      const freshIds = new Set<number>();
      let rawFresh = (page.files ?? []).filter((f) => {
        if (existingIds.has(f.id) || freshIds.has(f.id)) return false;
        freshIds.add(f.id);
        return true;
      });
      if (view === 'search' && searchQuery.trim()) {
        const parsed = parseSearchQuery(searchQuery);
        const strictMatch = needsStrictSearchMatch(parsed, currentState.searchClientMatch);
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
        view === 'search' && curSortBy === 'default'
          ? (() => {
              const parsed = parseSearchQuery(searchQuery);
              return [...combined].sort(
                (a, b) => scoreSearchResult(b.name, parsed) - scoreSearchResult(a.name, parsed),
              );
            })()
          : sortItems(combined, curSortBy, curSortDir);
      const isMultiBranchSearch =
        view === 'search' &&
        searchQuery.trim().length > 0 &&
        parseSearchQuery(searchQuery).branches.length > 1;
      const nextHasMore = Boolean(
        page.has_more &&
          page.cursor &&
          (isMultiBranchSearch || (page.files?.length ?? 0) > 0),
      );
      set((s) => {
        const nextSel = s.selectAllMode
          ? new Set(
              applyClientFilters(nextItems, s)
                .filter((i) => !s.excludedIds.has(i.id))
                .map((i) => i.id),
            )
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
          error: null,
        };
      });
    } catch (e) {
      if (reqSeq === viewRequestSeq) {
        const message = String(e);
        set({
          loadingMore: false,
          error: message,
          apiError: { message, retry: () => void get().loadMore() },
        });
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
            const expectedSeq = viewRequestSeq + 1;
            await get().openFolder(cur.id, cur.name);
            if (viewRequestSeq !== expectedSeq) return;
          }
          get().setLocalFilter(trimmed);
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
            const expectedSeq = viewRequestSeq + 1;
            await get().openCrossCategories(nextSearchOrigin.activeCategoryIds);
            if (viewRequestSeq !== expectedSeq) return;
          } else if (nextSearchOrigin.view !== 'drive') {
            const expectedSeq = viewRequestSeq + 1;
            await get().openSpecialView(nextSearchOrigin.view, nextSearchOrigin.activeCategoryId);
            if (viewRequestSeq !== expectedSeq) return;
          }
        }
        get().setLocalFilter(trimmed);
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
      const { fileTypeFilter, videoOrientationFilter, videoQualityFilter, sortBy, sortDir } = get();
      const parsed = parseSearchQuery(trimmed);
      const types = apiTypesForFilter(fileTypeFilter, videoOrientationFilter, videoQualityFilter);
      const [ob, od] = searchSortParams(sortBy, sortDir);
      const exts =
        (parsed.branches[0]?.extensions.length ?? 0) > 0 ? parsed.branches[0].extensions : null;

      let files: FileItem[] = [];
      let nextCursor: string | null = null;
      let hasMore = false;
      let usedApiQuery = parsed.branches[0]?.apiQuery ?? '';
      let usedClientMatch = false;

      let totalCount: number | null = null;
      let totalComplete = false;
      let indexKey: string | null = null;

      if (parsed.branches.length > 1) {
        const seen = new Set<number>();
        const branchCursors: SearchBranchCursor[] = [];
        for (const branch of parsed.branches) {
          let branchQuery = branch.apiQuery;
          const branchExts = branch.extensions.length > 0 ? branch.extensions : null;
          let branchPage = await api.searchFiles(
            branchQuery,
            apiScope,
            null,
            100,
            types,
            ob,
            od,
            dirId,
            branchExts,
          );
          if ((branchPage?.files?.length ?? 0) === 0 && branch.fallbackToken) {
            branchQuery = branch.fallbackToken;
            branchPage = await api.searchFiles(
              branchQuery,
              apiScope,
              null,
              100,
              types,
              ob,
              od,
              dirId,
              branchExts,
            );
          }
          for (const item of branchPage?.files ?? []) {
            if (!seen.has(item.id) && matchesSearchQuery(item.name, parsed)) {
              seen.add(item.id);
              files.push(item);
            }
          }
          branchCursors.push({
            query: branchQuery,
            cursor: branchPage?.cursor ?? null,
            hasMore: Boolean(branchPage?.has_more && branchPage?.cursor),
            extensions: branchExts,
          });
        }
        nextCursor = encodeSearchBranchCursors(branchCursors);
        hasMore = nextCursor !== null;
        usedClientMatch = true;
        totalCount = hasMore ? null : files.length;
        totalComplete = !hasMore;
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
          if (branch.phrases.length > 0) {
            usedClientMatch = true;
          }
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
      } else if (files.length > 1) {
        files = sortItems(files, sortBy, sortDir);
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
      if (hasMore && isLocalOnlySort('search', sortBy, [])) {
        void resolveGlobalLocalSort(reqSeq);
      }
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
      clearMemoryCache();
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

  applyCachedFolder: (dirId, pageOrFiles, expectedSort) => {
    const latest = get();
    const sortBy = expectedSort?.sortBy ?? latest.sortBy;
    const sortDir = expectedSort?.sortDir ?? latest.sortDir;
    const files = Array.isArray(pageOrFiles) ? pageOrFiles : (pageOrFiles.files ?? []);
    const hasMore = Array.isArray(pageOrFiles)
      ? false
      : Boolean(pageOrFiles.has_more && pageOrFiles.cursor);
    const cursor = Array.isArray(pageOrFiles) ? null : (pageOrFiles.cursor ?? null);
    const totalCount = Array.isArray(pageOrFiles)
      ? files.length
      : (pageOrFiles.total_count ?? (!hasMore ? files.length : null));
    const totalComplete = Array.isArray(pageOrFiles)
      ? true
      : Boolean(pageOrFiles.total_complete ?? !hasMore);
    const isActiveMatch =
      latest.view === 'drive' &&
      latest.breadcrumbs.at(-1)?.id === dirId &&
      latest.sortBy === sortBy &&
      latest.sortDir === sortDir;
    if (
      isActiveMatch &&
      isPaginated &&
      (latest.items.length > files.length || (!latest.hasMore && hasMore))
    ) {
      return;
    }
    cacheView(`folder:${dirId}:${sortBy}:${sortDir}`, {
      files,
      cursor,
      hasMore,
      totalCount,
      totalComplete,
    });
    if (isActiveMatch) {
      set({
        items: files,
        hasMore,
        nextCursor: cursor,
        ...(totalCount != null ? { totalCount, totalCountComplete: totalComplete } : {}),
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
    if (latest.view === 'search') {
      const parsed = parseSearchQuery(latest.searchQuery);
      if (
        latest.searchClientMatch ||
        parsed.branches.some((b) => b.phrases.length > 0) ||
        parsed.excludes.length > 0
      ) {
        return;
      }
    }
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
    const reqSeq = viewRequestSeq;
    const keySnapshot = s.totalCountKey;
    try {
      const res = await fetchViewAllItemsForState(s);
      if (!res || reqSeq !== viewRequestSeq) return;
      const cur = get();
      if (
        (res.key !== null && cur.totalCountKey !== res.key) ||
        (res.key === null && cur.totalCountKey !== keySnapshot) ||
        !hasActiveClientFilter(cur)
      ) {
        return;
      }
      const filtered = applyClientFilters(res.items, cur);
      const baseCount =
        res.key === null && cur.view === 'search' && cur.searchQuery.trim()
          ? (() => {
              const parsed = parseSearchQuery(cur.searchQuery);
              return res.items.filter((f) => matchesSearchQuery(f.name, parsed)).length;
            })()
          : res.items.length;
      set({
        filteredTotalCount: filtered.length,
        totalCount: res.key === null ? baseCount : (cur.totalCount ?? res.items.length),
        totalCountComplete: res.complete,
      });
    } catch {
      // keep loaded count fallback
    }
  },

  failTransfer: (id, error) =>
    set((s) => {
      batchUploadPaths.delete(id);
      const cur = s.transfers[id];
      if (!cur && Object.keys(s.transfers).some((k) => k.startsWith(`${id}#`))) {
        return s;
      }
      return {
        transfers: {
          ...s.transfers,
          [id]: {
            ...cur,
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
      if (get().hasMore && isLocalOnlySort(view, field, activeCategoryIds)) {
        void resolveGlobalLocalSort(viewRequestSeq);
      }
    }
  },

  setFileTypeFilter: async (filter) => {
    const prevOrient = get().videoOrientationFilter;
    const prevQuality = get().videoQualityFilter;
    const nextOrient = filter !== 'all' && filter !== 'video' ? 'all' : prevOrient;
    const nextQuality = filter !== 'all' && filter !== 'video' ? 'all' : prevQuality;
    set({
      fileTypeFilter: filter,
      videoOrientationFilter: nextOrient,
      videoQualityFilter: nextQuality,
      filteredTotalCount: null,
      selectedIds: new Set(),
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
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
    }));
    const { view, searchQuery, activeCategoryIds } = get();
    if (view === 'search' && searchQuery.trim()) {
      await get().runRemoteSearch(searchQuery);
    } else if (view === 'categories' && activeCategoryIds.length > 1) {
      await get().openCrossCategories(activeCategoryIds, true);
    } else {
      void get().recomputeFilteredTotal();
    }
    if (orientation !== 'all') {
      await get().resolveVisibleVideoOrientations();
    }
  },

  setVideoQualityFilter: async (quality) => {
    set((s) => ({
      videoQualityFilter: quality,
      fileTypeFilter:
        quality !== 'all' && s.fileTypeFilter !== 'all' && s.fileTypeFilter !== 'video'
          ? 'video'
          : s.fileTypeFilter,
      filteredTotalCount: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
    }));
    const { view, searchQuery, activeCategoryIds } = get();
    if (view === 'search' && searchQuery.trim()) {
      await get().runRemoteSearch(searchQuery);
    } else if (view === 'categories' && activeCategoryIds.length > 1) {
      await get().openCrossCategories(activeCategoryIds, true);
    } else {
      void get().recomputeFilteredTotal();
    }
    if (quality !== 'all') {
      const videoIds = get()
        .items.filter((i) => classifyFileFilterType(i) === 'video')
        .map((i) => i.id);
      if (videoIds.length > 0) {
        await get().fetchVideoMetadata(videoIds);
      }
    }
  },

  resetFilters: async () => {
    if (
      get().fileTypeFilter === 'all' &&
      get().videoOrientationFilter === 'all' &&
      get().videoQualityFilter === 'all'
    ) {
      return;
    }
    set({
      fileTypeFilter: 'all',
      videoOrientationFilter: 'all',
      videoQualityFilter: 'all',
      filteredTotalCount: null,
      selectedIds: new Set(),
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
    const gen = sessionGeneration;
    for (const id of missing) inFlightVideoOrientations.add(id);
    try {
      const { searchOrigin } = get();
      const inTrash =
        view === 'trash' ||
        (view === 'search' &&
          (searchScope === 'trash' ||
            (searchScope === 'folder' && searchOrigin?.view === 'trash')));
      const resolved = await api.getVideoOrientations(missing, inTrash);
      if (gen !== sessionGeneration) return;
      if (resolved && Object.keys(resolved).length > 0) {
        set((s) => ({
          videoOrientations: { ...s.videoOrientations, ...resolved },
        }));
        scheduleFilteredTotalRecompute();
      }
    } catch {
      // ignore transient thumbnail errors
    } finally {
      if (gen === sessionGeneration) {
        for (const id of missing) inFlightVideoOrientations.delete(id);
      }
    }
  },

  applyVideoMeta: (fileId, meta) => {
    pendingVideoMeta.set(fileId, meta);
    if (pendingVideoMeta.size >= 24) {
      if (videoMetaFlushTimer != null) {
        window.clearTimeout(videoMetaFlushTimer);
      }
      flushPendingVideoMeta();
    } else if (videoMetaFlushTimer == null) {
      videoMetaFlushTimer = window.setTimeout(flushPendingVideoMeta, 200);
    }
  },

  fetchVideoMetadata: async (fileIds) => {
    const existing = get().videoMeta;
    const missing = fileIds.filter((id) => !existing[id]);
    if (missing.length === 0) return;
    const gen = sessionGeneration;
    try {
      const resolved = await api.getVideoMetadata(missing);
      if (gen !== sessionGeneration) return;
      if (resolved && Object.keys(resolved).length > 0) {
        set((s) => ({
          videoMeta: { ...s.videoMeta, ...resolved },
        }));
        scheduleFilteredTotalRecompute();
      }
    } catch {
      // ignore non-Tauri or transient probe errors
    }
  },

  setViewMode: (viewMode) => set({ viewMode }),
  setVisibleColumns: (visibleColumns) =>
    set((s) => (s.visibleColumns === visibleColumns ? s : { visibleColumns })),
  requestRevealItem: (revealItemId) => set({ revealItemId }),
  clearRevealItem: () => set({ revealItemId: null }),
  setLocalFilter: (localFilter) => {
    set({
      localFilter,
      filteredTotalCount: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
    });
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
      if (get().localFilter) get().setLocalFilter('');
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
      return visibleItems.filter((i) => s.selectedIds.has(i.id));
    }
    if (!s.hasMore || s.view === 'recents') {
      return visibleItems.filter((i) => !s.excludedIds.has(i.id));
    }
    const reqSeq = viewRequestSeq;
    set({ resolvingSelection: true });
    try {
      const res = await fetchViewAllItemsForState(s);
      if (!res) {
        return visibleItems.filter((i) => !s.excludedIds.has(i.id));
      }
      if (reqSeq !== viewRequestSeq) {
        return [];
      }
      const latest = get();
      const filtered = applyClientFilters(res.items, latest);
      const out = filtered.filter((i) => !latest.excludedIds.has(i.id));
      if (res.key === null || latest.totalCountKey === res.key) {
        set({
          totalCount: res.key === null ? filtered.length : res.items.length,
          totalCountComplete: res.complete,
          filteredTotalCount: hasActiveClientFilter(latest) ? filtered.length : null,
        });
      }
      return out;
    } finally {
      if (reqSeq === viewRequestSeq) set({ resolvingSelection: false });
    }
  },
  setFocusedId: (focusedId) => set({ focusedId }),
  openQuickLook: (quickLookId) => set({ quickLookId, quickLookAdHoc: null }),

  openRandomMedia: async () => {
    const state = get();
    const {
      view,
      breadcrumbs,
      trashBreadcrumbs,
      rootFolder,
      activeCategoryId,
      activeCategoryIds,
      searchQuery,
      pickingRandom,
      items,
      hasMore,
      quickLookId,
    } = state;
    if (pickingRandom) return;
    if (view === 'categories' && activeCategoryId == null) return;

    const pickFrom = (candidates: FileItem[]): FileItem | null => {
      const media = candidates.filter((i) => {
        const t = classifyFileFilterType(i);
        return t === 'image' || t === 'video';
      });
      const basePool = media.length > 0 ? media : candidates.filter((i) => i.type !== 'dir');
      if (basePool.length === 0) return null;
      const pool =
        basePool.length > 1 && quickLookId != null
          ? basePool.filter((i) => i.id !== quickLookId)
          : basePool;
      return pool[Math.floor(Math.random() * pool.length)] ?? null;
    };

    if (!hasMore && items.length > 0) {
      const picked = pickFrom(items);
      if (picked) {
        set({ quickLookId: picked.id, quickLookAdHoc: picked });
        return;
      }
    }

    const reqSeq = viewRequestSeq;
    set({ pickingRandom: true });
    try {
      let picked: FileItem | null;
      if (view === 'categories' && activeCategoryIds.length > 1) {
        const indexed = await fetchViewAllItemsForState(state);
        picked = indexed ? pickFrom(indexed.items) : null;
      } else {
        const searchTarget = view === 'search' ? resolveSearchApiScopeAndDir(state) : null;
        const trashDirId = trashBreadcrumbs.at(-1)?.id ?? 0;
        const apiView = view === 'categories' ? 'category' : view;
        const dirId =
          view === 'drive'
            ? (breadcrumbs.at(-1)?.id ?? rootFolder.id)
            : view === 'trash'
              ? trashDirId > 0
                ? trashDirId
                : null
              : (searchTarget?.dirId ?? null);
        picked = await api.pickRandomMedia(
          apiView,
          dirId,
          activeCategoryId,
          view === 'search' ? searchQuery : null,
          searchTarget?.apiScope ?? null,
        );
      }
      if (picked && reqSeq === viewRequestSeq) {
        set({ quickLookId: picked.id, quickLookAdHoc: picked });
      }
    } catch {
      // ignore if folder has no media
    } finally {
      if (reqSeq === viewRequestSeq) set({ pickingRandom: false });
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
