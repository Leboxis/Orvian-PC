import { useEffect, useMemo, useState } from 'react';
import {
  IconArrowLeft,
  IconChevronRight,
  IconFolderFilled,
  IconFolderSymlink,
  IconX,
} from '@tabler/icons-react';
import { motion, useReducedMotion } from 'motion/react';
import { api, type FileItem, type PagedFiles } from '../lib/tauri';

interface FolderPickerModalProps {
  open: boolean;
  mode?: 'move' | 'copy' | 'select';
  itemCount: number;
  excludedIds: number[];
  rootFolder: { id: number; name: string };
  onCancel: () => void;
  onConfirm: (destDirId: number, destDirName?: string) => Promise<void> | void;
}

export function FolderPickerModal({
  open,
  mode = 'move',
  itemCount,
  excludedIds,
  rootFolder,
  onCancel,
  onConfirm,
}: FolderPickerModalProps) {
  const isCopy = mode === 'copy';
  const isSelect = mode === 'select';
  const [trail, setTrail] = useState<{ id: number; name: string }[]>([rootFolder]);
  const [folders, setFolders] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reducedMotion = useReducedMotion();

  const excludedKey = useMemo(
    () => (excludedIds.length === 0 ? '' : [...excludedIds].sort((a, b) => a - b).join(',')),
    [excludedIds],
  );
  const excludedSet = useMemo(
    () => new Set(excludedKey ? excludedKey.split(',').map(Number) : []),
    [excludedKey],
  );
  const currentDir = trail[trail.length - 1] ?? rootFolder;

  useEffect(() => {
    if (!open) return;
    setTrail([rootFolder]);
    setSubmitting(false);
    setError(null);
  }, [open, rootFolder]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const dirs: FileItem[] = [];
        const seen = new Set<number>();
        let cursor: string | null = null;
        for (let i = 0; i < 20; i++) {
          const page: PagedFiles = cursor
            ? await api.listFolderPage(currentDir.id, cursor, 'name', 'asc')
            : await api.listFolder(currentDir.id, 'name', 'asc');
          if (cancelled) return;
          for (const f of page?.files ?? []) {
            if (f.type === 'dir' && !excludedSet.has(f.id) && !seen.has(f.id)) {
              seen.add(f.id);
              dirs.push(f);
            }
          }
          if (!page?.has_more || !page.cursor || page.cursor === cursor) break;
          cursor = page.cursor;
        }
        if (!cancelled) setFolders(dirs);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setFolders([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, currentDir.id, excludedSet]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onCancel]);

  if (!open) return null;

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(currentDir.id, currentDir.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={
        isSelect
          ? 'Choisir un dossier à analyser'
          : isCopy
            ? 'Copier vers un dossier'
            : 'Déplacer vers un dossier'
      }
      onClick={() => !submitting && onCancel()}
      className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <motion.div
        initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: 6 }}
        animate={reducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 440, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-[18px] bg-surface border border-border-default p-5 shadow-2xl space-y-3.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--user-accent) 16%, transparent)',
                color: 'var(--user-accent)',
              }}
            >
              <IconFolderSymlink size={17} stroke={1.75} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink truncate">
                {isSelect
                  ? 'Choisir un dossier à analyser'
                  : `${isCopy ? 'Copier' : 'Déplacer'} ${itemCount > 1 ? `${itemCount} éléments` : '1 élément'}`}
              </h2>
              <p className="text-[11.5px] text-ink-muted truncate">
                {isSelect ? `Dossier : ${currentDir.name}` : `Destination : ${currentDir.name}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Fermer"
            disabled={submitting}
            onClick={onCancel}
            className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
          >
            <IconX size={15} stroke={1.75} />
          </button>
        </div>

        <div className="flex items-center gap-1.5 text-[12px] text-ink-secondary overflow-x-auto pb-0.5">
          {trail.length > 1 && (
            <button
              type="button"
              aria-label="Dossier parent"
              disabled={submitting}
              onClick={() => setTrail((prev) => prev.slice(0, -1))}
              className="w-6 h-6 rounded-[7px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink cursor-pointer shrink-0 disabled:opacity-50"
            >
              <IconArrowLeft size={13} stroke={1.75} />
            </button>
          )}
          {trail.map((crumb, idx) => (
            <div key={crumb.id} className="flex items-center gap-1 shrink-0">
              {idx > 0 && <IconChevronRight size={12} className="text-ink-muted" />}
              <button
                type="button"
                disabled={submitting}
                onClick={() => setTrail((prev) => prev.slice(0, idx + 1))}
                className={`px-1.5 py-0.5 rounded-[6px] transition-colors cursor-pointer disabled:opacity-50 ${
                  idx === trail.length - 1
                    ? 'font-medium text-ink bg-tray'
                    : 'hover:text-ink hover:bg-surface-hover'
                }`}
              >
                {crumb.name}
              </button>
            </div>
          ))}
        </div>

        <div className="h-56 overflow-y-auto rounded-[12px] bg-tray border border-border-subtle p-1.5 space-y-0.5">
          {loading ? (
            <div className="h-full flex items-center justify-center">
              <span className="h-5 w-5 rounded-full border-2 border-border-default border-t-[var(--user-accent)] animate-spin" />
            </div>
          ) : folders.length === 0 ? (
            <div className="h-full flex items-center justify-center text-[12.5px] text-ink-muted">
              Aucun sous-dossier
            </div>
          ) : (
            folders.map((dir) => (
              <button
                key={dir.id}
                type="button"
                disabled={submitting}
                onClick={() => setTrail((prev) => [...prev, { id: dir.id, name: dir.name }])}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] text-[13px] text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors cursor-pointer text-left disabled:opacity-50"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <IconFolderFilled
                    size={17}
                    style={{ color: dir.color || 'var(--user-accent)' }}
                    className="shrink-0"
                  />
                  <span className="truncate font-medium text-ink">{dir.name}</span>
                </span>
                <IconChevronRight size={14} className="text-ink-muted shrink-0" />
              </button>
            ))
          )}
        </div>

        {error && (
          <p className="text-[12px] text-rose-400 break-words [overflow-wrap:anywhere]">{error}</p>
        )}

        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="h-9 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink hover:border-border-strong transition-colors active:scale-[0.98] cursor-pointer"
          >
            Annuler
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            style={{ backgroundColor: 'var(--user-accent)' }}
            className="h-9 rounded-[10px] text-white text-[13px] font-medium transition-opacity hover:brightness-110 active:scale-[0.98] disabled:opacity-45 cursor-pointer"
          >
            {submitting
              ? isSelect
                ? 'Sélection…'
                : isCopy
                  ? 'Copie…'
                  : 'Déplacement…'
              : isSelect
                ? 'Analyser ce dossier'
                : isCopy
                  ? 'Copier ici'
                  : 'Déplacer ici'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
