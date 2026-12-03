export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 o';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const idx = Math.max(0, Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1));
  const val = bytes / 1024 ** idx;
  const formatted = idx === 0 ? `${Math.round(val)}` : val.toFixed(1).replace('.', ',');
  return `${formatted} ${units[idx]}`;
}

const DATE_FORMATTER = new Intl.DateTimeFormat('fr-FR', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

export function formatDate(unixSeconds: number | null | undefined): string {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return '—';
  const d = new Date(unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return '—';
  return DATE_FORMATTER.format(d);
}

export function getExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toLowerCase();
}

export function classifyPreview(name: string, mime?: string | null): 'image' | 'pdf' | 'video' | 'audio' | 'text' | 'other' {
  const m = (mime || '').toLowerCase();
  const ext = getExtension(name);
  if (m.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif'].includes(ext)) return 'image';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (
    m.startsWith('video/') ||
    ['mp4', 'mkv', 'avi', 'mpeg', 'mpg', 'mov', 'webm', 'wmv', 'flv', 'm4v', 'm2ts', 'vob', '3gp', 'ogv', 'divx', 'asf', 'rmvb'].includes(ext)
  ) {
    return 'video';
  }
  if (m.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(ext)) return 'audio';
  if (
    m.startsWith('text/') ||
    m === 'application/json' ||
    ['txt', 'md', 'json', 'ts', 'tsx', 'js', 'jsx', 'rs', 'toml', 'yaml', 'yml', 'css', 'html', 'py', 'sh', 'csv', 'xml', 'log', 'env', 'sql'].includes(ext)
  ) {
    return 'text';
  }
  return 'other';
}
