import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => 'C:\\Users\\Test\\Downloads'),
}));

import { PersonalizeDrawer } from '../components/PersonalizeDrawer';
import { DEFAULT_PREFS, usePrefsStore } from '../stores/prefsStore';

describe('Task 9: PersonalizeDrawer', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
    usePrefsStore.setState({
      prefs: { ...DEFAULT_PREFS },
      pinnedSpaces: [{ folder_id: 55, label: 'Marketing', color: '#FF007A', sort_order: 0 }],
      cacheStats: { disk_bytes: 1024 * 1024 * 10, limit_mb: 512 },
      personalizeOpen: true,
    });
  });

  it('toggling Light theme updates data-theme attribute and persists via save_preferences', async () => {
    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Clair/i }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        'save_preferences',
        expect.objectContaining({
          prefs: expect.objectContaining({ theme: 'light' }),
        }),
      );
    });
  });

  it('changing accent color, aspect ratio, and conflict policy persists via save_preferences', async () => {
    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Accent #389BFF/i }));
    fireEvent.click(screen.getByRole('button', { name: '1:1' }));
    fireEvent.change(screen.getByLabelText(/Politique en cas de doublon/i), {
      target: { value: 'version' },
    });

    await waitFor(() => {
      expect(usePrefsStore.getState().prefs.accent).toBe('#389BFF');
      expect(usePrefsStore.getState().prefs.card_aspect).toBe('1:1');
      expect(usePrefsStore.getState().prefs.conflict_policy).toBe('version');
    });
  });

  it('clicking Vider le cache calls clear_thumb_cache and refreshes stats', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'clear_thumb_cache') return 1024;
      if (cmd === 'get_cache_stats') return { disk_bytes: 0, limit_mb: 512 };
      return null;
    });

    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Vider le cache/i }));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('clear_thumb_cache');
      expect(usePrefsStore.getState().cacheStats.disk_bytes).toBe(0);
    });
  });
});
