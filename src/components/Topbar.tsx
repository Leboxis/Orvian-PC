import { getCurrentWindow } from '@tauri-apps/api/window';
import { IconArrowLeft, IconMinus, IconSquare, IconX } from '@tabler/icons-react';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import { Breadcrumb } from './Breadcrumb';
import { SearchBar } from './SearchBar';

export function Topbar() {
  const view = useDriveStore((s) => s.view);
  const breadcrumbs = useDriveStore((s) => s.breadcrumbs);
  const viewMode = useDriveStore((s) => s.viewMode);
  const searchQuery = useDriveStore((s) => s.searchQuery);
  const navigateBreadcrumb = useDriveStore((s) => s.navigateBreadcrumb);
  const goUp = useDriveStore((s) => s.goUp);
  const openFolder = useDriveStore((s) => s.openFolder);
  const rootFolder = useDriveStore((s) => s.rootFolder);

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

  const canGoBack = view !== 'drive' || breadcrumbs.length > 1;

  const handleBack = () => {
    if (view !== 'drive') {
      void openFolder(rootFolder.id, rootFolder.name);
    } else if (breadcrumbs.length > 1) {
      void goUp();
    }
  };

  return (
    <header
      data-tauri-drag-region
      className="h-14 shrink-0 pl-4 pr-3 border-b border-border-subtle grid grid-cols-[1fr_auto_1fr] items-center gap-3 bg-canvas select-none"
    >
      <div
        className="flex items-center gap-2 min-w-0 text-[13px] justify-self-start"
        data-tauri-drag-region="false"
      >
        <button
          type="button"
          aria-label="Retour"
          title="Retour au dossier précédent"
          disabled={!canGoBack}
          onClick={handleBack}
          className="w-8 h-8 rounded-full bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink hover:border-border-default transition-colors active:scale-[0.94] disabled:opacity-35 disabled:pointer-events-none cursor-pointer shrink-0"
        >
          <IconArrowLeft size={15} stroke={1.75} />
        </button>

        {view === 'drive' ? (
          <Breadcrumb
            items={breadcrumbs}
            onNavigate={(idx) => void navigateBreadcrumb(idx)}
          />
        ) : (
          <span className="font-medium text-ink truncate">{viewLabels[view] ?? 'Orvian'}</span>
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
