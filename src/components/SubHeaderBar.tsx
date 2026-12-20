import { memo } from 'react';
import { Menu } from '@base-ui/react/menu';
import {
  IconApps,
  IconArrowsShuffle,
  IconArrowsSort,
  IconCheck,
  IconChevronDown,
  IconFile,
  IconFilter,
  IconFilterOff,
  IconFolder,
  IconMovie,
  IconPhoto,
  IconRectangle,
  IconRectangleVertical,
  IconSquare,
  IconTrashX,
} from '@tabler/icons-react';
import {
  useDriveStore,
  type FileTypeFilter,
  type SortField,
  type VideoOrientationFilter,
  type VideoQualityFilter,
} from '../stores/driveStore';

interface SubHeaderBarProps {
  onEmptyTrash?: () => void;
  visibleCount?: number;
}

const SORT_OPTIONS: { field: SortField; label: string }[] = [
  { field: 'default', label: 'Par défaut' },
  { field: 'added_at', label: "Date d'ajout" },
  { field: 'last_modified_at', label: 'Modifié' },
  { field: 'name', label: 'Nom' },
  { field: 'size', label: 'Taille' },
  { field: 'type', label: 'Type' },
];

const TYPE_OPTIONS: { value: FileTypeFilter; title: string; icon: typeof IconApps }[] = [
  { value: 'all', title: 'Tous les types', icon: IconApps },
  { value: 'video', title: 'Vidéos uniquement', icon: IconMovie },
  { value: 'image', title: 'Images uniquement', icon: IconPhoto },
  { value: 'dir', title: 'Dossiers uniquement', icon: IconFolder },
  { value: 'other', title: 'Autres fichiers', icon: IconFile },
];

const ORIENTATION_OPTIONS: {
  value: Exclude<VideoOrientationFilter, 'all'>;
  title: string;
  icon: typeof IconRectangle;
}[] = [
  { value: 'landscape', title: 'Vidéos paysage', icon: IconRectangle },
  { value: 'portrait', title: 'Vidéos verticales', icon: IconRectangleVertical },
  { value: 'square', title: 'Vidéos carrées', icon: IconSquare },
];

const QUALITY_OPTIONS: {
  value: Exclude<VideoQualityFilter, 'all'>;
  label: string;
  title: string;
}[] = [
  { value: 'hd', label: 'HD', title: 'Vidéos HD (720p / 1080p)' },
  { value: '4k', label: '4K', title: 'Vidéos 4K (2160p+)' },
];

