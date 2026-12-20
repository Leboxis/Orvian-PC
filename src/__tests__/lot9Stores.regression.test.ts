import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileItem } from '../lib/tauri';

const invokeMock = vi.fn();
const checkMock = vi.fn();
const relaunchMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: (...args: unknown[]) => checkMock(...args),
}));

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: (...args: unknown[]) => relaunchMock(...args),
}));

import { useDriveStore } from '../stores/driveStore';
import { useUpdateStore } from '../stores/updateStore';

const initialDriveState = useDriveStore.getState();

function makeFile(
  id: number,
  name: string,
  extensionType = 'image',
  categories: FileItem['categories'] = [],
): FileItem {
  return {
    id,
    name,
    type: 'file',
    size: 100,
    has_thumbnail: true,
    mime_type: extensionType === 'image' ? 'image/jpeg' : 'video/mp4',
    extension_type: extensionType,
    is_favorite: false,
    categories,
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeUpdate(version: string) {
  return {
    version,
    body: null,
    close: vi.fn().mockResolvedValue(undefined),
    downloadAndInstall: vi.fn().mockResolvedValue(undefined),
  };
}

beforeEach(async () => {
  invokeMock.mockReset();
  checkMock.mockReset();
  relaunchMock.mockReset();
  relaunchMock.mockResolvedValue(undefined);
  useDriveStore.setState(initialDriveState, true);

  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    value: {},
    configurable: true,
  });
  useUpdateStore.setState({
    status: 'idle',
    version: null,
    notes: null,
    progress: null,
    error: null,
    dismissed: false,
  });
  checkMock.mockResolvedValueOnce(null);
  await useUpdateStore.getState().checkForUpdate(true);
  checkMock.mockReset();
});

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  useDriveStore.setState(initialDriveState, true);
});

describe('Lot 9 — périmètre du média aléatoire', () => {
  it('utilise le dossier courant d’une recherche scopée Drive', async () => {
    useDriveStore.setState({
      view: 'search',
      items: [],
      hasMore: true,
      searchQuery: 'rapport',
      searchScope: 'folder',
      searchDirectoryId: 42,
      searchDirectoryName: 'Documents',
      searchOrigin: { view: 'drive', activeCategoryId: null, activeCategoryIds: [] },
    });
    let received: Record<string, unknown> | undefined;
    invokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd !== 'pick_random_media') return null;
      received = args;
      return makeFile(99, 'photo.jpg');
    });

    await useDriveStore.getState().openRandomMedia();

    expect(received).toMatchObject({
      view: 'search',
      dirId: 42,
      query: 'rapport',
      searchScope: null,
    });
  });

  it('convertit une recherche de dossier originaire de la Corbeille en portée trash', async () => {
    useDriveStore.setState({
      view: 'search',
      items: [],
      hasMore: true,
      searchQuery: 'rapport',
      searchScope: 'folder',
      searchDirectoryId: 42,
      searchOrigin: { view: 'trash', activeCategoryId: null, activeCategoryIds: [] },
    });
    let received: Record<string, unknown> | undefined;
    invokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd !== 'pick_random_media') return null;
      received = args;
      return makeFile(99, 'photo.jpg');
    });

    await useDriveStore.getState().openRandomMedia();

    expect(received).toMatchObject({
      view: 'search',
      dirId: null,
      searchScope: 'trash',
    });
  });

  it('utilise le sous-dossier courant de la Corbeille', async () => {
    useDriveStore.setState({
      view: 'trash',
      items: [],
      hasMore: true,
      trashBreadcrumbs: [
        { id: 0, name: 'Corbeille' },
        { id: 88, name: 'Archives' },
      ],
    });
    let received: Record<string, unknown> | undefined;
    invokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd !== 'pick_random_media') return null;
      received = args;
      return makeFile(99, 'photo.jpg');
    });

    await useDriveStore.getState().openRandomMedia();

    expect(received).toMatchObject({
      view: 'trash',
      dirId: 88,
      searchScope: null,
    });
  });

  it('tirage dans tout le périmètre multi-catégories au lieu de la première catégorie', async () => {
    const intersection = makeFile(10, 'intersection.jpg', 'image', [
      { category_id: 2 },
      { category_id: 5 },
    ]);
    useDriveStore.setState({
      view: 'categories',
      activeCategoryId: 2,
      activeCategoryIds: [2, 5],
      items: [],
      hasMore: true,
    });
    let indexArgs: Record<string, unknown> | undefined;
    let randomArgs: Record<string, unknown> | undefined;
    invokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === 'get_view_all_items') {
        indexArgs = args;
        return { items: [intersection], complete: true };
      }
      if (cmd === 'pick_random_media') {
        randomArgs = args;
        return makeFile(99, 'mauvaise-categorie.jpg');
      }
      return null;
    });
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);

    try {
      await useDriveStore.getState().openRandomMedia();
    } finally {
      randomSpy.mockRestore();
    }

    expect(indexArgs).toMatchObject({
      view: 'categories_cross',
      categoryIds: [2, 5],
    });
    expect(randomArgs).toBeUndefined();
    expect(useDriveStore.getState().quickLookId).toBe(10);
  });
});

describe('Lot 9 — concurrence du updater', () => {
  it('ne démarre pas installAndRestart pendant une vérification', async () => {
    const first = makeUpdate('1.0.0');
    checkMock.mockResolvedValueOnce(first);
    await useUpdateStore.getState().checkForUpdate(false);
    expect(useUpdateStore.getState().status).toBe('available');

    const verification = deferred<unknown>();
    checkMock.mockReturnValueOnce(verification.promise);
    const checking = useUpdateStore.getState().checkForUpdate(false);
    expect(useUpdateStore.getState().status).toBe('checking');

    await useUpdateStore.getState().installAndRestart();
    verification.resolve(null);
    await checking;

    expect(first.downloadAndInstall).not.toHaveBeenCalled();
  });

  it('ignore un check qui résout après le début d’un téléchargement', async () => {
    const first = makeUpdate('1.0.0');
    const second = makeUpdate('2.0.0');
    checkMock.mockResolvedValueOnce(first);
    await useUpdateStore.getState().checkForUpdate(false);

    const verification = deferred<unknown>();
    checkMock.mockReturnValueOnce(verification.promise);
    const checking = useUpdateStore.getState().checkForUpdate(false);
    useUpdateStore.setState({ status: 'downloading', progress: 25 });
    verification.resolve(second);
    await checking;

    expect(useUpdateStore.getState().status).toBe('downloading');
    expect(useUpdateStore.getState().progress).toBe(25);
    expect(first.close).not.toHaveBeenCalled();
    expect(second.close).toHaveBeenCalledTimes(1);
  });
});
