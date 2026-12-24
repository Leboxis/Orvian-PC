import { memo, useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  IconAlertTriangle,
  IconArrowDown,
  IconArrowUp,
  IconFile,
  IconFileCode,
  IconFileMusic,
  IconFileText,
  IconFileTypePdf,
  IconFolderFilled,
  IconFolderOpen,
  IconMovie,
  IconPhoto,
  IconStarFilled,
} from '@tabler/icons-react';
import { classifyPreview, formatBytes, formatDate, getExtension } from '../lib/format';
import { preloadImageViewer, preloadVideoPlayer } from '../lib/preload';
import { cancelVideoPrewarm, scheduleVideoPrewarm } from '../lib/videoPrewarm';
import { markThumbLoaded } from '../lib/thumbState';
import { thumbUrl, type FileItem, type VideoMeta } from '../lib/tauri';
import { classifyVideoQuality, useDriveStore, type SortField } from '../stores/driveStore';
import { SmoothScroll } from './SmoothScroll';

function ListFileIcon({ name, mimeType }: { name: string; mimeType?: string | null }) {
  const kind = classifyPreview(name, mimeType);
  switch (kind) {
    case 'image':
      return <IconPhoto size={18} stroke={1.75} className="text-pink-400/90 shrink-0" />;
    case 'pdf':
      return <IconFileTypePdf size={18} stroke={1.75} className="text-rose-400/90 shrink-0" />;
    case 'video':
      return <IconMovie size={18} stroke={1.75} className="text-sky-400/90 shrink-0" />;
    case 'audio':
      return <IconFileMusic size={18} stroke={1.75} className="text-violet-400/90 shrink-0" />;
    case 'text': {
      const ext = getExtension(name);
      return ['ts', 'tsx', 'js', 'jsx', 'rs', 'json', 'py', 'html', 'css'].includes(ext) ? (
        <IconFileCode size={18} stroke={1.75} className="text-emerald-400/90 shrink-0" />
      ) : (
        <IconFileText size={18} stroke={1.75} className="text-ink-muted shrink-0" />
      );
    }
    default:
      return <IconFile size={18} stroke={1.75} className="text-ink-muted shrink-0" />;
  }
}

