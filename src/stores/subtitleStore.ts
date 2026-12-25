import { create } from 'zustand';
import { api, type SubtitleInfo, type SubtitleProgressEvent, type SubtitleStage } from '../lib/tauri';
import { registerSessionResetHook } from './driveCache';

let resetSeq = 0;

export interface SubtitleJob {
  fileId: number;
  fileName: string;
  stage: SubtitleStage;
  percent: number;
  detail: string;
  error?: string | null;
  info?: SubtitleInfo | null;
  dismissed?: boolean;
  updatedAt: number;
}

export function isSubtitleJobRunning(stage: SubtitleStage | undefined): boolean {
  return (
    stage === 'queued' ||
    stage === 'downloading_model' ||
    stage === 'extracting_audio' ||
    stage === 'transcribing' ||
    stage === 'downloading_translator' ||
    stage === 'translating'
  );
}

interface SubtitleState {
  jobs: Record<number, SubtitleJob>;
  ready: Record<number, SubtitleInfo>;
  applyProgress: (ev: SubtitleProgressEvent) => void;
  setReadyInfo: (info: SubtitleInfo) => void;
  startGeneration: (fileId: number, fileName: string) => Promise<SubtitleInfo | null>;
  cancelGeneration: (fileId: number) => Promise<void>;
  dismissJob: (fileId: number) => void;
  reset: () => void;
}

export const useSubtitleStore = create<SubtitleState>((set, get) => ({
  jobs: {},
  ready: {},

  applyProgress: (ev) => {
    set((s) => {
      const nextReady =
        ev.stage === 'completed' && ev.info
          ? { ...s.ready, [ev.file_id]: ev.info }
          : s.ready;
      return {
        ready: nextReady,
        jobs: {
          ...s.jobs,
          [ev.file_id]: {
            fileId: ev.file_id,
            fileName: ev.file_name,
            stage: ev.stage,
            percent: Math.max(0, Math.min(100, Math.round(ev.percent))),
            detail: ev.detail,
            error: ev.error ?? null,
            info: ev.info ?? s.jobs[ev.file_id]?.info ?? null,
            dismissed: false,
            updatedAt: Date.now(),
          },
        },
      };
    });
  },

  setReadyInfo: (info) => {
    set((s) => ({
      ready: { ...s.ready, [info.file_id]: info },
    }));
  },

  startGeneration: async (fileId, fileName) => {
    const seq = resetSeq;
    const existing = get().jobs[fileId];
    if (existing && isSubtitleJobRunning(existing.stage)) {
      return null;
    }
    set((s) => ({
      jobs: {
        ...s.jobs,
        [fileId]: {
          fileId,
          fileName,
          stage: 'queued',
          percent: 0,
          detail: 'Préparation…',
          error: null,
          info: null,
          dismissed: false,
          updatedAt: Date.now(),
        },
      },
    }));
    try {
      const cached = await api.startSubtitleGeneration(fileId, fileName);
      if (seq !== resetSeq) return null;
      if (cached) {
        get().applyProgress({
          file_id: fileId,
          file_name: fileName,
          stage: 'completed',
          percent: 100,
          detail: 'Sous-titres FR prêts',
          error: null,
          info: cached,
        });
        return cached;
      }
      return null;
    } catch (err) {
      if (seq !== resetSeq) return null;
      const msg = err instanceof Error ? err.message : String(err);
      get().applyProgress({
        file_id: fileId,
        file_name: fileName,
        stage: 'failed',
        percent: 0,
        detail: 'Échec de la génération',
        error: msg,
        info: null,
      });
      return null;
    }
  },

  cancelGeneration: async (fileId) => {
    try {
      await api.cancelSubtitleJob(fileId);
    } catch {
      // ignore if job already finished
    }
  },

  dismissJob: (fileId) => {
    set((s) => {
      const job = s.jobs[fileId];
      if (!job) return s;
      return {
        jobs: {
          ...s.jobs,
          [fileId]: { ...job, dismissed: true },
        },
      };
    });
  },

  reset: () => {
    resetSeq += 1;
    set({ jobs: {}, ready: {} });
  },
}));

registerSessionResetHook(() => useSubtitleStore.getState().reset());
