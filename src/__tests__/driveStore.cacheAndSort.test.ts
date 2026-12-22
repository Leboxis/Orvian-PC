import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

import {
  inflightPrefetches,
  inflightSpecialPrefetches,
  invalidateMemoryKeys,
  memoryViewCache,
  patchMemoryCacheFiles,
} from '../stores/driveCache';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import type { DriveState } from '../stores/driveTypes';
import type { FileItem, PagedFiles } from '../lib/tauri';

function makeFile(
  id: number,
  name: string,
  opts: Partial<FileItem> = {},
): FileItem {
  return {
    id,
    name,
    type: 'file',
    size: 100,
    has_thumbnail: false,
    mime_type: 'text/plain',
    extension_type: 'text',
    is_favorite: false,
    categories: [],
    ...opts,
  };
}

function makePage(
  files: FileItem[],
  hasMore = false,
  cursor: string | null = null,
  totalCount?: number | null,
): PagedFiles {
  return {
    files,
    cursor,
    has_more: hasMore,
    total_count: totalCount !== undefined ? totalCount : (hasMore ? null : files.length),
    total_complete: !hasMore,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resetStore(patch: Partial<DriveState> = {}) {
  memoryViewCache.clear();
  inflightPrefetches.clear();
  inflightSpecialPrefetches.clear();
  useDriveStore.setState({
    authenticated: true,
    authChecked: true,
    view: 'drive',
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
    localFilter: '',
    searchQuery: '',
    searchApiQuery: '',
    searchClientMatch: false,
    searchScope: 'all',
    searchOrigin: null,
    searchDirectoryId: null,
    searchDirectoryName: null,
    revealItemId: null,
    sortBy: 'default',
    sortDir: 'desc',
    fileTypeFilter: 'all',
    videoOrientationFilter: 'all',
    videoQualityFilter: 'all',
    videoOrientations: {},
    videoMeta: {},
    breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
    rootFolder: { id: 1, name: 'Mon Drive' },
    trashBreadcrumbs: [{ id: 0, name: 'Corbeille' }],
    activeCategoryId: null,
    activeCategoryIds: [],
    selectedIds: new Set<number>(),
    selectAllMode: false,
    excludedIds: new Set<number>(),
    focusedId: null,
    ...patch,
  });
}

describe('Lot 8 — cache, tri global, déconnexion et garde runRemoteSearch', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    resetStore();
  });

  describe('Bug 2.6 — resolveGlobalLocalSort préserve tous les items hors filtres d’affichage', () => {
    it('conserve tous les items en catégories croisées quand localFilter est actif', async () => {
      const alpha = makeFile(1, 'alpha.txt');
      const beta = makeFile(2, 'beta.txt');
      const zeta = makeFile(3, 'zeta.txt');
      resetStore({
        view: 'categories',
        activeCategoryId: 1,
        activeCategoryIds: [1, 2],
        items: [alpha],
        hasMore: true,
        nextCursor: 'c2',
        totalCountKey: 'categories-cross:1&2:',
        localFilter: 'alpha',
      });

      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'get_view_all_items') {
          return { items: [zeta, alpha, beta], complete: true };
        }
        return null;
      });

      await useDriveStore.getState().setSort('name', 'asc');
      await vi.waitFor(() => expect(useDriveStore.getState().hasMore).toBe(false));

      const s = useDriveStore.getState();
      expect(s.items.map((i) => i.name)).toEqual(['alpha.txt', 'beta.txt', 'zeta.txt']);
      expect(s.filteredTotalCount).toBe(1);
      expect(s.totalCount).toBe(3);
      expect(s.totalCountComplete).toBe(true);
    });

    it('en recherche, applique le matching strict de la requête mais conserve les items filtrés par orientation vidéo', async () => {
      const portrait = makeFile(1, 'cat dog portrait.mp4', {
        extension_type: 'video',
        mime_type: 'video/mp4',
      });
      const landscape = makeFile(2, 'cat dog landscape.mp4', {
        extension_type: 'video',
        mime_type: 'video/mp4',
      });
      const nonMatch = makeFile(3, 'dog cat wrong.mp4', {
        extension_type: 'video',
        mime_type: 'video/mp4',
      });

      resetStore({
        view: 'search',
        searchQuery: '"cat dog"',
        fileTypeFilter: 'video',
        videoOrientationFilter: 'portrait',
        videoOrientations: { 1: 'portrait', 2: 'landscape', 3: 'portrait' },
      });

      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'search_files') {
          return makePage([portrait], true, 'p2');
        }
        if (cmd === 'get_view_all_items') {
          return { items: [landscape, nonMatch, portrait], complete: true };
        }
        return null;
      });

      await useDriveStore.getState().setSort('name', 'asc');
      await vi.waitFor(() => expect(useDriveStore.getState().hasMore).toBe(false));

      const s = useDriveStore.getState();
      expect(s.items.map((i) => i.id)).toEqual([2, 1]);
      expect(s.filteredTotalCount).toBe(1);
    });
  });

  describe('Bug 2.7 — race conditions dans memoryViewCache', () => {
    it('openFolder ne met pas en cache après setAuthenticated(false)', async () => {
      const d = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_folder') return d.promise;
        return null;
      });

      const pending = useDriveStore.getState().openFolder(42, 'Docs');
      useDriveStore.getState().setAuthenticated(false);
      d.resolve(makePage([makeFile(1, 'secret.txt')]));
      await pending;

      expect(memoryViewCache.has('folder:42:default:desc')).toBe(false);
    });

    it('openSpecialView ne met pas en cache après invalidation ou navigation concurrente', async () => {
      const d1 = deferred<PagedFiles>();
      const d2 = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_special_view') return d1.promise;
        if (cmd === 'list_folder') return d2.promise;
        return null;
      });

      const pending = useDriveStore.getState().openSpecialView('favorites');
      await Promise.resolve();
      const nav = useDriveStore.getState().openFolder(7, 'Autre');
      d1.resolve(makePage([makeFile(1, 'stale-fav.txt')]));
      await pending;
      d2.resolve(makePage([makeFile(2, 'fresh.txt')]));
      await nav;

      expect(memoryViewCache.has('favorites')).toBe(false);
      expect(memoryViewCache.has('folder:7:default:desc')).toBe(true);
    });

    it('openCrossCategories ne met pas en cache après navigation concurrente', async () => {
      const dCross = deferred<PagedFiles>();
      const dFolder = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_cross_category_files') return dCross.promise;
        if (cmd === 'list_folder') return dFolder.promise;
        return null;
      });

      const pending = useDriveStore.getState().openCrossCategories([1, 2]);
      const nav = useDriveStore.getState().openFolder(9, 'Autre');
      dCross.resolve(makePage([makeFile(1, 'stale-cross.txt')]));
      await pending;
      dFolder.resolve(makePage([makeFile(2, 'fresh.txt')]));
      await nav;

      expect(memoryViewCache.has('categories-cross:1&2:default:desc:all:all:all')).toBe(false);
    });

    it('openTrashFolder ne met pas en cache après invalidation', async () => {
      const dTrash = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_trash_folder') return dTrash.promise;
        return null;
      });

      const pending = useDriveStore.getState().openTrashFolder(55, 'Corbeille sub');
      invalidateMemoryKeys((k) => k.startsWith('trash-dir:'));
      dTrash.resolve(makePage([makeFile(1, 'deleted.txt')]));
      await pending;

      expect(memoryViewCache.has('trash-dir:55:default:desc')).toBe(false);
    });

    it('openFolder ne met pas en cache après clearMemoryCache', async () => {
      const d = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_folder') return d.promise;
        return null;
      });

      const pending = useDriveStore.getState().openFolder(12, 'Projets');
      useDriveStore.setState({ view: 'storage' });
      // refreshAfterMutation({ fullReset: true }) clears cache without incrementing viewRequestSeq on storage view
      await useDriveStore.getState().refreshAfterMutation({ fullReset: true });
      d.resolve(makePage([makeFile(1, 'old.txt')]));
      await pending;

      expect(memoryViewCache.has('folder:12:default:desc')).toBe(false);
    });

    it('prefetchFolder ne met pas en cache après logout ni après invalidateMemoryKeys', async () => {
      const dLogout = deferred<PagedFiles>();
      invokeMock.mockImplementationOnce(() => dLogout.promise);

      useDriveStore.getState().prefetchFolder(101);
      useDriveStore.getState().setAuthenticated(false);
      dLogout.resolve(makePage([makeFile(1, 'secret.txt')]));
      await vi.waitFor(() => expect(inflightPrefetches.size).toBe(0));

      expect(memoryViewCache.has('folder:101:default:desc')).toBe(false);

      useDriveStore.setState({ authenticated: true });
      const dMut = deferred<PagedFiles>();
      invokeMock.mockImplementationOnce(() => dMut.promise);

      useDriveStore.getState().prefetchFolder(102);
      invalidateMemoryKeys((k) => k === 'favorites');
      dMut.resolve(makePage([makeFile(2, 'stale.txt')]));
      await vi.waitFor(() => expect(inflightPrefetches.size).toBe(0));

      expect(memoryViewCache.has('folder:102:default:desc')).toBe(false);
    });

    it('prefetchCommonViews ne met pas en cache après logout ni après invalidateMemoryKeys', async () => {
      const dRecents = deferred<PagedFiles>();
      const dFavs = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (_cmd: string, args: { view: string }) => {
        if (args.view === 'recents') return dRecents.promise;
        if (args.view === 'favorites') return dFavs.promise;
        return null;
      });

      useDriveStore.getState().prefetchCommonViews();
      invalidateMemoryKeys((k) => k === 'favorites');
      dRecents.resolve(makePage([makeFile(1, 'r.txt')]));
      dFavs.resolve(makePage([makeFile(2, 'f.txt')]));
      await vi.waitFor(() => expect(inflightSpecialPrefetches.size).toBe(0));

      expect(memoryViewCache.has('recents')).toBe(false);
      expect(memoryViewCache.has('favorites')).toBe(false);

      const dRecents2 = deferred<PagedFiles>();
      const dFavs2 = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (_cmd: string, args: { view: string }) => {
        if (args.view === 'recents') return dRecents2.promise;
        if (args.view === 'favorites') return dFavs2.promise;
        return null;
      });

      useDriveStore.getState().prefetchCommonViews();
      useDriveStore.getState().setAuthenticated(false);
      dRecents2.resolve(makePage([makeFile(3, 'r2.txt')]));
      dFavs2.resolve(makePage([makeFile(4, 'f2.txt')]));
      await vi.waitFor(() => expect(inflightSpecialPrefetches.size).toBe(0));

      expect(memoryViewCache.has('recents')).toBe(false);
      expect(memoryViewCache.has('favorites')).toBe(false);
    });
  });

  describe('Bug 3.15 — setAuthenticated(false) réinitialise filtres, recherche et revealItemId', () => {
    it('remet à zéro tous les filtres, le contexte de recherche et revealItemId', () => {
      resetStore({
        fileTypeFilter: 'video',
        videoOrientationFilter: 'portrait',
        videoQualityFilter: '4k',
        searchApiQuery: 'cats',
        searchClientMatch: true,
        searchScope: 'folder',
        searchDirectoryId: 99,
        searchDirectoryName: 'Vidéos',
        searchOrigin: { view: 'favorites', activeCategoryId: null, activeCategoryIds: [] },
        revealItemId: 123,
      });

      useDriveStore.getState().setAuthenticated(false);

      const s = useDriveStore.getState();
      expect(s.fileTypeFilter).toBe('all');
      expect(s.videoOrientationFilter).toBe('all');
      expect(s.videoQualityFilter).toBe('all');
      expect(s.searchApiQuery).toBe('');
      expect(s.searchClientMatch).toBe(false);
      expect(s.searchScope).toBe('all');
      expect(s.searchDirectoryId).toBeNull();
      expect(s.searchDirectoryName).toBeNull();
      expect(s.searchOrigin).toBeNull();
      expect(s.revealItemId).toBeNull();
    });
  });

  describe('Bug 3.12 — patchMemoryCacheFiles met à jour entry.totalCount', () => {
    it('décrémente totalCount lors de optimisticRemove et ignore les patches sans suppression', () => {
      memoryViewCache.set('folder:10:default:desc', {
        files: [makeFile(1, 'a.txt'), makeFile(2, 'b.txt'), makeFile(3, 'c.txt')],
        cursor: 'next',
        hasMore: true,
        totalCount: 10,
        totalComplete: false,
        fetchedAt: Date.now(),
      });
      memoryViewCache.set('folder:11:default:desc', {
        files: [makeFile(1, 'a.txt')],
        cursor: null,
        hasMore: false,
        totalCount: null,
        totalComplete: false,
        fetchedAt: Date.now(),
      });

      // Rename does not change length -> totalCount preserved
      useDriveStore.getState().optimisticRename(1, 'a-renamed.txt');
      expect(memoryViewCache.get('folder:10:default:desc')?.totalCount).toBe(10);

      // Remove 2 files -> totalCount becomes 8
      useDriveStore.getState().optimisticRemove([1, 2]);
      expect(memoryViewCache.get('folder:10:default:desc')?.files.map((f) => f.id)).toEqual([3]);
      expect(memoryViewCache.get('folder:10:default:desc')?.totalCount).toBe(8);
      // Null stays null
      expect(memoryViewCache.get('folder:11:default:desc')?.totalCount).toBeNull();

      // Clamp at 0
      patchMemoryCacheFiles((files) => files.filter(() => false));
      memoryViewCache.set('folder:12:default:desc', {
        files: [makeFile(5, 'x.txt'), makeFile(6, 'y.txt')],
        cursor: null,
        hasMore: false,
        totalCount: 1,
        totalComplete: true,
        fetchedAt: Date.now(),
      });
      patchMemoryCacheFiles((files) => files.filter(() => false));
      expect(memoryViewCache.get('folder:12:default:desc')?.totalCount).toBe(0);
    });
  });

  describe('Bug 4.10 — runRemoteSearch (mode folder) garde viewRequestSeq et appelle recomputeFilteredTotal', () => {
    it('n’applique pas localFilter si l’utilisateur a navigué ailleurs pendant openFolder', async () => {
      const dFolder = deferred<PagedFiles>();
      const dFavs = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_folder') return dFolder.promise;
        if (cmd === 'list_special_view') return dFavs.promise;
        return null;
      });

      resetStore({
        view: 'search',
        searchScope: 'folder',
        searchQuery: 'old',
        searchOrigin: { view: 'drive', activeCategoryId: null, activeCategoryIds: [] },
        breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
        rootFolder: { id: 1, name: 'Mon Drive' },
      });

      const searchPromise = useDriveStore.getState().runRemoteSearch('report');
      const navPromise = useDriveStore.getState().openSpecialView('favorites');
      dFolder.resolve(makePage([makeFile(1, 'report.pdf')]));
      dFavs.resolve(makePage([makeFile(2, 'fav.pdf')]));
      await searchPromise;
      await navPromise;

      expect(useDriveStore.getState().view).toBe('favorites');
      expect(useDriveStore.getState().localFilter).toBe('');
    });

    it('n’applique pas localFilter si l’utilisateur a navigué ailleurs pendant openSpecialView', async () => {
      const dRecents = deferred<PagedFiles>();
      const dFolder = deferred<PagedFiles>();
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_special_view') return dRecents.promise;
        if (cmd === 'list_folder') return dFolder.promise;
        return null;
      });

      resetStore({
        view: 'search',
        searchScope: 'folder',
        searchQuery: 'old',
        searchOrigin: { view: 'recents', activeCategoryId: null, activeCategoryIds: [] },
      });

      const searchPromise = useDriveStore.getState().runRemoteSearch('alpha');
      const navPromise = useDriveStore.getState().openFolder(5, 'Docs');
      dRecents.resolve(makePage([makeFile(1, 'alpha.txt')]));
      dFolder.resolve(makePage([makeFile(2, 'doc.txt')]));
      await searchPromise;
      await navPromise;

      expect(useDriveStore.getState().view).toBe('drive');
      expect(useDriveStore.getState().localFilter).toBe('');
    });

    it('appelle recomputeFilteredTotal via setLocalFilter en repli local paginé', async () => {
      const f1 = makeFile(1, 'alpha.txt');
      const f2 = makeFile(2, 'beta.txt');
      const f3 = makeFile(3, 'alpha-2.txt');

      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'list_folder') return makePage([f1, f2], true, 'c2', 3);
        if (cmd === 'get_view_all_items') return { items: [f1, f2, f3], complete: true };
        return null;
      });

      resetStore({
        view: 'search',
        searchScope: 'folder',
        searchQuery: 'old',
        searchOrigin: { view: 'drive', activeCategoryId: null, activeCategoryIds: [] },
        breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
        rootFolder: { id: 1, name: 'Mon Drive' },
        selectedIds: new Set([1]),
      });

      await useDriveStore.getState().runRemoteSearch('alpha');
      await vi.waitFor(() => expect(useDriveStore.getState().filteredTotalCount).toBe(2));

      expect(useDriveStore.getState().localFilter).toBe('alpha');
      expect(useDriveStore.getState().selectedIds.size).toBe(0);
    });
  });

  describe('Replacement de session', () => {
    it('setSessionData efface les fichiers et le cache mémoire du compte précédent', () => {
      resetStore({
        profile: { id: 1, display_name: 'Ancien', email: 'old@example.com', avatar: null },
        driveInfo: { id: 871043, name: 'Ancien Drive', size: 1000, used_size: 100 },
        items: [makeFile(1, 'secret.txt')],
        selectedIds: new Set([1]),
      });
      usePrefsStore.setState({
        pinnedSpaces: [{ folder_id: 1, label: 'Ancien', color: '#fff', sort_order: 0 }],
      });
      memoryViewCache.set('folder:1:default:desc', {
        files: [makeFile(1, 'secret.txt')],
        cursor: null,
        hasMore: false,
        fetchedAt: Date.now(),
      });

      useDriveStore.getState().setSessionData(
        { id: 2, display_name: 'Nouveau', email: 'new@example.com', avatar: null },
        { id: 871043, name: 'Nouveau Drive', size: 2000, used_size: 200 },
      );

      const state = useDriveStore.getState();
      expect(state.authenticated).toBe(true);
      expect(state.profile?.id).toBe(2);
      expect(state.items).toEqual([]);
      expect(state.selectedIds.size).toBe(0);
      expect(memoryViewCache.size).toBe(0);
      expect(usePrefsStore.getState().pinnedSpaces).toEqual([]);
    });
  });
});
