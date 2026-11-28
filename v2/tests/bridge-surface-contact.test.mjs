import assert from 'node:assert/strict';
import test from 'node:test';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { prepareBridgeMeshes } from '../dist/generation/bridges/mesh.js';
import { cross2 } from '../dist/generation/roads/convex.js';
import { metricAt } from '../dist/generation/roads/footprint.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { resolveRoadSurfaceStyle } from '../dist/generation/roads/surface-style.js';
import { buildRoadSurface, validateRoadSurface } from '../dist/generation/roads/surface.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';

const level = 19, scale = 2 ** level, center = scale / 2;
const origin = [.5, .5 + .5 / scale];
const [metersU, metersV] = metricAt(origin);
const uv = (east, south) => [origin[0] + east / metersU, origin[1] + south / metersV];
const attributes = overrides => normalizeMapboxRoad({
  class: 'street', type: 'residential', structure: 'none', layer: 0, surface: 'paved', ...overrides,
});
const asphalt = attributes({});
const trail = attributes({class: 'path', type: 'hiking', surface: 'unpaved'});
const sourceLevel = 16, sourceScale = 2 ** sourceLevel, extent = 4096;
const tilePoint = ([east, south]) => uv(east, south).map(u => Math.round((u * sourceScale - sourceScale / 2) * extent));
const graphOf = features => buildRoadGraph([{
  providerId: 'fixture', version: '1', digest: '0'.repeat(64), z: sourceLevel,
  x: sourceScale / 2, y: sourceScale / 2, extent,
  features: features.map(([attributes, points]) => ({attributes, lines: [points.map(tilePoint)]})),
}]);
const terrainAt = column => buildTerrainCell(cellId(level, column, center),
  new TerrainSampler(syntheticElevation('flat')), 32);
const bridge = stations => ({
  key: 'fixture/bridge', widthMeters: 7, roadwayWidthMeters: 5.5, thicknessMeters: .75,
  attributes: attributes({structure: 'bridge', layer: 1}), supports: [],
  stations: stations.map(([east, heightMeters]) => ({
    u: uv(east, 0)[0], v: origin[1], heightMeters, distanceMeters: east - stations[0][0],
  })),
});

function covers(packet, terrain, [east, south], material) {
  const color = (Array.isArray(material) ? material : resolveRoadSurfaceStyle(material).color).map(Math.fround);
  const [u, v] = uv(east, south);
  const point = [u * scale - terrain.id.x, v * scale - terrain.id.y];
  for (let i = 0; i < packet.indices.length; i += 3) {
    const ids = packet.indices.subarray(i, i + 3);
    if (!color.every((value, c) => value === packet.colors[ids[0] * 3 + c])) continue;
    const [a, b, c] = Array.from(ids, j => [packet.uvs[j * 2], 1 - packet.uvs[j * 2 + 1]]);
    if (Math.abs(cross2(a, b, c)) < 1e-13) continue;
    const sides = [cross2(a, b, point), cross2(b, c, point), cross2(c, a, point)];
    if (sides.every(x => x >= -1e-11) || sides.every(x => x <= 1e-11)) return true;
  }
  return false;
}

test('bridge approach reserves only near-grade ground coverage while the roadway beneath its span stays visible', () => {
  const terrain = terrainAt(center);
  const graph = graphOf([
    [trail, [[.5, .51], [55, .51]]],
    [trail, [[32.6, 2.1], [32.6, 4.1]]],
    [asphalt, [[13.5, -8], [13.5, 8]]],
  ]);
  const profile = bridge([[-33, 0], [-30, .18], [-9, 6], [3, 6], [15, 6], [21, 3], [30, .18], [33, 0]]);
  const prepared = prepareBridgeMeshes(terrain, [profile]);
  assert.ok(prepared.contacts.length > 0);
  const uncut = buildRoadSurface(graph, terrain);
  const cut = buildRoadSurface(graph, terrain, undefined, undefined, prepared.contacts);
  const road = prepared.appendTo(cut);
  validateRoadSurface(road, terrain);
  assert.deepEqual(road.bridges.keys, [profile.key]);
  assert.ok(road.walkableIndices.length > cut.walkableIndices.length);

  for (const [position, material, keep] of [
    [[32.6, .54], trail, false],
    [[32.6, 2.78], trail, false],
    [[32.6, 3.5], trail, true],
    [[36.1, .54], trail, true],
    [[24.1, .54], trail, true],
    [[13.2, .54], asphalt, true],
  ]) {
    assert.equal(covers(uncut, terrain, position, material), true, `baseline at ${position}`);
    assert.equal(covers(cut, terrain, position, material), keep, `ground coverage at ${position}`);
  }
  assert.equal(covers(road, terrain, [32.6, .54], trail), false);
  assert.equal(covers(road, terrain, [32.6, .54], asphalt), true);
});

test('same-height pavement is cut where the bare ground is lower', () => {
  const graph = graphOf([[asphalt, [[2, 0], [50, 0]]]]);
  const terrain = terrainAt(center), street = {streetDetails: true};
  const [a, b, c, d] = [[10, -5], [20, -5], [20, 5], [10, 5]]
    .map(([x, y]) => [...uv(x, y), .12]);
  const before = buildRoadSurface(graph, terrain, undefined, street);
  const after = buildRoadSurface(graph, terrain, undefined, street, [[a, b, c], [a, c, d]]);
  const paving = [.285, .273, .25];
  assert.equal(covers(before, terrain, [15, 3.5], paving), true);
  assert.equal(covers(after, terrain, [15, 3.5], paving), false);
  assert.equal(covers(after, terrain, [21, 3.5], paving), true);
  assert.equal(covers(after, terrain, [15, 0], asphalt), true);
});

test('ground coverage on a cell boundary agrees on both sides of a grade-level approach', () => {
  const graph = graphOf([[trail, [[.16, -8], [.16, 8]]]]);
  const profile = bridge([[-1.6, 0], [2.5, 0], [9, 2.5], [24, 6]]);
  for (const column of [center - 1, center]) {
    const terrain = terrainAt(column);
    const prepared = prepareBridgeMeshes(terrain, [profile]);
    const uncut = buildRoadSurface(graph, terrain);
    const cut = buildRoadSurface(graph, terrain, undefined, undefined, prepared.contacts);
    for (const [south, keep] of [[-4, true], [.54, false], [4, true]]) {
      assert.equal(covers(uncut, terrain, [0, south], trail), true, `baseline in ${column} at ${south}`);
      assert.equal(covers(cut, terrain, [0, south], trail), keep, `ground seam in ${column} at ${south}`);
    }
  }
});
