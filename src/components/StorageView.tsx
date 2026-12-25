import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  IconAlertTriangle,
  IconCloud,
  IconFile,
  IconFileText,
  IconFileZip,
  IconMusic,
  IconPhoto,
  IconRefresh,
  IconVideo,
} from '@tabler/icons-react';
import { motion } from 'motion/react';
import { formatBytes } from '../lib/format';
import {
  api,
  thumbUrl,
  type FileItem,
  type StorageAnalytics,
  type StorageCategoryStats,
} from '../lib/tauri';
import { useDriveStore } from '../stores/driveStore';
import { usePrefsStore } from '../stores/prefsStore';
import { CleanupView } from './CleanupView';

function categoryIcon(key: string) {
  switch (key) {
    case 'video':
      return IconVideo;
    case 'image':
      return IconPhoto;
    case 'documents':
      return IconFileText;
    case 'archive':
      return IconFileZip;
    case 'audio':
      return IconMusic;
    default:
      return IconFile;
  }
}

function pctLabel(part: number, total: number): string {
  if (total <= 0 || part <= 0) return '0%';
  const raw = (part / total) * 100;
  if (raw < 0.1) return '< 0,1%';
  if (raw < 10) return `${raw.toFixed(1).replace('.', ',')}%`;
  return `${Math.round(raw)}%`;
}

