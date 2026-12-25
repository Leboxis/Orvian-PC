import { memo, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import {
  IconFile,
  IconFileCode,
  IconFileMusic,
  IconFileText,
  IconFileTypePdf,
  IconFolderFilled,
  IconMovie,
  IconPhoto,
  IconStarFilled,
} from '@tabler/icons-react';
import { classifyPreview, formatBytes, getExtension } from '../lib/format';
import { markThumbLoaded, thumbWasLoaded } from '../lib/thumbState';
import { thumbUrl, type Category, type VideoMeta } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';

export interface FileCardProps {
  id: number;
  name: string;
  kind: string;
  size: number;
  hasThumbnail: boolean;
  isFavorite: boolean;
  color: string | null;
  categoryIds: number[];
  categories?: Category[];
  categoryMap?: Map<number, Category>;
  videoMeta?: VideoMeta;
  inTrash?: boolean;
  variant?: 'grid' | 'mosaic';
  aspect: string;
  showSize: boolean;
  showCategories: boolean;
  showExtension: boolean;
  priority?: boolean;
  selected: boolean;
  focused: boolean;
  onClick: (id: number, e: MouseEvent) => void;
  onAuxClick?: (id: number, e: MouseEvent) => void;
  onDoubleClick: (id: number) => void;
  onContextMenu: (id: number, e: MouseEvent) => void;
  onDropMove?: (destDirId: number, draggedId: number | null) => void;
  onHoverDir?: (dirId: number) => void;
  onHoverMedia?: (kind: 'video' | 'image', id: number) => void;
  onLeaveMedia?: (kind: 'video' | 'image', id: number) => void;
}

function FileGlyph({ name }: { name: string }) {
  const kind = classifyPreview(name);
  switch (kind) {
    case 'image':
      return <IconPhoto size={36} stroke={1.5} className="text-ink-muted" />;
    case 'pdf':
      return <IconFileTypePdf size={36} stroke={1.5} className="text-rose-400/80" />;
    case 'video':
      return <IconMovie size={36} stroke={1.5} className="text-sky-400/80" />;
    case 'audio':
      return <IconFileMusic size={36} stroke={1.5} className="text-violet-400/80" />;
    case 'text': {
      const ext = getExtension(name);
      return ['ts', 'tsx', 'js', 'jsx', 'rs', 'json', 'py', 'html', 'css'].includes(ext) ? (
        <IconFileCode size={36} stroke={1.5} className="text-emerald-400/80" />
      ) : (
        <IconFileText size={36} stroke={1.5} className="text-ink-muted" />
      );
    }
    default:
      return <IconFile size={36} stroke={1.5} className="text-ink-muted" />;
  }
}

function formatVideoDuration(secs?: number | null): string | null {
  if (secs == null || !Number.isFinite(secs) || secs <= 0) return null;
  const total = Math.round(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function videoQualityLabel(meta?: VideoMeta): '4K' | 'HD' | null {
  if (!meta?.width || !meta?.height) return null;
  const longSide = Math.max(meta.width, meta.height);
  const shortSide = Math.min(meta.width, meta.height);
  if (longSide >= 3840 || shortSide >= 2160) return '4K';
  if (longSide >= 1280 || shortSide >= 720) return 'HD';
  return null;
}

export const FileCard = memo(function FileCard({
  id,
  name,
  kind,
  size,
  hasThumbnail,
  isFavorite,
  color,
  categoryIds,
  categories,
  categoryMap,
  videoMeta,
  inTrash = false,
  variant = 'grid',
  aspect,
  showSize,
  showCategories,
  showExtension,
  selected,
  focused,
  onClick,
  onAuxClick,
  onDoubleClick,
  onContextMenu,
  onDropMove,
  onHoverDir,
  onHoverMedia,
  onLeaveMedia,
}: FileCardProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const isDir = kind === 'dir';
  const ext = !isDir ? getExtension(name) : '';
  const previewKind = !isDir ? classifyPreview(name) : 'other';
  const isImage = previewKind === 'image';
  const thumbKey = thumbUrl(id, isImage, inTrash);
  const [imgErr, setImgErr] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(() => thumbWasLoaded(thumbKey));
  const [dragOver, setDragOver] = useState(false);
  const mosaic = variant === 'mosaic';

  useLayoutEffect(() => {
    setImgErr(false);
    const el = imgRef.current;
    const alreadyLoaded = thumbWasLoaded(thumbKey) || Boolean(el && el.complete && el.naturalWidth > 0);
    setImgLoaded(alreadyLoaded);
  }, [id, hasThumbnail, inTrash, thumbKey]);
  const shouldAttemptThumb =
    !isDir && (hasThumbnail || isImage || previewKind === 'video' || previewKind === 'pdf');
  const resolvedCats: Category[] = [];
  if (showCategories && categoryIds.length > 0) {
    if (categoryMap) {
      for (const cid of categoryIds) {
        const cat = categoryMap.get(cid);
        if (cat) {
          resolvedCats.push(cat);
          if (resolvedCats.length >= 2) break;
        }
      }
    } else if (categories) {
      for (const cat of categories) {
        if (categoryIds.includes(cat.id)) {
          resolvedCats.push(cat);
          if (resolvedCats.length >= 2) break;
        }
      }
    }
  }
  const videoQuality = videoQualityLabel(videoMeta);
  const videoDuration = formatVideoDuration(videoMeta?.duration_secs);
  const hasVideoMeta = previewKind === 'video' && Boolean(videoQuality || videoDuration);

  return (
    <div
      role="gridcell"
      tabIndex={focused ? 0 : -1}
      draggable={!inTrash}
      onDragStart={
        !inTrash
          ? (e) => {
              e.dataTransfer.setData('application/x-orvian-file-id', String(id));
            }
          : undefined
      }
      onDragOver={
        isDir && !inTrash
          ? (e) => {
              if (!e.dataTransfer.types.includes('application/x-orvian-file-id')) return;
              e.preventDefault();
              setDragOver(true);
            }
          : undefined
      }
      onDragLeave={
        isDir && !inTrash
          ? (e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node)) return;
              setDragOver(false);
            }
          : undefined
      }
      onDrop={
        isDir && !inTrash
          ? (e) => {
              const raw = e.dataTransfer.getData('application/x-orvian-file-id');
              setDragOver(false);
              if (!raw) return;
              e.preventDefault();
              const draggedId = Number(raw);
              if (!Number.isFinite(draggedId)) return;
              onDropMove?.(id, draggedId);
            }
          : undefined
      }
      onClick={(e) => onClick(id, e)}
      onAuxClick={(e) => onAuxClick?.(id, e)}
      onDoubleClick={() => onDoubleClick(id)}
      onMouseEnter={
        isDir && onHoverDir
          ? () => onHoverDir(id)
          : previewKind === 'video' || previewKind === 'image'
            ? () => onHoverMedia?.(previewKind, id)
            : undefined
      }
      onMouseLeave={
        previewKind === 'video' || previewKind === 'image'
          ? () => onLeaveMedia?.(previewKind, id)
          : undefined
      }
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(id, e);
      }}
      className={`group overflow-hidden ${
        mosaic ? 'relative h-full min-h-0 rounded-[16px]' : 'rounded-[14px]'
      } bg-surface border flex flex-col transition-[background-color,border-color,transform] duration-120 active:scale-[0.98] cursor-pointer outline-none ${
        dragOver
          ? 'border-[var(--user-accent)] bg-surface-active'
          : selected
            ? 'border-[var(--user-accent)] bg-surface-active'
            : focused
              ? `${mosaic ? 'ring-2 ring-[var(--user-accent)]' : ''} border-border-strong bg-surface-hover`
              : 'border-border-subtle hover:border-border-default hover:bg-surface-hover'
      }`}
    >
      <div
        className={
          mosaic
            ? 'absolute inset-0 w-full h-full overflow-hidden flex items-center justify-center bg-tray'
            : `relative w-full overflow-hidden flex items-center justify-center ${
                aspect === '1:1'
                  ? 'aspect-square'
                  : aspect === '16:10'
                    ? 'aspect-[16/10]'
                    : 'aspect-[4/3]'
              }`
        }
      >
        {isDir ? (
          <IconFolderFilled
            size={58}
            style={{ color: color || 'var(--user-accent)' }}
            className="transition-transform duration-120 group-hover:scale-105"
          />
        ) : shouldAttemptThumb && !imgErr ? (
          <>
            {!imgLoaded && (
              <span className="opacity-55 pointer-events-none">
                <FileGlyph name={name} />
              </span>
            )}
            <img
              ref={imgRef}
              src={thumbKey}
              alt={name}
              loading="lazy"
              decoding="async"
              onLoad={(e) => {
                markThumbLoaded(thumbKey);
                setImgLoaded(true);
                if (previewKind === 'video') {
                  const { naturalWidth, naturalHeight } = e.currentTarget;
                  if (naturalWidth > 0 && naturalHeight > 0) {
                    useDriveStore
                      .getState()
                      .recordVideoOrientation(id, naturalWidth, naturalHeight);
                  }
                }
              }}
              onError={() => setImgErr(true)}
              className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 ${
                imgLoaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
          </>
        ) : (
          <FileGlyph name={name} />
        )}

        {isFavorite && (
          <span className="absolute top-2 right-2 flex items-center justify-center rounded-full bg-black/55 p-0.5 text-amber-400 pointer-events-none">
            <IconStarFilled size={14} />
          </span>
        )}

        {showExtension && ext && (
          <span
            className={`absolute px-1.5 py-0.5 rounded-[5px] text-[10px] font-semibold uppercase tracking-[0.04em] ${
              mosaic
                ? 'top-1.5 left-1.5 bg-black/65 text-white/85'
                : 'bottom-1.5 left-1.5 bg-canvas/85 text-ink-secondary'
            }`}
          >
            {ext}
          </span>
        )}

        {hasVideoMeta && (
          <span
            className={`pointer-events-none absolute px-1.5 py-[1px] rounded-[5px] bg-black/80 text-[10px] font-medium tabular-data text-white/95 flex items-center gap-1 leading-tight ${
              mosaic
                ? `${isFavorite ? 'top-9' : 'top-1.5'} right-1.5`
                : 'bottom-1.5 right-1.5'
            }`}
          >
            {videoQuality && (
              <span className="text-[9px] font-bold tracking-[0.03em] text-white/85">
                {videoQuality}
              </span>
            )}
            {videoQuality && videoDuration && <span className="opacity-45">·</span>}
            {videoDuration && <span>{videoDuration}</span>}
          </span>
        )}
      </div>

      <div
        className={
          mosaic
            ? 'mosaic-metadata absolute inset-x-0 bottom-0 z-10 min-w-0 bg-gradient-to-t from-black/85 via-black/60 to-transparent px-3 pb-2 pt-4 text-left'
            : 'px-1.5 pt-1 pb-1.5 min-w-0 text-center'
        }
      >
        <div
          className={`text-[12px] font-medium truncate leading-tight ${
            mosaic ? 'text-white' : 'text-ink'
          }`}
          title={name}
          style={{ textShadow: mosaic ? '0 1px 3px rgba(0,0,0,0.95)' : undefined }}
        >
          {name}
        </div>
        {showSize && (
          <div
            aria-hidden={isDir ? true : undefined}
            className={`mt-0.5 text-[10.5px] leading-tight tabular-data truncate ${
              mosaic ? 'text-white/85 text-left' : 'text-ink-muted text-center'
            }`}
          >
            {!isDir ? formatBytes(size) : '\u00A0'}
          </div>
        )}
        {showCategories && (
          <div
            className={`mt-0.5 min-h-[12px] flex flex-nowrap items-center gap-1 overflow-hidden ${
              mosaic ? 'justify-start' : 'justify-center'
            }`}
          >
            {resolvedCats.map((cat) => (
              <span
                key={cat.id}
                className={`px-1.5 py-[1px] rounded-full text-[8px] leading-[10px] font-medium truncate min-w-0 ${
                  mosaic ? 'text-white' : ''
                }`}
                style={{
                  backgroundColor: mosaic
                    ? 'rgba(0,0,0,0.65)'
                    : cat.color
                      ? `${cat.color}24`
                      : 'var(--badge-neutral-bg)',
                  color: mosaic ? undefined : cat.color || 'var(--badge-neutral-ink)',
                  border: mosaic
                    ? `1px solid ${cat.color || 'rgba(255,255,255,0.35)'}`
                    : undefined,
                }}
              >
                {cat.name}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
