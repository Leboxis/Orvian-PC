import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

import { StorageView } from '../components/StorageView';
import { useDriveStore } from '../stores/driveStore';
import type { CleanupReport } from '../lib/tauri';

const sampleReport: CleanupReport = {
  root_dir_id: 1,
  root_name: 'Mon Drive',
  scanned_dirs: 12,
  scanned_files: 48,
  visual_compared: 16,
  total_reclaimable_bytes: 3072,
  truncated: false,
  cancelled: false,
  scanned_at: 1700000500,
  duplicate_groups: [
    {
      id: 'hash-1',
      match_kind: 'hash',
      similarity_pct: 100,
      reclaimable_bytes: 2048,
      items: [
        {
          id: 101,
          name: 'contrat_final.pdf',
          parent_id: 10,
          parent_path: 'Mon Drive / Admin / 2025',
          size: 2048,
          last_modified_at: 1700000200,
          has_thumbnail: false,
          mime_type: 'application/pdf',
          extension_type: 'pdf',
          is_favorite: false,
          hash: 'xxh3:abc',
        },
        {
          id: 102,
          name: 'contrat_copie.pdf',
          parent_id: 11,
          parent_path: 'Mon Drive / Archives',
          size: 2048,
          last_modified_at: 1700000100,
          has_thumbnail: false,
          mime_type: 'application/pdf',
          extension_type: 'pdf',
          is_favorite: false,
          hash: 'xxh3:abc',
        },
      ],
    },
    {
      id: 'visual-1',
      match_kind: 'visual',
      similarity_pct: 92,
      reclaimable_bytes: 1024,
      items: [
        {
          id: 201,
          name: 'plage_hdr.jpg',
          parent_id: 20,
          parent_path: 'Mon Drive / Photos / Été',
          size: 1200,
          last_modified_at: 1700000300,
          has_thumbnail: true,
          mime_type: 'image/jpeg',
          extension_type: 'image',
          is_favorite: false,
          hash: null,
        },
        {
          id: 202,
          name: 'plage_mini.jpg',
          parent_id: 21,
          parent_path: 'Mon Drive / Imports',
          size: 1024,
          last_modified_at: 1700000050,
          has_thumbnail: true,
          mime_type: 'image/jpeg',
          extension_type: 'image',
          is_favorite: false,
          hash: null,
        },
      ],
    },
  ],
  empty_folders: [
    {
      id: 301,
      name: 'Brouillons',
      parent_id: 30,
      parent_path: 'Mon Drive / Projets / Anciens',
      last_modified_at: 1700000000,
      color: null,
    },
  ],
};

describe('Doublons & Nettoyage sub-tab in StorageView', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useDriveStore.setState({
      rootFolder: { id: 1, name: 'Mon Drive' },
      undoStack: [],
      undoToast: null,
      trashCount: 0,
      apiError: null,
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_storage_analytics') {
        return {
          drive_size: 10000,
          used_size: 4000,
          analyzed_bytes: 4000,
          analyzed_files: 10,
          categories: [],
          history: [],
        };
      }
      if (cmd === 'get_cached_cleanup_report') return null;
      if (cmd === 'scan_drive_cleanup') return sampleReport;
      if (cmd === 'trash_items') return { succeeded: [102], failed: [], cancel_ids: ['cancel-1'] };
      if (cmd === 'get_trash_count') return { count: 1, files: 1, directories: 0 };
      return null;
    });
  });

  it('runs a manual scan, displays badges and discreet paths, and trashes selected copy with undo', async () => {
    render(<StorageView />);

    // Switch to Doublons & Nettoyage tab
    fireEvent.click(screen.getByRole('button', { name: 'Doublons & Nettoyage' }));
    await screen.findByText('Aucune analyse récente');

    // Trigger manual scan
    fireEvent.click(screen.getByRole('button', { name: /Lancer l’analyse/i }));
    await screen.findByText('Hash identique');
    expect(screen.getByText('Visuel 92%')).toBeInTheDocument();

    // Discreet parent paths on duplicates
    expect(screen.getByText('Mon Drive / Admin / 2025')).toBeInTheDocument();
    expect(screen.getByText('Mon Drive / Archives')).toBeInTheDocument();
    expect(screen.getByText('Mon Drive / Photos / Été')).toBeInTheDocument();

    // Check empty folders tab discreet path
    fireEvent.click(screen.getByRole('button', { name: /Dossiers vides/i }));
    expect(screen.getByText('Brouillons')).toBeInTheDocument();
    expect(screen.getByText('Mon Drive / Projets / Anciens')).toBeInTheDocument();

    // Switch back to duplicates, keep newest in hash group, and trash older copy
    fireEvent.click(screen.getByRole('button', { name: /^Doublons\s*2$/i }));
    const hashGroup = screen.getByTestId('duplicate-group-hash-1');
    const keepNewestBtn = hashGroup.querySelector('button')!;
    expect(keepNewestBtn.textContent).toBe('Garder le plus récent');
    fireEvent.click(keepNewestBtn);

    // Confirm trash modal
    fireEvent.click(screen.getByRole('button', { name: 'Mettre à la corbeille' }));
    const dialog = await screen.findByRole('dialog');
    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Supprimer',
    )!;
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('trash_items', { fileIds: [102] });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('duplicate-group-hash-1')).toBeNull();
    });
    expect(useDriveStore.getState().undoStack.length).toBe(1);
    expect(useDriveStore.getState().undoStack[0].cancelIds).toEqual(['cancel-1']);
  });

  it('affiche nom + taille comme candidat non supprimable sans comparaison de contenu', async () => {
    const candidateReport: CleanupReport = {
      ...sampleReport,
      total_reclaimable_bytes: 0,
      duplicate_groups: [
        {
          id: 'name-1',
          match_kind: 'name_size',
          similarity_pct: 0,
          reclaimable_bytes: 0,
          items: [
            {
              id: 401,
              name: 'same.txt',
              parent_id: 40,
              parent_path: 'Mon Drive / A',
              size: 42,
              last_modified_at: 1700000200,
              has_thumbnail: false,
              mime_type: 'text/plain',
              extension_type: 'text',
              is_favorite: false,
              hash: null,
            },
            {
              id: 402,
              name: 'SAME.txt',
              parent_id: 41,
              parent_path: 'Mon Drive / B',
              size: 42,
              last_modified_at: 1700000100,
              has_thumbnail: false,
              mime_type: 'text/plain',
              extension_type: 'text',
              is_favorite: false,
              hash: null,
            },
          ],
        },
      ],
      empty_folders: [],
    };
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_drive_cleanup') return candidateReport;
      if (cmd === 'get_cached_cleanup_report') return null;
      if (cmd === 'get_storage_analytics') {
        return {
          drive_size: 10000,
          used_size: 4000,
          analyzed_bytes: 4000,
          analyzed_files: 10,
          categories: [],
          history: [],
        };
      }
      return null;
    });

    render(<StorageView />);
    fireEvent.click(screen.getByRole('button', { name: 'Doublons & Nettoyage' }));
    await screen.findByText('Aucune analyse récente');
    fireEvent.click(screen.getByRole('button', { name: /Lancer l’analyse/i }));

    expect(await screen.findByText('Candidat · contenu à vérifier')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Vérification requise' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Sélectionner same.txt' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Sélectionner SAME.txt' })).toBeDisabled();
    expect(
      screen.queryByRole('button', { name: /Sélectionner les copies/i }),
    ).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith('trash_items', expect.anything());
  });
});
