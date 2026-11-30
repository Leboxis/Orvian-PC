import { create } from 'zustand';
import {
  api,
  type Category,
  type DriveInfo,
  type FileItem,
  type TransferEvent,
  type UserProfile,
} from '../lib/tauri';

export type NavView = 'drive' | 'recents' | 'favorites' | 'categories' | 'trash' | 'search';
export type SortField = 'last_modified_at' | 'name' | 'size' | 'type';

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
}

interface DriveState {
  authenticated: boolean;
  authChecked: boolean;
  profile: UserProfile | null;
  driveInfo: DriveInfo | null;
  categories: Category[];
  view: NavView;
  activeCategoryId: number | null;
  rootFolder: BreadcrumbNode;
  breadcrumbs: BreadcrumbNode[];
  items: FileItem[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  nextCursor: string | null;
  error: string | null;
  sortBy: SortField;
  sortDir: 'asc' | 'desc';
  viewMode: 'grid' | 'list';
  selectedIds: Set<number>;
  focusedId: number | null;
  localFilter: string;
  searchQuery: string;
  quickLookId: number | null;
  transfers: Record<string, ActiveTransfer>;

  setAuthenticated: (auth: boolean) => void;
  setSessionData: (profile: UserProfile, drive: DriveInfo) => void;
  bootstrap: () => Promise<void>;
  resolveDefaultRoot: () => Promise<void>;
  openFolder: (dirId: number, name?: string, forceRefresh?: boolean) => Promise<void>;
  navigateBreadcrumb: (index: number) => Promise<void>;
  goUp: () => Promise<void>;
  openSpecialView: (view: Exclude<NavView, 'drive' | 'search'>, categoryId?: number | null) => Promise<void>;
  loadMoreRecents: () => Promise<void>;
  runRemoteSearch: (query: string) => Promise<void>;
  refreshCurrent: () => Promise<void>;
  setSort: (field: SortField, dir?: 'asc' | 'desc') => Promise<void>;
  setViewMode: (mode: 'grid' | 'list') => void;
  setLocalFilter: (filter: string) => void;
  selectOnly: (id: number) => void;
  toggleSelect: (id: number) => void;
  setSelection: (ids: number[]) => void;
  clearSelection: () => void;
  setFocusedId: (id: number | null) => void;
  openQuickLook: (id: number | null) => void;
  startOptimisticTransfer: (id: string, name: string, kind: 'upload' | 'download') => void;
  handleTransferEvent: (ev: TransferEvent) => void;
  dismissTransfer: (id: string) => void;
}

export const useDriveStore = create<DriveState>((set, get) => ({
  authenticated: false,
  authChecked: false,
  profile: null,
  driveInfo: null,
  categories: [],
  view: 'drive',
  activeCategoryId: null,
  rootFolder: { id: 1, name: 'Mon Drive' },
  breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
  items: [],
  loading: false,
  loadingMore: false,
  hasMore: false,
  nextCursor: null,
  error: null,
  sortBy: 'last_modified_at',
  sortDir: 'desc',
  viewMode: 'grid',
  selectedIds: new Set(),
  focusedId: null,
  localFilter: '',
  searchQuery: '',
  quickLookId: null,
  transfers: {},

  setAuthenticated: (authenticated) => set({ authenticated, authChecked: true }),

  setSessionData: (profile, driveInfo) =>
    set({ authenticated: true, authChecked: true, profile, driveInfo }),

  bootstrap: async () => {
    try {
      const status = await api.authStatus();
      if (!status?.authenticated) {
        set({ authenticated: false, authChecked: true });
        return;
      }
      const [profile, driveInfo, categories] = await Promise.all([
        api.getProfile(),
        api.getDriveInfo(),
        api.listCategories().catch(() => []),
      ]);
      set({
        authenticated: true,
        authChecked: true,
        profile,
        driveInfo,
        categories: categories ?? [],
      });
      await get().resolveDefaultRoot();
    } catch {
      set({ authenticated: false, authChecked: true });
    }
  },

  resolveDefaultRoot: async () => {
    const { sortBy, sortDir } = get();
    try {
      const rootPage = await api.listFolder(1, sortBy, sortDir, false);
      const firstDir = (rootPage?.files ?? []).find((f) => f.type === 'dir');
      if (firstDir) {
        const nextRoot = { id: firstDir.id, name: firstDir.name };
        set({ rootFolder: nextRoot, breadcrumbs: [nextRoot] });
        await get().openFolder(nextRoot.id, nextRoot.name, false);
        return;
      }
    } catch {
      // fallback to virtual root 1
    }
    const fallback = { id: 1, name: 'Mon Drive' };
    set({ rootFolder: fallback, breadcrumbs: [fallback] });
    await get().openFolder(1, 'Mon Drive', false);
  },

  openFolder: async (dirId, name, forceRefresh = false) => {
    const { sortBy, sortDir, breadcrumbs, rootFolder } = get();
    let nextCrumbs = breadcrumbs;
    if (dirId === rootFolder.id) {
      nextCrumbs = [rootFolder];
    } else if (name) {
      const idx = breadcrumbs.findIndex((b) => b.id === dirId);
      nextCrumbs = idx >= 0 ? breadcrumbs.slice(0, idx + 1) : [...breadcrumbs, { id: dirId, name }];
    }
    set({
      view: 'drive',
      activeCategoryId: null,
      breadcrumbs: nextCrumbs,
      loading: true,
      error: null,
      selectedIds: new Set(),
      localFilter: '',
    });
    try {
      const page = await api.listFolder(dirId, sortBy, sortDir, forceRefresh);
      set({ items: page?.files ?? [], loading: false });
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  navigateBreadcrumb: async (index) => {
    const target = get().breadcrumbs[index];
    if (!target) return;
    set({ breadcrumbs: get().breadcrumbs.slice(0, index + 1) });
    await get().openFolder(target.id);
  },

  goUp: async () => {
    const crumbs = get().breadcrumbs;
    if (crumbs.length <= 1) return;
    await get().navigateBreadcrumb(crumbs.length - 2);
  },

  openSpecialView: async (view, categoryId = null) => {
    set({
      view,
      activeCategoryId: categoryId,
      items: [],
      loading: true,
      loadingMore: false,
      hasMore: false,
      nextCursor: null,
      error: null,
      selectedIds: new Set(),
      localFilter: '',
    });
    if (view === 'categories' && categoryId == null) {
      const cats = await api.listCategories().catch(() => get().categories);
      set({ categories: cats ?? [], items: [], loading: false });
      return;
    }
    try {
      const apiView = view === 'categories' ? 'category' : view;
      const limit = view === 'recents' ? 24 : null;
      const page = await api.listSpecialView(apiView, categoryId, null, limit);
      const files = page?.files ?? [];
      set({
        items: view === 'recents' ? files.slice(0, 24) : files,
        hasMore: Boolean(page?.has_more && page?.cursor),
        nextCursor: page?.cursor ?? null,
        loading: false,
      });
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  loadMoreRecents: async () => {
    const { view, loading, loadingMore, hasMore, nextCursor, items } = get();
    if (view !== 'recents' || loading || loadingMore || !hasMore || !nextCursor) return;
    set({ loadingMore: true });
    try {
      const page = await api.listSpecialView('recents', null, nextCursor, 24);
      const existingIds = new Set(items.map((i) => i.id));
      const fresh = (page?.files ?? []).filter((f) => !existingIds.has(f.id)).slice(0, 24);
      set({
        items: [...items, ...fresh],
        hasMore: Boolean(page?.has_more && page?.cursor && fresh.length > 0),
        nextCursor: page?.cursor ?? null,
        loadingMore: false,
      });
    } catch {
      set({ loadingMore: false });
    }
  },

  runRemoteSearch: async (query) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    set({ view: 'search', searchQuery: trimmed, loading: true, error: null, selectedIds: new Set() });
    try {
      const page = await api.searchFiles(trimmed);
      set({ items: page?.files ?? [], loading: false });
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  refreshCurrent: async () => {
    const { view, breadcrumbs, activeCategoryId, searchQuery } = get();
    if (view === 'drive') {
      const cur = breadcrumbs[breadcrumbs.length - 1] ?? { id: 1, name: 'Mon Drive' };
      await get().openFolder(cur.id, undefined, true);
    } else if (view === 'search') {
      await get().runRemoteSearch(searchQuery);
    } else {
      await get().openSpecialView(view, activeCategoryId);
    }
  },

  setSort: async (field, dir) => {
    const nextDir = dir ?? (get().sortBy === field && get().sortDir === 'desc' ? 'asc' : 'desc');
    set({ sortBy: field, sortDir: nextDir });
    if (get().view === 'drive') {
      const cur = get().breadcrumbs[get().breadcrumbs.length - 1] ?? { id: 1, name: 'Mon Drive' };
      await get().openFolder(cur.id, undefined, false);
    }
  },

  setViewMode: (viewMode) => set({ viewMode }),
  setLocalFilter: (localFilter) => set({ localFilter }),
  selectOnly: (id) => set({ selectedIds: new Set([id]), focusedId: id }),
  toggleSelect: (id) =>
    set((s) => {
      const next = new Set(s.selectedIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { selectedIds: next, focusedId: id };
    }),
  setSelection: (ids) => set({ selectedIds: new Set(ids), focusedId: ids[ids.length - 1] ?? null }),
  clearSelection: () => set({ selectedIds: new Set() }),
  setFocusedId: (focusedId) => set({ focusedId }),
  openQuickLook: (quickLookId) => set({ quickLookId }),

  startOptimisticTransfer: (id, name, kind) =>
    set((s) => ({
      transfers: {
        ...s.transfers,
        [id]: { id, name, kind, loaded: 0, total: 0, status: 'running' },
      },
    })),

  handleTransferEvent: (ev) =>
    set((s) => {
      const next = { ...s.transfers };
      if (ev.event === 'Started') {
        next[ev.data.id] = {
          id: ev.data.id,
          name: ev.data.name,
          kind: ev.data.kind,
          loaded: 0,
          total: ev.data.total,
          status: 'running',
        };
      } else if (ev.event === 'Progress') {
        next[ev.data.id] = {
          id: ev.data.id,
          name: ev.data.name,
          kind: ev.data.kind,
          loaded: ev.data.loaded,
          total: ev.data.total,
          status: 'running',
        };
      } else if (ev.event === 'Completed') {
        const cur = next[ev.data.id];
        if (cur) next[ev.data.id] = { ...cur, loaded: cur.total || cur.loaded, status: 'completed' };
      } else if (ev.event === 'Failed') {
        const cur = next[ev.data.id];
        next[ev.data.id] = {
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
      return { transfers: next };
    }),

  dismissTransfer: (id) =>
    set((s) => {
      const next = { ...s.transfers };
      delete next[id];
      return { transfers: next };
    }),
}));
