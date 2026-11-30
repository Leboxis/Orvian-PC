import { useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { IconFile, IconFolderFilled, IconStarFilled } from '@tabler/icons-react';
import { formatBytes, formatDate } from '../lib/format';
import type { FileItem } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { SmoothScroll } from './SmoothScroll';

interface FileListProps {
  items: FileItem[];
  scrollKey?: string;
  onOpenItem: (item: FileItem) => void;
  onContextMenu: (item: FileItem, pos: { x: number; y: number }) => void;
  onEndReached?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
}

export function FileList({
  items,
  scrollKey,
  onOpenItem,
  onContextMenu,
  onEndReached,
  hasMore = false,
  loadingMore = false,
}: FileListProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const selectedIds = useDriveStore((s) => s.selectedIds);
  const selectOnly = useDriveStore((s) => s.selectOnly);
  const toggleSelect = useDriveStore((s) => s.toggleSelect);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 44,
    overscan: 6,
  });

  const handleScroll = () => {
    if (!onEndReached || !hasMore || loadingMore) return;
    const el = parentRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 320) {
      onEndReached();
    }
  };

  return (
    <SmoothScroll scrollRef={parentRef} scrollKey={scrollKey}>
      <div
        ref={parentRef}
        onScroll={handleScroll}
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
            const selected = selectedIds.has(item.id);
            const isDir = item.type === 'dir';
            return (
              <div
                key={item.id}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey) {
                    toggleSelect(item.id);
                    return;
                  }
                  selectOnly(item.id);
                  onOpenItem(item);
                }}
                onContextMenu={(e) => {
                e.preventDefault();
                if (!selected) selectOnly(item.id);
                onContextMenu(item, { x: e.clientX, y: e.clientY });
              }}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: '44px',
                transform: `translateY(${vRow.start}px)`,
              }}
              className={`flex items-center gap-3 px-3 rounded-[10px] border-b border-border-subtle text-[13.5px] cursor-pointer transition-colors duration-100 ${
                selected ? 'bg-surface-active text-ink' : 'hover:bg-surface-hover text-ink'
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
        })}
        </div>
      </div>
    </SmoothScroll>
  );
}
