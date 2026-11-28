import test from 'node:test';
import assert from 'node:assert/strict';
import { appendRetainingWalls } from '../dist/generation/bridges/retaining-wall-mesh.js';
import { metricAt } from '../dist/generation/roads/footprint.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { buildRoadSurface, validateRoadSurface } from '../dist/generation/roads/surface.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { createGeoAnchor } from '../dist/geo/enu.js';
import { geodeticRadians } from '../dist/geo/geodetic.js';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { unprojectMercator } from '../dist/geo/mercator.js';
import { threeLocalToEcef } from '../dist/geo/three-frame.js';
import { meters } from '../dist/geo/units.js';
import { TerrainPhysics } from '../dist/physics/terrain-physics.js';

const level = 19, n = 2 ** level, x = n / 2, y = n / 2;
const origin = {u: x / n, v: (y + .5) / n};
const [mx] = metricAt([origin.u, origin.v]);
const geo = unprojectMercator(origin);
const anchor = createGeoAnchor(geodeticRadians(geo.longitudeRad, geo.latitudeRad, meters(0)));
const wall = {key: 'wall', thicknessMeters: .35, stations: [-10, 10].map(east => ({
  u: origin.u + east / mx, v: origin.v, bottomMeters: -.15, topMeters: 4, guardHeightMeters: .85,
}))};

function mesh(column) {
  const terrain = buildTerrainCell(cellId(level, column, y), new TerrainSampler(syntheticElevation('flat')), 16);
  const base = buildRoadSurface(buildRoadGraph([]), terrain);
  const road = appendRetainingWalls({...base, paintCoordinates: new Float32Array(base.positions.length)}, terrain, [wall]);
  validateRoadSurface(road, terrain);
  return {terrain, road};
}

test('wall contour shares ECEF vertices through the cell seam without an artificial end cap', () => {
  const boundary = ({terrain, road}, u) => {
    assert.ok(road.triangleCount > 0);
    assert.equal(road.paintCoordinates.length, road.positions.length);
    assert.deepEqual(road.walkableIndices, road.indices);
    const atBoundary = i => road.uvs[i * 2] === u;
    for (let i = 0; i < road.indices.length; i += 3) {
      assert.ok(!road.indices.subarray(i, i + 3).every(atBoundary), 'no phantom end cap');
    }
    const points = [];
    for (let i = 0; i < road.positions.length / 3; i++) if (atBoundary(i)) {
      points.push(threeLocalToEcef([...road.positions.subarray(3 * i, 3 * i + 3)], terrain.anchor));
    }
    return points;
  };
  const west = boundary(mesh(x - 1), 1), east = boundary(mesh(x), 0);
  assert.ok(west.length && east.length);
  for (const [a, b] of [[west, east], [east, west]]) for (const p of a) {
    assert.ok(b.some(q => Math.hypot(p.xMeters - q.xMeters, p.yMeters - q.yMeters, p.zMeters - q.zMeters) < .001));
  }
});

test('crest barrier stops lateral travel both ways while the lower corridor stays open', () => {
  const patches = [mesh(x - 1), mesh(x)];
  // Pass the exact street-collider subset as collision packets on the older
  // public kernel. The current bridge clone passes this same subset separately.
  const physics = new TerrainPhysics(patches.map(({terrain, road}) => ({...terrain,
    positions: road.positions, indices: road.walkableIndices})), anchor);
  const capsule = foot => ({foot, up: [0, 1, 0], height: 1.8, radius: .3});
  for (const side of [-1, 1]) {
    const stop = physics.move(capsule([0, 4.02, side * 2]), [0, 0, -4 * side]);
    assert.ok(side * stop.position[2] > .46);
    assert.ok(stop.normals.some(normal => side * normal[2] > .99));
  }
  const lower = physics.move(capsule([-8, .015, 2]), [16, 0, 0]);
  assert.ok(Math.abs(lower.position[0] - 8) < 1e-6);
  const crest = physics.raycast([.5, 8, 0], [0, -1, 0], 8);
  assert.ok(crest && Math.abs(8 - crest.distance - 4.85) < .001);
  physics.dispose();
});
