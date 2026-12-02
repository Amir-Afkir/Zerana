/** Build the V2 Pages site and its root redirect. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadEnv } from 'vite';
import { isPublicMapboxToken } from '../v2/demo/site-token.mjs';
import { SITE_PREFIX, PREVIEW_PREFIX, directoryHashes, assertV2PagesLayout, verifyEntrypoint } from './pages-lib.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const onVercel = process.env.VERCEL === '1';
const sitePrefix = onVercel ? '/' : SITE_PREFIX;
const previewPrefix = onVercel ? '/v2/' : PREVIEW_PREFIX;
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const commit = git(['rev-parse', 'HEAD']);
assert(/^[0-9a-f]{40}$/.test(commit), 'Invalid build identity');
const token = (loadEnv('production', root, 'VITE_MAPBOX_API_KEY').VITE_MAPBOX_API_KEY || '').trim();
assert(!token || isPublicMapboxToken(token), 'Only a public Mapbox token may enter a browser build');
const env = { ...process.env, GITHUB_ACTIONS: 'true', VITE_MAPBOX_API_KEY: token, VITE_BUILD_SHA: commit };
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
execFileSync(npm, ['--prefix', 'v2', 'run', 'demo:build'], { cwd: root, env, stdio: 'inherit' });
const site = resolve(root, 'dist');
rmSync(site, { recursive: true, force: true });
mkdirSync(site);
copyFileSync(resolve(root, 'index.html'), resolve(site, 'index.html'));
cpSync(resolve(root, 'v2/demo-dist'), resolve(site, 'v2'), { recursive: true });
const buildInfo = { schemaVersion: 2, commit,
  preview: true, altitudeAuthority: 'preview-only-for-mapbox', siteTokenConfigured: Boolean(token),
  sitePrefix, previewPrefix };
writeFileSync(resolve(site, 'v2/build-info.json'), JSON.stringify(buildInfo, null, 2) + '\n');
verifyEntrypoint(site, 'v2/index.html', previewPrefix);
const files = directoryHashes(site);
assertV2PagesLayout(files);
const manifest = { ...buildInfo, files };
writeFileSync(resolve(site, 'deployment-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`V2 Pages site verified for commit ${commit}.`);
