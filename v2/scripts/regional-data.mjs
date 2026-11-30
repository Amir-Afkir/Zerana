import {createHash} from 'node:crypto';
import {lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {
  REGIONAL_CELL, REGIONAL_COLLECTIONS, REGIONAL_LIMITS as LIMITS, REGIONAL_MANIFEST, cellKey,
  estimateRegionalBytes, featureCollection, identifier, objectValue, observedDate, regionalBridgeStyle, regionalMercator,
  scanRegionalGeometry, validCell, validProvider, validateRegionalFeature,
} from '../demo/regional/contract.mjs';

const configLimit = 128 * 1024;
const inputFileLimit = 32 * 1024 * 1024;
const propertyLimit = 16 * 1024;
const copiesPerFeatureLimit = 256;
const assignmentLimit = 200000;
const outputLimit = 256 * 1024 * 1024;
const metresPerWorld = 2 * Math.PI * 6378137;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const jsonLine = data => `${JSON.stringify(data)}\n`;
const bytesOf = text => Buffer.byteLength(text);

const coverKinds = new Map(Object.entries({
  forest: 'WOOD', wood: 'WOOD', bois: 'WOOD', 'zone boisee': 'WOOD', conifere: 'WOOD',
  feuillu: 'WOOD', feuillus: 'WOOD', woodland: 'WOOD',
  scrub: 'SCRUB', shrub: 'SCRUB', broussaille: 'SCRUB', lande: 'SCRUB', heath: 'SCRUB',
  grass: 'GRASS', grassland: 'GRASS', herbe: 'GRASS', pelouse: 'GRASS', prairie: 'GRASS', meadow: 'GRASS',
  crops: 'CROPS', crop: 'CROPS', farmland: 'CROPS', agriculture: 'CROPS', culture: 'CROPS',
  rock: 'ROCK', bare_rock: 'ROCK', roche: 'ROCK', rocher: 'ROCK',
  sand: 'SAND', sable: 'SAND', ice: 'ICE', glacier: 'ICE', glace: 'ICE',
  asphalt: 'ASPHALT', asphalte: 'ASPHALT', enrobe: 'ASPHALT',
  concrete: 'CONCRETE', 'concrete:plates': 'CONCRETE', 'concrete:lanes': 'CONCRETE', beton: 'CONCRETE',
  pavers: 'PAVERS', paving_stones: 'PAVERS', sett: 'PAVERS', cobblestone: 'PAVERS',
  unhewn_cobblestone: 'PAVERS', bricks: 'PAVERS', pave: 'PAVERS', paves: 'PAVERS',
  gravel: 'GRAVEL', fine_gravel: 'GRAVEL', pebblestone: 'GRAVEL', compacted: 'GRAVEL',
  gravier: 'GRAVEL', gravillon: 'GRAVEL',
  dirt: 'DIRT', earth: 'DIRT', ground: 'DIRT', mud: 'DIRT', laterite: 'DIRT', terre: 'DIRT',
}));
const buildingFields = {
  amenity: ['amenity'], shop: ['shop'], healthcare: ['healthcare'],
  typology: ['nature', 'building', 'type'],
  use: ['usage_1', 'usage1', 'building:use'],
  ground_floor_use: ['building:use:ground', 'ground_floor:use'],
  height: ['hauteur'], levels: ['nombre_d_etages', 'nb_etages', 'building:levels'],
  roof_shape: ['roof:shape'], roof_orientation: ['roof:orientation'], roof_direction: ['roof:direction'],
  roof_height: ['roof:height'], facade_material: ['materiaux_des_murs', 'materiaux_murs', 'mat_murs', 'building:material'],
  roof_material: ['materiaux_de_la_toiture', 'materiaux_toiture', 'mat_toits', 'roof:material'],
};

async function readJson(path, limit) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > limit) throw new Error(`REGIONAL_INPUT_FILE: ${path}`);
  const bytes = await readFile(path);
  if (bytes.byteLength > limit) throw new Error(`REGIONAL_INPUT_FILE: ${path}`);
  return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
}

function canonicalProperties(value, depth = 0) {
  if (depth > 5) throw new Error('REGIONAL_PROPERTY_DEPTH');
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (Array.isArray(value) && value.length <= 128) return value.map(item => canonicalProperties(item, depth + 1));
  if (!objectValue(value) || Object.keys(value).length > 128) throw new Error('REGIONAL_PROPERTY_SHAPE');
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalProperties(value[key], depth + 1)]));
}

