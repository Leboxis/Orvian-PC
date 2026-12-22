import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconFile,
  IconFolderFilled,
  IconFolderOpen,
  IconFolderSearch,
  IconPhoto,
  IconPlayerStop,
  IconRefresh,
  IconSparkles,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { classifyPreview, formatBytes, formatDate } from '../lib/format';
import {
  api,
  thumbUrl,
  type CleanupFileItem,
  type CleanupReport,
  type CleanupScanEvent,
  type DuplicateGroup,
  type EmptyFolderItem,
  type FileItem,
} from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { ConfirmTrashModal } from './ConfirmTrashModal';
import { FolderPickerModal } from './FolderPickerModal';

type SectionTab = 'duplicates' | 'empty';
type MatchFilter = 'all' | 'hash' | 'name_size' | 'visual';

function toFileItem(item: CleanupFileItem): FileItem {
  return {
    id: item.id,
    name: item.name,
    type: 'file',
    parent_id: item.parent_id,
    size: item.size,
    last_modified_at: item.last_modified_at,
    has_thumbnail: item.has_thumbnail,
    mime_type: item.mime_type,
    extension_type: item.extension_type,
    is_favorite: item.is_favorite,
    categories: [],
  };
}

function matchBadge(group: DuplicateGroup): { label: string; styleClass: string } {
  if (group.match_kind === 'hash') {
    return {
      label: 'Hash identique',
      styleClass: 'bg-[var(--badge-green-bg)] text-[var(--badge-green-ink)]',
    };
  }
  if (group.match_kind === 'name_size') {
    return {
      label: 'Candidat · contenu à vérifier',
      styleClass: 'bg-[var(--badge-amber-bg)] text-[var(--badge-amber-ink)]',
    };
  }
  return {
    label: `Visuel ${group.similarity_pct}%`,
    styleClass: 'bg-[var(--badge-purple-bg)] text-[var(--badge-purple-ink)]',
  };
}

