import { useEffect, useRef, useState } from 'react';
import { IconCheck, IconStar, IconStarFilled, IconTag } from '@tabler/icons-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { Category } from '../lib/tauri';

interface MediaActionsProps {
  isFavorite: boolean;
  onToggleFavorite: () => void;
  categories: Category[];
  assignedCategoryIds: number[];
  onApplyCategories: (nextIds: number[]) => Promise<void> | void;
  onOpenChange?: (open: boolean) => void;
}

export function MediaActions({
  isFavorite,
  onToggleFavorite,
  categories,
  assignedCategoryIds,
  onApplyCategories,
  onOpenChange,
}: MediaActionsProps) {
  const [open, setOpen] = useState(false);
  const [draftIds, setDraftIds] = useState<Set<number>>(() => new Set(assignedCategoryIds));
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotion();

  const setOpenState = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (open) {
      setDraftIds(new Set(assignedCategoryIds));
      setSaving(false);
    }
  }, [open, assignedCategoryIds]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenState(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpenState(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const toggleDraft = (catId: number) => {
    setDraftIds((prev) => {
      const next = new Set(prev);
      if (next.has(catId)) next.delete(catId);
      else next.add(catId);
      return next;
    });
  };

  const handleApply = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onApplyCategories(Array.from(draftIds));
      setOpenState(false);
    } finally {
      setSaving(false);
    }
  };

  const assignedCount = assignedCategoryIds.length;

  return (
    <div ref={rootRef} className="relative flex items-center gap-1.5" data-tauri-drag-region="false">
      <button
        type="button"
        aria-label={isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
        title={isFavorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
        onClick={onToggleFavorite}
        className="w-8 h-8 rounded-full bg-white/12 hover:bg-white/20 backdrop-blur-md text-white flex items-center justify-center transition-colors active:scale-95 cursor-pointer"
      >
        {isFavorite ? (
          <IconStarFilled size={15} className="text-amber-400" />
        ) : (
          <IconStar size={15} stroke={1.75} />
        )}
      </button>

      {categories.length > 0 && (
        <button
          type="button"
          aria-label="Catégories"
          aria-expanded={open}
          title="Gérer les catégories"
          onClick={() => setOpenState(!open)}
          className={`relative h-8 rounded-full backdrop-blur-md text-white flex items-center justify-center gap-1 transition-colors active:scale-95 cursor-pointer ${
            assignedCount > 0 ? 'px-2.5' : 'w-8'
          } ${open ? 'bg-white/28' : 'bg-white/12 hover:bg-white/20'}`}
        >
          <IconTag size={14.5} stroke={1.75} />
          {assignedCount > 0 && (
            <span className="text-[11px] font-semibold tabular-data leading-none">
              {assignedCount}
            </span>
          )}
        </button>
      )}

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Sélectionner des catégories"
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.96 }}
            animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.96 }}
            transition={{ duration: 0.14 }}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-10 right-0 z-40 w-56 rounded-[12px] bg-surface/95 backdrop-blur-md border border-border-default shadow-2xl p-2 space-y-2"
          >
            <div className="px-1.5 pt-0.5 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                Catégories
              </span>
              <span className="text-[10.5px] text-ink-muted tabular-data">
                {draftIds.size} sél.
              </span>
            </div>

            <div className="max-h-44 overflow-y-auto space-y-0.5 pr-0.5">
              {categories.map((cat) => {
                const checked = draftIds.has(cat.id);
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => toggleDraft(cat.id)}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[7px] text-[12px] transition-colors cursor-pointer ${
                      checked
                        ? 'bg-surface-active text-ink font-medium'
                        : 'text-ink-secondary hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: cat.color || '#9A9BA3' }}
                      />
                      <span className="truncate">{cat.name}</span>
                    </span>
                    <span
                      className={`w-4 h-4 rounded-[5px] border flex items-center justify-center shrink-0 transition-colors ${
                        checked
                          ? 'border-transparent text-white'
                          : 'border-border-default bg-tray'
                      }`}
                      style={checked ? { backgroundColor: 'var(--user-accent)' } : undefined}
                    >
                      {checked && <IconCheck size={11} stroke={2.5} />}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-border-subtle">
              <button
                type="button"
                disabled={saving}
                onClick={() => setOpenState(false)}
                className="h-7 rounded-[7px] bg-tray border border-border-subtle text-[11.5px] font-medium text-ink-secondary hover:text-ink cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleApply()}
                style={{ backgroundColor: 'var(--user-accent)' }}
                className="h-7 rounded-[7px] text-[11.5px] font-medium text-white hover:opacity-90 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
              >
                {saving ? '…' : 'Valider'}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
