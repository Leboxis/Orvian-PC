import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { FileCard } from '../components/FileCard';
import { FileGrid } from '../components/FileGrid';
import { ConfirmDuplicateUploadModal } from '../components/ConfirmDuplicateUploadModal';
import { ContextMenu } from '../components/ContextMenu';
import { Topbar } from '../components/Topbar';
import { VideoPlayer } from '../components/VideoPlayer';
import { Sidebar } from '../components/Sidebar';
import { useDriveStore } from '../stores/driveStore';
import type { Category, FileItem } from '../lib/tauri';

const sampleFile: FileItem = {
  id: 42,
  name: 'Banner.png',
  type: 'file',
  parent_id: 1,
  size: 204800,
  last_modified_at: 1700000000,
  has_thumbnail: true,
  mime_type: 'image/png',
  is_favorite: false,
  categories: [{ category_id: 7 }],
};

const sampleCategories: Category[] = [
  { id: 7, name: 'Design', color: '#8B5CF6', is_predefined: false },
];

describe('Task 7: 120Hz FileCard, Density Slider & ContextMenu', () => {
  it('FileCard uses kdrive-thumb:// binary URL without base64 and displays tabular metadata', () => {
    render(
      <FileCard
        id={sampleFile.id}
        name={sampleFile.name}
        kind={sampleFile.type}
        size={sampleFile.size ?? 0}
        hasThumbnail={sampleFile.has_thumbnail}
        isFavorite={sampleFile.is_favorite}
        color={sampleFile.color ?? null}
        categoryIds={[7]}
        categories={sampleCategories}
        aspect="16:10"
        showSize
        showCategories
        showExtension={false}
        selected={false}
        focused={false}
        onClick={vi.fn()}
        onDoubleClick={vi.fn()}
        onContextMenu={vi.fn()}
      />,
    );

    const img = screen.getByRole('img', { name: 'Banner.png' });
    expect(img.getAttribute('src')).toBe('http://kdrive-thumb.localhost/42?w=400&h=400&hd=1');
    expect(img.getAttribute('src')).not.toContain('data:');
    expect(screen.getByText('Design')).toBeInTheDocument();
    expect(screen.queryByText(/2023/)).not.toBeInTheDocument();
  });

  it('ContextMenu exposes basic actions and NEVER renders share link actions', () => {
    const onOpenLocation = vi.fn();
    render(
      <ContextMenu
        item={sampleFile}
        position={{ x: 100, y: 100 }}
        categories={sampleCategories}
        isPinned={false}
        onClose={vi.fn()}
        onOpenLocation={onOpenLocation}
        onDownload={vi.fn()}
        onRename={vi.fn()}
        onMove={vi.fn()}
        onDuplicate={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleCategory={vi.fn()}
        onTogglePin={vi.fn()}
        onTrash={vi.fn()}
      />,
    );

    expect(screen.queryByText(/Aperçu rapide/i)).not.toBeInTheDocument();
    const openLocBtn = screen.getByText(/Ouvrir l'emplacement/i);
    expect(openLocBtn).toBeInTheDocument();
    fireEvent.click(openLocBtn);
    expect(onOpenLocation).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Télécharger/i)).toBeInTheDocument();
    expect(screen.getByText(/Renommer/i)).toBeInTheDocument();
    expect(screen.getByText(/Déplacer/i)).toBeInTheDocument();
    expect(screen.getByText(/Dupliquer/i)).toBeInTheDocument();
    expect(screen.getByText(/Mettre à la corbeille/i)).toBeInTheDocument();
    expect(screen.getByText('Design')).toBeInTheDocument();
    expect(screen.queryByText(/partag/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/lien/i)).not.toBeInTheDocument();
  });

  it('Topbar omits card density slider and exposes Réduire, Agrandir, Fermer, Retour, and collapsible Breadcrumb', () => {
    render(<Topbar />);
    expect(screen.queryByLabelText(/Taille des cartes de la grille/i)).not.toBeInTheDocument();

    const winControls = screen.getByLabelText(/Contrôles de fenêtre/i);
    const labels = Array.from(winControls.querySelectorAll('button')).map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Réduire', 'Agrandir', 'Fermer']);
    expect(screen.getByRole('button', { name: /^Retour$/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Arborescence des dossiers/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Afficher le chemin des dossiers/i }));
    expect(screen.getByLabelText(/Arborescence des dossiers/i)).toBeInTheDocument();
  });

  it('Sidebar omits Partagés tab and hosts view toggle, theme toggle, and refresh above kDrive card', () => {
    render(<Sidebar onNewFolder={vi.fn()} />);
    expect(screen.queryByText(/Partagés/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Passer en mode/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Actualiser/i })).toBeInTheDocument();
  });

  it('VideoPlayer renders Untitled UI controls and cycles playback speed', () => {
    render(<VideoPlayer src="http://127.0.0.1:9999/media/1?nonce=x" title="demo.mp4" />);
    expect(screen.getByTestId('video-controls-bar')).toBeInTheDocument();
    const speedBtn = screen.getByRole('button', { name: /Vitesse de lecture/i });
    expect(speedBtn).toHaveTextContent('1x');
    fireEvent.click(speedBtn);
    expect(speedBtn).toHaveTextContent('1.25x');
    expect(screen.getByRole('button', { name: /Plein écran/i })).toBeInTheDocument();
  });

  it('FileGrid attaches ResizeObserver after transitioning from empty to populated and updates columns on maximize', () => {
    const callbacks: ResizeObserverCallback[] = [];
    const observe = vi.fn();
    const disconnect = vi.fn();
    const OrigRO = globalThis.ResizeObserver;
    class MockRO {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    }
    vi.stubGlobal('ResizeObserver', MockRO);
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });
    try {
      const baseProps = {
        categories: sampleCategories,
        onOpenItem: vi.fn(),
        onContextMenu: vi.fn(),
        onDropMove: vi.fn(),
      };
      const { rerender } = render(<FileGrid items={[]} {...baseProps} />);
      expect(observe).not.toHaveBeenCalled();

      const items = Array.from({ length: 8 }, (_, i) => ({
        ...sampleFile,
        id: 100 + i,
        name: `Video-${i}.mp4`,
      }));
      rerender(<FileGrid items={items} {...baseProps} />);
      expect(observe).toHaveBeenCalled();

      act(() => {
        for (const cb of callbacks) {
          cb(
            [{ contentRect: { width: 1680, height: 900 } } as ResizeObserverEntry],
            {} as ResizeObserver,
          );
        }
      });
      expect(useDriveStore.getState().visibleColumns).toBeGreaterThanOrEqual(7);
    } finally {
      rafSpy.mockRestore();
      vi.stubGlobal('ResizeObserver', OrigRO);
    }
  });

  it('ConfirmDuplicateUploadModal lists duplicates and supports cancel, upload all, and skip', () => {
    const onCancel = vi.fn();
    const onUploadAll = vi.fn();
    const onSkipDuplicates = vi.fn();
    render(
      <ConfirmDuplicateUploadModal
        open
        targetFolderName="Vidéos"
        duplicateNames={['clip1.mp4', 'clip2.mp4']}
        totalCount={3}
        onCancel={onCancel}
        onUploadAll={onUploadAll}
        onSkipDuplicates={onSkipDuplicates}
      />,
    );
    expect(screen.getByText('2 fichiers existent déjà')).toBeInTheDocument();
    expect(screen.getByText('clip1.mp4')).toBeInTheDocument();
    expect(screen.getByText('clip2.mp4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ignorer les doublons/i }));
    expect(onSkipDuplicates).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Importer quand même/i }));
    expect(onUploadAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Annuler/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('FileGrid selects and scrolls to revealItemId once loaded', () => {
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      });
    try {
      const items = Array.from({ length: 40 }, (_, i) => ({
        ...sampleFile,
        id: 200 + i,
        name: `Clip-${i}.mp4`,
      }));
      useDriveStore.getState().requestRevealItem(235);
      render(
        <FileGrid
          items={items}
          categories={sampleCategories}
          onOpenItem={vi.fn()}
          onContextMenu={vi.fn()}
          onDropMove={vi.fn()}
        />,
      );
      expect(useDriveStore.getState().selectedIds.has(235)).toBe(true);
      expect(useDriveStore.getState().focusedId).toBe(235);
      expect(useDriveStore.getState().revealItemId).toBeNull();
    } finally {
      rafSpy.mockRestore();
    }
  });
});
