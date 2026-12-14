import { openUrl } from '@tauri-apps/plugin-opener';
import { IconAlertTriangle, IconDownload, IconExternalLink, IconRefresh, IconX } from '@tabler/icons-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useUpdateStore } from '../stores/updateStore';

export function UpdateToast() {
  const status = useUpdateStore((s) => s.status);
  const version = useUpdateStore((s) => s.version);
  const progress = useUpdateStore((s) => s.progress);
  const error = useUpdateStore((s) => s.error);
  const dismissed = useUpdateStore((s) => s.dismissed);
  const installAndRestart = useUpdateStore((s) => s.installAndRestart);
  const checkForUpdate = useUpdateStore((s) => s.checkForUpdate);
  const dismiss = useUpdateStore((s) => s.dismiss);
  const reducedMotion = useReducedMotion();

  const visible =
    status === 'downloading' ||
    status === 'installing' ||
    ((status === 'available' || status === 'error') && !dismissed);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          role="status"
          initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.96 }}
          transition={
            reducedMotion
              ? { duration: 0.1 }
              : { type: 'spring', stiffness: 460, damping: 34 }
          }
          className="fixed top-14 right-5 z-[65] w-[320px] rounded-[14px] bg-surface/95 backdrop-blur-md border border-border-default shadow-[var(--shadow-popover)] p-3 flex flex-col gap-2.5"
        >
          {status === 'available' && (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-7 h-7 rounded-full flex items-center justify-center text-white shrink-0"
                    style={{ backgroundColor: 'var(--user-accent)' }}
                  >
                    <IconDownload size={14} stroke={2} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-ink truncate">
                      Mise à jour v{version} disponible
                    </div>
                    <div className="text-[11px] text-ink-muted">
                      Installation suivie d&apos;un redémarrage automatique
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Plus tard"
                  onClick={dismiss}
                  className="w-6 h-6 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
                >
                  <IconX size={13} stroke={1.75} />
                </button>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={dismiss}
                  className="h-7 px-2.5 rounded-[8px] bg-tray border border-border-subtle text-[12px] font-medium text-ink-secondary hover:text-ink cursor-pointer"
                >
                  Plus tard
                </button>
                <button
                  type="button"
                  onClick={() => void installAndRestart()}
                  style={{ backgroundColor: 'var(--user-accent)' }}
                  className="h-7 px-3 rounded-[8px] text-[12px] font-medium text-white hover:opacity-90 active:scale-[0.97] transition-[opacity,transform] cursor-pointer"
                >
                  Installer et redémarrer
                </button>
              </div>
            </>
          )}

          {(status === 'downloading' || status === 'installing') && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-ink">
                  {status === 'installing'
                    ? 'Installation et redémarrage…'
                    : `Téléchargement de v${version}…`}
                </span>
                {progress != null && (
                  <span className="tabular-data text-ink-secondary">{progress}%</span>
                )}
              </div>
              <div className="h-1.5 w-full rounded-full bg-tray overflow-hidden">
                <div
                  className="h-full rounded-full transition-[width] duration-150"
                  style={{
                    width: `${progress ?? 35}%`,
                    backgroundColor: 'var(--user-accent)',
                  }}
                />
              </div>
            </div>
          )}

          {status === 'error' && (
            <div className="flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <span className="w-6 h-6 rounded-full bg-rose-500/12 border border-rose-500/25 text-rose-500 flex items-center justify-center shrink-0 mt-0.5">
                  <IconAlertTriangle size={13} stroke={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-semibold text-ink">
                    Échec de la mise à jour
                  </div>
                  {error && (
                    <div
                      title={error}
                      className="text-[11px] text-ink-muted line-clamp-2 break-words mt-0.5"
                    >
                      {error}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Fermer"
                  onClick={dismiss}
                  className="w-6 h-6 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
                >
                  <IconX size={13} stroke={1.75} />
                </button>
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void openUrl('https://github.com/Leboxis/Orvian-PC/releases/latest').catch(
                      () => {},
                    )
                  }
                  className="h-7 px-2 rounded-[8px] bg-tray border border-border-subtle text-[11.5px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <IconExternalLink size={12} stroke={1.75} />
                  Release
                </button>
                <button
                  type="button"
                  onClick={() => void checkForUpdate(false)}
                  className="h-7 px-2.5 rounded-[8px] bg-tray border border-border-default text-[11.5px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <IconRefresh size={12} stroke={1.75} />
                  Réessayer
                </button>
              </div>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
