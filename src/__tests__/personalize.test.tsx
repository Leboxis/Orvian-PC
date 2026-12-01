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

describe('Task 9: PersonalizeDrawer (StackPanel)', () => {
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

  it('drilling into Apparence and toggling Light theme updates data-theme and persists', async () => {
    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Apparence/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Clair$/i }));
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
    const { unmount } = render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Apparence/i }));
    fireEvent.click(screen.getByRole('button', { name: /Accent #389BFF/i }));
    unmount();

    const { unmount: unmount2 } = render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Grille & Cartes/i }));
    fireEvent.click(screen.getByRole('button', { name: '1:1' }));
    unmount2();

    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Comportement/i }));
    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: /Politique de conflit/i }));
      expect(screen.getByRole('button', { name: /Créer une nouvelle version/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Créer une nouvelle version/i }));

    await waitFor(() => {
      expect(usePrefsStore.getState().prefs.accent).toBe('#389BFF');
      expect(usePrefsStore.getState().prefs.card_aspect).toBe('1:1');
      expect(usePrefsStore.getState().prefs.conflict_policy).toBe('version');
    });
  });

  it('drilling into Cache & Stockage and clicking Vider le cache calls clear_thumb_cache', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'clear_thumb_cache') return 1024;
      if (cmd === 'get_cache_stats') return { disk_bytes: 0, limit_mb: 512 };
      return null;
    });

    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Cache & Stockage/i }));
    fireEvent.click(screen.getByRole('button', { name: /Vider le cache/i }));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('clear_thumb_cache');
      expect(usePrefsStore.getState().cacheStats.disk_bytes).toBe(0);
    });
  });
});
