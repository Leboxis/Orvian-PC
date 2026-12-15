import { memo, useEffect, useRef, useState } from 'react';
import { IconCheck, IconX } from '@tabler/icons-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { classifyPreview, formatBytes, getExtension } from '../lib/format';
import { api, thumbUrl } from '../lib/tauri';
import { registerSessionResetHook } from '../stores/driveCache';
import { useDriveStore, type ActiveTransfer } from '../stores/driveStore';

const localThumbCache = new Map<string, string | null>();
registerSessionResetHook(() => localThumbCache.clear());
const MAX_LOCAL_THUMB_CACHE = 64;
function putLocalThumb(key: string, val: string | null) {
  if (localThumbCache.has(key)) localThumbCache.delete(key);
  localThumbCache.set(key, val);
  if (localThumbCache.size > MAX_LOCAL_THUMB_CACHE) {
    const oldest = localThumbCache.keys().next().value;
    if (oldest !== undefined) localThumbCache.delete(oldest);
  }
}
const MAX_CONCURRENT_UPLOAD_CARDS = 3;

function resolveLocalPath(tx: ActiveTransfer): string | null {
  if (tx.localPath) return tx.localPath;
  const paths = tx.localPaths;
  if (!paths || paths.length === 0) return null;
  const target = tx.name.toLowerCase();
  for (const p of paths) {
    const base = p.replace(/\\/g, '/').split('/').filter(Boolean).pop()?.toLowerCase();
    if (base === target) return p;
  }
  return paths[0];
}

function formatSpeed(bps: number | undefined): string | null {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return null;
  return `${formatBytes(bps)}/s`;
}

function badgePalette(name: string): { bg: string; fold: string; fg: string; label: string } {
  const ext = getExtension(name).toUpperCase().slice(0, 4) || 'FILE';
  const kind = classifyPreview(name);
  if (kind === 'pdf') {
    return {
      bg: 'rgba(239, 68, 68, 0.16)',
      fold: 'rgba(239, 68, 68, 0.34)',
      fg: '#F87171',
      label: 'PDF',
    };
  }
  if (kind === 'video') {
    return {
      bg: 'rgba(56, 189, 248, 0.16)',
      fold: 'rgba(56, 189, 248, 0.34)',
      fg: '#38BDF8',
      label: ext,
    };
  }
  if (kind === 'image') {
    return {
      bg: 'rgba(244, 114, 182, 0.16)',
      fold: 'rgba(244, 114, 182, 0.34)',
      fg: '#F472B6',
      label: ext,
    };
  }
  if (kind === 'audio') {
    return {
      bg: 'rgba(167, 139, 250, 0.16)',
      fold: 'rgba(167, 139, 250, 0.34)',
      fg: '#A78BFA',
      label: ext,
    };
  }
  if (kind === 'text') {
    return {
      bg: 'rgba(16, 185, 129, 0.16)',
      fold: 'rgba(16, 185, 129, 0.34)',
      fg: '#34D399',
      label: ext,
    };
  }
  return {
    bg: 'rgba(148, 163, 184, 0.16)',
    fold: 'rgba(148, 163, 184, 0.32)',
    fg: '#94A3B8',
    label: ext,
  };
}

