import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';

const invokeMock = vi.fn();

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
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
import { useDriveStore } from '../stores/driveStore';

describe('Task 9: PersonalizeDrawer (StackPanel)', () => {
  beforeEach(async () => {
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_preferences') return { ...DEFAULT_PREFS };
      if (cmd === 'get_pinned_spaces') {
        return [{ folder_id: 55, label: 'Marketing', color: '#FF007A', sort_order: 0 }];
      }
      if (cmd === 'get_cache_stats') return { disk_bytes: 1024 * 1024 * 10, limit_mb: 512 };
      return null;
    });
    await usePrefsStore.getState().loadPrefs();
    usePrefsStore.setState({ personalizeOpen: true });
    useDriveStore.setState({ apiError: null });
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

  it('restaure le réglage précédent et signale une erreur si sa sauvegarde échoue', async () => {
    useDriveStore.setState({ apiError: null });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'save_preferences') throw new Error('disque plein');
      return null;
    });

    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Apparence/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Clair$/i }));

    await waitFor(() => {
      expect(useDriveStore.getState().apiError?.message).toMatch(/disque plein/);
    });
    expect(usePrefsStore.getState().prefs.theme).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('revient au dernier état persisté lorsque deux sauvegardes échouent', async () => {
    const saves: ReturnType<typeof deferred<void>>[] = [];
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'save_preferences') {
        const save = deferred<void>();
        saves.push(save);
        return save.promise;
      }
      return null;
    });

    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Apparence/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Clair$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Système$/i }));
    await waitFor(() => expect(saves.length).toBeGreaterThan(0));

    await act(async () => {
      saves[0].reject(new Error('premier échec'));
      await Promise.allSettled([saves[0].promise]);
    });
    await waitFor(() => expect(saves.length).toBe(2));
    await act(async () => {
      saves[1].reject(new Error('second échec'));
      await Promise.allSettled([saves[1].promise]);
    });

    await waitFor(() => expect(usePrefsStore.getState().prefs.theme).toBe('dark'));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('restaure aussi une couleur personnalisée pré-appliquée après un échec', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'save_preferences') throw new Error('disque plein');
      return null;
    });

    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Apparence/i }));
    fireEvent.change(screen.getByLabelText("Couleur d'accent personnalisée"), {
      target: { value: '#389BFF' },
    });

    await waitFor(() => {
      expect(useDriveStore.getState().apiError?.message).toMatch(/disque plein/);
    });
    expect(usePrefsStore.getState().prefs.accent).toBe('#FF007A');
    expect(document.documentElement.style.getPropertyValue('--user-accent')).toBe('#FF007A');
  });

  it('ignore un snapshot en file devenu obsolète après un rollback', async () => {
    vi.useFakeTimers();
    const saves: ReturnType<typeof deferred<void>>[] = [];
    try {
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === 'save_preferences') {
          const save = deferred<void>();
          saves.push(save);
          return save.promise;
        }
        return null;
      });

      usePrefsStore.getState().setVideoAudio(0.35, false);
      const themeUpdate = usePrefsStore.getState().updatePrefs({ theme: 'light' });
      await vi.advanceTimersByTimeAsync(250);
      expect(saves.length).toBe(1);

      await act(async () => {
        saves[0].reject(new Error('échec du thème'));
        await Promise.allSettled([saves[0].promise, themeUpdate]);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(usePrefsStore.getState().prefs.theme).toBe('dark');
      expect(saves.length).toBe(1);
    } finally {
      for (const save of saves) save.resolve();
      vi.useRealTimers();
    }
  });

  it('garde la session ouverte et affiche une erreur si la suppression du token échoue', async () => {
    useDriveStore.setState({ authenticated: true, authChecked: true, apiError: null });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'auth_clear_token') throw new Error('coffre verrouillé');
      return null;
    });

    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Déconnexion \/ Changer de token/i }));

    await waitFor(() => {
      expect(useDriveStore.getState().apiError?.message).toMatch(/coffre verrouillé/);
    });
    expect(useDriveStore.getState().authenticated).toBe(true);
    expect(usePrefsStore.getState().personalizeOpen).toBe(true);
  });

  it('personnalise et sauvegarde le comportement des onglets', async () => {
    render(<PersonalizeDrawer />);
    fireEvent.click(screen.getByRole('button', { name: /Navigation par onglets/i }));
    fireEvent.click(screen.getByRole('switch', { name: /Activer les onglets/i }));
    fireEvent.click(screen.getByRole('button', { name: /Dans un nouvel onglet/i }));

    await waitFor(() => {
      expect(usePrefsStore.getState().prefs.tabs_enabled).toBe(false);
      expect(usePrefsStore.getState().prefs.tabs_folder_behavior).toBe('new');
    });
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        'save_preferences',
        expect.objectContaining({
          prefs: expect.objectContaining({
            tabs_enabled: false,
            tabs_folder_behavior: 'new',
          }),
        }),
      );
    });
  });
});
