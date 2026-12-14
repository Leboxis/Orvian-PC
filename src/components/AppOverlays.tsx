import { memo, useState } from 'react';
import { IconAlertTriangle, IconRefresh, IconUpload, IconX } from '@tabler/icons-react';
import { motion } from 'motion/react';
import { useDriveStore } from '../stores/driveStore';

export function ApiErrorToast({
  message,
  retry,
  reducedMotion,
}: {
  message: string;
  retry?: () => void;
  reducedMotion: boolean;
}) {
  const hasBulkBar = useDriveStore((s) => s.selectedIds.size >= 2 || s.selectAllMode);
  return (
    <motion.div
      role="alert"
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
      transition={
        reducedMotion
          ? { duration: 0.1 }
          : { type: 'spring', stiffness: 460, damping: 34 }
      }
      className={`fixed left-1/2 -translate-x-1/2 z-[70] pl-2 pr-2 py-1.5 rounded-full bg-surface/95 backdrop-blur-md border border-rose-500/30 shadow-[var(--shadow-popover)] flex items-center gap-2.5 max-w-md transition-[bottom] duration-150 ${
        hasBulkBar ? 'bottom-[68px]' : 'bottom-5'
      }`}
    >
      <span className="w-6 h-6 rounded-full bg-rose-500/12 border border-rose-500/25 text-rose-500 flex items-center justify-center shrink-0">
        <IconAlertTriangle size={13.5} stroke={1.75} />
      </span>
      <span
        title={message}
        className="text-[12.5px] font-medium text-ink truncate"
      >
        {message}
      </span>
      {retry && (
        <button
          type="button"
          onClick={() => {
            useDriveStore.getState().clearApiError();
            retry();
          }}
          className="h-7 px-2.5 rounded-full bg-tray hover:bg-surface-hover border border-border-default hover:border-border-strong text-[12px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1 transition-colors active:scale-[0.96] cursor-pointer shrink-0"
        >
          <IconRefresh size={12.5} stroke={1.75} />
          <span>Réessayer</span>
        </button>
      )}
      <button
        type="button"
        aria-label="Fermer"
        onClick={() => useDriveStore.getState().clearApiError()}
        className="w-6 h-6 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink transition-colors active:scale-[0.94] cursor-pointer shrink-0"
      >
        <IconX size={13} stroke={1.75} />
      </button>
    </motion.div>
  );
}

export const UploadFab = memo(function UploadFab({
  onImport,
  reducedMotion,
}: {
  onImport: () => void;
  reducedMotion: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [pulse, setPulse] = useState(0);
  return (
    <motion.button
      type="button"
      aria-label="Importer"
      title="Importer des fichiers"
      onHoverStart={() => setHovered(true)}
      onHoverEnd={() => setHovered(false)}
      onClick={() => {
        setPulse((n) => n + 1);
        onImport();
      }}
      whileHover={reducedMotion ? undefined : { scale: 1.08, y: -2 }}
      whileTap={reducedMotion ? { opacity: 0.85 } : { scale: 0.91, y: 1 }}
      transition={{ type: 'spring', stiffness: 460, damping: 22, mass: 0.65 }}
      style={{ backgroundColor: 'var(--user-accent)' }}
      className="fixed bottom-5 right-5 z-40 w-11 h-11 rounded-full text-white shadow-lg flex items-center justify-center cursor-pointer overflow-visible gpu-layer"
    >
      {!reducedMotion && pulse > 0 && (
        <motion.span
          key={pulse}
          aria-hidden="true"
          initial={{ scale: 0.95, opacity: 0.45 }}
          animate={{ scale: 1.65, opacity: 0 }}
          transition={{ duration: 0.28, ease: [0.23, 1, 0.32, 1] }}
          style={{ borderColor: 'var(--user-accent)' }}
          className="pointer-events-none absolute inset-0 rounded-full border-2"
        />
      )}
      <motion.span
        key={pulse}
        animate={
          reducedMotion
            ? undefined
            : hovered
              ? { y: -2.5, rotate: -6, scale: 1.06 }
              : { y: 0, rotate: 0, scale: 1 }
        }
        initial={!reducedMotion && pulse > 0 ? { y: -6, opacity: 0.4, scale: 0.85 } : false}
        transition={{ type: 'spring', stiffness: 520, damping: 20, mass: 0.55 }}
        className="flex items-center justify-center"
      >
        <IconUpload size={18} stroke={2} />
      </motion.span>
    </motion.button>
  );
});
