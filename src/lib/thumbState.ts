import { registerSessionResetHook } from '../stores/driveCache';

// Bounded session memory of thumbnails that finished loading, so scrolling back
// to a previously seen area shows them immediately without growing unboundedly.
const MAX_LOADED_THUMBS = 4096;
const loadedThumbs = new Set<string>();

export function thumbWasLoaded(key: string): boolean {
  return loadedThumbs.has(key);
}

export function markThumbLoaded(key: string): void {
  if (loadedThumbs.has(key)) loadedThumbs.delete(key);
  loadedThumbs.add(key);
  if (loadedThumbs.size > MAX_LOADED_THUMBS) {
    const oldest = loadedThumbs.values().next().value;
    if (oldest !== undefined) loadedThumbs.delete(oldest);
  }
}

export function clearLoadedThumbs(): void {
  loadedThumbs.clear();
}

registerSessionResetHook(clearLoadedThumbs);
