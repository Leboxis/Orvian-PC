import { useEffect, useRef, useState } from 'react';
import { IconFolder, IconSearch, IconWorld, IconX } from '@tabler/icons-react';
import { useDriveStore, type SearchScope } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';

/**
 * Expandable top search bar with explicit Folder vs Entire Drive scope toggle.
 * Runs live kDrive search automatically in Drive/subfolder scope and filters locally in root/folder mode.
 */
export function SearchBar() {
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<number | null>(null);
  const remoteTimerRef = useRef<number | null>(null);
  const draftRef = useRef('');
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState('');
  const view = useDriveStore((s) => s.view);
  const searchOrigin = useDriveStore((s) => s.searchOrigin);
  const localFilter = useDriveStore((s) => s.localFilter);
  const setLocalFilter = useDriveStore((s) => s.setLocalFilter);
  const runRemoteSearch = useDriveStore((s) => s.runRemoteSearch);
  const searchScope = useDriveStore((s) => s.searchScope);
  const setSearchScope = useDriveStore((s) => s.setSearchScope);
  const clearSearch = useDriveStore((s) => s.clearSearch);

  const effectiveView = view === 'search' ? (searchOrigin?.view ?? 'drive') : view;
  const folderLabel =
    effectiveView === 'favorites'
      ? 'Favoris'
      : effectiveView === 'trash'
        ? 'Corbeille'
        : 'Dossier';

  const isFolderScope = searchScope === 'folder';

  const setDraftValue = (value: string) => {
    draftRef.current = value;
    setDraft(value);
  };

  const clearTimers = () => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (remoteTimerRef.current != null) {
      window.clearTimeout(remoteTimerRef.current);
      remoteTimerRef.current = null;
    }
  };

  const scheduleSearch = (value: string, scope: SearchScope) => {
    clearTimers();
    const trimmed = value.trim();
    if (!trimmed) {
      clearSearch();
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setLocalFilter(value);
    }, 150);

    const shouldAutoRemote =
      scope === 'all' ||
      scope === 'favorites' ||
      scope === 'trash' ||
      (scope === 'folder' &&
        (effectiveView === 'favorites' ||
          effectiveView === 'trash' ||
          (effectiveView === 'drive' &&
            (useDriveStore.getState().breadcrumbs.at(-1)?.id ??
              useDriveStore.getState().rootFolder.id) !==
              useDriveStore.getState().rootFolder.id)));

    if (shouldAutoRemote) {
      remoteTimerRef.current = window.setTimeout(() => {
        remoteTimerRef.current = null;
        void runRemoteSearch(trimmed);
      }, 300);
    }
  };

  useEffect(() => {
    if (localFilter === draftRef.current) return;
    clearTimers();
    setDraftValue(localFilter);
  }, [localFilter]);

  useEffect(() => () => clearTimers(), []);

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

  const selectScope = (next: 'folder' | 'all') => {
    if (searchScope === next) return;
    clearTimers();
    setSearchScope(next);
    if (draftRef.current.trim()) {
      setLocalFilter(draftRef.current);
    }
  };

  return (
    <div
      data-tauri-drag-region="false"
      style={{ width: focused || draft ? 460 : 390, contain: 'layout style' }}
      className={`h-9 max-w-full rounded-full pl-3.5 pr-1 flex items-center gap-2 border transition-[width,border-color,background-color] duration-150 ease-out ${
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
          scheduleSearch(e.target.value, searchScope);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && draftRef.current.trim()) {
            clearTimers();
            setLocalFilter(draftRef.current);
            void runRemoteSearch(draftRef.current.trim());
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            clearTimers();
            setDraftValue('');
            clearSearch();
            inputRef.current?.blur();
          }
        }}
        placeholder={
          isFolderScope ? `Rechercher dans ${folderLabel}...` : 'Rechercher dans tout le Drive...'
        }
        title='Mots séparés par espaces (ET) · "phrase exacte" · -exclure · | OU · .mp4'
        className="w-full min-w-0 bg-transparent text-[12.5px] text-ink placeholder:text-ink-muted focus:outline-none"
      />
      {draft && (
        <button
          type="button"
          aria-label="Effacer la recherche"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            clearTimers();
            setDraftValue('');
            clearSearch();
          }}
          className="text-ink-muted hover:text-ink transition-colors cursor-pointer shrink-0 p-0.5"
        >
          <IconX size={13} stroke={1.75} />
        </button>
      )}
      <button
        type="button"
        aria-label={
          isFolderScope
            ? `Portée de la recherche : ${folderLabel} (cliquer pour tout le Drive)`
            : `Portée de la recherche : tout le Drive (cliquer pour ${folderLabel})`
        }
        title={
          isFolderScope
            ? `Recherche dans ${folderLabel} — cliquer pour rechercher dans tout le Drive`
            : `Recherche dans tout le Drive — cliquer pour limiter à ${folderLabel}`
        }
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => selectScope(isFolderScope ? 'all' : 'folder')}
        className={`h-[26px] flex items-center gap-1 px-2.5 rounded-full border text-[11px] font-medium transition-colors active:scale-95 cursor-pointer shrink-0 ${
          isFolderScope
            ? 'bg-surface border-border-subtle text-ink hover:bg-surface-hover'
            : 'bg-[color-mix(in_srgb,var(--user-accent)_16%,transparent)] border-[color-mix(in_srgb,var(--user-accent)_40%,transparent)] text-[var(--user-accent)] hover:bg-[color-mix(in_srgb,var(--user-accent)_22%,transparent)]'
        }`}
      >
        {isFolderScope ? (
          <>
            <IconFolder size={12} stroke={1.9} />
            <span>{folderLabel}</span>
          </>
        ) : (
          <>
            <IconWorld size={12} stroke={1.9} />
            <span>Drive</span>
          </>
        )}
      </button>
    </div>
  );
}
