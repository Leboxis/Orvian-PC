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
  enabled?: boolean;
}

/**
 * beUI-compatible SmoothScroll provider backed by Lenis for 120Hz wheel/trackpad inertia.
 * Automatically disables itself when the user prefers reduced motion.
 */
export function SmoothScroll({ children, scrollRef, enabled = true }: SmoothScrollProps) {
  const lenisRef = useRef<Lenis | null>(null);
  const [metrics, setMetrics] = useState({ scroll: 0, progress: 0, velocity: 0 });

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
      setMetrics({
        scroll: instance.scroll,
        progress: instance.progress,
        velocity: instance.velocity,
      });
    });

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
