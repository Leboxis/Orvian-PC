import { memo, useMemo } from 'react';
import { Menu } from '@base-ui/react/menu';
import {
  IconCheck,
  IconCopy,
  IconFolderSymlink,
  IconMinus,
  IconRestore,
  IconSelectAll,
  IconStar,
  IconStarFilled,
  IconTag,
  IconTrash,
  IconTrashX,
  IconX,
} from '@tabler/icons-react';
import { AnimatePresence, motion } from 'motion/react';
import type { Category, FileItem } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';

interface BulkActionBarProps {
  visibleItems: FileItem[];
  categories: Category[];
  inTrash: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onMove: () => void;
  onCopy?: () => void;
  onDuplicate: () => void;
  onToggleCategory: (categoryId: number, assign: boolean) => void;
  onToggleFavorite: (favorite: boolean) => void;
  onTrash: () => void;
  onRestore: () => void;
  onPermanentDelete: () => void;
}

export const BulkActionBar = memo(function BulkActionBar(props: BulkActionBarProps) {
  const hasBulk = useDriveStore((s) => s.selectedIds.size >= 2 || s.selectAllMode);
  return (
    <AnimatePresence>
      {hasBulk && <BulkActionBarContent key="bulk-bar" {...props} />}
    </AnimatePresence>
  );
});

