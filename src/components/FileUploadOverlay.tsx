import { IconCloudUpload, IconFile } from '@tabler/icons-react';
import { AnimatePresence, motion } from 'motion/react';

interface FileUploadOverlayProps {
  active: boolean;
  paths: string[];
  targetFolderName: string;
}

function baseName(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || p;
}

export function FileUploadOverlay({ active, paths, targetFolderName }: FileUploadOverlayProps) {
  const previewNames = paths.slice(0, 4).map(baseName);
  const extraCount = Math.max(0, paths.length - previewNames.length);

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          data-testid="file-upload-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-[80] pointer-events-none flex items-center justify-center p-6 bg-backdrop/70 backdrop-blur-[18px]"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ type: 'spring', stiffness: 440, damping: 32 }}
            className="w-full max-w-[460px] rounded-[20px] bg-surface border border-border-default p-4 shadow-popover"
          >
            <div
              className="rounded-[14px] border-2 border-dashed px-6 py-8 flex flex-col items-center text-center gap-3.5 bg-tray/85"
              style={{
                borderColor: 'var(--user-accent)',
              }}
            >
              <motion.div
                animate={{ y: [0, -4, 0] }}
                transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
                className="w-12 h-12 rounded-[14px] flex items-center justify-center"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--user-accent) 16%, transparent)',
                  border: '1px solid color-mix(in srgb, var(--user-accent) 34%, transparent)',
                  color: 'var(--user-accent)',
                }}
              >
                <IconCloudUpload size={24} stroke={1.75} />
              </motion.div>

              <div className="space-y-1">
                <div className="text-[15px] font-semibold tracking-[-0.015em] text-ink">
                  Déposez vos fichiers ici
                </div>
                <div className="text-[13px] text-ink-secondary">
                  Importer dans <span className="font-medium text-ink">{targetFolderName}</span>
                </div>
              </div>

              {previewNames.length > 0 && (
                <div className="w-full flex flex-col gap-1.5 pt-1">
                  <div className="flex items-center justify-center">
                    <span
                      className="px-2.5 py-0.5 rounded-full text-[11px] font-medium tabular-data"
                      style={{
                        backgroundColor: 'color-mix(in srgb, var(--user-accent) 14%, transparent)',
                        color: 'var(--user-accent)',
                      }}
                    >
                      {paths.length} {paths.length > 1 ? 'éléments sélectionnés' : 'élément sélectionné'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
                    {previewNames.map((name, idx) => (
                      <span
                        key={`${name}-${idx}`}
                        className="inline-flex items-center gap-1.5 max-w-[190px] h-7 px-2.5 rounded-[8px] bg-surface border border-border-subtle text-[12px] text-ink-secondary"
                      >
                        <IconFile size={13} stroke={1.75} className="shrink-0 text-ink-muted" />
                        <span className="truncate">{name}</span>
                      </span>
                    ))}
                    {extraCount > 0 && (
                      <span className="inline-flex items-center h-7 px-2.5 rounded-[8px] bg-surface-active text-[11.5px] font-medium text-ink-secondary tabular-data">
                        +{extraCount}
                      </span>
                    )}
                  </div>
                </div>
              )}

              <div className="text-[11.5px] text-ink-muted pt-0.5">
                Relâchez pour lancer l&apos;envoi vers kDrive
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
