// Fail closed even when an old bundle is served. Keep the native DOM lock
// state readable, so the tests can check that it always stays null.
window.__ZERANA_AUTOMATED_TEST__ = true;
window.__nativeLockCalls = 0;
for (const [prototype, method] of [[Element.prototype, 'requestPointerLock'], [Document.prototype, 'exitPointerLock']]) {
  Object.defineProperty(prototype, method, {
    value() {
      window.__nativeLockCalls++;
      console.error('Unexpected native pointer lock call', method);
      throw new Error(method + ' is disabled in automated tests');
    },
  });
}
