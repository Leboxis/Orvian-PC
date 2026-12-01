import { useEffect } from 'react';
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconFolderSymlink,
  IconPalette,
  IconPencil,
  IconPin,
  IconRestore,
  IconStar,
  IconStarFilled,
  IconTag,
  IconTrash,
  IconTrashX,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import type { Category, FileItem } from '../lib/tauri';

interface ContextMenuProps {
  item: FileItem;
  position: { x: number; y: number };
  categories: Category[];
  isPinned: boolean;
  inTrash?: boolean;
  selectedCount?: number;
  onClose: () => void;
  onDownload: () => void;
  onRename: () => void;
  onMove?: () => void;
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
  onClose,
  onDownload,
  onRename,
  onMove,
  onDuplicate,
  onChangeColor,
  onToggleFavorite,
  onToggleCategory,
  onTogglePin,
  onRestore,
  onPermanentDelete,
  onTrash,
}: ContextMenuProps) {
  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const itemCatIds = new Set(
    item.categories.map((c) => c.category_id ?? c.id).filter((x): x is number => typeof x === 'number'),
  );

  const btn =
    'w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[8px] text-[13px] text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors cursor-pointer text-left';

  return (
    <motion.div
      role="menu"
      initial={{ opacity: 0, scale: 0.95, y: -4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.8 }}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left: Math.min(position.x, window.innerWidth - 230),
        top: Math.min(position.y, window.innerHeight - 340),
      }}
      className="z-50 w-56 rounded-[12px] bg-surface border border-border-default p-1.5 shadow-2xl"
    >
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

      {item.type === 'dir' && (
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

      {categories.length > 0 && (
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
