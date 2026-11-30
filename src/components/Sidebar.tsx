import {
  IconChevronRight,
  IconClock,
  IconFolderFilled,
  IconHome,
  IconHomeFilled,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconPlus,
  IconSettings,
  IconStar,
  IconStarFilled,
  IconTag,
  IconTrash,
  IconUpload,
  IconUsers,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import { formatBytes } from '../lib/format';
import { useDriveStore, type NavView } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';

interface SidebarProps {
  onNewFolder: () => void;
  onImport: () => void;
}

export function Sidebar({ onNewFolder, onImport }: SidebarProps) {
  const view = useDriveStore((s) => s.view);
  const profile = useDriveStore((s) => s.profile);
  const driveInfo = useDriveStore((s) => s.driveInfo);
  const openFolder = useDriveStore((s) => s.openFolder);
  const openSpecialView = useDriveStore((s) => s.openSpecialView);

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
    `w-full flex items-center gap-2.5 h-9 px-2.5 rounded-[10px] text-[13.5px] transition-colors duration-120 active:scale-[0.98] cursor-pointer ${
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
        case 'shared':
          return <IconUsers size={17} stroke={1.75} />;
        case 'categories':
          return <IconTag size={17} stroke={1.75} />;
        case 'trash':
          return <IconTrash size={17} stroke={1.75} />;
        default:
          return null;
      }
    };

    return (
      <button
        key={id}
        type="button"
        title={collapsed ? label : undefined}
        onClick={() => {
          if (id === 'drive') void openFolder(1, 'Mon Drive');
          else if (id !== 'search') void openSpecialView(id);
        }}
        className={navItemClass(active)}
      >
        <span className="shrink-0 flex items-center justify-center">{icon()}</span>
        {!collapsed && <span className="truncate">{label}</span>}
      </button>
    );
  };

  return (
    <motion.aside
      data-testid="orvian-sidebar"
      data-collapsed={collapsed ? 'true' : 'false'}
      animate={{ width: collapsed ? 64 : 232 }}
      transition={{ type: 'spring', stiffness: 360, damping: 34 }}
      className="h-full shrink-0 bg-sidebar border-r border-border-subtle flex flex-col justify-between px-2.5 py-3 overflow-hidden"
    >
      <div className="flex flex-col gap-4 min-h-0 overflow-y-auto">
        <div className="flex items-center justify-between px-1 h-8">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-6 h-6 rounded-[7px] shrink-0 flex items-center justify-center text-white text-[12px] font-bold"
              style={{ backgroundColor: 'var(--user-accent)' }}
            >
              O
            </div>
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

        <nav className="flex flex-col gap-0.5">
          {renderNav('drive', 'Mon Drive', view === 'drive')}
          {renderNav('recents', 'Récents', view === 'recents')}
        </nav>

        <div className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={onNewFolder}
            title={collapsed ? 'Nouveau dossier' : undefined}
            className={navItemClass(false)}
          >
            <IconPlus size={17} stroke={1.75} className="shrink-0" />
            {!collapsed && <span className="truncate">Nouveau dossier</span>}
          </button>
          <button
            type="button"
            onClick={onImport}
            title={collapsed ? 'Importer' : undefined}
            className={navItemClass(false)}
          >
            <IconUpload size={17} stroke={1.75} className="shrink-0" />
            {!collapsed && <span className="truncate">Importer</span>}
          </button>
          {renderNav('favorites', 'Favoris', view === 'favorites')}
          {renderNav('shared', 'Partagés', view === 'shared')}
          {renderNav('categories', 'Catégories', view === 'categories')}
          {renderNav('trash', 'Corbeille', view === 'trash')}
        </div>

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
                  onClick={() => void openFolder(sp.folder_id, sp.label)}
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

      <div className="flex flex-col gap-2.5 pt-3">
        {!collapsed && (
          <button
            type="button"
            onClick={() => setPersonalizeOpen(true)}
            className="w-full text-left rounded-[12px] bg-tray border border-border-subtle p-3 hover:border-border-default transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[12px] font-medium text-ink">kDrive 871043</span>
              <IconChevronRight size={14} stroke={1.75} className="text-ink-muted" />
            </div>
            <div className="h-1.5 w-full rounded-full bg-surface-active overflow-hidden mb-1.5">
              <div
                className="h-full rounded-full stripe-vivid-blue"
                style={{ width: `${usedPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-ink-secondary tabular-data">
              <span>{driveInfo ? formatBytes(driveInfo.used_size) : '—'}</span>
              <span>Cache {formatBytes(cacheStats.disk_bytes)}</span>
            </div>
          </button>
        )}

        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-full bg-surface-active border border-border-default flex items-center justify-center text-[11px] font-semibold text-ink shrink-0 overflow-hidden">
              {profile?.avatar ? (
                <img src={profile.avatar} alt="" className="w-full h-full object-cover" />
              ) : (
                (profile?.display_name || 'O').slice(0, 1).toUpperCase()
              )}
            </div>
            {!collapsed && (
              <span className="text-[13px] font-medium text-ink truncate">
                {profile?.display_name || 'Personnel'}
              </span>
            )}
          </div>
          {!collapsed && (
            <button
              type="button"
              onClick={() => setPersonalizeOpen(true)}
              className="h-7 px-2.5 rounded-[8px] bg-surface border border-border-default text-[12px] font-medium text-ink-secondary hover:text-ink hover:border-border-strong transition-colors flex items-center gap-1 cursor-pointer shrink-0"
            >
              <IconSettings size={13} stroke={1.75} />
              Personnaliser
            </button>
          )}
        </div>
      </div>
    </motion.aside>
  );
}
