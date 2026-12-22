import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { FileItem } from '../lib/tauri';

const invokeMock = vi.fn();
const openDialogMock = vi.fn();

interface BulkHandlers {
  onToggleCategory: (categoryId: number, assign: boolean) => void;
  onToggleFavorite: (favorite: boolean) => void;
  onRestore: () => void;
  onTrash: () => void;
}

interface ContextHandlers {
  onToggleCategory: (categoryId: number, assign: boolean) => void;
  onToggleFavorite: () => void;
  onRestore: () => void;
}

interface ConfirmHandlers {
  items: { id: number; name: string }[];
  onConfirm: () => void;
}

interface FileGridHandlers {
  onContextMenu: (item: FileItem, pos: { x: number; y: number }) => void;
}

interface UploadHandlers {
  onImport: () => void;
}

interface DuplicateUploadHandlers {
  onUploadAll: () => void;
  onCancel: () => void;
  nonDuplicateUploadStarted?: boolean;
}

let bulkHandlers: BulkHandlers | undefined;
let contextHandlers: ContextHandlers | undefined;
let confirmHandlers: ConfirmHandlers | undefined;
let fileGridHandlers: FileGridHandlers | undefined;
let uploadHandlers: UploadHandlers | undefined;
let duplicateUploadHandlers: DuplicateUploadHandlers | undefined;

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn(async () => () => {}),
  }),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...args: unknown[]) => openDialogMock(...args),
}));

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: vi.fn(async () => null),
}));

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: vi.fn(async () => {}),
}));

vi.mock('../lib/videoPrewarm', () => ({
  prewarmVideoImmediate: vi.fn(),
  warmProxySessionInfo: vi.fn(),
}));

vi.mock('../components/AppOverlays', () => ({
  ApiErrorToast: () => null,
  UploadFab: (props: UploadHandlers) => {
    uploadHandlers = props;
    return null;
  },
}));

vi.mock('../components/BulkActionBar', () => ({
  BulkActionBar: (props: BulkHandlers) => {
    bulkHandlers = props;
    return null;
  },
}));

vi.mock('../components/ContextMenu', () => ({
  ContextMenu: (props: ContextHandlers) => {
    contextHandlers = props;
    return null;
  },
}));

vi.mock('../components/ConfirmTrashModal', () => ({
  ConfirmTrashModal: (props: ConfirmHandlers) => {
    confirmHandlers = props;
    return null;
  },
}));

vi.mock('../components/FileGrid', () => ({
  FileGrid: (props: FileGridHandlers) => {
    fileGridHandlers = props;
    return null;
  },
}));

vi.mock('../components/FileList', () => ({ FileList: () => null }));
vi.mock('../components/Sidebar', () => ({ Sidebar: () => null }));
vi.mock('../components/SubHeaderBar', () => ({ SubHeaderBar: () => null }));
vi.mock('../components/Topbar', () => ({ Topbar: () => null }));
vi.mock('../components/TransferPill', () => ({ TransferPill: () => null }));
vi.mock('../components/UpdateToast', () => ({ UpdateToast: () => null }));
vi.mock('../components/FileUploadOverlay', () => ({ FileUploadOverlay: () => null }));
vi.mock('../components/FolderColorModal', () => ({ FolderColorModal: () => null }));
vi.mock('../components/FolderPickerModal', () => ({ FolderPickerModal: () => null }));
vi.mock('../components/PromptModal', () => ({ PromptModal: () => null }));
vi.mock('../components/TokenOnboardingModal', () => ({ TokenOnboardingModal: () => null }));
vi.mock('../components/ConfirmDuplicateUploadModal', () => ({
  ConfirmDuplicateUploadModal: (props: DuplicateUploadHandlers) => {
    duplicateUploadHandlers = props;
    return null;
  },
}));

import App from '../App';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';

const initialDriveState = useDriveStore.getState();
const initialPrefsState = usePrefsStore.getState();

function makeFile(id: number, name: string): FileItem {
  return {
    id,
    name,
    type: 'file',
    parent_id: 1,
    size: 100,
    has_thumbnail: false,
    mime_type: 'text/plain',
    extension_type: 'text',
    is_favorite: false,
    categories: [],
  };
}

const emptyFolderPage = { files: [], cursor: null, has_more: false };

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function renderApp() {
  await act(async () => {
    render(<App />);
    await Promise.resolve();
  });
}

async function openContextMenu(item: FileItem) {
  const handlers = fileGridHandlers;
  if (!handlers) throw new Error('FileGrid non initialisé');
  await act(async () => {
    handlers.onContextMenu(item, { x: 10, y: 20 });
  });
}

