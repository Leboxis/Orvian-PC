import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { FileGrid } from '../components/FileGrid';
import { NavigationTabBar } from '../components/NavigationTabBar';
import { useNavigationTabs } from '../hooks/useNavigationTabs';
import { captureNavigationTabSnapshot } from '../lib/navigationTabs';
import { api, type FileItem, type PagedFiles } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: () => ({
    getVirtualItems: () => [{ index: 0, key: 0, start: 0, size: 245 }],
    getTotalSize: () => 245,
    measure: vi.fn(),
    scrollToIndex: vi.fn(),
  }),
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const emptyPage: PagedFiles = {
  files: [],
  cursor: null,
  has_more: false,
  total_count: 0,
  total_complete: true,
};

const lateFile: FileItem = {
  id: 9001,
  name: 'réponse-tardive.txt',
  type: 'file',
  has_thumbnail: false,
  is_favorite: false,
  categories: [],
};

describe('navigation par onglets', () => {
  beforeEach(() => {
    useDriveStore.setState({
      authenticated: true,
      authChecked: true,
      view: 'drive',
      rootFolder: { id: 1, name: 'Mon Drive' },
      breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
      folderOrigin: null,
      trashBreadcrumbs: [],
      items: [],
      loading: false,
      loadingMore: false,
      hasMore: false,
      nextCursor: null,
      totalCount: 0,
      totalCountComplete: true,
      totalCountKey: 'drive:1',
      filteredTotalCount: null,
      error: null,
      sortBy: 'default',
      sortDir: 'asc',
      fileTypeFilter: 'all',
      videoOrientationFilter: 'all',
      videoQualityFilter: 'all',
      viewMode: 'grid',
      localFilter: '',
      searchQuery: '',
      searchApiQuery: '',
      searchClientMatch: false,
      searchScope: 'all',
      searchDirectoryId: null,
      searchDirectoryName: null,
      searchOrigin: null,
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
      focusedId: null,
      revealItemId: null,
      quickLookId: null,
      quickLookAdHoc: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("conserve l'emplacement, les filtres et la sélection de chaque onglet", async () => {
    vi.spyOn(api, 'listFolder').mockResolvedValue(emptyPage);
    const { result } = renderHook(() => useNavigationTabs(true));
    const firstTabId = result.current.activeTabId;

    await act(async () => {
      result.current.openInNewTab({ id: 1002, name: 'Projets' });
      await Promise.resolve();
    });
    await waitFor(() => expect(useDriveStore.getState().loading).toBe(false));
    const secondTabId = result.current.activeTabId;
    expect(result.current.tabs).toHaveLength(2);
    expect(useDriveStore.getState().breadcrumbs.at(-1)?.name).toBe('Projets');

    act(() => {
      useDriveStore.setState({
        localFilter: 'factures',
        sortBy: 'name',
        selectedIds: new Set([1002]),
      });
    });
    act(() => result.current.activateTab(firstTabId));
    expect(useDriveStore.getState().breadcrumbs.at(-1)?.id).toBe(1);
    expect(useDriveStore.getState().localFilter).toBe('');
    expect(useDriveStore.getState().selectedIds.size).toBe(0);

    act(() => result.current.activateTab(secondTabId));
    expect(useDriveStore.getState().breadcrumbs.at(-1)?.name).toBe('Projets');
    expect(useDriveStore.getState().localFilter).toBe('factures');
    expect(useDriveStore.getState().sortBy).toBe('name');
    expect(useDriveStore.getState().selectedIds.has(1002)).toBe(true);
  });

  it("ignore une réponse lente arrivée après la bascule vers un autre onglet", async () => {
    const pending = deferred<typeof emptyPage>();
    vi.spyOn(api, 'listFolder').mockImplementation((dirId) =>
      dirId === 2003 ? pending.promise : Promise.resolve(emptyPage),
    );
    const { result } = renderHook(() => useNavigationTabs(true));
    const firstTabId = result.current.activeTabId;

    act(() => result.current.openInNewTab({ id: 2003, name: 'Lent' }));
    expect(useDriveStore.getState().breadcrumbs.at(-1)?.id).toBe(2003);
    act(() => result.current.activateTab(firstTabId));
    expect(useDriveStore.getState().breadcrumbs.at(-1)?.id).toBe(1);

    await act(async () => {
      pending.resolve({ ...emptyPage, files: [lateFile], total_count: 1 });
      await pending.promise;
      await Promise.resolve();
    });

    expect(useDriveStore.getState().breadcrumbs.at(-1)?.id).toBe(1);
    expect(useDriveStore.getState().items).toEqual([]);
    expect(result.current.tabs).toHaveLength(2);
  });

  it('réorganise et ferme les onglets sans fermer le dernier', async () => {
    vi.spyOn(api, 'listFolder').mockResolvedValue(emptyPage);
    const { result } = renderHook(() => useNavigationTabs(true));
    const firstTabId = result.current.activeTabId;

    await act(async () => {
      result.current.openInNewTab({ id: 3002, name: 'Deux' });
      await Promise.resolve();
    });
    const secondTabId = result.current.activeTabId;
    await act(async () => {
      result.current.openInNewTab({ id: 3003, name: 'Trois' });
      await Promise.resolve();
    });
    const thirdTabId = result.current.activeTabId;

    act(() => result.current.reorderTabs(thirdTabId, firstTabId));
    expect(result.current.tabs.map((tab) => tab.id)).toEqual([
      thirdTabId,
      firstTabId,
      secondTabId,
    ]);

    act(() => result.current.closeTab(thirdTabId));
    expect(result.current.tabs.map((tab) => tab.id)).toEqual([firstTabId, secondTabId]);
    expect(result.current.activeTabId).toBe(firstTabId);

    act(() => result.current.closeTab(secondTabId));
    act(() => result.current.closeTab(firstTabId));
    expect(result.current.tabs.map((tab) => tab.id)).toEqual([firstTabId]);
    expect(result.current.activeTabId).toBe(firstTabId);
  });

  it("expose des onglets accessibles et transmet leurs actions", () => {
    const snapshot = captureNavigationTabSnapshot(useDriveStore.getState());
    const tabs = [
      { id: 'tab-a', snapshot },
      {
        id: 'tab-b',
        snapshot: {
          ...snapshot,
          breadcrumbs: [
            { id: 1, name: 'Mon Drive' },
            { id: 4002, name: 'Projets' },
          ],
        },
      },
    ];
    const onActivate = vi.fn();
    const onClose = vi.fn();
    const onNewTab = vi.fn();
    const onReorder = vi.fn();
    render(
      <NavigationTabBar
        tabs={tabs}
        activeTabId="tab-a"
        categories={[]}
        showCloseButtons
        onActivate={onActivate}
        onClose={onClose}
        onNewTab={onNewTab}
        onReorder={onReorder}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Projets' }));
    expect(onActivate).toHaveBeenCalledWith('tab-b');
    fireEvent.click(screen.getByRole('button', { name: "Fermer l'onglet Projets" }));
    expect(onClose).toHaveBeenCalledWith('tab-b');
    fireEvent.click(screen.getByRole('button', { name: 'Nouvel onglet' }));
    expect(onNewTab).toHaveBeenCalledOnce();

    const dataTransfer = {
      types: ['application/x-orvian-tab-id'],
      setData: vi.fn(),
      getData: vi.fn(() => 'tab-a'),
      effectAllowed: 'move',
      dropEffect: 'move',
    };
    fireEvent.drop(screen.getByRole('tab', { name: 'Projets' }).parentElement!, {
      dataTransfer,
    });
    expect(onReorder).toHaveBeenCalledWith('tab-a', 'tab-b');
  });

  it('réorganise les onglets en cliquant-maintenant puis en glissant', () => {
    const snapshot = captureNavigationTabSnapshot(useDriveStore.getState());
    const tabs = [
      { id: 'tab-a', snapshot },
      {
        id: 'tab-b',
        snapshot: {
          ...snapshot,
          breadcrumbs: [
            { id: 1, name: 'Mon Drive' },
            { id: 4002, name: 'Projets' },
          ],
        },
      },
    ];
    const onReorder = vi.fn();
    render(
      <NavigationTabBar
        tabs={tabs}
        activeTabId="tab-a"
        categories={[]}
        showCloseButtons
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onNewTab={vi.fn()}
        onReorder={onReorder}
      />,
    );

    const tabA = screen.getByRole('tab', { name: 'Mon Drive' }).parentElement!;
    const tabB = screen.getByRole('tab', { name: 'Projets' }).parentElement!;
    vi.spyOn(tabA, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 128,
      width: 128,
      top: 0,
      bottom: 28,
      height: 28,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(tabB, 'getBoundingClientRect').mockReturnValue({
      left: 132,
      right: 260,
      width: 128,
      top: 0,
      bottom: 28,
      height: 28,
      x: 132,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent(
      tabA,
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 60 }),
    );
    fireEvent(
      tabA,
      new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 210 }),
    );
    fireEvent(
      tabA,
      new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 210 }),
    );
    expect(onReorder).toHaveBeenCalledWith('tab-a', 'tab-b');
  });

  it('ouvre un dossier dans un nouvel onglet avec Ctrl+clic ou le clic molette', () => {
    const folder: FileItem = {
      id: 4002,
      name: 'Projets',
      type: 'dir',
      has_thumbnail: false,
      is_favorite: false,
      categories: [],
    };
    const onOpenItem = vi.fn();
    render(
      <FileGrid
        items={[folder]}
        categories={[]}
        newTabEnabled
        onOpenItem={onOpenItem}
        onContextMenu={vi.fn()}
        onDropMove={vi.fn()}
      />,
    );

    const card = screen.getByRole('gridcell');
    fireEvent.click(card, { ctrlKey: true });
    expect(onOpenItem).toHaveBeenLastCalledWith(folder, { newTab: true });
    fireEvent(card, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
    expect(onOpenItem).toHaveBeenLastCalledWith(folder, { newTab: true });
    expect(onOpenItem).toHaveBeenCalledTimes(2);
  });

  it('isole les tirages aléatoires terminés après une bascule', async () => {
    const oldPick = deferred<FileItem | null>();
    const newPick = deferred<FileItem | null>();
    vi.spyOn(api, 'listFolder').mockResolvedValue({
      ...emptyPage,
      cursor: 'next',
      has_more: true,
      total_count: null,
      total_complete: false,
    });
    vi.spyOn(api, 'pickRandomMedia')
      .mockImplementationOnce(() => oldPick.promise)
      .mockImplementationOnce(() => newPick.promise);
    useDriveStore.setState({ hasMore: true, items: [], pickingRandom: false });
    const { result } = renderHook(() => useNavigationTabs(true));

    let oldPickPromise!: Promise<void>;
    act(() => {
      oldPickPromise = useDriveStore.getState().openRandomMedia();
    });
    expect(useDriveStore.getState().pickingRandom).toBe(true);

    await act(async () => {
      result.current.openInNewTab({ id: 5001, name: 'Nouveau' });
      await Promise.resolve();
    });
    await waitFor(() => expect(useDriveStore.getState().loading).toBe(false));
    expect(useDriveStore.getState().pickingRandom).toBe(false);

    let newPickPromise!: Promise<void>;
    act(() => {
      newPickPromise = useDriveStore.getState().openRandomMedia();
    });
    expect(useDriveStore.getState().pickingRandom).toBe(true);

    await act(async () => {
      oldPick.resolve(null);
      await oldPickPromise;
    });
    expect(useDriveStore.getState().pickingRandom).toBe(true);

    await act(async () => {
      newPick.resolve(null);
      await newPickPromise;
    });
    expect(useDriveStore.getState().pickingRandom).toBe(false);
  });
});
