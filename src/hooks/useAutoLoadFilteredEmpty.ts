import { useEffect, useRef } from 'react';

export const MAX_AUTO_LOAD_EMPTY_PAGES = 3;

export interface AutoLoadFilteredEmptyParams {
  contextKey: string;
  visibleCount: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  onLoadMore: () => void;
  maxPages?: number;
}

export function useAutoLoadFilteredEmpty({
  contextKey,
  visibleCount,
  hasMore,
  loading,
  loadingMore,
  error,
  onLoadMore,
  maxPages = MAX_AUTO_LOAD_EMPTY_PAGES,
}: AutoLoadFilteredEmptyParams): void {
  const attemptsRef = useRef<{ key: string; count: number }>({ key: contextKey, count: 0 });
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (attemptsRef.current.key !== contextKey) {
      attemptsRef.current = { key: contextKey, count: 0 };
      inFlightRef.current = false;
    }
    if (loadingMore) {
      inFlightRef.current = false;
      return;
    }
    if (visibleCount > 0) {
      attemptsRef.current.count = 0;
      inFlightRef.current = false;
      return;
    }
    if (error) {
      inFlightRef.current = false;
      return;
    }
    if (!hasMore || loading || inFlightRef.current) return;
    if (attemptsRef.current.count >= maxPages) return;
    attemptsRef.current.count += 1;
    inFlightRef.current = true;
    onLoadMore();
  }, [contextKey, visibleCount, hasMore, loading, loadingMore, error, onLoadMore, maxPages]);
}
