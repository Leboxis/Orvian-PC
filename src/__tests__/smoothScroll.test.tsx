import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useRef, type ReactNode } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

const { instances } = vi.hoisted(() => ({
  instances: [] as Array<{
    limit: number;
    wrapper: HTMLElement;
    resizes: number;
    resize: () => void;
    scrollToCalls: Array<{ target: number; opts?: { immediate?: boolean; force?: boolean } }>;
  }>,
}));

vi.mock('lenis', () => {
  class MockLenis {
    limit = 0;
    targetScroll = 0;
    animatedScroll = 0;
    isScrolling = false;
    velocity = 0;
    wrapper: HTMLElement;
    resizes = 0;
    scrollToCalls: Array<{ target: number; opts?: { immediate?: boolean; force?: boolean } }> = [];

    constructor(options: { wrapper: HTMLElement }) {
      this.wrapper = options.wrapper;
      instances.push(this);
    }

    get scroll() {
      return this.animatedScroll;
    }

    on() {}
    raf() {}

    resize() {
      this.resizes += 1;
      this.limit = Math.max(0, this.wrapper.scrollHeight - this.wrapper.clientHeight);
    }

    scrollTo(target: number, opts?: { immediate?: boolean; force?: boolean }) {
      this.scrollToCalls.push({ target, opts });
      // Mirrors Lenis: the target is clamped to the last measured limit.
      const next = Math.max(0, Math.min(target, this.limit));
      this.animatedScroll = next;
      this.targetScroll = next;
      this.wrapper.scrollTop = next;
    }

    destroy() {}
  }
  return { default: MockLenis };
});

vi.mock('motion/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('motion/react')>();
  return {
    ...actual,
    useReducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
});

import { SmoothScroll, useSmoothScroll } from '../components/SmoothScroll';

function Harness({
  scrollKey,
  height,
  children,
}: {
  scrollKey: string;
  height: number;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <SmoothScroll scrollRef={ref} scrollKey={scrollKey}>
      <div
        ref={(node) => {
          ref.current = node;
          if (!node) return;
          Object.defineProperty(node, 'clientHeight', { value: 500, configurable: true });
          Object.defineProperty(node, 'scrollHeight', { value: height, configurable: true });
        }}
        data-testid="scroller"
      >
        <div style={{ height }} />
      </div>
      {children}
    </SmoothScroll>
  );
}

function ApiCapture({
  api,
}: {
  api: { current: ReturnType<typeof useSmoothScroll> | null };
}) {
  api.current = useSmoothScroll();
  return null;
}

const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

describe('SmoothScroll position restore', () => {
  beforeEach(() => {
    instances.length = 0;
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: false,
        media: '',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores the saved offset after a non-scrollable view left Lenis at limit 0', async () => {
    const suffix = `${Date.now()}-${Math.random()}`;
    const folderKey = `restore-test:folder:${suffix}`;
    const parentKey = `restore-test:parent:${suffix}`;

    const view = render(<Harness scrollKey={parentKey} height={500} />);
    const scroller = screen.getByTestId('scroller');

    // Enter the tall folder; Lenis keeps the parent's stale limit (0).
    view.rerender(<Harness scrollKey={folderKey} height={4000} />);
    await act(async () => {
      await nextFrame();
    });

    // The user scrolls; the native listener persists the offset for this key.
    scroller.scrollTop = 2000;
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(2000);

    // Leave to the short parent, then come back to the folder.
    view.rerender(<Harness scrollKey={parentKey} height={500} />);
    await act(async () => {
      await nextFrame();
    });
    view.rerender(<Harness scrollKey={folderKey} height={4000} />);
    await act(async () => {
      await nextFrame();
    });

    expect(scroller.scrollTop).toBe(2000);
    // The fix measures the new content before restoring, so the target is not clamped.
    expect(instances.at(-1)?.resizes).toBeGreaterThan(0);
  });

  it('resyncs Lenis to native scroll position when scrolled while idle', async () => {
    const suffix = `${Date.now()}-${Math.random()}`;
    const key = `resync-test:${suffix}`;
    render(<Harness scrollKey={key} height={4000} />);
    const scroller = screen.getByTestId('scroller');

    await act(async () => {
      await nextFrame();
    });

    const instance = instances.at(-1)!;
    instance.scrollToCalls.length = 0;
    instance.resize();

    scroller.scrollTop = 750;
    fireEvent.scroll(scroller);

    expect(instance.scrollToCalls).toContainEqual({
      target: 750,
      opts: { immediate: true, force: true },
    });
  });

  it('exposes scroll offset, progress and velocity through useSmoothScroll', () => {
    const api: { current: ReturnType<typeof useSmoothScroll> | null } = { current: null };
    const key = `metrics-test:${Date.now()}-${Math.random()}`;
    render(
      <Harness scrollKey={key} height={4000}>
        <ApiCapture api={api} />
      </Harness>,
    );
    const scroller = screen.getByTestId('scroller');
    instances.at(-1)!.resize();

    scroller.scrollTop = 750;
    fireEvent.scroll(scroller);

    expect(api.current!.scrollY.get()).toBe(750);
    expect(api.current!.progress.get()).toBeCloseTo(750 / 3500);
    expect(Number.isFinite(api.current!.velocity.get())).toBe(true);
  });

  it('wakes the Lenis frame loop after an immediate programmatic scroll', () => {
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      rafQueue.push(callback);
      return rafQueue.length;
    });
    try {
      const api: { current: ReturnType<typeof useSmoothScroll> | null } = { current: null };
      const key = `immediate-raf-test:${Date.now()}-${Math.random()}`;
      render(
        <Harness scrollKey={key} height={4000}>
          <ApiCapture api={api} />
        </Harness>,
      );
      rafQueue.length = 0;

      api.current!.scrollTo(600, { immediate: true });

      expect(rafQueue.length).toBeGreaterThan(0);
    } finally {
      rafSpy.mockRestore();
    }
  });

  it('uses native instant scrolling when reduced motion is preferred', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: true,
        media: '(prefers-reduced-motion: reduce)',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    );
    const api: { current: ReturnType<typeof useSmoothScroll> | null } = { current: null };
    const key = `reduced-motion-test:${Date.now()}-${Math.random()}`;
    render(
      <Harness scrollKey={key} height={4000}>
        <ApiCapture api={api} />
      </Harness>,
    );
    const scroller = screen.getByTestId('scroller');
    const nativeScrollTo = vi.fn();
    scroller.scrollTo = nativeScrollTo as unknown as typeof scroller.scrollTo;

    api.current!.scrollTo(240, { immediate: true });

    expect(instances).toHaveLength(0);
    expect(nativeScrollTo).toHaveBeenCalledWith({ top: 240, behavior: 'auto' });
  });
});
