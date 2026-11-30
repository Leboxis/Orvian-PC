import { useEffect, useRef, useState } from 'react';
import {
  IconAdjustments,
  IconArrowLeft,
  IconArrowRight,
  IconMaximize,
  IconMinimize,
  IconPictureInPicture,
  IconPlayerPause,
  IconPlayerPlay,
  IconRewindBackward10,
  IconRewindForward10,
  IconVolume,
  IconVolumeOff,
} from '@tabler/icons-react';
import { usePrefsStore } from '../stores/prefsStore';

interface VideoPlayerProps {
  src: string;
  fallbackSrc?: string;
  title: string;
}

const ALL_CONTROLS: { id: string; label: string }[] = [
  { id: 'play', label: 'Lecture / Pause' },
  { id: 'skip_back', label: '-10s' },
  { id: 'skip_forward', label: '+10s' },
  { id: 'volume', label: 'Volume' },
  { id: 'speed', label: 'Vitesse' },
  { id: 'pip', label: 'Picture-in-Picture' },
  { id: 'fullscreen', label: 'Plein écran' },
];

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function VideoPlayer({ src, fallbackSrc, title }: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hideTimer = useRef<number | null>(null);

  const vp = usePrefsStore((s) => s.prefs.video_player);
  const updatePrefs = usePrefsStore((s) => s.updatePrefs);

  const [activeSrc, setActiveSrc] = useState(src);
  const [usedFallback, setUsedFallback] = useState(false);
  const [seekOffset, setSeekOffset] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [speed, setSpeed] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [configOpen, setConfigOpen] = useState(false);

  const isTranscodeStream = activeSrc.includes('mode=transcode');

  useEffect(() => {
    setActiveSrc(src);
    setUsedFallback(false);
    setSeekOffset(0);
    setCurrentTime(0);
    setDuration(0);
  }, [src]);

  const commitSeek = (targetSec: number) => {
    const v = videoRef.current;
    if (!v) return;
    if (isTranscodeStream) {
      const base = activeSrc.replace(/&start=[^&]*/g, '');
      setSeekOffset(targetSec);
      setCurrentTime(targetSec);
      setActiveSrc(`${base}&start=${targetSec.toFixed(2)}`);
      return;
    }
    try {
      v.currentTime = targetSec;
      setCurrentTime(targetSec);
    } catch {
      // ignore if media not yet ready
    }
  };

  const patchVideoPrefs = (patch: Partial<typeof vp>) => {
    void updatePrefs({ video_player: { ...vp, ...patch } });
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play();
      setPlaying(true);
    } else {
      v.pause();
      setPlaying(false);
    }
  };

  const skip = (delta: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + delta));
  };

  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  const togglePiP = async () => {
    const v = videoRef.current;
    if (!v || !('pictureInPictureEnabled' in document)) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await v.requestPictureInPicture();
      }
    } catch {
      // PiP not supported on current media
    }
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      setIsFullscreen(false);
    } else {
      await el.requestFullscreen();
      setIsFullscreen(true);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'j') {
        e.preventDefault();
        skip(-10);
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault();
        skip(10);
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        setMuted((m) => {
          if (videoRef.current) videoRef.current.muted = !m;
          return !m;
        });
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        void togglePiP();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const revealControls = () => {
    setControlsVisible(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    if (vp.auto_hide && !configOpen) {
      hideTimer.current = window.setTimeout(() => setControlsVisible(false), 2400);
    }
  };

  const toggleControlItem = (id: string) => {
    const has = vp.controls_order.includes(id);
    const next = has
      ? vp.controls_order.filter((c) => c !== id)
      : [...vp.controls_order, id];
    patchVideoPrefs({ controls_order: next });
  };

  const moveControl = (id: string, dir: -1 | 1) => {
    const idx = vp.controls_order.indexOf(id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= vp.controls_order.length) return;
    const next = [...vp.controls_order];
    [next[idx], next[target]] = [next[target], next[idx]];
    patchVideoPrefs({ controls_order: next });
  };

  const renderControl = (id: string) => {
    const btn =
      'w-8 h-8 rounded-[8px] flex items-center justify-center text-white/90 hover:text-white hover:bg-white/12 transition-colors active:scale-[0.94] cursor-pointer';
    switch (id) {
      case 'play':
        return (
          <button key={id} type="button" aria-label={playing ? 'Pause' : 'Lecture'} onClick={togglePlay} className={btn}>
            {playing ? <IconPlayerPause size={16} stroke={1.75} /> : <IconPlayerPlay size={16} stroke={1.75} />}
          </button>
        );
      case 'skip_back':
        return (
          <button key={id} type="button" aria-label="Reculer de 10 secondes" onClick={() => skip(-10)} className={btn}>
            <IconRewindBackward10 size={16} stroke={1.75} />
          </button>
        );
      case 'skip_forward':
        return (
          <button key={id} type="button" aria-label="Avancer de 10 secondes" onClick={() => skip(10)} className={btn}>
            <IconRewindForward10 size={16} stroke={1.75} />
          </button>
        );
      case 'volume':
        return (
          <div key={id} className="flex items-center gap-1.5 px-1">
            <button
              type="button"
              aria-label={muted ? 'Activer le son' : 'Couper le son'}
              onClick={() => {
                const next = !muted;
                setMuted(next);
                if (videoRef.current) videoRef.current.muted = next;
              }}
              className={btn}
            >
              {muted || volume === 0 ? <IconVolumeOff size={16} stroke={1.75} /> : <IconVolume size={16} stroke={1.75} />}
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
              }}
              className="w-16 accent-[var(--user-accent)] cursor-pointer"
            />
          </div>
        );
      case 'speed':
        return (
          <button
            key={id}
            type="button"
            aria-label="Vitesse de lecture"
            onClick={cycleSpeed}
            className="h-7 px-2 rounded-[7px] text-[11.5px] font-medium tabular-data text-white/90 hover:bg-white/12 cursor-pointer"
          >
            {speed}x
          </button>
        );
      case 'pip':
        return (
          <button key={id} type="button" aria-label="Picture-in-Picture" onClick={() => void togglePiP()} className={btn}>
            <IconPictureInPicture size={16} stroke={1.75} />
          </button>
        );
      case 'fullscreen':
        return (
          <button key={id} type="button" aria-label="Plein écran" onClick={() => void toggleFullscreen()} className={btn}>
            {isFullscreen ? <IconMinimize size={16} stroke={1.75} /> : <IconMaximize size={16} stroke={1.75} />}
          </button>
        );
      default:
        return null;
    }
  };

  const barPosClass =
    vp.controls_position === 'top'
      ? 'top-3 inset-x-3 rounded-[14px]'
      : vp.controls_position === 'bottom'
        ? 'bottom-0 inset-x-0 rounded-none border-x-0 border-b-0'
        : 'bottom-3 inset-x-4 rounded-[14px]';

  return (
    <div
      ref={containerRef}
      onMouseMove={revealControls}
      onMouseEnter={revealControls}
      className="relative w-full h-full flex items-center justify-center bg-canvas rounded-[10px] overflow-hidden"
    >
      <video
        ref={videoRef}
        src={activeSrc}
        title={title}
        autoPlay
        preload="auto"
        onClick={togglePlay}
        onError={() => {
          if (fallbackSrc && !usedFallback) {
            setUsedFallback(true);
            setSeekOffset(0);
            setActiveSrc(fallbackSrc);
          }
        }}
        onTimeUpdate={(e) => {
          if (!isSeeking) {
            setCurrentTime(seekOffset + e.currentTarget.currentTime);
          }
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) {
            setDuration((prev) => Math.max(prev, seekOffset + d));
          }
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        className="w-full h-full object-contain cursor-pointer"
      />

      <div
        data-testid="video-controls-bar"
        data-position={vp.controls_position}
        className={`absolute ${barPosClass} z-20 bg-[#18181A]/88 backdrop-blur-md border border-white/10 px-3.5 py-2.5 flex flex-col gap-2 transition-opacity duration-150 ${
          controlsVisible || configOpen || !playing ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] text-white/80 tabular-data w-10 text-right">
            {fmtTime(currentTime)}
          </span>
          <input
            type="range"
            aria-label="Position de lecture"
            min={0}
            max={duration || 100}
            step={0.1}
            value={Math.min(currentTime, duration || 100)}
            onPointerDown={() => setIsSeeking(true)}
            onChange={(e) => {
              const t = Number(e.target.value);
              setCurrentTime(t);
              if (!isTranscodeStream && videoRef.current) {
                videoRef.current.currentTime = t;
              }
            }}
            onPointerUp={(e) => {
              const t = Number((e.target as HTMLInputElement).value);
              setIsSeeking(false);
              commitSeek(t);
            }}
            className="flex-1 h-1 accent-[var(--user-accent)] cursor-pointer"
          />
          <span className="text-[11px] text-white/60 tabular-data w-10">
            {fmtTime(duration)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 flex-wrap">
            {vp.controls_order.map((id) => renderControl(id))}
          </div>

          <button
            type="button"
            aria-label="Personnaliser le lecteur vidéo"
            onClick={() => setConfigOpen((o) => !o)}
            className={`w-8 h-8 rounded-[8px] flex items-center justify-center transition-colors cursor-pointer ${
              configOpen ? 'bg-white/20 text-white' : 'text-white/75 hover:text-white hover:bg-white/12'
            }`}
          >
            <IconAdjustments size={15} stroke={1.75} />
          </button>
        </div>

        {configOpen && (
          <div className="mt-1 pt-2.5 border-t border-white/10 space-y-2.5 text-[12px] text-white/85">
            <div className="flex items-center justify-between gap-2">
              <span className="text-white/60">Position des contrôles</span>
              <div className="flex gap-1">
                {(
                  [
                    ['floating', 'Flottant'],
                    ['bottom', 'Bas'],
                    ['top', 'Haut'],
                  ] as const
                ).map(([pos, label]) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={() => patchVideoPrefs({ controls_position: pos })}
                    className={`h-6 px-2.5 rounded-[7px] text-[11.5px] border cursor-pointer ${
                      vp.controls_position === pos
                        ? 'bg-white/15 border-[var(--user-accent)] text-white'
                        : 'border-white/10 text-white/65 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-white/60">Ordre & visibilité des boutons</div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_CONTROLS.map((ctrl) => {
                  const active = vp.controls_order.includes(ctrl.id);
                  return (
                    <div
                      key={ctrl.id}
                      className={`flex items-center gap-1 px-2 py-1 rounded-[7px] border text-[11.5px] ${
                        active ? 'bg-white/12 border-white/20 text-white' : 'border-white/10 text-white/45'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleControlItem(ctrl.id)}
                        className="cursor-pointer"
                      >
                        {ctrl.label}
                      </button>
                      {active && (
                        <>
                          <button
                            type="button"
                            aria-label={`Déplacer ${ctrl.label} à gauche`}
                            onClick={() => moveControl(ctrl.id, -1)}
                            className="hover:text-[var(--user-accent)] cursor-pointer"
                          >
                            <IconArrowLeft size={11} stroke={1.75} />
                          </button>
                          <button
                            type="button"
                            aria-label={`Déplacer ${ctrl.label} à droite`}
                            onClick={() => moveControl(ctrl.id, 1)}
                            className="hover:text-[var(--user-accent)] cursor-pointer"
                          >
                            <IconArrowRight size={11} stroke={1.75} />
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
