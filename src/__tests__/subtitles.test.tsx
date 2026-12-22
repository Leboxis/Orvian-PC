import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {
    onmessage: ((msg: unknown) => void) | null = null;
  },
}));

import { ContextMenu } from '../components/ContextMenu';
import { SubtitleToast } from '../components/SubtitleToast';
import { VideoPlayer } from '../components/VideoPlayer';
import { findActiveCue, parseVtt } from '../lib/vtt';
import { useSubtitleStore } from '../stores/subtitleStore';
import type { FileItem } from '../lib/tauri';

const videoItem: FileItem = {
  id: 700,
  name: 'demo.mp4',
  type: 'file',
  size: 10_000_000,
  has_thumbnail: true,
  mime_type: 'video/mp4',
  is_favorite: false,
  categories: [],
};

const imageItem: FileItem = {
  id: 701,
  name: 'photo.png',
  type: 'file',
  size: 50_000,
  has_thumbnail: true,
  mime_type: 'image/png',
  is_favorite: false,
  categories: [],
};

const sampleVtt = `WEBVTT

NOTE orvian-lang=en orvian-translated=true orvian-cues=2 orvian-model=Cohere_Transcribe_2_Nano_Q8_+_Hy-MT3_1.8B_Q8

1
00:00:00.500 --> 00:00:03.000
Bonjour à tous.

2
00:00:04.200 --> 00:00:07.500
Bienvenue dans cette vidéo
en français.
`;

describe('AI French subtitles', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useSubtitleStore.getState().reset();
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn(async () => undefined),
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'load', {
      configurable: true,
      value: vi.fn(),
    });
  });

  it('parses WebVTT cues and resolves active cue by playback timestamp', () => {
    const cues = parseVtt(sampleVtt);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({ start: 0.5, end: 3.0, text: 'Bonjour à tous.' });
    expect(cues[1].text).toBe('Bienvenue dans cette vidéo\nen français.');
    expect(findActiveCue(cues, 0.2)).toBeNull();
    expect(findActiveCue(cues, 1.5)?.text).toBe('Bonjour à tous.');
    expect(findActiveCue(cues, 3.6)).toBeNull();
    expect(findActiveCue(cues, 5.0)?.text).toContain('Bienvenue');
  });

  it('shows Prepare subtitles action in ContextMenu only for non-trash videos', () => {
    const onPrepare = vi.fn();
    const { rerender } = render(
      <ContextMenu
        item={videoItem}
        position={{ x: 20, y: 20 }}
        categories={[]}
        isPinned={false}
        onClose={vi.fn()}
        onDownload={vi.fn()}
        onPrepareSubtitles={onPrepare}
        onRename={vi.fn()}
        onDuplicate={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleCategory={vi.fn()}
        onTogglePin={vi.fn()}
        onTrash={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Préparer les sous-titres \(FR\)/i }));
    expect(onPrepare).toHaveBeenCalledTimes(1);

    rerender(
      <ContextMenu
        item={imageItem}
        position={{ x: 20, y: 20 }}
        categories={[]}
        isPinned={false}
        onClose={vi.fn()}
        onDownload={vi.fn()}
        onPrepareSubtitles={onPrepare}
        onRename={vi.fn()}
        onDuplicate={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleCategory={vi.fn()}
        onTogglePin={vi.fn()}
        onTrash={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /sous-titres/i })).not.toBeInTheDocument();

    rerender(
      <ContextMenu
        item={videoItem}
        position={{ x: 20, y: 20 }}
        categories={[]}
        isPinned={false}
        inTrash
        onClose={vi.fn()}
        onDownload={vi.fn()}
        onPrepareSubtitles={onPrepare}
        onRename={vi.fn()}
        onDuplicate={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleCategory={vi.fn()}
        onTogglePin={vi.fn()}
        onTrash={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /sous-titres/i })).not.toBeInTheDocument();

    rerender(
      <ContextMenu
        item={videoItem}
        position={{ x: 20, y: 20 }}
        categories={[]}
        isPinned={false}
        subtitleStatus="running"
        onClose={vi.fn()}
        onDownload={vi.fn()}
        onPrepareSubtitles={onPrepare}
        onRename={vi.fn()}
        onDuplicate={vi.fn()}
        onToggleFavorite={vi.fn()}
        onToggleCategory={vi.fn()}
        onTogglePin={vi.fn()}
        onTrash={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /Sous-titres FR en cours/i })).toBeDisabled();
  });

  it('keeps SubtitleToast strictly at z-40 (behind z-50 video overlay) and supports cancel', () => {
    invokeMock.mockResolvedValue(true);
    useSubtitleStore.getState().applyProgress({
      file_id: 700,
      file_name: 'demo.mp4',
      stage: 'transcribing',
      percent: 42,
      detail: 'Transcription (Cohere Transcribe 2 Nano Q8)…',
      error: null,
      info: null,
    });

    render(<SubtitleToast />);
    const layer = screen.getByTestId('subtitle-toast-layer');
    expect(layer.className).toContain('z-40');
    expect(layer.className).not.toContain('z-50');
    expect(screen.getByText('demo.mp4')).toBeInTheDocument();
    expect(layer.querySelector('[style*="scaleX(0.42)"]')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Annuler la génération des sous-titres/i }));
    expect(invokeMock).toHaveBeenCalledWith('cancel_subtitle_job', { fileId: 700 });
  });

  it('loads cached FR subtitles in VideoPlayer, toggles cue display, or starts generation when absent', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_subtitle_status') {
        return {
          file_id: 700,
          subtitle_url: 'http://127.0.0.1:9999/subtitles/700?nonce=x',
          source_language: 'en',
          translated: true,
          cue_count: 2,
          model_name: 'Cohere Transcribe 2 Nano Q8 + Hy-MT3 1.8B Q8',
        };
      }
      if (cmd === 'get_subtitle_vtt') {
        return sampleVtt;
      }
      return null;
    });

    const { rerender } = render(
      <VideoPlayer fileId={700} src="http://127.0.0.1:9999/media/700?mode=download&nonce=x" title="demo.mp4" />,
    );

    const ccBtn = await screen.findByRole('button', { name: /Sous-titres IA \(FR\)/i });
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('get_subtitle_vtt', { fileId: 700 });
    });

    const video = screen.getByLabelText('demo.mp4') as HTMLVideoElement;
    Object.defineProperty(video, 'currentTime', { configurable: true, value: 1.5 });
    fireEvent.timeUpdate(video);

    expect(screen.queryByTestId('video-subtitle-cue')).not.toBeInTheDocument();
    fireEvent.click(ccBtn);
    expect(await screen.findByTestId('video-subtitle-cue')).toHaveTextContent('Bonjour à tous.');

    fireEvent.click(ccBtn);
    expect(screen.queryByTestId('video-subtitle-cue')).not.toBeInTheDocument();

    // Uncached video starts generation when clicked
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
    rerender(
      <VideoPlayer
        key={702}
        fileId={702}
        src="http://127.0.0.1:9999/media/702?mode=download&nonce=x"
        title="new_video.mp4"
      />,
    );
    const newBtn = await screen.findByRole('button', { name: /Sous-titres IA \(FR\)/i });
    fireEvent.click(newBtn);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('start_subtitle_generation', {
        fileId: 702,
        fileName: 'new_video.mp4',
      });
    });
  });
});
