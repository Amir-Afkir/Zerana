import test from 'node:test';
import assert from 'node:assert/strict';
import { MercatorCellScheme } from '../dist/geo/mercator-cell-scheme.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { canonicalizeEnvironmentTile, clipEnvironmentCell } from '../dist/generation/environment/kernel.js';
import { normalizeMapboxEnvironment } from '../dist/providers/vectors/mapbox-environment.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';
import { districtStreetDressing, realStreetDressing, validateStreetDressingPacket } from '../dist/generation/dressing/street-greenery.js';
import { position } from './helpers.mjs';

test('district trees and lamps keep stable ownership and respect known obstacles', () => {
  const scheme = new MercatorCellScheme();
  const center = scheme.getCellAt(position([2.35, 48.86, 0]), 19);
  const sampler = new TerrainSampler(syntheticElevation('district'));
  const terrains = [center, ...scheme.getNeighbors(center)].map(id => buildTerrainCell(id, sampler, 16));
  const empty = terrain => ({ terrainSourceId: terrain.sourceId, buildings: [] });
  const groups = terrains.map(terrain => districtStreetDressing(terrain, empty(terrain)));
  const ids = groups.flatMap(({ trees, lamps }) => [...trees, ...lamps].map(detail => detail.id));
  assert.ok(ids.length >= 5);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(groups.some(group => group.lamps.length > 0));

  const index = groups.findIndex(group => group.trees.length >= 2 && group.lamps.length);
  assert.notEqual(index, -1);
  const terrain = terrains[index];
  const { trees: [first, second], lamps: [lamp] } = groups[index];
  assert.deepEqual(districtStreetDressing(terrain, empty(terrain)), groups[index]);

  const [x, y, z] = first.position;
  const building = { outer: [[x - 1, y, z - 1], [x + 1, y, z - 1], [x + 1, y, z + 1], [x - 1, y, z + 1]] };
  const surfaces = [second, lamp].map(({ position: [sx, sy, sz] }) => ({
    positions: new Float32Array([sx - 1, sy, sz - 1, sx + 1, sy, sz - 1, sx, sy, sz + 1]),
    indices: new Uint16Array([0, 1, 2]),
  }));
  const permitted = districtStreetDressing(terrain, { ...empty(terrain), buildings: [building] }, surfaces);
  assert.ok(!permitted.trees.some(tree => [first.id, second.id].includes(tree.id)));
  assert.ok(!permitted.lamps.some(item => item.id === lamp.id));
});

const sampler = new TerrainSampler(syntheticElevation('flat'));
const fixtureTile = { providerId: 'fixture', version: '1', digest: '0'.repeat(64), z: 18, x: 131072, y: 131072 };
const square = (x, y, span) => [[x, y], [x + span, y], [x + span, y + span], [x, y + span]];
const environmentLayer = (name, sourceClass, ring) => ({
  name, extent: 4096, state: 'present', features: [{
    sourceIndex: 0, attributes: normalizeMapboxEnvironment(name, { class: sourceClass }),
    geometry: 'polygon', paths: [ring],
  }],
});

test('real trees use observed cover, exclude water, and leave room for buildings and roads', () => {
  const terrain = buildTerrainCell(cellId(18, fixtureTile.x, fixtureTile.y), sampler, 16);
  const water = environmentLayer('water', '', square(2048, 0, 4096));
  const wood = environmentLayer('landuse', 'wood', square(0, 0, 4096));
  const environment = clipEnvironmentCell([canonicalizeEnvironmentTile({ ...fixtureTile, layers: [water, wood] })], terrain.id);
  const dressing = realStreetDressing(terrain, null, { environment });
  assert.ok(dressing.trees.length >= 12);
  assert.ok(dressing.trees.every(tree => tree.origin === 'inferred' && tree.variant === 'woodland' && tree.position[0] < 0));
  assert.deepEqual(realStreetDressing(terrain, null, { environment }), dressing);

  const [first, second] = dressing.trees;
  const [x, y, z] = first.position;
  const outer = [[x - 1, y, z - 1], [x + 1, y, z - 1], [x + 1, y, z + 1], [x - 1, y, z + 1]];
  const [sx, sy, sz] = second.position;
  const road = {
    positions: new Float32Array([sx - 1, sy, sz - 1, sx + 1, sy, sz - 1, sx, sy, sz + 1]),
    indices: new Uint16Array([0, 1, 2]),
  };
  const cleaned = realStreetDressing(terrain, { terrainSourceId: terrain.sourceId, buildings: [{ outer, holes: [] }] },
    { environment, exclusions: [road] });
  assert.ok(!cleaned.trees.some(tree => [first.id, second.id].includes(tree.id)));
  assert.throws(() => validateStreetDressingPacket({ ...dressing, cellKey: 'wrong' }, terrain), /DRESSING_PACKET_CONTRACT/);
});