function DonutChart({
  categories,
  totalBytes,
  activeKey,
  onHover,
}: {
  categories: StorageCategoryStats[];
  totalBytes: number;
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const size = 168;
  const strokeWidth = 18;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  const segments = useMemo(() => {
    if (totalBytes <= 0) return [];
    let offset = 0;
    return categories
      .filter((c) => c.total_bytes > 0)
      .map((c) => {
        const fraction = c.total_bytes / totalBytes;
        const length = Math.max(fraction * circumference, 2);
        const seg = {
          ...c,
          fraction,
          dashArray: `${Math.max(0, length - 2)} ${circumference}`,
          dashOffset: -offset,
        };
        offset += length;
        return seg;
      });
  }, [categories, totalBytes, circumference]);

  const focused = activeKey ? categories.find((c) => c.key === activeKey) : null;

  return (
    <div className="relative flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--bg-surface-active)"
          strokeWidth={strokeWidth}
        />
        {segments.map((seg) => {
          const dimmed = activeKey !== null && activeKey !== seg.key;
          return (
            <circle
              key={seg.key}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={seg.color}
              strokeWidth={activeKey === seg.key ? strokeWidth + 2 : strokeWidth}
              strokeDasharray={seg.dashArray}
              strokeDashoffset={seg.dashOffset}
              strokeLinecap="butt"
              opacity={dimmed ? 0.28 : 1}
              onMouseEnter={() => onHover(seg.key)}
              onMouseLeave={() => onHover(null)}
              className="transition-[opacity,stroke-width] duration-150 cursor-pointer"
            />
          );
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-5">
        <span className="text-[11px] font-medium text-ink-muted truncate max-w-full">
          {focused ? focused.label : 'Analysé'}
        </span>
        <span className="text-[17px] font-semibold tracking-[-0.02em] text-ink tabular-data leading-tight mt-0.5">
          {formatBytes(focused ? focused.total_bytes : totalBytes)}
        </span>
        {focused && (
          <span className="text-[11px] font-medium tabular-data mt-0.5" style={{ color: focused.color }}>
            {pctLabel(focused.total_bytes, totalBytes)}
          </span>
        )}
      </div>
    </div>
  );
}

function HistorySparkline({
  history,
}: {
  history: StorageAnalytics['history'];
}) {
  const width = 360;
  const height = 104;
  const padX = 6;
  const padY = 10;

  const { pathD, areaD, firstVal, lastVal, lastPoint } = useMemo(() => {
    const totals = history.map((h) => h.files_bytes + h.trash_bytes + h.versions_bytes);
    const maxV = Math.max(...totals, 1);
    const minV = Math.min(...totals, maxV);
    const span = Math.max(maxV - minV, maxV * 0.15, 1);
    const coords = totals.map((val, idx) => {
      const x =
        history.length <= 1
          ? width / 2
          : padX + (idx / (history.length - 1)) * (width - padX * 2);
      const y = height - padY - ((val - (minV - span * 0.1)) / (span * 1.2)) * (height - padY * 2);
      return { x, y: Math.min(height - padY, Math.max(padY, y)) };
    });
    const line = coords
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const area =
      coords.length > 1
        ? `${line} L ${coords[coords.length - 1].x.toFixed(1)} ${(height - padY).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(height - padY).toFixed(1)} Z`
        : '';
    return {
      pathD: line,
      areaD: area,
      firstVal: totals[0] ?? 0,
      lastVal: totals[totals.length - 1] ?? 0,
      lastPoint: history[history.length - 1] ?? null,
    };
  }, [history]);

  return (
    <div className="flex flex-col justify-between h-full gap-3">
      <div className="w-full">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-[104px] overflow-visible">
          {areaD && <path d={areaD} fill="var(--user-accent)" opacity={0.12} />}
          {pathD && (
            <path
              d={pathD}
              fill="none"
              stroke="var(--user-accent)"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
        </svg>
        <div className="flex items-center justify-between text-[11px] text-ink-muted tabular-data mt-1">
          <span>Il y a 30 jours · {formatBytes(firstVal)}</span>
          <span>Aujourd'hui · {formatBytes(lastVal)}</span>
        </div>
      </div>

      {lastPoint && (
        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-border-subtle">
          <div className="rounded-[10px] bg-tray px-2.5 py-2 border border-border-subtle">
            <div className="text-[10.5px] uppercase tracking-[0.05em] text-ink-muted font-semibold">
              Fichiers
            </div>
            <div className="text-[13px] font-semibold text-ink tabular-data mt-0.5">
              {formatBytes(lastPoint.files_bytes)}
            </div>
          </div>
          <div className="rounded-[10px] bg-tray px-2.5 py-2 border border-border-subtle">
            <div className="text-[10.5px] uppercase tracking-[0.05em] text-ink-muted font-semibold">
              Versions
            </div>
            <div className="text-[13px] font-semibold text-ink tabular-data mt-0.5">
              {formatBytes(lastPoint.versions_bytes)}
            </div>
          </div>
          <div className="rounded-[10px] bg-tray px-2.5 py-2 border border-border-subtle">
            <div className="text-[10.5px] uppercase tracking-[0.05em] text-ink-muted font-semibold">
              Corbeille
            </div>
            <div className="text-[13px] font-semibold text-ink tabular-data mt-0.5">
              {formatBytes(lastPoint.trash_bytes)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const StorageOverview = memo(function StorageOverview() {
  const [data, setData] = useState<StorageAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoveredCat, setHoveredCat] = useState<string | null>(null);
  const [selectedCat, setSelectedCat] = useState<string>('all');
  const cacheStats = usePrefsStore((s) => s.cacheStats);
  const driveInfo = useDriveStore((s) => s.driveInfo);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getStorageAnalytics(forceRefresh);
      if (mountedRef.current) setData(res);
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<StorageAnalytics>('storage-analytics-updated', (ev) => {
      if (!disposed && mountedRef.current && ev.payload) {
        setData(ev.payload);
        setLoading(false);
      }
    })
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [load]);

  const handleOpenFile = useCallback((file: FileItem) => {
    useDriveStore.setState({ quickLookId: file.id, quickLookAdHoc: file });
  }, []);

  const liveUsedSize = driveInfo && driveInfo.size > 0 ? driveInfo.used_size : (data?.used_size ?? 0);
  const liveDriveSize = driveInfo && driveInfo.size > 0 ? driveInfo.size : (data?.drive_size ?? 0);
  const usedPct = liveDriveSize > 0 ? Math.min(100, (liveUsedSize / liveDriveSize) * 100) : 0;
  const freeBytes = Math.max(0, liveDriveSize - liveUsedSize);
  const unaccountedBytes = data ? Math.max(0, liveUsedSize - data.analyzed_bytes) : 0;
  const coveragePct =
    data && liveUsedSize > 0
      ? Math.min(100, Math.round((data.analyzed_bytes / liveUsedSize) * 100))
      : null;

  const nonEmptyCategories = useMemo(
    () => (data ? data.categories.filter((c) => c.top_files.length > 0 || c.total_bytes > 0) : []),
    [data],
  );

  const visibleCategories = useMemo(() => {
    if (selectedCat === 'all') return nonEmptyCategories;
    return nonEmptyCategories.filter((c) => c.key === selectedCat);
  }, [nonEmptyCategories, selectedCat]);

  const globalTop6 = useMemo(() => {
    if (!data) return [];
    const seen = new Set<number>();
    const all: (FileItem & { catColor: string; catLabel: string })[] = [];
    for (const c of data.categories) {
      for (const f of c.top_files) {
        if (!seen.has(f.id)) {
          seen.add(f.id);
          all.push({ ...f, catColor: c.color, catLabel: c.label });
        }
      }
    }
    all.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
    return all.slice(0, 6);
  }, [data]);

  if (loading && !data) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-ink-muted">
        <span className="h-6 w-6 rounded-full border-2 border-border-default border-t-[var(--user-accent)] animate-spin" />
        <span className="text-[13px]">Analyse du stockage en cours…</span>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-3 text-ink-muted px-6">
        <IconAlertTriangle size={34} stroke={1.4} className="text-rose-400" />
        <span className="text-[13.5px] text-ink">Impossible d'analyser le stockage</span>
        <span className="text-[12px] max-w-md text-center">{error}</span>
        <button
          type="button"
          onClick={() => void load(true)}
          className="h-8 px-3.5 rounded-[9px] bg-surface border border-border-default text-[12.5px] font-medium text-ink-secondary hover:text-ink cursor-pointer"
        >
          Réessayer
        </button>
      </div>
    );
  }

  if (!data) return null;

  const dominantCat = nonEmptyCategories[0] ?? null;

  return (
    <div className="flex flex-col gap-5">
        <section className="rounded-[16px] bg-surface border border-border-subtle p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                <IconCloud size={14} stroke={1.75} />
                <span>Vue d'ensemble du stockage</span>
              </div>
              <div className="flex items-baseline gap-2.5 mt-1.5">
                <span className="text-[32px] font-semibold tracking-[-0.03em] text-ink tabular-data leading-none">
                  {formatBytes(liveUsedSize)}
                </span>
                <span className="text-[14px] text-ink-muted tabular-data">
                  sur {formatBytes(liveDriveSize)} ({usedPct.toFixed(1).replace('.', ',')}%)
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="hidden sm:flex items-center gap-4 px-3.5 py-2 rounded-[10px] bg-tray border border-border-subtle text-[12px] tabular-data">
                <div>
                  <span className="text-ink-muted">Disponible </span>
                  <span className="font-semibold text-ink">{formatBytes(freeBytes)}</span>
                </div>
                <span className="w-px h-3.5 bg-border-subtle" />
                <div>
                  <span className="text-ink-muted">Cache local </span>
                  <span className="font-semibold text-ink">{formatBytes(cacheStats.disk_bytes)}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void load(true)}
                disabled={loading}
                aria-label="Actualiser l'analyse du stockage"
                className="h-9 px-3 rounded-[10px] bg-tray border border-border-subtle hover:border-border-default text-[12.5px] font-medium text-ink-secondary hover:text-ink flex items-center gap-1.5 transition-colors active:scale-[0.97] cursor-pointer disabled:opacity-50"
              >
                <IconRefresh size={14} stroke={1.75} className={loading ? 'animate-spin' : ''} />
                <span>Actualiser</span>
              </button>
            </div>
          </div>

          <div className="mt-4">
            <div className="h-2.5 w-full rounded-full bg-surface-active overflow-hidden flex gap-[2px]">
              {nonEmptyCategories.map((cat) => {
                const widthPct =
                  liveDriveSize > 0
                    ? (cat.total_bytes / liveDriveSize) * 100
                    : data.analyzed_bytes > 0
                      ? (cat.total_bytes / data.analyzed_bytes) * 100
                      : 0;
                if (widthPct <= 0) return null;
                return (
                  <div
                    key={cat.key}
                    title={`${cat.label} : ${formatBytes(cat.total_bytes)}`}
                    onMouseEnter={() => setHoveredCat(cat.key)}
                    onMouseLeave={() => setHoveredCat(null)}
                    style={{
                      width: `${Math.max(widthPct, 0.8)}%`,
                      backgroundColor: cat.color,
                      opacity: hoveredCat && hoveredCat !== cat.key ? 0.35 : 1,
                    }}
                    className="h-full transition-opacity duration-150 first:rounded-l-full last:rounded-r-full"
                  />
                );
              })}
              {unaccountedBytes > 0 && data.drive_size > 0 && (
                <div
                  title={`Reste du stockage (autres fichiers, corbeille, versions) : ${formatBytes(unaccountedBytes)}`}
                  style={{
                    width: `${(unaccountedBytes / data.drive_size) * 100}%`,
                    backgroundColor: 'var(--border-strong)',
                  }}
                  className="h-full last:rounded-r-full"
                />
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5 text-[11.5px] text-ink-muted">
              <span>
                {dominantCat
                  ? `Type dominant : ${dominantCat.label} (${pctLabel(dominantCat.total_bytes, data.analyzed_bytes)} de l'espace analysé)`
                  : 'Aucun fichier analysé'}
              </span>
              <span className="tabular-data">
                Base d'analyse : {data.analyzed_files.toLocaleString('fr-FR')} fichiers ({formatBytes(data.analyzed_bytes)}
                {coveragePct != null ? ` · ${coveragePct}% de l'espace utilisé` : ''})
              </span>
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-[16px] bg-surface border border-border-subtle p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-ink">
                Répartition par type de fichier
              </h2>
              <span className="text-[11.5px] text-ink-muted tabular-data">
                {nonEmptyCategories.length} catégories
              </span>
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-6">
              <DonutChart
                categories={nonEmptyCategories}
                totalBytes={data.analyzed_bytes}
                activeKey={hoveredCat}
                onHover={setHoveredCat}
              />

              <div className="flex-1 w-full flex flex-col gap-2.5 min-w-0">
                {nonEmptyCategories.map((cat) => {
                  const Icon = categoryIcon(cat.key);
                  const share =
                    data.analyzed_bytes > 0 ? (cat.total_bytes / data.analyzed_bytes) * 100 : 0;
                  const active = hoveredCat === cat.key;
                  return (
                    <button
                      key={cat.key}
                      type="button"
                      onMouseEnter={() => setHoveredCat(cat.key)}
                      onMouseLeave={() => setHoveredCat(null)}
                      onClick={() => setSelectedCat((prev) => (prev === cat.key ? 'all' : cat.key))}
                      className={`w-full text-left rounded-[10px] px-2.5 py-1.5 transition-colors cursor-pointer ${
                        active || selectedCat === cat.key
                          ? 'bg-surface-hover'
                          : 'hover:bg-surface-hover/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[12.5px]">
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: cat.color }}
                          />
                          <Icon size={14} stroke={1.75} className="text-ink-secondary shrink-0" />
                          <span className="font-medium text-ink truncate">{cat.label}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0 tabular-data">
                          <span className="font-semibold text-ink">{formatBytes(cat.total_bytes)}</span>
                          <span className="text-[11.5px] text-ink-muted w-11 text-right">
                            {pctLabel(cat.total_bytes, data.analyzed_bytes)}
                          </span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-tray overflow-hidden mt-1.5">
                        <div
                          className="h-full rounded-full transition-[width] duration-300"
                          style={{
                            width: `${Math.max(share, 1)}%`,
                            backgroundColor: cat.color,
                          }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="rounded-[16px] bg-surface border border-border-subtle p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-ink">
                {data.history.length >= 2
                  ? 'Évolution sur 30 jours'
                  : 'Plus gros fichiers du Drive'}
              </h2>
              <span className="text-[11.5px] text-ink-muted tabular-data">
                {data.history.length >= 2 ? 'Historique quotidien' : 'Top 6 global'}
              </span>
            </div>

            {data.history.length >= 2 ? (
              <HistorySparkline history={data.history} />
            ) : (
              <div className="flex flex-col gap-2">
                {globalTop6.map((file) => {
                  const maxSz = globalTop6[0]?.size ?? 1;
                  const ratio = Math.max(4, ((file.size ?? 0) / Math.max(maxSz, 1)) * 100);
                  return (
                    <button
                      key={file.id}
                      type="button"
                      onClick={() => handleOpenFile(file)}
                      className="w-full text-left rounded-[10px] px-2.5 py-2 hover:bg-surface-hover transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-3 text-[12.5px]">
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: file.catColor }}
                          />
                          <span className="text-ink truncate">{file.name}</span>
                        </span>
                        <span className="text-ink-secondary font-semibold tabular-data shrink-0">
                          {formatBytes(file.size ?? 0)}
                        </span>
                      </div>
                      <div className="h-1 w-full rounded-full bg-tray overflow-hidden mt-1.5">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${ratio}%`, backgroundColor: file.catColor }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-ink">
                Les 6 fichiers les plus lourds par catégorie
              </h2>
              <p className="text-[12px] text-ink-muted mt-0.5">
                Cliquez sur un fichier pour l'ouvrir dans QuickLook.
              </p>
            </div>

            <div className="flex items-center gap-1 p-1 rounded-[11px] bg-tray border border-border-subtle overflow-x-auto max-w-full">
              {[
                { key: 'all', label: 'Toutes' },
                ...nonEmptyCategories.map((c) => ({ key: c.key, label: c.label })),
              ].map((tab) => {
                const active = selectedCat === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setSelectedCat(tab.key)}
                    className={`relative z-10 h-7 px-2.5 rounded-[8px] text-[12px] font-medium transition-colors cursor-pointer shrink-0 ${
                      active ? 'text-ink' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="storage-cat-pill"
                        transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                        className="absolute inset-0 rounded-[8px] bg-surface border border-border-subtle -z-10"
                      />
                    )}
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className={`grid gap-4 ${
              visibleCategories.length === 1 ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-2'
            }`}
          >
            {visibleCategories.map((cat) => {
              const Icon = categoryIcon(cat.key);
              const maxFileSize = cat.top_files[0]?.size ?? 1;
              return (
                <div
                  key={cat.key}
                  className="rounded-[16px] bg-surface border border-border-subtle p-4 flex flex-col gap-3"
                >
                  <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border-subtle">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-8 h-8 rounded-[10px] flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: `${cat.color}1F`,
                          color: cat.color,
                        }}
                      >
                        <Icon size={16} stroke={1.85} />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-semibold text-ink truncate">
                          {cat.label}
                        </div>
                        <div className="text-[11.5px] text-ink-muted tabular-data">
                          {formatBytes(cat.total_bytes)} · {pctLabel(cat.total_bytes, data.analyzed_bytes)}
                        </div>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-tray border border-border-subtle text-ink-secondary tabular-data shrink-0">
                      Top {cat.top_files.length}
                    </span>
                  </div>

                  {cat.top_files.length === 0 ? (
                    <div className="py-6 text-center text-[12.5px] text-ink-muted">
                      Aucun fichier dans cette catégorie
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {cat.top_files.slice(0, 6).map((file, idx) => {
                        const sz = file.size ?? 0;
                        const barPct = Math.max(4, (sz / Math.max(maxFileSize, 1)) * 100);
                        return (
                          <button
                            key={file.id}
                            type="button"
                            onClick={() => handleOpenFile(file)}
                            className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[10px] hover:bg-surface-hover active:scale-[0.99] transition-all text-left cursor-pointer group"
                          >
                            <span className="w-4 text-[11px] font-semibold text-ink-muted tabular-data shrink-0 text-right">
                              {idx + 1}
                            </span>
                            {file.has_thumbnail ? (
                              <img
                                src={thumbUrl(file.id, cat.key === 'image', false)}
                                alt=""
                                loading="lazy"
                                className="w-8 h-8 rounded-[7px] object-cover bg-tray border border-border-subtle shrink-0"
                              />
                            ) : (
                              <span className="w-8 h-8 rounded-[7px] bg-tray border border-border-subtle flex items-center justify-center text-ink-muted shrink-0">
                                <Icon size={14} stroke={1.75} />
                              </span>
                            )}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  title={file.name}
                                  className="text-[12.5px] font-medium text-ink truncate group-hover:text-ink"
                                >
                                  {file.name}
                                </span>
                                <span className="text-[12px] font-semibold text-ink-secondary tabular-data shrink-0">
                                  {formatBytes(sz)}
                                </span>
                              </div>
                              <div className="h-1 w-full rounded-full bg-tray overflow-hidden mt-1.5">
                                <div
                                  className="h-full rounded-full"
                                  style={{ width: `${barPct}%`, backgroundColor: cat.color }}
                                />
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
    </div>
  );
});

export const StorageView = memo(function StorageView() {
  const [tab, setTab] = useState<'overview' | 'cleanup'>('overview');

  return (
    <div className="h-full overflow-y-auto pr-1 pb-20">
      <div className="max-w-[1120px] mx-auto flex flex-col gap-5 pt-4">
        <div className="flex items-center justify-between gap-3">
          <div className="relative flex items-center p-0.5 rounded-[11px] bg-tray border border-border-subtle">
            {(
              [
                ['overview', "Vue d'ensemble"],
                ['cleanup', 'Doublons & Nettoyage'],
              ] as const
            ).map(([key, label]) => {
              const active = tab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`relative z-10 h-8 px-3.5 rounded-[9px] text-[12.5px] font-medium transition-colors cursor-pointer ${
                    active ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="storage-subtab-pill"
                      transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                      className="absolute inset-0 rounded-[9px] bg-surface-active -z-10"
                    />
                  )}
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {tab === 'overview' ? <StorageOverview /> : <CleanupView />}
      </div>
    </div>
  );
});
