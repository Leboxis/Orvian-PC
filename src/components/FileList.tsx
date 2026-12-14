import { memo, useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  IconAlertTriangle,
  IconArrowDown,
  IconArrowUp,
  IconFile,
  IconFolderFilled,
  IconFolderOpen,
  IconStarFilled,
} from '@tabler/icons-react';
import { classifyPreview, formatBytes, formatDate } from '../lib/format';
import { preloadImageViewer, preloadVideoPlayer } from '../lib/preload';
import type { FileItem } from '../lib/tauri';
import { useDriveStore, type SortField } from '../stores/driveStore';
import { SmoothScroll } from './SmoothScroll';

interface FileListRowProps {
  item: FileItem;
  inTrash: boolean;
  start: number;
  selected: boolean;
  dragOver: boolean;
  canDrop: boolean;
  onRowClick: (item: FileItem, e: MouseEvent) => void;
  onRowDoubleClick: (item: FileItem) => void;
  onRowContextMenu: (item: FileItem, e: MouseEvent) => void;
  onDragOverDir: (dirId: number) => void;
  onDragLeaveDir: () => void;
  onDropOnDir: (destId: number, e: DragEvent) => void;
}

const FileListRow = memo(function FileListRow({
  item,
  inTrash,
  start,
  selected,
  dragOver,
  canDrop,
  onRowClick,
  onRowDoubleClick,
  onRowContextMenu,
  onDragOverDir,
  onDragLeaveDir,
  onDropOnDir,
}: FileListRowProps) {
  const isDir = item.type === 'dir';
  const previewKind = isDir ? 'other' : classifyPreview(item.name, item.mime_type);
  return (
    <div
      draggable={!inTrash}
      onMouseEnter={
        previewKind === 'video'
          ? preloadVideoPlayer
          : previewKind === 'image'
            ? preloadImageViewer
            : undefined
      }
      onDragStart={
        !inTrash
          ? (e) => {
              e.dataTransfer.setData('application/x-orvian-file-id', String(item.id));
            }
          : undefined
      }
      onDragOver={
        isDir && canDrop && !inTrash
          ? (e) => {
              e.preventDefault();
              onDragOverDir(item.id);
            }
          : undefined
      }
      onDragLeave={isDir && !inTrash ? onDragLeaveDir : undefined}
      onDrop={isDir && !inTrash ? (e) => onDropOnDir(item.id, e) : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onRowClick(item, e);
      }}
      onDoubleClick={() => onRowDoubleClick(item)}
      onContextMenu={(e) => {
        e.preventDefault();
        onRowContextMenu(item, e);
      }}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        width: '100%',
        height: '44px',
        transform: `translateY(${start}px)`,
      }}
      className={`flex items-center gap-3 px-3 rounded-[10px] border-b border-border-subtle text-[13.5px] cursor-pointer transition-colors duration-100 ${
        dragOver
          ? 'bg-surface-active ring-1 ring-inset ring-[var(--user-accent)]'
          : selected
            ? 'bg-surface-active text-ink'
            : 'hover:bg-surface-hover text-ink'
      }`}
    >
      {isDir ? (
        <IconFolderFilled
          size={18}
          style={{ color: item.color || 'var(--user-accent)' }}
          className="shrink-0"
        />
      ) : (
        <IconFile size={18} stroke={1.75} className="text-ink-muted shrink-0" />
      )}
      <span className="flex-1 truncate font-medium">{item.name}</span>
      {item.is_favorite && <IconStarFilled size={13} className="text-amber-400 shrink-0" />}
      <span className="w-24 text-right text-[12px] text-ink-secondary tabular-data shrink-0">
        {isDir ? '—' : formatBytes(item.size)}
      </span>
      <span className="w-28 text-right text-[12px] text-ink-muted tabular-data shrink-0">
        {formatDate(item.last_modified_at)}
      </span>
    </div>
  );
});

interface FileListProps {
  items: FileItem[];
  inTrash?: boolean;
  scrollKey?: string;
  error?: string | null;
  onRetry?: () => void;
  onOpenItem: (item: FileItem) => void;
  onContextMenu: (item: FileItem, pos: { x: number; y: number }) => void;
  onDropMove?: (destDirId: number, draggedId: number | null) => void;
  onEndReached?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
}

