import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconFile,
  IconLoader2,
  IconPencil,
  IconX,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import { classifyPreview, formatBytes, formatDate, getExtension } from '../lib/format';
import { api, type FileItem, type QuickLookInfo } from '../lib/tauri';
import {
  buildSyncQuickLookInfo,
  learnProxySessionFromInfo,
  prewarmVideoImmediate,
} from '../lib/videoPrewarm';
import { registerSessionResetHook } from '../stores/driveCache';
import { useDriveStore } from '../stores/driveStore';
import { CopyButton } from './CopyButton';

const ImageViewer = lazy(() =>
  import('./ImageViewer').then((m) => ({ default: m.ImageViewer })),
);
const VideoPlayer = lazy(() =>
  import('./VideoPlayer').then((m) => ({ default: m.VideoPlayer })),
);

const quickLookInfoCache = new Map<number, QuickLookInfo>();
registerSessionResetHook(() => quickLookInfoCache.clear());
const MAX_QL_CACHE = 32;
function putQuickLookCache(id: number, info: QuickLookInfo) {
  if (quickLookInfoCache.has(id)) quickLookInfoCache.delete(id);
  quickLookInfoCache.set(id, info);
  if (quickLookInfoCache.size > MAX_QL_CACHE) {
    const oldest = quickLookInfoCache.keys().next().value;
    if (oldest !== undefined) quickLookInfoCache.delete(oldest);
  }
}

function SafeAudioPlayer({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !el.isConnected || !src) return;
    el.src = src;
    el.load();
    void el.play()?.catch(() => {});
    return () => {
      el.muted = true;
      el.volume = 0;
      el.pause();
      el.removeAttribute('src');
      el.load();
    };
  }, [src]);
  return <audio ref={ref} controls className="w-full max-w-md" />;
}

interface QuickLookModalProps {
  items: FileItem[];
  onDownload: (item: FileItem) => void;
}

export const QuickLookModal = memo(function QuickLookModal(props: QuickLookModalProps) {
  const isOpen = useDriveStore((s) => s.quickLookId != null);
  if (!isOpen) return null;
  return <QuickLookModalContent {...props} />;
});

