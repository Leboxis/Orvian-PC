import { useEffect, useMemo, useState } from 'react';
import {
  IconArrowsSort,
  IconChevronRight,
  IconGripVertical,
  IconTag,
} from '@tabler/icons-react';
import { motion, Reorder } from 'motion/react';
import type { Category } from '../lib/tauri';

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
}

export function SortableCategoryStack({
  categories,
  onOpenCategory,
}: SortableCategoryStackProps) {
  const [rearranging, setRearranging] = useState(false);
  const [orderIds, setOrderIds] = useState<number[]>(() => readSavedOrder());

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

  useEffect(() => {
    if (!rearranging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRearranging(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rearranging]);

  const handleReorder = (nextList: Category[]) => {
    const ids = nextList.map((c) => c.id);
    setOrderIds(ids);
    saveOrder(ids);
  };

  const moveByKeyboard = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= orderedCategories.length) return;
    const next = [...orderedCategories];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    handleReorder(next);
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

  return (
    <div className="h-full overflow-y-auto pt-2 pb-16">
      <div className="max-w-2xl mx-auto flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <span className="text-[12px] text-ink-muted tabular-data">
            {orderedCategories.length}{' '}
            {orderedCategories.length > 1 ? 'catégories' : 'catégorie'}
          </span>

          <button
            type="button"
            aria-label="Réarranger les catégories"
            aria-pressed={rearranging}
            title={
              rearranging
                ? 'Terminer le réarrangement'
                : 'Réarranger les catégories'
            }
            onClick={() => setRearranging((v) => !v)}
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

        {rearranging ? (
          <Reorder.Group
            axis="y"
            values={orderedCategories}
            onReorder={handleReorder}
            className="flex flex-col gap-2 list-none p-0 m-0"
          >
            {orderedCategories.map((cat, index) => (
              <Reorder.Item
                key={cat.id}
                value={cat}
                whileDrag={{
                  scale: 1.015,
                  boxShadow: '0 10px 28px rgba(0,0,0,0.22)',
                  zIndex: 20,
                }}
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    moveByKeyboard(index, -1);
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    moveByKeyboard(index, 1);
                  }
                }}
                className="group relative rounded-[14px] bg-surface border border-border-default px-4 py-3 flex items-center gap-3.5 select-none cursor-grab active:cursor-grabbing outline-none focus-visible:ring-2 focus-visible:ring-[var(--user-accent)]"
              >
                {renderCardContent(cat, index)}
              </Reorder.Item>
            ))}
          </Reorder.Group>
        ) : (
          <div className="flex flex-col gap-2">
            {orderedCategories.map((cat, index) => (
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
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
