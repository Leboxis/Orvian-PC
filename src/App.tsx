import { useCallback, useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { IconUpload } from '@tabler/icons-react';
import { ConfirmTrashModal } from './components/ConfirmTrashModal';
import { ContextMenu } from './components/ContextMenu';
import { FileGrid } from './components/FileGrid';
import { FileList } from './components/FileList';
import { FileUploadOverlay } from './components/FileUploadOverlay';
import { PersonalizeDrawer } from './components/PersonalizeDrawer';
import { QuickLookModal } from './components/QuickLookModal';
import { Sidebar } from './components/Sidebar';
import { SortableCategoryStack } from './components/SortableCategoryStack';
import { SubHeaderBar } from './components/SubHeaderBar';
import { TokenOnboardingModal } from './components/TokenOnboardingModal';
import { Topbar } from './components/Topbar';
import { TransferPill } from './components/TransferPill';
import { api, type FileItem } from './lib/tauri';
import { useDriveStore } from './stores/driveStore';
import { usePrefsStore } from './stores/prefsStore';

export default function App() {
  const authenticated = useDriveStore((s) => s.authenticated);
  const authChecked = useDriveStore((s) => s.authChecked);
  const view = useDriveStore((s) => s.view);
  const activeCategoryId = useDriveStore((s) => s.activeCategoryId);
  const items = useDriveStore((s) => s.items);
  const categories = useDriveStore((s) => s.categories);
  const viewMode = useDriveStore((s) => s.viewMode);
  const localFilter = useDriveStore((s) => s.localFilter);
  const selectedIds = useDriveStore((s) => s.selectedIds);
  const focusedId = useDriveStore((s) => s.focusedId);
  const breadcrumbs = useDriveStore((s) => s.breadcrumbs);

  const bootstrap = useDriveStore((s) => s.bootstrap);
  const setAuthenticated = useDriveStore((s) => s.setAuthenticated);
  const openFolder = useDriveStore((s) => s.openFolder);
  const openSpecialView = useDriveStore((s) => s.openSpecialView);
  const createCategory = useDriveStore((s) => s.createCategory);
  const updateCategory = useDriveStore((s) => s.updateCategory);
  const deleteCategory = useDriveStore((s) => s.deleteCategory);
  const loadMoreRecents = useDriveStore((s) => s.loadMoreRecents);
  const hasMore = useDriveStore((s) => s.hasMore);
  const loadingMore = useDriveStore((s) => s.loadingMore);
  const goUp = useDriveStore((s) => s.goUp);
  const refreshCurrent = useDriveStore((s) => s.refreshCurrent);
  const selectOnly = useDriveStore((s) => s.selectOnly);
  const openQuickLook = useDriveStore((s) => s.openQuickLook);
  const rootFolder = useDriveStore((s) => s.rootFolder);
  const startOptimisticTransfer = useDriveStore((s) => s.startOptimisticTransfer);
  const handleTransferEvent = useDriveStore((s) => s.handleTransferEvent);

  const prefs = usePrefsStore((s) => s.prefs);
  const pinnedSpaces = usePrefsStore((s) => s.pinnedSpaces);
  const loadPrefs = usePrefsStore((s) => s.loadPrefs);
  const pinFolder = usePrefsStore((s) => s.pinFolder);
  const unpinFolder = usePrefsStore((s) => s.unpinFolder);

  const [ctxMenu, setCtxMenu] = useState<{ item: FileItem; pos: { x: number; y: number } } | null>(null);
  const [pendingTrash, setPendingTrash] = useState<{
    items: { id: number; name: string }[];
    permanent: boolean;
  }>({ items: [], permanent: false });
  const [dragOverlay, setDragOverlay] = useState<{ active: boolean; paths: string[] }>({
    active: false,
    paths: [],
  });

  const visibleItems = useMemo(() => {
    const q = localFilter.trim().toLowerCase();
    if (!q) return items;
    return items.filter((i) => i.name.toLowerCase().includes(q));
  }, [items, localFilter]);

  useEffect(() => {
    void loadPrefs();
    void bootstrap();
  }, [bootstrap, loadPrefs]);

  useEffect(() => {
    const onGlobalContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener('contextmenu', onGlobalContextMenu);
    return () => window.removeEventListener('contextmenu', onGlobalContextMenu);
  }, []);

  useEffect(() => {
    let unlistenAuth: (() => void) | undefined;
    let unlistenFolder: (() => void) | undefined;
    let unlistenSpecial: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;
    void listen('auth-required', () => setAuthenticated(false))
      .then((u) => {
        unlistenAuth = u;
      })
      .catch(() => {});
    void listen<number>('folder-updated', (ev) => {
      const st = useDriveStore.getState();
      const curDir = st.breadcrumbs.at(-1)?.id ?? 1;
      if (st.view === 'drive' && ev.payload === curDir) {
        void api.listFolder(curDir, st.sortBy, st.sortDir, false).then((page) => {
          if (page?.files) useDriveStore.setState({ items: page.files });
        });
      }
    })
      .then((u) => {
        unlistenFolder = u;
      })
      .catch(() => {});
    void listen<string>('special-view-updated', (ev) => {
      const st = useDriveStore.getState();
      const activeKey =
        st.view === 'categories' && st.activeCategoryId != null
          ? `category:${st.activeCategoryId}`
          : st.view;
      if (ev.payload === activeKey && st.view !== 'drive' && st.view !== 'search') {
        const apiView = st.view === 'categories' ? 'category' : st.view;
        const limit = st.view === 'recents' ? 24 : null;
        void api
          .listSpecialView(apiView, st.activeCategoryId, null, limit, false)
          .then((page) => {
            if (page?.files) {
              useDriveStore.setState({
                items: st.view === 'recents' ? page.files.slice(0, 24) : page.files,
                hasMore: Boolean(page.has_more && page.cursor),
                nextCursor: page.cursor ?? null,
              });
            }
          });
      }
    })
      .then((u) => {
        unlistenSpecial = u;
      })
      .catch(() => {});
    try {
      void getCurrentWebview()
        .onDragDropEvent((ev) => {
          const st = useDriveStore.getState();
          if (!st.authenticated) return;
          if (ev.payload.type === 'enter') {
            setDragOverlay({ active: true, paths: ev.payload.paths ?? [] });
          } else if (ev.payload.type === 'over') {
            setDragOverlay((prev) => (prev.active ? prev : { active: true, paths: prev.paths }));
          } else if (ev.payload.type === 'leave') {
            setDragOverlay({ active: false, paths: [] });
          } else if (ev.payload.type === 'drop') {
            setDragOverlay({ active: false, paths: [] });
            if (ev.payload.paths.length > 0) {
              const destId =
                st.view === 'drive'
                  ? (st.breadcrumbs.at(-1)?.id ?? st.rootFolder.id)
                  : st.rootFolder.id;
              const txId = `drop-${Date.now()}`;
              const firstName =
                ev.payload.paths[0].replace(/\\/g, '/').split('/').filter(Boolean).pop() ??
                'Importation';
              startOptimisticTransfer(txId, firstName, 'upload');
              void api
                .uploadLocalPaths(txId, ev.payload.paths, destId, handleTransferEvent)
                .then(() => refreshCurrent());
            }
          }
        })
        .then((u) => {
          unlistenDrop = u;
        })
        .catch(() => {});
    } catch {
      // non-Tauri jsdom test environment
    }
    return () => {
      unlistenAuth?.();
      unlistenFolder?.();
      unlistenSpecial?.();
      unlistenDrop?.();
    };
  }, [handleTransferEvent, refreshCurrent, setAuthenticated, startOptimisticTransfer]);

  const handleOpenItem = useCallback(
    (item: FileItem) => {
      if (item.type === 'dir') {
        void openFolder(item.id, item.name);
        return;
      }
      if (prefs.double_click_action === 'download_open') {
        void api.downloadAndOpen(`open-${Date.now()}`, item.id, item.name, handleTransferEvent);
      } else {
        openQuickLook(item.id);
      }
    },
    [handleTransferEvent, openFolder, openQuickLook, prefs.double_click_action],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Backspace') {
        e.preventDefault();
        void goUp();
      } else if (e.key === ' ' && focusedId != null) {
        e.preventDefault();
        const item = visibleItems.find((i) => i.id === focusedId);
        if (item && item.type !== 'dir') openQuickLook(item.id);
      } else if (e.key === 'Enter' && focusedId != null) {
        const item = visibleItems.find((i) => i.id === focusedId);
        if (item) handleOpenItem(item);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        const idx = visibleItems.findIndex((i) => i.id === focusedId);
        const next = visibleItems[Math.min(visibleItems.length - 1, idx + 1)];
        if (next) selectOnly(next.id);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        const idx = visibleItems.findIndex((i) => i.id === focusedId);
        const prev = visibleItems[Math.max(0, idx - 1)];
        if (prev) selectOnly(prev.id);
      } else if (e.key === 'F2' && focusedId != null) {
        e.preventDefault();
        const item = visibleItems.find((i) => i.id === focusedId);
        if (!item) return;
        const next = window.prompt('Nouveau nom :', item.name);
        if (next?.trim() && next.trim() !== item.name) {
          void api.renameItem(item.id, next.trim()).then(() => refreshCurrent());
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void handleNewFolder();
      } else if (e.key === 'Delete' && selectedIds.size > 0) {
        const targets = visibleItems
          .filter((i) => selectedIds.has(i.id))
          .map((i) => ({ id: i.id, name: i.name }));
        if (targets.length > 0) {
          setPendingTrash({ items: targets, permanent: view === 'trash' });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusedId, goUp, handleOpenItem, openQuickLook, refreshCurrent, selectOnly, selectedIds, visibleItems]);

  const handleNewFolder = async () => {
    const name = window.prompt('Nom du nouveau dossier :');
    if (!name?.trim()) return;
    const parentId = breadcrumbs[breadcrumbs.length - 1]?.id ?? 1;
    await api.createFolder(parentId, name.trim());
    await refreshCurrent();
  };

  const handleImport = async () => {
    const selected = await openDialog({ multiple: true, directory: false });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length === 0) return;
    const destId =
      view === 'drive' ? (breadcrumbs[breadcrumbs.length - 1]?.id ?? rootFolder.id) : rootFolder.id;
    const txId = `up-${Date.now()}`;
    const firstName = paths[0].replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? 'Importation';
    startOptimisticTransfer(txId, firstName, 'upload');
    await api.uploadLocalPaths(txId, paths, destId, handleTransferEvent);
    await refreshCurrent();
  };

  const handleDropMove = async (destDirId: number, draggedId: number | null) => {
    const base =
      draggedId != null && !selectedIds.has(draggedId)
        ? [draggedId]
        : Array.from(selectedIds);
    const ids = base.filter((id) => id !== destDirId);
    if (ids.length === 0) return;
    await api.moveItems(ids, destDirId);
    await refreshCurrent();
  };

  const dropTargetName =
    view === 'drive'
      ? (breadcrumbs[breadcrumbs.length - 1]?.name ?? rootFolder.name)
      : rootFolder.name;

  const activeScrollKey =
    view === 'drive'
      ? `drive:${breadcrumbs[breadcrumbs.length - 1]?.id ?? rootFolder.id}`
      : view === 'categories' && activeCategoryId != null
        ? `category:${activeCategoryId}`
        : view;

  return (
    <div
      data-testid="orvian-shell"
      className="h-screen w-screen bg-backdrop p-0 flex overflow-hidden text-ink"
    >
      <div
        className={`flex-1 flex min-w-0 bg-canvas overflow-hidden transition-[filter] duration-150 ${
          dragOverlay.active ? 'blur-[10px]' : ''
        }`}
      >
        <Sidebar onNewFolder={() => void handleNewFolder()} />
        <div className="flex-1 flex flex-col min-w-0 bg-canvas relative">
          <Topbar />
          <SubHeaderBar />
          <main className="flex-1 min-h-0 overflow-hidden px-6 pb-4">
            {view === 'categories' && activeCategoryId == null ? (
              <SortableCategoryStack
                categories={categories}
                onOpenCategory={(id) => void openSpecialView('categories', id)}
                onCreateCategory={async (name, color) => {
                  await createCategory(name, color);
                }}
                onUpdateCategory={async (id, name, color) => {
                  await updateCategory(id, name, color);
                }}
                onDeleteCategory={async (id) => {
                  await deleteCategory(id);
                }}
              />
            ) : viewMode === 'grid' ? (
              <FileGrid
                items={visibleItems}
                categories={categories}
                scrollKey={activeScrollKey}
                onOpenItem={handleOpenItem}
                onContextMenu={(item, pos) => setCtxMenu({ item, pos })}
                onDropMove={(destId, draggedId) => void handleDropMove(destId, draggedId)}
                onEndReached={view === 'recents' ? () => void loadMoreRecents() : undefined}
                hasMore={view === 'recents' ? hasMore : false}
                loadingMore={view === 'recents' ? loadingMore : false}
              />
            ) : (
              <FileList
                items={visibleItems}
                scrollKey={activeScrollKey}
                onOpenItem={handleOpenItem}
                onContextMenu={(item, pos) => setCtxMenu({ item, pos })}
                onEndReached={view === 'recents' ? () => void loadMoreRecents() : undefined}
                hasMore={view === 'recents' ? hasMore : false}
                loadingMore={view === 'recents' ? loadingMore : false}
              />
            )}
          </main>
        </div>
      </div>

      {authenticated && (
        <button
          type="button"
          aria-label="Importer"
          title="Importer des fichiers"
          onClick={() => void handleImport()}
          style={{ backgroundColor: 'var(--user-accent)' }}
          className="fixed bottom-5 right-5 z-40 w-11 h-11 rounded-full text-white shadow-lg flex items-center justify-center hover:brightness-110 transition-all active:scale-[0.94] cursor-pointer"
        >
          <IconUpload size={18} stroke={2} />
        </button>
      )}

      <QuickLookModal
        items={visibleItems}
        onDownload={(item) => {
          const txId = `dl-${Date.now()}`;
          startOptimisticTransfer(txId, item.name, 'download');
          void api.downloadItems(
            txId,
            [[item.id, item.name, item.type === 'dir']],
            handleTransferEvent,
          );
        }}
      />
      <TransferPill />
      <PersonalizeDrawer />
      <ConfirmTrashModal
        items={pendingTrash.items}
        permanent={pendingTrash.permanent}
        onCancel={() => setPendingTrash({ items: [], permanent: false })}
        onConfirm={() => {
          const ids = pendingTrash.items.map((i) => i.id);
          const isPermanent = pendingTrash.permanent;
          setPendingTrash({ items: [], permanent: false });
          const req = isPermanent
            ? api.permanentlyDeleteTrashItems(ids)
            : api.trashItems(ids);
          void req.then(() => refreshCurrent());
        }}
      />

      {ctxMenu && (
        <ContextMenu
          item={ctxMenu.item}
          position={ctxMenu.pos}
          categories={categories}
          isPinned={pinnedSpaces.some((s) => s.folder_id === ctxMenu.item.id)}
          inTrash={view === 'trash'}
          onClose={() => setCtxMenu(null)}
          onQuickLook={() => openQuickLook(ctxMenu.item.id)}
          onDownload={() => {
            const targets =
              selectedIds.size > 1
                ? visibleItems
                    .filter((i) => selectedIds.has(i.id))
                    .map((i): [number, string, boolean] => [i.id, i.name, i.type === 'dir'])
                : ([[ctxMenu.item.id, ctxMenu.item.name, ctxMenu.item.type === 'dir']] as [
                    number,
                    string,
                    boolean,
                  ][]);
            const txId = `dl-${Date.now()}`;
            startOptimisticTransfer(txId, ctxMenu.item.name, 'download');
            void api.downloadItems(txId, targets, handleTransferEvent);
          }}
          onRename={() => {
            const next = window.prompt('Nouveau nom :', ctxMenu.item.name);
            if (!next?.trim() || next.trim() === ctxMenu.item.name) return;
            void api.renameItem(ctxMenu.item.id, next.trim()).then(() => refreshCurrent());
          }}
          onDuplicate={() => {
            void api.duplicateItem(ctxMenu.item.id).then(() => refreshCurrent());
          }}
          onToggleFavorite={() => {
            void api
              .toggleFavorite(ctxMenu.item.id, !ctxMenu.item.is_favorite)
              .then(() => refreshCurrent());
          }}
          onToggleCategory={(catId, assign) => {
            void api
              .setItemCategory(ctxMenu.item.id, catId, assign)
              .then(() => refreshCurrent());
          }}
          onTogglePin={() => {
            if (pinnedSpaces.some((s) => s.folder_id === ctxMenu.item.id)) {
              void unpinFolder(ctxMenu.item.id);
            } else {
              void pinFolder(ctxMenu.item.id, ctxMenu.item.name, ctxMenu.item.color ?? '#FF007A');
            }
          }}
          onRestore={() => {
            const targets =
              selectedIds.size > 1
                ? visibleItems
                    .filter((i) => selectedIds.has(i.id))
                    .map((i): [number, number] => [i.id, i.parent_id ?? rootFolder.id])
                : ([[ctxMenu.item.id, ctxMenu.item.parent_id ?? rootFolder.id]] as [
                    number,
                    number,
                  ][]);
            void api.restoreTrashItems(targets).then(() => refreshCurrent());
          }}
          onPermanentDelete={() => {
            const targets =
              selectedIds.size > 1
                ? visibleItems
                    .filter((i) => selectedIds.has(i.id))
                    .map((i) => ({ id: i.id, name: i.name }))
                : [{ id: ctxMenu.item.id, name: ctxMenu.item.name }];
            setPendingTrash({ items: targets, permanent: true });
          }}
          onTrash={() => {
            const targets =
              selectedIds.size > 1
                ? visibleItems
                    .filter((i) => selectedIds.has(i.id))
                    .map((i) => ({ id: i.id, name: i.name }))
                : [{ id: ctxMenu.item.id, name: ctxMenu.item.name }];
            setPendingTrash({ items: targets, permanent: false });
          }}
        />
      )}

      <FileUploadOverlay
        active={dragOverlay.active}
        paths={dragOverlay.paths}
        targetFolderName={dropTargetName}
      />

      {authChecked && !authenticated && <TokenOnboardingModal />}
    </div>
  );
}
