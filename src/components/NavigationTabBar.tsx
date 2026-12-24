import { memo, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import {
  IconClock,
  IconCloud,
  IconFolderFilled,
  IconPlus,
  IconSearch,
  IconStar,
  IconTag,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import {
  navigationTabDescription,
  navigationTabTitle,
  type NavigationTab,
} from '../lib/navigationTabs';
import type { Category } from '../lib/tauri';

const TAB_MIME = 'application/x-orvian-tab-id';

interface NavigationTabBarProps {
  tabs: NavigationTab[];
  activeTabId: string;
  categories: Category[];
  showCloseButtons: boolean;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNewTab: () => void;
  onReorder: (sourceId: string, targetId: string) => void;
}

function TabIcon({ tab }: { tab: NavigationTab }) {
  const props = { size: 13, stroke: 1.8, className: 'shrink-0' };
  switch (tab.snapshot.view) {
    case 'recents':
      return <IconClock {...props} />;
    case 'favorites':
      return <IconStar {...props} />;
    case 'categories':
      return <IconTag {...props} />;
    case 'trash':
      return <IconTrash {...props} />;
    case 'search':
      return <IconSearch {...props} />;
    case 'storage':
      return <IconCloud {...props} />;
    default:
      return <IconFolderFilled {...props} />;
  }
}

export const NavigationTabBar = memo(function NavigationTabBar({
  tabs,
  activeTabId,
  categories,
  showCloseButtons,
  onActivate,
  onClose,
  onNewTab,
  onReorder,
}: NavigationTabBarProps) {
  const handleDragStart = (event: DragEvent<HTMLDivElement>, id: string) => {
    event.dataTransfer.setData(TAB_MIME, id);
    event.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(TAB_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>, targetId: string) => {
    const sourceId = event.dataTransfer.getData(TAB_MIME);
    if (!sourceId) return;
    event.preventDefault();
    onReorder(sourceId, targetId);
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex == null) return;
    event.preventDefault();
    const next = tabs[nextIndex];
    onActivate(next.id);
    document.querySelector<HTMLButtonElement>(`[data-tab-id="${next.id}"]`)?.focus();
  };

  const handleAuxClick = (event: MouseEvent<HTMLButtonElement>, id: string) => {
    if (event.button !== 1) return;
    event.preventDefault();
    onClose(id);
  };

  return (
    <div
      data-testid="navigation-tab-bar"
      className="h-10 shrink-0 px-3 flex items-center gap-1.5 border-b border-border-subtle bg-canvas select-none"
    >
      <div
        role="tablist"
        aria-label="Onglets de navigation"
        className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden"
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeTabId;
          const title = navigationTabTitle(tab.snapshot, categories);
          const description = navigationTabDescription(tab.snapshot, categories);
          return (
            <div
              key={tab.id}
              draggable
              onDragStart={(event) => handleDragStart(event, tab.id)}
              onDragOver={handleDragOver}
              onDrop={(event) => handleDrop(event, tab.id)}
              className={`group flex h-7 w-32 shrink-0 items-center rounded-[9px] border transition-colors ${
                active
                  ? 'bg-surface border-border-default text-ink'
                  : 'bg-tray/60 border-border-subtle text-ink-secondary hover:bg-surface-hover hover:text-ink'
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={title}
                title={description}
                data-tab-id={tab.id}
                tabIndex={active ? 0 : -1}
                onClick={() => onActivate(tab.id)}
                onAuxClick={(event) => handleAuxClick(event, tab.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                className={`flex h-full min-w-0 flex-1 items-center gap-1.5 ${
                  showCloseButtons ? 'pl-2.5 pr-1' : 'px-2.5'
                } text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--user-accent)] cursor-pointer`}
              >
                <TabIcon tab={tab} />
                <span className="truncate text-[11.5px] font-medium">{title}</span>
              </button>
              {showCloseButtons && (
                <button
                  type="button"
                  aria-label={`Fermer l'onglet ${title}`}
                  title={tabs.length === 1 ? 'Le dernier onglet reste ouvert' : `Fermer ${title}`}
                  disabled={tabs.length === 1}
                  onClick={() => onClose(tab.id)}
                  className={`mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-ink-muted hover:bg-surface-active hover:text-ink hover:opacity-100 disabled:opacity-0 disabled:pointer-events-none cursor-pointer transition-opacity ${
                    active ? 'opacity-60' : 'opacity-0 group-hover:opacity-60 group-focus-within:opacity-60'
                  }`}
                >
                  <IconX size={12} stroke={1.8} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        aria-label="Nouvel onglet"
        title="Nouvel onglet (Ctrl+T)"
        onClick={onNewTab}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors cursor-pointer"
      >
        <IconPlus size={15} stroke={1.8} />
      </button>
    </div>
  );
});