const normalizedLabel = value => typeof value === 'string'
  ? value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase() : '';
const metres = value => {
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*m?$/i);
    value = match ? Number(match[1]) : undefined;
  }
  return Number.isFinite(value) && value > 0 ? value : undefined;
};

function normalizeFeature(feature, entry, sources) {
  if (feature?.type !== 'Feature' || !(feature.properties === null || objectValue(feature.properties))) {
    throw new Error('REGIONAL_INPUT_FEATURE');
  }
  const properties = canonicalProperties(feature.properties ?? {});
  if (bytesOf(JSON.stringify(properties)) > propertyLimit) throw new Error('REGIONAL_PROPERTY_BUDGET');
  const tags = objectValue(properties.tags) ? Object.entries(properties.tags) : [];
  const fields = new Map([...tags, ...Object.entries(properties)].map(([key, value]) => [key.toLowerCase(), value]));
  const read = (...names) => names.map(name => fields.get(name.toLowerCase())).find(value => value != null && value !== '');
  const {collection} = entry.source;
  if (collection === 'buildings') {
    for (const [field, aliases] of Object.entries(buildingFields)) {
      const value = read(field, ...aliases);
      if (value !== undefined) properties[field] = value;
    }
    if (entry.buildingHeightReference) properties.height_reference ??= entry.buildingHeightReference;
  }
  if (collection === 'landCover') {
    const configured = entry.kind ?? (entry.kindProperty ? read(entry.kindProperty) : undefined);
    const surface = configured === undefined ? coverKinds.get(normalizedLabel(read('surface'))) : undefined;
    const label = configured ?? read('kind', 'class',
      'classe', 'couverture', 'libelle', 'type', 'nature', 'natural', 'landuse');
    const rawKind = typeof label === 'string' || typeof label === 'number' ? String(label) : '';
    const kind = surface ?? coverKinds.get(normalizedLabel(entry.kindValues?.get(rawKind) ?? label));
    if (!kind) return null;
    properties.kind = kind;
  }
  if (collection === 'trees' || collection === 'hedges') {
    properties.kind = collection === 'hedges' ? 'hedge' : feature.geometry?.type === 'Point' ? 'tree' : 'tree_row';
    const height = metres(read('heightMeters', 'height', 'hauteur'));
    const width = metres(read('width', 'diameter_crown', 'diametre_houppier'));
    const radius = metres(read('radiusMeters', 'radius')) ?? (width === undefined ? undefined : width / 2);
    if (height !== undefined) properties.heightMeters = height;
    if (radius !== undefined) properties.radiusMeters = radius;
  }
  if (collection === 'bridges') {
    const movable = normalizedLabel(read('bridge:movable'));
    const bridge = normalizedLabel(read('bridge'));
    const explicitKind = regionalBridgeStyle(normalizedLabel(read('bridge:structure', 'bridgeStyle', 'kind')));
    const kind = movable === 'lift' || movable === 'bascule' ? movable
      : bridge === 'viaduct' ? bridge : explicitKind ?? regionalBridgeStyle(bridge);
    if (!kind) return null;
    properties.kind = kind;
  }
  const geometry = {type: feature.geometry?.type, coordinates: feature.geometry?.coordinates};
  const sourceKeyValue = entry.idProperty ? read(entry.idProperty) : feature.id ?? read('cleabs', '@id', 'id');
  const hasSourceKey = (typeof sourceKeyValue === 'string' && !!sourceKeyValue) || Number.isSafeInteger(sourceKeyValue);
  if (entry.idProperty && !hasSourceKey) throw new Error('REGIONAL_SOURCE_ID_MISSING');
  const sourceKey = hasSourceKey
    ? String(sourceKeyValue)
    : createHash('sha256').update(JSON.stringify([geometry, properties])).digest('hex').slice(0, 32);
  const timestamp = entry.featureDateProperty ? read(entry.featureDateProperty) : undefined;
  const candidate = typeof timestamp === 'string' && /^\d{4}-\d{2}-\d{2}(T|$)/.test(timestamp) ? timestamp.slice(0, 10) : timestamp;
  const observedAt = candidate ?? entry.source.observedAt;
  const {sourceId, provider} = entry.source;
  properties._zerana = {sourceId, sourceKey, provider, observedAt};
  const output = {type: 'Feature', id: `${sourceId}/${encodeURIComponent(sourceKey)}`, properties, geometry};
  validateRegionalFeature(output, collection, sources);
  return output;
}

