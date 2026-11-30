import { useEffect, useRef } from 'react';
import { IconFolderPlus, IconSearch, IconUpload, IconX } from '@tabler/icons-react';
import { useDriveStore } from '../stores/driveStore';

interface CommandDockProps {
  onImport: () => void;
  onNewFolder: () => void;
}

export function CommandDock({ onImport, onNewFolder }: CommandDockProps) {
  const inputRef = useRef<HTMLInputElement>(null);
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
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-6">
      <div className="pointer-events-auto w-full max-w-2xl rounded-[14px] bg-input/95 backdrop-blur-md border border-border-default px-3.5 py-2.5 shadow-xl flex flex-col gap-2">
        <div className="flex items-center gap-2.5">
          <IconSearch size={16} stroke={1.75} className="text-ink-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={localFilter}
            onChange={(e) => setLocalFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && localFilter.trim()) {
                void runRemoteSearch(localFilter.trim());
              } else if (e.key === 'Escape') {
                setLocalFilter('');
                inputRef.current?.blur();
              }
            }}
            placeholder="Rechercher dans Orvian... (Entrée = recherche globale kDrive)"
            className="flex-1 bg-transparent text-[13.5px] text-ink placeholder:text-ink-muted focus:outline-none"
          />
          {localFilter ? (
            <button
              type="button"
              aria-label="Effacer la recherche"
              onClick={() => setLocalFilter('')}
              className="text-ink-muted hover:text-ink cursor-pointer"
            >
              <IconX size={14} stroke={1.75} />
            </button>
          ) : (
            <kbd className="px-1.5 py-0.5 rounded-[5px] bg-surface border border-border-subtle text-[10.5px] font-medium text-ink-muted">
              Ctrl K
            </kbd>
          )}
        </div>

        <div className="flex items-center justify-between pt-1 border-t border-border-subtle">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onImport}
              className="h-7 px-2.5 rounded-full bg-surface border border-border-subtle hover:border-border-default text-[12px] text-ink-secondary hover:text-ink flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <IconUpload size={13} stroke={1.75} />
              Importer
            </button>
            <button
              type="button"
              onClick={onNewFolder}
              className="h-7 px-2.5 rounded-full bg-surface border border-border-subtle hover:border-border-default text-[12px] text-ink-secondary hover:text-ink flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <IconFolderPlus size={13} stroke={1.75} />
              Dossier
            </button>
          </div>
          <span className="text-[11px] text-ink-muted tabular-data">
            Drive 871043 · 120 Hz
          </span>
        </div>
      </div>
    </div>
  );
}
