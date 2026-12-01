import { useEffect, useState } from 'react';
import { IconFolderFilled, IconX } from '@tabler/icons-react';
import { motion, useReducedMotion } from 'motion/react';
import { ColorPicker } from './ColorPicker';

interface FolderColorModalProps {
  open: boolean;
  folderName: string;
  initialColor: string;
  onCancel: () => void;
  onConfirm: (color: string) => Promise<void> | void;
}

export function FolderColorModal({
  open,
  folderName,
  initialColor,
  onCancel,
  onConfirm,
}: FolderColorModalProps) {
  const [color, setColor] = useState(initialColor);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    setColor(initialColor || '#FF007A');
    setSubmitting(false);
    setError(null);
  }, [open, initialColor]);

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

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onConfirm(color);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Couleur du dossier"
      onClick={() => !submitting && onCancel()}
      className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <motion.div
        initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94, y: 6 }}
        animate={reducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 440, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-[18px] bg-surface border border-border-default p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-[9px] bg-tray flex items-center justify-center shrink-0">
              <IconFolderFilled size={20} style={{ color }} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink truncate">
                Couleur du dossier
              </h2>
              <p className="text-[11.5px] text-ink-muted truncate">{folderName}</p>
            </div>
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

        <ColorPicker value={color} onChange={setColor} />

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
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            style={{ backgroundColor: 'var(--user-accent)' }}
            className="h-9 rounded-[10px] text-white text-[13px] font-medium transition-opacity hover:brightness-110 active:scale-[0.98] disabled:opacity-45 cursor-pointer"
          >
            {submitting ? 'Application…' : 'Appliquer'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
