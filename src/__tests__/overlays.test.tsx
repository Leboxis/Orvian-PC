import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

import { QuickLookModal } from '../components/QuickLookModal';
import { CommandDock } from '../components/CommandDock';
import { TransferPill } from '../components/TransferPill';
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
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(useDriveStore.getState().quickLookId).toBe(102);
  });

  it('CommandDock updates local filter live and triggers remote search on Enter', () => {
    const runSearch = vi.fn();
    useDriveStore.setState({ runRemoteSearch: runSearch as never });

    render(<CommandDock onImport={vi.fn()} onNewFolder={vi.fn()} />);
    const input = screen.getByPlaceholderText(/Rechercher dans Orvian/i);
    fireEvent.change(input, { target: { value: 'facture' } });
    expect(useDriveStore.getState().localFilter).toBe('facture');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(runSearch).toHaveBeenCalledWith('facture');
  });

  it('TransferPill shows live tabular progress and calls cancel_transfer on click', () => {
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
    expect(screen.getByText('archive.zip')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Annuler le transfert/i }));
    expect(invokeMock).toHaveBeenCalledWith('cancel_transfer', { transferId: 'tx-9' });
  });
});
