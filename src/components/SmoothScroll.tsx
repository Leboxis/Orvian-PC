import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import Lenis from 'lenis';

export interface SmoothScrollContextValue {
  scroll: number;
  progress: number;
  velocity: number;
  scrollTo: (target: number | string | HTMLElement, opts?: { immediate?: boolean }) => void;
}

const SmoothScrollContext = createContext<SmoothScrollContextValue>({
  scroll: 0,
  progress: 0,
  velocity: 0,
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
  const currentKeyRef = useRef<string | undefined>(scrollKey);
  const restoringRef = useRef(false);
  const [metrics, setMetrics] = useState({ scroll: 0, progress: 0, velocity: 0 });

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
    lenis.on('scroll', (instance: Lenis) => {
      if (!restoringRef.current && currentKeyRef.current) {
        savedScrollByKey.set(currentKeyRef.current, instance.scroll);
      }
      setMetrics({
        scroll: instance.scroll,
        progress: instance.progress,
        velocity: instance.velocity,
      });
    });

    if (currentKeyRef.current) {
      const target = savedScrollByKey.get(currentKeyRef.current) ?? 0;
      wrapper.scrollTop = target;
      lenis.scrollTo(target, { immediate: true, force: true });
    }

    let rafId = 0;
    const raf = (time: number) => {
      lenis?.raf(time);
      rafId = requestAnimationFrame(raf);
    };
    rafId = requestAnimationFrame(raf);

    return () => {
      cancelAnimationFrame(rafId);
      lenis?.destroy();
      lenisRef.current = null;
    };
  }, [enabled, scrollRef]);

  const scrollTo = (target: number | string | HTMLElement, opts?: { immediate?: boolean }) => {
    lenisRef.current?.scrollTo(target, opts);
  };

  return (
    <SmoothScrollContext.Provider value={{ ...metrics, scrollTo }}>
      {children}
    </SmoothScrollContext.Provider>
  );
}