async function openTrashConfirmation(item: FileItem) {
  useDriveStore.setState({
    view: 'drive',
    items: [item],
    selectedIds: new Set([item.id]),
  });
  await renderApp();
  const handlers = bulkHandlers;
  if (!handlers) throw new Error('BulkActionBar non initialisé');
  await act(async () => {
    handlers.onTrash();
    await Promise.resolve();
  });
  await waitFor(() => expect(confirmHandlers?.items).toHaveLength(1));
}

beforeEach(() => {
  invokeMock.mockReset();
  openDialogMock.mockReset();
  bulkHandlers = undefined;
  contextHandlers = undefined;
  confirmHandlers = undefined;
  fileGridHandlers = undefined;
  uploadHandlers = undefined;
  duplicateUploadHandlers = undefined;

  useDriveStore.setState(initialDriveState, true);
  usePrefsStore.setState(initialPrefsState, true);
  useDriveStore.setState({
    authenticated: true,
    authChecked: true,
    view: 'drive',
    viewMode: 'grid',
    items: [makeFile(1, 'a.txt'), makeFile(2, 'b.txt')],
    categories: [],
    rootFolder: { id: 1, name: 'Mon Drive' },
    breadcrumbs: [{ id: 42, name: 'Destination' }],
    trashBreadcrumbs: [{ id: 0, name: 'Corbeille' }],
    activeCategoryId: null,
    activeCategoryIds: [],
    selectedIds: new Set<number>(),
    selectAllMode: false,
    excludedIds: new Set<number>(),
    focusedId: null,
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: null,
    apiError: null,
    quickLookId: null,
    quickLookAdHoc: null,
    localFilter: '',
    searchQuery: '',
    searchScope: 'all',
    searchOrigin: null,
    fileTypeFilter: 'all',
    videoOrientationFilter: 'all',
    videoQualityFilter: 'all',
    transfers: {},
    bootstrap: vi.fn().mockResolvedValue(undefined),
    refreshCurrent: vi.fn().mockResolvedValue(undefined),
    refreshAfterMutation: vi.fn().mockResolvedValue(undefined),
    refreshTrashCount: vi.fn().mockResolvedValue(undefined),
    optimisticCategory: vi.fn(),
    optimisticFavorite: vi.fn(),
    optimisticRemove: vi.fn(),
  });
  usePrefsStore.setState({
    personalizeOpen: false,
    pinnedSpaces: [],
    loadPrefs: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(() => {
  cleanup();
  useDriveStore.setState(initialDriveState, true);
  usePrefsStore.setState(initialPrefsState, true);
});

const retryCases = [
  {
    name: 'BulkActionBar — catégorie',
    surface: 'bulk',
    action: 'category',
    command: 'set_items_category',
    optimistic: 'optimisticCategory',
  },
  {
    name: 'BulkActionBar — favori',
    surface: 'bulk',
    action: 'favorite',
    command: 'set_items_favorite',
    optimistic: 'optimisticFavorite',
  },
  {
    name: 'BulkActionBar — restauration',
    surface: 'bulk',
    action: 'restore',
    command: 'restore_trash_items',
    optimistic: 'optimisticRemove',
  },
  {
    name: 'ContextMenu — favori',
    surface: 'context',
    action: 'favorite',
    command: 'toggle_favorite',
    optimistic: 'optimisticFavorite',
  },
  {
    name: 'ContextMenu — catégorie',
    surface: 'context',
    action: 'category',
    command: 'set_item_category',
    optimistic: 'optimisticCategory',
  },
  {
    name: 'ContextMenu — restauration',
    surface: 'context',
    action: 'restore',
    command: 'restore_trash_items',
    optimistic: 'optimisticRemove',
  },
] as const;

describe('Lot 9 — retries des mutations', () => {
  it.each(retryCases)('réapplique l’update optimiste au retry : $name', async (config) => {
    const item = makeFile(1, 'a.txt');
    const second = makeFile(2, 'b.txt');
    const optimisticCategory = vi.fn();
    const optimisticFavorite = vi.fn();
    const optimisticRemove = vi.fn();
    const refreshCurrent = vi.fn().mockResolvedValue(undefined);
    const refreshTrashCount = vi.fn().mockResolvedValue(undefined);
    useDriveStore.setState({
      view: config.action === 'restore' ? 'trash' : 'drive',
      items: [item, second],
      selectedIds: config.surface === 'bulk' ? new Set([1, 2]) : new Set<number>(),
      optimisticCategory,
      optimisticFavorite,
      optimisticRemove,
      refreshCurrent,
      refreshTrashCount,
    });
    const optimistic = { optimisticCategory, optimisticFavorite, optimisticRemove }[
      config.optimistic
    ];

    let attempts = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== config.command) return null;
      attempts += 1;
      if (attempts === 1) throw new Error('réseau indisponible');
      return { succeeded: [1], failed: [], cancel_ids: [] };
    });

    await renderApp();
    if (config.surface === 'context') await openContextMenu(item);

    await act(async () => {
      if (config.surface === 'bulk') {
        const handlers = bulkHandlers;
        if (!handlers) throw new Error('BulkActionBar non initialisé');
        if (config.action === 'category') handlers.onToggleCategory(9, true);
        else if (config.action === 'favorite') handlers.onToggleFavorite(true);
        else handlers.onRestore();
      } else {
        const handlers = contextHandlers;
        if (!handlers) throw new Error('ContextMenu non initialisé');
        if (config.action === 'category') handlers.onToggleCategory(9, true);
        else if (config.action === 'favorite') handlers.onToggleFavorite();
        else handlers.onRestore();
      }
      await Promise.resolve();
    });

    await waitFor(() => expect(useDriveStore.getState().apiError?.retry).toBeDefined());
    expect(attempts).toBe(1);
    expect(optimistic).toHaveBeenCalledTimes(1);
    expect(refreshCurrent).toHaveBeenCalledTimes(1);

    const retry = useDriveStore.getState().apiError?.retry;
    if (!retry) throw new Error('Retry manquant');
    await act(async () => {
      useDriveStore.getState().clearApiError();
      retry();
      await Promise.resolve();
    });

    await waitFor(() => expect(attempts).toBe(2));
    expect(optimistic).toHaveBeenCalledTimes(2);
  });

  it('signale les échecs partiels et recharge après un retry de mise à la corbeille', async () => {
    const item = makeFile(7, 'document.txt');
    const optimisticRemove = vi.fn();
    const refreshCurrent = vi.fn().mockResolvedValue(undefined);
    const refreshTrashCount = vi.fn().mockResolvedValue(undefined);
    useDriveStore.setState({ optimisticRemove, refreshCurrent, refreshTrashCount });
    await openTrashConfirmation(item);

    let attempts = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== 'trash_items') return null;
      attempts += 1;
      if (attempts === 1) throw new Error('réseau indisponible');
      return { succeeded: [], failed: [[7, 'refus']], cancel_ids: [] };
    });

    const onConfirm = confirmHandlers?.onConfirm;
    if (!onConfirm) throw new Error('Confirmation non initialisée');
    await act(async () => {
      onConfirm();
      await Promise.resolve();
    });
    await waitFor(() => expect(useDriveStore.getState().apiError?.retry).toBeDefined());
    expect(refreshCurrent).toHaveBeenCalledTimes(1);

    const retry = useDriveStore.getState().apiError?.retry;
    if (!retry) throw new Error('Retry manquant');
    await act(async () => {
      useDriveStore.getState().clearApiError();
      retry();
      await Promise.resolve();
    });

    await waitFor(() => expect(refreshTrashCount).toHaveBeenCalledTimes(1));
    expect(optimisticRemove).toHaveBeenCalledTimes(2);
    expect(refreshCurrent).toHaveBeenCalledTimes(2);
    expect(useDriveStore.getState().apiError?.message).toContain("1 élément(s)");
  });

  it('recharge après un nouvel échec du retry de mise à la corbeille', async () => {
    const item = makeFile(7, 'document.txt');
    const optimisticRemove = vi.fn();
    const refreshCurrent = vi.fn().mockResolvedValue(undefined);
    useDriveStore.setState({ optimisticRemove, refreshCurrent });
    await openTrashConfirmation(item);

    let attempts = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== 'trash_items') return null;
      attempts += 1;
      throw new Error(`échec ${attempts}`);
    });

    const onConfirm = confirmHandlers?.onConfirm;
    if (!onConfirm) throw new Error('Confirmation non initialisée');
    await act(async () => {
      onConfirm();
      await Promise.resolve();
    });
    await waitFor(() => expect(useDriveStore.getState().apiError?.retry).toBeDefined());

    const retry = useDriveStore.getState().apiError?.retry;
    if (!retry) throw new Error('Retry manquant');
    await act(async () => {
      useDriveStore.getState().clearApiError();
      retry();
      await Promise.resolve();
    });

    await waitFor(() => expect(attempts).toBe(2));
    await waitFor(() =>
      expect(useDriveStore.getState().apiError?.message).toMatch(/Impossible/),
    );
    expect(refreshCurrent).toHaveBeenCalledTimes(2);
  });
});