export const FileList = memo(function FileList({
  items,
  inTrash = false,
  scrollKey,
  error,
  onRetry,
  onOpenItem,
  onContextMenu,
  onDropMove,
  onEndReached,
  hasMore = false,
  loadingMore = false,
}: FileListProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const syncScrollRef = useRef<((top: number) => void) | null>(null);
  const [parentEl, setParentEl] = useState<HTMLDivElement | null>(null);
  const setParentNode = useCallback((node: HTMLDivElement | null) => {
    parentRef.current = node;
    setParentEl(node);
  }, []);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const selectedIds = useDriveStore((s) => s.selectedIds);
  const selectAllMode = useDriveStore((s) => s.selectAllMode);
  const excludedIds = useDriveStore((s) => s.excludedIds);
  const revealItemId = useDriveStore((s) => s.revealItemId);
  const loading = useDriveStore((s) => s.loading);
  const sortBy = useDriveStore((s) => s.sortBy);
  const sortDir = useDriveStore((s) => s.sortDir);
  const setSort = useDriveStore((s) => s.setSort);
  const selectOnly = useDriveStore((s) => s.selectOnly);
  const clearRevealItem = useDriveStore((s) => s.clearRevealItem);
  const toggleSelect = useDriveStore((s) => s.toggleSelect);
  const selectRange = useDriveStore((s) => s.selectRange);
  const clearSelection = useDriveStore((s) => s.clearSelection);

  const toggleColumnSort = useCallback(
    (field: SortField) => {
      if (sortBy === field) {
        void setSort(field, sortDir === 'asc' ? 'desc' : 'asc');
      } else {
        void setSort(field, field === 'name' ? 'asc' : 'desc');
      }
    },
    [setSort, sortBy, sortDir],
  );

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentEl,
    estimateSize: () => 44,
    overscan: 6,
  });

  useEffect(() => {
    if (revealItemId == null || !parentEl) return;
    const idx = items.findIndex((i) => i.id === revealItemId);
    if (idx < 0) {
      if (!loading && items.length > 0) clearRevealItem();
      return;
    }
    selectOnly(revealItemId);
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        virtualizer.scrollToIndex(idx, { align: 'center', behavior: 'auto' });
        syncScrollRef.current?.(parentEl.scrollTop);
        clearRevealItem();
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [revealItemId, items, parentEl, loading, virtualizer, selectOnly, clearRevealItem]);

  const handleScroll = useCallback(() => {
    if (!onEndReached || !hasMore || loadingMore) return;
    const el = parentRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 320) {
      onEndReached();
    }
  }, [hasMore, loadingMore, onEndReached]);

  const handleDrop = useCallback(
    (destId: number, e: DragEvent) => {
      e.preventDefault();
      setDragOverId(null);
      if (!onDropMove) return;
      const raw = e.dataTransfer.getData('application/x-orvian-file-id');
      const draggedId = raw ? Number(raw) : null;
      onDropMove(destId, Number.isFinite(draggedId) ? draggedId : null);
    },
    [onDropMove],
  );

  const itemsRef = useRef(items);
  itemsRef.current = items;

  const handleRowClick = useCallback(
    (item: FileItem, e: MouseEvent) => {
      if (e.shiftKey) {
        selectRange(
          item.id,
          itemsRef.current.map((i) => i.id),
        );
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        toggleSelect(item.id);
        return;
      }
      selectOnly(item.id);
      onOpenItem(item);
    },
    [onOpenItem, selectOnly, selectRange, toggleSelect],
  );

  const handleRowDoubleClick = useCallback(() => {
    // Single left-click already opens items; avoid double-triggering on double-click.
  }, []);

  useEffect(() => {
    useDriveStore.getState().setVisibleColumns(1);
  }, []);

  const handleRowContextMenu = useCallback(
    (item: FileItem, e: MouseEvent) => {
      const live = useDriveStore.getState();
      const isSel = live.selectAllMode ? !live.excludedIds.has(item.id) : live.selectedIds.has(item.id);
      if (!isSel) live.selectOnly(item.id);
      onContextMenu(item, { x: e.clientX, y: e.clientY });
    },
    [onContextMenu],
  );

  const handleDragLeaveDir = useCallback(() => setDragOverId(null), []);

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
        {loading ? (
          <span className="h-6 w-6 rounded-full border-2 border-border-default border-t-[var(--user-accent)] animate-spin" />
        ) : (
          <>
            <IconFolderOpen size={36} stroke={1.4} />
            <span className="text-[13.5px]">Aucun élément dans ce dossier</span>
          </>
        )}
      </div>
    );
  }

  const renderSortIcon = (field: SortField) => {
    if (sortBy !== field) return null;
    return sortDir === 'asc' ? (
      <IconArrowUp size={12} stroke={2} className="shrink-0 text-[var(--user-accent)]" />
    ) : (
      <IconArrowDown size={12} stroke={2} className="shrink-0 text-[var(--user-accent)]" />
    );
  };

  return (
    <div className="h-full w-full flex flex-col min-h-0">
      <div
        role="row"
        className="flex items-center gap-3 px-3 h-8 shrink-0 border-b border-border-subtle text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-muted select-none"
      >
        <button
          type="button"
          onClick={() => toggleColumnSort('name')}
          className="flex-1 flex items-center gap-1 text-left hover:text-ink transition-colors cursor-pointer"
        >
          <span>Nom</span>
          {renderSortIcon('name')}
        </button>
        <button
          type="button"
          onClick={() => toggleColumnSort('size')}
          className="w-24 flex items-center justify-end gap-1 hover:text-ink transition-colors cursor-pointer shrink-0"
        >
          {renderSortIcon('size')}
          <span>Taille</span>
        </button>
        <button
          type="button"
          onClick={() => toggleColumnSort('last_modified_at')}
          className="w-28 flex items-center justify-end gap-1 hover:text-ink transition-colors cursor-pointer shrink-0"
        >
          {renderSortIcon('last_modified_at')}
          <span>Modifié</span>
        </button>
      </div>
      <div className="flex-1 min-h-0">
        <SmoothScroll scrollRef={parentRef} scrollKey={scrollKey} syncRef={syncScrollRef}>
          <div
            ref={setParentNode}
            onScroll={handleScroll}
            onClick={() => clearSelection()}
            className="h-full w-full overflow-y-auto pb-24"
          >
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualizer.getVirtualItems().map((vRow) => {
                const item = items[vRow.index];
                if (!item) return null;
                return (
                  <FileListRow
                    key={item.id}
                    item={item}
                    inTrash={inTrash}
                    start={vRow.start}
                    selected={selectAllMode ? !excludedIds.has(item.id) : selectedIds.has(item.id)}
                    dragOver={dragOverId === item.id}
                    canDrop={Boolean(onDropMove)}
                    onRowClick={handleRowClick}
                    onRowDoubleClick={handleRowDoubleClick}
                    onRowContextMenu={handleRowContextMenu}
                    onDragOverDir={setDragOverId}
                    onDragLeaveDir={handleDragLeaveDir}
                    onDropOnDir={handleDrop}
                  />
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
      </div>
    </div>
  );
});
