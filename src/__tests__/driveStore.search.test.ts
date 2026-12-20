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
import type { FileItem, PagedFiles } from '../lib/tauri';

function makeFile(id: number, name: string): FileItem {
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
  };
}

function page(files: FileItem[], hasMore = false, cursor: string | null = null): PagedFiles {
  return {
    files,
    cursor,
    has_more: hasMore,
    total_count: hasMore ? null : files.length,
    total_complete: !hasMore,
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
    breadcrumbs: [{ id: 1, name: 'Mon Drive' }],
    rootFolder: { id: 1, name: 'Mon Drive' },
    selectedIds: new Set<number>(),
    selectAllMode: false,
    excludedIds: new Set<number>(),
    ...patch,
  });
}

describe('recherche distante — régressions', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    resetStore();
  });

  it('interroge toutes les branches OU et leurs pages suivantes', async () => {
    const calls: { query: string; cursor: string | null }[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: { query: string; cursor: string | null }) => {
      if (cmd !== 'search_files') return null;
      calls.push({ query: args.query, cursor: args.cursor });
      const branch = args.query;
      const id = branch.charCodeAt(0) * 10 + (args.cursor === null ? 1 : 2);
      const name = `${branch} ${args.cursor === null ? 'one' : 'two'}.txt`;
      return args.cursor === null
        ? page([makeFile(id, name)], true, `${branch}-next`)
        : page([makeFile(id, name)]);
    });

    await useDriveStore.getState().runRemoteSearch('a | b | c | d');

    expect(calls.map((call) => call.query)).toEqual(['a', 'b', 'c', 'd']);
    expect(useDriveStore.getState().items).toHaveLength(4);
    expect(useDriveStore.getState().hasMore).toBe(true);

    await useDriveStore.getState().loadMore();

    expect(calls.map((call) => call.query)).toEqual(['a', 'b', 'c', 'd', 'a', 'b', 'c', 'd']);
    expect(useDriveStore.getState().items).toHaveLength(8);
    expect(useDriveStore.getState().hasMore).toBe(false);
    expect(useDriveStore.getState().nextCursor).toBeNull();
    expect(useDriveStore.getState().totalCountComplete).toBe(true);
  });

  it('utilise un tri local au lieu d’envoyer un champ non supporté à la recherche', async () => {
    resetStore({ sortBy: 'name', sortDir: 'asc' });
    let received: Record<string, unknown> | undefined;
    invokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd !== 'search_files') return null;
      received = args;
      return page([makeFile(2, 'b query.txt'), makeFile(1, 'a query.txt')]);
    });

    await useDriveStore.getState().runRemoteSearch('query');

    expect(received).toMatchObject({ orderBy: null, orderDir: null });
    expect(useDriveStore.getState().items.map((item) => item.name)).toEqual([
      'a query.txt',
      'b query.txt',
    ]);
  });

  it('conserve le tri last_modified_at supporté par l’API', async () => {
    resetStore({ sortBy: 'last_modified_at', sortDir: 'desc' });
    let received: Record<string, unknown> | undefined;
    invokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd !== 'search_files') return null;
      received = args;
      return page([]);
    });

    await useDriveStore.getState().runRemoteSearch('query');

    expect(received).toMatchObject({ orderBy: 'last_modified_at', orderDir: 'desc' });
  });

  it('trie globalement les branches OU par date', async () => {
    resetStore({ sortBy: 'last_modified_at', sortDir: 'asc' });
    invokeMock.mockImplementation(async (cmd: string, args: { query: string }) => {
      if (cmd !== 'search_files') return null;
      if (args.query === 'a') {
        return page([{ ...makeFile(1, 'a.txt'), last_modified_at: 20 }]);
      }
      return page([{ ...makeFile(2, 'b.txt'), last_modified_at: 10 }]);
    });

    await useDriveStore.getState().runRemoteSearch('a | b');

    expect(useDriveStore.getState().items.map((item) => item.id)).toEqual([2, 1]);
  });

  it('active la sélection virtuelle OU et agrège les branches sans doublons', async () => {
    const items = [makeFile(1, 'a.txt'), makeFile(2, 'b.txt')];
    resetStore({
      view: 'search',
      searchQuery: 'a | b',
      items,
      hasMore: true,
      nextCursor: JSON.stringify([
        { query: 'a', cursor: 'ca', hasMore: true, extensions: null },
        { query: 'b', cursor: 'cb', hasMore: true, extensions: null },
      ]),
    });

    const getViewCalls: string[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: { query: string }) => {
      if (cmd !== 'get_view_all_items') return null;
      getViewCalls.push(args.query);
      if (args.query === 'a') {
        return {
          items: [makeFile(1, 'a.txt'), makeFile(3, 'a2.txt')],
          complete: true,
        };
      }
      return {
        items: [makeFile(2, 'b.txt'), makeFile(3, 'a2.txt'), makeFile(4, 'b2.txt')],
        complete: false,
      };
    });

    useDriveStore.getState().selectAll(items);
    expect(useDriveStore.getState().selectAllMode).toBe(true);
    useDriveStore.getState().toggleSelect(2);

    const resolved = await useDriveStore.getState().resolveSelectedItems(items);
    expect(getViewCalls).toEqual(['a', 'b']);
    expect(resolved.map((i) => i.id)).toEqual([1, 3, 4]);
    expect(useDriveStore.getState().totalCountComplete).toBe(false);
  });

  it('expose les erreurs de pagination et permet un retry explicite', async () => {
    resetStore({
      view: 'search',
      searchQuery: 'query',
      searchApiQuery: 'query',
      hasMore: true,
      nextCursor: 'next',
    });
    let shouldFail = true;
    invokeMock.mockImplementation(async () => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error('réseau indisponible');
      }
      return page([makeFile(3, 'next query.txt')]);
    });

    await useDriveStore.getState().loadMore();

    expect(useDriveStore.getState().error).toContain('réseau indisponible');
    expect(useDriveStore.getState().loadingMore).toBe(false);
    expect(useDriveStore.getState().apiError?.message).toContain('réseau indisponible');
    const retry = useDriveStore.getState().apiError?.retry;
    if (!retry) throw new Error('Retry de pagination manquant');

    useDriveStore.getState().clearApiError();
    await retry();
    await vi.waitFor(() => expect(useDriveStore.getState().items).toHaveLength(1));
    expect(useDriveStore.getState().error).toBeNull();
    expect(useDriveStore.getState().apiError).toBeNull();
  });

  it('réapplique le filtre de phrase exacte à partir de la page 2 (Bug 1)', async () => {
    invokeMock.mockImplementation(async (cmd: string, args: { cursor: string | null }) => {
      if (cmd !== 'search_files') return null;
      if (args.cursor === null) {
        return page([makeFile(1, 'my kayla jane.mp4')], true, 'p2');
      }
      return page([makeFile(2, 'jane kayla.mp4'), makeFile(3, 'best kayla jane.mp4')]);
    });

    await useDriveStore.getState().runRemoteSearch('"kayla jane"');
    expect(useDriveStore.getState().items.map((i) => i.id)).toEqual([1]);

    await useDriveStore.getState().loadMore();
    expect(useDriveStore.getState().items.map((i) => i.id)).toEqual([1, 3]);
  });

  it('envoie une requête d’index vide pour .pdf et -trailer (Bug 2)', async () => {
    const indexQueries: { query: string | null; extensions: string[] | null }[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: { query: string | null; extensions: string[] | null }) => {
      if (cmd === 'get_view_all_items') {
        indexQueries.push({ query: args.query, extensions: args.extensions });
        return { items: [], complete: true };
      }
      return null;
    });

    resetStore({
      view: 'search',
      searchQuery: '.pdf',
      searchApiQuery: '',
      items: [makeFile(1, 'a.pdf')],
      hasMore: true,
      nextCursor: 'p2',
      selectAllMode: true,
    });
    await useDriveStore.getState().resolveSelectedItems([makeFile(1, 'a.pdf')]);

    resetStore({
      view: 'search',
      searchQuery: '-trailer',
      searchApiQuery: '',
      items: [makeFile(2, 'movie.mp4')],
      hasMore: true,
      nextCursor: 'p2',
      selectAllMode: true,
    });
    await useDriveStore.getState().resolveSelectedItems([makeFile(2, 'movie.mp4')]);

    expect(indexQueries).toEqual([
      { query: '', extensions: ['pdf'] },
      { query: '', extensions: null },
    ]);
  });

  it('envoie et filtre les extensions par branche OU sur page 1 et page 2 (Bug 3)', async () => {
    const calls: { query: string; cursor: string | null; extensions: string[] | null }[] = [];
    invokeMock.mockImplementation(
      async (
        cmd: string,
        args: { query: string; cursor: string | null; extensions: string[] | null },
      ) => {
        if (cmd !== 'search_files') return null;
        calls.push({ query: args.query, cursor: args.cursor, extensions: args.extensions });
        if (args.query === 'foo') {
          return args.cursor === null
            ? page([makeFile(1, 'foo.mp4'), makeFile(2, 'foo.jpg')], true, 'f2')
            : page([makeFile(3, 'foo2.mp4'), makeFile(4, 'foo2.jpg')]);
        }
        return args.cursor === null
          ? page([makeFile(5, 'bar.jpg'), makeFile(6, 'bar.mp4')], true, 'b2')
          : page([makeFile(7, 'bar2.jpg'), makeFile(8, 'bar2.mp4')]);
      },
    );

    await useDriveStore.getState().runRemoteSearch('foo mp4 | bar jpg');
    expect(calls).toEqual([
      { query: 'foo', cursor: null, extensions: ['mp4'] },
      { query: 'bar', cursor: null, extensions: ['jpg'] },
    ]);
    expect(useDriveStore.getState().items.map((i) => i.name).sort()).toEqual(['bar.jpg', 'foo.mp4']);

    await useDriveStore.getState().loadMore();
    expect(calls.slice(2)).toEqual([
      { query: 'foo', cursor: 'f2', extensions: ['mp4'] },
      { query: 'bar', cursor: 'b2', extensions: ['jpg'] },
    ]);
    expect(useDriveStore.getState().items.map((i) => i.name).sort()).toEqual([
      'bar.jpg',
      'bar2.jpg',
      'foo.mp4',
      'foo2.mp4',
    ]);
  });

  it('pagine les grands dossiers Drive via list_folder_page (Bug 4)', async () => {
    resetStore({
      view: 'drive',
      breadcrumbs: [{ id: 42, name: 'Gros Dossier' }],
      items: [makeFile(1, 'a.txt')],
      hasMore: true,
      nextCursor: 'c2',
    });
    const listPageCalls: Record<string, unknown>[] = [];
    invokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === 'list_folder_page') {
        listPageCalls.push(args);
        return page([makeFile(2, 'b.txt')], false, null);
      }
      return null;
    });

    await useDriveStore.getState().loadMore();
    expect(listPageCalls).toEqual([
      { dirId: 42, cursor: 'c2', orderBy: 'default', orderDir: 'desc', limit: 1000 },
    ]);
    expect(useDriveStore.getState().items.map((i) => i.id)).toEqual([1, 2]);
    expect(useDriveStore.getState().hasMore).toBe(false);
    expect(useDriveStore.getState().totalCountComplete).toBe(true);
  });

  it('ne force pas totalCountComplete à true si l’index est plafonné (Bug 6)', async () => {
    resetStore({
      view: 'search',
      searchQuery: 'video',
      searchApiQuery: 'video',
      items: [makeFile(1, 'video1.mp4')],
      hasMore: true,
      nextCursor: 'p2',
      totalCountKey: 'search:all:0:video::',
      totalCountComplete: false,
      selectAllMode: true,
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_view_all_items') {
        return {
          items: [makeFile(1, 'video1.mp4'), makeFile(2, 'video2.mp4')],
          complete: false,
        };
      }
      return null;
    });

    await useDriveStore.getState().resolveSelectedItems([makeFile(1, 'video1.mp4')]);
    expect(useDriveStore.getState().totalCountComplete).toBe(false);
    expect(useDriveStore.getState().totalCount).toBe(2);
  });

  it('trie globalement une recherche paginée via get_view_all_items (Limite 2)', async () => {
    resetStore({ sortBy: 'name', sortDir: 'asc' });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_files') {
        return page([makeFile(2, 'z query.txt'), makeFile(1, 'm query.txt')], true, 'p2');
      }
      if (cmd === 'get_view_all_items') {
        return {
          items: [
            makeFile(2, 'z query.txt'),
            makeFile(1, 'm query.txt'),
            makeFile(3, 'a query.txt'),
          ],
          complete: true,
        };
      }
      return null;
    });

    await useDriveStore.getState().runRemoteSearch('query');
    await vi.waitFor(() =>
      expect(useDriveStore.getState().items.map((item) => item.name)).toEqual([
        'a query.txt',
        'm query.txt',
        'z query.txt',
      ]),
    );
    expect(useDriveStore.getState().totalCountComplete).toBe(true);
    expect(useDriveStore.getState().hasMore).toBe(false);
  });
});
