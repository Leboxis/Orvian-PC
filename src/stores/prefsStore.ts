import { create } from 'zustand';
import { api, type CacheStats, type PinnedSpace, type UserPreferences } from '../lib/tauri';
import { clearLoadedThumbs } from '../lib/thumbState';
import { getCacheGeneration, registerSessionResetHook } from './driveCache';
import { useDriveStore } from './driveStore';

export const DEFAULT_PREFS: UserPreferences = {
  theme: 'dark',
  accent: '#FF007A',
  card_width: 200,
  card_aspect: '4:3',
  show_size: true,
  show_date: false,
  show_categories: true,
  show_extension: false,
  default_view: 'grid',
  double_click_action: 'quicklook',
  conflict_policy: 'rename',
  download_dir: '',
  thumb_cache_mb: 512,
  tabs_enabled: true,
  tabs_folder_behavior: 'current',
  tabs_show_close: true,
  shortcuts: {
    search: 'Ctrl+K',
    quicklook: 'Space',
    rename: 'F2',
    trash: 'Delete',
    new_folder: 'Ctrl+Shift+N',
  },
  video_player: {
    controls_position: 'floating',
    layout: 'standard',
    controls_order: ['play', 'skip_back', 'skip_forward', 'volume', 'speed', 'pip', 'fullscreen'],
    auto_hide: true,
    volume: 1,
    muted: false,
  },
};

