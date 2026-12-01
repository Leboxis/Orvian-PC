import { createContext, useContext, useEffect, useRef, type ReactNode, type RefObject } from 'react';
import Lenis from 'lenis';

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
}

const savedScrollByKey = new Map<string, number>();

/**
 * beUI-compatible SmoothScroll provider backed by Lenis for 120Hz wheel/trackpad inertia.
 * Automatically disables itself when the user prefers reduced motion.
 * Persists and restores scroll positions per `scrollKey` (0 for newly visited views).
 */
export function SmoothScroll({ children, scrollRef, scrollKey, enabled = true }: SmoothScrollProps) {
  const lenisRef = useRef<Lenis | null>(null);
  const startRafRef = useRef<() => void>(() => {});
  const currentKeyRef = useRef<string | undefined>(scrollKey);
  const restoringRef = useRef(false);

  useEffect(() => {
    const wrapper = scrollRef.current;
    if (!wrapper) return;
    const onNativeScroll = () => {
      if (restoringRef.current) return;
      if (currentKeyRef.current) {
        savedScrollByKey.set(currentKeyRef.current, wrapper.scrollTop);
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
        duration: 0.72,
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
        savedScrollByKey.set(currentKeyRef.current, instance.scroll);
      }
    });

    if (currentKeyRef.current) {
      const target = savedScrollByKey.get(currentKeyRef.current) ?? 0;
      wrapper.scrollTop = target;
      lenis.scrollTo(target, { immediate: true, force: true });
    }

    let rafId = 0;
    let running = false;
    let idleFrames = 0;

    const tick = (time: number) => {
      lenis?.raf(time);
      const active = Boolean(lenis && (lenis.isScrolling || Math.abs(lenis.velocity) > 0.01));
      if (active) {
        idleFrames = 0;
        rafId = requestAnimationFrame(tick);
      } else if (idleFrames < 2) {
        idleFrames += 1;
        rafId = requestAnimationFrame(tick);
      } else {
        running = false;
        rafId = 0;
      }
    };

    const wake = () => {
      idleFrames = 0;
      if (!running) {
        running = true;
        rafId = requestAnimationFrame(tick);
      }
    };

    startRafRef.current = wake;
    wrapper.addEventListener('wheel', wake, { passive: true });
    wrapper.addEventListener('touchstart', wake, { passive: true });
    wrapper.addEventListener('touchmove', wake, { passive: true });

    return () => {
      startRafRef.current = () => {};
      wrapper.removeEventListener('wheel', wake);
      wrapper.removeEventListener('touchstart', wake);
      wrapper.removeEventListener('touchmove', wake);
      if (rafId) cancelAnimationFrame(rafId);
      lenis?.destroy();
      lenisRef.current = null;
    };
  }, [enabled, scrollRef]);

  const scrollTo = (target: number | string | HTMLElement, opts?: { immediate?: boolean }) => {
    lenisRef.current?.scrollTo(target, opts);
    if (!opts?.immediate) startRafRef.current();
  };

  // Provider value is intentionally stable: only imperative `scrollTo` is exposed.
  return (
    <SmoothScrollContext.Provider value={{ scrollTo }}>
      {children}
    </SmoothScrollContext.Provider>
  );
}
