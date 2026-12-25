import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { IconArrowBackUp, IconTrashX } from '@tabler/icons-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ApiErrorToast, UploadFab } from './components/AppOverlays';
import { BulkActionBar } from './components/BulkActionBar';
import { ConfirmDuplicateUploadModal } from './components/ConfirmDuplicateUploadModal';
import { ConfirmTrashModal } from './components/ConfirmTrashModal';
import { ContextMenu } from './components/ContextMenu';
import { FileGrid } from './components/FileGrid';
import { FileList } from './components/FileList';
import { FileUploadOverlay } from './components/FileUploadOverlay';
import { NavigationTabBar } from './components/NavigationTabBar';
import { FolderColorModal } from './components/FolderColorModal';
import { FolderPickerModal } from './components/FolderPickerModal';
import { PromptModal } from './components/PromptModal';
import { classifyPreview } from './lib/format';
import { getMosaicNavigationItem } from './lib/gridLayout';
import { matchesSearchQuery, parseSearchQuery } from './lib/searchQuery';
import { prewarmVideoImmediate, warmProxySessionInfo } from './lib/videoPrewarm';
import { useAutoLoadFilteredEmpty } from './hooks/useAutoLoadFilteredEmpty';
import { useNavigationTabs } from './hooks/useNavigationTabs';

const PersonalizeDrawer = lazy(() =>
  import('./components/PersonalizeDrawer').then((m) => ({ default: m.PersonalizeDrawer })),
);
const QuickLookModal = lazy(() =>
  import('./components/QuickLookModal').then((m) => ({ default: m.QuickLookModal })),
);
const SortableCategoryStack = lazy(() =>
  import('./components/SortableCategoryStack').then((m) => ({ default: m.SortableCategoryStack })),
);
const StorageView = lazy(() =>
  import('./components/StorageView').then((m) => ({ default: m.StorageView })),
);
import { Sidebar } from './components/Sidebar';
import { SubHeaderBar } from './components/SubHeaderBar';
import { SubtitleToast } from './components/SubtitleToast';
import { TokenOnboardingModal } from './components/TokenOnboardingModal';
import { Topbar } from './components/Topbar';
import { TransferPill } from './components/TransferPill';
import { UpdateToast } from './components/UpdateToast';
import { api, type FileItem, type SubtitleProgressEvent, type VideoMeta, type ViewTotalSummary } from './lib/tauri';
import { classifyFileFilterType, classifyVideoQuality, useDriveStore } from './stores/driveStore';
import { usePrefsStore } from './stores/prefsStore';
import { isSubtitleJobRunning, useSubtitleStore } from './stores/subtitleStore';
import { useUpdateStore } from './stores/updateStore';

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function baseName(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || p;
}

async function fetchFreshFolderItems(
  destId: number,
  orderBy: string,
  orderDir: string,
): Promise<FileItem[] | null> {
  // Do not use the displayed or cached page as proof that a name is absent.
  // Follow the server cursor until the directory check is complete.
  const first = await api.listFolder(destId, orderBy, orderDir, true);
  // A missing index is not an empty directory. Let the server apply its
  // conflict policy instead of showing a popup based on incomplete data.
  if (first === null || first === undefined) return null;
  const items = [...first.files];
  let cursor = first.cursor;
  let hasMore = first.has_more;
  const seenCursors = new Set<string>();
  while (hasMore) {
    if (!cursor || seenCursors.has(cursor)) {
      throw new Error('la pagination du dossier est incomplète ou invalide');
    }
    seenCursors.add(cursor);
    const page = await api.listFolderPage(destId, cursor, orderBy, orderDir, 1000);
    items.push(...page.files);
    cursor = page.cursor;
    hasMore = page.has_more;
  }
  return items;
}

