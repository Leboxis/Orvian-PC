import {
  memo,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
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
const TAB_WIDTH = 128;
const DRAG_THRESHOLD = 6;
const TAB_SPRING = { type: 'spring', stiffness: 460, damping: 34, mass: 0.8 } as const;
const TAB_EXIT = { duration: 0.16, ease: [0.4, 0, 1, 1] } as const;

interface PointerDragState {
  id: string;
  pointerId: number;
  startX: number;
  active: boolean;
}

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
  const reducedMotion = useReducedMotion();
  const tablistRef = useRef<HTMLDivElement>(null);
  const prevCountRef = useRef(tabs.length);
  const dragRef = useRef<PointerDragState | null>(null);
  const suppressClickRef = useRef(false);
  const suppressResetTimerRef = useRef<number | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (suppressResetTimerRef.current != null) {
        window.clearTimeout(suppressResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const added = tabs.length > prevCountRef.current;
    prevCountRef.current = tabs.length;
    if (!added || !tablistRef.current) return;
    tablistRef.current.scrollTo({
      left: tablistRef.current.scrollWidth,
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
  }, [tabs.length, reducedMotion]);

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

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
    if (event.button !== 0 || tabs.length < 2) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-tab-close="true"]')) return;
    if (suppressResetTimerRef.current != null) {
      window.clearTimeout(suppressResetTimerRef.current);
      suppressResetTimerRef.current = null;
    }
    suppressClickRef.current = false;
    dragRef.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      active: false,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (Math.abs(event.clientX - drag.startX) < DRAG_THRESHOLD) return;
      drag.active = true;
      suppressClickRef.current = true;
      setDraggingId(drag.id);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    const container = tablistRef.current;
    if (!container) return;
    const nodes = Array.from(container.querySelectorAll<HTMLElement>('[data-tab-wrapper-id]'));
    for (const node of nodes) {
      const targetId = node.dataset.tabWrapperId;
      if (!targetId || targetId === drag.id) continue;
      const rect = node.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      const sourceIndex = tabs.findIndex((tab) => tab.id === drag.id);
      const targetIndex = tabs.findIndex((tab) => tab.id === targetId);
      if (sourceIndex < 0 || targetIndex < 0) continue;
      if (
        (sourceIndex < targetIndex && event.clientX > midX) ||
        (sourceIndex > targetIndex && event.clientX < midX)
      ) {
        onReorder(drag.id, targetId);
        break;
      }
    }
  };

  const finishPointerDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.active) {
      try {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
      setDraggingId(null);
      if (event.type === 'pointercancel') {
        suppressClickRef.current = false;
      } else {
        if (suppressResetTimerRef.current != null) {
          window.clearTimeout(suppressResetTimerRef.current);
        }
        suppressResetTimerRef.current = window.setTimeout(() => {
          suppressResetTimerRef.current = null;
          suppressClickRef.current = false;
        }, 0);
      }
    }
    dragRef.current = null;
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
        ref={tablistRef}
        role="tablist"
        aria-label="Onglets de navigation"
        className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden py-0.5 px-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <AnimatePresence initial={false}>
          {tabs.map((tab, index) => {
            const active = tab.id === activeTabId;
            const dragging = tab.id === draggingId;
            const title = navigationTabTitle(tab.snapshot, categories);
            const description = navigationTabDescription(tab.snapshot, categories);
            return (
              <motion.div
                key={tab.id}
                data-tab-wrapper-id={tab.id}
                layout={reducedMotion ? false : 'position'}
                initial={reducedMotion ? false : { width: 0, opacity: 0, scale: 0.94 }}
                animate={{
                  width: TAB_WIDTH,
                  opacity: 1,
                  scale: dragging ? 1.03 : 1,
                }}
                exit={
                  reducedMotion
                    ? { opacity: 0, transition: { duration: 0.01 } }
                    : { width: 0, opacity: 0, scale: 0.94, transition: TAB_EXIT }
                }
                transition={reducedMotion ? { duration: 0 } : TAB_SPRING}
                onPointerDown={(event) => handlePointerDown(event, tab.id)}
                onPointerMove={handlePointerMove}
                onPointerUp={finishPointerDrag}
                onPointerCancel={finishPointerDrag}
                onDragStart={(event) => handleDragStart(event as unknown as DragEvent<HTMLDivElement>, tab.id)}
                onDragOver={handleDragOver}
                onDrop={(event) => handleDrop(event, tab.id)}
                className={`group flex h-7 shrink-0 items-center overflow-hidden rounded-[9px] border transition-colors touch-none ${
                  dragging
                    ? 'z-10 bg-surface border-border-default text-ink shadow-md cursor-grabbing'
                    : active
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
                  onClick={() => {
                    if (suppressClickRef.current) {
                      suppressClickRef.current = false;
                      return;
                    }
                    onActivate(tab.id);
                  }}
                  onAuxClick={(event) => handleAuxClick(event, tab.id)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                  className={`flex h-full min-w-0 flex-1 items-center gap-1.5 ${
                    showCloseButtons ? 'pl-2.5 pr-1' : 'px-2.5'
                  } text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--user-accent)] ${
                    dragging ? 'cursor-grabbing' : 'cursor-pointer'
                  }`}
                >
                  <TabIcon tab={tab} />
                  <span className="truncate text-[11.5px] font-medium">{title}</span>
                </button>
                {showCloseButtons && (
                  <button
                    type="button"
                    data-tab-close="true"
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
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
      <motion.button
        type="button"
        layout={reducedMotion ? false : 'position'}
        transition={reducedMotion ? { duration: 0 } : TAB_SPRING}
        aria-label="Nouvel onglet"
        title="Nouvel onglet (Ctrl+T)"
        onClick={onNewTab}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors cursor-pointer"
      >
        <IconPlus size={15} stroke={1.8} />
      </motion.button>
    </div>
  );
});
