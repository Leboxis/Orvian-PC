import { useEffect, useRef, useState } from 'react';
import { IconCheck, IconFolderPlus, IconPencil, IconX } from '@tabler/icons-react';
import { motion, useReducedMotion } from 'motion/react';

const FOLDER_COLORS = [
  '#FF007A',
  '#EF4444',
  '#F97316',
  '#F59E0B',
  '#10B981',
  '#06B6D4',
  '#389BFF',
  '#6366F1',
  '#8B5CF6',
  '#EC4899',
  '#64748B',
];

export interface PromptModalProps {
  open: boolean;
  mode: 'new-folder' | 'rename';
  title: string;
  placeholder: string;
  initialValue?: string;
  initialColor?: string;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (value: string, color?: string) => Promise<void> | void;
}

export function PromptModal({
  open,
  mode,
  title,
  placeholder,
  initialValue = '',
  initialColor = '#389BFF',
  submitLabel,
  onCancel,
  onSubmit,
}: PromptModalProps) {
  const [value, setValue] = useState(initialValue);
  const [color, setColor] = useState(initialColor);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    setColor(initialColor);
    setError(null);
    setSubmitting(false);

    const id = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (mode === 'rename' && initialValue) {
        const dot = initialValue.lastIndexOf('.');
        el.setSelectionRange(0, dot > 0 ? dot : initialValue.length);
      } else {
        el.select();
      }
    });
    return () => cancelAnimationFrame(id);
  }, [open, initialValue, mode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onCancel]);

  if (!open) return null;

  const trimmed = value.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(trimmed, mode === 'new-folder' ? color : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={() => !submitting && onCancel()}
      className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <motion.form
        initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: 6 }}
        animate={reducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 440, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-sm rounded-[18px] bg-surface border border-border-default p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0"
              style={
                mode === 'new-folder'
                  ? {
                      backgroundColor: `${color}24`,
                      color,
                    }
                  : {
                      backgroundColor: 'color-mix(in srgb, var(--user-accent) 16%, transparent)',
                      color: 'var(--user-accent)',
                    }
              }
            >
              {mode === 'new-folder' ? (
                <IconFolderPlus size={17} stroke={1.75} />
              ) : (
                <IconPencil size={16} stroke={1.75} />
              )}
            </span>
            <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink truncate">
              {title}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Fermer"
            disabled={submitting}
            onClick={onCancel}
            className="w-7 h-7 rounded-[8px] flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
          >
            <IconX size={15} stroke={1.75} />
          </button>
        </div>

        <div className="rounded-[12px] bg-tray border border-border-subtle focus-within:border-[var(--user-accent)] transition-colors px-3 py-2.5">
          <input
            ref={inputRef}
            type="text"
            placeholder={placeholder}
            value={value}
            disabled={submitting}
            onChange={(e) => setValue(e.target.value)}
            className="w-full bg-transparent outline-none text-[13.5px] font-medium text-ink placeholder:text-ink-muted"
          />
        </div>

        {mode === 'new-folder' && (
          <div className="space-y-1.5">
            <span className="text-[11.5px] font-medium text-ink-secondary">Couleur du dossier</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {FOLDER_COLORS.map((hex) => {
                const active = color.toUpperCase() === hex.toUpperCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Couleur ${hex}`}
                    onClick={() => setColor(hex)}
                    style={{ backgroundColor: hex }}
                    className="w-6 h-6 rounded-full flex items-center justify-center transition-transform active:scale-90 cursor-pointer border border-black/15"
                  >
                    {active && <IconCheck size={12} stroke={2.5} className="text-white drop-shadow" />}
                  </button>
                );
              })}
              <input
                type="color"
                aria-label="Couleur personnalisée du dossier"
                value={color}
                onChange={(e) => setColor(e.target.value.toUpperCase())}
                className="w-6 h-6 rounded-full bg-transparent border border-border-default cursor-pointer"
              />
            </div>
          </div>
        )}

        {error && (
          <p className="text-[12px] text-rose-400 break-words [overflow-wrap:anywhere]">{error}</p>
        )}

        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="h-9 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink hover:border-border-strong transition-colors active:scale-[0.98] cursor-pointer"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={!trimmed || submitting}
            style={{ backgroundColor: 'var(--user-accent)' }}
            className="h-9 rounded-[10px] text-white text-[13px] font-medium transition-opacity hover:brightness-110 active:scale-[0.98] disabled:opacity-45 cursor-pointer"
          >
            {submitting ? 'En cours…' : submitLabel}
          </button>
        </div>
      </motion.form>
    </div>
  );
}