function newTransferId(prefix: string): string {
  const rnd =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rnd}`;
}

const EMPTY_ORIENTATIONS: Record<number, 'landscape' | 'portrait' | 'square'> = {};
const EMPTY_VIDEO_META: Record<number, VideoMeta> = {};
const FOCUS_AUTH_CHECK_THROTTLE_MS = 2 * 60 * 1000;

export default function App() {
  const authenticated = useDriveStore((s) => s.authenticated);
  const authChecked = useDriveStore((s) => s.authChecked);
  const view = useDriveStore((s) => s.view);
  const searchQuery = useDriveStore((s) => s.searchQuery);
  const searchScope = useDriveStore((s) => s.searchScope);
  const searchOrigin = useDriveStore((s) => s.searchOrigin);
  const searchDirectoryId = useDriveStore((s) => s.searchDirectoryId);
  const isTrashContext =
    view === 'trash' ||
    (view === 'search' &&
      (searchScope === 'trash' || (searchScope === 'folder' && searchOrigin?.view === 'trash')));
  const activeCategoryId = useDriveStore((s) => s.activeCategoryId);
  const activeCategoryIds = useDriveStore((s) => s.activeCategoryIds);
  const items = useDriveStore((s) => s.items);
  const categories = useDriveStore((s) => s.categories);
  const viewMode = useDriveStore((s) => s.viewMode);
  const localFilter = useDriveStore((s) => s.localFilter);
  const fileTypeFilter = useDriveStore((s) => s.fileTypeFilter);
  const videoOrientationFilter = useDriveStore((s) => s.videoOrientationFilter);
  const videoQualityFilter = useDriveStore((s) => s.videoQualityFilter);
  const videoOrientations = useDriveStore((s) =>
    s.videoOrientationFilter === 'all' ? EMPTY_ORIENTATIONS : s.videoOrientations,
  );
  const videoMetaForFilter = useDriveStore((s) =>
    s.videoQualityFilter === 'all' ? EMPTY_VIDEO_META : s.videoMeta,
  );
  const resolveVisibleVideoOrientations = useDriveStore((s) => s.resolveVisibleVideoOrientations);
  const fetchVideoMetadata = useDriveStore((s) => s.fetchVideoMetadata);
  const breadcrumbs = useDriveStore((s) => s.breadcrumbs);
  const trashBreadcrumbs = useDriveStore((s) => s.trashBreadcrumbs);
  const error = useDriveStore((s) => s.error);
  const quickLookId = useDriveStore((s) => s.quickLookId);
  const undoToast = useDriveStore((s) => s.undoToast);
  const apiError = useDriveStore((s) => s.apiError);

  const bootstrap = useDriveStore((s) => s.bootstrap);
  const setAuthenticated = useDriveStore((s) => s.setAuthenticated);
  const openFolder = useDriveStore((s) => s.openFolder);
  const openSpecialView = useDriveStore((s) => s.openSpecialView);
  const openCrossCategories = useDriveStore((s) => s.openCrossCategories);
  const openTrashFolder = useDriveStore((s) => s.openTrashFolder);
  const emptyTrash = useDriveStore((s) => s.emptyTrash);
  const createCategory = useDriveStore((s) => s.createCategory);
  const updateCategory = useDriveStore((s) => s.updateCategory);
  const deleteCategory = useDriveStore((s) => s.deleteCategory);
  const hasMore = useDriveStore((s) => s.hasMore);
  const loading = useDriveStore((s) => s.loading);
  const loadingMore = useDriveStore((s) => s.loadingMore);
  const goUp = useDriveStore((s) => s.goUp);
  const refreshCurrent = useDriveStore((s) => s.refreshCurrent);
  const selectOnly = useDriveStore((s) => s.selectOnly);
  const openQuickLook = useDriveStore((s) => s.openQuickLook);
  const rootFolder = useDriveStore((s) => s.rootFolder);
  const startOptimisticTransfer = useDriveStore((s) => s.startOptimisticTransfer);
  const handleTransferEvent = useDriveStore((s) => s.handleTransferEvent);

  const reducedMotion = useReducedMotion();
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [emptyingTrash, setEmptyingTrash] = useState(false);

  useEffect(() => {
    if (!confirmEmptyTrash) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !emptyingTrash) {
        e.preventDefault();
        setConfirmEmptyTrash(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmEmptyTrash, emptyingTrash]);
  const [promptModal, setPromptModal] = useState<
    | { mode: 'new-folder' }
    | { mode: 'rename'; item: { id: number; name: string } }
    | null
  >(null);

  const doubleClickAction = usePrefsStore((s) => s.prefs.double_click_action);
  const tabsEnabled = usePrefsStore((s) => s.prefs.tabs_enabled !== false);
  const tabsFolderBehavior = usePrefsStore(
    (s) => s.prefs.tabs_folder_behavior ?? 'current',
  );
  const tabsShowClose = usePrefsStore((s) => s.prefs.tabs_show_close !== false);
  const {
    tabs: navigationTabs,
    activeTabId: activeNavigationTabId,
    openInNewTab,
    openRootInNewTab,
    activateTab: activateNavigationTab,
    closeTab: closeNavigationTab,
    reorderTabs: reorderNavigationTabs,
  } = useNavigationTabs(tabsEnabled);
  const personalizeOpen = usePrefsStore((s) => s.personalizeOpen);
  const loadPrefs = usePrefsStore((s) => s.loadPrefs);
  const pinFolder = usePrefsStore((s) => s.pinFolder);
  const unpinFolder = usePrefsStore((s) => s.unpinFolder);

  const [ctxMenu, setCtxMenu] = useState<{ item: FileItem; pos: { x: number; y: number } } | null>(
    null,
  );
  const ctxVideoId =
    ctxMenu &&
    ctxMenu.item.type !== 'dir' &&
    classifyPreview(ctxMenu.item.name, ctxMenu.item.mime_type) === 'video'
      ? ctxMenu.item.id
      : null;
  const ctxSubtitleStatus = useSubtitleStore((s) => {
    if (ctxVideoId == null) return 'idle' as const;
    const job = s.jobs[ctxVideoId];
    if (job && isSubtitleJobRunning(job.stage)) return 'running' as const;
    if (s.ready[ctxVideoId]) return 'ready' as const;
    return 'idle' as const;
  });
  useEffect(() => {
    if (ctxVideoId == null || useSubtitleStore.getState().ready[ctxVideoId]) return;
    let cancelled = false;
    void api
      .getSubtitleStatus(ctxVideoId)
      .then((info) => {
        if (!cancelled && info) useSubtitleStore.getState().setReadyInfo(info);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ctxVideoId]);
  const [pendingTrash, setPendingTrash] = useState<{
    items: { id: number; name: string }[];
    permanent: boolean;
  }>({ items: [], permanent: false });
  const [folderPicker, setFolderPicker] = useState<{
    mode: 'move' | 'copy';
    ids: number[];
  } | null>(null);
  const [colorModalFolder, setColorModalFolder] = useState<{
    id: number;
    name: string;
    color: string;
  } | null>(null);
  const [dragOverlay, setDragOverlay] = useState<{ active: boolean; paths: string[] }>({
    active: false,
    paths: [],
  });
  const [pendingDuplicateUpload, setPendingDuplicateUpload] = useState<{
    destId: number;
    targetFolderName: string;
    allPaths: string[];
    nonDuplicatePaths: string[];
    duplicatePaths: string[];
    duplicateNames: string[];
    prefix: 'drop' | 'up';
  } | null>(null);

  const executeUpload = useCallback((paths: string[], destId: number, prefix: 'drop' | 'up') => {
    if (paths.length === 0) return;
    const st = useDriveStore.getState();
    const txId = newTransferId(prefix);
    const firstName = baseName(paths[0]) || 'Importation';
    st.startOptimisticTransfer(txId, firstName, 'upload', { localPaths: paths });
    void api
      .uploadLocalPaths(txId, paths, destId, st.handleTransferEvent)
      .catch((err) => useDriveStore.getState().failTransfer(txId, toErrorMessage(err)))
      .finally(async () => {
        if (!useDriveStore.getState().authenticated) return;
        await useDriveStore.getState().refreshAfterMutation({ invalidateFolderId: destId });
        if (!useDriveStore.getState().authenticated) return;
        const refreshError = useDriveStore.getState().error;
        if (refreshError) {
          useDriveStore.getState().setApiError({
            message: `Impossible de rafraîchir après l'envoi : ${refreshError}`,
          });
        }
      })
      .catch((err) =>
        useDriveStore.getState().setApiError({
          message: `Impossible de rafraîchir après l'envoi : ${toErrorMessage(err)}`,
        }),
      );
  }, []);

  const initiateUpload = useCallback(
    async (paths: string[], prefix: 'drop' | 'up') => {
      if (paths.length === 0) return;
      const st = useDriveStore.getState();
      const destId =
        st.view === 'drive'
          ? (st.breadcrumbs.at(-1)?.id ?? st.rootFolder.id)
          : st.rootFolder.id;
      const targetFolderName =
        st.view === 'drive'
          ? (st.breadcrumbs.at(-1)?.name ?? st.rootFolder.name)
          : st.rootFolder.name;

      let existingItems: FileItem[] | null;
      try {
        existingItems = await fetchFreshFolderItems(destId, st.sortBy, st.sortDir);
      } catch (err) {
        useDriveStore.getState().setApiError({
          message: `Impossible de vérifier les doublons avant l'envoi : ${toErrorMessage(err)}`,
        });
        return;
      }

      if (existingItems === null) {
        executeUpload(paths, destId, prefix);
        return;
      }

      const existingNames = new Set(existingItems.map((item) => item.name.trim().toLowerCase()));
      const duplicateNames: string[] = [];
      const duplicatePaths: string[] = [];
      const nonDuplicatePaths: string[] = [];
      for (const p of paths) {
        const name = baseName(p);
        const normalizedName = name.trim().toLowerCase();
        if (existingNames.has(normalizedName)) {
          duplicateNames.push(name);
          duplicatePaths.push(p);
        } else {
          nonDuplicatePaths.push(p);
          // Also detect two roots with the same basename in this batch.
          existingNames.add(normalizedName);
        }
      }

      if (duplicateNames.length === 0) {
        executeUpload(paths, destId, prefix);
        return;
      }

      // Never hold healthy files hostage to the duplicate confirmation.
      executeUpload(nonDuplicatePaths, destId, prefix);
      setPendingDuplicateUpload({
        destId,
        targetFolderName,
        allPaths: paths,
        nonDuplicatePaths,
        duplicatePaths,
        duplicateNames,
        prefix,
      });
    },
    [executeUpload],
  );

  useEffect(() => {
    if (videoOrientationFilter !== 'all') {
      void resolveVisibleVideoOrientations();
    }
  }, [items, videoOrientationFilter, resolveVisibleVideoOrientations]);

  useEffect(() => {
    if (videoQualityFilter !== 'all') {
      const ids = items.filter((i) => classifyFileFilterType(i) === 'video').map((i) => i.id);
      if (ids.length > 0) void fetchVideoMetadata(ids);
    }
  }, [items, videoQualityFilter, fetchVideoMetadata]);

  const visibleItems = useMemo(() => {
    const parsedLocal =
      view !== 'search' && localFilter.trim() ? parseSearchQuery(localFilter) : null;
    const hasType = fileTypeFilter !== 'all';
    const hasOrient = videoOrientationFilter !== 'all';
    const hasQuality = videoQualityFilter !== 'all';
    if (!parsedLocal && !hasType && !hasOrient && !hasQuality) return items;
    return items.filter((item) => {
      if (parsedLocal && !matchesSearchQuery(item.name, parsedLocal)) return false;
      const itemType = classifyFileFilterType(item);
      if (hasOrient) {
        if (itemType !== 'video') return false;
        if (videoOrientations[item.id] !== videoOrientationFilter) return false;
      }
      if (hasQuality) {
        if (itemType !== 'video') return false;
        if (classifyVideoQuality(videoMetaForFilter[item.id]) !== videoQualityFilter) return false;
      }
      if (hasType && itemType !== fileTypeFilter) return false;
      return true;
    });
  }, [
    items,
    view,
    localFilter,
    fileTypeFilter,
    videoOrientationFilter,
    videoOrientations,
    videoQualityFilter,
    videoMetaForFilter,
  ]);

  useEffect(() => {
    void loadPrefs();
    void bootstrap();
    const timer = window.setTimeout(() => {
      void useUpdateStore.getState().checkForUpdate(true);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [bootstrap, loadPrefs]);

  useEffect(() => {
    if (!authenticated) return;
    warmProxySessionInfo();
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated || loading || visibleItems.length === 0) return;
    const firstVideo = visibleItems.find((i) => classifyFileFilterType(i) === 'video');
    if (firstVideo) {
      prewarmVideoImmediate(firstVideo.id);
    }
  }, [authenticated, loading, visibleItems]);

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

  const lastAuthCheckRef = useRef<number>(0);

  useEffect(() => {
    if (!authenticated) return;
    lastAuthCheckRef.current = Date.now();
    const check = async () => {
      try {
        lastAuthCheckRef.current = Date.now();
        await api.getProfile();
      } catch (err) {
        if (toErrorMessage(err).toLowerCase().includes('authentication required')) {
          useDriveStore.getState().setAuthenticated(false);
        }
      }
    };
    const onWindowFocus = () => {
      if (Date.now() - lastAuthCheckRef.current < FOCUS_AUTH_CHECK_THROTTLE_MS) return;
      void check();
    };
    window.addEventListener('focus', onWindowFocus);
    const interval = window.setInterval(() => void check(), 5 * 60 * 1000);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
      window.clearInterval(interval);
    };
  }, [authenticated]);

  useEffect(() => {
    let disposed = false;
    let unlistenAuth: (() => void) | undefined;
    let unlistenFolder: (() => void) | undefined;
    let unlistenSpecial: (() => void) | undefined;
    let unlistenViewTotal: (() => void) | undefined;
    let unlistenVideoMeta: (() => void) | undefined;
    let unlistenSubtitle: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;

    // Late-resolving listener registrations are immediately unregistered if the
    // component unmounted meanwhile, so no handler can run twice.
    const keep = (
      unlisten: () => void,
      slot: 'auth' | 'folder' | 'special' | 'viewTotal' | 'videoMeta' | 'subtitle' | 'drop',
    ) => {
      if (disposed) {
        unlisten();
        return;
      }
      if (slot === 'auth') unlistenAuth = unlisten;
      else if (slot === 'folder') unlistenFolder = unlisten;
      else if (slot === 'special') unlistenSpecial = unlisten;
      else if (slot === 'viewTotal') unlistenViewTotal = unlisten;
      else if (slot === 'videoMeta') unlistenVideoMeta = unlisten;
      else if (slot === 'subtitle') unlistenSubtitle = unlisten;
      else unlistenDrop = unlisten;
    };

    void listen('auth-required', () => setAuthenticated(false))
      .then((u) => keep(u, 'auth'))
      .catch(() => {});

    void listen<number>('folder-updated', (ev) => {
      const st = useDriveStore.getState();
      const curDir = st.breadcrumbs.at(-1)?.id ?? 1;
      if (st.view === 'drive' && ev.payload === curDir) {
        const expectedSort = { sortBy: st.sortBy, sortDir: st.sortDir };
        void api
          .getCachedFolder(curDir, st.sortBy, st.sortDir)
          .then((page) => {
            if (page?.files) {
              useDriveStore.getState().applyCachedFolder(curDir, page, expectedSort);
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

    void listen<ViewTotalSummary>('view-total-updated', (ev) => {
      if (ev.payload) {
        useDriveStore.getState().applyViewTotal(ev.payload);
      }
    })
      .then((u) => keep(u, 'viewTotal'))
      .catch(() => {});

    void listen<{ file_id: number; meta: VideoMeta }>('video-meta-updated', (ev) => {
      if (ev.payload?.meta) {
        useDriveStore.getState().applyVideoMeta(ev.payload.file_id, ev.payload.meta);
      }
    })
      .then((u) => keep(u, 'videoMeta'))
      .catch(() => {});

    void listen<SubtitleProgressEvent>('subtitle-job-progress', (ev) => {
      if (ev.payload) {
        useSubtitleStore.getState().applyProgress(ev.payload);
      }
    })
      .then((u) => keep(u, 'subtitle'))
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
              void initiateUpload(ev.payload.paths, 'drop');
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
      unlistenViewTotal?.();
      unlistenVideoMeta?.();
      unlistenSubtitle?.();
      unlistenDrop?.();
    };
  }, [initiateUpload, setAuthenticated]);

  const handleOpenItem = useCallback(
    (item: FileItem, options?: { newTab?: boolean }) => {
      const st = useDriveStore.getState();
      const inTrashNow =
        st.view === 'trash' ||
        (st.view === 'search' &&
          (st.searchScope === 'trash' ||
            (st.searchScope === 'folder' && st.searchOrigin?.view === 'trash')));
      if (item.type === 'dir') {
        if (options?.newTab || (tabsEnabled && tabsFolderBehavior === 'new')) {
          openInNewTab(
            { id: item.id, name: item.name },
            { inTrash: inTrashNow },
          );
        } else if (inTrashNow) {
          void openTrashFolder(item.id, item.name);
        } else {
          void openFolder(item.id, item.name);
        }
        return;
      }
      if (doubleClickAction === 'download_open') {
        const txId = newTransferId('open');
        startOptimisticTransfer(txId, item.name, 'download', {
          fileId: item.id,
          inTrash: inTrashNow,
        });
        void api
          .downloadAndOpen(txId, item.id, item.name, handleTransferEvent)
          .catch((err) => useDriveStore.getState().failTransfer(txId, toErrorMessage(err)));
      } else {
        openQuickLook(item.id);
      }
    },
    [
      doubleClickAction,
      handleTransferEvent,
      openInNewTab,
      tabsEnabled,
      tabsFolderBehavior,
      openFolder,
      openQuickLook,
      openTrashFolder,
      startOptimisticTransfer,
    ],
  );

  const handleNewFolder = useCallback(() => {
    setPromptModal({ mode: 'new-folder' });
  }, []);

  const handleImport = useCallback(async () => {
    const selected = await openDialog({ multiple: true, directory: false });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length === 0) return;
    await initiateUpload(paths, 'up');
  }, [initiateUpload]);

  const visibleItemsRef = useRef(visibleItems);
  visibleItemsRef.current = visibleItems;

  const handleDropMove = useCallback(async (destDirId: number, draggedId: number | null) => {
    const st = useDriveStore.getState();
    const inTrashNow =
      st.view === 'trash' ||
      (st.view === 'search' &&
        (st.searchScope === 'trash' ||
          (st.searchScope === 'folder' && st.searchOrigin?.view === 'trash')));
    if (inTrashNow || draggedId == null) return;
    const isDraggedSelected = st.selectAllMode
      ? !st.excludedIds.has(draggedId)
      : st.selectedIds.has(draggedId);
    const base = !isDraggedSelected
      ? [draggedId]
      : st.selectAllMode
        ? (await st.resolveSelectedItems(visibleItemsRef.current)).map((i) => i.id)
        : Array.from(st.selectedIds);
    const ids = base.filter((id) => id !== destDirId);
    if (ids.length === 0) return;
    const runMove = async () => {
      useDriveStore.getState().optimisticRemove(ids, { invalidateDestId: destDirId });
      try {
        const res = await api.moveItems(ids, destDirId);
        if (res?.cancel_ids?.length) {
          useDriveStore.getState().recordUndo('Déplacement', res.cancel_ids);
        }
        if (res?.failed?.length) {
          useDriveStore.getState().setApiError({
            message: `${res.failed.length} élément(s) n'ont pas pu être déplacés.`,
          });
          await useDriveStore.getState().refreshAfterMutation({ invalidateFolderId: destDirId });
        }
      } catch (err) {
        useDriveStore.getState().setApiError({
          message: `Impossible de déplacer : ${toErrorMessage(err)}`,
          retry: () => void runMove(),
        });
        await useDriveStore.getState().refreshAfterMutation({ invalidateFolderId: destDirId });
      }
    };
    await runMove();
  }, []);

  const handleContextMenu = useCallback((item: FileItem, pos: { x: number; y: number }) => {
    setCtxMenu({ item, pos });
  }, []);

  const handleRetryCurrent = useCallback(() => {
    void refreshCurrent();
  }, [refreshCurrent]);

  const handleOpenEmptyTrash = useCallback(() => {
    setConfirmEmptyTrash(true);
  }, []);

  const handleQuickLookDownload = useCallback(
    (item: FileItem) => {
      const txId = newTransferId('dl');
      const st = useDriveStore.getState();
      startOptimisticTransfer(txId, item.name, 'download', {
        fileId: item.id,
        inTrash:
          st.view === 'trash' ||
          (st.view === 'search' &&
            (st.searchScope === 'trash' ||
              (st.searchScope === 'folder' && st.searchOrigin?.view === 'trash'))),
      });
      void api
        .downloadItems(txId, [[item.id, item.name, item.type === 'dir']], handleTransferEvent)
        .catch((err) => useDriveStore.getState().failTransfer(txId, toErrorMessage(err)));
    },
    [handleTransferEvent, startOptimisticTransfer],
  );

  const handleEndReached = useCallback(() => {
    void useDriveStore.getState().loadMore();
  }, []);

  const autoLoadContextKey = useMemo(
    () =>
      [
        view,
        breadcrumbs.at(-1)?.id ?? rootFolder.id,
        trashBreadcrumbs.at(-1)?.id ?? 0,
        activeCategoryId ?? '',
        activeCategoryIds.join(','),
        searchQuery,
        searchScope,
        searchDirectoryId ?? '',
        localFilter,
        fileTypeFilter,
        videoOrientationFilter,
        videoQualityFilter,
      ].join('|'),
    [
      view,
      breadcrumbs,
      rootFolder.id,
      trashBreadcrumbs,
      activeCategoryId,
      activeCategoryIds,
      searchQuery,
      searchScope,
      searchDirectoryId,
      localFilter,
      fileTypeFilter,
      videoOrientationFilter,
      videoQualityFilter,
    ],
  );

  useAutoLoadFilteredEmpty({
    contextKey: autoLoadContextKey,
    visibleCount: visibleItems.length,
    hasMore,
    loading,
    loadingMore,
    error,
    onLoadMore: handleEndReached,
  });

  // Bulk actions follow the real selection (including virtual select-all across
  // unloaded pages), resolving all matching items from the Rust view index when needed.
  const resolveSelectedTargets = useCallback(
    async <T,>(project: (i: FileItem) => T): Promise<T[]> => {
      try {
        const items = await useDriveStore.getState().resolveSelectedItems(visibleItems);
        return items.map(project);
      } catch (err) {
        useDriveStore.getState().setApiError({
          message: `Impossible de résoudre la sélection : ${toErrorMessage(err)}`,
        });
        return [];
      }
    },
    [visibleItems],
  );

  const handleDuplicateIds = useCallback((ids: number[]) => {
    if (ids.length === 0) return;
    const run = () => {
      const req = ids.length > 1 ? api.duplicateItems(ids) : api.duplicateItem(ids[0]);
      void req
        .then((res) => {
          if (res && 'failed' in res && res.failed.length > 0) {
            useDriveStore.getState().setApiError({
              message: `${res.failed.length} élément(s) n'ont pas pu être dupliqués.`,
            });
          }
          return useDriveStore.getState().refreshAfterMutation();
        })
        .catch((err) => {
          useDriveStore.getState().setApiError({
            message: `Impossible de dupliquer : ${toErrorMessage(err)}`,
            retry: run,
          });
        });
    };
    run();
  }, []);

  const modalOpen =
    quickLookId != null ||
    pendingTrash.items.length > 0 ||
    pendingDuplicateUpload !== null ||
    folderPicker !== null ||
    colorModalFolder !== null ||
    confirmEmptyTrash ||
    promptModal !== null ||
    ctxMenu !== null ||
    personalizeOpen ||
    (authChecked && !authenticated);

  const keyStateRef = useRef({
    modalOpen,
    view,
    visibleItems,
  });
  keyStateRef.current = { modalOpen, view, visibleItems };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = keyStateRef.current;
      const store = useDriveStore.getState();
      if (e.defaultPrevented) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.target instanceof HTMLElement && e.target.isContentEditable) return;
      // A modal owns the keyboard while open: grid shortcuts must stay inert behind it.
      if (st.modalOpen) return;

      if (tabsEnabled && (e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.key === 'Tab') {
          e.preventDefault();
          const currentIndex = navigationTabs.findIndex(
            (tab) => tab.id === activeNavigationTabId,
          );
          const direction = e.shiftKey ? -1 : 1;
          const nextIndex =
            (currentIndex + direction + navigationTabs.length) % navigationTabs.length;
          const next = navigationTabs[nextIndex];
          if (next) activateNavigationTab(next.id);
          return;
        }
        if (!e.shiftKey && e.key.toLowerCase() === 't') {
          e.preventDefault();
          openRootInNewTab();
          return;
        }
        if (!e.shiftKey && e.key.toLowerCase() === 'w') {
          e.preventDefault();
          closeNavigationTab(activeNavigationTabId);
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void store.undoLastAction();
        return;
      }

      if (st.view === 'storage' || (st.view === 'categories' && store.activeCategoryId == null)) {
        return;
      }

      const onInteractive =
        e.target instanceof HTMLButtonElement ||
        e.target instanceof HTMLAnchorElement ||
        (e.target instanceof HTMLElement && e.target.closest('[role="menu"]') !== null);
      const noMods = !e.ctrlKey && !e.metaKey && !e.altKey;

      if (e.key === 'Backspace' && noMods) {
        e.preventDefault();
        if (st.view === 'trash' && store.trashBreadcrumbs.length > 1) {
          void store.navigateTrashBreadcrumb(store.trashBreadcrumbs.length - 2);
        } else if (st.view === 'drive') {
          void goUp();
        }
      } else if (e.key === ' ' && noMods && !onInteractive && store.focusedId != null) {
        e.preventDefault();
        const item = st.visibleItems.find((i) => i.id === store.focusedId);
        if (item && item.type !== 'dir') openQuickLook(item.id);
      } else if (e.key === 'Enter' && noMods && !onInteractive && store.focusedId != null) {
        const item = st.visibleItems.find((i) => i.id === store.focusedId);
        if (item) handleOpenItem(item);
      } else if (
        ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key) &&
        noMods &&
        !onInteractive
      ) {
        e.preventDefault();
        const direction = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && store.viewMode === 'mosaic') {
          const next = getMosaicNavigationItem(
            st.visibleItems,
            store.focusedId,
            store.visibleColumns,
            direction,
          );
          if (next) selectOnly(next.id);
          return;
        }
        const idx = st.visibleItems.findIndex((i) => i.id === store.focusedId);
        const vertical = e.key === 'ArrowDown' || e.key === 'ArrowUp';
        const step = vertical && store.viewMode === 'grid' ? store.visibleColumns : 1;
        const nextIdx =
          idx < 0
            ? 0
            : Math.max(0, Math.min(st.visibleItems.length - 1, idx + direction * step));
        const next = st.visibleItems[nextIdx];
        if (next) selectOnly(next.id);
      } else {
        const inTrash =
          st.view === 'trash' ||
          (st.view === 'search' &&
            (store.searchScope === 'trash' ||
              (store.searchScope === 'folder' && store.searchOrigin?.view === 'trash')));
        if (e.key === 'F2' && noMods && !inTrash && store.focusedId != null) {
          e.preventDefault();
          const item = st.visibleItems.find((i) => i.id === store.focusedId);
          if (!item) return;
          setPromptModal({ mode: 'rename', item: { id: item.id, name: item.name } });
        } else if (
          (e.ctrlKey || e.metaKey) &&
          e.shiftKey &&
          !inTrash &&
          e.key.toLowerCase() === 'n'
        ) {
          e.preventDefault();
          handleNewFolder();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          store.selectAll(st.visibleItems);
        } else if (e.key === 'Escape' && (store.selectedIds.size > 0 || store.selectAllMode)) {
          store.clearSelection();
        } else if (e.key === 'Delete' && (store.selectedIds.size > 0 || store.selectAllMode)) {
          void store.resolveSelectedItems(st.visibleItems).then((resolved) => {
            const targets = resolved.map((i) => ({ id: i.id, name: i.name }));
            if (targets.length > 0) {
              setPendingTrash({
                items: targets,
                permanent: inTrash,
              });
            }
          });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    activateNavigationTab,
    activeNavigationTabId,
    closeNavigationTab,
    goUp,
    handleNewFolder,
    handleOpenItem,
    navigationTabs,
    openQuickLook,
    openRootInNewTab,
    selectOnly,
    tabsEnabled,
  ]);

  const dropTargetName =
    view === 'drive'
      ? (breadcrumbs[breadcrumbs.length - 1]?.name ?? rootFolder.name)
      : rootFolder.name;

  const activeViewScrollKey =
    view === 'drive'
      ? `drive:${breadcrumbs[breadcrumbs.length - 1]?.id ?? rootFolder.id}`
      : view === 'trash'
        ? `trash:${trashBreadcrumbs[trashBreadcrumbs.length - 1]?.id ?? 0}`
        : view === 'categories' && activeCategoryIds.length > 1
          ? `categories-cross:${activeCategoryIds.join('&')}`
          : view === 'categories' && activeCategoryId != null
            ? `category:${activeCategoryId}`
            : view === 'search'
              ? `search:${searchScope}:${searchDirectoryId ?? ''}:${searchQuery}`
              : view;
  const activeScrollKey = tabsEnabled
    ? `${activeNavigationTabId}:${activeViewScrollKey}`
    : activeViewScrollKey;
  const navigationKey = tabsEnabled ? activeNavigationTabId : 'single-navigation';

  return (
    <div
      data-testid="orvian-shell"
      className="h-screen w-screen bg-backdrop p-0 flex overflow-hidden text-ink"
    >
      <div
        className={`flex-1 flex min-w-0 bg-canvas overflow-hidden ${
          dragOverlay.active ? 'blur-[10px]' : ''
        }`}
      >
        <Sidebar onNewFolder={handleNewFolder} />
        <div className="flex-1 flex flex-col min-w-0 bg-canvas relative">
          <Topbar key={`topbar:${navigationKey}`} />
          {tabsEnabled && authenticated && (
            <NavigationTabBar
              tabs={navigationTabs}
              activeTabId={activeNavigationTabId}
              categories={categories}
              showCloseButtons={tabsShowClose}
              onActivate={activateNavigationTab}
              onClose={closeNavigationTab}
              onNewTab={openRootInNewTab}
              onReorder={reorderNavigationTabs}
            />
          )}
          {view !== 'storage' && (
            <SubHeaderBar
              key={`subheader:${navigationKey}`}
              onEmptyTrash={handleOpenEmptyTrash}
              visibleCount={visibleItems.length}
            />
          )}
          <main
            key={`main:${navigationKey}`}
            className="flex-1 min-h-0 overflow-hidden px-6 pb-4"
          >
            {view === 'storage' ? (
              <Suspense fallback={null}>
                <StorageView />
              </Suspense>
            ) : view === 'categories' && activeCategoryId == null && activeCategoryIds.length === 0 ? (
              <Suspense fallback={null}>
                <SortableCategoryStack
                  categories={categories}
                  onOpenCategory={(id) => void openSpecialView('categories', id)}
                  onOpenCrossCategories={(ids) => void openCrossCategories(ids)}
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
              </Suspense>
            ) : viewMode !== 'list' ? (
              <FileGrid
                variant={viewMode}
                items={visibleItems}
                categories={categories}
                inTrash={isTrashContext}
                scrollKey={activeScrollKey}
                error={error}
                onRetry={handleRetryCurrent}
                onOpenItem={handleOpenItem}
                newTabEnabled={tabsEnabled}
                onContextMenu={handleContextMenu}
                onDropMove={handleDropMove}
                onEndReached={handleEndReached}
                hasMore={hasMore}
                loadingMore={loadingMore}
              />
            ) : (
              <FileList
                items={visibleItems}
                inTrash={isTrashContext}
                scrollKey={activeScrollKey}
                error={error}
                onRetry={handleRetryCurrent}
                onOpenItem={handleOpenItem}
                newTabEnabled={tabsEnabled}
                onContextMenu={handleContextMenu}
                onDropMove={handleDropMove}
                onEndReached={handleEndReached}
                hasMore={hasMore}
                loadingMore={loadingMore}
              />
            )}
          </main>
        </div>
      </div>

      {authenticated && view !== 'storage' && view !== 'trash' && (
        <UploadFab onImport={handleImport} reducedMotion={Boolean(reducedMotion)} />
      )}

      <AnimatePresence>
        {undoToast && (
          <motion.div
            role="status"
            initial={{ opacity: 0, y: 12, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            className="fixed bottom-5 left-5 z-50 px-3.5 py-2 rounded-full bg-surface/95 backdrop-blur-md border border-border-default shadow-xl flex items-center gap-2 text-[12.5px] font-medium text-ink"
          >
            <IconArrowBackUp size={15} stroke={1.9} className="text-ink-secondary shrink-0" />
            <span>{undoToast}</span>
          </motion.div>
        )}
        {apiError && (
          <ApiErrorToast
            key={apiError.message}
            message={apiError.message}
            retry={apiError.retry}
            reducedMotion={Boolean(reducedMotion)}
          />
        )}
      </AnimatePresence>

      <BulkActionBar
        visibleItems={visibleItems}
        categories={categories}
        inTrash={isTrashContext}
        onSelectAll={() => useDriveStore.getState().selectAll(visibleItems)}
        onClear={() => useDriveStore.getState().clearSelection()}
        onMove={() => {
          void resolveSelectedTargets((i) => i.id).then((ids) => {
            if (ids.length > 0) setFolderPicker({ mode: 'move', ids });
          });
        }}
        onCopy={() => {
          void resolveSelectedTargets((i) => i.id).then((ids) => {
            if (ids.length > 0) setFolderPicker({ mode: 'copy', ids });
          });
        }}
        onDuplicate={() => {
          void resolveSelectedTargets((i) => i.id).then((ids) => {
            if (ids.length > 0) handleDuplicateIds(ids);
          });
        }}
        onToggleCategory={(catId, isAssign) => {
          void resolveSelectedTargets((i) => i.id).then((ids) => {
            if (ids.length === 0) return;
            const run = () => {
              useDriveStore.getState().optimisticCategory(ids, catId, isAssign);
              void api
                .setItemsCategory(ids, catId, isAssign)
                .catch((err) => {
                  useDriveStore.getState().setApiError({
                    message: `Impossible d'appliquer la catégorie : ${toErrorMessage(err)}`,
                    retry: run,
                  });
                  void useDriveStore.getState().refreshCurrent();
                });
            };
            run();
          });
        }}
        onToggleFavorite={(favorite) => {
          void resolveSelectedTargets((i) => i.id).then((ids) => {
            if (ids.length === 0) return;
            const run = () => {
              useDriveStore.getState().optimisticFavorite(ids, favorite);
              void api
                .setItemsFavorite(ids, favorite)
                .then((res) => {
                  if (res?.failed?.length) {
                    useDriveStore.getState().setApiError({
                      message: `${res.failed.length} élément(s) n'ont pas pu être mis à jour.`,
                    });
                    void useDriveStore.getState().refreshCurrent();
                  }
                })
                .catch((err) => {
                  useDriveStore.getState().setApiError({
                    message: `Impossible de modifier les favoris : ${toErrorMessage(err)}`,
                    retry: run,
                  });
                  void useDriveStore.getState().refreshCurrent();
                });
            };
            run();
          });
        }}
        onTrash={() => {
          void resolveSelectedTargets((i) => ({ id: i.id, name: i.name })).then((targets) => {
            if (targets.length > 0) setPendingTrash({ items: targets, permanent: false });
          });
        }}
        onRestore={() => {
          void resolveSelectedTargets((i): [number, number] => [i.id, i.parent_id ?? rootFolder.id]).then(
            (targets) => {
              if (targets.length === 0) return;
              const run = () => {
                useDriveStore
                  .getState()
                  .optimisticRemove(
                    targets.map(([id]) => id),
                    { affectsTrash: true },
                  );
                void api
                  .restoreTrashItems(targets)
                  .then((res) => {
                    if (res?.failed?.length) {
                      useDriveStore.getState().setApiError({
                        message: `${res.failed.length} élément(s) n'ont pas pu être restaurés.`,
                      });
                      void useDriveStore.getState().refreshCurrent();
                    }
                    return useDriveStore.getState().refreshTrashCount();
                  })
                  .catch((err) => {
                    useDriveStore.getState().setApiError({
                      message: `Impossible de restaurer : ${toErrorMessage(err)}`,
                      retry: run,
                    });
                    void useDriveStore.getState().refreshCurrent();
                  });
              };
              run();
            },
          );
        }}
        onPermanentDelete={() => {
          void resolveSelectedTargets((i) => ({ id: i.id, name: i.name })).then((targets) => {
            if (targets.length > 0) setPendingTrash({ items: targets, permanent: true });
          });
        }}
      />

      {quickLookId != null && (
        <Suspense fallback={null}>
          <QuickLookModal items={visibleItems} onDownload={handleQuickLookDownload} />
        </Suspense>
      )}
      <SubtitleToast undoToastVisible={Boolean(undoToast)} />
      <TransferPill />
      <UpdateToast />
      {personalizeOpen && (
        <Suspense fallback={null}>
          <PersonalizeDrawer />
        </Suspense>
      )}
      <ConfirmTrashModal
        items={pendingTrash.items}
        permanent={pendingTrash.permanent}
        onCancel={() => setPendingTrash({ items: [], permanent: false })}
        onConfirm={() => {
          const ids = pendingTrash.items.map((i) => i.id);
          const isPermanent = pendingTrash.permanent;
          setPendingTrash({ items: [], permanent: false });
          const run = () => {
            useDriveStore.getState().optimisticRemove(ids, { affectsTrash: true });
            const req = isPermanent
              ? api.permanentlyDeleteTrashItems(ids)
              : api.trashItems(ids);
            void req
              .then((res) => {
                if (!isPermanent && res?.cancel_ids?.length) {
                  useDriveStore.getState().recordUndo('Mise à la corbeille', res.cancel_ids);
                }
                if (res?.failed?.length) {
                  useDriveStore.getState().setApiError({
                    message: isPermanent
                      ? `${res.failed.length} élément(s) n'ont pas pu être supprimés définitivement.`
                      : `${res.failed.length} élément(s) n'ont pas pu être mis à la corbeille.`,
                  });
                  void useDriveStore.getState().refreshCurrent();
                }
                void useDriveStore.getState().refreshTrashCount();
              })
              .catch((err) => {
                useDriveStore.getState().setApiError({
                  message: isPermanent
                    ? `Impossible de supprimer définitivement : ${toErrorMessage(err)}`
                    : `Impossible de mettre à la corbeille : ${toErrorMessage(err)}`,
                  retry: run,
                });
                void useDriveStore.getState().refreshCurrent();
              });
          };
          run();
        }}
      />

      {confirmEmptyTrash && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Vider la corbeille"
          onClick={() => !emptyingTrash && setConfirmEmptyTrash(false)}
          className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 440, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-[16px] bg-surface border border-red-500/40 p-5 shadow-2xl flex flex-col items-center text-center gap-3"
          >
            <div className="w-11 h-11 rounded-[12px] bg-red-500/15 border border-red-500/35 text-red-500 flex items-center justify-center">
              <IconTrashX size={20} stroke={1.75} />
            </div>
            <div className="space-y-1">
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
                Vider la corbeille ?
              </h2>
              <p className="text-[12.5px] text-ink-secondary leading-relaxed">
                Tous les éléments de la corbeille seront définitivement supprimés de kDrive. Cette
                action est irréversible.
              </p>
            </div>
            <div className="w-full grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                disabled={emptyingTrash}
                onClick={() => setConfirmEmptyTrash(false)}
                className="h-9 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={emptyingTrash}
                onClick={() => {
                  setEmptyingTrash(true);
                  void emptyTrash()
                    .catch((err) => {
                      useDriveStore.getState().setApiError({
                        message: `Impossible de vider la corbeille : ${toErrorMessage(err)}`,
                        retry: () => {
                          void emptyTrash().catch((retryErr) => {
                            useDriveStore.getState().setApiError({
                              message: `Impossible de vider la corbeille : ${toErrorMessage(retryErr)}`,
                            });
                            void useDriveStore.getState().refreshTrashCount();
                          });
                        },
                      });
                      void useDriveStore.getState().refreshTrashCount();
                    })
                    .finally(() => {
                      setEmptyingTrash(false);
                      setConfirmEmptyTrash(false);
                    });
                }}
                className="h-9 rounded-[10px] bg-red-600 hover:bg-red-700 text-white text-[13px] font-medium transition-colors disabled:opacity-50 cursor-pointer"
              >
                {emptyingTrash ? 'Vidage…' : 'Vider'}
              </button>
            </div>
          </motion.div>
        </div>
      )}

      {ctxMenu && (
        <ContextMenu
          item={ctxMenu.item}
          position={ctxMenu.pos}
          categories={categories}
          isPinned={usePrefsStore.getState().pinnedSpaces.some((s) => s.folder_id === ctxMenu.item.id)}
          inTrash={isTrashContext}
          selectedCount={(() => {
            const st = useDriveStore.getState();
            if (st.selectAllMode) {
              if (st.excludedIds.has(ctxMenu.item.id)) return 1;
              const base = st.filteredTotalCount ?? st.totalCount ?? visibleItems.length;
              return Math.max(1, base - st.excludedIds.size);
            }
            return st.selectedIds.has(ctxMenu.item.id) ? st.selectedIds.size : 1;
          })()}
          subtitleStatus={ctxSubtitleStatus}
          onClose={() => setCtxMenu(null)}
          onPrepareSubtitles={() => {
            const target = ctxMenu.item;
            void useSubtitleStore.getState().startGeneration(target.id, target.name);
          }}
          onOpenLocation={
            !isTrashContext && ctxMenu.item.parent_id != null
              ? () => {
                  const target = ctxMenu.item;
                  const parentId = target.parent_id!;
                  const segments = target.path?.split('/').filter(Boolean) ?? [];
                  const parentName =
                    parentId === rootFolder.id
                      ? rootFolder.name
                      : segments.length >= 2
                        ? segments[segments.length - 2]
                        : 'Dossier';
                  useDriveStore.getState().requestRevealItem(target.id);
                  void openFolder(parentId, parentName).then(() => {
                    useDriveStore.getState().selectOnly(target.id);
                  });
                }
              : undefined
          }
          onDownload={() => {
            const st = useDriveStore.getState();
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            const runDownload = (targets: [number, string, boolean][]) => {
              const txId = newTransferId('dl');
              startOptimisticTransfer(txId, ctxMenu.item.name, 'download', {
                fileId: ctxMenu.item.id,
                inTrash: isTrashContext,
              });
              void api
                .downloadItems(txId, targets, handleTransferEvent)
                .catch((err) => useDriveStore.getState().failTransfer(txId, toErrorMessage(err)));
            };
            if (isMulti) {
              void resolveSelectedTargets((i): [number, string, boolean] => [
                i.id,
                i.name,
                i.type === 'dir',
              ]).then((selectedDownloads) => {
                runDownload(
                  selectedDownloads.length > 0
                    ? selectedDownloads
                    : [[ctxMenu.item.id, ctxMenu.item.name, ctxMenu.item.type === 'dir']],
                );
              });
            } else {
              runDownload([[ctxMenu.item.id, ctxMenu.item.name, ctxMenu.item.type === 'dir']]);
            }
          }}
          onRename={() => {
            setPromptModal({
              mode: 'rename',
              item: { id: ctxMenu.item.id, name: ctxMenu.item.name },
            });
          }}
          onMove={() => {
            const st = useDriveStore.getState();
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            if (isMulti) {
              void resolveSelectedTargets((i) => i.id).then((ids) => {
                setFolderPicker({ mode: 'move', ids: ids.length > 0 ? ids : [ctxMenu.item.id] });
              });
            } else {
              setFolderPicker({ mode: 'move', ids: [ctxMenu.item.id] });
            }
          }}
          onCopy={() => {
            const st = useDriveStore.getState();
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            if (isMulti) {
              void resolveSelectedTargets((i) => i.id).then((ids) => {
                setFolderPicker({ mode: 'copy', ids: ids.length > 0 ? ids : [ctxMenu.item.id] });
              });
            } else {
              setFolderPicker({ mode: 'copy', ids: [ctxMenu.item.id] });
            }
          }}
          onDuplicate={() => {
            const st = useDriveStore.getState();
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            if (isMulti) {
              void resolveSelectedTargets((i) => i.id).then((ids) => {
                handleDuplicateIds(ids.length > 0 ? ids : [ctxMenu.item.id]);
              });
            } else {
              handleDuplicateIds([ctxMenu.item.id]);
            }
          }}
          onChangeColor={() => {
            setColorModalFolder({
              id: ctxMenu.item.id,
              name: ctxMenu.item.name,
              color: ctxMenu.item.color || usePrefsStore.getState().prefs.accent || '#389BFF',
            });
          }}
          onToggleFavorite={() => {
            const st = useDriveStore.getState();
            const nextFav = !ctxMenu.item.is_favorite;
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            const exec = (ids: number[]) => {
              const run = () => {
                useDriveStore.getState().optimisticFavorite(ids, nextFav);
                const req =
                  ids.length > 1
                    ? api.setItemsFavorite(ids, nextFav).then((res) => {
                        if (res?.failed?.length) {
                          useDriveStore.getState().setApiError({
                            message: `${res.failed.length} élément(s) n'ont pas pu être mis à jour.`,
                          });
                          void useDriveStore.getState().refreshCurrent();
                        }
                      })
                    : api.toggleFavorite(ids[0], nextFav);
                void req.catch((err) => {
                  useDriveStore.getState().setApiError({
                    message: `Impossible de modifier les favoris : ${toErrorMessage(err)}`,
                    retry: run,
                  });
                  void useDriveStore.getState().refreshCurrent();
                });
              };
              run();
            };
            if (isMulti) {
              void resolveSelectedTargets((i) => i.id).then((ids) =>
                exec(ids.length > 0 ? ids : [ctxMenu.item.id]),
              );
            } else {
              exec([ctxMenu.item.id]);
            }
          }}
          onToggleCategory={(catId, assign) => {
            const st = useDriveStore.getState();
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            const exec = (ids: number[]) => {
              const run = () => {
                useDriveStore.getState().optimisticCategory(ids, catId, assign);
                const req =
                  ids.length > 1
                    ? api.setItemsCategory(ids, catId, assign)
                    : api.setItemCategory(ids[0], catId, assign);
                void req.catch((err) => {
                  useDriveStore.getState().setApiError({
                    message: `Impossible d'appliquer la catégorie : ${toErrorMessage(err)}`,
                    retry: run,
                  });
                  void useDriveStore.getState().refreshCurrent();
                });
              };
              run();
            };
            if (isMulti) {
              void resolveSelectedTargets((i) => i.id).then((ids) =>
                exec(ids.length > 0 ? ids : [ctxMenu.item.id]),
              );
            } else {
              exec([ctxMenu.item.id]);
            }
          }}
          onTogglePin={() => {
            if (usePrefsStore.getState().pinnedSpaces.some((s) => s.folder_id === ctxMenu.item.id)) {
              void unpinFolder(ctxMenu.item.id);
            } else {
              void pinFolder(ctxMenu.item.id, ctxMenu.item.name, ctxMenu.item.color ?? '#FF007A');
            }
          }}
          onRestore={() => {
            const st = useDriveStore.getState();
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            const exec = (targets: [number, number][]) => {
              const run = () => {
                useDriveStore
                  .getState()
                  .optimisticRemove(
                    targets.map(([id]) => id),
                    { affectsTrash: true },
                  );
                void api
                  .restoreTrashItems(targets)
                  .then((res) => {
                    if (res?.failed?.length) {
                      useDriveStore.getState().setApiError({
                        message: `${res.failed.length} élément(s) n'ont pas pu être restaurés.`,
                      });
                      void useDriveStore.getState().refreshCurrent();
                    }
                    return useDriveStore.getState().refreshTrashCount();
                  })
                  .catch((err) => {
                    useDriveStore.getState().setApiError({
                      message: `Impossible de restaurer : ${toErrorMessage(err)}`,
                      retry: run,
                    });
                    void useDriveStore.getState().refreshCurrent();
                  });
              };
              run();
            };
            if (isMulti) {
              void resolveSelectedTargets((i): [number, number] => [
                i.id,
                i.parent_id ?? rootFolder.id,
              ]).then((targets) =>
                exec(
                  targets.length > 0 ? targets : [[ctxMenu.item.id, ctxMenu.item.parent_id ?? rootFolder.id]],
                ),
              );
            } else {
              exec([[ctxMenu.item.id, ctxMenu.item.parent_id ?? rootFolder.id]]);
            }
          }}
          onPermanentDelete={() => {
            const st = useDriveStore.getState();
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            if (isMulti) {
              void resolveSelectedTargets((i) => ({ id: i.id, name: i.name })).then((targets) => {
                setPendingTrash({
                  items: targets.length > 0 ? targets : [{ id: ctxMenu.item.id, name: ctxMenu.item.name }],
                  permanent: true,
                });
              });
            } else {
              setPendingTrash({ items: [{ id: ctxMenu.item.id, name: ctxMenu.item.name }], permanent: true });
            }
          }}
          onTrash={() => {
            const st = useDriveStore.getState();
            const isMulti = st.selectAllMode
              ? !st.excludedIds.has(ctxMenu.item.id)
              : st.selectedIds.size > 1 && st.selectedIds.has(ctxMenu.item.id);
            if (isMulti) {
              void resolveSelectedTargets((i) => ({ id: i.id, name: i.name })).then((targets) => {
                setPendingTrash({
                  items: targets.length > 0 ? targets : [{ id: ctxMenu.item.id, name: ctxMenu.item.name }],
                  permanent: false,
                });
              });
            } else {
              setPendingTrash({ items: [{ id: ctxMenu.item.id, name: ctxMenu.item.name }], permanent: false });
            }
          }}
        />
      )}

      <PromptModal
        open={promptModal !== null}
        mode={promptModal?.mode ?? 'new-folder'}
        title={promptModal?.mode === 'rename' ? 'Renommer' : 'Nouveau dossier'}
        placeholder={promptModal?.mode === 'rename' ? 'Nouveau nom' : 'Nom du dossier'}
        initialValue={promptModal?.mode === 'rename' ? promptModal.item.name : ''}
        initialColor={usePrefsStore.getState().prefs.accent || '#389BFF'}
        submitLabel={promptModal?.mode === 'rename' ? 'Renommer' : 'Créer'}
        onCancel={() => setPromptModal(null)}
        onSubmit={async (value, color) => {
          if (!promptModal) return;
          if (promptModal.mode === 'new-folder') {
            const st = useDriveStore.getState();
            const parentId =
              st.view === 'drive'
                ? (st.breadcrumbs.at(-1)?.id ?? st.rootFolder.id)
                : st.rootFolder.id;
            try {
              await api.createFolder(parentId, value, color);
              setPromptModal(null);
              await useDriveStore.getState().refreshAfterMutation({ invalidateFolderId: parentId });
            } catch (err) {
              useDriveStore.getState().setApiError({
                message: `Impossible de créer le dossier : ${toErrorMessage(err)}`,
              });
              throw err;
            }
          } else {
            const target = promptModal.item;
            setPromptModal(null);
            if (value === target.name) return;
            useDriveStore.getState().optimisticRename(target.id, value);
            try {
              const cancelId = await api.renameItem(target.id, value);
              if (cancelId) useDriveStore.getState().recordUndo('Renommage', [cancelId]);
            } catch (err) {
              useDriveStore.getState().setApiError({
                message: `Impossible de renommer : ${toErrorMessage(err)}`,
              });
              await useDriveStore.getState().refreshCurrent();
            }
          }
        }}
      />

      <FolderPickerModal
        open={folderPicker !== null && folderPicker.ids.length > 0}
        mode={folderPicker?.mode ?? 'move'}
        itemCount={folderPicker?.ids.length ?? 0}
        excludedIds={folderPicker?.mode === 'move' ? folderPicker.ids : []}
        rootFolder={rootFolder}
        onCancel={() => setFolderPicker(null)}
        onConfirm={async (destDirId) => {
          if (!folderPicker) return;
          const { mode, ids: rawIds } = folderPicker;
          setFolderPicker(null);
          const ids = mode === 'move' ? rawIds.filter((id) => id !== destDirId) : rawIds;
          if (ids.length === 0) return;
          const st = useDriveStore.getState();
          const curDirId = st.view === 'drive' ? (st.breadcrumbs.at(-1)?.id ?? st.rootFolder.id) : null;
          if (mode === 'copy') {
            try {
              const res = await api.copyItems(ids, destDirId);
              if (res?.failed?.length) {
                useDriveStore.getState().setApiError({
                  message: `Certains éléments n'ont pas pu être copiés.`,
                });
              }
              await useDriveStore.getState().refreshAfterMutation({ invalidateFolderId: destDirId });
            } catch (err) {
              useDriveStore.getState().setApiError({
                message: `Impossible de copier : ${toErrorMessage(err)}`,
              });
            }
            return;
          }
          if (curDirId === destDirId) return;
          st.optimisticRemove(ids, { invalidateDestId: destDirId });
          try {
            const res = await api.moveItems(ids, destDirId);
            if (res?.cancel_ids?.length) {
              useDriveStore.getState().recordUndo('Déplacement', res.cancel_ids);
            }
            if (res?.failed?.length) {
              useDriveStore.getState().setApiError({
                message: `${res.failed.length} élément(s) n'ont pas pu être déplacés.`,
              });
              await useDriveStore.getState().refreshAfterMutation({ invalidateFolderId: destDirId });
            }
          } catch (err) {
            useDriveStore.getState().setApiError({
              message: `Impossible de déplacer : ${toErrorMessage(err)}`,
            });
            await useDriveStore.getState().refreshAfterMutation({ invalidateFolderId: destDirId });
          }
        }}
      />

      <FolderColorModal
        open={colorModalFolder !== null}
        folderName={colorModalFolder?.name ?? ''}
        initialColor={colorModalFolder?.color ?? '#389BFF'}
        onCancel={() => setColorModalFolder(null)}
        onConfirm={async (newColor) => {
          if (!colorModalFolder) return;
          const target = colorModalFolder;
          setColorModalFolder(null);
          useDriveStore.getState().optimisticColor([target.id], newColor);
          void usePrefsStore.getState().updatePinnedFolderColor(target.id, newColor);
          try {
            await api.setFolderColor(target.id, newColor);
          } catch (err) {
            if (target.color) {
              void usePrefsStore.getState().updatePinnedFolderColor(target.id, target.color);
            }
            useDriveStore.getState().setApiError({
              message: `Impossible de modifier la couleur : ${toErrorMessage(err)}`,
            });
            await useDriveStore.getState().refreshCurrent();
          }
        }}
      />

      <FileUploadOverlay
        active={dragOverlay.active}
        paths={dragOverlay.paths}
        targetFolderName={dropTargetName}
      />

      <ConfirmDuplicateUploadModal
        open={pendingDuplicateUpload !== null}
        targetFolderName={pendingDuplicateUpload?.targetFolderName ?? dropTargetName}
        duplicateNames={pendingDuplicateUpload?.duplicateNames ?? []}
        totalCount={pendingDuplicateUpload?.allPaths.length ?? 0}
        onCancel={() => setPendingDuplicateUpload(null)}
        nonDuplicateUploadStarted={
          (pendingDuplicateUpload?.nonDuplicatePaths.length ?? 0) > 0
        }
        onUploadAll={() => {
          if (!pendingDuplicateUpload) return;
          const { duplicatePaths, destId, prefix } = pendingDuplicateUpload;
          setPendingDuplicateUpload(null);
          executeUpload(duplicatePaths, destId, prefix);
        }}
        onSkipDuplicates={() => setPendingDuplicateUpload(null)}
      />

      {authChecked && !authenticated && <TokenOnboardingModal />}
    </div>
  );
}
