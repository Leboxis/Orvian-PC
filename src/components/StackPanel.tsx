import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { IconCheck, IconChevronLeft, IconChevronRight, IconX } from '@tabler/icons-react';
import {
  AnimatePresence,
  MotionConfig,
  animate,
  motion,
  type PanInfo,
  useAnimate,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'motion/react';

export interface StackRow {
  id: string;
  label: string;
  detail?: string;
  to?: string;
  trailing?: ReactNode;
  action?: ReactNode;
  content?: ReactNode;
  onSelect?: () => void;
  selected?: boolean;
  checked?: boolean;
  tone?: 'default' | 'danger';
  disabled?: boolean;
}

export interface StackSection {
  title?: string;
  rows: StackRow[];
  footer?: string;
}

export interface StackPage {
  title: string;
  sections: StackSection[];
  footer?: ReactNode;
}

export interface StackPanelProps {
  pages: Record<string, StackPage>;
  root: string;
  onClose?: () => void;
  className?: string;
}

const PUSH = { type: 'spring', duration: 0.42, bounce: 0 } as const;
const HEIGHT = { type: 'spring', duration: 0.36, bounce: 0 } as const;
const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const PARALLAX = 0.3;
const POP_DISTANCE = 0.35;
const POP_VELOCITY = 500;

interface Origin {
  left: number;
  top: number;
  height: number;
  fontSize: number;
}

function Title({
  text,
  origin,
  direction,
  panel,
}: {
  text: string;
  origin: Origin | null;
  direction: 1 | -1;
  panel: HTMLElement | null;
}) {
  const [scope, run] = useAnimate<HTMLSpanElement>();
  const reduced = useReducedMotion();

  useLayoutEffect(() => {
    const el = scope.current;
    if (!(el && panel)) return;
    if (!origin || reduced) {
      run(
        el,
        { opacity: [0, 1], x: [direction * 24, 0] },
        { duration: reduced ? 0 : 0.28, ease: EASE_OUT },
      );
      return;
    }
    const box = panel.getBoundingClientRect();
    const own = el.getBoundingClientRect();
    const fontSize = Number.parseFloat(getComputedStyle(el).fontSize) || 15;
    const scale = origin.fontSize / fontSize;
    const dx = origin.left - (own.left - box.left);
    const dy = origin.top + origin.height / 2 - (own.top - box.top + own.height / 2);
    el.style.transform = `translateX(${dx}px) translateY(${dy}px) scale(${scale})`;
    run(el, { x: [dx, 0], y: [dy, 0], scale: [scale, 1], opacity: [1, 1] }, PUSH);
  }, [scope, run, origin, direction, panel, reduced]);

  return (
    <motion.span
      ref={scope}
      exit={{
        opacity: 0,
        x: direction * -40,
        transition: { duration: 0.18, ease: EASE_OUT },
      }}
      style={{ transformOrigin: 'left center' }}
      className="absolute inset-x-0 top-1/2 mx-auto w-fit max-w-[54%] -translate-y-1/2 truncate font-semibold text-[14.5px] tracking-[-0.01em] text-ink pointer-events-none"
    >
      {text}
    </motion.span>
  );
}

function Toggle({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="relative h-[22px] w-9 shrink-0 rounded-full transition-colors duration-200"
      style={{
        backgroundColor: on ? 'var(--user-accent)' : 'var(--bg-surface-active)',
      }}
    >
      <span
        className={`absolute top-0.5 left-0.5 size-[18px] rounded-full bg-white shadow-sm transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${
          on ? 'translate-x-3.5' : ''
        }`}
      />
    </span>
  );
}

function RowView({
  row,
  onOpen,
}: {
  row: StackRow;
  onOpen: (row: StackRow, label: HTMLElement) => void;
}) {
  const labelRef = useRef<HTMLSpanElement>(null);

  if (row.content) {
    return <div className="px-3 py-2.5">{row.content}</div>;
  }

  const interactive = Boolean((row.to || row.onSelect) && !row.disabled);
  const content = (
    <>
      <span
        ref={labelRef}
        className={`min-w-0 flex-1 truncate text-left text-[13.5px] ${
          row.tone === 'danger' ? 'text-rose-500 font-medium' : 'text-ink'
        }`}
      >
        {row.label}
      </span>
      {row.detail && (
        <span className="max-w-[46%] shrink-0 truncate text-[12.5px] text-ink-muted tabular-data">
          {row.detail}
        </span>
      )}
      {row.trailing}
      {row.checked !== undefined && <Toggle on={row.checked} />}
      {row.selected !== undefined && (
        <IconCheck
          aria-hidden="true"
          size={15}
          stroke={2.2}
          style={{ color: 'var(--user-accent)' }}
          className={`shrink-0 ${!row.selected ? 'invisible' : ''}`}
        />
      )}
      {row.to && (
        <IconChevronRight
          aria-hidden="true"
          size={15}
          stroke={1.75}
          className="-mr-1 shrink-0 text-ink-muted"
        />
      )}
    </>
  );

  const base = 'flex min-h-11 w-full items-center gap-2 px-3 py-2';
  if (!interactive) {
    return <div className={`${base} ${row.disabled ? 'opacity-50' : ''}`}>{content}</div>;
  }

  const className = `${base} outline-none transition-colors duration-150 hover:bg-surface-hover focus-visible:bg-surface-hover active:bg-surface-active cursor-pointer`;
  const onClick = () => {
    if (labelRef.current) {
      onOpen(row, labelRef.current);
    }
  };

  if (row.checked !== undefined) {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={row.checked}
        data-row={row.id}
        onClick={onClick}
        className={className}
      >
        {content}
      </button>
    );
  }

  const buttonEl = (
    <button
      type="button"
      aria-pressed={row.selected}
      data-row={row.id}
      onClick={onClick}
      className={`${className} ${row.action ? 'flex-1 min-w-0' : ''}`}
    >
      {content}
    </button>
  );

  if (row.action) {
    return (
      <div className="flex items-center">
        {buttonEl}
        <div className="pr-2 shrink-0 flex items-center">{row.action}</div>
      </div>
    );
  }

  return buttonEl;
}

