import '@testing-library/jest-dom/vitest';

if (typeof window !== 'undefined') {
  // jsdom logs "Not implemented" on window.scrollTo; silence it for motion/Lenis tests.
  window.scrollTo = () => {};
}

if (typeof HTMLMediaElement !== 'undefined') {
  HTMLMediaElement.prototype.load = () => {};
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  HTMLMediaElement.prototype.pause = () => {};
}
