import { useEffect, useRef, useState } from 'react';
import { IconSearch, IconX } from '@tabler/icons-react';
import { motion } from 'motion/react';
import { useDriveStore } from '../stores/driveStore';

/**
 * ReactFrame-style sleek expandable top search bar adapted to precision-product-ui.
 * Filters the current folder live and runs global kDrive search on Enter.
 */
export function SearchBar() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const localFilter = useDriveStore((s) => s.localFilter);
  const setLocalFilter = useDriveStore((s) => s.setLocalFilter);
  const runRemoteSearch = useDriveStore((s) => s.runRemoteSearch);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <motion.div
      data-tauri-drag-region="false"
      animate={{ width: focused || localFilter ? 390 : 310 }}
      transition={{ type: 'spring', stiffness: 440, damping: 34 }}
      className={`h-8 max-w-full rounded-full px-3.5 flex items-center gap-2 border transition-colors duration-120 ${
        focused
          ? 'bg-surface border-[var(--user-accent)] shadow-[0_0_0_2px_color-mix(in_srgb,var(--user-accent)_18%,transparent)]'
          : 'bg-tray border-border-subtle hover:border-border-default'
      }`}
    >
      <IconSearch
        size={14}
        stroke={1.75}
        className={`shrink-0 transition-colors ${focused ? 'text-ink' : 'text-ink-muted'}`}
      />
      <input
        ref={inputRef}
        type="text"
        value={localFilter}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => setLocalFilter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && localFilter.trim()) {
            void runRemoteSearch(localFilter.trim());
          } else if (e.key === 'Escape') {
            setLocalFilter('');
            inputRef.current?.blur();
          }
        }}
        placeholder="Rechercher dans Orvian..."
        className="w-full min-w-0 bg-transparent text-[12.5px] text-ink placeholder:text-ink-muted focus:outline-none"
      />
      {localFilter ? (
        <button
          type="button"
          aria-label="Effacer la recherche"
          onClick={() => setLocalFilter('')}
          className="text-ink-muted hover:text-ink transition-colors cursor-pointer shrink-0"
        >
          <IconX size={13} stroke={1.75} />
        </button>
      ) : (
        <kbd className="px-1.5 py-0.5 rounded-full bg-surface border border-border-subtle text-[10px] font-medium text-ink-muted shrink-0">
          Ctrl K
        </kbd>
      )}
    </motion.div>
  );
}
