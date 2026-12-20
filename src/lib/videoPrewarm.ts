import { api, type QuickLookInfo } from './tauri';
import { registerSessionResetHook } from '../stores/driveCache';

export const VIDEO_HOVER_PREWARM_DELAY_MS = 180;
const PREWARM_COOLDOWN_MS = 60_000;

interface ProxySession {
  origin: string;
  nonce: string;
}

const lastPrewarmedAt = new Map<number, number>();
let pendingTimer: number | null = null;
let pendingFileId: number | null = null;
let proxySession: ProxySession | null = null;
let sessionWarmStarted = false;

registerSessionResetHook(() => {
  if (pendingTimer != null) {
    window.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingFileId = null;
  lastPrewarmedAt.clear();
  proxySession = null;
  sessionWarmStarted = false;
});

export function learnProxySessionFromInfo(info: QuickLookInfo | null | undefined): void {
  if (!info?.media_url) return;
  try {
    const parsed = new URL(info.media_url);
    const nonce = parsed.searchParams.get('nonce');
    if (nonce && parsed.origin.startsWith('http://127.0.0.1:')) {
      proxySession = { origin: parsed.origin, nonce };
    }
  } catch {
    // Ignore invalid URLs (e.g. unit test stubs)
  }
}

export function buildSyncQuickLookInfo(fileId: number): QuickLookInfo | null {
  if (!proxySession) return null;
  const { origin, nonce } = proxySession;
  return {
    preview_url: `${origin}/media/${fileId}?mode=preview&nonce=${nonce}`,
    media_url: `${origin}/media/${fileId}?mode=download&nonce=${nonce}`,
    transcode_url: `${origin}/media/${fileId}?mode=transcode&nonce=${nonce}`,
  };
}

export function warmProxySessionInfo(): void {
  if (proxySession || sessionWarmStarted) return;
  sessionWarmStarted = true;
  void api
    .getQuicklookInfo(0)
    .then((info) => {
      learnProxySessionFromInfo(info);
    })
    .catch(() => {
      sessionWarmStarted = false;
    });
}

function shouldPrewarm(fileId: number): boolean {
  const prev = lastPrewarmedAt.get(fileId);
  return prev == null || Date.now() - prev > PREWARM_COOLDOWN_MS;
}

export function prewarmVideoImmediate(fileId: number): void {
  if (!shouldPrewarm(fileId)) return;
  lastPrewarmedAt.set(fileId, Date.now());
  void api.prewarmVideo(fileId).catch(() => {});
}

export function scheduleVideoPrewarm(fileId: number): void {
  if (pendingTimer != null) {
    window.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingFileId = fileId;
  if (!shouldPrewarm(fileId)) return;
  pendingTimer = window.setTimeout(() => {
    pendingTimer = null;
    if (pendingFileId === fileId) {
      prewarmVideoImmediate(fileId);
    }
  }, VIDEO_HOVER_PREWARM_DELAY_MS);
}

export function cancelVideoPrewarm(fileId?: number): void {
  if (fileId != null && pendingFileId !== fileId) return;
  if (pendingTimer != null) {
    window.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingFileId = null;
}