describe('Lot 9 — invalidation après upload', () => {
  it('invalide le dossier destination même si la vue a changé pendant le transfert', async () => {
    const upload = deferred<void>();
    const refreshAfterMutation = vi.fn().mockResolvedValue(undefined);
    useDriveStore.setState({
      items: [],
      breadcrumbs: [{ id: 42, name: 'Destination' }],
      refreshAfterMutation,
    });
    openDialogMock.mockResolvedValue(['/tmp/nouveau.txt']);
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_folder') return emptyFolderPage;
      if (cmd === 'upload_local_paths') return upload.promise;
      return null;
    });

    await renderApp();
    const handlers = uploadHandlers;
    if (!handlers) throw new Error('UploadFab non initialisé');
    await act(async () => {
      handlers.onImport();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(invokeMock.mock.calls.some(([cmd]) => cmd === 'upload_local_paths')).toBe(true),
    );

    act(() => {
      useDriveStore.setState({
        view: 'favorites',
        breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
      });
    });
    await act(async () => {
      upload.resolve();
      await upload.promise;
    });

    await waitFor(() => expect(refreshAfterMutation).toHaveBeenCalledTimes(1));
    expect(refreshAfterMutation).toHaveBeenCalledWith({ invalidateFolderId: 42 });
  });

  it('rafraîchit la destination après un échec pouvant suivre des envois partiels', async () => {
    const refreshAfterMutation = vi.fn().mockResolvedValue(undefined);
    useDriveStore.setState({
      items: [],
      breadcrumbs: [{ id: 42, name: 'Destination' }],
      refreshAfterMutation,
      transfers: {},
    });
    openDialogMock.mockResolvedValue(['/tmp/premier.txt', '/tmp/second.txt']);
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_folder') return emptyFolderPage;
      if (cmd === 'upload_local_paths') throw new Error('connexion perdue');
      return null;
    });

    await renderApp();
    const handlers = uploadHandlers;
    if (!handlers) throw new Error('UploadFab non initialisé');
    await act(async () => {
      handlers.onImport();
      await Promise.resolve();
    });

    await waitFor(() => expect(refreshAfterMutation).toHaveBeenCalledTimes(1));
    expect(refreshAfterMutation).toHaveBeenCalledWith({ invalidateFolderId: 42 });
    expect(
      Object.values(useDriveStore.getState().transfers).some((tx) => tx.status === 'failed'),
    ).toBe(true);
  });

  it('signale une erreur de refresh après un upload terminé', async () => {
    const refreshAfterMutation = vi.fn().mockImplementation(async () => {
      useDriveStore.setState({ error: 'index indisponible' });
    });
    useDriveStore.setState({
      items: [],
      breadcrumbs: [{ id: 42, name: 'Destination' }],
      refreshAfterMutation,
      transfers: {},
      error: null,
      apiError: null,
    });
    openDialogMock.mockResolvedValue(['/tmp/nouveau.txt']);
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'list_folder' ? emptyFolderPage : null,
    );

    await renderApp();
    const handlers = uploadHandlers;
    if (!handlers) throw new Error('UploadFab non initialisé');
    await act(async () => {
      handlers.onImport();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(useDriveStore.getState().apiError?.message).toMatch(/index indisponible/);
    });
  });

  it('laisse partir les fichiers sans doublon pendant la confirmation', async () => {
    const refreshAfterMutation = vi.fn().mockResolvedValue(undefined);
    useDriveStore.setState({
      items: [],
      breadcrumbs: [{ id: 42, name: 'Destination' }],
      refreshAfterMutation,
    });
    openDialogMock.mockResolvedValue(['/tmp/existant.txt', '/tmp/nouveau.txt']);
    invokeMock.mockImplementation(
      async (cmd: string, args?: { cursor?: string; paths?: string[] }) => {
        if (cmd === 'list_folder') {
          return {
            files: [makeFile(1, 'existant.txt')],
            cursor: 'page-2',
            has_more: true,
          };
        }
        if (cmd === 'list_folder_page') {
          expect(args?.cursor).toBe('page-2');
          return { files: [makeFile(2, 'autre.txt')], cursor: null, has_more: false };
        }
        if (cmd === 'upload_local_paths') return null;
        return null;
      },
    );

    await renderApp();
    const handlers = uploadHandlers;
    if (!handlers) throw new Error('UploadFab non initialisé');
    await act(async () => {
      handlers.onImport();
      await Promise.resolve();
    });

    const uploadPaths = () =>
      invokeMock.mock.calls
        .filter(([cmd]) => cmd === 'upload_local_paths')
        .map(([, args]) => (args as { paths: string[] }).paths);
    await waitFor(() => expect(uploadPaths()).toEqual([['/tmp/nouveau.txt']]));
    await waitFor(() => expect(duplicateUploadHandlers?.nonDuplicateUploadStarted).toBe(true));

    await act(async () => {
      duplicateUploadHandlers?.onUploadAll();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(uploadPaths()).toEqual([['/tmp/nouveau.txt'], ['/tmp/existant.txt']]),
    );
  });
});