function parseConfig(config) {
  if (!objectValue(config) || !identifier(config.revision) || !Array.isArray(config.levels) || !config.levels.length ||
      config.levels.length > 4 || config.levels.some(level => !validCell({level, x: 0, y: 0})) ||
      !Array.isArray(config.sources) || !config.sources.length || config.sources.length > LIMITS.sources) {
    throw new Error('REGIONAL_CONFIG');
  }
  const levels = [...new Set(config.levels)].sort((a, b) => a - b);
  const haloMeters = config.haloMeters ?? 30;
  if (!Number.isFinite(haloMeters) || haloMeters < 0 || haloMeters > 200) throw new Error('REGIONAL_HALO');
  const sources = new Map();
  const entries = config.sources.map(entry => {
    if (!objectValue(entry)) throw new Error('REGIONAL_SOURCE');
    const source = {
      sourceId: entry.id, provider: entry.provider, observedAt: entry.observedAt,
      attribution: entry.attribution ?? entry.provider, collection: entry.collection,
    };
    for (const field of ['license', 'edition', 'url']) {
      if (entry[field] == null) continue;
      if (typeof entry[field] !== 'string' || entry[field].length > 512) throw new Error(`REGIONAL_SOURCE_${field}`);
      source[field] = entry[field];
    }
    if (!validProvider(source) || sources.has(source.sourceId) || typeof entry.input !== 'string' || !entry.input) {
      throw new Error('REGIONAL_SOURCE');
    }
    for (const field of ['idProperty', 'featureDateProperty', 'kindProperty']) {
      if (entry[field] != null && (typeof entry[field] !== 'string' || !entry[field])) throw new Error(`REGIONAL_SOURCE_${field}`);
    }
    if (entry.kind != null && (source.collection !== 'landCover' || !coverKinds.has(normalizedLabel(entry.kind)))) {
      throw new Error('REGIONAL_SOURCE_KIND');
    }
    let kindValues;
    if (entry.kindValues != null) {
      if (source.collection !== 'landCover' || !objectValue(entry.kindValues) ||
          Object.keys(entry.kindValues).length > 64 ||
          Object.values(entry.kindValues).some(value => !coverKinds.has(normalizedLabel(value)))) {
        throw new Error('REGIONAL_SOURCE_KIND_VALUES');
      }
      kindValues = new Map(Object.entries(entry.kindValues));
    }
    if (entry.buildingHeightReference != null &&
        (source.collection !== 'buildings' || !['eave', 'total'].includes(entry.buildingHeightReference))) {
      throw new Error('REGIONAL_SOURCE_HEIGHT_REFERENCE');
    }
    sources.set(source.sourceId, source);
    return {...entry, source, kindValues};
  });
  return {revision: config.revision, levels, haloMeters, entries, sources};
}

function coveringCells(bounds, levels, haloMeters) {
  const ids = new Map();
  for (const [west, south, east, north] of bounds) {
    const [u0, v0] = regionalMercator([west, north]), [u1, v1] = regionalMercator([east, south]);
    const latitude = Math.max(Math.abs(south), Math.abs(north));
    const halo = haloMeters / (metresPerWorld * Math.cos(latitude * Math.PI / 180));
    for (const level of levels) {
      const count = 2 ** level;
      const x0 = Math.floor((u0 - halo) * count), x1 = Math.floor((u1 + halo) * count);
      const y0 = Math.max(0, Math.min(count - 1, Math.floor((v0 - halo) * count)));
      const y1 = Math.max(0, Math.min(count - 1, Math.floor((v1 + halo) * count)));
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > copiesPerFeatureLimit) throw new Error('REGIONAL_SPLIT_LARGE_FEATURE');
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const id = {level, x: ((x % count) + count) % count, y};
        ids.set(cellKey(id), id);
        if (ids.size > copiesPerFeatureLimit) throw new Error('REGIONAL_SPLIT_LARGE_FEATURE');
      }
    }
  }
  return ids;
}

async function ensureOutputAvailable(directory) {
  try { await lstat(directory); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`REGIONAL_OUTPUT_EXISTS: ${directory}`);
}

