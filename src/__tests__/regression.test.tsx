import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfirmTrashModal } from '../components/ConfirmTrashModal';
import { PromptModal } from '../components/PromptModal';
import { TransferPill } from '../components/TransferPill';
import { VideoPlayer } from '../components/VideoPlayer';
import { api } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { DEFAULT_PREFS, usePrefsStore } from '../stores/prefsStore';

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

  it('bootstrap sets loading true before resolveDefaultRoot completes to avoid empty-folder flash', async () => {
    vi.spyOn(api, 'authStatus').mockResolvedValue({ authenticated: true, drive_id: 871043 });
    vi.spyOn(api, 'getProfile').mockResolvedValue({ id: 1, display_name: 'Test', email: 't@example.com', avatar: null });
    vi.spyOn(api, 'getDriveInfo').mockResolvedValue({ id: 871043, name: 'kDrive', size: 0, used_size: 0 });
    vi.spyOn(api, 'listCategories').mockResolvedValue([]);
    vi.spyOn(api, 'getTrashCount').mockResolvedValue({ count: 0, files: 0, directories: 0 });
    const resolveSpy = vi
      .spyOn(useDriveStore.getState(), 'resolveDefaultRoot')
      .mockImplementation(async () => {
        expect(useDriveStore.getState().loading).toBe(true);
      });

    useDriveStore.setState({ authenticated: false, authChecked: false, loading: false, items: [] });
    await useDriveStore.getState().bootstrap();

    expect(resolveSpy).toHaveBeenCalledOnce();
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
    vi.spyOn(api, 'getViewAllItems').mockResolvedValueOnce({ items: allItems, complete: true });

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

  it('VideoPlayer hides controls and cursor during playback, avoids native video tooltip, and ignores duplicate pointer coordinates', () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <VideoPlayer src="http://127.0.0.1:9999/media/1?nonce=x" title="clip.mp4" />,
      );
      const playerContainer = screen.getByTestId('video-player-container');
      const bar = screen.getByTestId('video-controls-bar');
      const video = container.querySelector('video')!;
      expect(video.getAttribute('title')).toBeNull();
      expect(video.getAttribute('aria-label')).toBe('clip.mp4');
      expect(bar.className).toContain('opacity-100');

      act(() => {
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 120, clientY: 120 }));
      });
      act(() => {
        vi.advanceTimersByTime(2700);
      });
      expect(bar.className).toContain('opacity-0');
      expect(playerContainer.className).toContain('cursor-none');
      expect(video.className).toContain('cursor-none');

      // Duplicate coordinates (synthetic mousemove on cursor/pointer-events change) must not re-show chrome
      act(() => {
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 120, clientY: 120 }));
      });
      expect(bar.className).toContain('opacity-0');

      // Real pointer movement reveals controls and restores cursor
      act(() => {
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 125 }));
      });
      expect(bar.className).toContain('opacity-100');
      expect(playerContainer.className).not.toContain('cursor-none');
      expect(video.className).toContain('cursor-pointer');
    } finally {
      vi.useRealTimers();
    }
  });

  it('TransferPill hides upload cards while viewing a video or image in QuickLook and restores them on close', () => {
    const videoItem = {
      id: 501,
      name: 'movie.mp4',
      type: 'file' as const,
      has_thumbnail: true,
      is_favorite: false,
      categories: [],
    };
    const imageItem = {
      id: 502,
      name: 'photo.png',
      type: 'file' as const,
      has_thumbnail: true,
      is_favorite: false,
      categories: [],
    };
    useDriveStore.setState({
      items: [videoItem, imageItem],
      quickLookId: 501,
      quickLookAdHoc: null,
      transfers: {
        'up-1': {
          id: 'up-1',
          name: 'big-file.zip',
          kind: 'upload',
          loaded: 25,
          total: 100,
          status: 'running',
        },
      },
    });

    const { rerender } = render(<TransferPill />);
    expect(screen.queryByTestId('transfer-toast')).not.toBeInTheDocument();

    act(() => {
      useDriveStore.setState({ quickLookId: 502 });
    });
    rerender(<TransferPill />);
    expect(screen.queryByTestId('transfer-toast')).not.toBeInTheDocument();

    act(() => {
      useDriveStore.setState({ quickLookId: null });
    });
    rerender(<TransferPill />);
    expect(screen.getByTestId('transfer-toast')).toBeInTheDocument();
  });

  it('VideoPlayer persists volume and mute in prefsStore across remounts', async () => {
    vi.useFakeTimers();
    const saveSpy = vi.spyOn(api, 'savePreferences').mockResolvedValue(undefined);
    usePrefsStore.setState({
      prefs: {
        ...DEFAULT_PREFS,
        video_player: { ...DEFAULT_PREFS.video_player, volume: 1, muted: false },
      },
    });
    try {
      const first = render(
        <VideoPlayer src="http://127.0.0.1:9999/media/1?nonce=x" title="clip.mp4" />,
      );
      const slider = screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;
      expect(slider.value).toBe('1');

      fireEvent.change(slider, { target: { value: '0.35' } });
      expect(usePrefsStore.getState().prefs.video_player.volume).toBe(0.35);
      expect(usePrefsStore.getState().prefs.video_player.muted).toBe(false);

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy.mock.calls[0][0].video_player.volume).toBe(0.35);
      expect(saveSpy.mock.calls[0][0].video_player.muted).toBe(false);
      first.unmount();

      render(<VideoPlayer src="http://127.0.0.1:9999/media/2?nonce=y" title="clip2.mp4" />);
      const restoredSlider = screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;
      expect(restoredSlider.value).toBe('0.35');
    } finally {
      vi.useRealTimers();
    }
  });
});
