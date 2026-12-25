import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { IconFolderFilled, IconRefresh, IconTrash } from '@tabler/icons-react';
import { motion, useReducedMotion } from 'motion/react';
import { formatBytes } from '../lib/format';
import orvianLogo from '../assets/orvian-logo.png';
import { api } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import { useUpdateStore } from '../stores/updateStore';
import { StackPanel, type StackPage } from './StackPanel';

const ACCENTS = ['#FF007A', '#389BFF', '#10B981', '#8B5CF6', '#E85D22'];

const THEME_LABELS: Record<string, string> = {
  dark: 'Sombre',
  light: 'Clair',
  system: 'Système',
};

const ACTION_LABELS: Record<string, string> = {
  quicklook: 'QuickLook',
  download_open: 'Windows',
};

const CONFLICT_LABELS: Record<string, string> = {
  rename: 'Renommer',
  version: 'Version',
  error: 'Erreur',
};

export const PersonalizeDrawer = memo(function PersonalizeDrawer() {
  const open = usePrefsStore((s) => s.personalizeOpen);
  if (!open) return null;
  return <PersonalizeDrawerContent />;
});

function PersonalizeDrawerContent() {
  const setOpen = usePrefsStore((s) => s.setPersonalizeOpen);
  const prefs = usePrefsStore((s) => s.prefs);
  const pinnedSpaces = usePrefsStore((s) => s.pinnedSpaces);
  const cacheStats = usePrefsStore((s) => s.cacheStats);
  const updatePrefs = usePrefsStore((s) => s.updatePrefs);
  const setCardWidthLive = usePrefsStore((s) => s.setCardWidthLive);
  const savePinnedSpaces = usePrefsStore((s) => s.savePinnedSpaces);
  const unpinFolder = usePrefsStore((s) => s.unpinFolder);
  const clearThumbCache = usePrefsStore((s) => s.clearThumbCache);
  const updateStatus = useUpdateStore((s) => s.status);
  const updateVersion = useUpdateStore((s) => s.version);
  const updateProgress = useUpdateStore((s) => s.progress);
  const checkForUpdate = useUpdateStore((s) => s.checkForUpdate);
  const installAndRestart = useUpdateStore((s) => s.installAndRestart);
  const reducedMotion = useReducedMotion();
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const prefsDebounceRef = useRef<number | null>(null);
  const spacesDebounceRef = useRef<number | null>(null);
  const pendingPrefsPatchRef = useRef<Parameters<typeof updatePrefs>[0] | null>(null);
  const pendingSpacesRef = useRef<typeof pinnedSpaces | null>(null);

  useEffect(() => {
    return () => {
      if (prefsDebounceRef.current != null) {
        window.clearTimeout(prefsDebounceRef.current);
        prefsDebounceRef.current = null;
        if (pendingPrefsPatchRef.current) {
          const patch = pendingPrefsPatchRef.current;
          pendingPrefsPatchRef.current = null;
          void usePrefsStore.getState().updatePrefs(patch);
        }
      }
      if (spacesDebounceRef.current != null) {
        window.clearTimeout(spacesDebounceRef.current);
        spacesDebounceRef.current = null;
        if (pendingSpacesRef.current) {
          const spaces = pendingSpacesRef.current;
          pendingSpacesRef.current = null;
          void usePrefsStore.getState().savePinnedSpaces(spaces);
        }
      }
    };
  }, []);

  const clearPendingPrefKey = useCallback((key: keyof NonNullable<typeof pendingPrefsPatchRef.current>) => {
    const pending = pendingPrefsPatchRef.current;
    if (!pending || !(key in pending)) return;
    const next = { ...pending };
    delete next[key];
    if (Object.keys(next).length === 0) {
      pendingPrefsPatchRef.current = null;
      if (prefsDebounceRef.current != null) {
        window.clearTimeout(prefsDebounceRef.current);
        prefsDebounceRef.current = null;
      }
    } else {
      pendingPrefsPatchRef.current = next;
    }
  }, []);

  const cancelPendingSpacesSave = useCallback(() => {
    if (spacesDebounceRef.current != null) {
      window.clearTimeout(spacesDebounceRef.current);
      spacesDebounceRef.current = null;
    }
    pendingSpacesRef.current = null;
  }, []);

  const debouncedUpdatePrefs = useCallback(
    (patch: Parameters<typeof updatePrefs>[0]) => {
      pendingPrefsPatchRef.current = { ...(pendingPrefsPatchRef.current ?? {}), ...patch };
      if (prefsDebounceRef.current != null) window.clearTimeout(prefsDebounceRef.current);
      prefsDebounceRef.current = window.setTimeout(() => {
        prefsDebounceRef.current = null;
        const next = pendingPrefsPatchRef.current;
        pendingPrefsPatchRef.current = null;
        if (next) void updatePrefs(next);
      }, 150);
    },
    [updatePrefs],
  );

  const debouncedSavePinnedSpaces = useCallback(
    (next: typeof pinnedSpaces) => {
      usePrefsStore.setState({ pinnedSpaces: next });
      pendingSpacesRef.current = next;
      if (spacesDebounceRef.current != null) window.clearTimeout(spacesDebounceRef.current);
      spacesDebounceRef.current = window.setTimeout(() => {
        spacesDebounceRef.current = null;
        const spaces = pendingSpacesRef.current;
        pendingSpacesRef.current = null;
        if (spaces) void savePinnedSpaces(spaces);
      }, 150);
    },
    [savePinnedSpaces],
  );

  useEffect(() => {
    let active = true;
    void getVersion()
      .then((v) => {
        if (active) setAppVersion(v);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen]);

  const pickDownloadDir = async () => {
    const dir = await openDialog({ directory: true, multiple: false });
    if (typeof dir === 'string') {
      await updatePrefs({ download_dir: dir });
    }
  };

  const updateDetail =
    updateStatus === 'checking'
      ? 'Vérification…'
      : updateStatus === 'available'
        ? `v${updateVersion} dispo`
        : updateStatus === 'downloading'
          ? `${updateProgress ?? 0}%`
          : updateStatus === 'installing'
            ? 'Installation…'
            : updateStatus === 'up-to-date'
              ? 'À jour'
              : updateStatus === 'error'
                ? 'Erreur'
                : 'GitHub Releases';

  const downloadDirName = prefs.download_dir
    ? prefs.download_dir.replace(/\\/g, '/').split('/').filter(Boolean).pop() || prefs.download_dir
    : 'Par défaut';

  const pages: Record<string, StackPage> = {
    settings: {
      title: 'Réglages',
      sections: [
        {
          rows: [
            {
              id: 'appearance',
              label: 'Apparence',
              detail: THEME_LABELS[prefs.theme] ?? prefs.theme,
              trailing: (
                <span
                  aria-hidden="true"
                  className="w-3 h-3 rounded-full border border-border-default shrink-0"
                  style={{ backgroundColor: prefs.accent }}
                />
              ),
              to: 'appearance',
            },
            {
              id: 'grid',
              label: 'Grille & Cartes',
              detail: `${prefs.card_width}px · ${prefs.card_aspect}`,
              to: 'grid',
            },
            {
              id: 'tabs',
              label: 'Navigation par onglets',
              detail:
                prefs.tabs_enabled === false
                  ? 'Désactivés'
                  : prefs.tabs_folder_behavior === 'new'
                    ? 'Nouvel onglet'
                    : 'Onglet courant',
              to: 'tabs',
            },
            ...(pinnedSpaces.length > 0
              ? [
                  {
                    id: 'spaces',
                    label: 'Espaces épinglés',
                    detail: String(pinnedSpaces.length),
                    to: 'spaces',
                  },
                ]
              : []),
          ],
        },
        {
          rows: [
            {
              id: 'behavior',
              label: 'Comportement',
              detail: ACTION_LABELS[prefs.double_click_action] ?? 'QuickLook',
              to: 'behavior',
            },
            {
              id: 'cache',
              label: 'Cache & Stockage',
              detail: formatBytes(cacheStats.disk_bytes),
              to: 'cache',
            },
          ],
        },
        {
          rows: [
            {
              id: 'updates',
              label: 'Mises à jour',
              detail: updateDetail,
              to: 'updates',
              action: (
                <button
                  type="button"
                  aria-label="Rechercher les mises à jour"
                  title="Rechercher les mises à jour"
                  disabled={
                    updateStatus === 'checking' ||
                    updateStatus === 'downloading' ||
                    updateStatus === 'installing'
                  }
                  onClick={() => void checkForUpdate(false)}
                  className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-surface-hover active:scale-[0.94] disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <IconRefresh
                    size={14.5}
                    stroke={1.75}
                    className={updateStatus === 'checking' ? 'animate-spin' : ''}
                  />
                </button>
              ),
            },
          ],
        },
        {
          rows: [
            {
              id: 'logout',
              label: 'Déconnexion / Changer de token',
              tone: 'danger',
              onSelect: () => {
                void api
                  .authClearToken()
                  .then(() => {
                    useDriveStore.getState().setAuthenticated(false);
                    setOpen(false);
                  })
                  .catch((err) => {
                    useDriveStore.getState().setApiError({
                      message: `Impossible de se déconnecter : ${err instanceof Error ? err.message : String(err)}`,
                    });
                  });
              },
            },
          ],
        },
      ],
      footer: appVersion ? (
        <div className="pt-1 flex items-center justify-center gap-1.5 text-[11.5px] text-ink-muted tabular-data">
          <img src={orvianLogo} alt="" draggable={false} className="w-3.5 h-3.5 object-contain select-none" />
          <span>Orvian v{appVersion}</span>
        </div>
      ) : undefined,
    },

    appearance: {
      title: 'Apparence',
      sections: [
        {
          title: 'Thème',
          rows: (
            [
              ['dark', 'Sombre'],
              ['light', 'Clair'],
              ['system', 'Système'],
            ] as const
          ).map(([id, label]) => ({
            id: `theme-${id}`,
            label,
            selected: prefs.theme === id,
            onSelect: () => void updatePrefs({ theme: id }),
          })),
        },
        {
          title: "Couleur d'accent",
          rows: [
            {
              id: 'accent-swatches',
              label: "Couleur d'accent",
              content: (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    {ACCENTS.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        aria-label={`Accent ${hex}`}
                        onClick={() => {
                          clearPendingPrefKey('accent');
                          void updatePrefs({ accent: hex });
                        }}
                        className={`w-7 h-7 rounded-full cursor-pointer transition-transform active:scale-90 ${
                          prefs.accent.toLowerCase() === hex.toLowerCase()
                            ? 'ring-2 ring-offset-2 ring-offset-[var(--bg-tray)] ring-white'
                            : ''
                        }`}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                  <input
                    type="color"
                    aria-label="Couleur d'accent personnalisée"
                    value={prefs.accent}
                    onChange={(e) => {
                      const hex = e.target.value;
                      document.documentElement.style.setProperty('--user-accent', hex);
                      usePrefsStore.setState((s) => ({ prefs: { ...s.prefs, accent: hex } }));
                      debouncedUpdatePrefs({ accent: hex });
                    }}
                    className="w-7 h-7 rounded-full bg-transparent border border-border-default cursor-pointer"
                  />
                </div>
              ),
            },
          ],
        },
      ],
    },

    grid: {
      title: 'Grille & Cartes',
      sections: [
        {
          title: 'Largeur des cartes',
          rows: [
            {
              id: 'card-width',
              label: 'Largeur des cartes',
              content: (
                <div className="space-y-2">
                  <div className="flex justify-between text-[12.5px] text-ink-secondary">
                    <span>Largeur</span>
                    <span className="tabular-data text-ink font-medium">{prefs.card_width}px</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Taille des cartes de la grille"
                    min={140}
                    max={360}
                    step={4}
                    value={prefs.card_width}
                    onChange={(e) => setCardWidthLive(Number(e.target.value))}
                    onPointerUp={(e) =>
                      void updatePrefs({ card_width: Number((e.target as HTMLInputElement).value) })
                    }
                    onKeyUp={(e) =>
                      void updatePrefs({ card_width: Number((e.target as HTMLInputElement).value) })
                    }
                    className="w-full accent-[var(--user-accent)] cursor-pointer"
                  />
                </div>
              ),
            },
          ],
        },
        {
          title: 'Format miniature',
          rows: (['4:3', '16:10', '1:1'] as const).map((ratio) => ({
            id: `aspect-${ratio}`,
            label: ratio,
            selected: prefs.card_aspect === ratio,
            onSelect: () => void updatePrefs({ card_aspect: ratio }),
          })),
        },
        {
          title: 'Vue par défaut',
          rows: (
            [
              ['grid', 'Grille'],
              ['mosaic', 'Mosaïque'],
              ['list', 'Liste'],
            ] as const
          ).map(([mode, label]) => ({
            id: `view-${mode}`,
            label,
            selected: prefs.default_view === mode,
            onSelect: () => void updatePrefs({ default_view: mode }),
          })),
        },
        {
          title: 'Affichage sur les cartes',
          rows: [
            {
              id: 'show-size',
              label: 'Afficher la taille',
              checked: Boolean(prefs.show_size),
              onSelect: () => void updatePrefs({ show_size: !prefs.show_size }),
            },
            {
              id: 'show-categories',
              label: 'Badges de catégories',
              checked: Boolean(prefs.show_categories),
              onSelect: () => void updatePrefs({ show_categories: !prefs.show_categories }),
            },
            {
              id: 'show-extension',
              label: "Badge d'extension",
              checked: Boolean(prefs.show_extension),
              onSelect: () => void updatePrefs({ show_extension: !prefs.show_extension }),
            },
          ],
        },
      ],
    },

    tabs: {
      title: 'Navigation par onglets',
      sections: [
        {
          title: 'Affichage',
          rows: [
            {
              id: 'tabs-enabled',
              label: 'Activer les onglets de navigation',
              checked: prefs.tabs_enabled !== false,
              onSelect: () =>
                void updatePrefs({ tabs_enabled: prefs.tabs_enabled === false }),
            },
            {
              id: 'tabs-show-close',
              label: 'Afficher les boutons de fermeture',
              checked: prefs.tabs_show_close !== false,
              onSelect: () =>
                void updatePrefs({ tabs_show_close: prefs.tabs_show_close === false }),
            },
          ],
          footer: 'Ctrl+T : nouvel onglet · Ctrl+W : fermer · Ctrl+Tab : circuler.',
        },
        {
          title: 'Ouverture des dossiers depuis une liste',
          rows: (
            [
              ['current', 'Dans l’onglet courant'],
              ['new', 'Dans un nouvel onglet'],
            ] as const
          ).map(([value, label]) => ({
            id: `tabs-folder-${value}`,
            label,
            selected:
              value === 'new'
                ? prefs.tabs_folder_behavior === 'new'
                : prefs.tabs_folder_behavior !== 'new',
            onSelect: () => void updatePrefs({ tabs_folder_behavior: value }),
          })),
          footer:
            'Ctrl/Cmd+clic ou clic molette sur un dossier ouvre aussi un nouvel onglet lorsque les onglets sont activés.',
        },
      ],
    },

    spaces: {
      title: 'Espaces épinglés',
      sections: [
        {
          rows: pinnedSpaces.map((sp) => ({
            id: `space-${sp.folder_id}`,
            label: sp.label,
            content: (
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <IconFolderFilled size={16} style={{ color: sp.color }} className="shrink-0" />
                  <span className="text-[13.5px] text-ink truncate">{sp.label}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="color"
                    aria-label={`Couleur ${sp.label}`}
                    value={sp.color}
                    onChange={(e) => {
                      const next = pinnedSpaces.map((item) =>
                        item.folder_id === sp.folder_id
                          ? { ...item, color: e.target.value }
                          : item,
                      );
                      debouncedSavePinnedSpaces(next);
                    }}
                    className="w-5 h-5 rounded-full bg-transparent cursor-pointer"
                  />
                  <button
                    type="button"
                    aria-label={`Retirer ${sp.label}`}
                    onClick={() => {
                      cancelPendingSpacesSave();
                      void unpinFolder(sp.folder_id);
                    }}
                    className="text-ink-muted hover:text-rose-400 cursor-pointer"
                  >
                    <IconTrash size={14} stroke={1.75} />
                  </button>
                </div>
              </div>
            ),
          })),
        },
      ],
    },

    behavior: {
      title: 'Comportement',
      sections: [
        {
          title: 'Action au clic sur un fichier',
          rows: (
            [
              ['quicklook', 'Aperçu rapide intégré (QuickLook)'],
              ['download_open', 'Télécharger & Ouvrir dans Windows'],
            ] as const
          ).map(([val, label]) => ({
            id: `click-${val}`,
            label,
            selected: prefs.double_click_action === val,
            onSelect: () => void updatePrefs({ double_click_action: val }),
          })),
          footer: "Un clic simple ouvre l'élément ; Ctrl+clic ou clic droit permet de sélectionner.",
        },
        {
          title: "Doublon à l'upload",
          rows: [
            {
              id: 'conflict-sub',
              label: 'Politique de conflit',
              detail: CONFLICT_LABELS[prefs.conflict_policy] ?? prefs.conflict_policy,
              to: 'conflict',
            },
          ],
        },
        {
          title: 'Téléchargements',
          rows: [
            {
              id: 'download-dir',
              label: 'Dossier de destination',
              detail: downloadDirName,
              onSelect: () => void pickDownloadDir(),
            },
          ],
          footer: prefs.download_dir || 'Utilise le dossier Téléchargements Windows par défaut.',
        },
      ],
    },

    conflict: {
      title: 'Politique de conflit',
      sections: [
        {
          rows: (
            [
              ['rename', 'Renommer automatiquement'],
              ['version', 'Créer une nouvelle version'],
              ['error', 'Ignorer / Signaler une erreur'],
            ] as const
          ).map(([val, label]) => ({
            id: `conflict-${val}`,
            label,
            selected: prefs.conflict_policy === val,
            onSelect: () => void updatePrefs({ conflict_policy: val }),
          })),
          footer: "Définit le comportement lorsqu'un fichier du même nom existe déjà dans le dossier.",
        },
      ],
    },

    cache: {
      title: 'Cache & Stockage',
      sections: [
        {
          title: 'Cache miniatures Rust',
          rows: [
            {
              id: 'cache-usage',
              label: 'Espace utilisé',
              detail: `${formatBytes(cacheStats.disk_bytes)} / ${prefs.thumb_cache_mb} Mo`,
            },
            {
              id: 'cache-limit',
              label: 'Limite du cache',
              content: (
                <div className="space-y-2">
                  <div className="flex justify-between text-[12.5px] text-ink-secondary">
                    <span>Limite maximale</span>
                    <span className="tabular-data text-ink font-medium">
                      {prefs.thumb_cache_mb} Mo
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Limite du cache miniatures"
                    min={256}
                    max={4096}
                    step={256}
                    value={prefs.thumb_cache_mb}
                    onChange={(e) => {
                      const mb = Number(e.target.value);
                      usePrefsStore.setState((s) => ({
                        prefs: { ...s.prefs, thumb_cache_mb: mb },
                      }));
                      debouncedUpdatePrefs({ thumb_cache_mb: mb });
                    }}
                    className="w-full accent-[var(--user-accent)] cursor-pointer"
                  />
                </div>
              ),
            },
          ],
        },
        {
          rows: [
            {
              id: 'clear-cache',
              label: 'Vider le cache',
              tone: 'danger',
              onSelect: () => void clearThumbCache(),
            },
          ],
        },
      ],
    },

    updates: {
      title: 'Mises à jour',
      sections: [
        {
          rows: [
            {
              id: 'update-status',
              label: 'Statut',
              detail: updateDetail,
            },
            updateStatus === 'available'
              ? {
                  id: 'install-update',
                  label: `Installer v${updateVersion} et redémarrer`,
                  onSelect: () => void installAndRestart(),
                }
              : {
                  id: 'check-update',
                  label: 'Vérifier les mises à jour',
                  disabled:
                    updateStatus === 'checking' ||
                    updateStatus === 'downloading' ||
                    updateStatus === 'installing',
                  onSelect: () => void checkForUpdate(false),
                },
          ],
          footer: 'Mises à jour signées vérifiées via GitHub Releases.',
        },
      ],
    },
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: reducedMotion ? 0 : 0.16 }}
      onClick={() => setOpen(false)}
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[3px] flex items-center justify-center p-4"
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Réglages"
        initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={
          reducedMotion
            ? { duration: 0.1 }
            : { type: 'spring', stiffness: 440, damping: 34 }
        }
        className="w-full max-w-[400px]"
      >
        <StackPanel pages={pages} root="settings" onClose={() => setOpen(false)} />
      </motion.div>
    </motion.div>
  );
}
