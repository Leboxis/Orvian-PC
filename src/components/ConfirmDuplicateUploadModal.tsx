import { useEffect } from 'react';
import { IconAlertTriangle, IconFile } from '@tabler/icons-react';
import { motion } from 'motion/react';

interface ConfirmDuplicateUploadModalProps {
  open: boolean;
  targetFolderName: string;
  duplicateNames: string[];
  totalCount: number;
  onCancel: () => void;
  onUploadAll: () => void;
  onSkipDuplicates?: () => void;
  nonDuplicateUploadStarted?: boolean;
}

export function ConfirmDuplicateUploadModal({
  open,
  targetFolderName,
  duplicateNames,
  totalCount,
  onCancel,
  onUploadAll,
  onSkipDuplicates,
  nonDuplicateUploadStarted = false,
}: ConfirmDuplicateUploadModalProps) {
  useEffect(() => {
    if (!open || duplicateNames.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, duplicateNames.length, onCancel]);

  if (!open || duplicateNames.length === 0) return null;

  const isSingleDuplicate = duplicateNames.length === 1;
  const nonDuplicateCount = Math.max(0, totalCount - duplicateNames.length);
  const canSkip =
    !nonDuplicateUploadStarted && nonDuplicateCount > 0 && Boolean(onSkipDuplicates);
  const previewNames = duplicateNames.slice(0, 5);
  const extraCount = Math.max(0, duplicateNames.length - previewNames.length);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Fichiers déjà présents"
      onClick={onCancel}
      className="fixed inset-0 z-[65] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 440, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-[16px] bg-surface border border-amber-500/30 p-5 shadow-2xl flex flex-col items-center text-center gap-3"
      >
        <div className="w-11 h-11 rounded-[12px] bg-amber-500/12 border border-amber-500/25 text-amber-500 flex items-center justify-center">
          <IconAlertTriangle size={20} stroke={1.75} />
        </div>

        <div className="space-y-1.5 w-full min-w-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-ink">
            {isSingleDuplicate
              ? 'Ce fichier existe déjà'
              : `${duplicateNames.length} fichiers existent déjà`}
          </h2>
          <p className="text-[12.5px] text-ink-secondary leading-relaxed break-words [overflow-wrap:anywhere]">
            {isSingleDuplicate && totalCount === 1 ? (
              <>
                <span className="font-medium text-ink break-all line-clamp-2">
                  {duplicateNames[0]}
                </span>{' '}
                est déjà présent dans{' '}
                <span className="font-medium text-ink">{targetFolderName}</span>. Souhaitez-vous
                quand même l&apos;importer ?
              </>
            ) : (
              <>
                {isSingleDuplicate ? 'Un fichier déposé existe déjà' : 'Ces fichiers existent déjà'}{' '}
                dans <span className="font-medium text-ink">{targetFolderName}</span>.
                {nonDuplicateCount > 0 && (
                  <>
                    {' '}
                    ({nonDuplicateCount}{' '}
                    {nonDuplicateCount > 1 ? 'nouveaux fichiers' : 'nouveau fichier'}{' '}
                    {nonDuplicateUploadStarted ? 'déjà en cours d’envoi' : 'sans conflit'})
                  </>
                )}
              </>
            )}
          </p>

          {(duplicateNames.length > 1 || totalCount > 1) && (
            <div className="mt-2 rounded-[10px] bg-tray border border-border-subtle px-2.5 py-2 text-left max-h-36 overflow-y-auto space-y-1">
              {previewNames.map((name, idx) => (
                <div
                  key={`${name}-${idx}`}
                  className="flex items-center gap-1.5 text-[12px] text-ink-secondary min-w-0"
                >
                  <IconFile size={13} stroke={1.75} className="shrink-0 text-amber-500/80" />
                  <span className="truncate" title={name}>
                    {name}
                  </span>
                </div>
              ))}
              {extraCount > 0 && (
                <div className="text-[11px] font-medium text-ink-muted pl-5 tabular-data">
                  +{extraCount} {extraCount > 1 ? 'autres doublons' : 'autre doublon'}
                </div>
              )}
            </div>
          )}
        </div>

        <div className={`w-full pt-2 flex flex-col gap-2`}>
          <div className="w-full grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="h-9 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink hover:border-border-strong transition-colors active:scale-[0.98] cursor-pointer"
            >
              {nonDuplicateUploadStarted ? 'Fermer' : 'Annuler'}
            </button>
            <button
              type="button"
              onClick={onUploadAll}
              style={{ backgroundColor: 'var(--user-accent)' }}
              className="h-9 rounded-[10px] text-white text-[13px] font-medium hover:brightness-110 transition-all active:scale-[0.98] cursor-pointer"
            >
              {nonDuplicateUploadStarted ? 'Importer les doublons' : 'Importer quand même'}
            </button>
          </div>
          {canSkip && (
            <button
              type="button"
              onClick={onSkipDuplicates}
              className="w-full h-9 rounded-[10px] bg-tray border border-border-default text-[12.5px] font-medium text-ink hover:border-border-strong hover:bg-surface-hover transition-colors active:scale-[0.98] cursor-pointer"
            >
              Ignorer les doublons ({nonDuplicateCount}{' '}
              {nonDuplicateCount > 1 ? 'fichiers' : 'fichier'})
            </button>
          )}
        </div>
      </motion.div>
    </div>
  );
}
