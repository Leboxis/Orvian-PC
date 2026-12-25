import { memo } from 'react';
import {
  IconClock,
  IconCloud,
  IconFolderFilled,
  IconHome,
  IconHomeFilled,
  IconLayout,
  IconLayoutGrid,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconList,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconStar,
  IconStarFilled,
  IconTag,
  IconTrash,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import { formatBytes } from '../lib/format';
import orvianLogo from '../assets/orvian-logo.png';
import { useDriveStore, type NavView } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import { ThemeToggle } from './ThemeToggle';

interface SidebarProps {
  onNewFolder: () => void;
}

export const Sidebar = memo(function Sidebar({ onNewFolder }: SidebarProps) {
  const view = useDriveStore((s) => s.view);
  const rootFolder = useDriveStore((s) => s.rootFolder);
  const profile = useDriveStore((s) => s.profile);
  const driveInfo = useDriveStore((s) => s.driveInfo);
  const loading = useDriveStore((s) => s.loading);
  const viewMode = useDriveStore((s) => s.viewMode);
  const trashCount = useDriveStore((s) => s.trashCount);
  const openFolder = useDriveStore((s) => s.openFolder);
  const openSpecialView = useDriveStore((s) => s.openSpecialView);
  const openStorageView = useDriveStore((s) => s.openStorageView);
  const setViewMode = useDriveStore((s) => s.setViewMode);
  const refreshCurrent = useDriveStore((s) => s.refreshCurrent);

  const collapsed = usePrefsStore((s) => s.sidebarCollapsed);
  const setCollapsed = usePrefsStore((s) => s.setSidebarCollapsed);
  const pinnedSpaces = usePrefsStore((s) => s.pinnedSpaces);
  const cacheStats = usePrefsStore((s) => s.cacheStats);
  const setPersonalizeOpen = usePrefsStore((s) => s.setPersonalizeOpen);

  const usedPct =
    driveInfo && driveInfo.size > 0
      ? Math.min(100, Math.round((driveInfo.used_size / driveInfo.size) * 100))
      : 0;

  const navItemClass = (active: boolean) =>
    `w-full flex items-center h-9 rounded-[10px] text-[13.5px] transition-colors duration-120 active:scale-[0.98] cursor-pointer ${
      collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5'
    } ${
      active
        ? 'bg-surface-active text-ink font-medium'
        : 'text-ink-secondary hover:bg-surface-hover hover:text-ink font-normal'
    }`;

  const renderNav = (id: NavView, label: string, active: boolean) => {
    const icon = () => {
      switch (id) {
        case 'drive':
          return active ? <IconHomeFilled size={17} /> : <IconHome size={17} stroke={1.75} />;
        case 'recents':
          return <IconClock size={17} stroke={1.75} />;
        case 'favorites':
          return active ? <IconStarFilled size={17} /> : <IconStar size={17} stroke={1.75} />;
        case 'categories':
          return <IconTag size={17} stroke={1.75} />;
        case 'trash':
          return <IconTrash size={17} stroke={1.75} />;
        default:
          return null;
      }
    };

    const showTrashBadge = id === 'trash' && trashCount > 0;

    return (
      <button
        key={id}
        type="button"
        title={collapsed ? (showTrashBadge ? `${label} (${trashCount})` : label) : undefined}
        onClick={() => {
          if (id === 'drive') void openFolder(rootFolder.id, rootFolder.name);
          else if (id === 'storage') openStorageView();
          else if (id !== 'search') void openSpecialView(id);
        }}
        className={`${navItemClass(active)} relative`}
      >
        <span className="shrink-0 flex items-center justify-center relative">
          {icon()}
          {collapsed && showTrashBadge && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-rose-500"
            />
          )}
        </span>
        {!collapsed && <span className="truncate flex-1 text-left">{label}</span>}
        {!collapsed && showTrashBadge && (
          <span
            data-testid="trash-count-badge"
            className="px-1.5 py-0.5 rounded-full bg-surface-active text-[10.5px] font-semibold text-ink-secondary tabular-data shrink-0"
          >
            {trashCount > 999 ? '999+' : trashCount}
          </span>
        )}
      </button>
    );
  };

  return (
    <aside
      data-testid="orvian-sidebar"
      data-collapsed={collapsed ? 'true' : 'false'}
      style={{ width: collapsed ? 64 : 232 }}
      className="h-full shrink-0 bg-sidebar border-r border-border-subtle flex flex-col justify-between px-2.5 py-3 overflow-hidden transition-[width] duration-150 ease-out"
    >
      <div className="flex flex-col gap-4 min-h-0 overflow-y-auto">
        <div
          data-tauri-drag-region
          className={
            collapsed
              ? 'flex flex-col items-center gap-2 py-0.5'
              : 'flex items-center justify-between px-1 h-8'
          }
        >
          <div data-tauri-drag-region className="flex items-center gap-2.5 min-w-0">
            <img
              src={orvianLogo}
              alt="Orvian"
              draggable={false}
              className="w-6 h-6 shrink-0 object-contain select-none"
            />
            {!collapsed && (
              <div className="min-w-0">
                <div className="text-[14px] font-semibold tracking-[-0.02em] text-ink truncate">
                  Orvian
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            aria-label={collapsed ? 'Déplier la barre latérale' : 'Réduire la barre latérale'}
            onClick={() => setCollapsed(!collapsed)}
            className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
          >
            {collapsed ? (
              <IconLayoutSidebarLeftExpand size={16} stroke={1.75} />
            ) : (
              <IconLayoutSidebarLeftCollapse size={16} stroke={1.75} />
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={onNewFolder}
          title={collapsed ? 'Nouveau dossier' : undefined}
          className={`w-full flex items-center h-9 rounded-[10px] text-[13px] font-medium bg-surface hover:bg-surface-hover border border-border-subtle hover:border-border-default text-ink transition-colors duration-120 active:scale-[0.98] cursor-pointer ${
            collapsed ? 'justify-center px-0' : 'gap-2 px-2.5'
          }`}
        >
          <IconPlus size={16} stroke={2} className="shrink-0 text-[var(--user-accent)]" />
          {!collapsed && <span className="truncate">Nouveau dossier</span>}
        </button>

        <nav className="flex flex-col gap-0.5">
          {renderNav('drive', 'Mon Drive', view === 'drive')}
          {renderNav('recents', 'Récents', view === 'recents')}
          {renderNav('favorites', 'Favoris', view === 'favorites')}
          {renderNav('categories', 'Catégories', view === 'categories')}
          {renderNav('trash', 'Corbeille', view === 'trash')}
        </nav>

        {pinnedSpaces.length > 0 && (
          <div className="flex flex-col gap-1 pt-1">
            {!collapsed && (
              <div className="px-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                Espaces
              </div>
            )}
            <div className="flex flex-col gap-0.5">
              {pinnedSpaces.map((sp) => (
                <button
                  key={sp.folder_id}
                  type="button"
                  title={collapsed ? sp.label : undefined}
                  onClick={() => void openFolder(sp.folder_id, sp.label, false, true)}
                  className={navItemClass(false)}
                >
                  <IconFolderFilled size={17} style={{ color: sp.color }} className="shrink-0" />
                  {!collapsed && <span className="truncate">{sp.label}</span>}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 pt-3 border-t border-border-subtle">
        {!collapsed && (
          <div className="flex items-center justify-between gap-1.5 px-0.5">
            <div className="relative flex items-center p-0.5 rounded-[10px] bg-tray border border-border-subtle">
              {(
                [
                  { mode: 'grid', label: 'Vue grille', icon: IconLayout },
                  { mode: 'mosaic', label: 'Vue mosaïque', icon: IconLayoutGrid },
                  { mode: 'list', label: 'Vue liste', icon: IconList },
                ] as const
              ).map(({ mode, label, icon: Icon }) => {
                const active = viewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-label={label}
                    aria-pressed={active}
                    title={label}
                    onClick={() => setViewMode(mode)}
                    className={`relative z-10 w-7 h-7 flex items-center justify-center rounded-[8px] transition-colors cursor-pointer ${
                      active ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="view-mode-pill"
                        transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                        className="absolute inset-0 rounded-[8px] bg-surface-active -z-10"
                      />
                    )}
                    <Icon size={15} stroke={1.75} />
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <ThemeToggle />
              <button
                type="button"
                aria-label="Actualiser"
                onClick={() => void refreshCurrent()}
                className="w-8 h-8 rounded-[10px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink hover:border-border-default transition-colors cursor-pointer"
              >
                <IconRefresh size={15} stroke={1.75} className={loading ? 'animate-spin' : ''} />
              </button>
            </div>
          </div>
        )}

        {collapsed ? (
          <button
            type="button"
            onClick={() => openStorageView()}
            aria-label="Stockage"
            title="Stockage"
            className={`w-full h-9 rounded-[10px] flex items-center justify-center transition-colors active:scale-[0.96] cursor-pointer ${
              view === 'storage'
                ? 'bg-surface-active text-ink'
                : 'text-ink-secondary hover:bg-surface-hover hover:text-ink'
            }`}
          >
            <IconCloud size={17} stroke={1.75} />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => openStorageView()}
            aria-label="Ouvrir l'analyse du stockage"
            className={`w-full text-left rounded-[12px] bg-tray border px-3 py-2.5 select-none transition-colors active:scale-[0.985] cursor-pointer ${
              view === 'storage'
                ? 'border-[var(--user-accent)]/60 bg-surface-active/60'
                : 'border-border-subtle hover:border-border-default hover:bg-surface-hover/50'
            }`}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink tracking-[-0.01em]">
                <IconCloud size={14} stroke={1.75} className="text-ink-secondary shrink-0" />
                Stockage
              </span>
              <span className="text-[11px] font-semibold text-ink-secondary tabular-data">
                {driveInfo ? `${usedPct}%` : '—'}
              </span>
            </div>
            <div className="h-[5px] w-full rounded-full bg-surface-active overflow-hidden mb-2">
              <div
                className="h-full rounded-full transition-[width] duration-300 ease-out"
                style={{ width: `${usedPct}%`, backgroundColor: 'var(--user-accent)' }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] tabular-data">
              <span className="text-ink-secondary font-medium truncate">
                {driveInfo
                  ? `${formatBytes(driveInfo.used_size)} / ${formatBytes(driveInfo.size)}`
                  : '—'}
              </span>
              <span className="text-ink-muted shrink-0">
                Cache {formatBytes(cacheStats.disk_bytes)}
              </span>
            </div>
          </button>
        )}

        <button
          type="button"
          onClick={() => setPersonalizeOpen(true)}
          aria-label="Personnaliser"
          title="Personnaliser"
          className={`w-full flex items-center gap-2.5 rounded-[10px] hover:bg-surface-hover transition-colors active:scale-[0.98] cursor-pointer group ${
            collapsed ? 'justify-center p-1' : 'justify-between p-1.5'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="w-8 h-8 rounded-full bg-surface-active border border-border-subtle flex items-center justify-center text-[11px] font-semibold text-ink shrink-0 overflow-hidden">
              {profile?.avatar ? (
                <img src={profile.avatar} alt="" className="w-full h-full object-cover" />
              ) : (
                (profile?.display_name || 'O').slice(0, 1).toUpperCase()
              )}
            </div>
            {!collapsed && (
              <div className="flex flex-col min-w-0 text-left">
                <span className="text-[13px] font-medium text-ink truncate leading-tight">
                  {profile?.display_name || 'Personnel'}
                </span>
                <span className="text-[11px] text-ink-muted truncate leading-tight tabular-data mt-0.5">
                  {driveInfo ? `kDrive · ${driveInfo.id}` : 'kDrive'}
                </span>
              </div>
            )}
          </div>
          {!collapsed && (
            <span className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-muted group-hover:text-ink group-hover:bg-surface-active/70 transition-colors shrink-0">
              <IconSettings size={15} stroke={1.75} />
            </span>
          )}
        </button>
      </div>
    </aside>
  );
});
