import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { isPublicMapboxToken, resolveMapboxToken } from '../demo/site-token.mjs';
import { resolveHydroPreview } from '../demo/preview-options.mjs';
import { directoryHashes, assertV2PagesLayout, verifyEntrypoint, PREVIEW_PREFIX } from '../../scripts/pages-lib.mjs';

function sandbox(fn) { const path = mkdtempSync(join(tmpdir(), 'zerana-pages-')); try { fn(path); } finally { rmSync(path, { recursive: true, force: true }); } }
test('Public site credential fallback and manual override are explicit', () => {
  assert.equal(resolveMapboxToken('', ' pk.site-token '), 'pk.site-token');
  assert.equal(resolveMapboxToken(' pk.manual ', 'pk.site-token'), 'pk.manual');
});
test('Secret/invalid manual credentials never fall back to a configured credential', () => {
  for (const token of ['sk.secret', 'http://token', 'pk.hello&extra', 'pk.']) {
    assert(!isPublicMapboxToken(token));
    assert.throws(() => resolveMapboxToken(token, 'pk.valid'), /^Error: PUBLIC_MAPBOX_TOKEN_REQUIRED$/);
  }
});
test('Missing site credential is supported until real loading is requested', () => {
  assert(!isPublicMapboxToken(undefined)); assert(!isPublicMapboxToken(''));
  assert.throws(() => resolveMapboxToken('', ''), /PUBLIC_MAPBOX_TOKEN_REQUIRED/);
});
test('Automatic Mapbox and explicit hydro use the same supported resolution', () => {
  const world = { isMapbox: true, engineering: false, manualMode: false, level: 17, subdivisions: 64 };
  const expected = { hydro: true, level: 19, subdivisions: 32 };
  assert.deepEqual(resolveHydroPreview(new URLSearchParams(), world), expected);
  assert.deepEqual(resolveHydroPreview(new URLSearchParams('hydro=1'), world), expected);
  assert.deepEqual(resolveHydroPreview(new URLSearchParams(), { ...world, level: 21 }), { ...expected, level: 21 });
});
test('Hydro mode respects source, manual diagnostics and water opt-outs', () => {
  const world = { isMapbox: true, engineering: false, manualMode: false, level: 17, subdivisions: 64 };
  const expected = { hydro: false, level: 17, subdivisions: 64 };
  for (const [query, overrides] of [
    ['hydro=0', {}], ['water=0', {}], ['', { manualMode: true }],
    ['hydro=1', { isMapbox: false }], ['', { engineering: true, manualMode: true }],
  ]) {
    assert.deepEqual(resolveHydroPreview(new URLSearchParams(query), { ...world, ...overrides }), expected);
  }
  assert.equal(resolveHydroPreview(new URLSearchParams('hydro=1'), { ...world, manualMode: true }).hydro, true);
  assert.equal(resolveHydroPreview(new URLSearchParams(), { ...world, engineering: true }).hydro, true);
  assert.throws(() => resolveHydroPreview(new URLSearchParams('hydro=1&water=0'), world), /HYDRO_WATER_REQUIRED/);
});
test('The site contains a root redirect and the V2 application', () => {
  const files = { 'index.html': 'a', 'v2/index.html': 'b', 'v2/assets/game.js': 'c' };
  assertV2PagesLayout(files);
  assert.throws(() => assertV2PagesLayout({ 'v2/index.html': 'b' }), /Missing site redirect/);
  assert.throws(() => assertV2PagesLayout({ 'index.html': 'a' }), /Missing V2 entrypoint/);
  assert.throws(() => assertV2PagesLayout({ ...files, 'models/avatar.glb': 'd' }), /Unexpected published file/);
});
test('The root redirect preserves map coordinates and URL fragments', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert(script);
  const root = 'https://example.org/Zerana/';
  const search = '?source=mapbox&lon=1.935600&lat=47.932119';
  const hash = '#semoy';
  let target;
  runInNewContext(script, { window: { location: { search, hash, replace(value) { target = new URL(value, root); } } } });
  assert.equal(target.href, root + 'v2/' + search + hash);
  assert.match(html, /<a href="\.\/v2\/">/);
});
test('Directory hashes are deterministic and cover nested files', () => sandbox(root => {
  mkdirSync(join(root, 'v2')); writeFileSync(join(root, 'index.html'), 'redirect'); writeFileSync(join(root, 'v2/index.html'), 'preview');
  const hashes = directoryHashes(root); assert.deepEqual(hashes, directoryHashes(root));
  assert.equal(Object.keys(hashes).length, 2); assert.match(hashes['index.html'], /^[0-9a-f]{64}$/);
}));
test('Static site symlinks are rejected', () => sandbox(root => {
  writeFileSync(join(root, 'a'), 'a'); symlinkSync(join(root, 'a'), join(root, 'b')); assert.throws(() => directoryHashes(root), /symlinks/);
}));
test('The V2 entrypoint uses the published V2 asset prefix', () => sandbox(root => {
  mkdirSync(join(root, 'v2/assets'), { recursive: true });
  for (const name of ['entry.js', 'entry.css']) writeFileSync(join(root, 'v2/assets', name), 'ok');
  writeFileSync(join(root, 'v2/index.html'), `<script src="${PREVIEW_PREFIX}assets/entry.js"></script><link href="${PREVIEW_PREFIX}assets/entry.css">`);
  assert.equal(verifyEntrypoint(root, 'v2/index.html', PREVIEW_PREFIX).length, 2);
}));
test('Invalid prefix and missing entry asset fail before publishing', () => sandbox(root => {
  mkdirSync(join(root, 'v2'));
  writeFileSync(join(root, 'v2/index.html'), '<script src="/assets/a.js"></script><link href="/assets/a.css">');
  assert.throws(() => verifyEntrypoint(root, 'v2/index.html', PREVIEW_PREFIX), /Invalid asset prefix/);
  writeFileSync(join(root, 'v2/index.html'), '<script src="/Zerana/v2/assets/a.js"></script><link href="/Zerana/v2/assets/a.css">');
  assert.throws(() => verifyEntrypoint(root, 'v2/index.html', PREVIEW_PREFIX), { code: 'ENOENT' });
}));
