import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

const saveDialogMock = vi.fn();
vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: (...args: unknown[]) => saveDialogMock(...args),
}));

import { ImageViewer, buildUpscaledFilename } from '../components/ImageViewer';
import { QuickLookModal } from '../components/QuickLookModal';
import { SearchBar } from '../components/SearchBar';
import { TransferPill } from '../components/TransferPill';
import { ConfirmTrashModal } from '../components/ConfirmTrashModal';
import { ContextMenu } from '../components/ContextMenu';
import { useDriveStore } from '../stores/driveStore';
import type { FileItem } from '../lib/tauri';

const textHuge: FileItem = {
  id: 101,
  name: 'huge.log',
  type: 'file',
  size: 5 * 1024 * 1024,
  has_thumbnail: false,
  is_favorite: false,
  categories: [],
};

const imgFile: FileItem = {
  id: 102,
  name: 'photo.jpg',
  type: 'file',
  size: 50000,
  has_thumbnail: true,
  is_favorite: false,
  categories: [],
};

describe('Task 8: QuickLookModal, CommandDock & TransferPill', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useDriveStore.setState({
      items: [textHuge, imgFile],
      quickLookId: 101,
      localFilter: '',
      transfers: {},
    });
  });

  it('QuickLookModal blocks text/code preview > 2 MiB and shows size notice + Télécharger button', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_quicklook_info') {
        return { preview_url: 'http://127.0.0.1:9999/media/101?mode=preview&nonce=x', media_url: 'http://127.0.0.1:9999/media/101?mode=download&nonce=x' };
      }
      if (cmd === 'read_text_preview') {
        return { too_large: true, size: 5 * 1024 * 1024, content: null };
      }
      return null;
    });

    const onDownload = vi.fn();
    render(<QuickLookModal items={[textHuge, imgFile]} onDownload={onDownload} />);

    expect(await screen.findByText(/Fichier trop volumineux/i)).toBeInTheDocument();
    const btns = screen.getAllByRole('button', { name: /Télécharger/i });
    fireEvent.click(btns[btns.length - 1]);
    expect(onDownload).toHaveBeenCalledWith(textHuge);
  });

  it('QuickLookModal steps to next sibling on ArrowRight', async () => {
    invokeMock.mockResolvedValue({
      preview_url: 'http://127.0.0.1:9999/media/102?mode=preview&nonce=x',
      media_url: 'http://127.0.0.1:9999/media/102?mode=download&nonce=x',
      too_large: true,
      size: 5 * 1024 * 1024,
      content: null,
    });

    render(<QuickLookModal items={[textHuge, imgFile]} onDownload={vi.fn()} />);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      await Promise.resolve();
    });
    expect(useDriveStore.getState().quickLookId).toBe(102);
    expect(await screen.findByRole('img', { name: 'photo.jpg' })).toBeInTheDocument();
  });

  it('QuickLookModal allows editing and saving a small text document', async () => {
    const smallText: FileItem = {
      id: 103,
      name: 'notes.txt',
      type: 'file',
      size: 12,
      has_thumbnail: false,
      is_favorite: false,
      categories: [],
    };
    useDriveStore.setState({ items: [smallText], quickLookId: 103 });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_quicklook_info') {
        return { preview_url: 'http://127.0.0.1:9999/p', media_url: 'http://127.0.0.1:9999/d', transcode_url: '' };
      }
      if (cmd === 'read_text_preview') {
        return { too_large: false, size: 12, content: 'initial text' };
      }
      if (cmd === 'save_text_file') {
        return { ...smallText, size: 12 };
      }
      return null;
    });

    render(<QuickLookModal items={[smallText]} onDownload={vi.fn()} />);
    const editBtn = await screen.findByRole('button', { name: /Modifier/i });
    fireEvent.click(editBtn);

    const textarea = screen.getByLabelText('Contenu du document texte');
    fireEvent.change(textarea, { target: { value: 'updated text' } });
    fireEvent.click(screen.getByRole('button', { name: /Enregistrer/i }));

    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith('save_text_file', {
      fileId: 103,
      content: 'updated text',
    });
    expect(screen.getByText('updated text')).toBeInTheDocument();
  });

  it('SearchBar auto-searches Drive on typing, toggles Folder vs Drive scope, and clears cleanly', () => {
    vi.useFakeTimers();
    try {
      const runSearch = vi.fn();
      const clearSpy = vi.fn();
      useDriveStore.setState({
        searchScope: 'all',
        runRemoteSearch: runSearch as never,
        clearSearch: clearSpy as never,
      });

      render(<SearchBar />);
      const input = screen.getByPlaceholderText(/Rechercher dans/i);
      fireEvent.change(input, { target: { value: 'kayla' } });
      expect(useDriveStore.getState().localFilter).toBe('');
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(useDriveStore.getState().localFilter).toBe('kayla');
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(runSearch).toHaveBeenCalledWith('kayla');

      fireEvent.click(screen.getByRole('button', { name: /Dossier/i }));
      expect(useDriveStore.getState().searchScope).toBe('folder');
      fireEvent.click(screen.getByRole('button', { name: /Drive/i }));
      expect(useDriveStore.getState().searchScope).toBe('all');

      fireEvent.change(input, { target: { value: 'factures 2026' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(useDriveStore.getState().localFilter).toBe('factures 2026');
      expect(runSearch).toHaveBeenCalledWith('factures 2026');

      fireEvent.click(screen.getByRole('button', { name: /Effacer la recherche/i }));
      expect(clearSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('TransferPill renders attachment card with file name, progress and cancel_transfer on click', () => {
    invokeMock.mockResolvedValue(true);
    useDriveStore.setState({
      transfers: {
        'tx-9': {
          id: 'tx-9',
          name: 'archive.zip',
          kind: 'download',
          loaded: 50,
          total: 100,
          status: 'running',
        },
      },
    });

    render(<TransferPill />);
    expect(screen.getByTestId('transfer-toast')).toBeInTheDocument();
    expect(screen.getByText('archive.zip')).toBeInTheDocument();
    expect(screen.getByText(/50%/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Annuler le transfert/i }));
    expect(invokeMock).toHaveBeenCalledWith('cancel_transfer', { transferId: 'tx-9' });
  });

  it('ConfirmTrashModal asks confirmation and fires onConfirm', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmTrashModal
        items={[{ id: 101, name: 'huge.log' }]}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
      />,
    );
    expect(screen.getByText(/Supprimer cet élément/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Supprimer$/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('ContextMenu in trash shows Restaurer and hides Mettre à la corbeille', () => {
    const onRestore = vi.fn();
    render(
      <ContextMenu
        item={imgFile}
        position={{ x: 50, y: 50 }}
        categories={[]}
        isPinned={false}
        inTrash
        onClose={vi.fn()}
        onDownload={vi.fn()}
        onRename={vi.fn()}
        onDuplicate={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleCategory={vi.fn()}
        onTogglePin={vi.fn()}
        onRestore={onRestore}
        onTrash={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Restaurer/i }));
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Mettre à la corbeille/i)).not.toBeInTheDocument();
  });

  it('ImageViewer runs SPAN x2 upscale, toggles Before/After, and offers Save/kDrive export', async () => {
    expect(buildUpscaledFilename('vacation.photo.jpg', 2)).toBe('vacation.photo_2x.png');
    expect(buildUpscaledFilename('portrait.webp', 4)).toBe('portrait_4x.png');

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'upscale_image') {
        return {
          token: '0123456789abcdef0123456789abcdef',
          preview_url: 'http://127.0.0.1:9999/upscaled/0123456789abcdef0123456789abcdef?nonce=x',
          width: 1600,
          height: 1200,
          orig_width: 800,
          orig_height: 600,
          scale: 2,
          backend: 'GPU (DirectML)',
          elapsed_ms: 420,
          bytes_len: 123456,
        };
      }
      return null;
    });

    render(
      <ImageViewer
        src="http://127.0.0.1:9999/media/102?mode=download&nonce=x"
        title="photo.jpg"
        fileId={102}
        parentId={55}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Améliorer la résolution/i }));
    fireEvent.click(screen.getByRole('button', { name: /×2 Rapide/i }));

    const enhancedBtn = await screen.findByRole('button', { name: /Amélioré ×2/i });
    expect(enhancedBtn).toBeInTheDocument();
    const img = screen.getByRole('img', { name: 'photo.jpg' }) as HTMLImageElement;
    expect(img.src).toContain('/upscaled/0123456789abcdef0123456789abcdef');

    fireEvent.click(screen.getByRole('button', { name: /^Original$/i }));
    expect(img.src).toContain('/media/102');

    fireEvent.click(enhancedBtn);
    expect(img.src).toContain('/upscaled/0123456789abcdef0123456789abcdef');

    expect(screen.getByRole('button', { name: /Enregistrer l'image améliorée/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Envoyer l'image améliorée sur kDrive/i })).toBeInTheDocument();
  });
});
