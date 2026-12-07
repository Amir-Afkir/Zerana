import {WeightedLru} from '../../src/streaming/weighted-lru.ts';
import {
  REGIONAL_CELL, REGIONAL_COLLECTIONS, REGIONAL_LIMITS as LIMITS, REGIONAL_MANIFEST, cellKey,
  estimateRegionalBytes, identifier, objectValue, validCell, validProvider, validateRegionalFeature,
} from './contract.mjs';

const MAX_IN_FLIGHT = 24;
const FAILURE_COOLDOWN_MS = 15000;

function normalizeBase(baseUrl) {
  if (!baseUrl) return null;
  const url = new URL(baseUrl, globalThis.location?.href);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('REGIONAL_BASE_URL');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

async function fetchJson(fetchImpl, url, limit, signal, cache = 'default') {
  const response = await fetchImpl(url, {signal, cache, credentials: 'omit'});
  if (!response.ok) throw new Error(`REGIONAL_HTTP_${response.status}`);
  if (Number(response.headers.get('content-length')) > limit || !response.body) throw new Error('REGIONAL_RESPONSE_BUDGET');
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('REGIONAL_RESPONSE_BUDGET');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
  signal.throwIfAborted();
  return {data: JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(buffer)), bytes};
}

function validateManifest(data, bytes) {
  if (data?.schema !== REGIONAL_MANIFEST || !identifier(data.revision) || !Array.isArray(data.levels) ||
      data.levels.length < 1 || data.levels.length > 4 || !Array.isArray(data.cells) ||
      data.cells.length < 1 || data.cells.length > LIMITS.cells) throw new Error('REGIONAL_MANIFEST');
  const levels = [...new Set(data.levels)].sort((a, b) => b - a);
  if (levels.length !== data.levels.length || levels.some(level => !validCell({level, x: 0, y: 0}))) {
    throw new Error('REGIONAL_MANIFEST_LEVEL');
  }
  const cells = new Set();
  for (const key of data.cells) {
    if (typeof key !== 'string' || !/^\d{1,2}\/\d{1,8}\/\d{1,8}$/.test(key)) throw new Error('REGIONAL_MANIFEST_KEY');
    const [level, x, y] = key.split('/').map(Number), id = {level, x, y};
    if (!levels.includes(level) || !validCell(id) || cellKey(id) !== key || cells.has(key)) {
      throw new Error('REGIONAL_MANIFEST_KEY');
    }
    cells.add(key);
  }
  return {revision: data.revision, levels, cells, bytes: bytes * 4 + cells.size * 80 + 512};
}

function validateCell(data, revision, key, bytes) {
  if (data?.schema !== REGIONAL_CELL || data.revision !== revision || !objectValue(data.cell) ||
      !validCell(data.cell) || cellKey(data.cell) !== key || !Array.isArray(data.sources) ||
      !data.sources.length || data.sources.length > LIMITS.sources) throw new Error('REGIONAL_CELL');
  const sources = new Map();
  for (const source of data.sources) {
    if (!validProvider(source) || sources.has(source.sourceId)) throw new Error('REGIONAL_CELL_SOURCE');
    sources.set(source.sourceId, source);
  }
  const ids = new Set();
  let points = 0, featureCount = 0;
  for (const collection of REGIONAL_COLLECTIONS) {
    const contents = data[collection];
    if ((collection === 'bridges'||collection === 'parcels') && contents === undefined) continue;
    if (contents?.type !== 'FeatureCollection' || !Array.isArray(contents.features)) throw new Error('REGIONAL_COLLECTION');
    featureCount += contents.features.length;
    if (featureCount > LIMITS.featuresPerCell) throw new Error('REGIONAL_FEATURE_BUDGET');
    for (const feature of contents.features) {
      points += validateRegionalFeature(feature, collection, sources);
      if (ids.has(feature.id)) throw new Error('REGIONAL_DUPLICATE_FEATURE');
      ids.add(feature.id);
    }
  }
  const decodedBytes = estimateRegionalBytes(bytes, points, featureCount, sources.size);
  if (decodedBytes > LIMITS.decodedCellBytes) throw new Error('REGIONAL_DECODED_BUDGET');
  return {...data, decodedBytes};
}