function QuickLookModalContent({ items, onDownload }: QuickLookModalProps) {
  const quickLookId = useDriveStore((s) => s.quickLookId);
  const quickLookAdHoc = useDriveStore((s) => s.quickLookAdHoc);
  const categories = useDriveStore((s) => s.categories);
  const openQuickLook = useDriveStore((s) => s.openQuickLook);

  const previewable = useMemo(() => items.filter((i) => i.type !== 'dir'), [items]);
  const currentIdx = previewable.findIndex((i) => i.id === quickLookId);
  const item =
    currentIdx >= 0
      ? previewable[currentIdx]
      : quickLookAdHoc && quickLookAdHoc.id === quickLookId
        ? quickLookAdHoc
        : null;

  const [loadedInfo, setLoadedInfo] = useState<{ id: number; info: QuickLookInfo } | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [isEditing, setIsEditing] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const itemId = item?.id ?? null;
  const itemKind = item ? classifyPreview(item.name, item.mime_type) : 'other';
  const syncInfo =
    itemId != null && itemKind !== 'text' && reloadTick === 0
      ? (quickLookInfoCache.get(itemId) ?? buildSyncQuickLookInfo(itemId))
      : null;
  const info = loadedInfo && loadedInfo.id === itemId ? loadedInfo.info : syncInfo;
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < previewable.length - 1;
  const itemName = item?.name ?? '';
  const itemMime = item?.mime_type ?? null;
  const itemSizeRef = useRef(item?.size ?? 0);
  itemSizeRef.current = item?.size ?? 0;
  const activeItemIdRef = useRef<number | null>(itemId);
  activeItemIdRef.current = itemId;
  const savedNoticeTimerRef = useRef<number | null>(null);
  const canEditText =
    item != null &&
    classifyPreview(item.name, item.mime_type) === 'text' &&
    !tooLarge &&
    !loading &&
    textContent !== null;

  // Prevent keyboard deadlock if the active item disappears from items while QuickLook is open.
  useEffect(() => {
    if (quickLookId != null && !item) {
      openQuickLook(null);
    }
  }, [quickLookId, item, openQuickLook]);

  useEffect(() => {
    return () => {
      if (savedNoticeTimerRef.current != null) {
        window.clearTimeout(savedNoticeTimerRef.current);
      }
    };
  }, []);

  const handleSaveText = useCallback(async () => {
    if (itemId == null || saving || draftContent === textContent) return;
    const targetId = itemId;
    const snapshot = draftContent;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await api.saveTextFile(targetId, snapshot);
      useDriveStore.getState().updateFileItem(updated);
      if (activeItemIdRef.current !== targetId) return;
      setTextContent(snapshot);
      setIsEditing(false);
      setSavedNotice(true);
      if (savedNoticeTimerRef.current != null) {
        window.clearTimeout(savedNoticeTimerRef.current);
      }
      savedNoticeTimerRef.current = window.setTimeout(() => {
        savedNoticeTimerRef.current = null;
        setSavedNotice(false);
      }, 2400);
    } catch (err) {
      if (activeItemIdRef.current === targetId) {
        setSaveError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (activeItemIdRef.current === targetId) {
        setSaving(false);
      }
    }
  }, [draftContent, itemId, saving, textContent]);

  useEffect(() => {
    if (!item) return;
    const kind = classifyPreview(item.name, item.mime_type);
    const isMediaSpace = kind === 'video' || kind === 'audio';
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (isEditing) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void handleSaveText();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          if (!saving) {
            setDraftContent(textContent ?? '');
            setSaveError(null);
            setIsEditing(false);
          }
        }
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.key === 'Escape' || (e.key === ' ' && !isMediaSpace)) {
        e.preventDefault();
        openQuickLook(null);
      } else if (e.key === 'ArrowRight' && hasNext) {
        e.preventDefault();
        openQuickLook(previewable[currentIdx + 1].id);
      } else if (e.key === 'ArrowLeft' && hasPrev) {
        e.preventDefault();
        openQuickLook(previewable[currentIdx - 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [currentIdx, handleSaveText, hasNext, hasPrev, isEditing, item, openQuickLook, previewable, saving, textContent]);

  useEffect(() => {
    if (itemId == null) return;
    let cancelled = false;
    const kind = classifyPreview(itemName, itemMime);
    if (savedNoticeTimerRef.current != null) {
      window.clearTimeout(savedNoticeTimerRef.current);
      savedNoticeTimerRef.current = null;
    }
    const instantInfo =
      kind !== 'text' && reloadTick === 0
        ? (quickLookInfoCache.get(itemId) ?? buildSyncQuickLookInfo(itemId))
        : null;
    setLoading(!instantInfo);
    setTextContent(null);
    setTooLarge(false);
    setLoadedInfo(instantInfo ? { id: itemId, info: instantInfo } : null);
    setLoadError(null);
    setIsEditing(false);
    setDraftContent('');
    setSaveError(null);
    setSavedNotice(false);

    if (instantInfo) {
      putQuickLookCache(itemId, instantInfo);
      return;
    }

    void (async () => {
      try {
        if (kind === 'text') {
          const res = await api.readTextPreview(itemId, itemSizeRef.current);
          if (cancelled) return;
          if (res.too_large) {
            setTooLarge(true);
          } else {
            setTextContent(res.content ?? '');
          }
        } else {
          const cached = reloadTick === 0 ? quickLookInfoCache.get(itemId) : undefined;
          const ql = cached ?? (await api.getQuicklookInfo(itemId));
          if (cancelled) return;
          learnProxySessionFromInfo(ql);
          putQuickLookCache(itemId, ql);
          setLoadedInfo({ id: itemId, info: ql });
        }
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [itemId, itemName, itemMime, reloadTick]);

  // Preload adjacent image and video siblings (i ± 1) so gallery navigation is instant.
  useEffect(() => {
    if (currentIdx < 0) return;
    let cancelled = false;
    const neighbors = [previewable[currentIdx + 1], previewable[currentIdx - 1]].filter(
      (n): n is FileItem => {
        if (!n) return false;
        const k = classifyPreview(n.name, n.mime_type);
        return k === 'image' || k === 'video';
      },
    );
    for (const neighbor of neighbors) {
      const nKind = classifyPreview(neighbor.name, neighbor.mime_type);
      const cached = quickLookInfoCache.get(neighbor.id);
      if (nKind === 'video') {
        prewarmVideoImmediate(neighbor.id);
        if (!cached) {
          void api
            .getQuicklookInfo(neighbor.id)
            .then((ql) => {
              if (!cancelled) {
                learnProxySessionFromInfo(ql);
                putQuickLookCache(neighbor.id, ql);
              }
            })
            .catch(() => {});
        }
        continue;
      }
      if (cached) {
        const img = new Image();
        img.src = cached.preview_url;
        continue;
      }
      void api
        .getQuicklookInfo(neighbor.id)
        .then((ql) => {
          if (cancelled) return;
          putQuickLookCache(neighbor.id, ql);
          const img = new Image();
          img.src = ql.preview_url;
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [currentIdx, previewable]);

  const assignedCategoryIds = useMemo(
    () =>
      (item?.categories ?? [])
        .map((c) => c.category_id ?? c.id)
        .filter((x): x is number => typeof x === 'number'),
    [item],
  );

  const handleToggleFavorite = useCallback(() => {
    if (!item) return;
    const prevItem = item;
    const nextFav = !item.is_favorite;
    const snapshot = { ...item, is_favorite: nextFav };
    useDriveStore.setState((s) =>
      s.quickLookId === item.id ? { quickLookAdHoc: snapshot } : {},
    );
    useDriveStore.getState().optimisticFavorite([item.id], nextFav);
    void api.toggleFavorite(item.id, nextFav).catch((err) => {
      useDriveStore.setState((s) =>
        s.quickLookAdHoc?.id === prevItem.id ? { quickLookAdHoc: prevItem } : {},
      );
      useDriveStore.getState().setApiError({
        message: `Impossible de modifier les favoris : ${err instanceof Error ? err.message : String(err)}`,
      });
      void useDriveStore.getState().refreshCurrent();
    });
  }, [item]);

  const handleApplyCategories = useCallback(
    async (nextIds: number[]) => {
      if (!item) return;
      const curSet = new Set(assignedCategoryIds);
      const nextSet = new Set(nextIds);
      const toAdd = nextIds.filter((id) => !curSet.has(id));
      const toRemove = assignedCategoryIds.filter((id) => !nextSet.has(id));
      if (toAdd.length === 0 && toRemove.length === 0) return;

      const prevItem = item;
      for (const cid of toAdd) {
        useDriveStore.getState().optimisticCategory([item.id], cid, true);
      }
      for (const cid of toRemove) {
        useDriveStore.getState().optimisticCategory([item.id], cid, false);
      }
      useDriveStore.setState((s) =>
        s.quickLookAdHoc?.id === item.id
          ? {
              quickLookAdHoc: {
                ...s.quickLookAdHoc,
                categories: nextIds.map((category_id) => ({ category_id })),
              },
            }
          : {},
      );

      try {
        await Promise.all([
          ...toAdd.map((cid) => api.setItemCategory(item.id, cid, true)),
          ...toRemove.map((cid) => api.setItemCategory(item.id, cid, false)),
        ]);
      } catch (err) {
        useDriveStore.setState((s) =>
          s.quickLookAdHoc?.id === prevItem.id ? { quickLookAdHoc: prevItem } : {},
        );
        useDriveStore.getState().setApiError({
          message: `Impossible d'appliquer les catégories : ${err instanceof Error ? err.message : String(err)}`,
        });
        await useDriveStore.getState().refreshCurrent();
      }
    },
    [assignedCategoryIds, item],
  );

  if (!item) return null;
  const kind = classifyPreview(item.name, item.mime_type);
  const isVideo = kind === 'video';
  const ext = getExtension(item.name);
  const needsTranscode = isVideo && !['mp4', 'webm', 'm4v', 'mov'].includes(ext);

  if (isVideo) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={item.name}
        className="fixed inset-0 z-50 bg-black flex items-center justify-center"
      >
        {loading && !info ? (
          <IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />
        ) : loadError && !info ? (
          <div className="flex flex-col items-center gap-3 text-center px-6 max-w-md">
            <IconAlertTriangle size={30} stroke={1.6} className="text-rose-400" />
            <p className="text-[13.5px] text-white/90">Impossible de charger cette vidéo.</p>
            <p className="text-[11.5px] text-white/50 break-words [overflow-wrap:anywhere]">
              {loadError}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReloadTick((n) => n + 1)}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium cursor-pointer"
              >
                Réessayer
              </button>
              <button
                type="button"
                onClick={() => onDownload(item)}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium cursor-pointer"
              >
                Télécharger
              </button>
            </div>
          </div>
        ) : info ? (
          <Suspense fallback={<IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />}>
          <VideoPlayer
            key={item.id}
            fileId={item.id}
            src={needsTranscode ? info.transcode_url : info.media_url}
            fallbackSrc={needsTranscode ? undefined : info.transcode_url}
            title={item.name}
            isFavorite={item.is_favorite}
            onToggleFavorite={handleToggleFavorite}
            categories={categories}
            assignedCategoryIds={assignedCategoryIds}
            onApplyCategories={handleApplyCategories}
            onClose={() => openQuickLook(null)}
            onDownload={() => onDownload(item)}
            onPrev={
              hasPrev ? () => openQuickLook(previewable[currentIdx - 1].id) : undefined
            }
            onNext={
              hasNext
                ? () => openQuickLook(previewable[currentIdx + 1].id)
                : undefined
            }
            hasPrev={hasPrev}
            hasNext={hasNext}
          />
          </Suspense>
        ) : null}
      </div>
    );
  }

  if (kind === 'image') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={item.name}
        className="fixed inset-0 z-50 bg-black flex items-center justify-center"
      >
        {loading && !info ? (
          <IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />
        ) : loadError && !info ? (
          <div className="flex flex-col items-center gap-3 text-center px-6 max-w-md">
            <IconAlertTriangle size={30} stroke={1.6} className="text-rose-400" />
            <p className="text-[13.5px] text-white/90">Impossible de charger cette image.</p>
            <p className="text-[11.5px] text-white/50 break-words [overflow-wrap:anywhere]">
              {loadError}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReloadTick((n) => n + 1)}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium cursor-pointer"
              >
                Réessayer
              </button>
              <button
                type="button"
                onClick={() => onDownload(item)}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium cursor-pointer"
              >
                Télécharger
              </button>
            </div>
          </div>
        ) : info ? (
          <Suspense fallback={<IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />}>
          <ImageViewer
            key={item.id}
            src={info.media_url}
            fallbackSrc={info.preview_url}
            title={item.name}
            fileId={item.id}
            parentId={item.parent_id ?? null}
            onUploadedToDrive={() => void useDriveStore.getState().refreshCurrent()}
            isFavorite={item.is_favorite}
            onToggleFavorite={handleToggleFavorite}
            categories={categories}
            assignedCategoryIds={assignedCategoryIds}
            onApplyCategories={handleApplyCategories}
            onClose={() => openQuickLook(null)}
            onDownload={() => onDownload(item)}
            onPrev={
              hasPrev ? () => openQuickLook(previewable[currentIdx - 1].id) : undefined
            }
            onNext={
              hasNext
                ? () => openQuickLook(previewable[currentIdx + 1].id)
                : undefined
            }
            hasPrev={hasPrev}
            hasNext={hasNext}
          />
          </Suspense>
        ) : null}
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.name}
      onClick={() => openQuickLook(null)}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-6"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.85 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[80vh] rounded-[18px] bg-surface border border-border-default flex flex-col overflow-hidden shadow-2xl"
      >
        <div
          data-tauri-drag-region
          className="h-13 px-4 border-b border-border-subtle flex items-center justify-between gap-3 shrink-0"
        >
          <div className="min-w-0 flex items-center gap-2">
            <div className="min-w-0">
              <div className="text-[14px] font-semibold text-ink truncate">{item.name}</div>
              <div className="text-[11.5px] text-ink-muted tabular-data">
                {formatBytes(item.size)} · {formatDate(item.last_modified_at)}
              </div>
            </div>
            <CopyButton value={item.name} variant="surface" />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {savedNotice && !isEditing && (
              <span className="text-[12px] font-medium text-emerald-400 px-2 flex items-center gap-1">
                <IconCheck size={14} stroke={2} />
                Enregistré
              </span>
            )}
            {canEditText && !isEditing && (
              <button
                type="button"
                onClick={() => {
                  setDraftContent(textContent ?? '');
                  setSaveError(null);
                  setSavedNotice(false);
                  setIsEditing(true);
                }}
                className="h-8 px-3 rounded-[9px] bg-tray border border-border-subtle hover:border-border-strong text-[12.5px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1.5 cursor-pointer"
              >
                <IconPencil size={14} stroke={1.75} />
                Modifier
              </button>
            )}
            {isEditing && (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setDraftContent(textContent ?? '');
                    setSaveError(null);
                    setIsEditing(false);
                  }}
                  className="h-8 px-3 rounded-[9px] bg-tray border border-border-subtle hover:border-border-strong text-[12.5px] font-medium text-ink-secondary hover:text-ink disabled:opacity-40 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={saving || draftContent === textContent}
                  onClick={() => void handleSaveText()}
                  className="h-8 px-3 rounded-[9px] bg-cta text-cta-ink text-[12.5px] font-medium flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                >
                  {saving ? (
                    <IconLoader2 size={14} stroke={2} className="animate-spin" />
                  ) : (
                    <IconCheck size={14} stroke={2} />
                  )}
                  Enregistrer
                </button>
              </>
            )}
            <button
              type="button"
              aria-label="Précédent"
              disabled={currentIdx <= 0 || isEditing}
              onClick={() => openQuickLook(previewable[currentIdx - 1].id)}
              className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink disabled:opacity-35 cursor-pointer"
            >
              <IconChevronLeft size={16} stroke={1.75} />
            </button>
            <button
              type="button"
              aria-label="Suivant"
              disabled={currentIdx >= previewable.length - 1 || isEditing}
              onClick={() => openQuickLook(previewable[currentIdx + 1].id)}
              className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink disabled:opacity-35 cursor-pointer"
            >
              <IconChevronRight size={16} stroke={1.75} />
            </button>
            <button
              type="button"
              onClick={() => onDownload(item)}
              className="h-8 px-3 rounded-[9px] bg-cta text-cta-ink text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <IconDownload size={14} stroke={1.75} />
              Télécharger
            </button>
            <button
              type="button"
              aria-label="Fermer l'aperçu"
              onClick={() => openQuickLook(null)}
              className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink cursor-pointer"
            >
              <IconX size={16} stroke={1.75} />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 bg-canvas flex items-center justify-center overflow-auto p-4">
          {loading && !info ? (
            <IconLoader2 size={26} stroke={1.75} className="animate-spin text-ink-muted" />
          ) : loadError && !info ? (
            <div className="flex flex-col items-center gap-3 text-center max-w-sm">
              <IconAlertTriangle size={32} stroke={1.5} className="text-rose-400" />
              <p className="text-[13.5px] text-ink">Impossible de charger l&apos;aperçu.</p>
              <p className="text-[11.5px] text-ink-muted break-words [overflow-wrap:anywhere]">
                {loadError}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReloadTick((n) => n + 1)}
                  className="h-9 px-4 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink cursor-pointer"
                >
                  Réessayer
                </button>
                <button
                  type="button"
                  onClick={() => onDownload(item)}
                  className="h-9 px-4 rounded-[10px] bg-cta text-cta-ink text-[13px] font-medium flex items-center gap-2 cursor-pointer"
                >
                  <IconDownload size={15} stroke={1.75} />
                  Télécharger
                </button>
              </div>
            </div>
          ) : kind === 'audio' && info ? (
            <SafeAudioPlayer key={item.id} src={info.media_url} />
          ) : kind === 'pdf' && info ? (
            <iframe
              src={info.media_url}
              title={item.name}
              className="w-full h-full rounded-[10px] border border-border-subtle bg-white"
            />
          ) : kind === 'text' ? (
            tooLarge ? (
              <div className="flex flex-col items-center gap-3 text-center max-w-sm">
                <IconFile size={36} stroke={1.5} className="text-ink-muted" />
                <p className="text-[13.5px] text-ink">
                  Fichier trop volumineux pour l&apos;aperçu texte ({formatBytes(item.size)} &gt; 2 Mo).
                </p>
                <button
                  type="button"
                  onClick={() => onDownload(item)}
                  className="h-9 px-4 rounded-[10px] bg-cta text-cta-ink text-[13px] font-medium flex items-center gap-2 cursor-pointer"
                >
                  <IconDownload size={15} stroke={1.75} />
                  Télécharger
                </button>
              </div>
            ) : isEditing ? (
              <div className="w-full h-full flex flex-col gap-2">
                {saveError && (
                  <div className="px-3 py-2 rounded-[9px] bg-rose-500/12 border border-rose-500/30 text-rose-400 text-[12px] flex items-center gap-2 shrink-0">
                    <IconAlertTriangle size={14} stroke={1.75} />
                    <span className="truncate">{saveError}</span>
                  </div>
                )}
                <textarea
                  autoFocus
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  disabled={saving}
                  spellCheck={false}
                  aria-label="Contenu du document texte"
                  className="flex-1 min-h-0 w-full p-4 rounded-[10px] bg-tray border border-border-default focus:border-[var(--user-accent)] font-mono text-[13px] leading-relaxed text-ink resize-none outline-none"
                />
              </div>
            ) : (
              <pre className="w-full h-full overflow-auto p-4 rounded-[10px] bg-tray border border-border-subtle text-[12.5px] leading-relaxed text-ink whitespace-pre-wrap break-words select-text">
                {textContent ?? ''}
              </pre>
            )
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <IconFile size={40} stroke={1.5} className="text-ink-muted" />
              <p className="text-[13.5px] text-ink-secondary">
                Aperçu non disponible pour ce format.
              </p>
              <button
                type="button"
                onClick={() => onDownload(item)}
                className="h-9 px-4 rounded-[10px] bg-cta text-cta-ink text-[13px] font-medium flex items-center gap-2 cursor-pointer"
              >
                <IconDownload size={15} stroke={1.75} />
                Télécharger
              </button>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