/** Compile bounded WGS84 exports into one immutable deployment directory. */
export async function prepareRegionalData(configPath, outPath) {
  const configFile = resolve(configPath), output = resolve(outPath);
  await ensureOutputAvailable(output);
  const {revision, levels, haloMeters, entries, sources} = parseConfig(await readJson(configFile, configLimit));
  const cells = new Map(), seen = new Map();
  let assignments = 0, skipped = 0;
  for (const entry of entries) {
    const inputPath = resolve(dirname(configFile), entry.input);
    const input = await readJson(inputPath, inputFileLimit);
    if (input?.type !== 'FeatureCollection' || !Array.isArray(input.features) ||
        (input.crs && !/(:|\/)(CRS84|4326)$/i.test(input.crs?.properties?.name ?? ''))) {
      throw new Error(`REGIONAL_WGS84_FEATURE_COLLECTION: ${inputPath}`);
    }
    const {collection, sourceId} = entry.source;
    for (const [index, raw] of input.features.entries()) {
      try {
        const feature = normalizeFeature(raw, entry, sources);
        if (!feature) { skipped++; continue; }
        const encoded = JSON.stringify(feature);
        const hash = createHash('sha256').update(encoded).digest('hex');
        if (seen.has(feature.id)) {
          if (seen.get(feature.id) !== hash) throw new Error('REGIONAL_CONFLICTING_FEATURE_ID');
          continue;
        }
        seen.set(feature.id, hash);
        const {bounds, points} = scanRegionalGeometry(feature.geometry, collection);
        for (const [key, id] of coveringCells(bounds, levels, haloMeters)) {
          if (++assignments > assignmentLimit) throw new Error('REGIONAL_ASSIGNMENT_BUDGET');
          if (!cells.has(key)) {
            if (cells.size >= LIMITS.cells) throw new Error('REGIONAL_CELL_COUNT');
            cells.set(key, {id, collections: new Map(), sources: new Set(), points: 0, entries: 0, bytes: 0});
          }
          const cell = cells.get(key);
          cell.entries++;
          cell.points += points;
          cell.bytes += bytesOf(encoded);
          cell.sources.add(sourceId);
          if (cell.entries > LIMITS.featuresPerCell || cell.bytes > LIMITS.cellBytes ||
              estimateRegionalBytes(cell.bytes, cell.points, cell.entries, cell.sources.size) > LIMITS.decodedCellBytes) {
            throw new Error(`REGIONAL_CELL_BUDGET: ${key}`);
          }
          if (!cell.collections.has(collection)) cell.collections.set(collection, []);
          cell.collections.get(collection).push(feature);
        }
      } catch (error) {
        throw new Error(`${sourceId} feature ${index + 1}: ${error.message}`, {cause: error});
      }
    }
  }
  if (!cells.size) throw new Error('REGIONAL_NO_FEATURES');
  const keys = [...cells.keys()].sort();
  const manifest = jsonLine({schema: REGIONAL_MANIFEST, revision, levels, cells: keys});
  if (bytesOf(manifest) > LIMITS.manifestBytes) throw new Error('REGIONAL_MANIFEST_BUDGET');
  await mkdir(dirname(output), {recursive: true});
  const staging = await mkdtemp(join(dirname(output), '.zerana-regional-'));
  let totalBytes = bytesOf(manifest);
  try {
    for (const key of keys) {
      const cell = cells.get(key);
      const features = Object.fromEntries(REGIONAL_COLLECTIONS.map(name => [
        name, featureCollection((cell.collections.get(name) ?? []).sort((a, b) => compare(a.id, b.id))),
      ]));
      const payload = jsonLine({schema: REGIONAL_CELL, revision, cell: cell.id,
        sources: [...cell.sources].sort().map(id => sources.get(id)), ...features});
      const bytes = bytesOf(payload);
      totalBytes += bytes;
      if (bytes > LIMITS.cellBytes ||
          estimateRegionalBytes(bytes, cell.points, cell.entries, cell.sources.size) > LIMITS.decodedCellBytes ||
          totalBytes > outputLimit) throw new Error(`REGIONAL_OUTPUT_BUDGET: ${key}`);
      const file = join(staging, `${key}.json`);
      await mkdir(dirname(file), {recursive: true});
      await writeFile(file, payload);
    }
    await writeFile(join(staging, 'manifest.json'), manifest);
    await ensureOutputAvailable(output);
    await rename(staging, output);
  } finally {
    await rm(staging, {recursive: true, force: true});
  }
  return {revision, cells: cells.size, features: seen.size, skipped, bytes: totalBytes};
}

