import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { IconAlertTriangle, IconFolderOpen } from '@tabler/icons-react';
import { motion, useReducedMotion } from 'motion/react';
import { classifyPreview } from '../lib/format';
import { getMosaicTrackCount, packGridRows, type GridVariant } from '../lib/gridLayout';
import { preloadImageViewer, preloadVideoPlayer } from '../lib/preload';
import { cancelVideoPrewarm, scheduleVideoPrewarm } from '../lib/videoPrewarm';
import type { Category, FileItem } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import { FileCard } from './FileCard';
import { SmoothScroll } from './SmoothScroll';

const EMPTY_CAT_IDS: number[] = [];

interface FileGridProps {
  variant?: GridVariant;
  items: FileItem[];
  categories: Category[];
  inTrash?: boolean;
  scrollKey?: string;
  error?: string | null;
  onRetry?: () => void;
  onOpenItem: (item: FileItem, options?: { newTab?: boolean }) => void;
  newTabEnabled?: boolean;
  onContextMenu: (item: FileItem, pos: { x: number; y: number }) => void;
  onDropMove: (destDirId: number, draggedId: number | null) => void;
  onEndReached?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
}

export const FileGrid = memo(function FileGrid({
  variant = 'grid',
  items,
  categories,
  inTrash = false,
  scrollKey,
  error,
  onRetry,
  onOpenItem,
  newTabEnabled = false,
  onContextMenu,
  onDropMove,
  onEndReached,
  hasMore = false,
  loadingMore = false,
}: FileGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const syncScrollRef = useRef<((top: number) => void) | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const setContainerNode = useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
    setScrollEl(node);
  }, []);
  const [containerWidth, setContainerWidth] = useState(960);
  const selectedIds = useDriveStore((s) => s.selectedIds);
  const selectAllMode = useDriveStore((s) => s.selectAllMode);
  const excludedIds = useDriveStore((s) => s.excludedIds);
  const focusedId = useDriveStore((s) => s.focusedId);
  const revealItemId = useDriveStore((s) => s.revealItemId);
  const loading = useDriveStore((s) => s.loading);
  const authChecked = useDriveStore((s) => s.authChecked);
  const videoMeta = useDriveStore((s) => s.videoMeta);
  const fetchVideoMetadata = useDriveStore((s) => s.fetchVideoMetadata);
  const selectOnly = useDriveStore((s) => s.selectOnly);
  const clearRevealItem = useDriveStore((s) => s.clearRevealItem);
  const toggleSelect = useDriveStore((s) => s.toggleSelect);
  const selectRange = useDriveStore((s) => s.selectRange);
  const clearSelection = useDriveStore((s) => s.clearSelection);
  const prefetchFolder = useDriveStore((s) => s.prefetchFolder);
  const hoverTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const handleHoverDir = useCallback(
    (dirId: number) => {
      if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = window.setTimeout(() => {
        prefetchFolder(dirId);
      }, 70);
    },
    [prefetchFolder],
  );

  const handleHoverMedia = useCallback((kind: 'video' | 'image', id: number) => {
    if (kind === 'video') {
      preloadVideoPlayer();
      scheduleVideoPrewarm(id);
    } else {
      preloadImageViewer();
    }
  }, []);

  const handleLeaveMedia = useCallback((kind: 'video' | 'image', id: number) => {
    if (kind === 'video') {
      cancelVideoPrewarm(id);
    }
  }, []);

  const cardWidth = usePrefsStore((s) => s.prefs.card_width);
  const cardAspect = usePrefsStore((s) => s.prefs.card_aspect);
  const showSize = usePrefsStore((s) => s.prefs.show_size);
  const showCategories = usePrefsStore((s) => s.prefs.show_categories);
  const showExtension = usePrefsStore((s) => s.prefs.show_extension);

  useEffect(() => {
    if (!scrollEl) return;
    const measureWidth = () => {
      const style = window.getComputedStyle(scrollEl);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const w = Math.max(0, scrollEl.clientWidth - padX);
      if (w > 0) setContainerWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev));
    };
    measureWidth();
    let raf = 0;
    const scheduleWidth = (w: number) => {
      if (!w) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() =>
        setContainerWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev)),
      );
    };
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const w = entries[0]?.contentRect.width;
            if (w) scheduleWidth(w);
          })
        : null;
    ro?.observe(scrollEl);
    const onWindowResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measureWidth);
    };
    window.addEventListener('resize', onWindowResize);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', onWindowResize);
    };
  }, [scrollEl]);

  const categoryMap = useMemo(() => {
    const map = new Map<number, Category>();
    for (const c of categories) map.set(c.id, c);
    return map;
  }, [categories]);

  // Stable per-item arrays keep React.memo effective: selecting one card no longer
  // recreates every card's props (category id arrays included).
  const catIdsById = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const item of items) {
      map.set(
        item.id,
        item.categories
          .map((c) => c.category_id ?? c.id)
          .filter((x): x is number => typeof x === 'number'),
      );
    }
    return map;
  }, [items]);

  const gap = 12;
  const cols = Math.max(1, Math.floor((containerWidth + gap) / (cardWidth + gap)));
  const rows = useMemo(() => packGridRows(items, cols, variant), [items, cols, variant]);
  const rowCount = rows.length;
  const mosaic = variant === 'mosaic';
  const reducedMotion = useReducedMotion();

  const setVisibleColumns = useDriveStore((s) => s.setVisibleColumns);
  useEffect(() => {
    setVisibleColumns(cols);
  }, [cols, setVisibleColumns]);

  const estimatedRowHeight = useMemo(() => {
    const cardW = (containerWidth - gap * (cols - 1)) / cols;
    if (mosaic) return Math.max(120, Math.round(cardW * 1.35 + gap));
    const thumbH =
      cardAspect === '1:1'
        ? cardW
        : cardAspect === '16:10'
          ? cardW * 0.625
          : cardW * 0.75;
    const metaH =
      28 +
      (showSize ? 16 : 0) +
      (showCategories ? 16 : 0);
    return Math.max(150, Math.round(thumbH + metaH + gap));
  }, [
    containerWidth,
    cols,
    cardAspect,
    showSize,
    showCategories,
    mosaic,
  ]);

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollEl,
    estimateSize: () => estimatedRowHeight,
    overscan: 3,
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;

  const prevLayoutRef = useRef<{
    cols: number;
    rowHeight: number;
    scrollKey: string | undefined;
    mosaic: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    const prev = prevLayoutRef.current;
    prevLayoutRef.current = { cols, rowHeight: estimatedRowHeight, scrollKey, mosaic };

    virtualizer.measure();

    if (
      scrollEl &&
      prev &&
      prev.scrollKey === scrollKey &&
      (prev.cols !== cols || prev.rowHeight !== estimatedRowHeight || prev.mosaic !== mosaic) &&
      scrollEl.scrollTop > 0
    ) {
      const nextScrollTop = Math.max(
        0,
        scrollEl.scrollTop * (prev.cols / cols) * (estimatedRowHeight / prev.rowHeight),
      );
      if (syncScrollRef.current) {
        syncScrollRef.current(nextScrollTop);
      } else {
        scrollEl.scrollTop = nextScrollTop;
      }
    }
  }, [estimatedRowHeight, cols, containerWidth, scrollEl, scrollKey, virtualizer, mosaic]);

  useEffect(() => {
    if (revealItemId == null || !scrollEl) return;
    const idx = items.findIndex((i) => i.id === revealItemId);
    if (idx < 0) {
      if (!loading && items.length > 0) clearRevealItem();
      return;
    }
    const rowIndex = rows.findIndex((row) =>
      row.entries.some((entry) => entry.item.id === revealItemId),
    );
    if (rowIndex < 0) {
      clearRevealItem();
      return;
    }
    selectOnly(revealItemId);
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        virtualizer.scrollToIndex(rowIndex, { align: 'center', behavior: 'auto' });
        syncScrollRef.current?.(scrollEl.scrollTop);
        clearRevealItem();
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [revealItemId, items, rows, scrollEl, loading, virtualizer, selectOnly, clearRevealItem]);

  const itemsRef = useRef(items);
  itemsRef.current = items;

  const handleCardClick = useCallback(
    (id: number, e: MouseEvent) => {
      e.stopPropagation();
      const curItems = itemsRef.current;
      const item = curItems.find((i) => i.id === id);
      if (newTabEnabled && item?.type === 'dir' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        onOpenItem(item, { newTab: true });
        return;
      }
      if (e.shiftKey) {
        selectRange(
          id,
          curItems.map((i) => i.id),
        );
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        toggleSelect(id);
        return;
      }
      selectOnly(id);
      if (item) onOpenItem(item);
    },
    [newTabEnabled, onOpenItem, selectOnly, selectRange, toggleSelect],
  );

  const handleCardAuxClick = useCallback(
    (id: number, e: MouseEvent) => {
      if (e.button !== 1 || !newTabEnabled) return;
      const item = itemsRef.current.find((i) => i.id === id);
      if (item?.type !== 'dir') return;
      e.preventDefault();
      e.stopPropagation();
      onOpenItem(item, { newTab: true });
    },
    [newTabEnabled, onOpenItem],
  );

  const handleCardDoubleClick = useCallback(() => {
    // Single left-click already opens items; avoid double-triggering on double-click.
  }, []);

  const handleCardContextMenu = useCallback(
    (id: number, e: MouseEvent) => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (!item) return;
      // Read selection from the store so this callback stays stable: depending on
      // `selectedIds` here would invalidate every memoized card on each click.
      const live = useDriveStore.getState();
      const isSel = live.selectAllMode ? !live.excludedIds.has(id) : live.selectedIds.has(id);
      if (!isSel) live.selectOnly(id);
      onContextMenu(item, { x: e.clientX, y: e.clientY });
    },
    [onContextMenu],
  );

  const virtualRows = virtualizer.getVirtualItems();
  const firstVisibleRow = virtualRows.length > 0 ? virtualRows[0].index : -1;
  const lastVisibleRow = virtualRows.length > 0 ? virtualRows[virtualRows.length - 1].index : -1;

  useEffect(() => {
    if (!onEndReached || !hasMore || loadingMore || error || rowCount === 0) return;
    if (lastVisibleRow >= rowCount - 2) {
      onEndReached();
    }
  }, [lastVisibleRow, rowCount, hasMore, loadingMore, onEndReached, error]);

  useEffect(() => {
    if (inTrash || firstVisibleRow < 0 || lastVisibleRow < firstVisibleRow) return;
    const videoIds: number[] = [];
    for (let rowIdx = firstVisibleRow; rowIdx <= lastVisibleRow; rowIdx++) {
      const row = rows[rowIdx];
      if (!row) continue;
      for (const { item: it } of row.entries) {
        if (it.type !== 'dir' && (it.extension_type === 'video' || classifyPreview(it.name, it.mime_type) === 'video')) {
          videoIds.push(it.id);
        }
      }
    }
    if (videoIds.length === 0) return;
    const timer = window.setTimeout(() => {
      void fetchVideoMetadata(videoIds);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [firstVisibleRow, lastVisibleRow, rows, inTrash, fetchVideoMetadata]);

  if (error && items.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-ink-muted gap-3 px-6">
        <IconAlertTriangle size={34} stroke={1.4} className="text-rose-400" />
        <span className="text-[13.5px] text-ink">Impossible de charger ce dossier</span>
        <span className="text-[12px] max-w-md text-center break-words [overflow-wrap:anywhere]">
          {error}
        </span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="h-8 px-3.5 rounded-[9px] bg-surface border border-border-default text-[12.5px] font-medium text-ink-secondary hover:text-ink hover:border-border-strong cursor-pointer"
          >
            Réessayer
          </button>
        )}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-ink-muted gap-2">
        {!authChecked || loading || (hasMore && loadingMore) ? (
          <>
            <span className="h-6 w-6 rounded-full border-2 border-border-default border-t-[var(--user-accent)] animate-spin" />
            {hasMore && loadingMore && (
              <span className="text-[12.5px]">Recherche dans les pages suivantes…</span>
            )}
          </>
        ) : (
          <>
            <IconFolderOpen size={36} stroke={1.4} />
            <span className="text-[13.5px]">
              {hasMore
                ? 'Aucun élément correspondant sur les pages chargées'
                : 'Aucun élément dans ce dossier'}
            </span>
          </>
        )}
        {authChecked && !loading && !loadingMore && hasMore && onEndReached && (
          <button
            type="button"
            onClick={onEndReached}
            className="mt-2 h-8 px-3.5 rounded-[9px] bg-surface border border-border-default text-[12.5px] font-medium text-ink-secondary hover:text-ink hover:border-border-strong cursor-pointer"
          >
            Charger plus
          </button>
        )}
      </div>
    );
  }

  return (
    <SmoothScroll scrollRef={containerRef} scrollKey={scrollKey} syncRef={syncScrollRef}>
      <div
        ref={setContainerNode}
        role="grid"
        onClick={() => clearSelection()}
        className="h-full w-full overflow-y-auto pr-1 pb-24"
      >
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {virtualRows.map((vRow) => {
            const row = rows[vRow.index];
            if (!row) return null;
            const trackCount = mosaic ? getMosaicTrackCount(cols, vRow.index) : cols;
            return (
              <div
                key={vRow.key}
                data-index={vRow.index}
                role="row"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: mosaic ? `${estimatedRowHeight}px` : undefined,
                  transform: `translate3d(0, ${vRow.start}px, 0)`,
                  contain: mosaic ? 'layout style' : 'layout style paint',
                  display: 'grid',
                  gridTemplateColumns: `repeat(${trackCount}, minmax(0, 1fr))`,
                  gridTemplateRows: mosaic ? 'minmax(0, 1fr)' : undefined,
                  columnGap: `${gap}px`,
                  paddingBottom: `${gap}px`,
                }}
              >
                {row.entries.map(({ item, span }) => (
                  <motion.div
                    key={item.id}
                    role="presentation"
                    layout={mosaic && !reducedMotion ? 'position' : undefined}
                    layoutDependency={`${variant}-${cols}-${span}`}
                    transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                    style={{ gridColumn: `span ${span}`, minWidth: 0, minHeight: 0 }}
                    className={mosaic ? 'h-full' : undefined}
                  >
                    <FileCard
                      variant={variant}
                      id={item.id}
                      name={item.name}
                      kind={item.type}
                      size={item.size ?? 0}
                      hasThumbnail={item.has_thumbnail}
                      isFavorite={item.is_favorite}
                      color={item.color ?? null}
                      categoryIds={catIdsById.get(item.id) ?? EMPTY_CAT_IDS}
                      categoryMap={categoryMap}
                      videoMeta={videoMeta[item.id]}
                      inTrash={inTrash}
                      aspect={cardAspect}
                      showSize={showSize}
                      showCategories={showCategories}
                      showExtension={showExtension}
                      priority
                      selected={selectAllMode ? !excludedIds.has(item.id) : selectedIds.has(item.id)}
                      focused={focusedId === item.id}
                      onClick={handleCardClick}
                      onAuxClick={handleCardAuxClick}
                      onDoubleClick={handleCardDoubleClick}
                      onContextMenu={handleCardContextMenu}
                      onDropMove={onDropMove}
                      onHoverDir={handleHoverDir}
                      onHoverMedia={handleHoverMedia}
                      onLeaveMedia={handleLeaveMedia}
                    />
                  </motion.div>
                ))}
              </div>
            );
          })}
        </div>
        {loadingMore && (
          <div className="flex justify-center py-5">
            <span className="h-5 w-5 rounded-full border-2 border-border-default border-t-[var(--user-accent)] animate-spin" />
          </div>
        )}
      </div>
    </SmoothScroll>
  );
});
