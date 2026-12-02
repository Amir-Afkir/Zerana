import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';

export const SITE_PREFIX = '/Zerana/';
export const PREVIEW_PREFIX = '/Zerana/v2/';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function directoryHashes(directory) {
  const root = resolve(directory), result = Object.create(null);
  function visit(path) {
    const stat = lstatSync(path);
    assert(!stat.isSymbolicLink(), 'Static site must not contain symlinks');
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(resolve(path, name));
    } else {
      assert(stat.isFile(), 'Static site must contain only regular files');
      result[relative(root, path).split(sep).join('/')] = sha256(readFileSync(path));
    }
  }
  visit(root);
  return result;
}
export function assertV2PagesLayout(files) {
  assert(Object.hasOwn(files, 'index.html'), 'Missing site redirect');
  assert(Object.hasOwn(files, 'v2/index.html'), 'Missing V2 entrypoint');
  for (const path of Object.keys(files)) {
    assert(path === 'index.html' || path.startsWith('v2/'), `Unexpected published file: ${path}`);
  }
}
export function verifyEntrypoint(siteDirectory, entry, prefix) {
  const root = resolve(siteDirectory);
  const html = readFileSync(resolve(root, entry), 'utf8');
  const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map(match => match[1]);
  assert(assets.length >= 2, `Missing JS/CSS entry assets for ${entry}`);
  for (const asset of assets) {
    assert(asset.startsWith(prefix), `Invalid asset prefix for ${entry}`);
    const mount = prefix.startsWith(SITE_PREFIX) ? SITE_PREFIX : '/';
    const path = resolve(root, asset.slice(mount.length));
    const within = relative(root, path);
    assert(within && !within.startsWith('..') && !within.startsWith(sep), 'Asset escapes site root');
    assert(lstatSync(path).isFile(), 'Referenced asset is not a file');
  }
  return assets;
}
