import { IconCheck, IconDownload, IconUpload, IconX } from '@tabler/icons-react';
import { api } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';

export function TransferPill() {
  const transfers = useDriveStore((s) => s.transfers);
  const dismissTransfer = useDriveStore((s) => s.dismissTransfer);

  const list = Object.values(transfers);
  if (list.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-5 z-40 flex flex-col gap-2 w-72">
      {list.map((tx) => {
        const pct = tx.total > 0 ? Math.min(100, Math.round((tx.loaded / tx.total) * 100)) : 0;
        const isDone = tx.status === 'completed';
        const isFailed = tx.status === 'failed' || tx.status === 'cancelled';

        return (
          <div
            key={tx.id}
            className="rounded-[12px] bg-surface border border-border-default p-3 shadow-xl flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {isDone ? (
                  <IconCheck size={14} stroke={2} className="text-emerald-400 shrink-0" />
                ) : tx.kind === 'upload' ? (
                  <IconUpload size={14} stroke={1.75} className="text-ink-secondary shrink-0" />
                ) : (
                  <IconDownload size={14} stroke={1.75} className="text-ink-secondary shrink-0" />
                )}
                <span className="text-[12.5px] font-medium text-ink truncate">{tx.name}</span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[11.5px] text-ink-secondary tabular-data">
                  {isDone ? '100%' : isFailed ? tx.status : `${pct}%`}
                </span>
                {tx.status === 'running' ? (
                  <button
                    type="button"
                    aria-label="Annuler le transfert"
                    onClick={() => void api.cancelTransfer(tx.id)}
                    className="w-5 h-5 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer"
                  >
                    <IconX size={12} stroke={2} />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label="Fermer la notification"
                    onClick={() => dismissTransfer(tx.id)}
                    className="w-5 h-5 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink cursor-pointer"
                  >
                    <IconX size={12} stroke={2} />
                  </button>
                )}
              </div>
            </div>

            <div className="h-1 w-full rounded-full bg-tray overflow-hidden">
              <div
                className="h-full rounded-full transition-[width] duration-100"
                style={{
                  width: `${isDone ? 100 : pct}%`,
                  backgroundColor: isFailed ? '#f43f5e' : 'var(--user-accent)',
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
