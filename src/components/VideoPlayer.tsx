import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconLoader2,
  IconMaximize,
  IconMinimize,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconSubtitles,
  IconSubtitlesAi,
  IconVolume,
  IconVolumeOff,
  IconX,
} from '@tabler/icons-react';
import { CopyButton } from './CopyButton';
import { MediaActions } from './MediaActions';
import { api, type Category } from '../lib/tauri';
import { findActiveCue, parseVtt, type VttCue } from '../lib/vtt';
import { usePrefsStore } from '../stores/prefsStore';
import { isSubtitleJobRunning, useSubtitleStore } from '../stores/subtitleStore';

interface VideoPlayerProps {
  fileId?: number;
  src: string;
  fallbackSrc?: string;
  title: string;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  categories?: Category[];
  assignedCategoryIds?: number[];
  onApplyCategories?: (nextIds: number[]) => Promise<void> | void;
  onClose?: () => void;
  onDownload?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
}

const SPEEDS = [1, 1.25, 1.5, 2, 0.5, 0.75];

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Untitled UI–styled VideoPlayer (`size="lg"`), rendered fullscreen inside the app window,
 * with automatic invisible ffmpeg transcode fallback and direct/transcode seeking.
 */
export function VideoPlayer({
  fileId,
  src,
  fallbackSrc,
  title,
  isFavorite = false,
  onToggleFavorite,
  categories = [],
  assignedCategoryIds = [],
  onApplyCategories,
  onClose,
  onDownload,
  onPrev,
  onNext,
  hasPrev = false,
  hasNext = false,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | null>(null);
  const probedRef = useRef<string | null>(null);

  const [activeSrc, setActiveSrc] = useState(src);
  const [usedFallback, setUsedFallback] = useState(false);
  const [seekOffset, setSeekOffset] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(() =>
    Boolean(usePrefsStore.getState().prefs.video_player?.muted),
  );
  const [volume, setVolume] = useState(() => {
    const saved = usePrefsStore.getState().prefs.video_player?.volume;
    return typeof saved === 'number' && Number.isFinite(saved)
      ? Math.max(0, Math.min(1, saved))
      : 1;
  });
  const [speed, setSpeed] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [controlsHovered, setControlsHovered] = useState(false);
  const [catMenuOpen, setCatMenuOpen] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(false);
  const [subtitleCues, setSubtitleCues] = useState<VttCue[]>([]);
  const [subtitlesLoadedFor, setSubtitlesLoadedFor] = useState<number | null>(null);
  const [subtitleNoticeError, setSubtitleNoticeError] = useState<string | null>(null);

  const [autoEnableSubtitles, setAutoEnableSubtitles] = useState(false);
  const autoEnableSubtitlesRef = useRef(false);
  autoEnableSubtitlesRef.current = autoEnableSubtitles;
  const vttFetchInflightRef = useRef<number | null>(null);
  const subtitleJob = useSubtitleStore((s) => (fileId != null ? s.jobs[fileId] : undefined));
  const subtitleReadyInfo = useSubtitleStore((s) => (fileId != null ? s.ready[fileId] : undefined));
  const subtitleRunning = isSubtitleJobRunning(subtitleJob?.stage);
  const hasSubtitlesReady =
    fileId != null && (Boolean(subtitleReadyInfo) || (subtitlesLoadedFor === fileId && subtitleCues.length > 0));

  useEffect(() => {
    setSubtitlesEnabled(false);
    setSubtitleCues([]);
    setSubtitlesLoadedFor(null);
    setSubtitleNoticeError(null);
    setAutoEnableSubtitles(false);
    autoEnableSubtitlesRef.current = false;
    vttFetchInflightRef.current = null;
    if (fileId == null) return;
    let cancelled = false;
    void api
      .getSubtitleStatus(fileId)
      .then((info) => {
        if (!cancelled && info) {
          useSubtitleStore.getState().setReadyInfo(info);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fileId]);

  useEffect(() => {
    if (
      fileId == null ||
      !subtitleReadyInfo ||
      subtitlesLoadedFor === fileId ||
      vttFetchInflightRef.current === fileId
    ) {
      return;
    }
    let cancelled = false;
    vttFetchInflightRef.current = fileId;
    void api
      .getSubtitleVtt(fileId)
      .then((raw) => {
        if (cancelled) return;
        if (!raw) {
          if (autoEnableSubtitlesRef.current) {
            autoEnableSubtitlesRef.current = false;
            setAutoEnableSubtitles(false);
          }
          return;
        }
        const parsed = parseVtt(raw);
        setSubtitleCues(parsed);
        setSubtitlesLoadedFor(fileId);
        if (autoEnableSubtitlesRef.current) {
          autoEnableSubtitlesRef.current = false;
          setAutoEnableSubtitles(false);
          if (parsed.length > 0) setSubtitlesEnabled(true);
        }
      })
      .catch(() => {
        if (!cancelled && autoEnableSubtitlesRef.current) {
          autoEnableSubtitlesRef.current = false;
          setAutoEnableSubtitles(false);
        }
      })
      .finally(() => {
        if (vttFetchInflightRef.current === fileId) {
          vttFetchInflightRef.current = null;
        }
      });
    return () => {
      cancelled = true;
      if (vttFetchInflightRef.current === fileId) {
        vttFetchInflightRef.current = null;
      }
    };
  }, [fileId, subtitleReadyInfo, subtitlesLoadedFor]);

  useEffect(() => {
    if (!subtitleJob) return;
    if (subtitleJob.stage === 'cancelled') {
      autoEnableSubtitlesRef.current = false;
      setAutoEnableSubtitles(false);
    } else if (subtitleJob.stage === 'failed' && autoEnableSubtitlesRef.current) {
      autoEnableSubtitlesRef.current = false;
      setAutoEnableSubtitles(false);
      setSubtitleNoticeError(subtitleJob.error || subtitleJob.detail || 'Échec des sous-titres.');
    }
  }, [subtitleJob]);

  const activeCue = useMemo(
    () => (subtitlesEnabled && subtitleCues.length > 0 ? findActiveCue(subtitleCues, currentTime) : null),
    [subtitlesEnabled, subtitleCues, currentTime],
  );

  const isTranscodeStream = activeSrc.includes('mode=transcode');

  const prevSrcRef = useRef(src);
  const mutedRef = useRef(muted);
  const volumeRef = useRef(volume);
  const speedRef = useRef(speed);
  mutedRef.current = muted;
  volumeRef.current = volume;
  speedRef.current = speed;

  useEffect(() => {
    if (prevSrcRef.current === src) return;
    prevSrcRef.current = src;
    setActiveSrc(src);
    setUsedFallback(false);
    setSeekOffset(0);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setPlaybackError(null);
    probedRef.current = null;
  }, [src]);

  // Bind src and start playback strictly inside a committed effect on a connected
  // DOM node so speculative/discarded React Suspense renders can never spawn a
  // detached ghost <video> playing audio in the background.
  const shouldAutoPlayRef = useRef(true);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !v.isConnected || !activeSrc) return;
    const autoPlay = shouldAutoPlayRef.current;
    shouldAutoPlayRef.current = true;
    v.pause();
    v.src = activeSrc;
    v.muted = mutedRef.current;
    v.volume = volumeRef.current;
    v.playbackRate = speedRef.current;
    if (autoPlay) void v.play()?.catch(() => {});
  }, [activeSrc]);

  // Release the media pipeline only on actual unmount (avoids redundant double v.load() when switching videos).
  useEffect(() => {
    return () => {
      const v = videoRef.current;
      if (!v) return;
      v.muted = true;
      v.volume = 0;
      v.pause();
      v.removeAttribute('src');
      v.load();
    };
  }, []);

  // Fragmented MP4 produced by ffmpeg has no duration in its header: ask the proxy
  // to probe the source once so seeking works on transcoded containers.
  const probeUrl = useMemo(
    () =>
      activeSrc.includes('mode=transcode')
        ? activeSrc.replace('mode=transcode', 'mode=probe').replace(/&start=[^&]*/g, '')
        : null,
    [activeSrc],
  );

  const [probeRetryTick, setProbeRetryTick] = useState(0);

  useEffect(() => {
    if (!probeUrl || probedRef.current === probeUrl) return;
    probedRef.current = probeUrl;
    const controller = new AbortController();
    let cancelled = false;
    void fetch(probeUrl, { signal: controller.signal })
      .then((res) => (res.ok ? res.text() : null))
      .then((text) => {
        if (cancelled) return;
        const seconds = text ? Number(text) : NaN;
        if (Number.isFinite(seconds) && seconds > 0) {
          setDuration(seconds);
        } else {
          probedRef.current = null;
        }
      })
      .catch(() => {
        if (probedRef.current === probeUrl) probedRef.current = null;
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [probeUrl, probeRetryTick]);

  const retryPlayback = useCallback(() => {
    setPlaybackError(null);
    probedRef.current = null;
    setProbeRetryTick((t) => t + 1);
    const v = videoRef.current;
    if (!v) return;
    v.load();
    void v.play()?.catch(() => {});
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const pendingTranscodeSeekRef = useRef(false);

  const commitSeek = useCallback(
    (targetSec: number) => {
      const clamped = Math.max(0, Math.min(duration || 0, targetSec));
      const v = videoRef.current;
      if (!v) return;
      if (isTranscodeStream) {
        shouldAutoPlayRef.current = !v.paused;
        pendingTranscodeSeekRef.current = true;
        v.pause();
        const base = activeSrc.replace(/([?&])start=[^&]*(&?)/g, (_, p, s) =>
          s ? p : '',
        );
        const sep = base.includes('?') ? '&' : '?';
        setSeekOffset(clamped);
        setCurrentTime(clamped);
        setActiveSrc(`${base}${sep}start=${clamped.toFixed(2)}`);
        return;
      }
      try {
        v.currentTime = clamped;
        setCurrentTime(clamped);
      } catch {
        // media not yet ready
      }
    },
    [activeSrc, duration, isTranscodeStream],
  );

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setControlsVisible(false), 2600);
  }, []);

  const toggleSubtitles = useCallback(() => {
    if (fileId == null) return;
    revealControls();
    setSubtitleNoticeError(null);
    if (hasSubtitlesReady && subtitlesLoadedFor === fileId) {
      setSubtitlesEnabled((prev) => !prev);
      return;
    }
    if (hasSubtitlesReady || subtitleRunning) {
      setAutoEnableSubtitles((prev) => {
        const next = !prev;
        autoEnableSubtitlesRef.current = next;
        return next;
      });
      return;
    }
    autoEnableSubtitlesRef.current = true;
    setAutoEnableSubtitles(true);
    void useSubtitleStore.getState().startGeneration(fileId, title);
  }, [fileId, hasSubtitlesReady, revealControls, subtitleRunning, subtitlesLoadedFor, title]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    revealControls();
    if (v.paused) {
      setPlaying(true);
      void v.play()?.catch(() => setPlaying(false));
    } else {
      v.pause();
      setPlaying(false);
    }
  }, [revealControls]);

  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;

  const skip = useCallback(
    (delta: number) => {
      commitSeek(currentTimeRef.current + delta);
    },
    [commitSeek],
  );

  const cycleSpeed = useCallback(() => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  }, [speed]);

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (videoRef.current) videoRef.current.muted = next;
    usePrefsStore.getState().setVideoAudio(volumeRef.current, next);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      // fullscreen blocked
    }
  }, []);

  const scrubCleanupRef = useRef<(() => void) | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const controlsVisibleRef = useRef(controlsVisible);
  controlsVisibleRef.current = controlsVisible;
  const lastActivityRef = useRef(0);

  useEffect(() => {
    revealControls();
    const onActivity = (e: MouseEvent | PointerEvent) => {
      const prev = lastPointerRef.current;
      if (prev && prev.x === e.clientX && prev.y === e.clientY) return;
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      const now = performance.now();
      if (controlsVisibleRef.current && now - lastActivityRef.current < 150) return;
      lastActivityRef.current = now;
      revealControls();
    };
    window.addEventListener('pointermove', onActivity, { passive: true, capture: true });
    window.addEventListener('mousemove', onActivity, { passive: true, capture: true });
    return () => {
      window.removeEventListener('pointermove', onActivity, { capture: true });
      window.removeEventListener('mousemove', onActivity, { capture: true });
    };
  }, [revealControls]);

  useEffect(() => {
    return () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      scrubCleanupRef.current?.();
      scrubCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
        revealControls();
      } else if (e.key.toLowerCase() === 'j') {
        e.preventDefault();
        skip(-10);
        revealControls();
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault();
        skip(10);
        revealControls();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleMute();
        revealControls();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key.toLowerCase() === 'c' && fileId != null) {
        e.preventDefault();
        toggleSubtitles();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fileId, revealControls, skip, toggleFullscreen, toggleMute, togglePlay, toggleSubtitles]);

  const seekFromPointer = (clientX: number, commit: boolean) => {
    const rect = progressRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || !duration) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const target = ratio * duration;
    setCurrentTime(target);
    if (!isTranscodeStream && videoRef.current) {
      videoRef.current.currentTime = target;
    }
    if (commit) commitSeek(target);
  };
  const seekFromPointerRef = useRef(seekFromPointer);
  seekFromPointerRef.current = seekFromPointer;

  const progressPct =
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
  const bufferedPct =
    duration > 0 ? Math.min(100, Math.max(0, (bufferedEnd / duration) * 100)) : 0;
  const showChrome = controlsVisible || !playing || isSeeking || catMenuOpen || controlsHovered;

  return (
    <div
      ref={containerRef}
      data-testid="video-player-container"
      className={`relative isolate w-full h-full bg-black flex items-center justify-center overflow-hidden select-none ${
        showChrome ? '' : 'cursor-none'
      }`}
    >
      <video
        ref={videoRef}
        aria-label={title}
        preload="auto"
        onClick={togglePlay}
        onDoubleClick={() => void toggleFullscreen()}
        onError={() => {
          if (fallbackSrc && !usedFallback) {
            videoRef.current?.pause();
            setUsedFallback(true);
            setSeekOffset(0);
            setPlaybackError(null);
            setActiveSrc(fallbackSrc);
          } else {
            setPlaybackError(
              'Le format, le réseau ou le serveur empêche la lecture de ce média.',
            );
            setPlaying(false);
          }
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (!isSeeking && !pendingTranscodeSeekRef.current) {
            setCurrentTime(seekOffset + v.currentTime);
          }
          if (v.buffered.length > 0 && !pendingTranscodeSeekRef.current) {
            setBufferedEnd(seekOffset + v.buffered.end(v.buffered.length - 1));
          }
        }}
        onLoadedMetadata={(e) => {
          pendingTranscodeSeekRef.current = false;
          const v = e.currentTarget;
          v.playbackRate = speed;
          v.volume = volume;
          v.muted = muted;
          // Transcode streams are fragmented: their duration is unknown or partial,
          // so the probed full duration stays authoritative.
          if (isTranscodeStream) return;
          const d = v.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        className={`relative z-0 w-full h-full object-contain ${
          showChrome ? 'cursor-pointer' : 'cursor-none'
        }`}
      />

      {playbackError && (
        <div className="absolute inset-0 z-30 bg-black/85 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <IconAlertTriangle size={30} stroke={1.6} className="text-rose-400" />
          <p className="text-[13.5px] font-medium text-white/90">
            Impossible de lire cette vidéo
          </p>
          <p className="text-[11.5px] text-white/50 max-w-md break-words [overflow-wrap:anywhere]">
            {playbackError}
          </p>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={retryPlayback}
              className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium transition-colors cursor-pointer"
            >
              Réessayer
            </button>
            {onDownload && (
              <button
                type="button"
                onClick={onDownload}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium transition-colors cursor-pointer"
              >
                Télécharger
              </button>
            )}
          </div>
        </div>
      )}

      {/* Always-accessible top edge strip to drag the window even when chrome is hidden */}
      <div data-tauri-drag-region className="absolute top-0 inset-x-0 h-4 z-10" />

      {/* Top auto-hiding app-fullscreen header bar */}
      <div
        data-tauri-drag-region
        className={`absolute top-0 inset-x-0 z-20 px-5 pt-4 pb-10 bg-gradient-to-b from-black/75 via-black/35 to-transparent flex items-center justify-between gap-4 transition-opacity duration-200 ${
          showChrome ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0" data-tauri-drag-region>
          <div className="text-[14px] font-medium text-white truncate drop-shadow-sm" data-tauri-drag-region>
            {title}
          </div>
          <div data-tauri-drag-region="false">
            <CopyButton value={title} variant="glass" />
          </div>
        </div>
        <div
          className="flex items-center gap-1.5 shrink-0"
          data-tauri-drag-region="false"
          onMouseEnter={() => setControlsHovered(true)}
          onMouseLeave={() => setControlsHovered(false)}
        >
          {onToggleFavorite && onApplyCategories && (
            <MediaActions
              isFavorite={isFavorite}
              onToggleFavorite={onToggleFavorite}
              categories={categories}
              assignedCategoryIds={assignedCategoryIds}
              onApplyCategories={onApplyCategories}
              onOpenChange={setCatMenuOpen}
            />
          )}
          {onDownload && (
            <button
              type="button"
              aria-label="Télécharger"
              title="Télécharger"
              onClick={onDownload}
              className="w-8 h-8 rounded-full bg-white/12 hover:bg-white/20 backdrop-blur-md text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <IconDownload size={15} stroke={1.75} />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              aria-label="Fermer l'aperçu"
              title="Fermer (Échap)"
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-white/12 hover:bg-white/20 backdrop-blur-md text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <IconX size={16} stroke={1.75} />
            </button>
          )}
        </div>
      </div>

      {/* Side prev/next media arrows (vertically centered, horizontal edges) */}
      {onPrev && hasPrev && (
        <button
          type="button"
          aria-label="Média précédent"
          title="Précédent (←)"
          onClick={(e) => {
            e.stopPropagation();
            onPrev();
          }}
          className={`absolute left-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-black/45 hover:bg-black/70 border border-white/15 backdrop-blur-md text-white flex items-center justify-center transition-[opacity,background-color,transform] duration-200 active:scale-95 cursor-pointer ${
            showChrome ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <IconChevronLeft size={18} stroke={2} />
        </button>
      )}
      {onNext && hasNext && (
        <button
          type="button"
          aria-label="Média suivant"
          title="Suivant (→)"
          onClick={(e) => {
            e.stopPropagation();
            onNext();
          }}
          className={`absolute right-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-black/45 hover:bg-black/70 border border-white/15 backdrop-blur-md text-white flex items-center justify-center transition-[opacity,background-color,transform] duration-200 active:scale-95 cursor-pointer ${
            showChrome ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <IconChevronRight size={18} stroke={2} />
        </button>
      )}

      {/* Untitled UI center frosted play button when paused */}
      {!playing && (
        <button
          type="button"
          aria-label="Reprendre la lecture"
          onClick={togglePlay}
          className="absolute z-20 w-16 h-16 rounded-full bg-white/20 hover:bg-white/30 backdrop-blur-md border border-white/30 text-white flex items-center justify-center shadow-2xl transition-transform hover:scale-105 active:scale-95 cursor-pointer"
        >
          <IconPlayerPlayFilled size={26} className="translate-x-0.5" />
        </button>
      )}

      {/* French AI subtitle cue overlay */}
      {activeCue && (
        <div
          data-testid="video-subtitle-cue"
          className={`pointer-events-none absolute inset-x-0 z-15 flex justify-center px-8 transition-[bottom] duration-200 ${
            showChrome ? 'bottom-24' : 'bottom-10'
          }`}
        >
          <span className="max-w-[82%] rounded-[7px] bg-black/75 px-3.5 py-1.5 text-center text-[clamp(14px,2.1vw,22px)] font-medium leading-snug text-white shadow-lg whitespace-pre-line backdrop-blur-[2px]">
            {activeCue.text}
          </span>
        </div>
      )}

      {/* Subtle inline status chip while generating from inside the player or on error */}
      {fileId != null &&
        ((subtitleRunning && autoEnableSubtitles) || subtitleNoticeError) && (
          <div
            role="status"
            className={`absolute left-1/2 -translate-x-1/2 z-25 flex items-center gap-2 rounded-full bg-black/75 border border-white/15 backdrop-blur-md px-3 py-1.5 text-[12px] text-white/90 shadow-lg transition-[bottom] duration-200 ${
              showChrome ? 'bottom-20' : 'bottom-6'
            }`}
          >
            {subtitleRunning ? (
              <>
                <IconLoader2 size={13} stroke={2} className="animate-spin shrink-0" />
                <span className="tabular-data whitespace-nowrap">
                  {subtitleJob?.detail || 'Génération des sous-titres FR…'}
                </span>
                <button
                  type="button"
                  aria-label="Annuler la génération des sous-titres"
                  onClick={() => {
                    autoEnableSubtitlesRef.current = false;
                    setAutoEnableSubtitles(false);
                    void useSubtitleStore.getState().cancelGeneration(fileId);
                  }}
                  className="w-4 h-4 rounded-full hover:bg-white/20 flex items-center justify-center cursor-pointer"
                >
                  <IconX size={11} stroke={2} />
                </button>
              </>
            ) : (
              <>
                <IconAlertTriangle size={13} stroke={2} className="text-rose-400 shrink-0" />
                <span className="max-w-sm truncate">{subtitleNoticeError}</span>
                <button
                  type="button"
                  aria-label="Fermer"
                  onClick={() => setSubtitleNoticeError(null)}
                  className="w-4 h-4 rounded-full hover:bg-white/20 flex items-center justify-center cursor-pointer"
                >
                  <IconX size={11} stroke={2} />
                </button>
              </>
            )}
          </div>
        )}

      {/* Untitled UI bottom control bar (`size="lg"`) */}
      <div
        data-testid="video-controls-bar"
        className={`absolute bottom-0 inset-x-0 z-20 px-5 pb-4 pt-12 bg-gradient-to-t from-black/85 via-black/45 to-transparent transition-opacity duration-200 ${
          showChrome ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div
          onMouseEnter={() => setControlsHovered(true)}
          onMouseLeave={() => setControlsHovered(false)}
          className="flex items-center gap-3.5 rounded-[12px] bg-white/10 backdrop-blur-md border border-white/15 px-3.5 py-2"
        >
          <button
            type="button"
            aria-label={playing ? 'Pause' : 'Lecture'}
            onClick={togglePlay}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-white hover:bg-white/15 transition-colors active:scale-95 cursor-pointer shrink-0"
          >
            {playing ? <IconPlayerPauseFilled size={16} /> : <IconPlayerPlayFilled size={16} />}
          </button>

          <span className="text-[12px] font-medium text-white/90 tabular-data shrink-0">
            {fmtTime(currentTime)}
            <span className="text-white/50"> / {fmtTime(duration)}</span>
          </span>

          {/* Interactive Untitled UI progress track */}
          <div
            ref={progressRef}
            role="slider"
            aria-label="Position de lecture"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration || 0)}
            aria-valuenow={Math.round(currentTime)}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              const pointerId = e.pointerId;
              scrubCleanupRef.current?.();
              setIsSeeking(true);
              seekFromPointerRef.current(e.clientX, false);
              const move = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return;
                seekFromPointerRef.current(ev.clientX, false);
              };
              const finish = (ev: PointerEvent, commit: boolean) => {
                if (ev.pointerId !== pointerId) return;
                setIsSeeking(false);
                if (commit) seekFromPointerRef.current(ev.clientX, true);
                cleanup();
              };
              const onUp = (ev: PointerEvent) => finish(ev, true);
              const onCancel = (ev: PointerEvent) => finish(ev, false);
              const cleanup = () => {
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', onUp);
                window.removeEventListener('pointercancel', onCancel);
                if (scrubCleanupRef.current === cleanup) scrubCleanupRef.current = null;
              };
              scrubCleanupRef.current = cleanup;
              window.addEventListener('pointermove', move);
              window.addEventListener('pointerup', onUp);
              window.addEventListener('pointercancel', onCancel);
            }}
            className="group relative flex-1 h-5 flex items-center cursor-pointer touch-none"
          >
            <div className="relative w-full h-1.5 group-hover:h-2 rounded-full bg-white/20 overflow-hidden transition-[height] duration-120">
              <div
                style={{ width: `${bufferedPct}%` }}
                className="absolute inset-y-0 left-0 bg-white/25 rounded-full"
              />
              <div
                style={{ width: `${progressPct}%` }}
                className="absolute inset-y-0 left-0 bg-white rounded-full"
              />
            </div>
            <div
              style={{ left: `${progressPct}%` }}
              className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white shadow-md opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none"
            />
          </div>

          {/* Volume + inline slider */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-label={muted ? 'Activer le son' : 'Couper le son'}
              onClick={toggleMute}
              className="w-8 h-8 rounded-[8px] flex items-center justify-center text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
            >
              {muted || volume === 0 ? (
                <IconVolumeOff size={17} stroke={1.75} />
              ) : (
                <IconVolume size={17} stroke={1.75} />
              )}
            </button>
            <input
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => {
                const val = Number(e.target.value);
                setVolume(val);
                setMuted(val === 0);
                if (videoRef.current) {
                  videoRef.current.volume = val;
                  videoRef.current.muted = val === 0;
                }
                usePrefsStore.getState().setVideoAudio(val, val === 0);
              }}
              className="w-16 h-1 accent-white cursor-pointer"
            />
          </div>

          {/* AI French Subtitles toggle */}
          {fileId != null && (
            <button
              type="button"
              aria-label="Sous-titres IA (FR)"
              aria-pressed={subtitlesEnabled}
              title={
                subtitleRunning
                  ? `${subtitleJob?.detail || 'Génération des sous-titres FR…'}`
                  : hasSubtitlesReady
                    ? subtitlesEnabled
                      ? 'Masquer les sous-titres FR (C)'
                      : 'Afficher les sous-titres FR (C)'
                    : 'Générer et afficher les sous-titres IA en français (C)'
              }
              onClick={toggleSubtitles}
              className={`relative h-8 min-w-8 px-1.5 rounded-[8px] flex items-center justify-center gap-1 transition-colors active:scale-95 cursor-pointer shrink-0 ${
                subtitlesEnabled
                  ? 'bg-white text-black'
                  : 'text-white/90 hover:text-white hover:bg-white/15'
              }`}
            >
              {subtitleRunning ? (
                <IconLoader2 size={15} stroke={2} className="animate-spin" />
              ) : subtitlesEnabled ? (
                <IconSubtitles size={16} stroke={1.9} />
              ) : (
                <IconSubtitlesAi size={16} stroke={1.75} />
              )}
              {subtitleRunning && (
                <span className="text-[10.5px] font-semibold tabular-data leading-none">
                  {subtitleJob?.percent ?? 0}%
                </span>
              )}
              {!subtitleRunning && hasSubtitlesReady && !subtitlesEnabled && (
                <span
                  aria-hidden="true"
                  style={{ backgroundColor: 'var(--user-accent)' }}
                  className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
                />
              )}
            </button>
          )}

          {/* Speed cycling button */}
          <button
            type="button"
            aria-label="Vitesse de lecture"
            onClick={cycleSpeed}
            className="h-7 px-2 rounded-[7px] text-[12px] font-medium tabular-data text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer shrink-0"
          >
            {speed}x
          </button>

          {/* Fullscreen toggle */}
          <button
            type="button"
            aria-label="Plein écran"
            onClick={() => void toggleFullscreen()}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer shrink-0"
          >
            {isFullscreen ? (
              <IconMinimize size={16} stroke={1.75} />
            ) : (
              <IconMaximize size={16} stroke={1.75} />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
