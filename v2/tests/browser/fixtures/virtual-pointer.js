// Only the camera and driving scenarios exercise relative input. No OS
// capture, cursor recentering or overrides of document.pointerLockElement.
window.__ZERANA_TEST_POINTER__ = {
  element: null,
  request(canvas) {
    this.element = canvas;
    queueMicrotask(() => document.dispatchEvent(new Event('pointerlockchange')));
  },
  release() {
    this.element = null;
    queueMicrotask(() => document.dispatchEvent(new Event('pointerlockchange')));
  },
};
