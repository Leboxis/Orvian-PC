import { useState } from 'react';
import { IconChevronRight, IconDots, IconFolder, IconHome, IconStar } from '@tabler/icons-react';
import { AnimatePresence, motion } from 'motion/react';
import { FAVORITES_ROOT_CRUMB_ID, type BreadcrumbNode } from '../stores/driveStore';

interface BreadcrumbProps {
  items: BreadcrumbNode[];
  onNavigate: (index: number) => void;
}

/**
 * ReactFrame-style pill breadcrumb with automatic middle ellipsis,
 * preserving Orvian's discreet toggle button and spring expand/collapse animation.
 */
export function Breadcrumb({ items, onNavigate }: BreadcrumbProps) {
  const [open, setOpen] = useState(false);
  const current = items[items.length - 1];

  const canExpand = items.length > 1;
  const shouldEllipsize = items.length > 4;
  const visibleNodes: { node: BreadcrumbNode; index: number; ellipsis?: boolean }[] =
    shouldEllipsize
      ? [
          { node: items[0], index: 0 },
          { node: { id: -1, name: '...' }, index: -1, ellipsis: true },
          { node: items[items.length - 2], index: items.length - 2 },
          { node: items[items.length - 1], index: items.length - 1 },
        ]
      : items.map((node, index) => ({ node, index }));

  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <button
        type="button"
        aria-label="Afficher le chemin des dossiers"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`h-8 px-2.5 rounded-full flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 border ${
          open
            ? 'bg-surface-active text-ink border-border-default'
            : 'bg-tray/60 text-ink-muted hover:text-ink-secondary hover:bg-surface-hover border-border-subtle'
        }`}
      >
        <IconFolder size={14} stroke={1.75} />
        {!open && (
          <span className="text-[12.5px] font-medium truncate max-w-32">
            {current?.name ?? 'Mon Drive'}
          </span>
        )}
        {canExpand && (
          <IconChevronRight
            size={12}
            stroke={1.75}
            className={`transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
          />
        )}
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.nav
            aria-label="Arborescence des dossiers"
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -6 }}
            transition={{ type: 'spring', stiffness: 450, damping: 34 }}
            className="h-8 px-2 rounded-full bg-tray border border-border-subtle flex items-center gap-0.5 min-w-0 overflow-x-auto"
          >
            <ol className="flex items-center gap-0.5 list-none m-0 p-0">
              {visibleNodes.map((entry, pos) => {
                const isLast = pos === visibleNodes.length - 1;
                return (
                  <li key={`${entry.node.id}-${pos}`} className="flex items-center gap-0.5 shrink-0">
                    {pos > 0 && (
                      <IconChevronRight
                        size={12}
                        stroke={1.75}
                        className="text-ink-muted shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    {entry.ellipsis ? (
                      <button
                        type="button"
                        aria-label="Remonter au dossier parent"
                        onClick={() => onNavigate(Math.max(0, items.length - 3))}
                        className="w-6 h-6 rounded-full flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover cursor-pointer"
                      >
                        <IconDots size={13} stroke={1.75} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-current={isLast ? 'page' : undefined}
                        onClick={() => onNavigate(entry.index)}
                        className={`h-6 px-2 rounded-full text-[12px] flex items-center gap-1 transition-colors cursor-pointer ${
                          isLast
                            ? 'bg-surface text-ink font-medium border border-border-subtle'
                            : 'text-ink-secondary hover:text-ink hover:bg-surface-hover'
                        }`}
                      >
                        {entry.index === 0 &&
                          (entry.node.id === FAVORITES_ROOT_CRUMB_ID ? (
                            <IconStar size={12} stroke={1.75} className="shrink-0" />
                          ) : (
                            <IconHome size={12} stroke={1.75} className="shrink-0" />
                          ))}
                        <span className="truncate max-w-28">{entry.node.name}</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </motion.nav>
        )}
      </AnimatePresence>
    </div>
  );
}