test('real furniture and observed tree rows preserve a single owner across the cell seam', () => {
  const n = 2 ** 19;
  const west = buildTerrainCell(cellId(19, n / 2, n / 2), sampler, 16);
  const east = buildTerrainCell(cellId(19, n / 2 + 1, n / 2), sampler, 16);
  const seam = (west.id.x + 1) / n;
  const north = west.id.y / n;
  const features = [
    { id: 'mapped-tree', kind: 'tree', heightMeters: 13, radiusMeters: 2, coordinates: [[seam, north + .15 / n]] },
    { id: 'mapped-lamp', kind: 'lamp', coordinates: [[seam - .16 / n, north + .49 / n]] },
    { id: 'mapped-bench', kind: 'bench', coordinates: [[seam + .24 / n, north + .76 / n]] },
    { id: 'hedge', kind: 'hedge', coordinates: [[seam - .37 / n, north + .25 / n], [seam + .41 / n, north + .25 / n]] },
    { id: 'row', kind: 'tree_row', coordinates: [[seam - .52 / n, north + .65 / n], [seam + .52 / n, north + .65 / n]] },
  ];
  const left = realStreetDressing(west, null, { features });
  const right = realStreetDressing(east, null, { features });
  assert.ok(left.furnishings.some(item => item.kind === 'hedge') && right.furnishings.some(item => item.kind === 'hedge'));
  assert.ok(left.trees.some(item => item.id.startsWith('mapped/tree_row/')) && right.trees.some(item => item.id.startsWith('mapped/tree_row/')));
  assert.equal(left.trees.find(item => item.id === 'mapped/tree/mapped-tree'), undefined);
  assert.equal(right.trees.find(item => item.id === 'mapped/tree/mapped-tree').heightMeters, 13);
  assert.equal(right.furnishings.filter(item => item.kind === 'bench').length, 1);
  assert.equal(left.lamps.length, 1);
  const ids = [left, right].flatMap(p => [...p.trees, ...p.lamps, ...p.furnishings].map(item => item.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(realStreetDressing(east, null, { features: features.toReversed() }), right);
});

test('real residential road generates lamps outside the carriageway with stable ownership', () => {
  const roadTile = {
    ...fixtureTile, extent: 4096, features: [{
      attributes: normalizeMapboxRoad({ class: 'street', type: 'residential', structure: 'none', surface: 'paved' }),
      lines: [[[32, 1480], [4064, 1480]]],
    }],
  };
  const roadGraph = buildRoadGraph([roadTile]);
  const tiles = [0, 1].map(dx => buildTerrainCell(cellId(19, fixtureTile.x * 2 + dx, fixtureTile.y * 2), sampler, 16));
  const lamps = tiles.flatMap(terrain => realStreetDressing(terrain, null, { roadGraph }).lamps);
  assert.ok(lamps.length >= 3);
  assert.ok(lamps.every(lamp => lamp.origin === 'inferred'));
  assert.equal(new Set(lamps.map(item => item.id)).size, lamps.length);
});

test('real mapped scenery rests on the restored bank triangle at a cut shore', () => {
  const terrain = buildTerrainCell(cellId(18, fixtureTile.x, fixtureTile.y), sampler, 16);
  const vertices = terrain.positions.length / 3;
  const positions = new Float32Array(terrain.positions.length * 2), uvs = new Float32Array(terrain.uvs.length * 2);
  positions.set(terrain.positions);
  positions.set(terrain.positions.map((value, index) => index % 3 === 1 ? value + 3 : value), terrain.positions.length);
  uvs.set(terrain.uvs);
  uvs.set(terrain.uvs, terrain.uvs.length);
  const indices = terrain.indices.map(index => index + vertices);
  const shore = { ...terrain, positions, uvs, indices, wallStart: indices.length,
    bounds: { ...terrain.bounds, max: [terrain.bounds.max[0], terrain.bounds.max[1] + 3, terrain.bounds.max[2]] } };
  const size = 2 ** terrain.id.level;
  const features = [{ id: 'bank-tree', kind: 'tree', coordinates: [[(terrain.id.x + .33) / size, (terrain.id.y + .61) / size]] }];
  const original = realStreetDressing(terrain, null, { features }).trees[0];
  const bank = realStreetDressing(shore, null, { features }).trees[0];
  assert.ok(Math.abs(bank.position[1] - original.position[1] - 3) < 1e-6);
});
