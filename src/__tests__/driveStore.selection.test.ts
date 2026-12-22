import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

import { useDriveStore } from '../stores/driveStore';
import type { DriveState } from '../stores/driveTypes';
import type { FileItem } from '../lib/tauri';

function makeFile(id: number, name: string, extensionType = 'text', mimeType = 'text/plain'): FileItem {
  return {
    id,
    name,
    type: 'file',
    size: 100,
    has_thumbnail: false,
    mime_type: mimeType,
    extension_type: extensionType,
    is_favorite: false,
    categories: [],
  };
}

function resetStore(patch: Partial<DriveState> = {}) {
  useDriveStore.setState({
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
    sortBy: 'default',
    sortDir: 'desc',
    fileTypeFilter: 'all',
    videoOrientationFilter: 'all',
    videoQualityFilter: 'all',
    videoOrientations: {},
    videoMeta: {},
    breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
    rootFolder: { id: 1, name: 'Mon Drive' },
    activeCategoryId: null,
    activeCategoryIds: [],
    selectedIds: new Set<number>(),
    selectAllMode: false,
    excludedIds: new Set<number>(),
    focusedId: null,
    ...patch,
  });
}

describe('sélection et filtres — Bug 1.1', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
    resetStore();
  });

  it('vide selectedIds lors de setFileTypeFilter', async () => {
    const items = [
      makeFile(1, 'doc.pdf', 'pdf', 'application/pdf'),
      makeFile(2, 'clip.mp4', 'video', 'video/mp4'),
    ];
    resetStore({ items, selectedIds: new Set([1, 2]), selectAllMode: true, excludedIds: new Set([2]) });

    await useDriveStore.getState().setFileTypeFilter('video');

    const s = useDriveStore.getState();
    expect(s.selectedIds.size).toBe(0);
    expect(s.selectAllMode).toBe(false);
    expect(s.excludedIds.size).toBe(0);
  });

  it('vide selectedIds lors de setVideoOrientationFilter', async () => {
    const items = [makeFile(1, 'a.mp4', 'video', 'video/mp4'), makeFile(2, 'b.mp4', 'video', 'video/mp4')];
    resetStore({ items, selectedIds: new Set([1, 2]), selectAllMode: false });

    await useDriveStore.getState().setVideoOrientationFilter('portrait');

    expect(useDriveStore.getState().selectedIds.size).toBe(0);
  });

  it('vide selectedIds lors de setVideoQualityFilter', async () => {
    const items = [makeFile(1, 'a.mp4', 'video', 'video/mp4'), makeFile(2, 'b.mp4', 'video', 'video/mp4')];
    resetStore({ items, selectedIds: new Set([1, 2]), selectAllMode: false });

    await useDriveStore.getState().setVideoQualityFilter('4k');

    expect(useDriveStore.getState().selectedIds.size).toBe(0);
  });

  it('vide selectedIds lors de resetFilters', async () => {
    const items = [makeFile(1, 'a.mp4', 'video', 'video/mp4'), makeFile(2, 'doc.pdf', 'pdf', 'application/pdf')];
    resetStore({ items, fileTypeFilter: 'video', selectedIds: new Set([1]), selectAllMode: false });

    await useDriveStore.getState().resetFilters();

    expect(useDriveStore.getState().selectedIds.size).toBe(0);
  });

  it('vide selectedIds lors de setLocalFilter', () => {
    const items = [makeFile(1, 'alpha.txt'), makeFile(2, 'beta.txt')];
    resetStore({ items, selectedIds: new Set([1, 2]), selectAllMode: false });

    useDriveStore.getState().setLocalFilter('alpha');

    expect(useDriveStore.getState().selectedIds.size).toBe(0);
  });

  it('vide selectedIds lors de runRemoteSearch en repli local (racine et vue spéciale)', async () => {
    const items = [makeFile(1, 'alpha.txt'), makeFile(2, 'beta.txt')];
    resetStore({
      view: 'drive',
      searchScope: 'folder',
      breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
      rootFolder: { id: 1, name: 'Mon Drive' },
      items,
      selectedIds: new Set([1, 2]),
    });

    await useDriveStore.getState().runRemoteSearch('alpha');
    expect(useDriveStore.getState().localFilter).toBe('alpha');
    expect(useDriveStore.getState().selectedIds.size).toBe(0);

    resetStore({
      view: 'recents',
      searchScope: 'folder',
      items,
      selectedIds: new Set([1, 2]),
    });

    await useDriveStore.getState().runRemoteSearch('beta');
    expect(useDriveStore.getState().localFilter).toBe('beta');
    expect(useDriveStore.getState().selectedIds.size).toBe(0);
  });

  it('resolveSelectedItems respecte visibleItems lorsque selectAllMode est false', async () => {
    const hidden = makeFile(1, 'secret.pdf', 'pdf', 'application/pdf');
    const visible = makeFile(2, 'clip.mp4', 'video', 'video/mp4');
    resetStore({
      items: [hidden, visible],
      selectedIds: new Set([1, 2]),
      selectAllMode: false,
    });

    const resolved = await useDriveStore.getState().resolveSelectedItems([visible]);

    expect(resolved.map((i) => i.id)).toEqual([2]);
  });

  it('clearSearch réinitialise aussi le compteur et la sélection hors vue recherche', () => {
    resetStore({
      items: [makeFile(1, 'alpha.txt'), makeFile(2, 'beta.txt')],
      localFilter: 'alpha',
      filteredTotalCount: 1,
      selectedIds: new Set([1]),
      selectAllMode: true,
      excludedIds: new Set([2]),
    });

    useDriveStore.getState().clearSearch();

    const s = useDriveStore.getState();
    expect(s.localFilter).toBe('');
    expect(s.filteredTotalCount).toBeNull();
    expect(s.selectedIds.size).toBe(0);
    expect(s.selectAllMode).toBe(false);
    expect(s.excludedIds.size).toBe(0);
  });

  it('recalcule le total après la résolution des orientations vidéo', async () => {
    const portrait = makeFile(1, 'portrait.mp4', 'video', 'video/mp4');
    const landscape = makeFile(2, 'landscape.mp4', 'video', 'video/mp4');
    resetStore({
      items: [portrait, landscape],
      hasMore: true,
      nextCursor: 'c2',
      totalCount: 2,
      totalCountKey: 'drive:1',
      videoOrientationFilter: 'portrait',
      filteredTotalCount: 0,
    });
    let resolveOrientations!: () => void;
    const orientationsReady = new Promise<Record<number, string>>((resolve) => {
      resolveOrientations = () => resolve({ 1: 'portrait', 2: 'landscape' });
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_video_orientations') return orientationsReady;
      if (cmd === 'get_view_all_items') {
        return { items: [portrait, landscape], complete: true };
      }
      return null;
    });

    const pending = useDriveStore.getState().resolveVisibleVideoOrientations();
    resolveOrientations();
    await pending;

    await vi.waitFor(() => expect(useDriveStore.getState().filteredTotalCount).toBe(1));
  });

  it('recalcule le total après la résolution de la qualité vidéo', async () => {
    const hd = makeFile(1, 'hd.mp4', 'video', 'video/mp4');
    const uhd = makeFile(2, 'uhd.mp4', 'video', 'video/mp4');
    resetStore({
      items: [hd, uhd],
      hasMore: true,
      nextCursor: 'c2',
      totalCount: 2,
      totalCountKey: 'drive:1',
      videoQualityFilter: '4k',
      filteredTotalCount: 0,
    });
    let resolveMetadata!: () => void;
    const metadataReady = new Promise<Record<number, { width: number; height: number }>>((resolve) => {
      resolveMetadata = () => resolve({
        1: { width: 1920, height: 1080 },
        2: { width: 3840, height: 2160 },
      });
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_video_metadata') return metadataReady;
      if (cmd === 'get_view_all_items') return { items: [hd, uhd], complete: true };
      return null;
    });

    const pending = useDriveStore.getState().fetchVideoMetadata([1, 2]);
    resolveMetadata();
    await pending;

    await vi.waitFor(() => expect(useDriveStore.getState().filteredTotalCount).toBe(1));
  });

  it('clearSearch préserve la sélection lorsqu’aucun filtre local n’est actif', () => {
    const items = [makeFile(1, 'a.mp4', 'video', 'video/mp4'), makeFile(2, 'b.mp4', 'video', 'video/mp4')];
    resetStore({
      items,
      localFilter: '',
      fileTypeFilter: 'video',
      hasMore: true,
      nextCursor: 'c2',
      totalCountKey: 'drive:1',
      selectedIds: new Set([1]),
      selectAllMode: true,
      excludedIds: new Set([2]),
    });
    invokeMock.mockClear();

    useDriveStore.getState().clearSearch();

    const s = useDriveStore.getState();
    expect(s.selectedIds).toEqual(new Set([1]));
    expect(s.selectAllMode).toBe(true);
    expect(s.excludedIds).toEqual(new Set([2]));
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('coalesce les recalculs déclenchés par une rafale de métadonnées vidéo', async () => {
    vi.useFakeTimers();
    try {
      const uhd = makeFile(1, 'uhd.mp4', 'video', 'video/mp4');
      resetStore({
        items: [uhd],
        hasMore: true,
        nextCursor: 'c2',
        totalCount: 1,
        totalCountKey: 'drive:1',
        videoQualityFilter: '4k',
        filteredTotalCount: 0,
      });
      let getViewCalls = 0;
      invokeMock.mockImplementation(async (cmd: string) => {
        if (cmd === 'get_video_metadata') return { 1: { width: 3840, height: 2160 } };
        if (cmd === 'get_view_all_items') {
          getViewCalls += 1;
          return { items: [uhd], complete: true };
        }
        return null;
      });

      await Promise.all([
        useDriveStore.getState().fetchVideoMetadata([1]),
        useDriveStore.getState().fetchVideoMetadata([1]),
      ]);
      expect(getViewCalls).toBe(0);

      await vi.advanceTimersByTimeAsync(250);
      expect(getViewCalls).toBe(1);
      expect(useDriveStore.getState().filteredTotalCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('exécute le recalcul même pendant un flux continu de métadonnées', async () => {
    vi.useFakeTimers();
    try {
      const items = [
        makeFile(1, 'one.mp4', 'video', 'video/mp4'),
        makeFile(2, 'two.mp4', 'video', 'video/mp4'),
      ];
      resetStore({
        items,
        hasMore: true,
        nextCursor: 'c2',
        totalCount: 2,
        totalCountKey: 'drive:1',
        videoQualityFilter: '4k',
        filteredTotalCount: 0,
      });
      let getViewCalls = 0;
      invokeMock.mockImplementation(async (cmd: string, args: { fileIds: number[] }) => {
        if (cmd === 'get_video_metadata') {
          return Object.fromEntries(
            args.fileIds.map((id) => [id, { width: 3840, height: 2160 }]),
          );
        }
        if (cmd === 'get_view_all_items') {
          getViewCalls += 1;
          return { items, complete: true };
        }
        return null;
      });

      await useDriveStore.getState().fetchVideoMetadata([1]);
      await vi.advanceTimersByTimeAsync(100);
      await useDriveStore.getState().fetchVideoMetadata([2]);
      await vi.advanceTimersByTimeAsync(100);

      expect(getViewCalls).toBe(1);
      expect(useDriveStore.getState().filteredTotalCount).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
