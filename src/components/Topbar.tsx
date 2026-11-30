import { useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  IconChevronRight,
  IconFolder,
  IconHome,
  IconMinus,
  IconSquare,
  IconX,
} from '@tabler/icons-react';
import { AnimatePresence, motion } from 'motion/react';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import { SearchBar } from './SearchBar';

export function Topbar() {
  const [pathOpen, setPathOpen] = useState(false);

  const view = useDriveStore((s) => s.view);
  const breadcrumbs = useDriveStore((s) => s.breadcrumbs);
  const viewMode = useDriveStore((s) => s.viewMode);
  const searchQuery = useDriveStore((s) => s.searchQuery);
  const navigateBreadcrumb = useDriveStore((s) => s.navigateBreadcrumb);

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

  const currentCrumb = breadcrumbs[breadcrumbs.length - 1];

  return (
    <header
      data-tauri-drag-region
      className="h-14 shrink-0 pl-5 pr-3 border-b border-border-subtle grid grid-cols-[1fr_auto_1fr] items-center gap-3 bg-canvas select-none"
    >
      <div className="flex items-center gap-1.5 min-w-0 text-[13px] justify-self-start" data-tauri-drag-region="false">
        {view === 'drive' ? (
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              aria-label="Afficher le chemin des dossiers"
              aria-expanded={pathOpen}
              onClick={() => setPathOpen((o) => !o)}
              className={`h-7 px-2 rounded-[8px] flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                pathOpen
                  ? 'bg-surface-active text-ink border border-border-default'
                  : 'text-ink-muted hover:text-ink-secondary hover:bg-surface-hover border border-transparent'
              }`}
            >
              <IconFolder size={14} stroke={1.75} />
              {!pathOpen && (
                <span className="text-[12.5px] font-medium truncate max-w-36">
                  {currentCrumb?.name ?? 'Mon Drive'}
                </span>
              )}
              <IconChevronRight
                size={12}
                stroke={1.75}
                className={`transition-transform duration-150 ${pathOpen ? 'rotate-90' : ''}`}
              />
            </button>

            <AnimatePresence initial={false}>
              {pathOpen && (
                <motion.nav
                  aria-label="Arborescence des dossiers"
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -6 }}
                  transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                  className="flex items-center gap-1 min-w-0 overflow-x-auto"
                >
                  {breadcrumbs.map((crumb, idx) => {
                    const isLast = idx === breadcrumbs.length - 1;
                    return (
                      <div key={crumb.id} className="flex items-center gap-1 min-w-0 shrink-0">
                        {idx > 0 && <span className="text-ink-muted">/</span>}
                        <button
                          type="button"
                          onClick={() => void navigateBreadcrumb(idx)}
                          className={`flex items-center gap-1 px-1.5 py-0.5 rounded-[7px] truncate transition-colors cursor-pointer ${
                            isLast
                              ? 'text-ink font-medium bg-surface'
                              : 'text-ink-secondary hover:text-ink hover:bg-surface-hover'
                          }`}
                        >
                          {idx === 0 && <IconHome size={13} stroke={1.75} className="shrink-0" />}
                          <span className="truncate max-w-36">{crumb.name}</span>
                        </button>
                      </div>
                    );
                  })}
                </motion.nav>
              )}
            </AnimatePresence>
          </div>
        ) : (
          <span className="font-medium text-ink">{viewLabels[view] ?? 'Orvian'}</span>
        )}
      </div>

      <div className="justify-self-center flex items-center justify-center" data-tauri-drag-region="false">
        <SearchBar />
      </div>

      <div className="flex items-center gap-2.5 shrink-0 justify-self-end" data-tauri-drag-region="false">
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
