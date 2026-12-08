import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import {
  IconArrowsSort,
  IconCheck,
  IconChevronRight,
  IconDragDrop,
  IconFilter,
  IconGrid3x3,
  IconGripVertical,
  IconList,
  IconPencil,
  IconPlus,
  IconTag,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import type { Category } from '../lib/tauri';
import { ColorPicker } from './ColorPicker';

const ORDER_STORAGE_KEY = 'orvian:category-order';
const SORT_STORAGE_KEY = 'orvian:category-sort';
const USAGE_STORAGE_KEY = 'orvian:category-recent-usage';
const LAYOUT_STORAGE_KEY = 'orvian:category-layout';

type CategorySortMode = 'api' | 'alpha' | 'recent' | 'custom';
type CategoryLayoutMode = 'stack' | 'square';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage errors
  }
}

interface SortableCategoryStackProps {
  categories: Category[];
  onOpenCategory: (categoryId: number) => void;
  onOpenCrossCategories?: (categoryIds: number[]) => void;
  onCreateCategory?: (name: string, color: string) => Promise<void>;
  onUpdateCategory?: (categoryId: number, name: string, color: string) => Promise<void>;
  onDeleteCategory?: (categoryId: number) => Promise<void>;
}

interface ActiveDrag {
  id: number;
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  x: number;
  y: number;
}

