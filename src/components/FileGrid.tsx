import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { IconFolderOpen } from '@tabler/icons-react';
import type { Category, FileItem } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import { FileCard } from './FileCard';
import { SmoothScroll } from './SmoothScroll';

interface FileGridProps {
  items: FileItem[];
  categories: Category[];
  scrollKey?: string;
  onOpenItem: (item: FileItem) => void;
  onContextMenu: (item: FileItem, pos: { x: number; y: number }) => void;
  onDropMove: (destDirId: number, draggedId: number | null) => void;
  onEndReached?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
}

export function FileGrid({
  items,
  categories,
  scrollKey,
  onOpenItem,
  onContextMenu,
  onDropMove,
  onEndReached,
  hasMore = false,
  loadingMore = false,
}: FileGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(960);

  const selectedIds = useDriveStore((s) => s.selectedIds);
  const focusedId = useDriveStore((s) => s.focusedId);
  const selectOnly = useDriveStore((s) => s.selectOnly);
  const toggleSelect = useDriveStore((s) => s.toggleSelect);
  const clearSelection = useDriveStore((s) => s.clearSelection);
  const prefetchFolder = useDriveStore((s) => s.prefetchFolder);
  const hoverTimerRef = useRef<number | null>(null);

  const handleHoverDir = useCallback(
    (dirId: number) => {
      if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = window.setTimeout(() => {
        prefetchFolder(dirId);
      }, 70);
    },
    [prefetchFolder],
  );

  const prefs = usePrefsStore((s) => s.prefs);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (!w) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setContainerWidth(w));
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  const gap = 12;
  const cols = Math.max(1, Math.floor((containerWidth + gap) / (prefs.card_width + gap)));
  const rowCount = Math.ceil(items.length / cols);

  const estimatedRowHeight = useMemo(() => {
    const cardW = (containerWidth - gap * (cols - 1)) / cols;
    const thumbH =
      prefs.card_aspect === '1:1'
        ? cardW
        : prefs.card_aspect === '16:10'
          ? cardW * 0.625
          : cardW * 0.75;
    const metaH = 44 + (prefs.show_size ? 18 : 0) + (prefs.show_categories ? 28 : 0);
    return Math.max(150, Math.round(thumbH + metaH + gap));
  }, [containerWidth, cols, prefs.card_aspect, prefs.show_size, prefs.show_categories]);

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => containerRef.current,
    estimateSize: () => estimatedRowHeight,
    overscan: 2,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [estimatedRowHeight, cols, virtualizer]);

  const handleCardClick = useCallback(
    (id: number, e: MouseEvent) => {
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        toggleSelect(id);
        return;
      }
      selectOnly(id);
      const item = items.find((i) => i.id === id);
      if (item) onOpenItem(item);
    },
    [items, onOpenItem, selectOnly, toggleSelect],
  );

  const handleCardDoubleClick = useCallback(() => {
    // Single left-click already opens items; avoid double-triggering on double-click.
  }, []);

  const handleCardContextMenu = useCallback(
    (id: number, e: MouseEvent) => {
      const item = items.find((i) => i.id === id);
      if (!item) return;
      if (!selectedIds.has(id)) selectOnly(id);
      onContextMenu(item, { x: e.clientX, y: e.clientY });
    },
    [items, onContextMenu, selectOnly, selectedIds],
  );

  const handleScroll = useCallback(() => {
    if (!onEndReached || !hasMore || loadingMore) return;
    const el = containerRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 320) {
      onEndReached();
    }
  }, [hasMore, loadingMore, onEndReached]);

  if (items.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-ink-muted gap-2">
        <IconFolderOpen size={36} stroke={1.4} />
        <span className="text-[13.5px]">Aucun élément dans ce dossier</span>
      </div>
    );
  }

  return (
    <SmoothScroll scrollRef={containerRef} scrollKey={scrollKey}>
      <div
        ref={containerRef}
        role="grid"
        onScroll={handleScroll}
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
        {virtualizer.getVirtualItems().map((vRow) => {
          const start = vRow.index * cols;
          const rowItems = items.slice(start, start + cols);
          return (
            <div
              key={vRow.key}
              role="row"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${vRow.start}px)`,
                display: 'grid',
                gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                gap: `${gap}px`,
              }}
            >
              {rowItems.map((item) => {
                const catIds = item.categories
                  .map((c) => c.category_id ?? c.id)
                  .filter((x): x is number => typeof x === 'number');
                return (
                  <FileCard
                    key={item.id}
                    id={item.id}
                    name={item.name}
                    kind={item.type}
                    size={item.size ?? 0}
                    modifiedAt={item.last_modified_at ?? 0}
                    hasThumbnail={item.has_thumbnail}
                    isFavorite={item.is_favorite}
                    color={item.color ?? null}
                    categoryIds={catIds}
                    categories={categories}
                    aspect={prefs.card_aspect}
                    showSize={prefs.show_size}
                    showDate={prefs.show_date}
                    showCategories={prefs.show_categories}
                    showExtension={prefs.show_extension}
                    selected={selectedIds.has(item.id)}
                    focused={focusedId === item.id}
                    onClick={handleCardClick}
                    onDoubleClick={handleCardDoubleClick}
                    onContextMenu={handleCardContextMenu}
                    onDropMove={onDropMove}
                    onHoverDir={handleHoverDir}
                  />
                );
              })}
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
}
