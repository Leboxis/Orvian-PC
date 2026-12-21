import { memo, useEffect, useRef } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconLoader2,
  IconSubtitlesAi,
  IconX,
} from '@tabler/icons-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useDriveStore } from '../stores/driveStore';
import {
  isSubtitleJobRunning,
  useSubtitleStore,
  type SubtitleJob,
} from '../stores/subtitleStore';

const MAX_VISIBLE_CARDS = 2;

const SubtitleToastCard = memo(function SubtitleToastCard({
  job,
  onCancel,
  onDismiss,
}: {
  job: SubtitleJob;
  onCancel: (fileId: number) => void;
  onDismiss: (fileId: number) => void;
}) {
  const reducedMotion = useReducedMotion();
  const running = isSubtitleJobRunning(job.stage);
  const done = job.stage === 'completed';
  const failed = job.stage === 'failed' || job.stage === 'cancelled';
  const indeterminate = running && (job.stage === 'queued' || job.stage === 'extracting_audio');
  const ratio = done ? 1 : Math.max(0, Math.min(1, job.percent / 100));

  return (
    <motion.div
      data-testid="subtitle-toast"
      role="status"
      title={job.error ? `${job.fileName} — ${job.error}` : job.fileName}
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.96, height: 0 }}
      animate={{ opacity: 1, y: 0, scale: 1, height: 'auto' }}
      exit={
        reducedMotion
          ? { opacity: 0 }
          : {
              opacity: 0,
              scale: 0.95,
              height: 0,
              transition: { duration: 0.2, ease: [0.23, 1, 0.32, 1] },
            }
      }
      transition={
        reducedMotion ? { duration: 0.1 } : { duration: 0.22, ease: [0.23, 1, 0.32, 1] }
      }
      className="overflow-hidden w-[292px] pt-2 first:pt-0"
    >
      <div
        className={`relative overflow-hidden rounded-[14px] bg-surface/95 backdrop-blur-md border shadow-[var(--shadow-popover)] pl-2.5 pr-2.5 pt-2 pb-2.5 flex items-center gap-2.5 ${
          failed ? 'border-rose-500/40' : done ? 'border-emerald-500/35' : 'border-border-default'
        }`}
      >
        <span
          className={`w-8 h-8 rounded-[9px] flex items-center justify-center shrink-0 ${
            failed
              ? 'bg-rose-500/12 text-rose-400'
              : done
                ? 'bg-emerald-500/12 text-emerald-400'
                : 'bg-tray text-ink-secondary'
          }`}
        >
          {done ? (
            <IconCheck size={16} stroke={2.4} />
          ) : failed ? (
            <IconAlertTriangle size={15} stroke={1.85} />
          ) : running ? (
            <IconLoader2 size={16} stroke={2} className="animate-spin" />
          ) : (
            <IconSubtitlesAi size={16} stroke={1.75} />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-semibold text-ink truncate leading-snug">
            {job.fileName}
          </div>
          <div
            className={`text-[11px] tabular-data truncate leading-snug mt-0.5 ${
              failed ? 'text-rose-400' : done ? 'text-emerald-400' : 'text-ink-muted'
            }`}
          >
            {job.stage === 'failed' && job.error ? job.error : job.detail}
          </div>
        </div>

        {running ? (
          <button
            type="button"
            aria-label="Annuler la génération des sous-titres"
            title="Annuler"
            onClick={() => onCancel(job.fileId)}
            className="w-6 h-6 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink transition-colors cursor-pointer shrink-0"
          >
            <IconX size={13} stroke={2} />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Fermer la notification"
            onClick={() => onDismiss(job.fileId)}
            className="w-6 h-6 rounded-full hover:bg-surface-hover flex items-center justify-center text-ink-muted hover:text-ink transition-colors cursor-pointer shrink-0"
          >
            <IconX size={13} stroke={2} />
          </button>
        )}

        <div className="absolute bottom-0 inset-x-0 h-[2.5px] bg-tray/70 overflow-hidden">
          <div
            className={`h-full w-full origin-left will-change-transform transition-transform duration-150 ease-linear ${
              indeterminate ? 'animate-pulse' : ''
            }`}
            style={{
              transform: `scaleX(${indeterminate ? 0.35 : ratio})`,
              backgroundColor: failed
                ? '#f43f5e'
                : done
                  ? '#10b981'
                  : 'var(--user-accent)',
            }}
          />
        </div>
      </div>
    </motion.div>
  );
});

/**
 * Background subtitle generation toast.
 * Kept strictly at `z-40` (below QuickLookModal `z-50` opaque video overlay)
 * so opening a video while generation runs never shows this toast in front of it.
 */
export const SubtitleToast = memo(function SubtitleToast({
  undoToastVisible = false,
}: {
  undoToastVisible?: boolean;
}) {
  const jobs = useSubtitleStore((s) => s.jobs);
  const cancelGeneration = useSubtitleStore((s) => s.cancelGeneration);
  const dismissJob = useSubtitleStore((s) => s.dismissJob);
  const hasBulkBar = useDriveStore((s) => s.selectedIds.size >= 2 || s.selectAllMode);
  const timersRef = useRef<Map<string, number>>(new Map());

  const visibleJobs = Object.values(jobs)
    .filter((j) => !j.dismissed)
    .sort((a, b) => {
      const ar = isSubtitleJobRunning(a.stage) ? 0 : 1;
      const br = isSubtitleJobRunning(b.stage) ? 0 : 1;
      return ar !== br ? ar - br : b.updatedAt - a.updatedAt;
    })
    .slice(0, MAX_VISIBLE_CARDS);

  useEffect(() => {
    const timers = timersRef.current;
    const activeKeys = new Set<string>();
    for (const job of Object.values(jobs)) {
      if (job.dismissed || isSubtitleJobRunning(job.stage)) continue;
      const key = `${job.fileId}:${job.stage}`;
      activeKeys.add(key);
      if (timers.has(key)) continue;
      const delay = job.stage === 'failed' ? 8000 : job.stage === 'completed' ? 3800 : 2200;
      const handle = window.setTimeout(() => {
        timers.delete(key);
        dismissJob(job.fileId);
      }, delay);
      timers.set(key, handle);
    }
    for (const [key, handle] of timers) {
      if (!activeKeys.has(key)) {
        window.clearTimeout(handle);
        timers.delete(key);
      }
    }
  }, [jobs, dismissJob]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const handle of timers.values()) window.clearTimeout(handle);
      timers.clear();
    };
  }, []);

  const bottomClass = undoToastVisible || hasBulkBar ? 'bottom-[68px]' : 'bottom-5';

  return (
    <div
      data-testid="subtitle-toast-layer"
      className={`fixed left-5 ${bottomClass} z-40 flex flex-col items-start pointer-events-none transition-[bottom] duration-150`}
    >
      <AnimatePresence initial={false}>
        {visibleJobs.map((job) => (
          <div key={job.fileId} className="pointer-events-auto">
            <SubtitleToastCard
              job={job}
              onCancel={(id) => void cancelGeneration(id)}
              onDismiss={dismissJob}
            />
          </div>
        ))}
      </AnimatePresence>
    </div>
  );
});
