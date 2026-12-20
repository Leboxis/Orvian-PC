import { create } from 'zustand';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'up-to-date'
  | 'error';

interface UpdateState {
  status: UpdateStatus;
  version: string | null;
  notes: string | null;
  progress: number | null;
  error: string | null;
  dismissed: boolean;
  checkForUpdate: (silent?: boolean) => Promise<void>;
  installAndRestart: () => Promise<void>;
  dismiss: () => void;
}

let pendingUpdate: Update | null = null;

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  status: 'idle',
  version: null,
  notes: null,
  progress: null,
  error: null,
  dismissed: false,

  checkForUpdate: async (silent = true) => {
    if (!isTauriRuntime()) return;
    const cur = get().status;
    if (cur === 'checking' || cur === 'downloading' || cur === 'installing') return;

    set({ status: 'checking', error: null });
    try {
      const update = await check();
      if (get().status !== 'checking') {
        if (update) void update.close().catch(() => {});
        return;
      }
      const prev = pendingUpdate;
      if (update) {
        pendingUpdate = update;
        if (prev && prev !== update) {
          void prev.close().catch(() => {});
        }
        set({
          status: 'available',
          version: update.version,
          notes: update.body ?? null,
          progress: null,
          error: null,
          dismissed: false,
        });
      } else {
        pendingUpdate = null;
        if (prev) {
          void prev.close().catch(() => {});
        }
        set({
          status: silent ? 'idle' : 'up-to-date',
          version: null,
          notes: null,
          progress: null,
          error: null,
        });
      }
    } catch (err) {
      if (silent) {
        set({ status: 'idle', error: null });
      } else {
        set({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
          dismissed: false,
        });
      }
    }
  },

  installAndRestart: async () => {
    const cur = get().status;
    if (
      !pendingUpdate ||
      cur === 'checking' ||
      cur === 'downloading' ||
      cur === 'installing'
    ) {
      return;
    }
    const update = pendingUpdate;
    set({ status: 'downloading', progress: 0, error: null, dismissed: false });

    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength ?? 0;
          downloadedBytes = 0;
          set({ status: 'downloading', progress: totalBytes > 0 ? 0 : null });
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            const pct = Math.min(100, Math.round((downloadedBytes / totalBytes) * 100));
            if (pct !== get().progress) {
              set({ progress: pct });
            }
          }
        } else if (event.event === 'Finished') {
          set({ status: 'installing', progress: 100 });
        }
      });

      set({ status: 'installing', progress: 100 });
      await relaunch();
    } catch (err) {
      set({
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  dismiss: () => set({ dismissed: true }),
}));
