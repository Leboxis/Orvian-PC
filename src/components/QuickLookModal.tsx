import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconFile,
  IconLoader2,
  IconPencil,
  IconX,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import { classifyPreview, formatBytes, formatDate, getExtension } from '../lib/format';
import { api, type FileItem, type QuickLookInfo } from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { CopyButton } from './CopyButton';

const ImageViewer = lazy(() =>
  import('./ImageViewer').then((m) => ({ default: m.ImageViewer })),
);
const VideoPlayer = lazy(() =>
  import('./VideoPlayer').then((m) => ({ default: m.VideoPlayer })),
);

function SafeAudioPlayer({ src }: { src: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !el.isConnected || !src) return;
    el.src = src;
    el.load();
    void el.play()?.catch(() => {});
    return () => {
      el.muted = true;
      el.volume = 0;
      el.pause();
      el.removeAttribute('src');
      el.load();
    };
  }, [src]);
  return <audio ref={ref} controls className="w-full max-w-md" />;
}

interface QuickLookModalProps {
  items: FileItem[];
  onDownload: (item: FileItem) => void;
}

export function QuickLookModal({ items, onDownload }: QuickLookModalProps) {
  const quickLookId = useDriveStore((s) => s.quickLookId);
  const quickLookAdHoc = useDriveStore((s) => s.quickLookAdHoc);
  const openQuickLook = useDriveStore((s) => s.openQuickLook);

  const previewable = useMemo(() => items.filter((i) => i.type !== 'dir'), [items]);
  const currentIdx = previewable.findIndex((i) => i.id === quickLookId);
  const item =
    currentIdx >= 0
      ? previewable[currentIdx]
      : quickLookAdHoc && quickLookAdHoc.id === quickLookId
        ? quickLookAdHoc
        : null;

  const [info, setInfo] = useState<QuickLookInfo | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [isEditing, setIsEditing] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const itemId = item?.id ?? null;
  const itemName = item?.name ?? '';
  const itemMime = item?.mime_type ?? null;
  const itemSizeRef = useRef(item?.size ?? 0);
  itemSizeRef.current = item?.size ?? 0;
  const canEditText =
    item != null &&
    classifyPreview(item.name, item.mime_type) === 'text' &&
    !tooLarge &&
    !loading &&
    textContent !== null;

  const handleSaveText = useCallback(async () => {
    if (itemId == null || saving || draftContent === textContent) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = await api.saveTextFile(itemId, draftContent);
      setTextContent(draftContent);
      setIsEditing(false);
      setSavedNotice(true);
      useDriveStore.getState().updateFileItem(updated);
      window.setTimeout(() => setSavedNotice(false), 2400);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [draftContent, itemId, saving, textContent]);

  useEffect(() => {
    if (!item) return;
    const isVideo = classifyPreview(item.name, item.mime_type) === 'video';
    const onKey = (e: KeyboardEvent) => {
      if (isEditing) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void handleSaveText();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          if (!saving) {
            setDraftContent(textContent ?? '');
            setSaveError(null);
            setIsEditing(false);
          }
        }
        return;
      }
      if (e.key === 'Escape' || (e.key === ' ' && !isVideo)) {
        e.preventDefault();
        openQuickLook(null);
      } else if (e.key === 'ArrowRight' && currentIdx < previewable.length - 1) {
        e.preventDefault();
        openQuickLook(previewable[currentIdx + 1].id);
      } else if (e.key === 'ArrowLeft' && currentIdx > 0) {
        e.preventDefault();
        openQuickLook(previewable[currentIdx - 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [currentIdx, handleSaveText, isEditing, item, openQuickLook, previewable, saving, textContent]);

  useEffect(() => {
    if (itemId == null) return;
    let cancelled = false;
    const kind = classifyPreview(itemName, itemMime);
    setLoading(true);
    setTextContent(null);
    setTooLarge(false);
    setInfo(null);
    setLoadError(null);
    setIsEditing(false);
    setDraftContent('');
    setSaveError(null);
    setSavedNotice(false);

    void (async () => {
      try {
        const ql = await api.getQuicklookInfo(itemId);
        if (cancelled) return;
        setInfo(ql);
        if (kind === 'text') {
          const res = await api.readTextPreview(itemId, itemSizeRef.current);
          if (cancelled) return;
          if (res.too_large) {
            setTooLarge(true);
          } else {
            setTextContent(res.content ?? '');
          }
        }
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [itemId, itemName, itemMime, reloadTick]);

  if (!item) return null;
  const kind = classifyPreview(item.name, item.mime_type);
  const isVideo = kind === 'video';
  const ext = getExtension(item.name);
  const needsTranscode = isVideo && !['mp4', 'webm', 'm4v', 'mov'].includes(ext);

  if (isVideo) {
    return (
      <div className="fixed inset-0 z-50 bg-black flex items-center justify-center">
        {loading && !info ? (
          <IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />
        ) : loadError && !info ? (
          <div className="flex flex-col items-center gap-3 text-center px-6 max-w-md">
            <IconAlertTriangle size={30} stroke={1.6} className="text-rose-400" />
            <p className="text-[13.5px] text-white/90">Impossible de charger cette vidéo.</p>
            <p className="text-[11.5px] text-white/50 break-words [overflow-wrap:anywhere]">
              {loadError}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReloadTick((n) => n + 1)}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium cursor-pointer"
              >
                Réessayer
              </button>
              <button
                type="button"
                onClick={() => onDownload(item)}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium cursor-pointer"
              >
                Télécharger
              </button>
            </div>
          </div>
        ) : info ? (
          <Suspense fallback={<IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />}>
          <VideoPlayer
            key={item.id}
            src={needsTranscode ? info.transcode_url : info.media_url}
            fallbackSrc={needsTranscode ? undefined : info.transcode_url}
            title={item.name}
            onClose={() => openQuickLook(null)}
            onDownload={() => onDownload(item)}
            onPrev={
              currentIdx > 0 ? () => openQuickLook(previewable[currentIdx - 1].id) : undefined
            }
            onNext={
              currentIdx < previewable.length - 1
                ? () => openQuickLook(previewable[currentIdx + 1].id)
                : undefined
            }
            hasPrev={currentIdx > 0}
            hasNext={currentIdx < previewable.length - 1}
          />
          </Suspense>
        ) : null}
      </div>
    );
  }

  if (kind === 'image') {
    return (
      <div className="fixed inset-0 z-50 bg-black flex items-center justify-center">
        {loading && !info ? (
          <IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />
        ) : loadError && !info ? (
          <div className="flex flex-col items-center gap-3 text-center px-6 max-w-md">
            <IconAlertTriangle size={30} stroke={1.6} className="text-rose-400" />
            <p className="text-[13.5px] text-white/90">Impossible de charger cette image.</p>
            <p className="text-[11.5px] text-white/50 break-words [overflow-wrap:anywhere]">
              {loadError}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReloadTick((n) => n + 1)}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium cursor-pointer"
              >
                Réessayer
              </button>
              <button
                type="button"
                onClick={() => onDownload(item)}
                className="h-8 px-3.5 rounded-[9px] bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-medium cursor-pointer"
              >
                Télécharger
              </button>
            </div>
          </div>
        ) : info ? (
          <Suspense fallback={<IconLoader2 size={28} stroke={1.75} className="animate-spin text-white/70" />}>
          <ImageViewer
            src={info.media_url}
            fallbackSrc={info.preview_url}
            title={item.name}
            onClose={() => openQuickLook(null)}
            onDownload={() => onDownload(item)}
            onPrev={
              currentIdx > 0 ? () => openQuickLook(previewable[currentIdx - 1].id) : undefined
            }
            onNext={
              currentIdx < previewable.length - 1
                ? () => openQuickLook(previewable[currentIdx + 1].id)
                : undefined
            }
            hasPrev={currentIdx > 0}
            hasNext={currentIdx < previewable.length - 1}
          />
          </Suspense>
        ) : null}
      </div>
    );
  }

  return (
    <div
      onClick={() => openQuickLook(null)}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-6"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.85 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[80vh] rounded-[18px] bg-surface border border-border-default flex flex-col overflow-hidden shadow-2xl"
      >
        <div className="h-13 px-4 border-b border-border-subtle flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex items-center gap-2">
            <div className="min-w-0">
              <div className="text-[14px] font-semibold text-ink truncate">{item.name}</div>
              <div className="text-[11.5px] text-ink-muted tabular-data">
                {formatBytes(item.size)} · {formatDate(item.last_modified_at)}
              </div>
            </div>
            <CopyButton value={item.name} variant="surface" />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {savedNotice && !isEditing && (
              <span className="text-[12px] font-medium text-emerald-400 px-2 flex items-center gap-1">
                <IconCheck size={14} stroke={2} />
                Enregistré
              </span>
            )}
            {canEditText && !isEditing && (
              <button
                type="button"
                onClick={() => {
                  setDraftContent(textContent ?? '');
                  setSaveError(null);
                  setSavedNotice(false);
                  setIsEditing(true);
                }}
                className="h-8 px-3 rounded-[9px] bg-tray border border-border-subtle hover:border-border-strong text-[12.5px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1.5 cursor-pointer"
              >
                <IconPencil size={14} stroke={1.75} />
                Modifier
              </button>
            )}
            {isEditing && (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setDraftContent(textContent ?? '');
                    setSaveError(null);
                    setIsEditing(false);
                  }}
                  className="h-8 px-3 rounded-[9px] bg-tray border border-border-subtle hover:border-border-strong text-[12.5px] font-medium text-ink-secondary hover:text-ink disabled:opacity-40 cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  disabled={saving || draftContent === textContent}
                  onClick={() => void handleSaveText()}
                  className="h-8 px-3 rounded-[9px] bg-cta text-cta-ink text-[12.5px] font-medium flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
                >
                  {saving ? (
                    <IconLoader2 size={14} stroke={2} className="animate-spin" />
                  ) : (
                    <IconCheck size={14} stroke={2} />
                  )}
                  Enregistrer
                </button>
              </>
            )}
            <button
              type="button"
              aria-label="Précédent"
              disabled={currentIdx <= 0 || isEditing}
              onClick={() => openQuickLook(previewable[currentIdx - 1].id)}
              className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink disabled:opacity-35 cursor-pointer"
            >
              <IconChevronLeft size={16} stroke={1.75} />
            </button>
            <button
              type="button"
              aria-label="Suivant"
              disabled={currentIdx >= previewable.length - 1 || isEditing}
              onClick={() => openQuickLook(previewable[currentIdx + 1].id)}
              className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink disabled:opacity-35 cursor-pointer"
            >
              <IconChevronRight size={16} stroke={1.75} />
            </button>
            <button
              type="button"
              onClick={() => onDownload(item)}
              className="h-8 px-3 rounded-[9px] bg-cta text-cta-ink text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <IconDownload size={14} stroke={1.75} />
              Télécharger
            </button>
            <button
              type="button"
              aria-label="Fermer l'aperçu"
              onClick={() => openQuickLook(null)}
              className="w-8 h-8 rounded-[9px] bg-tray border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink cursor-pointer"
            >
              <IconX size={16} stroke={1.75} />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 bg-canvas flex items-center justify-center overflow-auto p-4">
          {loading && !info ? (
            <IconLoader2 size={26} stroke={1.75} className="animate-spin text-ink-muted" />
          ) : loadError && !info ? (
            <div className="flex flex-col items-center gap-3 text-center max-w-sm">
              <IconAlertTriangle size={32} stroke={1.5} className="text-rose-400" />
              <p className="text-[13.5px] text-ink">Impossible de charger l&apos;aperçu.</p>
              <p className="text-[11.5px] text-ink-muted break-words [overflow-wrap:anywhere]">
                {loadError}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReloadTick((n) => n + 1)}
                  className="h-9 px-4 rounded-[10px] bg-tray border border-border-default text-[13px] font-medium text-ink-secondary hover:text-ink cursor-pointer"
                >
                  Réessayer
                </button>
                <button
                  type="button"
                  onClick={() => onDownload(item)}
                  className="h-9 px-4 rounded-[10px] bg-cta text-cta-ink text-[13px] font-medium flex items-center gap-2 cursor-pointer"
                >
                  <IconDownload size={15} stroke={1.75} />
                  Télécharger
                </button>
              </div>
            </div>
          ) : kind === 'audio' && info ? (
            <SafeAudioPlayer key={item.id} src={info.media_url} />
          ) : kind === 'pdf' && info ? (
            <iframe
              src={info.media_url}
              title={item.name}
              className="w-full h-full rounded-[10px] border border-border-subtle bg-white"
            />
          ) : kind === 'text' ? (
            tooLarge ? (
              <div className="flex flex-col items-center gap-3 text-center max-w-sm">
                <IconFile size={36} stroke={1.5} className="text-ink-muted" />
                <p className="text-[13.5px] text-ink">
                  Fichier trop volumineux pour l&apos;aperçu texte ({formatBytes(item.size)} &gt; 2 Mo).
                </p>
                <button
                  type="button"
                  onClick={() => onDownload(item)}
                  className="h-9 px-4 rounded-[10px] bg-cta text-cta-ink text-[13px] font-medium flex items-center gap-2 cursor-pointer"
                >
                  <IconDownload size={15} stroke={1.75} />
                  Télécharger
                </button>
              </div>
            ) : isEditing ? (
              <div className="w-full h-full flex flex-col gap-2">
                {saveError && (
                  <div className="px-3 py-2 rounded-[9px] bg-rose-500/12 border border-rose-500/30 text-rose-400 text-[12px] flex items-center gap-2 shrink-0">
                    <IconAlertTriangle size={14} stroke={1.75} />
                    <span className="truncate">{saveError}</span>
                  </div>
                )}
                <textarea
                  autoFocus
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  disabled={saving}
                  spellCheck={false}
                  aria-label="Contenu du document texte"
                  className="flex-1 min-h-0 w-full p-4 rounded-[10px] bg-tray border border-border-default focus:border-[var(--user-accent)] font-mono text-[13px] leading-relaxed text-ink resize-none outline-none"
                />
              </div>
            ) : (
              <pre className="w-full h-full overflow-auto p-4 rounded-[10px] bg-tray border border-border-subtle text-[12.5px] leading-relaxed text-ink whitespace-pre-wrap break-words select-text">
                {textContent ?? ''}
              </pre>
            )
          ) : (
            <div className="flex flex-col items-center gap-3 text-center">
              <IconFile size={40} stroke={1.5} className="text-ink-muted" />
              <p className="text-[13.5px] text-ink-secondary">
                Aperçu non disponible pour ce format.
              </p>
              <button
                type="button"
                onClick={() => onDownload(item)}
                className="h-9 px-4 rounded-[10px] bg-cta text-cta-ink text-[13px] font-medium flex items-center gap-2 cursor-pointer"
              >
                <IconDownload size={15} stroke={1.75} />
                Télécharger
              </button>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