function formatRowDuration(secs?: number | null): string | null {
  if (secs == null || !Number.isFinite(secs) || secs <= 0) return null;
  const total = Math.round(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

interface FileListRowProps {
  item: FileItem;
  videoMeta?: VideoMeta;
  inTrash: boolean;
  start: number;
  selected: boolean;
  dragOver: boolean;
  canDrop: boolean;
  onRowClick: (item: FileItem, e: MouseEvent) => void;
  onRowAuxClick: (item: FileItem, e: MouseEvent) => void;
  onRowDoubleClick: (item: FileItem) => void;
  onRowContextMenu: (item: FileItem, e: MouseEvent) => void;
  onDragOverDir: (dirId: number) => void;
  onDragLeaveDir: () => void;
  onDropOnDir: (destId: number, e: DragEvent) => void;
  priority?: boolean;
}

const FileListRow = memo(function FileListRow({
  item,
  videoMeta,
  inTrash,
  start,
  selected,
  dragOver,
  canDrop,
  onRowClick,
  onRowAuxClick,
  onRowDoubleClick,
  onRowContextMenu,
  onDragOverDir,
  onDragLeaveDir,
  onDropOnDir,
}: FileListRowProps) {
  const [thumbErr, setThumbErr] = useState(false);
  const isDir = item.type === 'dir';
  const previewKind = isDir ? 'other' : classifyPreview(item.name, item.mime_type);
  const isImage = previewKind === 'image';
  const thumbKey = thumbUrl(item.id, isImage, inTrash);
  useEffect(() => {
    setThumbErr(false);
  }, [item.id, item.has_thumbnail, inTrash]);
  const showThumb =
    !isDir &&
    !thumbErr &&
    (item.has_thumbnail || isImage || previewKind === 'video');
  const quality = previewKind === 'video' ? classifyVideoQuality(videoMeta) : null;
  const dur = previewKind === 'video' ? formatRowDuration(videoMeta?.duration_secs) : null;
  return (
    <div
      draggable={!inTrash}
      onMouseEnter={
        previewKind === 'video'
          ? () => {
              preloadVideoPlayer();
              scheduleVideoPrewarm(item.id);
            }
          : previewKind === 'image'
            ? preloadImageViewer
            : undefined
      }
      onMouseLeave={
        previewKind === 'video'
          ? () => cancelVideoPrewarm(item.id)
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
              if (!e.dataTransfer.types.includes('application/x-orvian-file-id')) return;
              e.preventDefault();
              onDragOverDir(item.id);
            }
          : undefined
      }
      onDragLeave={
        isDir && !inTrash
          ? (e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                onDragLeaveDir();
              }
            }
          : undefined
      }
      onDrop={isDir && !inTrash ? (e) => onDropOnDir(item.id, e) : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onRowClick(item, e);
      }}
      onAuxClick={(e) => onRowAuxClick(item, e)}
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
        transform: `translate3d(0, ${start}px, 0)`,
        contain: 'layout style paint',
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
        <span className="w-7 h-7 flex items-center justify-center shrink-0">
          <IconFolderFilled
            size={20}
            style={{ color: item.color || 'var(--user-accent)' }}
            className="shrink-0"
          />
        </span>
      ) : showThumb ? (
        <span className="w-7 h-7 rounded-[6px] bg-tray overflow-hidden flex items-center justify-center shrink-0 border border-border-subtle">
          <img
            src={thumbKey}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={() => markThumbLoaded(thumbKey)}
            onError={() => setThumbErr(true)}
            className="w-full h-full object-cover"
          />
        </span>
      ) : (
        <span className="w-7 h-7 rounded-[6px] bg-tray/60 flex items-center justify-center shrink-0">
          <ListFileIcon name={item.name} mimeType={item.mime_type} />
        </span>
      )}
      <span className="flex-1 truncate font-medium">{item.name}</span>
      <span className="w-4 flex items-center justify-center shrink-0">
        {item.is_favorite && <IconStarFilled size={13} className="text-amber-400" />}
      </span>
      <span className="w-[76px] flex items-center justify-center shrink-0">
        {(quality || dur) && (
          <span className="w-full min-w-[76px] px-1.5 py-[1px] rounded-[5px] bg-tray border border-border-subtle text-[10px] font-medium tabular-data text-ink-secondary flex items-center justify-center gap-1 whitespace-nowrap">
            {quality && <span className="font-bold text-ink">{quality.toUpperCase()}</span>}
            {quality && dur && <span className="opacity-45">·</span>}
            {dur && <span>{dur}</span>}
          </span>
        )}
      </span>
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
  onOpenItem: (item: FileItem, options?: { newTab?: boolean }) => void;
  newTabEnabled?: boolean;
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
  newTabEnabled = false,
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
  const authChecked = useDriveStore((s) => s.authChecked);
  const videoMeta = useDriveStore((s) => s.videoMeta);
  const fetchVideoMetadata = useDriveStore((s) => s.fetchVideoMetadata);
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

  const virtualRows = virtualizer.getVirtualItems();
  const firstVisibleRow = virtualRows.length > 0 ? virtualRows[0].index : -1;
  const lastVisibleRow = virtualRows.length > 0 ? virtualRows[virtualRows.length - 1].index : -1;

  useEffect(() => {
    if (!onEndReached || !hasMore || loadingMore || error || items.length === 0) return;
    if (lastVisibleRow >= items.length - 8) {
      onEndReached();
    }
  }, [lastVisibleRow, items.length, hasMore, loadingMore, onEndReached, error]);

  useEffect(() => {
    if (inTrash || firstVisibleRow < 0 || lastVisibleRow < firstVisibleRow) return;
    const videoIds: number[] = [];
    for (let rowIdx = firstVisibleRow; rowIdx <= lastVisibleRow; rowIdx++) {
      const it = items[rowIdx];
      if (it && it.type !== 'dir' && (it.extension_type === 'video' || classifyPreview(it.name, it.mime_type) === 'video')) {
        videoIds.push(it.id);
      }
    }
    if (videoIds.length === 0) return;
    const timer = window.setTimeout(() => {
      void fetchVideoMetadata(videoIds);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [firstVisibleRow, lastVisibleRow, items, inTrash, fetchVideoMetadata]);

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
      if (newTabEnabled && item.type === 'dir' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        onOpenItem(item, { newTab: true });
        return;
      }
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
    [newTabEnabled, onOpenItem, selectOnly, selectRange, toggleSelect],
  );

  const handleRowAuxClick = useCallback(
    (item: FileItem, e: MouseEvent) => {
      if (e.button !== 1 || !newTabEnabled || item.type !== 'dir') return;
      e.preventDefault();
      e.stopPropagation();
      onOpenItem(item, { newTab: true });
    },
    [newTabEnabled, onOpenItem],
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
              {virtualRows.map((vRow) => {
                const item = items[vRow.index];
                if (!item) return null;
                return (
                  <FileListRow
                    key={item.id}
                    item={item}
                    videoMeta={videoMeta[item.id]}
                    inTrash={inTrash}
                    start={vRow.start}
                    selected={selectAllMode ? !excludedIds.has(item.id) : selectedIds.has(item.id)}
                    dragOver={dragOverId === item.id}
                    canDrop={Boolean(onDropMove)}
                    priority
                    onRowClick={handleRowClick}
                    onRowAuxClick={handleRowAuxClick}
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
