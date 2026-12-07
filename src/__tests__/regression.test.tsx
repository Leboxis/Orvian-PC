import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfirmTrashModal } from '../components/ConfirmTrashModal';
import { PromptModal } from '../components/PromptModal';
import { api } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';

describe('Critical bug regression proofs', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('ConfirmTrashModal does not call onConfirm when Enter is pressed on Annuler button', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(
      <ConfirmTrashModal
        items={[{ id: 1, name: 'important.pdf' }]}
        permanent
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );
    const cancelBtn = screen.getByRole('button', { name: /annuler/i });
    cancelBtn.focus();
    fireEvent.keyDown(cancelBtn, { key: 'Enter', bubbles: true });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('PromptModal recovers from rejected onSubmit instead of freezing', async () => {
    const onCancel = vi.fn();
    const onSubmit = vi.fn().mockRejectedValue(new Error('Dossier déjà existant'));
    render(
      <PromptModal
        open
        mode="new-folder"
        title="Nouveau dossier"
        placeholder="Nom"
        initialValue="Test"
        submitLabel="Créer"
        onCancel={onCancel}
        onSubmit={onSubmit}
      />,
    );
    fireEvent.submit(screen.getByRole('button', { name: 'Créer' }).closest('form')!);
    await waitFor(() => {
      expect(screen.getByText('Dossier déjà existant')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Créer' })).not.toBeDisabled();
  });

  it('bootstrap keeps authenticated on transient network error and logs out on 401', async () => {
    vi.spyOn(api, 'authStatus').mockResolvedValue({ authenticated: true, drive_id: 871043 });
    vi.spyOn(api, 'getProfile').mockRejectedValueOnce(new Error('Network timeout'));
    vi.spyOn(api, 'getDriveInfo').mockRejectedValueOnce(new Error('Network timeout'));

    useDriveStore.setState({ authenticated: false, authChecked: false, apiError: null });
    await useDriveStore.getState().bootstrap();

    expect(useDriveStore.getState().authenticated).toBe(true);
    expect(useDriveStore.getState().apiError?.message).toMatch(/Network timeout/);

    vi.spyOn(api, 'getProfile').mockRejectedValueOnce(new Error('Authentication required'));
    vi.spyOn(api, 'getDriveInfo').mockRejectedValueOnce(new Error('Authentication required'));
    await useDriveStore.getState().bootstrap();

    expect(useDriveStore.getState().authenticated).toBe(false);
  });

  it('virtual selectAll resolves unloaded items and respects exclusions', async () => {
    const page1 = [
      { id: 1, name: 'a.jpg', type: 'file', has_thumbnail: true, is_favorite: true, categories: [] },
      { id: 2, name: 'b.mp4', type: 'file', has_thumbnail: true, is_favorite: true, categories: [] },
    ];
    const allItems = [
      ...page1,
      { id: 3, name: 'c.jpg', type: 'file', has_thumbnail: true, is_favorite: true, categories: [] },
      { id: 4, name: 'd.pdf', type: 'file', has_thumbnail: false, is_favorite: true, categories: [] },
    ];
    vi.spyOn(api, 'getViewAllItems').mockResolvedValueOnce(allItems);

    useDriveStore.setState({
      view: 'favorites',
      items: page1,
      hasMore: true,
      nextCursor: 'cur-1',
      totalCount: null,
      totalCountComplete: false,
      totalCountKey: 'favorites',
      filteredTotalCount: null,
      fileTypeFilter: 'all',
      videoOrientationFilter: 'all',
      localFilter: '',
      selectedIds: new Set(),
      selectAllMode: false,
      excludedIds: new Set(),
    });

    useDriveStore.getState().applyViewTotal({
      key: 'favorites',
      total: 4,
      complete: true,
      elapsed_ms: 42,
    });
    expect(useDriveStore.getState().totalCount).toBe(4);

    useDriveStore.getState().selectAll(page1);
    expect(useDriveStore.getState().selectAllMode).toBe(true);

    useDriveStore.getState().toggleSelect(2);
    expect(useDriveStore.getState().excludedIds.has(2)).toBe(true);

    const resolved = await useDriveStore.getState().resolveSelectedItems(page1);
    expect(resolved.map((i) => i.id)).toEqual([1, 3, 4]);
  });
});