export const SubHeaderBar = memo(function SubHeaderBar({
  onEmptyTrash,
  visibleCount,
}: SubHeaderBarProps) {
  const view = useDriveStore((s) => s.view);
  const activeCategoryId = useDriveStore((s) => s.activeCategoryId);
  const activeCategoryIds = useDriveStore((s) => s.activeCategoryIds);
  const sortBy = useDriveStore((s) => s.sortBy);
  const sortDir = useDriveStore((s) => s.sortDir);
  const setSort = useDriveStore((s) => s.setSort);
  const fileTypeFilter = useDriveStore((s) => s.fileTypeFilter);
  const videoOrientationFilter = useDriveStore((s) => s.videoOrientationFilter);
  const videoQualityFilter = useDriveStore((s) => s.videoQualityFilter);
  const setFileTypeFilter = useDriveStore((s) => s.setFileTypeFilter);
  const setVideoOrientationFilter = useDriveStore((s) => s.setVideoOrientationFilter);
  const setVideoQualityFilter = useDriveStore((s) => s.setVideoQualityFilter);
  const resetFilters = useDriveStore((s) => s.resetFilters);
  const itemsCount = useDriveStore((s) => s.items.length);
  const trashCount = useDriveStore((s) => s.trashCount);
  const hasMore = useDriveStore((s) => s.hasMore);
  const totalCount = useDriveStore((s) => s.totalCount);
  const totalCountComplete = useDriveStore((s) => s.totalCountComplete);
  const filteredTotalCount = useDriveStore((s) => s.filteredTotalCount);
  const localFilter = useDriveStore((s) => s.localFilter);
  const selectedIdsSize = useDriveStore((s) => s.selectedIds.size);
  const selectAllMode = useDriveStore((s) => s.selectAllMode);
  const excludedCount = useDriveStore((s) => s.excludedIds.size);
  const pickingRandom = useDriveStore((s) => s.pickingRandom);
  const openRandomMedia = useDriveStore((s) => s.openRandomMedia);

  if (view === 'categories' && activeCategoryId == null) {
    return null;
  }

  const currentLabel = SORT_OPTIONS.find((o) => o.field === sortBy)?.label ?? 'Par défaut';
  const filterActive =
    fileTypeFilter !== 'all' || videoOrientationFilter !== 'all' || videoQualityFilter !== 'all';
  const anyClientFilter = filterActive || (view !== 'search' && localFilter.trim().length > 0);
  const ActiveTypeIcon = TYPE_OPTIONS.find((o) => o.value === fileTypeFilter)?.icon ?? IconFilter;
  const ActiveOrientIcon = ORIENTATION_OPTIONS.find(
    (o) => o.value === videoOrientationFilter,
  )?.icon;

  const isRecents = view === 'recents';
  const loadedVisible = visibleCount ?? itemsCount;
  const knownTotal = !isRecents && totalCount != null ? Math.max(totalCount, itemsCount) : itemsCount;
  const displayTotal = anyClientFilter
    ? (filteredTotalCount ?? loadedVisible)
    : !isRecents
      ? knownTotal
      : loadedVisible;
  const isApprox =
    !isRecents &&
    hasMore &&
    (!totalCountComplete || (anyClientFilter && filteredTotalCount == null));
  const selectedCount = selectAllMode
    ? Math.max(0, displayTotal - excludedCount)
    : selectedIdsSize;
  const countLabel =
    anyClientFilter && !isRecents && totalCount != null && filteredTotalCount != null && filteredTotalCount !== knownTotal
      ? `${displayTotal} / ${knownTotal} élément${knownTotal > 1 ? 's' : ''}`
      : `${displayTotal}${isApprox ? '+' : ''} élément${displayTotal > 1 ? 's' : ''}`;

  const isPartialLocalSort =
    hasMore &&
    sortBy !== 'default' &&
    ((view === 'search' && sortBy !== 'last_modified_at') ||
      (view === 'categories' && activeCategoryIds.length > 1) ||
      view === 'recents');

  return (
    <div className="px-6 pt-3 pb-2 flex items-center gap-2 shrink-0">
      <Menu.Root>
        <Menu.Trigger
          title={
            isPartialLocalSort
              ? 'Tri appliqué sur les éléments chargés (liste partielle)'
              : undefined
          }
          className="h-7 px-2.5 rounded-[8px] bg-surface border border-border-subtle hover:border-border-default text-[12px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <IconArrowsSort size={13} stroke={1.75} />
          <span>{currentLabel}</span>
          {sortBy !== 'default' && (
            <span className="text-ink-muted">{sortDir === 'desc' ? '↓' : '↑'}</span>
          )}
          {isPartialLocalSort && (
            <span className="text-[10px] font-semibold text-amber-400" aria-label="tri partiel">
              *
            </span>
          )}
          <IconChevronDown size={13} stroke={1.75} className="text-ink-muted" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={6} align="start">
            <Menu.Popup className="z-40 min-w-40 rounded-[12px] bg-surface border border-border-default p-1 shadow-[var(--shadow-popover)]">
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

      {/* Filter dropdown matching Sort button style, icon-only choices */}
      <Menu.Root>
        <Menu.Trigger
          aria-label="Filtrer les fichiers"
          title="Filtrer par type et orientation vidéo"
          style={
            filterActive
              ? {
                  backgroundColor: 'color-mix(in srgb, var(--user-accent) 14%, var(--bg-surface))',
                  borderColor: 'color-mix(in srgb, var(--user-accent) 42%, transparent)',
                  color: 'var(--user-accent)',
                }
              : undefined
          }
          className={`h-7 px-2.5 rounded-[8px] border text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
            filterActive
              ? ''
              : 'bg-surface border-border-subtle hover:border-border-default text-ink-secondary hover:text-ink'
          }`}
        >
          <IconFilter size={13} stroke={1.75} />
          {fileTypeFilter !== 'all' && <ActiveTypeIcon size={13} stroke={1.75} />}
          {ActiveOrientIcon && <ActiveOrientIcon size={13} stroke={1.75} />}
          {videoQualityFilter !== 'all' && (
            <span className="text-[10.5px] font-bold tracking-[0.03em] leading-none">
              {videoQualityFilter.toUpperCase()}
            </span>
          )}
          <IconChevronDown size={13} stroke={1.75} className={filterActive ? 'opacity-75' : 'text-ink-muted'} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={6} align="start">
            <Menu.Popup className="z-40 rounded-[12px] bg-surface border border-border-default p-2 shadow-[var(--shadow-popover)] flex flex-col gap-2">
              <div className="flex items-center gap-1" role="group" aria-label="Type de fichier">
                {TYPE_OPTIONS.map(({ value, title, icon: Icon }) => {
                  const active = fileTypeFilter === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-label={title}
                      aria-pressed={active}
                      title={title}
                      onClick={() => void setFileTypeFilter(value)}
                      style={
                        active
                          ? {
                              backgroundColor:
                                'color-mix(in srgb, var(--user-accent) 16%, transparent)',
                              borderColor:
                                'color-mix(in srgb, var(--user-accent) 45%, transparent)',
                              color: 'var(--user-accent)',
                            }
                          : undefined
                      }
                      className={`w-8 h-8 rounded-[8px] border flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer ${
                        active
                          ? ''
                          : 'bg-tray border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default'
                      }`}
                    >
                      <Icon size={16} stroke={1.75} />
                    </button>
                  );
                })}
              </div>

              <div className="h-px bg-border-subtle" />

              <div className="flex items-center justify-center gap-1" role="group" aria-label="Orientation vidéo">
                {ORIENTATION_OPTIONS.map(({ value, title, icon: Icon }) => {
                  const active = videoOrientationFilter === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-label={title}
                      aria-pressed={active}
                      title={title}
                      onClick={() =>
                        void setVideoOrientationFilter(active ? 'all' : value)
                      }
                      style={
                        active
                          ? {
                              backgroundColor:
                                'color-mix(in srgb, var(--user-accent) 16%, transparent)',
                              borderColor:
                                'color-mix(in srgb, var(--user-accent) 45%, transparent)',
                              color: 'var(--user-accent)',
                            }
                          : undefined
                      }
                      className={`w-8 h-8 rounded-[8px] border flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer ${
                        active
                          ? ''
                          : 'bg-tray border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default'
                      }`}
                    >
                      <Icon size={16} stroke={1.75} />
                    </button>
                  );
                })}
              </div>

              <div className="h-px bg-border-subtle" />

              <div className="flex items-center justify-center gap-1" role="group" aria-label="Qualité vidéo">
                {QUALITY_OPTIONS.map(({ value, label, title }) => {
                  const active = videoQualityFilter === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      aria-label={title}
                      aria-pressed={active}
                      title={title}
                      onClick={() => void setVideoQualityFilter(active ? 'all' : value)}
                      style={
                        active
                          ? {
                              backgroundColor:
                                'color-mix(in srgb, var(--user-accent) 16%, transparent)',
                              borderColor:
                                'color-mix(in srgb, var(--user-accent) 45%, transparent)',
                              color: 'var(--user-accent)',
                            }
                          : undefined
                      }
                      className={`h-8 px-3 rounded-[8px] border text-[11.5px] font-bold tracking-[0.04em] flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer ${
                        active
                          ? ''
                          : 'bg-tray border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {filterActive && (
                <>
                  <div className="h-px bg-border-subtle" />
                  <button
                    type="button"
                    aria-label="Réinitialiser les filtres"
                    title="Réinitialiser les filtres"
                    onClick={() => void resetFilters()}
                    className="w-full h-7 px-2.5 rounded-[8px] bg-tray hover:bg-surface-hover border border-border-subtle hover:border-border-default text-[12px] font-medium text-ink-secondary hover:text-ink flex items-center justify-center gap-1.5 transition-colors duration-120 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border-strong cursor-pointer"
                  >
                    <IconFilterOff size={13.5} stroke={1.75} />
                    <span>Tout effacer</span>
                  </button>
                </>
              )}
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
        {selectedCount > 0 ? `${selectedCount}${selectAllMode && isApprox ? '+' : ''} sélectionné(s) · ` : ''}
        {countLabel}
      </div>
    </div>
  );
});
