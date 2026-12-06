import { useEffect } from 'react';
import { IconTrash, IconTrashX } from '@tabler/icons-react';
import { motion } from 'motion/react';

interface ConfirmTrashModalProps {
  items: { id: number; name: string }[];
  permanent?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmTrashModal({
  items,
  permanent = false,
  onCancel,
  onConfirm,
}: ConfirmTrashModalProps) {
  useEffect(() => {
    if (items.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter') {
        const target = e.target as HTMLElement | null;
        if (target instanceof HTMLButtonElement) return;
        e.preventDefault();
        onConfirm();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items.length, onCancel, onConfirm]);

  if (items.length === 0) return null;

  const isSingle = items.length === 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={permanent ? 'Confirmer la suppression définitive' : 'Confirmer la suppression'}
      onClick={onCancel}
      className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 440, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-sm rounded-[16px] bg-surface border p-5 shadow-2xl flex flex-col items-center text-center gap-3 ${
          permanent ? 'border-red-500/40' : 'border-rose-500/25'
        }`}
      >
        <div
          className={`w-11 h-11 rounded-[12px] flex items-center justify-center ${
            permanent
              ? 'bg-red-500/15 border border-red-500/35 text-red-500'
              : 'bg-rose-500/12 border border-rose-500/25 text-rose-500'
          }`}
        >
          {permanent ? <IconTrashX size={20} stroke={1.75} /> : <IconTrash size={20} stroke={1.75} />}
        </div>

        <div className="space-y-1 w-full min-w-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
            {permanent
              ? isSingle
                ? 'Supprimer définitivement ?'
                : `Supprimer définitivement ${items.length} éléments ?`
              : isSingle
                ? 'Supprimer cet élément ?'
                : `Supprimer ${items.length} éléments ?`}
          </h2>
          <p className="text-[12.5px] text-ink-secondary leading-relaxed break-words [overflow-wrap:anywhere]">
            {permanent ? (
              isSingle ? (
                <>
                  <span className="font-medium text-ink break-all line-clamp-2">
                    {items[0].name}
                  </span>{' '}
                  sera définitivement effacé de kDrive. Cette action est irréversible.
                </>
              ) : (
                'Les éléments sélectionnés seront définitivement effacés de kDrive. Cette action est irréversible.'
              )
            ) : isSingle ? (
              <>
                <span className="font-medium text-ink break-all line-clamp-2">
                  {items[0].name}
                </span>{' '}
                sera déplacé dans la corbeille.
              </>
            ) : (
              'Les éléments sélectionnés seront déplacés dans la corbeille.'
            )}
          </p>
        </div>

        <div className="w-full grid grid-cols-2 gap-2 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-9 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink hover:border-border-strong transition-colors active:scale-[0.98] cursor-pointer"
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`h-9 rounded-[10px] text-white text-[13px] font-medium transition-colors active:scale-[0.98] cursor-pointer ${
              permanent ? 'bg-red-600 hover:bg-red-700' : 'bg-rose-500 hover:bg-rose-600'
            }`}
          >
            {permanent ? 'Supprimer' : 'Supprimer'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
