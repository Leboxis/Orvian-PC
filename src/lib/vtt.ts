export interface VttCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestamp(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return h * 3600 + m * 60 + s;
    }
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) {
      return m * 60 + s;
    }
  }
  return NaN;
}

/** Parses standard WebVTT text into sorted cues in seconds. */
export function parseVtt(raw: string): VttCue[] {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: VttCue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n');
    if (lines.length === 0) continue;
    const head = lines[0].trim();
    if (!head || head === 'WEBVTT' || head.startsWith('NOTE') || head.startsWith('STYLE') || head.startsWith('REGION')) {
      continue;
    }

    let timingIdx = 0;
    if (!lines[0].includes('-->')) {
      if (lines.length < 2 || !lines[1].includes('-->')) continue;
      timingIdx = 1;
    }

    const timingLine = lines[timingIdx];
    const arrowIdx = timingLine.indexOf('-->');
    if (arrowIdx < 0) continue;
    const startRaw = timingLine.slice(0, arrowIdx).trim();
    const endRaw = timingLine.slice(arrowIdx + 3).trim().split(/\s+/)[0] ?? '';
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const text = lines
      .slice(timingIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (!text) continue;
    cues.push({ start, end, text });
  }

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

/** Returns the active cue at `timeSec`, handling overlapping/nested cues safely. */
export function findActiveCue(cues: VttCue[], timeSec: number): VttCue | null {
  if (cues.length === 0 || !Number.isFinite(timeSec) || timeSec < 0) return null;
  for (const cue of cues) {
    if (cue.start > timeSec) break;
    if (timeSec <= cue.end) return cue;
  }
  return null;
}
