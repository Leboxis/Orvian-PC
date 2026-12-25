import { useCallback, useEffect, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCloudUpload,
  IconDeviceFloppy,
  IconDownload,
  IconLoader2,
  IconMaximize,
  IconMinimize,
  IconSparkles,
  IconX,
  IconZoomIn,
  IconZoomOut,
} from '@tabler/icons-react';
import { save } from '@tauri-apps/plugin-dialog';
import { useReducedMotion } from 'motion/react';
import { CopyButton } from './CopyButton';
import { MediaActions } from './MediaActions';
import { api, type Category, type UpscaleResult } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';

export function buildUpscaledFilename(title: string, scale: 2 | 4): string {
  const dot = title.lastIndexOf('.');
  const stem = dot > 0 ? title.slice(0, dot) : title;
  return `${stem}_${scale}x.png`;
}

interface ImageViewerProps {
  src: string;
  fallbackSrc?: string;
  title: string;
  fileId?: number;
  parentId?: number | null;
  onUploadedToDrive?: () => void;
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

const MIN_SCALE = 1;
const MAX_SCALE = 10;

interface TransformState {
  scale: number;
  x: number;
  y: number;
  targetScale: number;
  targetX: number;
  targetY: number;
}

/**
 * Fullscreen max-resolution image viewer matching VideoPlayer's glass chrome,
 * with Apple Photos–style 120Hz cursor-anchored smooth wheel zoom and 1:1 pan.
 */
export function ImageViewer({
  src,
  fallbackSrc,
  title,
  fileId,
  parentId,
  onUploadedToDrive,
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
}: ImageViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const hideTimer = useRef<number | null>(null);
  const rafRef = useRef<number>(0);
  const lastTsRef = useRef<number>(0);
  const draggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, startTx: 0, startTy: 0 });
  const reducedMotion = useReducedMotion();
  const reducedRef = useRef(Boolean(reducedMotion));
  reducedRef.current = Boolean(reducedMotion);

  const stateRef = useRef<TransformState>({
    scale: 1,
    x: 0,
    y: 0,
    targetScale: 1,
    targetX: 0,
    targetY: 0,
  });

  const [activeSrc, setActiveSrc] = useState(src);
  const [usedFallback, setUsedFallback] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);
  const [isDragging, setIsDragging] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [catMenuOpen, setCatMenuOpen] = useState(false);

  const [upscaleMenuOpen, setUpscaleMenuOpen] = useState(false);
  const [upscalingScale, setUpscalingScale] = useState<2 | 4 | null>(null);
  const [upscaleProgress, setUpscaleProgress] = useState<string>('');
  const [upscaled, setUpscaled] = useState<UpscaleResult | null>(null);
  const [showEnhanced, setShowEnhanced] = useState(true);
  const [upscaleError, setUpscaleError] = useState<string | null>(null);
  const [exportState, setExportState] = useState<'idle' | 'saving' | 'saved' | 'uploading' | 'uploaded'>('idle');
  const upscaleJobRef = useRef(0);
  const upscaleMenuRef = useRef<HTMLDivElement>(null);

  const clampPan = useCallback((scale: number, x: number, y: number): [number, number] => {
    if (scale <= 1.001) return [0, 0];
    const container = containerRef.current;
    const img = imgRef.current;
    if (!container || !img) return [x, y];
    const cw = container.clientWidth;
    const ch = container.clientHeight;
    const baseW = img.clientWidth || cw;
    const baseH = img.clientHeight || ch;
    const maxX = Math.max(0, (baseW * scale - cw) / 2);
    const maxY = Math.max(0, (baseH * scale - ch) / 2);
    return [Math.max(-maxX, Math.min(maxX, x)), Math.max(-maxY, Math.min(maxY, y))];
  }, []);

  const applyTransform = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const { scale, x, y } = stateRef.current;
    el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
  }, []);

  const startAnimationLoop = useCallback(() => {
    if (rafRef.current) return;
    lastTsRef.current = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTsRef.current) / 1000));
      lastTsRef.current = now;
      const st = stateRef.current;

      if (reducedRef.current) {
        st.scale = st.targetScale;
        st.x = st.targetX;
        st.y = st.targetY;
      } else {
        // Exponential frame-rate-independent smoothing (120Hz silky Apple Photos feel)
        const factor = 1 - Math.exp(-dt * 16);
        st.scale += (st.targetScale - st.scale) * factor;
        st.x += (st.targetX - st.x) * factor;
        st.y += (st.targetY - st.y) * factor;
      }

      const settled =
        Math.abs(st.targetScale - st.scale) < 0.0008 &&
        Math.abs(st.targetX - st.x) < 0.15 &&
        Math.abs(st.targetY - st.y) < 0.15;

      if (settled) {
        st.scale = st.targetScale;
        st.x = st.targetX;
        st.y = st.targetY;
        applyTransform();
        rafRef.current = 0;
        return;
      }

      applyTransform();
      rafRef.current = requestAnimationFrame(step);
    };

    rafRef.current = requestAnimationFrame(step);
  }, [applyTransform]);

  const setTargetZoom = useCallback(
    (nextScaleRaw: number, clientX?: number, clientY?: number) => {
      const st = stateRef.current;
      const prevScale = st.targetScale;
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScaleRaw));

      if (nextScale <= 1.005) {
        st.targetScale = 1;
        st.targetX = 0;
        st.targetY = 0;
      } else {
        const container = containerRef.current;
        let px = 0;
        let py = 0;
        if (container && clientX != null && clientY != null) {
          const rect = container.getBoundingClientRect();
          px = clientX - (rect.left + rect.width / 2);
          py = clientY - (rect.top + rect.height / 2);
        }
        const ratio = nextScale / prevScale;
        const rawX = px - (px - st.targetX) * ratio;
        const rawY = py - (py - st.targetY) * ratio;
        const [cx, cy] = clampPan(nextScale, rawX, rawY);
        st.targetScale = nextScale;
        st.targetX = cx;
        st.targetY = cy;
      }

      setZoomPct(Math.round(st.targetScale * 100));
      startAnimationLoop();
    },
    [clampPan, startAnimationLoop],
  );

  const resetZoom = useCallback(() => {
    setTargetZoom(1);
  }, [setTargetZoom]);

  const upscalingRef = useRef(false);
  const exportTimerRef = useRef<number | null>(null);

  // Reset image and zoom cleanly whenever the source changes
  useEffect(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (exportTimerRef.current != null) {
      window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = null;
    }
    upscaleJobRef.current += 1;
    if (upscalingRef.current) {
      upscalingRef.current = false;
      void api.cancelUpscale().catch(() => {});
    }
    draggingRef.current = false;
    stateRef.current = { scale: 1, x: 0, y: 0, targetScale: 1, targetX: 0, targetY: 0 };
    applyTransform();
    setActiveSrc(src);
    setUsedFallback(false);
    setLoaded(false);
    setLoadError(false);
    setZoomPct(100);
    setIsDragging(false);
    setUpscaleMenuOpen(false);
    setUpscalingScale(null);
    setUpscaleProgress('');
    setUpscaled(null);
    setShowEnhanced(true);
    setUpscaleError(null);
    setExportState('idle');
  }, [src, fileId, applyTransform]);

  useEffect(() => {
    if (!upscaleMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (upscaleMenuRef.current && !upscaleMenuRef.current.contains(e.target as Node)) {
        setUpscaleMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setUpscaleMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onEsc, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onEsc, true);
    };
  }, [upscaleMenuOpen]);

  const handleStartUpscale = useCallback(
    async (scale: 2 | 4) => {
      if (fileId == null || upscalingScale != null) return;
      const jobId = ++upscaleJobRef.current;
      upscalingRef.current = true;
      setUpscaleMenuOpen(false);
      setUpscalingScale(scale);
      setUpscaleError(null);
      setExportState('idle');
      setUpscaleProgress(`${scale === 4 ? 'Real-ESRGAN' : 'SPAN'} ×${scale}…`);
      try {
        const res = await api.upscaleImage(fileId, scale, (ev) => {
          if (upscaleJobRef.current !== jobId) return;
          if (ev.event === 'DownloadingModel') {
            setUpscaleProgress(`Modèle ×${scale} · ${ev.data.percent}%`);
          } else if (ev.event === 'Running') {
            const dev = ev.data.backend.includes('GPU') ? 'GPU' : 'CPU';
            setUpscaleProgress(`×${scale} · ${ev.data.percent}% · ${dev}`);
          } else if (ev.event === 'Encoding') {
            setUpscaleProgress(`Encodage PNG…`);
          }
        });
        if (upscaleJobRef.current !== jobId) return;
        setUpscaled(res);
        setShowEnhanced(true);
      } catch (err) {
        if (upscaleJobRef.current !== jobId) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.toLowerCase().includes('cancelled')) {
          setUpscaleError(msg);
        }
      } finally {
        if (upscaleJobRef.current === jobId) {
          upscalingRef.current = false;
          setUpscalingScale(null);
          setUpscaleProgress('');
        }
      }
    },
    [fileId, upscalingScale],
  );

  const handleCancelUpscale = useCallback(() => {
    upscaleJobRef.current += 1;
    upscalingRef.current = false;
    setUpscalingScale(null);
    setUpscaleProgress('');
    void api.cancelUpscale().catch(() => {});
  }, []);

  const handleSaveUpscaledLocal = useCallback(async () => {
    if (!upscaled || exportState === 'saving' || exportState === 'uploading') return;
    const jobId = upscaleJobRef.current;
    setExportState('saving');
    setUpscaleError(null);
    try {
      const dest = await save({
        defaultPath: buildUpscaledFilename(title, upscaled.scale),
        filters: [{ name: 'Image PNG', extensions: ['png'] }],
      });
      if (upscaleJobRef.current !== jobId) return;
      if (!dest) {
        setExportState('idle');
        return;
      }
      await api.saveUpscaledLocal(upscaled.token, dest);
      if (upscaleJobRef.current !== jobId) return;
      setExportState('saved');
      if (exportTimerRef.current != null) window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = window.setTimeout(() => {
        exportTimerRef.current = null;
        setExportState((cur) => (cur === 'saved' ? 'idle' : cur));
      }, 2400);
    } catch (err) {
      if (upscaleJobRef.current !== jobId) return;
      setUpscaleError(err instanceof Error ? err.message : String(err));
      setExportState('idle');
    }
  }, [exportState, title, upscaled]);

  const handleUploadUpscaledKdrive = useCallback(async () => {
    if (!upscaled || parentId == null || exportState === 'saving' || exportState === 'uploading') return;
    const jobId = upscaleJobRef.current;
    setExportState('uploading');
    setUpscaleError(null);
    const filename = buildUpscaledFilename(title, upscaled.scale);
    const transferId = `upscale-${Date.now()}`;
    try {
      const store = useDriveStore.getState();
      store.startOptimisticTransfer(transferId, filename, 'upload');
      await api.uploadUpscaledKdrive(upscaled.token, parentId, filename, transferId, (ev) => {
        useDriveStore.getState().handleTransferEvent(ev);
      });
      onUploadedToDrive?.();
      if (upscaleJobRef.current !== jobId) return;
      setExportState('uploaded');
      if (exportTimerRef.current != null) window.clearTimeout(exportTimerRef.current);
      exportTimerRef.current = window.setTimeout(() => {
        exportTimerRef.current = null;
        setExportState((cur) => (cur === 'uploaded' ? 'idle' : cur));
      }, 2600);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      useDriveStore.getState().failTransfer(transferId, msg);
      if (upscaleJobRef.current !== jobId) return;
      setUpscaleError(msg);
      setExportState('idle');
    }
  }, [exportState, onUploadedToDrive, parentId, title, upscaled]);

  useEffect(() => {
    return () => {
      upscaleJobRef.current += 1;
      if (upscalingRef.current) {
        upscalingRef.current = false;
        void api.cancelUpscale().catch(() => {});
      }
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      if (exportTimerRef.current != null) window.clearTimeout(exportTimerRef.current);
    };
  }, []);

  // Non-passive wheel listener for smooth cursor-anchored zoom (scoped to image stage so chrome popovers scroll natively)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Normalize line/page wheel modes and trackpad pinch deltas
      const modeMult = e.deltaMode === 1 ? 24 : e.deltaMode === 2 ? 240 : 1;
      const dy = Math.max(-240, Math.min(240, e.deltaY * modeMult));
      const sensitivity = e.ctrlKey ? 0.008 : 0.0022;
      const factor = Math.exp(-dy * sensitivity);
      setTargetZoom(stateRef.current.targetScale * factor, e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setTargetZoom]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setControlsVisible(false), 2600);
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
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setTargetZoom(stateRef.current.targetScale * 1.35);
        revealControls();
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setTargetZoom(stateRef.current.targetScale / 1.35);
        revealControls();
      } else if (e.key === '0') {
        e.preventDefault();
        resetZoom();
        revealControls();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [resetZoom, revealControls, setTargetZoom, toggleFullscreen]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || stateRef.current.targetScale <= 1.01) return;
    e.preventDefault();
    draggingRef.current = true;
    setIsDragging(true);
    // Cancel smoothing loop during active drag so pointer tracking stays strictly 1:1
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const st = stateRef.current;
    st.scale = st.targetScale;
    st.x = st.targetX;
    st.y = st.targetY;
    dragStartRef.current = { x: e.clientX, y: e.clientY, startTx: st.x, startTy: st.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    const st = stateRef.current;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    const [cx, cy] = clampPan(
      st.scale,
      dragStartRef.current.startTx + dx,
      dragStartRef.current.startTy + dy,
    );
    st.x = cx;
    st.y = cy;
    st.targetX = cx;
    st.targetY = cy;
    applyTransform();
  };

  const handlePointerUp = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setIsDragging(false);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if (stateRef.current.targetScale > 1.05) {
      resetZoom();
    } else {
      setTargetZoom(2.5, e.clientX, e.clientY);
    }
    revealControls();
  };

  const showChrome =
    controlsVisible ||
    zoomPct > 100 ||
    !loaded ||
    loadError ||
    catMenuOpen ||
    upscaleMenuOpen ||
    upscalingScale != null ||
    upscaled != null ||
    upscaleError != null;
  const displayedSrc = upscaled && showEnhanced ? upscaled.preview_url : activeSrc;

  return (
    <div
      ref={containerRef}
      data-testid="image-viewer"
      onMouseMove={revealControls}
      onMouseEnter={revealControls}
      className="relative w-full h-full bg-black flex items-center justify-center overflow-hidden select-none touch-none"
    >
      {/* Image canvas */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        className={`w-full h-full flex items-center justify-center will-change-transform ${
          zoomPct > 100
            ? isDragging
              ? 'cursor-grabbing'
              : 'cursor-grab'
            : 'cursor-zoom-in'
        }`}
      >
        {!loadError && (
          <img
            ref={imgRef}
            src={displayedSrc}
            alt={title}
            draggable={false}
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={() => {
              if (upscaled && showEnhanced) {
                setShowEnhanced(false);
                setUpscaleError('Aperçu amélioré indisponible');
              } else if (fallbackSrc && !usedFallback) {
                setUsedFallback(true);
                setActiveSrc(fallbackSrc);
              } else {
                setLoadError(true);
              }
            }}
            className={`max-w-full max-h-full object-contain transition-opacity duration-200 ${
              loaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}
      </div>

      {!loaded && !loadError && (
        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />
        </div>
      )}

      {loadError && (
        <div className="absolute inset-0 z-30 bg-black/85 flex flex-col items-center justify-center gap-3 px-6 text-center">
          <IconAlertTriangle size={30} stroke={1.6} className="text-rose-400" />
          <p className="text-[13.5px] font-medium text-white/90">
            Impossible d&apos;afficher cette image
          </p>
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
      )}

      {/* Always-accessible top edge strip to drag the window even when chrome is hidden */}
      <div data-tauri-drag-region className="absolute top-0 inset-x-0 h-4 z-10" />

      {/* Top auto-hiding header bar (matching VideoPlayer) */}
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
        <div className="flex items-center gap-1.5 shrink-0" data-tauri-drag-region="false">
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

      {/* Bottom minimal glass control pill (image-specific controls only) */}
      <div
        data-testid="image-controls-bar"
        className={`absolute bottom-0 inset-x-0 z-20 px-5 pb-4 pt-12 bg-gradient-to-t from-black/75 via-black/30 to-transparent flex justify-center transition-opacity duration-200 ${
          showChrome ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-1 rounded-[12px] bg-white/10 backdrop-blur-md border border-white/15 px-2 py-1.5">
          <button
            type="button"
            aria-label="Dézoomer"
            title="Dézoomer (-)"
            disabled={zoomPct <= 100}
            onClick={() => setTargetZoom(stateRef.current.targetScale / 1.35)}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-white/90 hover:text-white hover:bg-white/15 disabled:opacity-35 transition-colors active:scale-95 cursor-pointer"
          >
            <IconZoomOut size={16} stroke={1.75} />
          </button>

          <button
            type="button"
            aria-label="Réinitialiser le zoom"
            title="Réinitialiser le zoom (0)"
            onClick={resetZoom}
            className="h-7 min-w-[52px] px-2 rounded-[7px] text-[12px] font-medium tabular-data text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
          >
            {zoomPct}%
          </button>

          <button
            type="button"
            aria-label="Zoomer"
            title="Zoomer (+)"
            disabled={zoomPct >= MAX_SCALE * 100}
            onClick={() => setTargetZoom(stateRef.current.targetScale * 1.35)}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-white/90 hover:text-white hover:bg-white/15 disabled:opacity-35 transition-colors active:scale-95 cursor-pointer"
          >
            <IconZoomIn size={16} stroke={1.75} />
          </button>

          <div className="h-4 w-px bg-white/15 mx-0.5" />

          <button
            type="button"
            aria-label="Plein écran"
            title="Plein écran (F)"
            onClick={() => void toggleFullscreen()}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
          >
            {isFullscreen ? (
              <IconMinimize size={16} stroke={1.75} />
            ) : (
              <IconMaximize size={16} stroke={1.75} />
            )}
          </button>

          {fileId != null && (
            <>
              <div className="h-4 w-px bg-white/15 mx-0.5" />

              {upscalingScale != null ? (
                <div className="flex items-center gap-1.5 pl-2 pr-1 h-8 rounded-[8px] bg-white/12 text-white text-[12px] font-medium tabular-data">
                  <IconLoader2 size={14} stroke={2} className="animate-spin shrink-0" />
                  <span className="whitespace-nowrap">{upscaleProgress}</span>
                  <button
                    type="button"
                    aria-label="Annuler l'amélioration"
                    title="Annuler"
                    onClick={handleCancelUpscale}
                    className="w-6 h-6 rounded-[6px] flex items-center justify-center text-white/80 hover:text-white hover:bg-white/15 cursor-pointer"
                  >
                    <IconX size={13} stroke={2} />
                  </button>
                </div>
              ) : (
                <div ref={upscaleMenuRef} className="relative flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Améliorer la résolution (IA)"
                    aria-expanded={upscaleMenuOpen}
                    title="Améliorer la résolution (IA)"
                    onClick={() => setUpscaleMenuOpen((o) => !o)}
                    className={`h-8 px-2.5 rounded-[8px] flex items-center gap-1.5 text-[12px] font-medium transition-colors active:scale-95 cursor-pointer ${
                      upscaleMenuOpen || upscaled
                        ? 'bg-white/22 text-white'
                        : 'text-white/90 hover:text-white hover:bg-white/15'
                    }`}
                  >
                    <IconSparkles size={15} stroke={1.75} />
                    <span>{upscaled ? `×${upscaled.scale}` : 'IA'}</span>
                  </button>

                  {upscaleMenuOpen && (
                    <div
                      role="dialog"
                      aria-label="Options d'amélioration IA"
                      className="absolute bottom-11 left-1/2 -translate-x-1/2 z-40 w-52 rounded-[12px] bg-[#1C1C1F]/95 backdrop-blur-xl border border-white/15 shadow-2xl p-1.5 space-y-1"
                    >
                      <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-[0.05em] text-white/50">
                        Upscale local IA
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleStartUpscale(2)}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[12.5px] text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer"
                      >
                        <span className="font-medium">×2 Rapide</span>
                        <span className="text-[11px] text-white/50">SPAN 2×</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleStartUpscale(4)}
                        className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-[8px] text-[12.5px] text-white/90 hover:text-white hover:bg-white/12 transition-colors cursor-pointer"
                      >
                        <span className="font-medium">×4 Ultra</span>
                        <span className="text-[11px] text-white/50">Real-ESRGAN 4×</span>
                      </button>
                    </div>
                  )}

                  {upscaled && (
                    <>
                      <div className="flex items-center rounded-[8px] bg-black/35 p-0.5 border border-white/10">
                        <button
                          type="button"
                          onClick={() => setShowEnhanced(false)}
                          className={`h-7 px-2 rounded-[6px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                            !showEnhanced ? 'bg-white/20 text-white' : 'text-white/65 hover:text-white'
                          }`}
                        >
                          Original
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowEnhanced(true)}
                          className={`h-7 px-2 rounded-[6px] text-[11.5px] font-medium transition-colors cursor-pointer ${
                            showEnhanced ? 'bg-white/20 text-white' : 'text-white/65 hover:text-white'
                          }`}
                        >
                          Amélioré ×{upscaled.scale}
                        </button>
                      </div>

                      <button
                        type="button"
                        aria-label="Enregistrer l'image améliorée sur le PC"
                        title={`Enregistrer (${upscaled.width}×${upscaled.height})`}
                        disabled={exportState === 'saving' || exportState === 'uploading'}
                        onClick={() => void handleSaveUpscaledLocal()}
                        className="h-8 px-2.5 rounded-[8px] flex items-center gap-1.5 text-[12px] font-medium text-white/90 hover:text-white hover:bg-white/15 disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        {exportState === 'saving' ? (
                          <IconLoader2 size={14} stroke={2} className="animate-spin" />
                        ) : exportState === 'saved' ? (
                          <IconCheck size={14} stroke={2.2} className="text-emerald-400" />
                        ) : (
                          <IconDeviceFloppy size={15} stroke={1.75} />
                        )}
                        <span>{exportState === 'saved' ? 'Enregistré' : 'Enregistrer'}</span>
                      </button>

                      {parentId != null && (
                        <button
                          type="button"
                          aria-label="Envoyer l'image améliorée sur kDrive"
                          title="Envoyer sur kDrive dans le même dossier"
                          disabled={exportState === 'saving' || exportState === 'uploading'}
                          onClick={() => void handleUploadUpscaledKdrive()}
                          className="h-8 px-2.5 rounded-[8px] flex items-center gap-1.5 text-[12px] font-medium text-white/90 hover:text-white hover:bg-white/15 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          {exportState === 'uploading' ? (
                            <IconLoader2 size={14} stroke={2} className="animate-spin" />
                          ) : exportState === 'uploaded' ? (
                            <IconCheck size={14} stroke={2.2} className="text-emerald-400" />
                          ) : (
                            <IconCloudUpload size={15} stroke={1.75} />
                          )}
                          <span>{exportState === 'uploaded' ? 'Envoyé' : 'kDrive'}</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {upscaleError && (
          <div className="absolute bottom-18 left-1/2 -translate-x-1/2 max-w-md px-3 py-1.5 rounded-[9px] bg-rose-950/90 border border-rose-400/30 text-rose-100 text-[12px] flex items-center gap-2 shadow-xl">
            <IconAlertTriangle size={14} stroke={2} className="text-rose-300 shrink-0" />
            <span className="truncate">{upscaleError}</span>
            <button
              type="button"
              aria-label="Fermer l'erreur"
              onClick={() => setUpscaleError(null)}
              className="text-rose-200/80 hover:text-white cursor-pointer"
            >
              <IconX size={13} stroke={2} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