export function SortableCategoryStack({
  categories,
  onOpenCategory,
  onOpenCrossCategories,
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
}: SortableCategoryStackProps) {
  const [rearranging, setRearranging] = useState(false);
  const [crossMode, setCrossMode] = useState(false);
  const [selectedCrossIds, setSelectedCrossIds] = useState<number[]>([]);
  const [layoutMode, setLayoutMode] = useState<CategoryLayoutMode>(() => {
    const saved = readJson<string>(LAYOUT_STORAGE_KEY, 'stack');
    return saved === 'square' ? 'square' : 'stack';
  });
  const [sortMode, setSortMode] = useState<CategorySortMode>(() => {
    const saved = readJson<string>(SORT_STORAGE_KEY, 'api');
    return saved === 'alpha' || saved === 'recent' || saved === 'custom' ? saved : 'api';
  });
  const [orderIds, setOrderIds] = useState<number[]>(() =>
    readJson<number[]>(ORDER_STORAGE_KEY, []).filter((n) => typeof n === 'number'),
  );
  const [usageMap, setUsageMap] = useState<Record<string, number>>(() =>
    readJson<Record<string, number>>(USAGE_STORAGE_KEY, {}),
  );

  // Create / Edit modal state
  const [editorModal, setEditorModal] = useState<
    { mode: 'create' } | { mode: 'edit'; category: Category } | null
  >(null);
  const [formName, setFormName] = useState('');
  const [formColor, setFormColor] = useState('#FF007A');
  const [submitting, setSubmitting] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  // Context menu & delete confirm state
  const [ctxMenu, setCtxMenu] = useState<{ cat: Category; x: number; y: number } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Category | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Pointer drag state
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const dragIdRef = useRef<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const confirmDeleteCategory = useCallback(async () => {
    if (!pendingDelete || !onDeleteCategory || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    try {
      await onDeleteCategory(target.id);
      setPendingDelete(null);
      setSelectedCrossIds((prev) => prev.filter((id) => id !== target.id));
    } catch {
      // keep modal open so user can retry or cancel
    } finally {
      setDeleting(false);
    }
  }, [deleting, onDeleteCategory, pendingDelete]);

  const orderedCategories = useMemo(() => {
    if (sortMode === 'alpha') {
      return [...categories].sort((a, b) =>
        a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }),
      );
    }
    if (sortMode === 'recent') {
      return [...categories].sort((a, b) => {
        const ta = usageMap[String(a.id)] ?? 0;
        const tb = usageMap[String(b.id)] ?? 0;
        return tb - ta;
      });
    }
    if (sortMode === 'custom' && orderIds.length > 0) {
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
    }
    // Default: exact order returned by the Infomaniak API
    return categories;
  }, [categories, orderIds, sortMode, usageMap]);

  const orderedRef = useRef(orderedCategories);
  orderedRef.current = orderedCategories;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Enter' && pendingDelete && !deleting) {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        void confirmDeleteCategory();
        return;
      }
      if (e.key !== 'Escape') return;
      if (ctxMenu) {
        e.preventDefault();
        e.stopPropagation();
        setCtxMenu(null);
      } else if (pendingDelete && !deleting) {
        e.preventDefault();
        e.stopPropagation();
        setPendingDelete(null);
      } else if (editorModal && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        setEditorModal(null);
      } else if (crossMode) {
        e.preventDefault();
        e.stopPropagation();
        setCrossMode(false);
        setSelectedCrossIds([]);
      } else if (rearranging) {
        e.preventDefault();
        e.stopPropagation();
        setDrag(null);
        dragIdRef.current = null;
        setRearranging(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    confirmDeleteCategory,
    crossMode,
    ctxMenu,
    deleting,
    editorModal,
    pendingDelete,
    rearranging,
    submitting,
  ]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [ctxMenu]);

  const commitCustomOrder = (nextList: Category[]) => {
    const ids = nextList.map((c) => c.id);
    setOrderIds(ids);
    setSortMode('custom');
    writeJson(ORDER_STORAGE_KEY, ids);
    writeJson(SORT_STORAGE_KEY, 'custom');
  };

  const selectSortMode = (mode: Exclude<CategorySortMode, 'custom'>) => {
    setSortMode(mode);
    writeJson(SORT_STORAGE_KEY, mode);
  };

  const toggleLayout = () => {
    const next: CategoryLayoutMode = layoutMode === 'square' ? 'stack' : 'square';
    setLayoutMode(next);
    writeJson(LAYOUT_STORAGE_KEY, next);
  };

  const handleOpenCategory = (catId: number) => {
    const nextUsage = { ...usageMap, [String(catId)]: Date.now() };
    setUsageMap(nextUsage);
    writeJson(USAGE_STORAGE_KEY, nextUsage);
    onOpenCategory(catId);
  };

  useEffect(() => {
    if (!drag) return;
    let rafId = 0;
    let pendingPt: { x: number; y: number } | null = null;
    let dirtyOrderIds: number[] | null = null;

    const flush = () => {
      rafId = 0;
      const pt = pendingPt;
      pendingPt = null;
      if (!pt) return;
      setDrag((prev) => (prev ? { ...prev, x: pt.x, y: pt.y } : null));
      const activeId = dragIdRef.current;
      if (activeId == null) return;
      const el = document.elementFromPoint(pt.x, pt.y) as HTMLElement | null;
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
      const ids = next.map((c) => c.id);
      dirtyOrderIds = ids;
      setOrderIds(ids);
      setSortMode('custom');
    };

    const onPointerMove = (e: PointerEvent) => {
      pendingPt = { x: e.clientX, y: e.clientY };
      if (!rafId) rafId = requestAnimationFrame(flush);
    };

    const onPointerUp = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (dirtyOrderIds) {
        writeJson(ORDER_STORAGE_KEY, dirtyOrderIds);
        writeJson(SORT_STORAGE_KEY, 'custom');
        dirtyOrderIds = null;
      }
      dragIdRef.current = null;
      setDrag(null);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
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
    commitCustomOrder(next);
  };

  const openCreateModal = () => {
    setFormErr(null);
    setFormName('');
    setFormColor('#FF007A');
    setEditorModal({ mode: 'create' });
  };

  const openEditModal = (cat: Category) => {
    setFormErr(null);
    setFormName(cat.name);
    setFormColor(cat.color || '#FF007A');
    setEditorModal({ mode: 'edit', category: cat });
  };

  const toggleCrossSelect = (catId: number) => {
    setSelectedCrossIds((prev) =>
      prev.includes(catId) ? prev.filter((id) => id !== catId) : [...prev, catId],
    );
  };

  const renderCardContent = (cat: Category, index: number) => {
    const isCrossSelected = crossMode && selectedCrossIds.includes(cat.id);
    if (layoutMode === 'square') {
      return (
        <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-center relative">
          {crossMode && isCrossSelected && (
            <span
              aria-hidden="true"
              style={{ backgroundColor: 'var(--user-accent)' }}
              className="absolute top-0 right-0 w-5 h-5 rounded-full text-white flex items-center justify-center shadow-sm"
            >
              <IconCheck size={12} stroke={2.5} />
            </span>
          )}
          {rearranging && (
            <span
              aria-hidden="true"
              className="absolute top-0 right-0 w-6 h-6 rounded-[7px] flex items-center justify-center text-ink-muted"
            >
              <IconGripVertical size={14} stroke={1.75} />
            </span>
          )}
          <span
            className="w-11 h-11 rounded-[12px] flex items-center justify-center shrink-0"
            style={{
              backgroundColor: cat.color ? `${cat.color}24` : 'var(--badge-neutral-bg)',
              color: cat.color || 'var(--badge-neutral-ink)',
            }}
          >
            <IconTag size={21} stroke={1.75} />
          </span>
          <span className="text-[13px] font-medium text-ink line-clamp-2 px-1 leading-snug">
            {cat.name}
          </span>
        </div>
      );
    }

    return (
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

        {crossMode ? (
          <span
            aria-hidden="true"
            style={
              isCrossSelected
                ? { backgroundColor: 'var(--user-accent)', borderColor: 'var(--user-accent)' }
                : undefined
            }
            className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
              isCrossSelected
                ? 'text-white'
                : 'border-border-default bg-tray text-transparent'
            }`}
          >
            <IconCheck size={12} stroke={2.5} />
          </span>
        ) : rearranging ? (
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
  };

  const draggedCat = drag ? orderedCategories.find((c) => c.id === drag.id) ?? null : null;
  const draggedIdx = drag ? orderedCategories.findIndex((c) => c.id === drag.id) : -1;

  const isSquare = layoutMode === 'square';
  const gridClass = isSquare
    ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3'
    : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5';

  const sortLabels: Record<CategorySortMode, string> = {
    api: 'Par défaut',
    alpha: 'Alphabétique',
    recent: 'Récemment utilisées',
    custom: 'Personnalisé',
  };

  return (
    <div className="h-full overflow-y-auto pt-3 pb-16">
      <div className="max-w-6xl mx-auto flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <span className="text-[12px] text-ink-muted tabular-data">
            {crossMode
              ? `${selectedCrossIds.length} sélectionnée${selectedCrossIds.length > 1 ? 's' : ''}`
              : `${orderedCategories.length} ${orderedCategories.length > 1 ? 'catégories' : 'catégorie'}`}
          </span>

          <div className="flex items-center gap-1.5">
            {/* Cross-category filter toggle & icon-only confirm button */}
            {onOpenCrossCategories && (
              <>
                <button
                  type="button"
                  aria-label="Affichage croisé des catégories"
                  aria-pressed={crossMode}
                  title={
                    crossMode
                      ? 'Annuler la sélection croisée'
                      : 'Affichage croisé de plusieurs catégories'
                  }
                  onClick={() => {
                    setRearranging(false);
                    setDrag(null);
                    dragIdRef.current = null;
                    setCrossMode((v) => {
                      if (v) setSelectedCrossIds([]);
                      return !v;
                    });
                  }}
                  style={
                    crossMode
                      ? {
                          backgroundColor: 'color-mix(in srgb, var(--user-accent) 14%, transparent)',
                          borderColor: 'color-mix(in srgb, var(--user-accent) 40%, transparent)',
                          color: 'var(--user-accent)',
                        }
                      : undefined
                  }
                  className={`w-8 h-8 rounded-[9px] border flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer ${
                    crossMode
                      ? ''
                      : 'bg-tray border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default'
                  }`}
                >
                  <IconFilter size={15} stroke={1.75} />
                </button>
                {crossMode && (
                  <button
                    type="button"
                    aria-label="Valider l'affichage croisé"
                    title="Lancer l'affichage croisé"
                    disabled={selectedCrossIds.length === 0}
                    onClick={() => {
                      if (selectedCrossIds.length === 0) return;
                      const ids = [...selectedCrossIds];
                      setCrossMode(false);
                      setSelectedCrossIds([]);
                      onOpenCrossCategories(ids);
                    }}
                    style={
                      selectedCrossIds.length > 0
                        ? { backgroundColor: 'var(--user-accent)' }
                        : undefined
                    }
                    className={`w-8 h-8 rounded-[9px] flex items-center justify-center transition-all active:scale-[0.94] cursor-pointer ${
                      selectedCrossIds.length > 0
                        ? 'text-white shadow-sm hover:brightness-110'
                        : 'bg-tray border border-border-subtle text-ink-muted opacity-45 cursor-not-allowed'
                    }`}
                  >
                    <IconCheck size={15} stroke={2.4} />
                  </button>
                )}
              </>
            )}

            {/* Sort dropdown */}
            <Menu.Root>
              <Menu.Trigger
                aria-label="Trier les catégories"
                title={`Trier : ${sortLabels[sortMode]}`}
                className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer"
              >
                <IconArrowsSort size={15} stroke={1.75} />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner sideOffset={6} align="end">
                  <Menu.Popup className="z-50 min-w-48 rounded-[12px] bg-surface border border-border-default p-1 shadow-xl">
                    {(
                      [
                        ['api', 'Par défaut (API)'],
                        ['alpha', 'Ordre alphabétique'],
                        ['recent', 'Récemment utilisées'],
                      ] as const
                    ).map(([mode, label]) => (
                      <Menu.Item
                        key={mode}
                        onClick={() => selectSortMode(mode)}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] text-[13px] text-ink-secondary hover:bg-surface-hover hover:text-ink cursor-pointer outline-none"
                      >
                        <span>{label}</span>
                        {sortMode === mode && (
                          <IconCheck size={14} stroke={1.75} className="text-ink shrink-0" />
                        )}
                      </Menu.Item>
                    ))}
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>

            {/* Square grid vs 3-column stack toggle */}
            <button
              type="button"
              aria-label={isSquare ? 'Affichage en liste' : 'Affichage en grille carrée'}
              aria-pressed={isSquare}
              title={isSquare ? 'Passer en 3 colonnes' : 'Afficher en grille carrée'}
              onClick={toggleLayout}
              style={
                isSquare
                  ? {
                      backgroundColor: 'color-mix(in srgb, var(--user-accent) 14%, transparent)',
                      borderColor: 'color-mix(in srgb, var(--user-accent) 40%, transparent)',
                      color: 'var(--user-accent)',
                    }
                  : undefined
              }
              className={`w-8 h-8 rounded-[9px] border flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer ${
                isSquare
                  ? ''
                  : 'bg-tray border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default'
              }`}
            >
              {isSquare ? <IconList size={15} stroke={1.75} /> : <IconGrid3x3 size={15} stroke={1.75} />}
            </button>

            {/* Rearrange toggle (IconDragDrop) */}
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
                setCrossMode(false);
                setSelectedCrossIds([]);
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
              <IconDragDrop size={15} stroke={1.75} />
            </button>

            {/* Create new category */}
            {onCreateCategory && (
              <button
                type="button"
                aria-label="Nouvelle catégorie"
                title="Créer une catégorie"
                onClick={openCreateModal}
                className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle text-ink-secondary hover:text-ink hover:border-border-default flex items-center justify-center transition-colors active:scale-[0.94] cursor-pointer"
              >
                <IconPlus size={15} stroke={1.75} />
              </button>
            )}
          </div>
        </div>

        <div ref={gridRef} className={gridClass}>
          {orderedCategories.map((cat, index) => {
            const isDragging = drag?.id === cat.id;
            const cardBase = isSquare
              ? 'aspect-square p-3.5'
              : 'px-4 py-3 flex items-center gap-3.5';

            if (rearranging) {
              return (
                <motion.div
                  key={cat.id}
                  layout
                  data-cat-id={cat.id}
                  transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                  tabIndex={0}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setCtxMenu({ cat, x: e.clientX, y: e.clientY });
                  }}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    dragIdRef.current = cat.id;
                    setDrag({
                      id: cat.id,
                      width: rect.width,
                      height: rect.height,
                      offsetX: e.clientX - rect.left,
                      offsetY: e.clientY - rect.top,
                      x: e.clientX,
                      y: e.clientY,
                    });
                  }}
                  onKeyDown={(e) => {
                    // Move by the real rendered column count, not a hardcoded 4:
                    // the square grid renders 2–5 columns depending on viewport width.
                    const template = gridRef.current
                      ? window.getComputedStyle(gridRef.current).gridTemplateColumns
                      : '';
                    const measured = template.split(' ').filter((part) => part.trim().length > 0).length;
                    const cols = Math.max(1, measured || (isSquare ? 4 : 1));
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      moveByKeyboard(index, -cols);
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      moveByKeyboard(index, cols);
                    } else if (e.key === 'ArrowLeft') {
                      e.preventDefault();
                      moveByKeyboard(index, -1);
                    } else if (e.key === 'ArrowRight') {
                      e.preventDefault();
                      moveByKeyboard(index, 1);
                    }
                  }}
                  className={`group relative rounded-[14px] border select-none touch-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--user-accent)] ${cardBase} ${
                    isDragging
                      ? 'bg-tray/60 border-dashed border-[var(--user-accent)]/50 opacity-35'
                      : 'bg-surface border-border-default cursor-grab active:cursor-grabbing hover:bg-surface-hover/50'
                  }`}
                >
                  {renderCardContent(cat, index)}
                </motion.div>
              );
            }

            const isCrossSelected = crossMode && selectedCrossIds.includes(cat.id);
            return (
              <motion.button
                key={cat.id}
                layout
                type="button"
                aria-pressed={crossMode ? isCrossSelected : undefined}
                transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                onClick={() =>
                  crossMode ? toggleCrossSelect(cat.id) : handleOpenCategory(cat.id)
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCtxMenu({ cat, x: e.clientX, y: e.clientY });
                }}
                style={
                  isCrossSelected
                    ? {
                        borderColor: 'var(--user-accent)',
                        backgroundColor: 'color-mix(in srgb, var(--user-accent) 10%, var(--surface))',
                      }
                    : undefined
                }
                className={`group w-full rounded-[14px] border transition-colors active:scale-[0.99] cursor-pointer ${cardBase} ${
                  isCrossSelected
                    ? ''
                    : 'bg-surface border-border-subtle hover:border-border-default hover:bg-surface-hover/50'
                }`}
              >
                {renderCardContent(cat, index)}
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Dragging ghost card */}
      {drag && draggedCat && (
        <div
          style={{
            position: 'fixed',
            left: drag.x - drag.offsetX,
            top: drag.y - drag.offsetY,
            width: drag.width,
            height: isSquare ? drag.height : undefined,
            zIndex: 75,
            pointerEvents: 'none',
          }}
          className={`rounded-[14px] bg-surface border border-[var(--user-accent)]/55 shadow-2xl scale-[1.02] ${
            isSquare ? 'p-3.5' : 'px-4 py-3 flex items-center gap-3.5'
          }`}
        >
          {renderCardContent(draggedCat, Math.max(0, draggedIdx))}
        </div>
      )}

      {/* Category right-click context menu */}
      {ctxMenu && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: Math.min(ctxMenu.x, window.innerWidth - 190),
            top: Math.min(ctxMenu.y, window.innerHeight - 110),
          }}
          className="z-50 w-44 rounded-[12px] bg-surface border border-border-default p-1.5 shadow-2xl"
        >
          {onUpdateCategory && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.cat;
                setCtxMenu(null);
                openEditModal(target);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[8px] text-[13px] text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors cursor-pointer text-left"
            >
              <IconPencil size={14} stroke={1.75} />
              Renommer
            </button>
          )}
          {onDeleteCategory && (
            <button
              type="button"
              onClick={() => {
                const target = ctxMenu.cat;
                setCtxMenu(null);
                setPendingDelete(target);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[8px] text-[13px] text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer text-left"
            >
              <IconTrash size={14} stroke={1.75} />
              Supprimer
            </button>
          )}
        </div>
      )}

      {/* Create / Rename category modal (instant close) */}
      {editorModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            editorModal.mode === 'create' ? 'Nouvelle catégorie' : 'Renommer la catégorie'
          }
          onClick={() => !submitting && setEditorModal(null)}
          className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              const trimmed = formName.trim();
              if (!trimmed || submitting) return;
              setSubmitting(true);
              setFormErr(null);
              try {
                if (editorModal.mode === 'create' && onCreateCategory) {
                  await onCreateCategory(trimmed, formColor);
                } else if (editorModal.mode === 'edit' && onUpdateCategory) {
                  await onUpdateCategory(editorModal.category.id, trimmed, formColor);
                }
                setEditorModal(null);
              } catch (err) {
                setFormErr(String(err));
              } finally {
                setSubmitting(false);
              }
            }}
            className="w-full max-w-sm rounded-[18px] bg-surface border border-border-default p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
                {editorModal.mode === 'create' ? 'Nouvelle catégorie' : 'Renommer la catégorie'}
              </h2>
              <button
                type="button"
                aria-label="Fermer"
                onClick={() => !submitting && setEditorModal(null)}
                className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover cursor-pointer"
              >
                <IconX size={15} stroke={1.75} />
              </button>
            </div>

            <div className="flex items-center gap-2.5 p-2.5 rounded-[12px] bg-tray border border-border-subtle">
              <span
                className="w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: `${formColor}24`,
                  color: formColor,
                }}
              >
                <IconTag size={16} stroke={1.75} />
              </span>
              <input
                type="text"
                autoFocus
                placeholder="Nom de la catégorie"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                className="flex-1 bg-transparent outline-none text-[13.5px] font-medium text-ink placeholder:text-ink-muted"
              />
            </div>

            <ColorPicker value={formColor} onChange={setFormColor} />

            {formErr && <div className="text-[12px] text-rose-400 break-words">{formErr}</div>}

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setEditorModal(null)}
                className="h-9 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={!formName.trim() || submitting}
                style={{ backgroundColor: formColor }}
                className="h-9 rounded-[10px] text-white text-[13px] font-medium transition-opacity hover:brightness-110 disabled:opacity-45 cursor-pointer"
              >
                {submitting
                  ? editorModal.mode === 'create'
                    ? 'Création…'
                    : 'Enregistrement…'
                  : editorModal.mode === 'create'
                    ? 'Créer'
                    : 'Enregistrer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete category confirmation modal */}
      {pendingDelete && onDeleteCategory && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Supprimer la catégorie"
          onClick={() => !deleting && setPendingDelete(null)}
          className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-[16px] bg-surface border border-rose-500/30 p-5 shadow-2xl flex flex-col items-center text-center gap-3"
          >
            <div className="w-11 h-11 rounded-[12px] bg-rose-500/12 border border-rose-500/25 flex items-center justify-center text-rose-500">
              <IconTrash size={20} stroke={1.75} />
            </div>
            <div className="space-y-1 w-full min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
                Supprimer cette catégorie ?
              </h2>
              <p className="text-[12.5px] text-ink-secondary leading-relaxed break-words">
                La catégorie{' '}
                <span className="font-medium text-ink break-all">{pendingDelete.name}</span> sera
                supprimée de kDrive (vos fichiers ne seront pas supprimés).
              </p>
            </div>
            <div className="w-full grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setPendingDelete(null)}
                className="h-9 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDeleteCategory()}
                className="h-9 rounded-[10px] bg-rose-500 hover:bg-rose-600 text-white text-[13px] font-medium transition-colors disabled:opacity-50 cursor-pointer"
              >
                {deleting ? 'Suppression…' : 'Supprimer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
