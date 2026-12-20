export interface SearchBranch {
  terms: string[];
  phrases: string[];
  extensions: string[];
  apiQuery: string;
  fallbackToken: string | null;
}

export interface ParsedSearchQuery {
  raw: string;
  branches: SearchBranch[];
  excludes: string[];
  extensions: string[];
  hasOperators: boolean;
}

const KNOWN_EXTENSIONS = new Set([
  'mp4', 'mkv', 'mov', 'avi', 'webm', 'wmv', 'ts', 'm4v', 'flv', 'mpeg', 'mpg',
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'svg', 'heic', 'heif', 'tiff',
  'mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma', 'opus',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'json', 'xml', 'rtf', 'odt', 'ods',
  'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'iso',
]);

export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function splitOrBranches(raw: string): string[] {
  const branches: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
      continue;
    }
    if (!inQuotes && ch === '|') {
      if (cur.trim()) branches.push(cur.trim());
      cur = '';
      continue;
    }
    if (
      !inQuotes &&
      /\s/.test(ch) &&
      (raw.slice(i + 1, i + 4) === 'OR ' ||
        raw.slice(i + 1, i + 4) === 'OU ' ||
        raw.slice(i + 1) === 'OR' ||
        raw.slice(i + 1) === 'OU')
    ) {
      if (cur.trim()) branches.push(cur.trim());
      cur = '';
      i += 3;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) branches.push(cur.trim());
  return branches.length > 0 ? branches : [raw.trim()];
}

function tokenizeBranch(input: string): { kind: 'term' | 'phrase' | 'exclude' | 'ext'; value: string }[] {
  const tokens: { kind: 'term' | 'phrase' | 'exclude' | 'ext'; value: string }[] = [];
  const re = /(-?)"([^"]+)"|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(input)) !== null) {
    if (match[2] !== undefined) {
      const norm = normalizeSearchText(match[2]).trim();
      if (!norm) continue;
      if (match[1] === '-') {
        tokens.push({ kind: 'exclude', value: norm });
      } else {
        tokens.push({ kind: 'phrase', value: norm });
      }
    } else if (match[3]) {
      const rawTok = match[3];
      if (rawTok.startsWith('-') && rawTok.length > 1) {
        const norm = normalizeSearchText(rawTok.slice(1)).trim();
        if (norm) tokens.push({ kind: 'exclude', value: norm });
      } else if (rawTok.startsWith('.') && rawTok.length > 1) {
        const ext = normalizeSearchText(rawTok.slice(1)).replace(/[^a-z0-9]/g, '');
        if (ext) tokens.push({ kind: 'ext', value: ext });
      } else {
        const norm = normalizeSearchText(rawTok).trim();
        if (norm) tokens.push({ kind: 'term', value: norm });
      }
    }
  }
  return tokens;
}

export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const trimmed = raw.trim();
  const excludes: string[] = [];
  const extSet = new Set<string>();
  const rawBranches = splitOrBranches(trimmed);
  const branches: SearchBranch[] = [];
  let hasOperators = rawBranches.length > 1;

  for (const rb of rawBranches) {
    const rawTokens = tokenizeBranch(rb);
    const terms: string[] = [];
    const phrases: string[] = [];
    const candidateExts: string[] = [];
    const branchExtSet = new Set<string>();

    for (const t of rawTokens) {
      if (t.kind === 'exclude') {
        excludes.push(t.value);
        hasOperators = true;
      } else if (t.kind === 'ext') {
        branchExtSet.add(t.value);
        extSet.add(t.value);
        hasOperators = true;
      } else if (t.kind === 'phrase') {
        phrases.push(t.value);
        hasOperators = true;
      } else if (KNOWN_EXTENSIONS.has(t.value)) {
        candidateExts.push(t.value);
      } else {
        terms.push(t.value);
      }
    }

    // Only promote bare known extensions (e.g. "mp4") to extension filter when
    // combined with at least one other positive term/phrase ("kayla mp4").
    if (candidateExts.length > 0) {
      if (terms.length > 0 || phrases.length > 0) {
        for (const ext of candidateExts) {
          branchExtSet.add(ext);
          extSet.add(ext);
        }
        hasOperators = true;
      } else {
        terms.push(...candidateExts);
      }
    }

    const positiveParts = [...phrases, ...terms];
    const apiQuery = positiveParts.join(' ');
    const fallbackCandidates = [...terms, ...phrases.flatMap((p) => p.split(/\s+/))]
      .filter((t) => t.length >= 2)
      .sort((a, b) => b.length - a.length);
    const fallbackToken =
      positiveParts.length > 1 || phrases.length > 0 ? (fallbackCandidates[0] ?? null) : null;

    branches.push({
      terms,
      phrases,
      extensions: Array.from(branchExtSet),
      apiQuery,
      fallbackToken,
    });
  }

  return {
    raw: trimmed,
    branches,
    excludes,
    extensions: Array.from(extSet),
    hasOperators,
  };
}

function getNormalizedExtension(normName: string): string {
  const dot = normName.lastIndexOf('.');
  if (dot <= 0 || dot === normName.length - 1) return '';
  return normName.slice(dot + 1);
}

export function matchesSearchQuery(itemName: string, parsed: ParsedSearchQuery): boolean {
  if (!parsed.raw) return true;
  const normName = normalizeSearchText(itemName);

  for (const ex of parsed.excludes) {
    if (normName.includes(ex)) return false;
  }

  const ext = getNormalizedExtension(normName);
  return parsed.branches.some((b) => {
    if (b.extensions.length > 0 && !b.extensions.includes(ext)) return false;
    for (const ph of b.phrases) {
      if (!normName.includes(ph)) return false;
    }
    for (const term of b.terms) {
      if (!normName.includes(term)) return false;
    }
    return true;
  });
}

export function matchesExcludesAndExtensions(itemName: string, parsed: ParsedSearchQuery): boolean {
  const exts = parsed.branches.length === 1 ? parsed.branches[0].extensions : parsed.extensions;
  if (parsed.excludes.length === 0 && exts.length === 0) return true;
  const normName = normalizeSearchText(itemName);
  for (const ex of parsed.excludes) {
    if (normName.includes(ex)) return false;
  }
  if (exts.length > 0) {
    const ext = getNormalizedExtension(normName);
    if (!exts.includes(ext)) return false;
  }
  return true;
}

export function scoreSearchResult(itemName: string, parsed: ParsedSearchQuery): number {
  const normName = normalizeSearchText(itemName);
  const dot = normName.lastIndexOf('.');
  const baseName = dot > 0 ? normName.slice(0, dot) : normName;
  const words = normName.split(/[\s._\-/()[\]]+/).filter(Boolean);

  let best = 0;
  for (const b of parsed.branches) {
    let score = 0;
    if (b.apiQuery && baseName === b.apiQuery) score += 1000;
    else if (b.apiQuery && normName.includes(b.apiQuery)) score += 250;

    for (const ph of b.phrases) {
      if (normName.includes(ph)) score += 400;
    }
    for (const term of b.terms) {
      if (normName.startsWith(term)) score += 120;
      else if (words.some((w) => w.startsWith(term))) score += 45;
      else if (normName.includes(term)) score += 15;
    }
    if (score > best) best = score;
  }

  return best + Math.max(0, 30 - normName.length * 0.2);
}
