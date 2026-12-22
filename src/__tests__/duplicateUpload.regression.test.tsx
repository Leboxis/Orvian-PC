import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { FileItem } from '../lib/tauri';

const invokeMock = vi.fn();
const openDialogMock = vi.fn();

interface UploadHandlers {
  onImport: () => void;
}

interface DuplicateUploadHandlers {
  onUploadAll: () => void;
  onCancel: () => void;
  nonDuplicateUploadStarted?: boolean;
}

let uploadHandlers: UploadHandlers | undefined;
let duplicateUploadHandlers: DuplicateUploadHandlers | undefined;

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn(async () => () => {}) }),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...args: unknown[]) => openDialogMock(...args),
}));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn(async () => null) }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn(async () => {}) }));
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
vi.mock('../components/BulkActionBar', () => ({ BulkActionBar: () => null }));
vi.mock('../components/ContextMenu', () => ({ ContextMenu: () => null }));
vi.mock('../components/ConfirmTrashModal', () => ({ ConfirmTrashModal: () => null }));
vi.mock('../components/FileGrid', () => ({ FileGrid: () => null }));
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

async function renderApp() {
  await act(async () => {
    render(<App />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  invokeMock.mockReset();
  openDialogMock.mockReset();
  uploadHandlers = undefined;
  duplicateUploadHandlers = undefined;
  useDriveStore.setState(initialDriveState, true);
  usePrefsStore.setState(initialPrefsState, true);
  useDriveStore.setState({
    authenticated: true,
    authChecked: true,
    view: 'drive',
    viewMode: 'grid',
    items: [],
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

describe('Envoi avec doublons', () => {
  it('laisse partir les fichiers sans doublon pendant la confirmation', async () => {
    const refreshAfterMutation = vi.fn().mockResolvedValue(undefined);
    useDriveStore.setState({ refreshAfterMutation });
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