export function applyThemeAndAccent(prefs: UserPreferences) {
  const root = document.documentElement;
  const resolved =
    prefs.theme === 'system'
      ? window.matchMedia?.('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : prefs.theme;
  root.classList.add('theme-transition');
  root.setAttribute('data-theme', resolved);
  root.classList.toggle('dark', resolved === 'dark');
  root.style.setProperty('--user-accent', prefs.accent || '#FF007A');
  root.style.setProperty('--grid-card-min', `${prefs.card_width}px`);
  if (themeTransitionTimer != null) window.clearTimeout(themeTransitionTimer);
  themeTransitionTimer = window.setTimeout(() => {
    themeTransitionTimer = null;
    root.classList.remove('theme-transition');
  }, 260);
}

let themeTransitionTimer: number | null = null;
let videoAudioSaveTimer: number | null = null;
let systemThemeListenerAttached = false;
let prefsSaveQueue: Promise<void> | null = null;
let lastPersistedPrefs: UserPreferences = DEFAULT_PREFS;

function queuePrefsSave(prefs: UserPreferences): Promise<boolean> {
  const save = prefsSaveQueue
    ? prefsSaveQueue.then(async () => {
        if (usePrefsStore.getState().prefs !== prefs) return false;
        await api.savePreferences(prefs);
        return true;
      })
    : api.savePreferences(prefs).then(() => true);
  const settled = save.then(
    (saved) => {
      if (saved) lastPersistedPrefs = prefs;
    },
    () => {},
  );
  prefsSaveQueue = settled;
  void settled.then(() => {
    if (prefsSaveQueue === settled) prefsSaveQueue = null;
  });
  return save;
}

function ensureSystemThemeListener() {
  if (systemThemeListenerAttached || typeof window === 'undefined' || !window.matchMedia) return;
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  if (typeof mq.addEventListener !== 'function') return;
  systemThemeListenerAttached = true;
  mq.addEventListener('change', () => {
    const current = usePrefsStore.getState().prefs;
    if (current.theme === 'system') {
      applyThemeAndAccent(current);
    }
  });
}

interface PrefsState {
  prefs: UserPreferences;
  pinnedSpaces: PinnedSpace[];
  cacheStats: CacheStats;
  sidebarCollapsed: boolean;
  personalizeOpen: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setPersonalizeOpen: (open: boolean) => void;
  loadPrefs: () => Promise<void>;
  updatePrefs: (patch: Partial<UserPreferences>) => Promise<void>;
  setVideoAudio: (volume: number, muted: boolean) => void;
  setCardWidthLive: (width: number) => void;
  savePinnedSpaces: (spaces: PinnedSpace[]) => Promise<void>;
  pinFolder: (folderId: number, label: string, color?: string) => Promise<void>;
  unpinFolder: (folderId: number) => Promise<void>;
  updatePinnedFolderColor: (folderId: number, color: string) => Promise<void>;
  refreshCacheStats: () => Promise<void>;
  clearThumbCache: () => Promise<void>;
}

export const usePrefsStore = create<PrefsState>((set, get) => ({
  prefs: DEFAULT_PREFS,
  pinnedSpaces: [],
  cacheStats: { disk_bytes: 0, limit_mb: 512 },
  sidebarCollapsed: false,
  personalizeOpen: false,

  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  setPersonalizeOpen: (personalizeOpen) => set({ personalizeOpen }),

  loadPrefs: async () => {
    const generation = getCacheGeneration();
    try {
      const [loadedPrefs, spaces, stats] = await Promise.all([
        api.getPreferences().catch(() => null),
        api.getPinnedSpaces().catch(() => []),
        api.getCacheStats().catch(() => ({ disk_bytes: 0, limit_mb: 512 })),
      ]);
      // A slow response from the previous account must not repopulate the
      // new session after the session-reset hook has cleared it.
      if (generation !== getCacheGeneration()) return;
      const merged: UserPreferences = loadedPrefs
        ? {
            ...DEFAULT_PREFS,
            ...loadedPrefs,
            shortcuts: { ...DEFAULT_PREFS.shortcuts, ...(loadedPrefs.shortcuts ?? {}) },
            video_player: { ...DEFAULT_PREFS.video_player, ...loadedPrefs.video_player },
          }
        : DEFAULT_PREFS;
      if (loadedPrefs) lastPersistedPrefs = merged;
      ensureSystemThemeListener();
      applyThemeAndAccent(merged);
      set({
        prefs: merged,
        pinnedSpaces: spaces ?? [],
        cacheStats: stats ?? { disk_bytes: 0, limit_mb: merged.thumb_cache_mb },
      });
      useDriveStore
        .getState()
        .setViewMode(
          merged.default_view === 'list' || merged.default_view === 'mosaic'
            ? merged.default_view
            : 'grid',
        );
    } catch {
      if (generation === getCacheGeneration()) applyThemeAndAccent(DEFAULT_PREFS);
    }
  },

  updatePrefs: async (patch) => {
    const next = { ...get().prefs, ...patch };
    applyThemeAndAccent(next);
    set({ prefs: next });
    try {
      await queuePrefsSave(next);
    } catch (err) {
      if (get().prefs === next) {
        set({ prefs: lastPersistedPrefs });
        applyThemeAndAccent(lastPersistedPrefs);
      }
      useDriveStore.getState().setApiError({
        message: `Impossible d'enregistrer les préférences : ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  },

  setVideoAudio: (volume, muted) => {
    const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
    set((s) => ({
      prefs: {
        ...s.prefs,
        video_player: {
          ...s.prefs.video_player,
          volume: clamped,
          muted,
        },
      },
    }));
    if (videoAudioSaveTimer != null) window.clearTimeout(videoAudioSaveTimer);
    videoAudioSaveTimer = window.setTimeout(() => {
      videoAudioSaveTimer = null;
      void queuePrefsSave(usePrefsStore.getState().prefs).catch((err) => {
        useDriveStore.getState().setApiError({
          message: `Impossible d'enregistrer les préférences : ${err instanceof Error ? err.message : String(err)}`,
        });
      });
    }, 250);
  },

  setCardWidthLive: (width) => {
    document.documentElement.style.setProperty('--grid-card-min', `${width}px`);
    set((s) => ({ prefs: { ...s.prefs, card_width: width } }));
  },

  savePinnedSpaces: async (spaces) => {
    set({ pinnedSpaces: spaces });
    await api.savePinnedSpaces(spaces);
  },

  pinFolder: async (folderId, label, color = '#FF007A') => {
    const existing = get().pinnedSpaces;
    if (existing.some((s) => s.folder_id === folderId)) return;
    const next: PinnedSpace[] = [
      ...existing,
      { folder_id: folderId, label, color, sort_order: existing.length },
    ];
    await get().savePinnedSpaces(next);
  },

  unpinFolder: async (folderId) => {
    const next = get()
      .pinnedSpaces.filter((s) => s.folder_id !== folderId)
      .map((s, idx) => ({ ...s, sort_order: idx }));
    await get().savePinnedSpaces(next);
  },

  updatePinnedFolderColor: async (folderId, color) => {
    const existing = get().pinnedSpaces;
    if (!existing.some((s) => s.folder_id === folderId)) return;
    const next = existing.map((s) =>
      s.folder_id === folderId ? { ...s, color } : s,
    );
    await get().savePinnedSpaces(next);
  },

  refreshCacheStats: async () => {
    const stats = await api.getCacheStats().catch(() => null);
    if (stats) set({ cacheStats: stats });
  },

  clearThumbCache: async () => {
    await api.clearThumbCache();
    clearLoadedThumbs();
    await get().refreshCacheStats();
  },
}));

registerSessionResetHook(() => {
  usePrefsStore.setState((state) => ({
    pinnedSpaces: [],
    cacheStats: { disk_bytes: 0, limit_mb: state.prefs.thumb_cache_mb },
    personalizeOpen: false,
  }));
});
