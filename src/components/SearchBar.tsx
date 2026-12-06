import { useEffect, useRef, useState } from 'react';
import { IconSearch, IconX } from '@tabler/icons-react';
import { motion } from 'motion/react';
import { useDriveStore, type SearchScope } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';

const SCOPE_LABELS: Record<SearchScope, string> = {
  all: 'Drive',
  favorites: 'Favoris',
  trash: 'Corbeille',
};
const SCOPE_ORDER: SearchScope[] = ['all', 'favorites', 'trash'];

/**
 * ReactFrame-style sleek expandable top search bar adapted to precision-product-ui.
 * Filters the current folder live and runs global kDrive search on Enter.
 */
export function SearchBar() {
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<number | null>(null);
  const draftRef = useRef('');
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState('');
  const localFilter = useDriveStore((s) => s.localFilter);
  const setLocalFilter = useDriveStore((s) => s.setLocalFilter);
  const runRemoteSearch = useDriveStore((s) => s.runRemoteSearch);
  const searchScope = useDriveStore((s) => s.searchScope);
  const setSearchScope = useDriveStore((s) => s.setSearchScope);
  const clearSearch = useDriveStore((s) => s.clearSearch);

  const cycleScope = () => {
    const next = SCOPE_ORDER[(SCOPE_ORDER.indexOf(searchScope) + 1) % SCOPE_ORDER.length];
    setSearchScope(next);
  };

  const setDraftValue = (value: string) => {
    draftRef.current = value;
    setDraft(value);
  };

  const commitFilter = (value: string) => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setLocalFilter(value);
    }, 150);
  };

  useEffect(() => {
    if (localFilter === draftRef.current) return;
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setDraftValue(localFilter);
  }, [localFilter]);

  useEffect(
    () => () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (
        useDriveStore.getState().quickLookId != null ||
        usePrefsStore.getState().personalizeOpen ||
        document.querySelector('[role="dialog"]') !== null
      ) {
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'f')
      ) {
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
      animate={{ width: focused || draft ? 390 : 310 }}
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
        value={draft}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setDraftValue(e.target.value);
          commitFilter(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && draftRef.current.trim()) {
            if (timerRef.current != null) window.clearTimeout(timerRef.current);
            setLocalFilter(draftRef.current);
            void runRemoteSearch(draftRef.current.trim());
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            if (timerRef.current != null) window.clearTimeout(timerRef.current);
            setDraftValue('');
            clearSearch();
            inputRef.current?.blur();
          }
        }}
        placeholder="Rechercher dans Orvian..."
        className="w-full min-w-0 bg-transparent text-[12.5px] text-ink placeholder:text-ink-muted focus:outline-none"
      />
      {draft ? (
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            title="Portée de la recherche (cliquer pour changer)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={cycleScope}
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium border transition-colors cursor-pointer ${
              searchScope === 'all'
                ? 'bg-surface border-border-subtle text-ink-muted hover:text-ink'
                : 'bg-[var(--user-accent)]/15 border-[var(--user-accent)]/40 text-[var(--user-accent)]'
            }`}
          >
            {SCOPE_LABELS[searchScope]}
          </button>
          <button
            type="button"
            aria-label="Effacer la recherche"
            onClick={() => {
              if (timerRef.current != null) window.clearTimeout(timerRef.current);
              setDraftValue('');
              clearSearch();
            }}
            className="text-ink-muted hover:text-ink transition-colors cursor-pointer shrink-0"
          >
            <IconX size={13} stroke={1.75} />
          </button>
        </div>
      ) : (
        <kbd className="px-1.5 py-0.5 rounded-full bg-surface border border-border-subtle text-[10px] font-medium text-ink-muted shrink-0">
          Ctrl K
        </kbd>
      )}
    </motion.div>
  );
}
