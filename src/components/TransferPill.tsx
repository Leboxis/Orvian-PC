import { useEffect } from 'react';
import { IconCheck, IconDownload, IconUpload, IconX } from '@tabler/icons-react';
import { api } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';

export function TransferPill() {
  const transfers = useDriveStore((s) => s.transfers);
  const dismissTransfer = useDriveStore((s) => s.dismissTransfer);

  const list = Object.values(transfers);

  useEffect(() => {
    const timers: number[] = [];
    for (const tx of list) {
      if (tx.status === 'completed' || tx.status === 'cancelled') {
        timers.push(window.setTimeout(() => dismissTransfer(tx.id), 3000));
      } else if (tx.status === 'failed') {
        // Failures stay long enough to be read, then clean themselves up.
        timers.push(window.setTimeout(() => dismissTransfer(tx.id), 8000));
      }
    }
    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
  }, [dismissTransfer, list]);

  if (list.length === 0) return null;

  return (
    <div className="fixed bottom-5 right-20 z-[70] flex flex-col gap-2 w-48 pointer-events-auto">
      {list.map((tx) => {
        const isDone = tx.status === 'completed';
        const isFailed = tx.status === 'failed' || tx.status === 'cancelled';
        const indeterminate = tx.status === 'running' && tx.total === 0;
        const pct = isDone
          ? 100
          : tx.total > 0
            ? Math.min(100, Math.round((tx.loaded / tx.total) * 100))
            : 0;

        return (
          <div
            key={tx.id}
            data-testid="transfer-toast"
            title={tx.error ? `${tx.name} — ${tx.error}` : tx.name}
            className={`h-9 px-3 rounded-full bg-surface/95 backdrop-blur-md border shadow-xl flex items-center gap-2.5 ${
              isFailed ? 'border-rose-500/40' : 'border-border-default'
            }`}
          >
            {isDone ? (
              <IconCheck size={14} stroke={2} className="text-emerald-400 shrink-0" />
            ) : tx.kind === 'upload' ? (
              <IconUpload size={14} stroke={1.75} className="text-ink-secondary shrink-0" />
            ) : (
              <IconDownload size={14} stroke={1.75} className="text-ink-secondary shrink-0" />
            )}

            <div className="h-1.5 flex-1 rounded-full bg-tray overflow-hidden">
              <div
                className={`h-full rounded-full transition-[width] duration-150 ${
                  indeterminate ? 'animate-pulse w-1/2' : ''
                }`}
                style={{
                  width: indeterminate ? undefined : `${pct}%`,
                  backgroundColor: isFailed
                    ? '#f43f5e'
                    : isDone
                      ? '#10b981'
                      : 'var(--user-accent)',
                }}
              />
            </div>

            {tx.status === 'running' ? (
              <button
                type="button"
                aria-label="Annuler le transfert"
                onClick={() => void api.cancelTransfer(tx.id)}
                className="w-4 h-4 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
              >
                <IconX size={11} stroke={2} />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Fermer la notification"
                onClick={() => dismissTransfer(tx.id)}
                className="w-4 h-4 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
              >
                <IconX size={11} stroke={2} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
