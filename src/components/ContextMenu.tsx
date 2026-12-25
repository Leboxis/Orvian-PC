import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconFolderOpen,
  IconFolderSymlink,
  IconLoader2,
  IconPalette,
  IconPencil,
  IconPin,
  IconRestore,
  IconStar,
  IconStarFilled,
  IconSubtitlesAi,
  IconTag,
  IconTrash,
  IconTrashX,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import { classifyPreview } from '../lib/format';
import type { Category, FileItem } from '../lib/tauri';

interface ContextMenuProps {
  item: FileItem;
  position: { x: number; y: number };
  categories: Category[];
  isPinned: boolean;
  inTrash?: boolean;
  selectedCount?: number;
  subtitleStatus?: 'idle' | 'running' | 'ready';
  onClose: () => void;
  onOpenLocation?: () => void;
  onDownload: () => void;
  onPrepareSubtitles?: () => void;
  onRename: () => void;
  onMove?: () => void;
  onCopy?: () => void;
  onDuplicate: () => void;
  onChangeColor?: () => void;
  onToggleFavorite: () => void;
  onToggleCategory: (categoryId: number, assign: boolean) => void;
  onTogglePin: () => void;
  onRestore?: () => void;
  onPermanentDelete?: () => void;
  onTrash: () => void;
}

