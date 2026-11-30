import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  IconHome,
  IconLayout,
  IconList,
  IconMinus,
  IconRefresh,
  IconSquare,
  IconX,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import { SearchBar } from './SearchBar';
import { ThemeToggle } from './ThemeToggle';

export function Topbar() {
  const view = useDriveStore((s) => s.view);
  const breadcrumbs = useDriveStore((s) => s.breadcrumbs);
  const loading = useDriveStore((s) => s.loading);
  const viewMode = useDriveStore((s) => s.viewMode);
  const searchQuery = useDriveStore((s) => s.searchQuery);
  const navigateBreadcrumb = useDriveStore((s) => s.navigateBreadcrumb);
  const refreshCurrent = useDriveStore((s) => s.refreshCurrent);
  const setViewMode = useDriveStore((s) => s.setViewMode);

  const cardWidth = usePrefsStore((s) => s.prefs.card_width);
  const setCardWidthLive = usePrefsStore((s) => s.setCardWidthLive);
  const updatePrefs = usePrefsStore((s) => s.updatePrefs);

  const viewLabels: Record<string, string> = {
    recents: 'Récents',
    favorites: 'Favoris',
    categories: 'Catégories',
    trash: 'Corbeille',
    search: `Recherche : ${searchQuery}`,
  };

  const withWindow = (fn: (win: ReturnType<typeof getCurrentWindow>) => Promise<void>) => {
    try {
      void fn(getCurrentWindow());
    } catch {
      // non-Tauri test environment
    }
  };

  return (
    <header
      data-tauri-drag-region
      className="h-14 shrink-0 pl-6 pr-3 border-b border-border-subtle flex items-center justify-between gap-4 bg-canvas select-none"
    >
      <div className="flex items-center gap-1.5 min-w-0 text-[13.5px]">
        {view === 'drive' ? (
          breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <div key={crumb.id} className="flex items-center gap-1.5 min-w-0">
                {idx > 0 && <span className="text-ink-muted">/</span>}
                <button
                  type="button"
                  data-tauri-drag-region="false"
                  onClick={() => void navigateBreadcrumb(idx)}
                  className={`flex items-center gap-1.5 px-1.5 py-1 rounded-[8px] truncate transition-colors cursor-pointer ${
                    isLast
                      ? 'text-ink font-medium'
                      : 'text-ink-secondary hover:text-ink hover:bg-surface-hover'
                  }`}
                >
                  {idx === 0 && <IconHome size={15} stroke={1.75} className="shrink-0" />}
                  <span className="truncate">{crumb.name}</span>
                </button>
              </div>
            );
          })
        ) : (
          <span className="font-medium text-ink">{viewLabels[view] ?? 'Orvian'}</span>
        )}
      </div>

      <div className="flex items-center gap-2.5 shrink-0" data-tauri-drag-region="false">
        <SearchBar />

        {viewMode === 'grid' && (
          <div className="hidden sm:flex items-center gap-2">
            <span className="text-[11px] text-ink-muted tabular-data">{cardWidth}px</span>
            <input
              type="range"
              aria-label="Taille des cartes de la grille"
              min={140}
              max={300}
              step={4}
              value={cardWidth}
              onChange={(e) => setCardWidthLive(Number(e.target.value))}
              onMouseUp={(e) =>
                void updatePrefs({ card_width: Number((e.target as HTMLInputElement).value) })
              }
              className="w-24 accent-[var(--user-accent)] cursor-pointer"
            />
          </div>
        )}

        <div className="relative flex items-center p-0.5 rounded-[10px] bg-tray border border-border-subtle">
          {(['grid', 'list'] as const).map((mode) => {
            const active = viewMode === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-label={mode === 'grid' ? 'Vue grille' : 'Vue liste'}
                onClick={() => setViewMode(mode)}
                className={`relative z-10 w-7 h-7 flex items-center justify-center rounded-[8px] transition-colors cursor-pointer ${
                  active ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="view-mode-pill"
                    transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                    className="absolute inset-0 rounded-[8px] bg-surface-active -z-10"
                  />
                )}
                {mode === 'grid' ? (
                  <IconLayout size={15} stroke={1.75} />
                ) : (
                  <IconList size={15} stroke={1.75} />
                )}
              </button>
            );
          })}
        </div>

        <ThemeToggle />

        <button
          type="button"
          aria-label="Actualiser"
          onClick={() => void refreshCurrent()}
          className="w-8 h-8 rounded-[10px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink hover:border-border-default transition-colors cursor-pointer"
        >
          <IconRefresh size={15} stroke={1.75} className={loading ? 'animate-spin' : ''} />
        </button>

        <div className="h-5 w-px bg-border-subtle mx-0.5" />

        <div className="flex items-center gap-1" aria-label="Contrôles de fenêtre">
          <button
            type="button"
            aria-label="Réduire"
            title="Réduire"
            onClick={() => withWindow((w) => w.minimize())}
            className="w-8 h-8 rounded-[9px] flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors active:scale-[0.94] cursor-pointer"
          >
            <IconMinus size={15} stroke={1.75} />
          </button>
          <button
            type="button"
            aria-label="Agrandir"
            title="Agrandir"
            onClick={() => withWindow((w) => w.toggleMaximize())}
            className="w-8 h-8 rounded-[9px] flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors active:scale-[0.94] cursor-pointer"
          >
            <IconSquare size={13} stroke={1.75} />
          </button>
          <button
            type="button"
            aria-label="Fermer"
            title="Fermer"
            onClick={() => withWindow((w) => w.close())}
            className="w-8 h-8 rounded-[9px] flex items-center justify-center text-ink-secondary hover:text-rose-400 hover:bg-rose-500/12 transition-colors active:scale-[0.94] cursor-pointer"
          >
            <IconX size={15} stroke={1.75} />
          </button>
        </div>
      </div>
    </header>
  );
}