function Page({
  page,
  onOpen,
  measureRef,
}: {
  page: StackPage;
  onOpen: (row: StackRow, label: HTMLElement) => void;
  measureRef?: (el: HTMLDivElement | null) => void;
}) {
  return (
    <div ref={measureRef} className="flex flex-col gap-4 px-3 pt-2.5 pb-4 max-h-[72vh] overflow-y-auto">
      {page.sections.map((section, index) => (
        <section key={section.title ?? index}>
          {section.title && (
            <h3 className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
              {section.title}
            </h3>
          )}
          <ul className="divide-y divide-border-subtle overflow-hidden rounded-[13px] bg-tray border border-border-subtle">
            {section.rows.map((row) => (
              <li key={row.id}>
                <RowView row={row} onOpen={onOpen} />
              </li>
            ))}
          </ul>
          {section.footer && (
            <p className="mt-1.5 px-3 text-[11.5px] text-ink-muted leading-relaxed">
              {section.footer}
            </p>
          )}
        </section>
      ))}
      {page.footer}
    </div>
  );
}

export function StackPanel({ pages, root, onClose, className = '' }: StackPanelProps) {
  const [stack, setStack] = useState<string[]>([root]);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [height, setHeight] = useState<number | 'auto'>('auto');
  const [busy, setBusy] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const openers = useRef<string[]>([]);

  const x = useMotionValue(0);
  const [width, setWidth] = useState(390);
  const underX = useTransform(x, (v) => -PARALLAX * (width - v));
  const shade = useTransform(x, [0, width], [0.14, 0]);

  const top = stack.at(-1) ?? root;
  const under = stack.length > 1 ? stack.at(-2) : undefined;
  const parent = under ? pages[under] : undefined;

  useEffect(() => {
    const body = bodyRef.current;
    if (!body || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => {
      if (body.clientWidth > 0) setWidth(body.clientWidth);
    });
    watch.observe(body);
    return () => {
      watch.disconnect();
      observer.current?.disconnect();
    };
  }, []);

  const measure = (el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!el || typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(() => {
      if (el.offsetHeight > 0) setHeight(el.offsetHeight);
    });
    observer.current.observe(el);
  };

  const push = (row: StackRow, label: HTMLElement) => {
    row.onSelect?.();
    if (!(row.to && pages[row.to]) || busy) return;
    const box = panelRef.current?.getBoundingClientRect();
    const rect = label.getBoundingClientRect();
    setOrigin(
      box && box.width > 0
        ? {
            left: rect.left - box.left,
            top: rect.top - box.top,
            height: rect.height,
            fontSize: Number.parseFloat(getComputedStyle(label).fontSize) || 13.5,
          }
        : null,
    );
    setDirection(1);
    setBusy(true);
    x.set(width);
    const to = row.to;
    openers.current.push(row.id);
    flushSync(() => setStack((s) => [...s, to]));
    void animate(x, 0, PUSH).then(() => setBusy(false));
    backRef.current?.focus({ preventScroll: true });
  };

  const pop = () => {
    if (stack.length < 2 || busy) return;
    setOrigin(null);
    setDirection(-1);
    setBusy(true);
    const opener = openers.current.pop();
    const hadFocus = panelRef.current?.contains(document.activeElement);
    void animate(x, width, { ...PUSH, duration: 0.34 }).then(() => {
      flushSync(() => setStack((s) => s.slice(0, -1)));
      x.set(0);
      setBusy(false);
      if (hadFocus && opener) {
        const rows = bodyRef.current?.querySelectorAll<HTMLElement>(
          `[data-row="${CSS.escape(opener)}"]`,
        );
        const row = [...(rows ?? [])].find((el) => !el.closest('[inert]'));
        row?.focus({ preventScroll: true });
      }
    });
  };

  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (x.get() > width * POP_DISTANCE || info.velocity.x > POP_VELOCITY) {
      pop();
    } else {
      void animate(x, 0, PUSH);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (stack.length > 1) pop();
      else onClose?.();
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={panelRef}
        onKeyDown={onKeyDown}
        onClick={(e) => e.stopPropagation()}
        className={`relative w-full max-w-[400px] overflow-hidden rounded-[20px] border border-border-default bg-surface shadow-2xl ${className}`}
      >
        <div className="relative z-10 flex h-12 items-center justify-between border-b border-border-subtle bg-surface px-2.5">
          <div className="flex items-center min-w-0 max-w-[34%]">
            <AnimatePresence initial={false}>
              {parent && (
                <motion.button
                  key="back"
                  ref={backRef}
                  type="button"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18 }}
                  onClick={pop}
                  className="relative z-10 flex max-w-full items-center gap-0.5 rounded-[9px] py-1 pr-2 pl-1 text-[13px] font-medium text-ink-secondary outline-none transition-colors duration-150 hover:bg-surface-hover hover:text-ink cursor-pointer"
                >
                  <IconChevronLeft aria-hidden="true" size={16} stroke={1.9} className="shrink-0" />
                  <span className="truncate">{parent.title}</span>
                </motion.button>
              )}
            </AnimatePresence>
          </div>

          <AnimatePresence initial={false}>
            <Title
              key={`${top}-${stack.length}`}
              direction={direction}
              origin={origin}
              panel={panelRef.current}
              text={pages[top]?.title ?? ''}
            />
          </AnimatePresence>

          {onClose && (
            <button
              type="button"
              aria-label="Fermer les réglages"
              onClick={onClose}
              className="relative z-10 w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
            >
              <IconX size={15} stroke={1.75} />
            </button>
          )}
        </div>

        <motion.div
          ref={bodyRef}
          animate={{ height }}
          transition={HEIGHT}
          className="relative overflow-hidden"
        >
          {under && pages[under] && (
            <motion.div
              key={`${under}-${stack.length - 1}`}
              aria-hidden="true"
              inert
              style={{ x: underX }}
              className="pointer-events-none absolute inset-x-0 top-0 bg-surface"
            >
              <Page onOpen={() => undefined} page={pages[under]} />
              <motion.div
                className="absolute inset-0 bg-black"
                style={{ opacity: shade }}
              />
            </motion.div>
          )}

          {pages[top] && (
            <motion.div
              key={`${top}-${stack.length}`}
              drag={stack.length > 1 && !busy ? 'x' : false}
              dragConstraints={{ left: 0, right: 0 }}
              dragDirectionLock
              dragElastic={{ left: 0, right: 1 }}
              dragMomentum={false}
              onDragEnd={onDragEnd}
              style={{
                x,
                boxShadow:
                  stack.length > 1 ? '-8px 0 24px -12px rgb(0 0 0 / 0.28)' : undefined,
              }}
              className="relative bg-surface"
            >
              <Page measureRef={measure} onOpen={push} page={pages[top]} />
            </motion.div>
          )}
        </motion.div>
      </div>
    </MotionConfig>
  );
}