function formatScannedTime(epochSec: number): string {
  if (!epochSec) return '';
  try {
    return new Date(epochSec * 1000).toLocaleString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function recomputeReportAfterRemoval(report: CleanupReport, removedIds: Set<number>): CleanupReport {
  const nextGroups = report.duplicate_groups
    .map((group) => {
      const remaining = group.items.filter((it) => !removedIds.has(it.id));
      if (remaining.length < 2) return null;
      const reclaimable =
        group.match_kind === 'name_size'
          ? 0
          : remaining.slice(1).reduce((acc, it) => acc + it.size, 0);
      return { ...group, items: remaining, reclaimable_bytes: reclaimable };
    })
    .filter((g): g is DuplicateGroup => g !== null);

  const nextEmpty = report.empty_folders.filter((f) => !removedIds.has(f.id));
  const totalReclaimable = nextGroups.reduce(
    (acc, g) => acc + (g.match_kind === 'name_size' ? 0 : g.reclaimable_bytes),
    0,
  );
  return {
    ...report,
    duplicate_groups: nextGroups,
    empty_folders: nextEmpty,
    total_reclaimable_bytes: totalReclaimable,
  };
}

export const CleanupView = memo(function CleanupView() {
  const rootFolder = useDriveStore((s) => s.rootFolder);
  const openFolder = useDriveStore((s) => s.openFolder);
  const requestRevealItem = useDriveStore((s) => s.requestRevealItem);
  const recordUndo = useDriveStore((s) => s.recordUndo);
  const refreshTrashCount = useDriveStore((s) => s.refreshTrashCount);
  const setApiError = useDriveStore((s) => s.setApiError);
  const reducedMotion = useReducedMotion();

  const [report, setReport] = useState<CleanupReport | null>(null);
  const [loadingCache, setLoadingCache] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<CleanupScanEvent['data'] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [scope, setScope] = useState<'drive' | 'folder'>('drive');
  const [targetFolder, setTargetFolder] = useState<{ id: number; name: string } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [includeVisual, setIncludeVisual] = useState(true);

  const [section, setSection] = useState<SectionTab>('duplicates');
  const [matchFilter, setMatchFilter] = useState<MatchFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [confirmItems, setConfirmItems] = useState<{ id: number; name: string }[]>([]);
  const [trashing, setTrashing] = useState(false);

  // Name + size is only a hint. Keep these IDs visible, but never selectable
  // until their content has actually been compared.
  const unverifiedDuplicateIds = useMemo(() => {
    const ids = new Set<number>();
    for (const group of report?.duplicate_groups ?? []) {
      if (group.match_kind !== 'name_size') continue;
      for (const item of group.items) ids.add(item.id);
    }
    return ids;
  }, [report]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void api
      .getCachedCleanupReport()
      .then((cached) => {
        if (!active) return;
        if (cached) setReport(cached);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingCache(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleStartScan = useCallback(async () => {
    setScanning(true);
    setCancelling(false);
    setError(null);
    setSelectedIds(new Set());
    setProgress({
      phase: 'scanning',
      scanned_dirs: 0,
      scanned_files: 0,
      processed_thumbs: 0,
      total_thumbs: 0,
    });
    const useFolder = scope === 'folder' && targetFolder != null;
    try {
      const res = await api.scanDriveCleanup(
        {
          rootDirId: useFolder ? targetFolder.id : rootFolder.id,
          rootName: useFolder ? targetFolder.name : rootFolder.name,
          includeVisual,
          minSimilarityPct: 90,
        },
        (ev) => {
          if (mountedRef.current && ev.event === 'Progress') {
            setProgress(ev.data);
          }
        },
      );
      if (!mountedRef.current) return;
      if (!res.cancelled) {
        setReport(res);
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setScanning(false);
        setCancelling(false);
        setProgress(null);
      }
    }
  }, [includeVisual, rootFolder.id, rootFolder.name, scope, targetFolder]);

  const handleCancelScan = useCallback(() => {
    setCancelling(true);
    void api.cancelCleanupScan().catch(() => {});
  }, []);

  const toggleId = useCallback(
    (id: number) => {
      if (unverifiedDuplicateIds.has(id)) return;
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [unverifiedDuplicateIds],
  );

  const handleKeepNewestInGroup = useCallback((group: DuplicateGroup) => {
    if (group.match_kind === 'name_size') return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      group.items.forEach((item, idx) => {
        if (idx === 0) next.delete(item.id);
        else next.add(item.id);
      });
      return next;
    });
  }, []);

  const filteredGroups = useMemo(() => {
    if (!report) return [];
    if (matchFilter === 'all') return report.duplicate_groups;
    return report.duplicate_groups.filter((g) => g.match_kind === matchFilter);
  }, [report, matchFilter]);

  const handleKeepNewestAll = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const group of filteredGroups) {
        if (group.match_kind === 'name_size') continue;
        group.items.forEach((item, idx) => {
          if (idx === 0) next.delete(item.id);
          else next.add(item.id);
        });
      }
      return next;
    });
  }, [filteredGroups]);

  const handleSelectAllEmpty = useCallback(() => {
    if (!report) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const f of report.empty_folders) next.add(f.id);
      return next;
    });
  }, [report]);

  const itemLookup = useMemo(() => {
    const map = new Map<number, { name: string; size: number }>();
    if (!report) return map;
    for (const group of report.duplicate_groups) {
      for (const it of group.items) map.set(it.id, { name: it.name, size: it.size });
    }
    for (const folder of report.empty_folders) {
      map.set(folder.id, { name: folder.name, size: 0 });
    }
    return map;
  }, [report]);

  const selectedBytes = useMemo(() => {
    let total = 0;
    selectedIds.forEach((id) => {
      total += itemLookup.get(id)?.size ?? 0;
    });
    return total;
  }, [selectedIds, itemLookup]);

  const matchCounts = useMemo(() => {
    const counts = { all: 0, hash: 0, name_size: 0, visual: 0 };
    if (!report) return counts;
    counts.all = report.duplicate_groups.length;
    for (const g of report.duplicate_groups) {
      if (g.match_kind === 'hash') counts.hash += 1;
      else if (g.match_kind === 'name_size') counts.name_size += 1;
      else if (g.match_kind === 'visual') counts.visual += 1;
    }
    return counts;
  }, [report]);

  const handleOpenFilePreview = useCallback((item: CleanupFileItem) => {
    useDriveStore.setState({ quickLookId: item.id, quickLookAdHoc: toFileItem(item) });
  }, []);

  const handleRevealLocation = useCallback(
    (parentId: number | null, parentPath: string, itemId: number) => {
      if (parentId == null) return;
      const parts = parentPath.split('/').map((s) => s.trim()).filter(Boolean);
      const label = parts.length > 0 ? parts[parts.length - 1] : 'Dossier';
      requestRevealItem(itemId);
      void openFolder(parentId, label);
    },
    [openFolder, requestRevealItem],
  );

  const handleRequestTrash = useCallback(() => {
    const targets: { id: number; name: string }[] = [];
    selectedIds.forEach((id) => {
      const info = itemLookup.get(id);
      if (info && !unverifiedDuplicateIds.has(id)) targets.push({ id, name: info.name });
    });
    if (targets.length > 0) setConfirmItems(targets);
  }, [selectedIds, itemLookup, unverifiedDuplicateIds]);

  const handleConfirmTrash = useCallback(async () => {
    if (trashing || confirmItems.length === 0) return;
    const targets = confirmItems;
    const ids = targets.map((t) => t.id);
    setConfirmItems([]);
    setTrashing(true);
    try {
      const res = await api.trashItems(ids);
      if (res.cancel_ids?.length) {
        recordUndo('Nettoyage (corbeille)', res.cancel_ids);
      }
      const succeededSet = new Set(res.succeeded);
      if (succeededSet.size > 0) {
        setReport((prev) => (prev ? recomputeReportAfterRemoval(prev, succeededSet) : prev));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          succeededSet.forEach((id) => next.delete(id));
          return next;
        });
      }
      if (res.failed?.length) {
        setApiError({
          message: `${res.failed.length} élément(s) n'ont pas pu être mis à la corbeille.`,
        });
      }
      void refreshTrashCount();
    } catch (err) {
      setApiError({
        message: `Impossible de mettre à la corbeille : ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      if (mountedRef.current) setTrashing(false);
    }
  }, [confirmItems, recordUndo, refreshTrashCount, setApiError, trashing]);

  const progressPct =
    progress && progress.phase === 'visual' && progress.total_thumbs > 0
      ? Math.min(100, Math.round((progress.processed_thumbs / progress.total_thumbs) * 100))
      : null;

  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-[16px] bg-surface border border-border-subtle p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
              <IconSparkles size={14} stroke={1.75} />
              <span>Doublons & Nettoyage</span>
            </div>
            <p className="text-[12.5px] text-ink-secondary mt-1">
              Détecte les empreintes identiques, les candidats nom &amp; taille à vérifier, les miniatures similaires (≥ 90 % + 2 mots communs) et les dossiers vides.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {scanning ? (
              <button
                type="button"
                disabled={cancelling}
                onClick={handleCancelScan}
                className="h-9 px-3.5 rounded-[10px] bg-tray border border-border-default hover:border-border-strong text-[12.5px] font-medium text-ink flex items-center gap-1.5 transition-colors active:scale-[0.97] cursor-pointer disabled:opacity-50"
              >
                <IconPlayerStop size={15} stroke={1.9} className="text-rose-400" />
                <span>{cancelling ? 'Annulation…' : 'Annuler'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleStartScan()}
                style={{ backgroundColor: 'var(--user-accent)' }}
                className="h-9 px-4 rounded-[10px] text-white text-[12.5px] font-medium flex items-center gap-1.5 transition-opacity hover:brightness-110 active:scale-[0.97] cursor-pointer"
              >
                <IconRefresh size={15} stroke={1.9} />
                <span>{report ? 'Réanalyser' : 'Lancer l’analyse'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border-subtle">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center p-0.5 rounded-[10px] bg-tray border border-border-subtle">
              <button
                type="button"
                disabled={scanning}
                onClick={() => setScope('drive')}
                className={`h-7 px-2.5 rounded-[8px] text-[12px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                  scope === 'drive'
                    ? 'bg-surface-active text-ink'
                    : 'text-ink-muted hover:text-ink-secondary'
                }`}
              >
                Tout le Drive
              </button>
              <button
                type="button"
                disabled={scanning}
                onClick={() => {
                  setScope('folder');
                  setPickerOpen(true);
                }}
                className={`h-7 px-2.5 rounded-[8px] text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                  scope === 'folder'
                    ? 'bg-surface-active text-ink'
                    : 'text-ink-muted hover:text-ink-secondary'
                }`}
              >
                <IconFolderSearch size={13} stroke={1.8} />
                <span className="max-w-[160px] truncate">
                  {scope === 'folder' && targetFolder ? targetFolder.name : 'Dossier précis'}
                </span>
              </button>
            </div>

            {scope === 'folder' && targetFolder && (
              <button
                type="button"
                disabled={scanning}
                onClick={() => setPickerOpen(true)}
                className="text-[11.5px] text-ink-muted hover:text-ink underline cursor-pointer"
              >
                Changer
              </button>
            )}
          </div>

          <label className="flex items-center gap-2 text-[12.5px] text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeVisual}
              disabled={scanning}
              onChange={(e) => setIncludeVisual(e.target.checked)}
              className="accent-[var(--user-accent)] w-3.5 h-3.5 cursor-pointer"
            />
            <IconPhoto size={14} stroke={1.75} className="text-ink-muted" />
            <span>Comparer aussi les miniatures (≥ 90 % · 2 mots communs)</span>
          </label>
        </div>

        {scanning && progress && (
          <div className="rounded-[12px] bg-tray border border-border-subtle px-3.5 py-2.5 space-y-2">
            <div className="flex items-center justify-between text-[12px] text-ink-secondary tabular-data">
              <span>
                {progress.phase === 'visual'
                  ? `Comparaison visuelle des miniatures (${progress.processed_thumbs} / ${progress.total_thumbs})`
                  : 'Exploration des dossiers…'}
              </span>
              <span>
                {progress.scanned_dirs} dossier{progress.scanned_dirs > 1 ? 's' : ''} ·{' '}
                {progress.scanned_files} fichier{progress.scanned_files > 1 ? 's' : ''}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-surface-active overflow-hidden">
              {progressPct != null ? (
                <div
                  className="h-full rounded-full transition-[width] duration-150"
                  style={{ width: `${progressPct}%`, backgroundColor: 'var(--user-accent)' }}
                />
              ) : (
                <div
                  className="h-full w-1/3 rounded-full animate-pulse"
                  style={{ backgroundColor: 'var(--user-accent)' }}
                />
              )}
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-[10px] bg-rose-500/10 border border-rose-500/25 px-3 py-2 text-[12px] text-rose-400">
            {error}
          </div>
        )}
      </section>

      {!loadingCache && !scanning && !report && !error && (
        <section className="rounded-[16px] bg-surface border border-border-subtle py-14 px-6 flex flex-col items-center justify-center text-center gap-2">
          <span className="w-11 h-11 rounded-[12px] bg-tray border border-border-subtle flex items-center justify-center text-ink-muted">
            <IconFolderSearch size={22} stroke={1.5} />
          </span>
          <div className="text-[14px] font-medium text-ink mt-1">
            Aucune analyse récente
          </div>
          <p className="text-[12.5px] text-ink-muted max-w-md">
            Choisissez « Tout le Drive » ou un dossier précis puis lancez l’analyse pour repérer les doublons et les dossiers vides.
          </p>
        </section>
      )}

      {report && (
        <>
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-[14px] bg-surface border border-border-subtle px-4 py-3">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                Espace récupérable
              </div>
              <div className="text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-data mt-1">
                {formatBytes(report.total_reclaimable_bytes)}
              </div>
            </div>
            <div className="rounded-[14px] bg-surface border border-border-subtle px-4 py-3">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                Groupes détectés
              </div>
              <div className="text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-data mt-1">
                {report.duplicate_groups.length}
              </div>
            </div>
            <div className="rounded-[14px] bg-surface border border-border-subtle px-4 py-3">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                Dossiers vides
              </div>
              <div className="text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-data mt-1">
                {report.empty_folders.length}
              </div>
            </div>
            <div className="rounded-[14px] bg-surface border border-border-subtle px-4 py-3">
              <div className="text-[10.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                Périmètre analysé
              </div>
              <div className="text-[13px] font-semibold text-ink truncate mt-1.5">
                {report.root_name}
              </div>
              <div className="text-[11px] text-ink-muted tabular-data mt-0.5 truncate">
                {report.scanned_files} fichiers · {report.scanned_dirs} dossiers
                {report.scanned_at ? ` · ${formatScannedTime(report.scanned_at)}` : ''}
              </div>
            </div>
          </section>

          {report.truncated && (
            <div className="rounded-[10px] bg-[var(--badge-amber-bg)] text-[var(--badge-amber-ink)] px-3.5 py-2 text-[12px]">
              L’analyse a atteint sa limite de sécurité (dossiers, fichiers ou miniatures). Utilisez « Dossier précis » pour un scan ciblé complet.
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center p-0.5 rounded-[10px] bg-tray border border-border-subtle">
              <button
                type="button"
                onClick={() => setSection('duplicates')}
                className={`h-8 px-3 rounded-[8px] text-[12.5px] font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                  section === 'duplicates'
                    ? 'bg-surface-active text-ink'
                    : 'text-ink-muted hover:text-ink-secondary'
                }`}
              >
                <IconCopy size={14} stroke={1.75} />
                <span>Doublons</span>
                <span className="px-1.5 py-[1px] rounded-full bg-surface text-[10.5px] tabular-data text-ink-secondary">
                  {report.duplicate_groups.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setSection('empty')}
                className={`h-8 px-3 rounded-[8px] text-[12.5px] font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                  section === 'empty'
                    ? 'bg-surface-active text-ink'
                    : 'text-ink-muted hover:text-ink-secondary'
                }`}
              >
                <IconFolderOpen size={14} stroke={1.75} />
                <span>Dossiers vides</span>
                <span className="px-1.5 py-[1px] rounded-full bg-surface text-[10.5px] tabular-data text-ink-secondary">
                  {report.empty_folders.length}
                </span>
              </button>
            </div>

            {section === 'duplicates' &&
              filteredGroups.some((group) => group.match_kind !== 'name_size') && (
              <button
                type="button"
                onClick={handleKeepNewestAll}
                className="h-8 px-3 rounded-[9px] bg-surface border border-border-subtle hover:border-border-default text-[12px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <IconCheck size={14} stroke={2} />
                <span>Sélectionner les copies (garder le plus récent)</span>
              </button>
            )}

            {section === 'empty' && report.empty_folders.length > 0 && (
              <button
                type="button"
                onClick={handleSelectAllEmpty}
                className="h-8 px-3 rounded-[9px] bg-surface border border-border-subtle hover:border-border-default text-[12px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <IconCheck size={14} stroke={2} />
                <span>Tout sélectionner</span>
              </button>
            )}
          </div>

          {section === 'duplicates' && (
            <div className="flex flex-col gap-3">
              {report.duplicate_groups.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', 'Tous', matchCounts.all],
                      ['hash', 'Hash exact', matchCounts.hash],
                      ['name_size', 'Candidats nom & taille', matchCounts.name_size],
                      ['visual', 'Visuels ≥ 90 %', matchCounts.visual],
                    ] as const
                  ).map(([key, label, count]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setMatchFilter(key)}
                      className={`h-7 px-2.5 rounded-full text-[11.5px] font-medium border transition-colors cursor-pointer tabular-data ${
                        matchFilter === key
                          ? 'bg-surface-active border-border-strong text-ink'
                          : 'bg-surface border-border-subtle text-ink-muted hover:text-ink'
                      }`}
                    >
                      {label} ({count})
                    </button>
                  ))}
                </div>
              )}

              {filteredGroups.length === 0 ? (
                <div className="rounded-[16px] bg-surface border border-border-subtle py-12 px-6 text-center text-[13px] text-ink-muted">
                  Aucun doublon détecté dans ce filtre.
                </div>
              ) : (
                filteredGroups.map((group) => {
                  const badge = matchBadge(group);
                  return (
                    <div
                      key={group.id}
                      data-testid={`duplicate-group-${group.id}`}
                      className="rounded-[14px] bg-surface border border-border-subtle overflow-hidden"
                    >
                      <div className="px-4 py-2.5 border-b border-border-subtle bg-tray/40 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold shrink-0 ${badge.styleClass}`}
                          >
                            {badge.label}
                          </span>
                          <span className="text-[12px] text-ink-secondary tabular-data">
                            {group.items.length} fichiers ·{' '}
                            {group.match_kind === 'name_size' ? (
                              <span className="font-semibold text-ink">à vérifier</span>
                            ) : (
                              <>
                                <span className="font-semibold text-ink">
                                  {formatBytes(group.reclaimable_bytes)}
                                </span>{' '}récupérables
                              </>
                            )}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={group.match_kind === 'name_size'}
                          title={
                            group.match_kind === 'name_size'
                              ? 'Comparez le contenu avant toute suppression'
                              : undefined
                          }
                          onClick={() => handleKeepNewestInGroup(group)}
                          className="h-7 px-2.5 rounded-[8px] bg-surface border border-border-subtle hover:border-border-default text-[11.5px] font-medium text-ink-secondary hover:text-ink cursor-pointer transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          {group.match_kind === 'name_size'
                            ? 'Vérification requise'
                            : 'Garder le plus récent'}
                        </button>
                      </div>

                      <div className="divide-y divide-border-subtle">
                        {group.items.map((item, idx) => {
                          const checked = selectedIds.has(item.id);
                          const isImage = classifyPreview(item.name, item.mime_type) === 'image';
                          return (
                            <div
                              key={item.id}
                              className={`flex items-center gap-3 px-4 py-2.5 transition-colors ${
                                checked ? 'bg-surface-active/70' : 'hover:bg-surface-hover/60'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                aria-label={`Sélectionner ${item.name}`}
                                disabled={group.match_kind === 'name_size'}
                                title={
                                  group.match_kind === 'name_size'
                                    ? 'Candidat non vérifié : contenu à comparer'
                                    : undefined
                                }
                                onChange={() => toggleId(item.id)}
                                className="accent-[var(--user-accent)] w-4 h-4 shrink-0 cursor-pointer"
                              />
                              <button
                                type="button"
                                onClick={() => handleOpenFilePreview(item)}
                                className="w-9 h-9 rounded-[8px] bg-tray border border-border-subtle overflow-hidden flex items-center justify-center shrink-0 cursor-pointer"
                              >
                                {item.has_thumbnail || isImage ? (
                                  <img
                                    src={thumbUrl(item.id, isImage, false)}
                                    alt=""
                                    loading="lazy"
                                    decoding="async"
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <IconFile size={16} stroke={1.75} className="text-ink-muted" />
                                )}
                              </button>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenFilePreview(item)}
                                    title={item.name}
                                    className="text-[13px] font-medium text-ink truncate hover:underline cursor-pointer text-left"
                                  >
                                    {item.name}
                                  </button>
                                  {idx === 0 && (
                                    <span className="px-1.5 py-[1px] rounded-[5px] bg-tray border border-border-subtle text-[10px] font-medium text-ink-secondary shrink-0">
                                      Plus récent
                                    </span>
                                  )}
                                </div>
                                <div
                                  title={item.parent_path}
                                  className="text-[11px] text-ink-muted truncate mt-0.5"
                                >
                                  {item.parent_path}
                                </div>
                              </div>
                              <div className="hidden sm:block text-right shrink-0 tabular-data">
                                <div className="text-[12.5px] font-medium text-ink">
                                  {formatBytes(item.size)}
                                </div>
                                <div className="text-[11px] text-ink-muted">
                                  {formatDate(item.last_modified_at)}
                                </div>
                              </div>
                              {item.parent_id != null && (
                                <button
                                  type="button"
                                  aria-label={`Ouvrir l'emplacement de ${item.name}`}
                                  title="Ouvrir l'emplacement"
                                  onClick={() =>
                                    handleRevealLocation(item.parent_id, item.parent_path, item.id)
                                  }
                                  className="w-7 h-7 rounded-[7px] flex items-center justify-center text-ink-muted hover:text-ink hover:bg-tray transition-colors cursor-pointer shrink-0"
                                >
                                  <IconExternalLink size={14} stroke={1.75} />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {section === 'empty' && (
            <div className="rounded-[14px] bg-surface border border-border-subtle overflow-hidden">
              {report.empty_folders.length === 0 ? (
                <div className="py-12 px-6 text-center text-[13px] text-ink-muted">
                  Aucun dossier vide trouvé.
                </div>
              ) : (
                <div className="divide-y divide-border-subtle">
                  {report.empty_folders.map((folder: EmptyFolderItem) => {
                    const checked = selectedIds.has(folder.id);
                    return (
                      <div
                        key={folder.id}
                        className={`flex items-center gap-3 px-4 py-2.5 transition-colors ${
                          checked ? 'bg-surface-active/70' : 'hover:bg-surface-hover/60'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={`Sélectionner ${folder.name}`}
                          onChange={() => toggleId(folder.id)}
                          className="accent-[var(--user-accent)] w-4 h-4 shrink-0 cursor-pointer"
                        />
                        <span className="w-8 h-8 rounded-[8px] bg-tray border border-border-subtle flex items-center justify-center shrink-0">
                          <IconFolderFilled
                            size={18}
                            style={{ color: folder.color || 'var(--user-accent)' }}
                          />
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-medium text-ink truncate" title={folder.name}>
                            {folder.name}
                          </div>
                          <div
                            title={folder.parent_path}
                            className="text-[11px] text-ink-muted truncate mt-0.5"
                          >
                            {folder.parent_path}
                          </div>
                        </div>
                        <div className="hidden sm:block text-[11px] text-ink-muted tabular-data shrink-0">
                          {formatDate(folder.last_modified_at)}
                        </div>
                        {folder.parent_id != null && (
                          <button
                            type="button"
                            aria-label={`Ouvrir le dossier parent de ${folder.name}`}
                            title="Ouvrir le dossier parent"
                            onClick={() =>
                              handleRevealLocation(folder.parent_id, folder.parent_path, folder.id)
                            }
                            className="w-7 h-7 rounded-[7px] flex items-center justify-center text-ink-muted hover:text-ink hover:bg-tray transition-colors cursor-pointer shrink-0"
                          >
                            <IconExternalLink size={14} stroke={1.75} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}

      <AnimatePresence>
        {selectedIds.size > 0 && (
          <motion.div
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.96 }}
            animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 pl-4 pr-2.5 py-2 rounded-full bg-surface/95 backdrop-blur-md border border-border-default shadow-2xl"
          >
            <div className="text-[12.5px] font-medium text-ink tabular-data whitespace-nowrap">
              {selectedIds.size} élément{selectedIds.size > 1 ? 's' : ''}
              {selectedBytes > 0 && (
                <span className="text-ink-muted font-normal"> · {formatBytes(selectedBytes)}</span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              aria-label="Désélectionner"
              className="w-7 h-7 rounded-full bg-tray hover:bg-surface-hover flex items-center justify-center text-ink-secondary hover:text-ink transition-colors cursor-pointer"
            >
              <IconX size={14} stroke={2} />
            </button>
            <button
              type="button"
              disabled={trashing}
              onClick={handleRequestTrash}
              className="h-8 px-3.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-[12.5px] font-medium flex items-center gap-1.5 transition-colors active:scale-[0.97] cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <IconTrash size={14} stroke={1.9} />
              <span>Mettre à la corbeille</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <FolderPickerModal
        open={pickerOpen}
        mode="select"
        itemCount={0}
        excludedIds={[]}
        rootFolder={rootFolder}
        onCancel={() => {
          setPickerOpen(false);
          if (!targetFolder) setScope('drive');
        }}
        onConfirm={(dirId, dirName) => {
          setTargetFolder({ id: dirId, name: dirName || `Dossier #${dirId}` });
          setScope('folder');
          setPickerOpen(false);
        }}
      />

      <ConfirmTrashModal
        items={confirmItems}
        permanent={false}
        onCancel={() => setConfirmItems([])}
        onConfirm={() => void handleConfirmTrash()}
      />
    </div>
  );
});