function BulkActionBarContent({
  visibleItems,
  categories,
  inTrash,
  onSelectAll,
  onClear,
  onMove,
  onCopy,
  onDuplicate,
  onToggleCategory,
  onToggleFavorite,
  onTrash,
  onRestore,
  onPermanentDelete,
}: BulkActionBarProps) {
  const selectedIds = useDriveStore((s) => s.selectedIds);
  const selectAllMode = useDriveStore((s) => s.selectAllMode);
  const excludedIds = useDriveStore((s) => s.excludedIds);
  const resolvingSelection = useDriveStore((s) => s.resolvingSelection);
  const view = useDriveStore((s) => s.view);
  const hasMore = useDriveStore((s) => s.hasMore);
  const totalCount = useDriveStore((s) => s.totalCount);
  const totalCountComplete = useDriveStore((s) => s.totalCountComplete);
  const filteredTotalCount = useDriveStore((s) => s.filteredTotalCount);
  const fileTypeFilter = useDriveStore((s) => s.fileTypeFilter);
  const videoOrientationFilter = useDriveStore((s) => s.videoOrientationFilter);
  const videoQualityFilter = useDriveStore((s) => s.videoQualityFilter);
  const localFilter = useDriveStore((s) => s.localFilter);
  const allItems = useDriveStore((s) => s.items);
  const selectedItems = useMemo(
    () =>
      selectAllMode
        ? visibleItems.filter((i) => !excludedIds.has(i.id))
        : allItems.filter((i) => selectedIds.has(i.id)),
    [allItems, excludedIds, selectAllMode, selectedIds, visibleItems],
  );
  const anyClientFilter =
    fileTypeFilter !== 'all' ||
    videoOrientationFilter !== 'all' ||
    videoQualityFilter !== 'all' ||
    (view !== 'search' && localFilter.trim().length > 0);
  const totalCountEffective =
    view === 'recents'
      ? visibleItems.length
      : anyClientFilter
        ? (filteredTotalCount ?? visibleItems.length)
        : totalCount != null
          ? Math.max(totalCount, visibleItems.length)
          : visibleItems.length;
  const isApprox =
    view !== 'recents' &&
    hasMore &&
    (!totalCountComplete || (anyClientFilter && filteredTotalCount == null));
  const count = selectAllMode
    ? Math.max(0, totalCountEffective - excludedIds.size)
    : selectedItems.length;
  const allFavorites = selectedItems.length > 0 && selectedItems.every((i) => i.is_favorite);
  const showSelectAllBtn =
    (selectAllMode && excludedIds.size > 0) ||
    (!selectAllMode && (count < totalCountEffective || (view !== 'recents' && hasMore)));

  if (count < 2 && !selectAllMode) return null;

  const categoryCoverage = (catId: number): 'all' | 'some' | 'none' => {
    let hits = 0;
    for (const item of selectedItems) {
      if (item.categories.some((c) => (c.category_id ?? c.id) === catId)) {
        hits += 1;
      }
    }
    if (hits === 0) return 'none';
    if (hits === selectedItems.length) return 'all';
    return 'some';
  };

  const iconBtn =
    'h-8 px-2.5 rounded-full flex items-center gap-1.5 text-[12.5px] font-medium text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors active:scale-[0.96] disabled:opacity-50 cursor-pointer';

  return (
    <motion.div
      role="toolbar"
      aria-label="Actions sur la sélection"
      initial={{ opacity: 0, y: 16, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12, scale: 0.96 }}
      transition={{ type: 'spring', stiffness: 460, damping: 34 }}
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-surface/95 backdrop-blur-md border border-border-default shadow-2xl"
    >
          <span className="pl-2 pr-1 text-[12.5px] font-semibold text-ink tabular-data whitespace-nowrap">
            {resolvingSelection
              ? 'Préparation…'
              : `${count}${selectAllMode && isApprox ? '+' : ''} sélectionnés`}
          </span>

          {showSelectAllBtn && (
            <button
              type="button"
              aria-label="Tout sélectionner"
              title="Tout sélectionner (Ctrl+A)"
              disabled={resolvingSelection}
              onClick={onSelectAll}
              className="w-8 h-8 rounded-full flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors disabled:opacity-50 cursor-pointer"
            >
              <IconSelectAll size={15} stroke={1.75} />
            </button>
          )}

          <div className="h-4 w-px bg-border-subtle mx-1" />

          {!inTrash && categories.length > 0 && (
            <Menu.Root>
              <Menu.Trigger className={iconBtn}>
                <IconTag size={15} stroke={1.75} />
                <span>Catégories</span>
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner side="top" sideOffset={10} align="center">
                  <Menu.Popup className="z-50 min-w-48 max-h-60 overflow-y-auto rounded-[12px] bg-surface border border-border-default p-1.5 shadow-2xl">
                    {categories.map((cat) => {
                      const cov = categoryCoverage(cat.id);
                      const assign = cov !== 'all';
                      return (
                        <Menu.Item
                          key={cat.id}
                          onClick={() => onToggleCategory(cat.id, assign)}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] text-[13px] text-ink-secondary hover:bg-surface-hover hover:text-ink cursor-pointer outline-none"
                        >
                          <span className="flex items-center gap-2 truncate">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: cat.color || '#9A9BA3' }}
                            />
                            <span className="truncate">{cat.name}</span>
                          </span>
                          {cov === 'all' ? (
                            <IconCheck size={14} stroke={2} className="text-ink shrink-0" />
                          ) : cov === 'some' ? (
                            <IconMinus size={14} stroke={2} className="text-ink-muted shrink-0" />
                          ) : null}
                        </Menu.Item>
                      );
                    })}
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          )}

          {!inTrash && (
            <>
              <button
                type="button"
                disabled={resolvingSelection}
                onClick={onMove}
                className={iconBtn}
                title="Déplacer la sélection"
              >
                <IconFolderSymlink size={15} stroke={1.75} />
                <span>Déplacer</span>
              </button>
              {onCopy && (
                <button
                  type="button"
                  disabled={resolvingSelection}
                  onClick={onCopy}
                  className={iconBtn}
                  title="Copier vers un dossier"
                >
                  <IconCopy size={15} stroke={1.75} />
                  <span>Copier</span>
                </button>
              )}
              <button
                type="button"
                disabled={resolvingSelection}
                onClick={onDuplicate}
                className={iconBtn}
                title="Dupliquer la sélection"
              >
                <IconCopy size={15} stroke={1.75} />
                <span>Dupliquer</span>
              </button>
              <button
                type="button"
                disabled={resolvingSelection}
                onClick={() => onToggleFavorite(!allFavorites)}
                className={iconBtn}
                title={allFavorites ? 'Retirer des favoris' : 'Ajouter aux favoris'}
              >
                {allFavorites ? (
                  <IconStarFilled size={15} className="text-amber-400" />
                ) : (
                  <IconStar size={15} stroke={1.75} />
                )}
                <span>{allFavorites ? 'Retirer favoris' : 'Favoris'}</span>
              </button>
            </>
          )}

          {inTrash ? (
            <>
              <button
                type="button"
                disabled={resolvingSelection}
                onClick={onRestore}
                className="h-8 px-2.5 rounded-full flex items-center gap-1.5 text-[12.5px] font-medium text-emerald-500 hover:bg-emerald-500/12 transition-colors active:scale-[0.96] disabled:opacity-50 cursor-pointer"
              >
                <IconRestore size={15} stroke={1.75} />
                <span>Restaurer</span>
              </button>
              <button
                type="button"
                disabled={resolvingSelection}
                onClick={onPermanentDelete}
                className="h-8 px-2.5 rounded-full flex items-center gap-1.5 text-[12.5px] font-medium text-rose-500 hover:bg-rose-500/12 transition-colors active:scale-[0.96] disabled:opacity-50 cursor-pointer"
              >
                <IconTrashX size={15} stroke={1.75} />
                <span>Supprimer</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={resolvingSelection}
              onClick={onTrash}
              className="h-8 px-2.5 rounded-full flex items-center gap-1.5 text-[12.5px] font-medium text-rose-400 hover:bg-rose-500/12 transition-colors active:scale-[0.96] disabled:opacity-50 cursor-pointer"
            >
              <IconTrash size={15} stroke={1.75} />
              <span>Supprimer</span>
            </button>
          )}

          <div className="h-4 w-px bg-border-subtle mx-0.5" />

          <button
            type="button"
            aria-label="Annuler la sélection"
            title="Annuler la sélection (Échap)"
            onClick={onClear}
            className="w-8 h-8 rounded-full flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
          >
            <IconX size={15} stroke={1.75} />
          </button>
    </motion.div>
  );
}
