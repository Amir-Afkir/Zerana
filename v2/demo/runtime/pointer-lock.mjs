// A native lock can warp the macOS cursor even in headless Chromium.
// Only the two camera scenarios supply an in-page substitute. All other
// automated runs keep normal drag input and never request an OS lock.
const automated = globalThis.navigator?.webdriver === true || globalThis.__ZERANA_AUTOMATED_TEST__ === true;
const virtual = automated ? globalThis.__ZERANA_TEST_POINTER__ : undefined;

export function canLock(canvas) {
  return !!canvas && (automated ? !!virtual : !!canvas.requestPointerLock);
}

export function lockedCanvas() {
  return automated ? virtual?.element ?? null : document.pointerLockElement;
}

export function lock(canvas) {
  if (automated) return virtual?.request(canvas);
  return canvas.requestPointerLock();
}

export function unlock() {
  if (automated) return virtual?.release();
  document.exitPointerLock();
}
