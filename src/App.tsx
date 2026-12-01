import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { IconUpload } from '@tabler/icons-react';
import { BulkActionBar } from './components/BulkActionBar';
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

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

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
  const error = useDriveStore((s) => s.error);
  const quickLookId = useDriveStore((s) => s.quickLookId);

  const bootstrap = useDriveStore((s) => s.bootstrap);
  const setAuthenticated = useDriveStore((s) => s.setAuthenticated);
  const openFolder = useDriveStore((s) => s.openFolder);
  const openSpecialView = useDriveStore((s) => s.openSpecialView);
  const createCategory = useDriveStore((s) => s.createCategory);
  const updateCategory = useDriveStore((s) => s.updateCategory);
  const deleteCategory = useDriveStore((s) => s.deleteCategory);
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
  const personalizeOpen = usePrefsStore((s) => s.personalizeOpen);
  const loadPrefs = usePrefsStore((s) => s.loadPrefs);
  const pinFolder = usePrefsStore((s) => s.pinFolder);
  const unpinFolder = usePrefsStore((s) => s.unpinFolder);

  const [ctxMenu, setCtxMenu] = useState<{ item: FileItem; pos: { x: number; y: number } } | null>(
    null,
  );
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
    let disposed = false;
    let unlistenAuth: (() => void) | undefined;
    let unlistenFolder: (() => void) | undefined;
    let unlistenSpecial: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;

    // Late-resolving listener registrations are immediately unregistered if the
    // component unmounted meanwhile, so no handler can run twice.
    const keep = (unlisten: () => void, slot: 'auth' | 'folder' | 'special' | 'drop') => {
      if (disposed) {
        unlisten();
        return;
      }
      if (slot === 'auth') unlistenAuth = unlisten;
      else if (slot === 'folder') unlistenFolder = unlisten;
      else if (slot === 'special') unlistenSpecial = unlisten;
      else unlistenDrop = unlisten;
    };

    void listen('auth-required', () => setAuthenticated(false))
      .then((u) => keep(u, 'auth'))
      .catch(() => {});

    void listen<number>('folder-updated', (ev) => {
      const st = useDriveStore.getState();
      const curDir = st.breadcrumbs.at(-1)?.id ?? 1;
      if (st.view === 'drive' && ev.payload === curDir) {
        // The backend already refreshed its cache: read it locally instead of
        // firing a second network request, and never overwrite a newer folder.
        void api
          .getCachedFolder(curDir, st.sortBy, st.sortDir)
          .then((page) => {
            if (page?.files) {
              useDriveStore.getState().applyCachedFolder(curDir, page.files);
            }
          })
          .catch(() => {});
      }
    })
      .then((u) => keep(u, 'folder'))
      .catch(() => {});

    void listen<string>('special-view-updated', (ev) => {
      const st = useDriveStore.getState();
      const activeKey =
        st.view === 'categories' && st.activeCategoryId != null
          ? `category:${st.activeCategoryId}`
          : st.view;
      if (ev.payload !== activeKey || st.view === 'drive' || st.view === 'search') return;
      const apiView = st.view === 'categories' ? 'category' : st.view;
      void api
        .getCachedSpecialView(apiView, st.activeCategoryId)
        .then((page) => {
          if (!page) return;
          const latest = useDriveStore.getState();
          const latestKey =
            latest.view === 'categories' && latest.activeCategoryId != null
              ? `category:${latest.activeCategoryId}`
              : latest.view;
          if (latestKey === ev.payload) latest.applyCachedSpecialView(latestKey, page);
        })
        .catch(() => {});
    })
      .then((u) => keep(u, 'special'))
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
              st.startOptimisticTransfer(txId, firstName, 'upload');
              void api
                .uploadLocalPaths(txId, ev.payload.paths, destId, st.handleTransferEvent)
                .then(() => useDriveStore.getState().refreshAfterMutation())
                .catch((err) => useDriveStore.getState().failTransfer(txId, toErrorMessage(err)));
            }
          }
        })
        .then((u) => keep(u, 'drop'))
        .catch(() => {});
    } catch {
      // non-Tauri jsdom test environment
    }
    return () => {
      disposed = true;
      unlistenAuth?.();
      unlistenFolder?.();
      unlistenSpecial?.();
      unlistenDrop?.();
    };
  }, [setAuthenticated]);

  const handleOpenItem = useCallback(
    (item: FileItem) => {
      if (item.type === 'dir') {
        void openFolder(item.id, item.name);
        return;
      }
      if (prefs.double_click_action === 'download_open') {
        const txId = `open-${Date.now()}`;
        startOptimisticTransfer(txId, item.name, 'download');
        void api
          .downloadAndOpen(txId, item.id, item.name, handleTransferEvent)
          .catch((err) => useDriveStore.getState().failTransfer(txId, toErrorMessage(err)));
      } else {
        openQuickLook(item.id);
      }
    },
    [handleTransferEvent, openFolder, openQuickLook, prefs.double_click_action, startOptimisticTransfer],
  );

  const handleNewFolder = useCallback(async () => {
    const name = window.prompt('Nom du nouveau dossier :');
    if (!name?.trim()) return;
    // Read the live breadcrumb so a shortcut never targets a stale folder.
    const parentId = useDriveStore.getState().breadcrumbs.at(-1)?.id ?? 1;
    await api.createFolder(parentId, name.trim());
    await useDriveStore.getState().refreshAfterMutation();
  }, []);

  const handleImport = useCallback(async () => {
    const selected = await openDialog({ multiple: true, directory: false });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length === 0) return;
    const st = useDriveStore.getState();
    const destId =
      st.view === 'drive'
        ? (st.breadcrumbs.at(-1)?.id ?? st.rootFolder.id)
        : st.rootFolder.id;
    const txId = `up-${Date.now()}`;
    const firstName = paths[0].replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? 'Importation';
    st.startOptimisticTransfer(txId, firstName, 'upload');
    try {
      await api.uploadLocalPaths(txId, paths, destId, st.handleTransferEvent);
      await useDriveStore.getState().refreshAfterMutation();
    } catch (err) {
      useDriveStore.getState().failTransfer(txId, toErrorMessage(err));
    }
  }, []);

  const handleDropMove = useCallback(async (destDirId: number, draggedId: number | null) => {
    const st = useDriveStore.getState();
    const base =
      draggedId != null && !st.selectedIds.has(draggedId) ? [draggedId] : Array.from(st.selectedIds);
    const ids = base.filter((id) => id !== destDirId);
    if (ids.length === 0) return;
    await api.moveItems(ids, destDirId);
    await useDriveStore.getState().refreshAfterMutation();
  }, []);

  const handleContextMenu = useCallback((item: FileItem, pos: { x: number; y: number }) => {
    setCtxMenu({ item, pos });
  }, []);

  const handleEndReached = useCallback(() => {
    void useDriveStore.getState().loadMoreRecents();
  }, []);

  const modalOpen =
    quickLookId != null ||
    pendingTrash.items.length > 0 ||
    ctxMenu !== null ||
    personalizeOpen ||
    (authChecked && !authenticated);

  const keyStateRef = useRef({
    modalOpen,
    view,
    focusedId,
    selectedIds,
    visibleItems,
  });
  keyStateRef.current = { modalOpen, view, focusedId, selectedIds, visibleItems };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = keyStateRef.current;
      if (e.defaultPrevented) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.target instanceof HTMLElement && e.target.isContentEditable) return;
      // A modal owns the keyboard while open: grid shortcuts must stay inert behind it.
      if (st.modalOpen) return;

      if (e.key === 'Backspace') {
        e.preventDefault();
        void goUp();
      } else if (e.key === ' ' && st.focusedId != null) {
        e.preventDefault();
        const item = st.visibleItems.find((i) => i.id === st.focusedId);
        if (item && item.type !== 'dir') openQuickLook(item.id);
      } else if (e.key === 'Enter' && st.focusedId != null) {
        const item = st.visibleItems.find((i) => i.id === st.focusedId);
        if (item) handleOpenItem(item);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        const idx = st.visibleItems.findIndex((i) => i.id === st.focusedId);
        const next = st.visibleItems[Math.min(st.visibleItems.length - 1, idx + 1)];
        if (next) selectOnly(next.id);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        const idx = st.visibleItems.findIndex((i) => i.id === st.focusedId);
        const prev = st.visibleItems[Math.max(0, idx - 1)];
        if (prev) selectOnly(prev.id);
      } else if (e.key === 'F2' && st.focusedId != null) {
        e.preventDefault();
        const item = st.visibleItems.find((i) => i.id === st.focusedId);
        if (!item) return;
        const next = window.prompt('Nouveau nom :', item.name);
        if (next?.trim() && next.trim() !== item.name) {
          void api
            .renameItem(item.id, next.trim())
            .then(() => useDriveStore.getState().refreshAfterMutation());
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void handleNewFolder();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        useDriveStore.getState().setSelection(st.visibleItems.map((i) => i.id));
      } else if (e.key === 'Escape' && st.selectedIds.size > 0) {
        useDriveStore.getState().clearSelection();
      } else if (e.key === 'Delete' && st.selectedIds.size > 0) {
        const targets = st.visibleItems
          .filter((i) => st.selectedIds.has(i.id))
          .map((i) => ({ id: i.id, name: i.name }));
        if (targets.length > 0) {
          setPendingTrash({ items: targets, permanent: st.view === 'trash' });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goUp, handleNewFolder, handleOpenItem, openQuickLook, selectOnly]);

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
                error={error}
                onRetry={() => void refreshCurrent()}
                onOpenItem={handleOpenItem}
                onContextMenu={handleContextMenu}
                onDropMove={handleDropMove}
                onEndReached={view === 'recents' ? handleEndReached : undefined}
                hasMore={view === 'recents' ? hasMore : false}
                loadingMore={view === 'recents' ? loadingMore : false}
              />
            ) : (
              <FileList
                items={visibleItems}
                scrollKey={activeScrollKey}
                error={error}
                onRetry={() => void refreshCurrent()}
                onOpenItem={handleOpenItem}
                onContextMenu={handleContextMenu}
                onDropMove={handleDropMove}
                onEndReached={view === 'recents' ? handleEndReached : undefined}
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

      <BulkActionBar
        selectedItems={visibleItems.filter((i) => selectedIds.has(i.id))}
        totalCount={visibleItems.length}
        categories={categories}
        inTrash={view === 'trash'}
        onSelectAll={() => useDriveStore.getState().setSelection(visibleItems.map((i) => i.id))}
        onClear={() => useDriveStore.getState().clearSelection()}
        onToggleCategory={(catId, assign) => {
          const ids = visibleItems.filter((i) => selectedIds.has(i.id)).map((i) => i.id);
          if (ids.length === 0) return;
          void api
            .setItemsCategory(ids, catId, assign)
            .then(() => useDriveStore.getState().refreshAfterMutation());
        }}
        onToggleFavorite={(favorite) => {
          const ids = visibleItems.filter((i) => selectedIds.has(i.id)).map((i) => i.id);
          if (ids.length === 0) return;
          void api
            .setItemsFavorite(ids, favorite)
            .then(() => useDriveStore.getState().refreshAfterMutation());
        }}
        onTrash={() => {
          const targets = visibleItems
            .filter((i) => selectedIds.has(i.id))
            .map((i) => ({ id: i.id, name: i.name }));
          if (targets.length > 0) setPendingTrash({ items: targets, permanent: false });
        }}
        onRestore={() => {
          const targets = visibleItems
            .filter((i) => selectedIds.has(i.id))
            .map((i): [number, number] => [i.id, i.parent_id ?? rootFolder.id]);
          if (targets.length === 0) return;
          void api
            .restoreTrashItems(targets)
            .then(() => useDriveStore.getState().refreshAfterMutation());
        }}
        onPermanentDelete={() => {
          const targets = visibleItems
            .filter((i) => selectedIds.has(i.id))
            .map((i) => ({ id: i.id, name: i.name }));
          if (targets.length > 0) setPendingTrash({ items: targets, permanent: true });
        }}
      />

      <QuickLookModal
        items={visibleItems}
        onDownload={(item) => {
          const txId = `dl-${Date.now()}`;
          startOptimisticTransfer(txId, item.name, 'download');
          void api
            .downloadItems(txId, [[item.id, item.name, item.type === 'dir']], handleTransferEvent)
            .catch((err) => useDriveStore.getState().failTransfer(txId, toErrorMessage(err)));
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
          void req
            .then(() => useDriveStore.getState().refreshAfterMutation())
            .catch(() => useDriveStore.getState().refreshCurrent());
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
            void api
              .downloadItems(txId, targets, handleTransferEvent)
              .catch((err) => useDriveStore.getState().failTransfer(txId, toErrorMessage(err)));
          }}
          onRename={() => {
            const next = window.prompt('Nouveau nom :', ctxMenu.item.name);
            if (!next?.trim() || next.trim() === ctxMenu.item.name) return;
            void api
              .renameItem(ctxMenu.item.id, next.trim())
              .then(() => useDriveStore.getState().refreshAfterMutation());
          }}
          onDuplicate={() => {
            void api
              .duplicateItem(ctxMenu.item.id)
              .then(() => useDriveStore.getState().refreshAfterMutation());
          }}
          onToggleFavorite={() => {
            if (selectedIds.size > 1) {
              const ids = visibleItems.filter((i) => selectedIds.has(i.id)).map((i) => i.id);
              void api
                .setItemsFavorite(ids, !ctxMenu.item.is_favorite)
                .then(() => useDriveStore.getState().refreshAfterMutation());
            } else {
              void api
                .toggleFavorite(ctxMenu.item.id, !ctxMenu.item.is_favorite)
                .then(() => useDriveStore.getState().refreshAfterMutation());
            }
          }}
          onToggleCategory={(catId, assign) => {
            if (selectedIds.size > 1) {
              const ids = visibleItems.filter((i) => selectedIds.has(i.id)).map((i) => i.id);
              void api
                .setItemsCategory(ids, catId, assign)
                .then(() => useDriveStore.getState().refreshAfterMutation());
            } else {
              void api
                .setItemCategory(ctxMenu.item.id, catId, assign)
                .then(() => useDriveStore.getState().refreshAfterMutation());
            }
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
            void api
              .restoreTrashItems(targets)
              .then(() => useDriveStore.getState().refreshAfterMutation());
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
