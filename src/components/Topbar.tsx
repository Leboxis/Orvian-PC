import { memo } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { IconArrowLeft, IconMinus, IconSquare, IconX } from '@tabler/icons-react';
import { useDriveStore } from '../stores/driveStore';
import { Breadcrumb } from './Breadcrumb';
import { SearchBar } from './SearchBar';

export const Topbar = memo(function Topbar() {
  const view = useDriveStore((s) => s.view);
  const breadcrumbs = useDriveStore((s) => s.breadcrumbs);
  const trashBreadcrumbs = useDriveStore((s) => s.trashBreadcrumbs);
  const activeCategoryLabel = useDriveStore((s) => {
    if (s.view !== 'categories' || s.activeCategoryIds.length === 0) return '';
    return s.activeCategoryIds
      .map((id) => s.categories.find((c) => c.id === id)?.name)
      .filter((n): n is string => Boolean(n))
      .join(' + ');
  });
  const hasActiveCrossCategories = useDriveStore(
    (s) => s.view === 'categories' && s.activeCategoryIds.length > 0,
  );
  const searchQuery = useDriveStore((s) => s.searchQuery);
  const searchScope = useDriveStore((s) => s.searchScope);
  const searchDirectoryName = useDriveStore((s) => s.searchDirectoryName);
  const clearSearch = useDriveStore((s) => s.clearSearch);
  const navigateBreadcrumb = useDriveStore((s) => s.navigateBreadcrumb);
  const navigateTrashBreadcrumb = useDriveStore((s) => s.navigateTrashBreadcrumb);
  const goUp = useDriveStore((s) => s.goUp);
  const openFolder = useDriveStore((s) => s.openFolder);
  const openSpecialView = useDriveStore((s) => s.openSpecialView);
  const rootFolder = useDriveStore((s) => s.rootFolder);

  const searchTitle =
    searchScope === 'folder' && searchDirectoryName
      ? `Recherche (${searchDirectoryName}) : ${searchQuery}`
      : searchScope === 'favorites'
        ? `Recherche (Favoris) : ${searchQuery}`
        : searchScope === 'trash'
          ? `Recherche (Corbeille) : ${searchQuery}`
          : `Recherche (Drive) : ${searchQuery}`;

  const viewLabels: Record<string, string> = {
    recents: 'Récents',
    favorites: 'Favoris',
    categories: activeCategoryLabel ? `Catégories · ${activeCategoryLabel}` : 'Catégories',
    trash: 'Corbeille',
    search: searchTitle,
    storage: 'Stockage',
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
    if (view === 'trash' && trashBreadcrumbs.length > 1) {
      void navigateTrashBreadcrumb(trashBreadcrumbs.length - 2);
    } else if (view === 'search') {
      clearSearch();
    } else if (hasActiveCrossCategories) {
      void openSpecialView('categories', null);
    } else if (view !== 'drive') {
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
        className="flex items-center gap-2 min-w-0 max-w-full pr-2 text-[13px] justify-self-start"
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
          <>
            <h1 className="sr-only">{breadcrumbs.at(-1)?.name ?? 'Mon Drive'}</h1>
            <Breadcrumb
              items={breadcrumbs}
              onNavigate={(idx) => void navigateBreadcrumb(idx)}
            />
          </>
        ) : view === 'trash' && trashBreadcrumbs.length > 1 ? (
          <>
            <h1 className="sr-only">{trashBreadcrumbs.at(-1)?.name ?? 'Corbeille'}</h1>
            <Breadcrumb
              items={trashBreadcrumbs}
              onNavigate={(idx) => void navigateTrashBreadcrumb(idx)}
            />
          </>
        ) : (
          <h1 className="text-[13px] font-medium text-ink truncate m-0">{viewLabels[view] ?? 'Orvian'}</h1>
        )}
      </div>

      <div className="justify-self-center flex items-center justify-center" data-tauri-drag-region="false">
        <SearchBar />
      </div>

      <div className="flex items-center gap-1 shrink-0 justify-self-end" data-tauri-drag-region="false">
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
});
