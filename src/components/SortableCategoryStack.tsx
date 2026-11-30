import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IconArrowsSort,
  IconChevronRight,
  IconGripVertical,
  IconPlus,
  IconTag,
  IconX,
} from '@tabler/icons-react';
import { AnimatePresence, motion } from 'motion/react';
import type { Category } from '../lib/tauri';
import { ColorPicker } from './ColorPicker';

const ORDER_STORAGE_KEY = 'orvian:category-order';

function readSavedOrder(): number[] {
  try {
    const raw = window.localStorage.getItem(ORDER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === 'number') : [];
  } catch {
    return [];
  }
}

function saveOrder(ids: number[]) {
  try {
    window.localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage quota errors
  }
}

interface SortableCategoryStackProps {
  categories: Category[];
  onOpenCategory: (categoryId: number) => void;
  onCreateCategory?: (name: string, color: string) => Promise<void>;
}

interface ActiveDrag {
  id: number;
  width: number;
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
}

export function SortableCategoryStack({
  categories,
  onOpenCategory,
  onCreateCategory,
}: SortableCategoryStackProps) {
  const [rearranging, setRearranging] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState('#FF007A');
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [orderIds, setOrderIds] = useState<number[]>(() => readSavedOrder());
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const dragIdRef = useRef<number | null>(null);

  const orderedCategories = useMemo(() => {
    if (orderIds.length === 0) return categories;
    const rank = new Map<number, number>();
    orderIds.forEach((id, idx) => rank.set(id, idx));
    return [...categories].sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra != null && rb != null) return ra - rb;
      if (ra != null) return -1;
      if (rb != null) return 1;
      return 0;
    });
  }, [categories, orderIds]);

  const orderedRef = useRef(orderedCategories);
  orderedRef.current = orderedCategories;

  useEffect(() => {
    if (!rearranging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrag(null);
        dragIdRef.current = null;
        setRearranging(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rearranging]);

  const commitOrder = (nextList: Category[]) => {
    const ids = nextList.map((c) => c.id);
    setOrderIds(ids);
    saveOrder(ids);
  };

  useEffect(() => {
    if (!drag) return;
    const onPointerMove = (e: PointerEvent) => {
      setDrag((prev) => (prev ? { ...prev, x: e.clientX, y: e.clientY } : null));
      const activeId = dragIdRef.current;
      if (activeId == null) return;
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const targetCard = el?.closest('[data-cat-id]') as HTMLElement | null;
      if (!targetCard) return;
      const targetId = Number(targetCard.getAttribute('data-cat-id'));
      if (!Number.isFinite(targetId) || targetId === activeId) return;

      const list = orderedRef.current;
      const fromIdx = list.findIndex((c) => c.id === activeId);
      const toIdx = list.findIndex((c) => c.id === targetId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

      const next = [...list];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      commitOrder(next);
    };

    const onPointerUp = () => {
      dragIdRef.current = null;
      setDrag(null);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [drag !== null]);

  const moveByKeyboard = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= orderedCategories.length) return;
    const next = [...orderedCategories];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    commitOrder(next);
  };

  const renderCardContent = (cat: Category, index: number) => (
    <>
      <span
        className="w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0"
        style={{
          backgroundColor: cat.color ? `${cat.color}24` : 'var(--badge-neutral-bg)',
          color: cat.color || 'var(--badge-neutral-ink)',
        }}
      >
        <IconTag size={16} stroke={1.75} />
      </span>

      <span className="flex-1 text-[13.5px] font-medium text-ink truncate text-left">
        {cat.name}
      </span>

      <span className="text-[11px] text-ink-muted tabular-data shrink-0">
        {String(index + 1).padStart(2, '0')}
      </span>

      {rearranging ? (
        <span
          aria-hidden="true"
          className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-muted group-hover:text-ink transition-colors shrink-0"
        >
          <IconGripVertical size={16} stroke={1.75} />
        </span>
      ) : (
        <span
          aria-hidden="true"
          className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-muted group-hover:text-ink transition-colors shrink-0"
        >
          <IconChevronRight size={15} stroke={1.75} />
        </span>
      )}
    </>
  );

  const draggedCat = drag ? orderedCategories.find((c) => c.id === drag.id) ?? null : null;
  const draggedIdx = drag ? orderedCategories.findIndex((c) => c.id === drag.id) : -1;

  return (
    <div className="h-full overflow-y-auto pt-2 pb-16">
      <div className="max-w-4xl mx-auto flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <span className="text-[12px] text-ink-muted tabular-data">
            {orderedCategories.length}{' '}
            {orderedCategories.length > 1 ? 'catégories' : 'catégorie'}
          </span>

          <div className="flex items-center gap-1.5">
            {onCreateCategory && (
              <button
                type="button"
                aria-label="Nouvelle catégorie"
                title="Créer une catégorie"
                onClick={() => {
                  setCreateErr(null);
                  setNewName('');
                  setCreateOpen(true);
                }}
                className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer"
              >
                <IconPlus size={15} stroke={1.75} />
              </button>
            )}
            <button
              type="button"
              aria-label="Réarranger les catégories"
              aria-pressed={rearranging}
              title={
                rearranging
                  ? 'Terminer le réarrangement'
                  : 'Réarranger les catégories'
              }
              onClick={() => {
                setDrag(null);
                dragIdRef.current = null;
                setRearranging((v) => !v);
              }}
              style={
                rearranging
                  ? {
                      backgroundColor: 'color-mix(in srgb, var(--user-accent) 14%, transparent)',
                      borderColor: 'color-mix(in srgb, var(--user-accent) 40%, transparent)',
                      color: 'var(--user-accent)',
                    }
                  : undefined
              }
              className={`w-8 h-8 rounded-[9px] border flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer ${
                rearranging
                  ? ''
                  : 'bg-tray border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default'
              }`}
            >
              <IconArrowsSort size={15} stroke={1.75} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {orderedCategories.map((cat, index) => {
            const isDragging = drag?.id === cat.id;
            if (rearranging) {
              return (
                <motion.div
                  key={cat.id}
                  layout
                  data-cat-id={cat.id}
                  transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                  tabIndex={0}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    dragIdRef.current = cat.id;
                    setDrag({
                      id: cat.id,
                      width: rect.width,
                      offsetX: e.clientX - rect.left,
                      offsetY: e.clientY - rect.top,
                      x: e.clientX,
                      y: e.clientY,
                    });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      moveByKeyboard(index, -2);
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      moveByKeyboard(index, 2);
                    } else if (e.key === 'ArrowLeft') {
                      e.preventDefault();
                      moveByKeyboard(index, -1);
                    } else if (e.key === 'ArrowRight') {
                      e.preventDefault();
                      moveByKeyboard(index, 1);
                    }
                  }}
                  className={`group relative rounded-[14px] border px-4 py-3 flex items-center gap-3.5 select-none touch-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--user-accent)] ${
                    isDragging
                      ? 'bg-tray/60 border-dashed border-[var(--user-accent)]/50 opacity-35'
                      : 'bg-surface border-border-default cursor-grab active:cursor-grabbing hover:bg-surface-hover/50'
                  }`}
                >
                  {renderCardContent(cat, index)}
                </motion.div>
              );
            }

            return (
              <motion.button
                key={cat.id}
                layout
                type="button"
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                onClick={() => onOpenCategory(cat.id)}
                className="group w-full rounded-[14px] bg-surface border border-border-subtle hover:border-border-default hover:bg-surface-hover/50 px-4 py-3 flex items-center gap-3.5 transition-colors active:scale-[0.99] cursor-pointer"
              >
                {renderCardContent(cat, index)}
              </motion.button>
            );
          })}
        </div>
      </div>

      {drag && draggedCat && (
        <div
          style={{
            position: 'fixed',
            left: drag.x - drag.offsetX,
            top: drag.y - drag.offsetY,
            width: drag.width,
            zIndex: 75,
            pointerEvents: 'none',
          }}
          className="rounded-[14px] bg-surface border border-[var(--user-accent)]/55 px-4 py-3 flex items-center gap-3.5 shadow-2xl scale-[1.02]"
        >
          {renderCardContent(draggedCat, Math.max(0, draggedIdx))}
        </div>
      )}

      <AnimatePresence>
        {createOpen && onCreateCategory && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Nouvelle catégorie"
            onClick={() => !creating && setCreateOpen(false)}
            className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <motion.form
              initial={{ opacity: 0, scale: 0.94, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 6 }}
              transition={{ type: 'spring', stiffness: 440, damping: 32 }}
              onClick={(e) => e.stopPropagation()}
              onSubmit={async (e) => {
                e.preventDefault();
                const trimmed = newName.trim();
                if (!trimmed || creating) return;
                setCreating(true);
                setCreateErr(null);
                try {
                  await onCreateCategory(trimmed, newColor);
                  setCreateOpen(false);
                } catch (err) {
                  setCreateErr(String(err));
                } finally {
                  setCreating(false);
                }
              }}
              className="w-full max-w-sm rounded-[18px] bg-surface border border-border-default p-5 shadow-2xl space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
                  Nouvelle catégorie
                </h2>
                <button
                  type="button"
                  aria-label="Fermer"
                  onClick={() => !creating && setCreateOpen(false)}
                  className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover cursor-pointer"
                >
                  <IconX size={15} stroke={1.75} />
                </button>
              </div>

              <div className="flex items-center gap-2.5 p-2.5 rounded-[12px] bg-tray border border-border-subtle">
                <span
                  className="w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: `${newColor}24`,
                    color: newColor,
                  }}
                >
                  <IconTag size={16} stroke={1.75} />
                </span>
                <input
                  type="text"
                  autoFocus
                  placeholder="Nom de la catégorie"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="flex-1 bg-transparent outline-none text-[13.5px] font-medium text-ink placeholder:text-ink-muted"
                />
              </div>

              <ColorPicker value={newColor} onChange={setNewColor} />

              {createErr && (
                <div className="text-[12px] text-rose-400 break-words">{createErr}</div>
              )}

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                  className="h-9 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={!newName.trim() || creating}
                  style={{ backgroundColor: newColor }}
                  className="h-9 rounded-[10px] text-white text-[13px] font-medium transition-opacity hover:brightness-110 disabled:opacity-45 cursor-pointer"
                >
                  {creating ? 'Création…' : 'Créer'}
                </button>
              </div>
            </motion.form>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