export class RegionalSource {
  #manifest = null;
  #pending = new Map();
  #cache = new WeightedLru(32 * 1024 * 1024, 32);
  #failures = new WeightedLru(64 * 256, 64);

  constructor({baseUrl, fetchImpl = (url, init) => globalThis.fetch(url, init)} = {}) {
    this.base = normalizeBase(baseUrl);
    this.fetch = fetchImpl;
  }

  get accountedBytes() { return this.#cache.bytes + this.#failures.bytes + (this.#manifest?.bytes ?? 0); }

  clear() {
    for (const pending of this.#pending.values()) pending.controller.abort();
    this.#pending.clear();
    this.#cache.clear();
    this.#failures.clear();
    this.#manifest = null;
  }

  #shared(key, signal, request) {
    signal?.throwIfAborted();
    const failed = this.#failures.get(key);
    if (failed && failed.until > Date.now()) throw new Error(failed.message);
    this.#failures.delete(key);
    let pending = this.#pending.get(key);
    if (!pending) {
      if (this.#pending.size >= MAX_IN_FLIGHT) throw new Error('REGIONAL_IN_FLIGHT_BUDGET');
      const controller = new AbortController();
      pending = {controller, readers: 0};
      pending.promise = Promise.resolve().then(() => request(controller.signal)).catch(error => {
        if (!controller.signal.aborted && (error instanceof TypeError || /^REGIONAL_HTTP_\d+$/.test(error?.message))) {
          this.#failures.set(key, {message: String(error.message).slice(0, 128), until: Date.now() + FAILURE_COOLDOWN_MS}, 256);
        }
        throw error;
      }).finally(() => {
        if (this.#pending.get(key) === pending) this.#pending.delete(key);
      });
      this.#pending.set(key, pending);
    }
    pending.readers++;
    return new Promise((resolve, reject) => {
      const unsubscribe = () => {
        signal?.removeEventListener('abort', cancel);
        pending.readers--;
      };
      const cancel = () => {
        unsubscribe();
        if (!pending.readers && this.#pending.get(key) === pending) {
          this.#pending.delete(key);
          pending.controller.abort();
        }
        reject(signal.reason);
      };
      signal?.addEventListener('abort', cancel, {once: true});
      pending.promise.then(value => {
        if (!signal?.aborted) { unsubscribe(); resolve(value); }
      }, error => {
        if (!signal?.aborted) { unsubscribe(); reject(error); }
      });
    });
  }

  async load(id, signal) {
    signal?.throwIfAborted();
    if (!this.base) return null;
    if (!objectValue(id) || !validCell(id)) throw new Error('REGIONAL_CELL_REQUEST');
    const manifest = this.#manifest ?? await this.#shared('manifest', signal, async requestSignal => {
      const url = new URL('manifest.json', this.base);
      const {data, bytes} = await fetchJson(this.fetch, url, LIMITS.manifestBytes, requestSignal, 'no-cache');
      requestSignal.throwIfAborted();
      return this.#manifest = validateManifest(data, bytes);
    });
    signal?.throwIfAborted();
    for (const level of manifest.levels) {
      if (level > id.level) continue;
      const scale = 2 ** (id.level - level);
      const key = cellKey({level, x: Math.floor(id.x / scale), y: Math.floor(id.y / scale)});
      if (!manifest.cells.has(key)) continue;
      const cacheKey = `${manifest.revision}/${key}`;
      const cached = this.#cache.get(cacheKey);
      if (cached) return cached;
      return this.#shared(cacheKey, signal, async requestSignal => {
        const url = new URL(`${key}.json`, this.base);
        url.searchParams.set('revision', manifest.revision);
        const {data, bytes} = await fetchJson(this.fetch, url, LIMITS.cellBytes, requestSignal);
        const result = validateCell(data, manifest.revision, key, bytes);
        requestSignal.throwIfAborted();
        this.#cache.set(cacheKey, result, result.decodedBytes);
        return result;
      });
    }
    return null;
  }
}
