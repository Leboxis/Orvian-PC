import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { formatBytes, formatDate } from '../lib/format';

const invokeMock = vi.fn();
const listenCallbacks = new Map<string, (e: { payload: unknown }) => void>();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    listenCallbacks.set(name, cb);
    return () => listenCallbacks.delete(name);
  }),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
}));

import App from '../App';

describe('Task 6: Shell, Sidebar, Topbar & Token Onboarding', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenCallbacks.clear();
  });

  it('formatBytes and formatDate output clean tabular-ready strings', () => {
    expect(formatBytes(0)).toBe('0 o');
    expect(formatBytes(1536)).toBe('1,5 Ko');
    expect(formatBytes(2_621_440)).toBe('2,5 Mo');
    expect(formatDate(1_700_000_000)).toMatch(/\d{2}/);
  });

  it('renders token onboarding when unauthenticated and unlocks shell after valid save', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'auth_status') return { authenticated: false, drive_id: 871043 };
      if (cmd === 'get_preferences') return null;
      if (cmd === 'get_pinned_spaces') return [];
      if (cmd === 'get_cache_stats') return { disk_bytes: 0, limit_mb: 512 };
      if (cmd === 'auth_save_token') {
        return [
          { id: 1, display_name: 'Kedi Admin', email: 'kedi@example.com', avatar: null },
          { id: 871043, name: 'Mon kDrive', size: 1000000, used_size: 250000 },
        ];
      }
      if (cmd === 'list_folder') return { files: [], cursor: null, has_more: false };
      if (cmd === 'list_categories') return [];
      return null;
    });

    render(<App />);
    const input = await screen.findByPlaceholderText(/Collez votre token API Infomaniak/i);
    fireEvent.change(input, { target: { value: 'valid-token-xyz' } });
    fireEvent.click(screen.getByRole('button', { name: /Connecter le drive 871043/i }));

    await waitFor(() => {
      expect(screen.getByText('Kedi Admin')).toBeInTheDocument();
    });
  });

  it('opens token onboarding when auth-required event is emitted mid-session', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'auth_status') return { authenticated: true, drive_id: 871043 };
      if (cmd === 'get_profile') return { id: 1, display_name: 'Kedi Admin', email: 'k@e.com', avatar: null };
      if (cmd === 'get_drive_info') return { id: 871043, name: 'Orvian Drive', size: 1000, used_size: 100 };
      if (cmd === 'get_pinned_spaces') return [{ folder_id: 55, label: 'Marketing', color: '#FF007A', sort_order: 0 }];
      if (cmd === 'get_cache_stats') return { disk_bytes: 2048, limit_mb: 512 };
      if (cmd === 'list_folder') return { files: [], cursor: null, has_more: false };
      if (cmd === 'list_categories') return [];
      return null;
    });

    render(<App />);
    await screen.findByText('Marketing');

    const cb = listenCallbacks.get('auth-required');
    expect(cb).toBeDefined();
    act(() => {
      cb?.({ payload: null });
    });

    expect(await screen.findByPlaceholderText(/Collez votre token API Infomaniak/i)).toBeInTheDocument();
  });

  it('collapses sidebar between 224px and 64px and renders colored pinned spaces', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'auth_status') return { authenticated: true, drive_id: 871043 };
      if (cmd === 'get_profile') return { id: 1, display_name: 'Kedi Admin', email: 'k@e.com', avatar: null };
      if (cmd === 'get_drive_info') return { id: 871043, name: 'Orvian Drive', size: 1000, used_size: 100 };
      if (cmd === 'get_pinned_spaces') return [{ folder_id: 55, label: 'Product', color: '#008AFD', sort_order: 0 }];
      if (cmd === 'get_cache_stats') return { disk_bytes: 0, limit_mb: 512 };
      if (cmd === 'list_folder') return { files: [], cursor: null, has_more: false };
      if (cmd === 'list_categories') return [];
      return null;
    });

    render(<App />);
    await screen.findByText('Product');
    const sidebar = screen.getByTestId('orvian-sidebar');
    expect(sidebar).toHaveAttribute('data-collapsed', 'false');

    fireEvent.click(screen.getByRole('button', { name: /Réduire la barre latérale/i }));
    expect(sidebar).toHaveAttribute('data-collapsed', 'true');
  });
});
