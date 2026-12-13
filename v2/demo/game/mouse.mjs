import { canLock, lock, lockedCanvas, unlock } from '../runtime/pointer-lock.mjs';

export function gameMouse(viewport, hint, onUnlock) {
  const desktop = matchMedia('(any-pointer: fine)');
  let canvas, pending, captured = false, fallback = false;
  let enabled = false, restore = false;

  function showHint() {
    hint.hidden = !enabled || !desktop.matches || captured || pending || !canLock(canvas);
    hint.textContent = fallback ? 'Glisse la souris pour regarder autour de toi' : 'Avance ou clique pour contrôler la caméra';
  }

  function failed() {
    if (!pending) return;
    fallback = pending === 'click';
    pending = undefined;
    showHint();
  }

  function request(fromClick = false) {
    if (!enabled || !canLock(canvas) || fallback || document.hidden || !document.hasFocus()) return false;
    if (pending || lockedCanvas() === canvas) return true;
    if (!fromClick && (!desktop.matches || (!restore && !navigator.userActivation?.isActive))) return false;
    restore = false;
    pending = fromClick ? 'click' : 'auto';
    showHint();
    try {
      lock(canvas)?.catch(failed);
    } catch {
      failed();
    }
    return true;
  }

  function release() {
    enabled = false;
    captured = false;
    if (canvas && lockedCanvas() === canvas) {
      restore = true;
      unlock();
    }
    showHint();
  }

  document.addEventListener('pointerlockchange', () => {
    if (!canvas) return;
    if (lockedCanvas() === canvas) {
      pending = undefined;
      if (!enabled || document.hidden || !document.hasFocus()) return release();
      captured = true;
      canvas.focus({ preventScroll: true });
    } else if (captured) {
      captured = false;
      onUnlock();
    } else if (enabled && restore) {
      request();
    }
    showHint();
  });
  document.addEventListener('pointerlockerror', failed);
  desktop.addEventListener('change', showHint);

  return {
    get locked() { return Boolean(canvas && lockedCanvas() === canvas); },
    resume() {
      canvas = viewport.querySelector('canvas');
      if (!enabled) fallback = false;
      enabled = true;
      if (!request()) showHint();
    },
    request,
    release,
  };
}
