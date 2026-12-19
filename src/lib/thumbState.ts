// Session-wide memory of thumbnails that finished loading, so scrolling back
// to a previously seen area shows them immediately (browser cache hit).
const loadedThumbs = new Set<string>();

export function thumbWasLoaded(key: string): boolean {
  return loadedThumbs.has(key);
}

export function markThumbLoaded(key: string): void {
  loadedThumbs.add(key);
}
