import { memo, useState, type MouseEvent } from 'react';
import {
  IconCheck,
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
import { classifyPreview, formatBytes, formatDate, getExtension } from '../lib/format';
import { thumbUrl, type Category } from '../lib/tauri';

export interface FileCardProps {
  id: number;
  name: string;
  kind: string;
  size: number;
  modifiedAt: number;
  hasThumbnail: boolean;
  isFavorite: boolean;
  color: string | null;
  categoryIds: number[];
  categories: Category[];
  aspect: string;
  showSize: boolean;
  showDate: boolean;
  showCategories: boolean;
  showExtension: boolean;
  selected: boolean;
  selectionActive?: boolean;
  focused: boolean;
  onClick: (id: number, e: MouseEvent) => void;
  onToggleSelect?: (id: number, e: MouseEvent) => void;
  onDoubleClick: (id: number) => void;
  onContextMenu: (id: number, e: MouseEvent) => void;
  onDropMove?: (destDirId: number, draggedId: number | null) => void;
  onHoverDir?: (dirId: number) => void;
}

function FileGlyph({ name }: { name: string }) {
  const kind = classifyPreview(name);
  switch (kind) {
    case 'image':
      return <IconPhoto size={30} stroke={1.5} className="text-ink-muted" />;
    case 'pdf':
      return <IconFileTypePdf size={30} stroke={1.5} className="text-rose-400/80" />;
    case 'video':
      return <IconMovie size={30} stroke={1.5} className="text-sky-400/80" />;
    case 'audio':
      return <IconFileMusic size={30} stroke={1.5} className="text-violet-400/80" />;
    case 'text': {
      const ext = getExtension(name);
      return ['ts', 'tsx', 'js', 'jsx', 'rs', 'json', 'py', 'html', 'css'].includes(ext) ? (
        <IconFileCode size={30} stroke={1.5} className="text-emerald-400/80" />
      ) : (
        <IconFileText size={30} stroke={1.5} className="text-ink-muted" />
      );
    }
    default:
      return <IconFile size={30} stroke={1.5} className="text-ink-muted" />;
  }
}

export const FileCard = memo(function FileCard({
  id,
  name,
  kind,
  size,
  modifiedAt,
  hasThumbnail,
  isFavorite,
  color,
  categoryIds,
  categories,
  aspect,
  showSize,
  showDate,
  showCategories,
  showExtension,
  selected,
  selectionActive = false,
  focused,
  onClick,
  onToggleSelect,
  onDoubleClick,
  onContextMenu,
  onDropMove,
  onHoverDir,
}: FileCardProps) {
  const [imgErr, setImgErr] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const isDir = kind === 'dir';
  const ext = !isDir ? getExtension(name) : '';
  const previewKind = !isDir ? classifyPreview(name) : 'other';
  const isImage = previewKind === 'image';
  const shouldAttemptThumb =
    !isDir && (hasThumbnail || isImage || previewKind === 'video' || previewKind === 'pdf');
  const resolvedCats =
    showCategories && categoryIds.length > 0
      ? categories.filter((c) => categoryIds.includes(c.id)).slice(0, 2)
      : [];

  return (
    <div
      role="gridcell"
      tabIndex={focused ? 0 : -1}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-orvian-file-id', String(id));
      }}
      onDragOver={
        isDir
          ? (e) => {
              e.preventDefault();
              setDragOver(true);
            }
          : undefined
      }
      onDragLeave={isDir ? () => setDragOver(false) : undefined}
      onDrop={
        isDir
          ? (e) => {
              e.preventDefault();
              setDragOver(false);
              const raw = e.dataTransfer.getData('application/x-orvian-file-id');
              const draggedId = raw ? Number(raw) : null;
              onDropMove?.(id, Number.isFinite(draggedId) ? draggedId : null);
            }
          : undefined
      }
      onClick={(e) => onClick(id, e)}
      onDoubleClick={() => onDoubleClick(id)}
      onMouseEnter={isDir && onHoverDir ? () => onHoverDir(id) : undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(id, e);
      }}
      className={`group gpu-layer rounded-[14px] bg-surface border p-2 flex flex-col gap-2 transition-[background-color,border-color,transform] duration-120 active:scale-[0.98] cursor-pointer outline-none ${
        dragOver
          ? 'border-[var(--user-accent)] bg-surface-active'
          : selected
            ? 'border-[var(--user-accent)] bg-surface-active'
            : focused
              ? 'border-border-strong bg-surface-hover'
              : 'border-border-subtle hover:border-border-default hover:bg-surface-hover'
      }`}
    >
      <div
        className={`relative w-full overflow-hidden rounded-[9px] bg-tray flex items-center justify-center ${
          aspect === '1:1'
            ? 'aspect-square'
            : aspect === '16:10'
              ? 'aspect-[16/10]'
              : 'aspect-[4/3]'
        }`}
      >
        {isDir ? (
          <IconFolderFilled
            size={48}
            style={{ color: color || 'var(--user-accent)' }}
            className="transition-transform duration-120 group-hover:scale-105"
          />
        ) : shouldAttemptThumb && !imgErr ? (
          <img
            src={thumbUrl(id, isImage)}
            alt={name}
            loading="lazy"
            decoding="async"
            onLoad={() => setImgLoaded(true)}
            onError={() => setImgErr(true)}
            className={`w-full h-full object-cover transition-opacity duration-150 ${
              imgLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : (
          <FileGlyph name={name} />
        )}

        {onToggleSelect && (
          <button
            type="button"
            aria-label={selected ? 'Désélectionner' : 'Sélectionner'}
            aria-pressed={selected}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(id, e);
            }}
            style={
              selected
                ? { backgroundColor: 'var(--user-accent)', borderColor: 'var(--user-accent)' }
                : undefined
            }
            className={`absolute top-2 left-2 z-10 w-5 h-5 rounded-[6px] border flex items-center justify-center transition-opacity cursor-pointer ${
              selected
                ? 'opacity-100 text-white shadow-sm'
                : selectionActive
                  ? 'opacity-85 bg-canvas/75 border-white/35 text-transparent hover:border-white'
                  : 'opacity-0 group-hover:opacity-100 bg-canvas/75 border-white/35 text-transparent hover:border-white'
            }`}
          >
            <IconCheck size={12} stroke={2.8} />
          </button>
        )}

        {isFavorite && (
          <span className="absolute top-2 right-2 flex items-center justify-center text-amber-400 drop-shadow-[0_1px_3px_rgba(0,0,0,0.65)] pointer-events-none">
            <IconStarFilled size={15} />
          </span>
        )}

        {showExtension && ext && (
          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-[5px] bg-canvas/85 text-[10px] font-semibold uppercase tracking-[0.04em] text-ink-secondary">
            {ext}
          </span>
        )}
      </div>

      <div className="px-0.5 min-w-0 text-center">
        <div className="text-[13px] font-medium text-ink truncate leading-snug" title={name}>
          {name}
        </div>
        {showSize && (
          <div
            aria-hidden={isDir ? true : undefined}
            className="mt-0.5 text-[11.5px] text-ink-muted tabular-data truncate text-center"
          >
            {!isDir ? formatBytes(size) : '\u00A0'}
          </div>
        )}
        {showDate && (
          <div
            aria-hidden={isDir ? true : undefined}
            className="mt-0.5 text-[11px] text-ink-muted tabular-data truncate text-center"
          >
            {!isDir ? formatDate(modifiedAt) : '\u00A0'}
          </div>
        )}
        {showCategories && (
          <div className="mt-1.5 min-h-[22px] flex flex-nowrap items-center justify-center gap-1 overflow-hidden">
            {resolvedCats.map((cat) => (
              <span
                key={cat.id}
                className="px-2 py-0.5 rounded-full text-[10.5px] font-medium truncate min-w-0"
                style={{
                  backgroundColor: cat.color ? `${cat.color}24` : 'var(--badge-neutral-bg)',
                  color: cat.color || 'var(--badge-neutral-ink)',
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