const TransferAttachmentCard = memo(function TransferAttachmentCard({
  tx,
  onDismiss,
}: {
  tx: ActiveTransfer;
  onDismiss: (id: string) => void;
}) {
  const isUpload = tx.kind === 'upload';
  const localPath = isUpload ? resolveLocalPath(tx) : null;
  const previewKind = classifyPreview(tx.name);
  const remoteThumb =
    !isUpload &&
    tx.fileId != null &&
    (previewKind === 'image' || previewKind === 'video' || previewKind === 'pdf')
      ? thumbUrl(tx.fileId, previewKind === 'image', Boolean(tx.inTrash))
      : null;

  const [localThumb, setLocalThumb] = useState<string | null>(() =>
    localPath && localThumbCache.has(localPath) ? (localThumbCache.get(localPath) ?? null) : null,
  );
  const [imgErr, setImgErr] = useState(false);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    setImgErr(false);
  }, [remoteThumb, localPath]);

  useEffect(() => {
    if (!localPath) {
      setLocalThumb(null);
      return;
    }
    if (localThumbCache.has(localPath)) {
      setLocalThumb(localThumbCache.get(localPath) ?? null);
      return;
    }
    let cancelled = false;
    void api
      .getLocalThumbnail(localPath)
      .then((dataUrl) => {
        putLocalThumb(localPath, dataUrl ?? null);
        if (!cancelled) setLocalThumb(dataUrl ?? null);
      })
      .catch(() => {
        putLocalThumb(localPath, null);
      });
    return () => {
      cancelled = true;
    };
  }, [localPath]);

  const activeThumb = !imgErr ? (isUpload ? localThumb : remoteThumb) : null;

  const isDone = tx.status === 'completed';
  const isFailed = tx.status === 'failed' || tx.status === 'cancelled';
  const indeterminate = tx.status === 'running' && tx.total === 0;
  const ratio = isDone
    ? 1
    : tx.total > 0
      ? Math.min(1, Math.max(0, tx.loaded / tx.total))
      : 0;
  const pct = Math.round(ratio * 100);
  const speedText = tx.status === 'running' ? formatSpeed(tx.speedBps) : null;
  const sizeText = tx.total > 0 ? formatBytes(tx.total) : null;
  const palette = badgePalette(tx.name);

  let subtitle: string;
  if (isDone) {
    const verb = isUpload ? 'Envoyé' : 'Téléchargé';
    subtitle = sizeText ? `${verb} · ${sizeText}` : verb;
  } else if (tx.status === 'failed') {
    subtitle = isUpload ? "Échec de l'envoi" : 'Échec du téléchargement';
  } else if (tx.status === 'cancelled') {
    subtitle = 'Annulé';
  } else if (indeterminate) {
    subtitle = 'Préparation…';
  } else {
    const parts = [`${pct}%`];
    if (sizeText) parts.push(sizeText);
    if (speedText) parts.push(speedText);
    subtitle = parts.join(' · ');
  }

  return (
    <motion.div
      data-testid="transfer-toast"
      title={tx.error ? `${tx.name} — ${tx.error}` : tx.name}
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.96, height: 0 }}
      animate={{ opacity: 1, y: 0, scale: 1, height: 'auto' }}
      exit={
        reducedMotion
          ? { opacity: 0 }
          : { opacity: 0, scale: 0.95, height: 0, transition: { duration: 0.2, ease: [0.23, 1, 0.32, 1] } }
      }
      transition={
        reducedMotion
          ? { duration: 0.1 }
          : { duration: 0.24, ease: [0.23, 1, 0.32, 1] }
      }
      className="overflow-hidden w-[290px] pt-2 first:pt-0"
    >
      <div
        className={`relative overflow-hidden rounded-[16px] bg-surface border shadow-[var(--shadow-popover)] pl-2.5 pr-2.5 pt-2 pb-2.5 flex items-center gap-3 ${
          isFailed ? 'border-rose-500/40' : 'border-border-default'
        }`}
      >
        <div className="relative w-10 h-10 rounded-[10px] overflow-hidden shrink-0 flex items-center justify-center bg-tray">
          {activeThumb ? (
            <img
              src={activeThumb}
              alt={tx.name}
              onError={() => setImgErr(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div
              style={{ backgroundColor: palette.bg }}
              className="relative w-full h-full flex items-end justify-center pb-1.5"
            >
              <span
                aria-hidden="true"
                style={{ backgroundColor: palette.fold }}
                className="absolute top-0 right-0 w-3 h-3 rounded-bl-[4px]"
              />
              <span
                style={{ color: palette.fg }}
                className="text-[9.5px] font-bold tracking-[0.04em] leading-none"
              >
                {palette.label}
              </span>
            </div>
          )}
          {isDone && (
            <span className="absolute inset-0 bg-black/45 flex items-center justify-center">
              <IconCheck size={16} stroke={2.5} className="text-emerald-400" />
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-ink truncate leading-snug">
            {tx.name}
          </div>
          <div
            className={`text-[11.5px] tabular-data truncate leading-snug mt-0.5 ${
              isFailed ? 'text-rose-400' : isDone ? 'text-emerald-400' : 'text-ink-muted'
            }`}
          >
            {subtitle}
          </div>
        </div>

        {tx.status === 'running' ? (
          <button
            type="button"
            aria-label="Annuler le transfert"
            title="Annuler"
            onClick={() => void api.cancelTransfer(tx.id)}
            className="w-6 h-6 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink transition-colors cursor-pointer shrink-0"
          >
            <IconX size={13} stroke={2} />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Fermer la notification"
            onClick={() => onDismiss(tx.id)}
            className="w-6 h-6 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink transition-colors cursor-pointer shrink-0"
          >
            <IconX size={13} stroke={2} />
          </button>
        )}

        {/* GPU-composited fluid bottom progress bar */}
        <div className="absolute bottom-0 inset-x-0 h-[2.5px] bg-tray/70 overflow-hidden">
          <div
            className={`h-full w-full origin-left will-change-transform transition-transform duration-150 ease-linear ${
              indeterminate ? 'animate-pulse' : ''
            }`}
            style={{
              transform: `scaleX(${indeterminate ? 0.35 : ratio})`,
              backgroundColor: isFailed
                ? '#f43f5e'
                : isDone
                  ? '#10b981'
                  : 'var(--user-accent)',
            }}
          />
        </div>
      </div>
    </motion.div>
  );
});

export const TransferPill = memo(function TransferPill() {
  const transfers = useDriveStore((s) => s.transfers);
  const dismissTransfer = useDriveStore((s) => s.dismissTransfer);
  const hideUploadsForMedia = useDriveStore((s) => {
    if (s.quickLookId == null) return false;
    const active =
      s.quickLookAdHoc?.id === s.quickLookId
        ? s.quickLookAdHoc
        : s.items.find((i) => i.id === s.quickLookId);
    if (!active) return false;
    const kind = classifyPreview(active.name, active.mime_type);
    return kind === 'video' || kind === 'image';
  });
  const timersRef = useRef<Map<string, number>>(new Map());

  const all = Object.values(transfers);
  const uploads = all.filter((tx) => tx.kind === 'upload');
  const downloads = all.filter((tx) => tx.kind !== 'upload');
  const runningUploadsCount = uploads.filter((tx) => tx.status === 'running').length;

  // Schedule auto-dismiss ONCE per finished transfer id so unrelated progress
  // ticks never reset or stall pending dismissals.
  useEffect(() => {
    const timers = timersRef.current;
    const activeIds = new Set(all.map((tx) => tx.id));
    for (const [id, handle] of timers) {
      if (!activeIds.has(id)) {
        window.clearTimeout(handle);
        timers.delete(id);
      }
    }
    for (const tx of all) {
      if (tx.status === 'running' || timers.has(tx.id)) continue;
      const delay =
        tx.status === 'failed'
          ? 7000
          : runningUploadsCount > 0
            ? 900
            : 2400;
      const handle = window.setTimeout(() => {
        timers.delete(tx.id);
        dismissTransfer(tx.id);
      }, delay);
      timers.set(tx.id, handle);
    }
  }, [all, dismissTransfer, runningUploadsCount]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const handle of timers.values()) window.clearTimeout(handle);
      timers.clear();
    };
  }, []);

  // Preserve stable insertion order (no jumping between slots when a card finishes)
  // while capping upload cards to MAX_CONCURRENT_UPLOAD_CARDS (3).
  let visibleUploads = hideUploadsForMedia ? [] : uploads;
  if (visibleUploads.length > MAX_CONCURRENT_UPLOAD_CARDS) {
    const kept = new Set<string>();
    for (const tx of visibleUploads) {
      if (tx.status === 'running' && kept.size < MAX_CONCURRENT_UPLOAD_CARDS) {
        kept.add(tx.id);
      }
    }
    for (const tx of visibleUploads) {
      if (kept.size >= MAX_CONCURRENT_UPLOAD_CARDS) break;
      kept.add(tx.id);
    }
    visibleUploads = visibleUploads.filter((tx) => kept.has(tx.id));
  }

  const list = [...downloads, ...visibleUploads];
  if (list.length === 0) return null;

  return (
    <div className="fixed bottom-5 right-20 z-40 flex flex-col items-end pointer-events-auto">
      <AnimatePresence initial={false}>
        {list.map((tx) => (
          <TransferAttachmentCard key={tx.id} tx={tx} onDismiss={dismissTransfer} />
        ))}
      </AnimatePresence>
    </div>
  );
});
