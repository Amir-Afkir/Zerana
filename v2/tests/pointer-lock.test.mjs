import test from 'node:test';
import assert from 'node:assert/strict';

// No test in this file has access to a browser or to the system cursor.
async function adapter(t, { webdriver, explicit = false, virtual } = {}) {
  const calls = [];
  const canvas = {
    requestPointerLock() {
      calls.push('lock');
      document.pointerLockElement = this;
    },
  };
  const globals = {
    navigator: { webdriver },
    document: {
      pointerLockElement: null,
      exitPointerLock() {
        calls.push('unlock');
        this.pointerLockElement = null;
      },
    },
    __ZERANA_AUTOMATED_TEST__: explicit,
    __ZERANA_TEST_POINTER__: virtual,
  };
  for (const [key, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else delete globalThis[key];
    });
  }
  const pointer = await import('../demo/runtime/pointer-lock.mjs?case=' + encodeURIComponent(t.name));
  return { pointer, canvas, calls };
}

for (const options of [{ webdriver: true }, { webdriver: false, explicit: true }]) {
  test('automation cannot request or release a system lock ' + JSON.stringify(options), async t => {
    const { pointer, canvas, calls } = await adapter(t, options);
    assert.equal(pointer.canLock(canvas), false);
    pointer.lock(canvas);
    assert.equal(pointer.lockedCanvas(), null);
    pointer.unlock();
    assert.deepEqual(calls, []);
  });
}

test('camera tests can only capture their virtual pointer', async t => {
  const virtual = {
    request(canvas) { this.element = canvas; },
    release() { this.element = null; },
  };
  const { pointer, canvas, calls } = await adapter(t, { webdriver: true, virtual });
  assert.equal(pointer.canLock(canvas), true);
  pointer.lock(canvas);
  assert.equal(pointer.lockedCanvas(), canvas);
  assert.equal(document.pointerLockElement, null);
  pointer.unlock();
  assert.equal(pointer.lockedCanvas(), null);
  assert.deepEqual(calls, []);
});

test('manual play preserves native lock and release, with drag fallback when unsupported', async t => {
  const { pointer, canvas, calls } = await adapter(t, { webdriver: false });
  assert.equal(pointer.canLock({}), false);
  assert.equal(pointer.canLock(canvas), true);
  pointer.lock(canvas);
  assert.equal(pointer.lockedCanvas(), canvas);
  pointer.unlock();
  assert.equal(pointer.lockedCanvas(), null);
  assert.deepEqual(calls, ['lock', 'unlock']);
});