export function ContextMenu({
  item,
  position,
  categories,
  isPinned,
  inTrash = false,
  selectedCount = 1,
  subtitleStatus = 'idle',
  onClose,
  onOpenLocation,
  onDownload,
  onPrepareSubtitles,
  onRename,
  onMove,
  onCopy,
  onDuplicate,
  onChangeColor,
  onToggleFavorite,
  onToggleCategory,
  onTogglePin,
  onRestore,
  onPermanentDelete,
  onTrash,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [coords, setCoords] = useState(() => ({
    left: Math.max(8, Math.min(position.x, window.innerWidth - 232)),
    top: Math.max(8, Math.min(position.y, window.innerHeight - 360)),
  }));

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setCoords({
      left: Math.max(8, Math.min(position.x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(position.y, window.innerHeight - rect.height - 8)),
    });
  }, [position.x, position.y]);

  useEffect(() => {
    const close = () => onCloseRef.current();
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', close);
    };
  }, []);

  const itemCatIds = new Set(
    item.categories.map((c) => c.category_id ?? c.id).filter((x): x is number => typeof x === 'number'),
  );

  const btn =
    'w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[8px] text-[13px] text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors cursor-pointer text-left';

  return (
    <motion.div
      ref={menuRef}
      role="menu"
      initial={{ opacity: 0, scale: 0.95, y: -4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.8 }}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left: coords.left,
        top: coords.top,
      }}
      className="z-50 w-56 rounded-[12px] bg-surface border border-border-default p-1.5 shadow-2xl"
    >
      {!inTrash && onOpenLocation && item.parent_id != null && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            onOpenLocation();
            onClose();
          }}
        >
          <IconFolderOpen size={15} stroke={1.75} />
          Ouvrir l&apos;emplacement
        </button>
      )}
      <button
        type="button"
        className={btn}
        onClick={() => {
          onDownload();
          onClose();
        }}
      >
        <IconDownload size={15} stroke={1.75} />
        Télécharger
      </button>
      {!inTrash &&
        onPrepareSubtitles &&
        item.type !== 'dir' &&
        classifyPreview(item.name, item.mime_type) === 'video' && (
          <button
            type="button"
            disabled={subtitleStatus === 'running' || subtitleStatus === 'ready'}
            className={`${btn} disabled:opacity-60 disabled:cursor-default`}
            onClick={() => {
              onPrepareSubtitles();
              onClose();
            }}
          >
            {subtitleStatus === 'running' ? (
              <IconLoader2 size={15} stroke={1.75} className="animate-spin shrink-0" />
            ) : subtitleStatus === 'ready' ? (
              <IconCheck size={15} stroke={2} className="text-emerald-400 shrink-0" />
            ) : (
              <IconSubtitlesAi size={15} stroke={1.75} className="shrink-0" />
            )}
            <span className="truncate">
              {subtitleStatus === 'running'
                ? 'Sous-titres FR en cours…'
                : subtitleStatus === 'ready'
                  ? 'Sous-titres FR prêts'
                  : 'Préparer les sous-titres (FR)'}
            </span>
          </button>
        )}
      {!inTrash && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            onRename();
            onClose();
          }}
        >
          <IconPencil size={15} stroke={1.75} />
          Renommer
        </button>
      )}
      {!inTrash && onMove && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            onMove();
            onClose();
          }}
        >
          <IconFolderSymlink size={15} stroke={1.75} />
          {selectedCount > 1 ? `Déplacer (${selectedCount})` : 'Déplacer'}
        </button>
      )}
      {!inTrash && onCopy && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            onCopy();
            onClose();
          }}
        >
          <IconCopy size={15} stroke={1.75} />
          {selectedCount > 1 ? `Copier vers… (${selectedCount})` : 'Copier vers…'}
        </button>
      )}
      {!inTrash && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            onDuplicate();
            onClose();
          }}
        >
          <IconCopy size={15} stroke={1.75} />
          {selectedCount > 1 ? `Dupliquer (${selectedCount})` : 'Dupliquer'}
        </button>
      )}
      {!inTrash && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            onToggleFavorite();
            onClose();
          }}
        >
          {item.is_favorite ? (
            <IconStarFilled size={15} className="text-amber-400" />
          ) : (
            <IconStar size={15} stroke={1.75} />
          )}
          {item.is_favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
        </button>
      )}

      {item.type === 'dir' && !inTrash && onChangeColor && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            onChangeColor();
            onClose();
          }}
        >
          <IconPalette size={15} stroke={1.75} />
          <span className="flex-1">Couleur du dossier</span>
          <span
            className="w-3 h-3 rounded-full border border-border-default shrink-0"
            style={{ backgroundColor: item.color || 'var(--user-accent)' }}
          />
        </button>
      )}

      {item.type === 'dir' && !inTrash && (
        <button
          type="button"
          className={btn}
          onClick={() => {
            onTogglePin();
            onClose();
          }}
        >
          <IconPin size={15} stroke={1.75} />
          {isPinned ? 'Désépingler des Espaces' : 'Épingler dans Espaces'}
        </button>
      )}

      {!inTrash && categories.length > 0 && (
        <>
          <div className="my-1 h-px bg-border-subtle" />
          <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-ink-muted flex items-center gap-1.5">
            <IconTag size={12} stroke={1.75} />
            Catégories
          </div>
          <div className="max-h-28 overflow-y-auto">
            {categories.map((cat) => {
              const assigned = itemCatIds.has(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  className="w-full flex items-center justify-between px-2.5 py-1 rounded-[7px] text-[12.5px] text-ink-secondary hover:bg-surface-hover hover:text-ink cursor-pointer"
                  onClick={() => {
                    onToggleCategory(cat.id, !assigned);
                    onClose();
                  }}
                >
                  <span className="flex items-center gap-2 truncate">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: cat.color || '#9A9BA3' }}
                    />
                    <span className="truncate">{cat.name}</span>
                  </span>
                  {assigned && <IconCheck size={13} stroke={2} />}
                </button>
              );
            })}
          </div>
        </>
      )}

      <div className="my-1 h-px bg-border-subtle" />
      {inTrash ? (
        <>
          <button
            type="button"
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[8px] text-[13px] text-emerald-500 hover:bg-emerald-500/10 transition-colors cursor-pointer text-left"
            onClick={() => {
              onRestore?.();
              onClose();
            }}
          >
            <IconRestore size={15} stroke={1.75} />
            Restaurer
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[8px] text-[13px] text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer text-left"
            onClick={() => {
              onPermanentDelete?.();
              onClose();
            }}
          >
            <IconTrashX size={15} stroke={1.75} />
            Supprimer définitivement
          </button>
        </>
      ) : (
        <button
          type="button"
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[8px] text-[13px] text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer text-left"
          onClick={() => {
            onTrash();
            onClose();
          }}
        >
          <IconTrash size={15} stroke={1.75} />
          Mettre à la corbeille
        </button>
      )}
    </motion.div>
  );
}
