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
});
