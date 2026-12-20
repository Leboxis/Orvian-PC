import type { FileItem, PagedFiles } from '../lib/tauri';
import type { NavView, SortField } from './driveTypes';

export interface CachedViewEntry {
  files: FileItem[];
  cursor: string | null;
  hasMore: boolean;
  totalCount?: number | null;
  totalComplete?: boolean;
  fetchedAt: number;
}

export const memoryViewCache = new Map<string, CachedViewEntry>();
export const inflightPrefetches = new Set<string>();
export const inflightSpecialPrefetches = new Map<string, Promise<PagedFiles | null>>();
let cacheGeneration = 0;

export function getCacheGeneration(): number {
  return cacheGeneration;
}

export function clearMemoryCache() {
  cacheGeneration += 1;
  memoryViewCache.clear();
  inflightPrefetches.clear();
  inflightSpecialPrefetches.clear();
}
export const MAX_MEMORY_VIEWS = 160;
export const VIEW_CACHE_TTL_MS = 45_000;
export const FAVORITES_INITIAL_LIMIT = 100;
export const FAVORITES_MORE_LIMIT = 200;
export const DEFAULT_ROOT_STORAGE_KEY = 'orvian:default-root';

export function activeCacheKey(view: NavView, categoryId: number | null): string {
  return view === 'categories' && categoryId != null ? `category:${categoryId}` : view;
}

export function cacheView(key: string, entry: Omit<CachedViewEntry, 'fetchedAt'>) {
  memoryViewCache.delete(key);
  memoryViewCache.set(key, { ...entry, fetchedAt: Date.now() });
  while (memoryViewCache.size > MAX_MEMORY_VIEWS) {
    const oldest = memoryViewCache.keys().next().value;
    if (oldest === undefined) break;
    memoryViewCache.delete(oldest);
  }
}

export function specialCacheKey(
  view: NavView,
  categoryId: number | null,
  sortBy: SortField,
  sortDir: 'asc' | 'desc',
): string {
  const base = activeCacheKey(view, categoryId);
  return sortBy === 'default' ? base : `${base}:${sortBy}:${sortDir}`;
}

export function sortItems(files: FileItem[], field: SortField, dir: 'asc' | 'desc'): FileItem[] {
  if (field === 'default') return files;
  const sign = dir === 'asc' ? 1 : -1;
  return [...files].sort((a, b) => {
    const dirOrder = (b.type === 'dir' ? 1 : 0) - (a.type === 'dir' ? 1 : 0);
    if (dirOrder !== 0) return dirOrder;
    let ord: number;
    switch (field) {
      case 'size':
        ord = (a.size ?? 0) - (b.size ?? 0);
        break;
      case 'added_at':
        ord = (a.added_at ?? a.created_at ?? 0) - (b.added_at ?? b.created_at ?? 0);
        break;
      case 'last_modified_at':
        ord = (a.last_modified_at ?? 0) - (b.last_modified_at ?? 0);
        break;
      case 'type':
        ord = (a.extension_type ?? '').localeCompare(b.extension_type ?? '');
        if (ord === 0) ord = a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
        break;
      default:
        ord = a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
    }
    return ord * sign;
  });
}

export function invalidateMemoryKeys(predicate: (key: string) => boolean) {
  cacheGeneration += 1;
  for (const key of Array.from(memoryViewCache.keys())) {
    if (predicate(key)) memoryViewCache.delete(key);
  }
  for (const key of Array.from(inflightPrefetches)) {
    if (predicate(key)) inflightPrefetches.delete(key);
  }
  for (const key of Array.from(inflightSpecialPrefetches.keys())) {
    if (predicate(key)) inflightSpecialPrefetches.delete(key);
  }
}

export function patchMemoryCacheFiles(updater: (files: FileItem[]) => FileItem[]) {
  for (const [key, entry] of memoryViewCache.entries()) {
    const next = updater(entry.files);
    if (next !== entry.files) {
      const hasCountDelta = next.length !== entry.files.length && entry.totalCount != null;
      const nextEntry: CachedViewEntry = hasCountDelta
        ? {
            ...entry,
            files: next,
            totalCount: Math.max(0, entry.totalCount! - (entry.files.length - next.length)),
          }
        : { ...entry, files: next };
      memoryViewCache.set(key, nextEntry);
    }
  }
}

const sessionResetHooks = new Set<() => void>();

export function registerSessionResetHook(fn: () => void) {
  sessionResetHooks.add(fn);
}

export function runSessionResetHooks() {
  for (const fn of sessionResetHooks) {
    try {
      fn();
    } catch {
      // ignore reset hook errors
    }
  }
}
