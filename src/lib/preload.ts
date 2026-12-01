let videoPlayerPromise: Promise<unknown> | null = null;
let imageViewerPromise: Promise<unknown> | null = null;

export function preloadVideoPlayer(): void {
  videoPlayerPromise ??= import('../components/VideoPlayer').catch(() => {
    videoPlayerPromise = null;
  });
}

export function preloadImageViewer(): void {
  imageViewerPromise ??= import('../components/ImageViewer').catch(() => {
    imageViewerPromise = null;
  });
}
