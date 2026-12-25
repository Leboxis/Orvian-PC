import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

import { SearchBar } from '../components/SearchBar';
import { FileGrid } from '../components/FileGrid';
import { FileList } from '../components/FileList';
import { MAX_AUTO_LOAD_EMPTY_PAGES, useAutoLoadFilteredEmpty } from '../hooks/useAutoLoadFilteredEmpty';
import { useDriveStore } from '../stores/driveStore';

function AutoLoadHarness(props: {
  contextKey: string;
  visibleCount: number;
  hasMore: boolean;
  loading?: boolean;
  loadingMore?: boolean;
  error?: string | null;
  onLoadMore: () => void;
}) {
  useAutoLoadFilteredEmpty({
    contextKey: props.contextKey,
    visibleCount: props.visibleCount,
    hasMore: props.hasMore,
    loading: props.loading ?? false,
    loadingMore: props.loadingMore ?? false,
    error: props.error ?? null,
    onLoadMore: props.onLoadMore,
  });
  return null;
}

describe('recherche et pagination — régressions UI', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useDriveStore.setState({
      view: 'drive',
      authChecked: true,
      items: [],
      loading: false,
      loadingMore: false,
      localFilter: '',
      searchQuery: '',
      searchScope: 'all',
      fileTypeFilter: 'all',
      videoOrientationFilter: 'all',
      videoQualityFilter: 'all',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('lance aussi la recherche distante dès le premier caractère', () => {
    vi.useFakeTimers();
    const runRemoteSearch = vi.fn();
    useDriveStore.setState({
      view: 'search',
      searchQuery: 'SDRIVE',
      localFilter: 'SDRIVE',
      searchOrigin: { view: 'drive', activeCategoryId: null, activeCategoryIds: [] },
      searchScope: 'all',
      runRemoteSearch: runRemoteSearch as never,
      clearSearch: vi.fn() as never,
    });

    render(<SearchBar />);
    fireEvent.change(screen.getByPlaceholderText(/Rechercher dans/i), { target: { value: 'S' } });
    act(() => vi.advanceTimersByTime(300));

    expect(runRemoteSearch).toHaveBeenCalledWith('S');
  });

  it('permet de charger une page filtrée vide sans requête automatique', () => {
    const onListEnd = vi.fn();
    const list = render(
      <FileList
        items={[]}
        hasMore
        onEndReached={onListEnd}
        onOpenItem={vi.fn()}
        onContextMenu={vi.fn()}
      />,
    );
    expect(onListEnd).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(onListEnd).toHaveBeenCalledTimes(1);
    list.unmount();

    const onGridEnd = vi.fn();
    render(
      <FileGrid
        items={[]}
        categories={[]}
        hasMore
        onEndReached={onGridEnd}
        onOpenItem={vi.fn()}
        onContextMenu={vi.fn()}
        onDropMove={vi.fn()}
      />,
    );
    expect(onGridEnd).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Charger plus' }));
    expect(onGridEnd).toHaveBeenCalledTimes(1);
  });

  it('ne relance pas la pagination lorsqu’une erreur est affichée', () => {
    const onListEnd = vi.fn();
    const list = render(
      <FileList
        items={[]}
        hasMore
        error="réseau indisponible"
        onEndReached={onListEnd}
        onOpenItem={vi.fn()}
        onContextMenu={vi.fn()}
      />,
    );
    expect(onListEnd).not.toHaveBeenCalled();
    list.unmount();

    const onGridEnd = vi.fn();
    render(
      <FileGrid
        items={[]}
        categories={[]}
        hasMore
        error="réseau indisponible"
        onEndReached={onGridEnd}
        onOpenItem={vi.fn()}
        onContextMenu={vi.fn()}
        onDropMove={vi.fn()}
      />,
    );
    expect(onGridEnd).not.toHaveBeenCalled();
  });

  it('reprend automatiquement la pagination sur état vide filtré jusqu’à 3 pages max (Limite 3)', () => {
    const onLoadMore = vi.fn();
    const { rerender } = render(
      <AutoLoadHarness contextKey="ctx-1" visibleCount={0} hasMore loadingMore={false} onLoadMore={onLoadMore} />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Simule cycle de chargement -> toujours vide (tentative 2)
    rerender(
      <AutoLoadHarness contextKey="ctx-1" visibleCount={0} hasMore loadingMore onLoadMore={onLoadMore} />,
    );
    rerender(
      <AutoLoadHarness contextKey="ctx-1" visibleCount={0} hasMore loadingMore={false} onLoadMore={onLoadMore} />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    // Tentative 3
    rerender(
      <AutoLoadHarness contextKey="ctx-1" visibleCount={0} hasMore loadingMore onLoadMore={onLoadMore} />,
    );
    rerender(
      <AutoLoadHarness contextKey="ctx-1" visibleCount={0} hasMore loadingMore={false} onLoadMore={onLoadMore} />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(MAX_AUTO_LOAD_EMPTY_PAGES);

    // Au-delà du plafond : stoppe la reprise automatique
    rerender(
      <AutoLoadHarness contextKey="ctx-1" visibleCount={0} hasMore loadingMore onLoadMore={onLoadMore} />,
    );
    rerender(
      <AutoLoadHarness contextKey="ctx-1" visibleCount={0} hasMore loadingMore={false} onLoadMore={onLoadMore} />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(MAX_AUTO_LOAD_EMPTY_PAGES);

    // Changement de filtre/contexte -> compteur réinitialisé
    rerender(
      <AutoLoadHarness contextKey="ctx-2" visibleCount={0} hasMore loadingMore={false} onLoadMore={onLoadMore} />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(MAX_AUTO_LOAD_EMPTY_PAGES + 1);

    // En cas d'erreur -> jamais de reprise automatique
    rerender(
      <AutoLoadHarness
        contextKey="ctx-3"
        visibleCount={0}
        hasMore
        loadingMore={false}
        error="erreur réseau"
        onLoadMore={onLoadMore}
      />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(MAX_AUTO_LOAD_EMPTY_PAGES + 1);
  });
});
