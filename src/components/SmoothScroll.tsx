import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import Lenis from 'lenis';
import { type MotionValue, useMotionValue, useReducedMotion } from 'motion/react';
import { registerSessionResetHook } from '../stores/driveCache';

export type ScrollTarget = number | string | HTMLElement;

export type ScrollToOptions = {
  offset?: number;
  immediate?: boolean;
  duration?: number;
};

export interface SmoothScrollApi {
  lenis: Lenis | null;
  scrollY: MotionValue<number>;
  progress: MotionValue<number>;
  velocity: MotionValue<number>;
  scrollTo: (target: ScrollTarget, options?: ScrollToOptions) => void;
}

export type SmoothScrollContextValue = SmoothScrollApi;

const SmoothScrollContext = createContext<SmoothScrollApi | null>(null);

type ScrollSource = Window | HTMLElement;

function readMetrics(target: ScrollSource) {
  if (target instanceof Window) {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    return { y: window.scrollY, max };
  }
  return {
    y: target.scrollTop,
    max: Math.max(0, target.scrollHeight - target.clientHeight),
  };
}

function resolveTop(target: ScrollTarget, source: ScrollSource, offset = 0): number {
  if (typeof target === 'number') return target + offset;
  if (source instanceof Window) {
    const el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) return window.scrollY;
    return el.getBoundingClientRect().top + window.scrollY + offset;
  }
  const el = typeof target === 'string' ? source.querySelector(target) : target;
  if (!(el instanceof HTMLElement)) return source.scrollTop;
  return el.offsetTop + offset;
}

function useNativeScrollSync(
  enabled: boolean,
  getTarget: () => ScrollSource | null,
  scrollY: MotionValue<number>,
  progress: MotionValue<number>,
  velocity: MotionValue<number>,
) {
  useEffect(() => {
    if (!enabled) return;
    const target = getTarget();
    if (!target) return;
    let lastY = readMetrics(target).y;
    let lastT = performance.now();
    const onScroll = () => {
      const { y, max } = readMetrics(target);
      const now = performance.now();
      const dt = now - lastT || 16;
      scrollY.set(y);
      progress.set(max > 0 ? y / max : 0);
      velocity.set(((y - lastY) / dt) * 16);
      lastY = y;
      lastT = now;
    };
    onScroll();
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => target.removeEventListener('scroll', onScroll);
  }, [enabled, getTarget, scrollY, progress, velocity]);
}

export function useSmoothScroll(): SmoothScrollApi {
  const ctx = useContext(SmoothScrollContext);
  const reduce = useReducedMotion();
  const scrollY = useMotionValue(0);
  const progress = useMotionValue(0);
  const velocity = useMotionValue(0);
  const windowSource = useCallback((): ScrollSource => window, []);
  useNativeScrollSync(ctx === null, windowSource, scrollY, progress, velocity);

  const scrollTo = useCallback(
    (target: ScrollTarget, options?: ScrollToOptions) => {
      window.scrollTo({
        top: resolveTop(target, window, options?.offset),
        behavior: reduce || options?.immediate ? 'auto' : 'smooth',
      });
    },
    [reduce],
  );
  const fallback = useMemo<SmoothScrollApi>(
    () => ({ lenis: null, scrollY, progress, velocity, scrollTo }),
    [scrollY, progress, velocity, scrollTo],
  );

  return ctx ?? fallback;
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
  const reducedMotion = useReducedMotion();
  const scrollY = useMotionValue(0);
  const progress = useMotionValue(0);
  const velocity = useMotionValue(0);
  const lenisRef = useRef<Lenis | null>(null);
  const [lenisInstance, setLenisInstance] = useState<Lenis | null>(null);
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
    let lastY = wrapper.scrollTop;
    let lastT = performance.now();
    const onNativeScroll = () => {
      const { y, max } = readMetrics(wrapper);
      const now = performance.now();
      const dt = now - lastT || 16;
      scrollY.set(y);
      progress.set(max > 0 ? y / max : 0);
      if (!runningRef.current) velocity.set(((y - lastY) / dt) * 16);
      lastY = y;
      lastT = now;
      if (restoringRef.current) return;
      if (currentKeyRef.current) {
        setSavedScroll(currentKeyRef.current, y);
      }
      if (!runningRef.current && lenisRef.current) {
        lenisRef.current.scrollTo(y, { immediate: true, force: true });
      }
    };
    onNativeScroll();
    wrapper.addEventListener('scroll', onNativeScroll, { passive: true });
    return () => wrapper.removeEventListener('scroll', onNativeScroll);
  }, [scrollRef, scrollY, progress, velocity]);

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
    if (!enabled || reducedMotion || !wrapper) return;
    if (typeof window === 'undefined') return;

    let lenis: Lenis | null = null;
    try {
      lenis = new Lenis({
        wrapper,
        content: (wrapper.firstElementChild as HTMLElement) || wrapper,
        lerp: 0.1,
        smoothWheel: true,
        wheelMultiplier: 1.0,
        touchMultiplier: 1.5,
      });
    } catch {
      return;
    }

    lenisRef.current = lenis;
    setLenisInstance(lenis);
    // Motion values and saved offsets stay outside React state, so scrolling
    // never re-renders the file grid.
    lenis.on('scroll', (instance: Lenis) => {
      scrollY.set(instance.scroll);
      progress.set(instance.progress);
      velocity.set(instance.velocity);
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
      setLenisInstance(null);
    };
  }, [enabled, reducedMotion, scrollRef, scrollY, progress, velocity]);

  const scrollTo = useCallback(
    (target: ScrollTarget, options?: ScrollToOptions) => {
      const lenis = lenisRef.current;
      if (lenis && !reducedMotion) {
        lenis.scrollTo(target, {
          offset: options?.offset,
          duration: options?.duration,
          immediate: options?.immediate,
        });
      } else {
        const source = scrollRef.current ?? window;
        source.scrollTo({
          top: resolveTop(target, source, options?.offset),
          behavior: reducedMotion || options?.immediate ? 'auto' : 'smooth',
        });
      }
      startRafRef.current();
    },
    [reducedMotion, scrollRef],
  );

  const contextValue = useMemo<SmoothScrollApi>(
    () => ({ lenis: lenisInstance, scrollY, progress, velocity, scrollTo }),
    [lenisInstance, scrollY, progress, velocity, scrollTo],
  );

  return (
    <SmoothScrollContext.Provider value={contextValue}>
      {children}
    </SmoothScrollContext.Provider>
  );
}
