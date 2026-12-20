import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import Lenis from 'lenis';
import { registerSessionResetHook } from '../stores/driveCache';

export interface SmoothScrollContextValue {
  scrollTo: (target: number | string | HTMLElement, opts?: { immediate?: boolean }) => void;
}

const SmoothScrollContext = createContext<SmoothScrollContextValue>({
  scrollTo: () => {},
});

export function useSmoothScroll() {
  return useContext(SmoothScrollContext);
}

interface SmoothScrollProps {
  children: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  scrollKey?: string;
  enabled?: boolean;
  syncRef?: MutableRefObject<((top: number) => void) | null>;
}

const savedScrollByKey = new Map<string, number>();
registerSessionResetHook(() => savedScrollByKey.clear());
const MAX_SAVED_SCROLL_KEYS = 64;
function setSavedScroll(key: string, val: number) {
  if (savedScrollByKey.has(key)) savedScrollByKey.delete(key);
  savedScrollByKey.set(key, val);
  if (savedScrollByKey.size > MAX_SAVED_SCROLL_KEYS) {
    const oldest = savedScrollByKey.keys().next().value;
    if (oldest !== undefined) savedScrollByKey.delete(oldest);
  }
}

/**
 * beUI-compatible SmoothScroll provider backed by Lenis for 120Hz wheel/trackpad inertia.
 * Automatically disables itself when the user prefers reduced motion.
 * Persists and restores scroll positions per `scrollKey` (0 for newly visited views).
 */
export function SmoothScroll({ children, scrollRef, scrollKey, enabled = true, syncRef }: SmoothScrollProps) {
  const lenisRef = useRef<Lenis | null>(null);
  const startRafRef = useRef<() => void>(() => {});
  const currentKeyRef = useRef<string | undefined>(scrollKey);
  const restoringRef = useRef(false);
  const runningRef = useRef(false);

  const syncPosition = useCallback(
    (top: number) => {
      const wrapper = scrollRef.current;
      if (wrapper) wrapper.scrollTop = top;
      lenisRef.current?.scrollTo(top, { immediate: true, force: true });
      if (currentKeyRef.current) setSavedScroll(currentKeyRef.current, top);
    },
    [scrollRef],
  );

  useEffect(() => {
    if (!syncRef) return;
    syncRef.current = syncPosition;
    return () => {
      if (syncRef.current === syncPosition) syncRef.current = null;
    };
  }, [syncRef, syncPosition]);

  useEffect(() => {
    const wrapper = scrollRef.current;
    if (!wrapper) return;
    const onNativeScroll = () => {
      if (restoringRef.current) return;
      if (currentKeyRef.current) {
        setSavedScroll(currentKeyRef.current, wrapper.scrollTop);
      }
      if (!runningRef.current && lenisRef.current) {
        lenisRef.current.scrollTo(wrapper.scrollTop, { immediate: true, force: true });
      }
    };
    wrapper.addEventListener('scroll', onNativeScroll, { passive: true });
    return () => wrapper.removeEventListener('scroll', onNativeScroll);
  }, [scrollRef]);

  useEffect(() => {
    currentKeyRef.current = scrollKey;
    const wrapper = scrollRef.current;
    if (!scrollKey || !wrapper) return;

    const target = savedScrollByKey.get(scrollKey) ?? 0;
    restoringRef.current = true;

    const applyTarget = () => {
      wrapper.scrollTop = target;
      // Lenis still holds the previous view's limit (often 0 for a short folder).
      // Without a fresh measure, scrollTo would clamp the restored offset to 0.
      lenisRef.current?.resize();
      lenisRef.current?.scrollTo(target, { immediate: true, force: true });
    };

    applyTarget();
    const rafId = requestAnimationFrame(() => {
      applyTarget();
      restoringRef.current = false;
    });
    return () => {
      cancelAnimationFrame(rafId);
      restoringRef.current = false;
    };
  }, [scrollKey, scrollRef]);

  useEffect(() => {
    const wrapper = scrollRef.current;
    if (!enabled || !wrapper) return;
    if (typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    let lenis: Lenis | null = null;
    try {
      lenis = new Lenis({
        wrapper,
        content: (wrapper.firstElementChild as HTMLElement) || wrapper,
        duration: 0.52,
        easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
        smoothWheel: true,
        wheelMultiplier: 1.0,
        touchMultiplier: 1.5,
      });
    } catch {
      return;
    }

    lenisRef.current = lenis;
    // Only persist scroll offsets: no React state is updated per frame, so scrolling
    // never re-renders the file grid. Context consumers use `scrollTo` imperatively.
    lenis.on('scroll', (instance: Lenis) => {
      if (!restoringRef.current && currentKeyRef.current) {
        setSavedScroll(currentKeyRef.current, instance.scroll);
      }
    });

    if (currentKeyRef.current) {
      const target = savedScrollByKey.get(currentKeyRef.current) ?? 0;
      wrapper.scrollTop = target;
      lenis.resize();
      lenis.scrollTo(target, { immediate: true, force: true });
    }

    let rafId = 0;
    let running = false;
    let idleMs = 0;
    let lastFrameTime: number | null = null;
    let wakeTime = 0;
    let virtualTime = 1;
    lenis.raf(virtualTime);

    const tick = (time: number) => {
      const dt =
        lastFrameTime === null
          ? Math.min(Math.max(time - wakeTime, 4), 16.67)
          : Math.min(Math.max(time - lastFrameTime, 0), 50);
      lastFrameTime = time;
      virtualTime += dt;
      lenis?.raf(virtualTime);
      const active = Boolean(lenis && (lenis.isScrolling || Math.abs(lenis.velocity) > 0.01));
      if (active) {
        idleMs = 0;
        rafId = requestAnimationFrame(tick);
      } else if (idleMs < 150) {
        idleMs += dt;
        rafId = requestAnimationFrame(tick);
      } else {
        running = false;
        runningRef.current = false;
        lastFrameTime = null;
        rafId = 0;
      }
    };

    const wake = () => {
      idleMs = 0;
      if (!running) {
        running = true;
        runningRef.current = true;
        wakeTime = performance.now();
        lastFrameTime = null;
        rafId = requestAnimationFrame(tick);
      }
    };

    startRafRef.current = wake;
    wrapper.addEventListener('wheel', wake, { passive: true });
    wrapper.addEventListener('touchstart', wake, { passive: true });
    wrapper.addEventListener('touchmove', wake, { passive: true });

    return () => {
      startRafRef.current = () => {};
      runningRef.current = false;
      wrapper.removeEventListener('wheel', wake);
      wrapper.removeEventListener('touchstart', wake);
      wrapper.removeEventListener('touchmove', wake);
      if (rafId) cancelAnimationFrame(rafId);
      lenis?.destroy();
      lenisRef.current = null;
    };
  }, [enabled, scrollRef]);

  const scrollTo = useCallback((target: number | string | HTMLElement, opts?: { immediate?: boolean }) => {
    lenisRef.current?.scrollTo(target, opts);
    if (!opts?.immediate) startRafRef.current();
  }, []);

  const contextValue = useMemo(() => ({ scrollTo }), [scrollTo]);

  return (
    <SmoothScrollContext.Provider value={contextValue}>
      {children}
    </SmoothScrollContext.Provider>
  );
}
