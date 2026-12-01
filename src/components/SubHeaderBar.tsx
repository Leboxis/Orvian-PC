import { Menu } from '@base-ui/react/menu';
import {
  IconArrowsShuffle,
  IconArrowsSort,
  IconCheck,
  IconChevronDown,
  IconTrashX,
} from '@tabler/icons-react';
import { useDriveStore, type SortField } from '../stores/driveStore';

interface SubHeaderBarProps {
  onEmptyTrash?: () => void;
}

const SORT_OPTIONS: { field: SortField; label: string }[] = [
  { field: 'default', label: 'Par défaut' },
  { field: 'added_at', label: "Date d'ajout" },
  { field: 'last_modified_at', label: 'Modifié' },
  { field: 'name', label: 'Nom' },
  { field: 'size', label: 'Taille' },
  { field: 'type', label: 'Type' },
];

export function SubHeaderBar({ onEmptyTrash }: SubHeaderBarProps) {
  const view = useDriveStore((s) => s.view);
  const activeCategoryId = useDriveStore((s) => s.activeCategoryId);
  const sortBy = useDriveStore((s) => s.sortBy);
  const sortDir = useDriveStore((s) => s.sortDir);
  const setSort = useDriveStore((s) => s.setSort);
  const itemsCount = useDriveStore((s) => s.items.length);
  const trashCount = useDriveStore((s) => s.trashCount);
  const selectedCount = useDriveStore((s) => s.selectedIds.size);
  const pickingRandom = useDriveStore((s) => s.pickingRandom);
  const openRandomMedia = useDriveStore((s) => s.openRandomMedia);

  if (view === 'categories' && activeCategoryId == null) {
    return null;
  }

  const currentLabel = SORT_OPTIONS.find((o) => o.field === sortBy)?.label ?? 'Par défaut';

  return (
    <div className="px-6 pt-3 pb-2 flex items-center gap-3 shrink-0">
      <Menu.Root>
        <Menu.Trigger className="h-7 px-2.5 rounded-[8px] bg-surface border border-border-subtle hover:border-border-default text-[12px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1.5 transition-colors cursor-pointer">
          <IconArrowsSort size={13} stroke={1.75} />
          <span>{currentLabel}</span>
          {sortBy !== 'default' && (
            <span className="text-ink-muted">{sortDir === 'desc' ? '↓' : '↑'}</span>
          )}
          <IconChevronDown size={13} stroke={1.75} className="text-ink-muted" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={6} align="start">
            <Menu.Popup className="z-40 min-w-40 rounded-[12px] bg-surface border border-border-default p-1 shadow-xl">
              {SORT_OPTIONS.map((opt) => (
                <Menu.Item
                  key={opt.field}
                  onClick={() => void setSort(opt.field)}
                  className="flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[13px] text-ink-secondary hover:bg-surface-hover hover:text-ink cursor-pointer outline-none"
                >
                  <span>{opt.label}</span>
                  {sortBy === opt.field && <IconCheck size={14} stroke={1.75} className="text-ink" />}
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>

      <button
        type="button"
        aria-label="Ouvrir un média aléatoire"
        title="Ouvrir un média aléatoire dans ce dossier"
        disabled={pickingRandom}
        onClick={() => void openRandomMedia()}
        className="w-7 h-7 rounded-[8px] bg-surface border border-border-subtle hover:border-border-default text-ink-secondary hover:text-ink flex items-center justify-center transition-colors active:scale-[0.94] disabled:opacity-50 cursor-pointer shrink-0"
      >
        <IconArrowsShuffle
          size={14}
          stroke={1.75}
          className={pickingRandom ? 'animate-pulse' : ''}
        />
      </button>

      <div className="h-px flex-1 bg-border-subtle" />

      {view === 'trash' && onEmptyTrash && (itemsCount > 0 || trashCount > 0) && (
        <button
          type="button"
          onClick={onEmptyTrash}
          className="h-7 px-2.5 rounded-[8px] bg-rose-500/10 border border-rose-500/25 hover:bg-rose-500/20 text-[12px] font-medium text-rose-500 flex items-center gap-1.5 transition-colors active:scale-[0.96] cursor-pointer shrink-0"
        >
          <IconTrashX size={13.5} stroke={1.75} />
          <span>Vider la corbeille</span>
        </button>
      )}

      <div className="text-[11.5px] text-ink-muted tabular-data">
        {selectedCount > 0 ? `${selectedCount} sélectionné(s) · ` : ''}
        {itemsCount} élément{itemsCount > 1 ? 's' : ''}
      </div>
    </div>
  );
}
