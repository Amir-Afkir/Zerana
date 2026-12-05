import assert from 'node:assert/strict';
import test from 'node:test';
import { cutTerrainForRoads } from '../dist/generation/terrain/road-contact.js';
import { bounds, rayTriangle, TriangleIndex } from '../dist/physics/geometry.js';

const level = 19;
const column = 264963;
const row = 182397;
const subdivisions = 4;
const gridHeight = (east, south) => .016 + .012 * east + .009 * south;
const roadHeight = .005;

function terrain(x = column, heightAt = gridHeight, size = subdivisions) {
  const id = {scheme: 'web-mercator', level, x, y: row};
  const width = size + 1;
  const positions = [], normals = [], uvs = [], indices = [];
  for (let south = 0; south <= size; south++) for (let east = 0; east <= size; east++) {
    positions.push(east, heightAt(east, south), south);
    normals.push(0, 1, 0);
    uvs.push(east / size, 1 - south / size);
    if (east < size && south < size) {
      const a = south * width + east, b = a + 1, c = a + width, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const minHeight = Math.min(...positions.filter((_, i) => i % 3 === 1));
  const maxHeight = Math.max(...positions.filter((_, i) => i % 3 === 1));
  return {id, subdivisions: size, bounds: {min: [0, minHeight, 0], max: [size, maxHeight, size]},
    positions: new Float32Array(positions), normals: new Float32Array(normals),
    uvs: new Float32Array(uvs), indices: new Uint16Array(indices)};
}

function roadTop(west, east, north, south, height = roadHeight) {
  const corners = [[west, north], [west, south], [east, north], [east, south]];
  return [[0, 1, 2], [2, 1, 3]].map(ids => ({
    points: ids.map(i => [corners[i][0], height, corners[i][1]].map(Math.fround)),
  }));
}

function cast(index, origin, direction, max = 4) {
  const end = origin.map((value, axis) => value + max * direction[axis]);
  let nearest = Infinity;
  for (const face of index.query(bounds([origin, end], 1e-7))) {
    const distance = rayTriangle(origin, direction, face);
    if (distance !== null && distance <= max) nearest = Math.min(nearest, distance);
  }
  return nearest;
}

const heightBelow = (index, east, south) => 1 - cast(index, [east, 1, south], [0, -1, 0]);

test('the road footprint replaces the protruding terrain in the mesh and its collider', () => {
  const original = terrain();
  const ribbon = roadTop(.41, 3.61, .76, 2.37);
  const trimmed = cutTerrainForRoads(original, ribbon);
  assert.notEqual(trimmed, original);
  assert.deepEqual(trimmed.positions.subarray(0, original.positions.length), original.positions);
  const oldTerrain = new TriangleIndex(original.positions, original.indices);
  const newTerrain = new TriangleIndex(trimmed.positions, trimmed.indices);
  const deck = new TriangleIndex(new Float32Array(ribbon.flatMap(face => face.points.flat())),
    new Uint16Array([0, 1, 2, 3, 4, 5]));

  for (const [x, z] of [[.42, .77], [.88, 1.82], [2.01, 2.05], [3.60, 2.36]]) {
    assert.ok(heightBelow(oldTerrain, x, z) > roadHeight + .01);
    assert.ok(heightBelow(newTerrain, x, z) <= roadHeight + 1e-5, 'terrain above road at ' + [x, z]);
    assert.ok(Math.abs(Math.max(heightBelow(newTerrain, x, z), heightBelow(deck, x, z)) - roadHeight) < 1e-5);
  }
  for (const [x, z] of [[.2, 3.4], [3.62, 3.6], [2.01, 3.45]]) {
    assert.ok(Math.abs(heightBelow(newTerrain, x, z) - heightBelow(oldTerrain, x, z)) < 1e-6);
  }
  assert.equal(cast(newTerrain, [.5, .04, 1.52], [1, 0, 0], 3), Infinity,
    'no wall across the shared edge of the two road faces');
  assert.ok(Math.abs(heightBelow(newTerrain, 2.1, 2.3701) - roadHeight) < 1e-4,
    'the terrain shoulder reaches the road without a vertical strip');
  assert.equal(trimmed.wallStart, trimmed.indices.length, 'no new wall triangles are needed');
});

test('neighboring terrain triangles meet along the diagonal beside an oblique road', () => {
  const original = terrain(column, (east, south) => .035 + Math.sin(east * .61 + south * .39) * .028, 8);
  const [a, b, c, d] = [[.071, .012, 7.95], [1.71, .012, 7.95], [4.2, .008, .2], [5.8, .008, .2]]
    .map(point => point.map(Math.fround));
  const trimmed = cutTerrainForRoads(original, [{points: [a, b, c]}, {points: [c, b, d]}]);
  assert.notEqual(trimmed, original);
  const index = new TriangleIndex(trimmed.positions, trimmed.indices);
  // Compare both limits at the terrain diagonal x + z = 5. A vertical ray
  // directly on the diagonal can hit either side of an open seam.
  const north = heightBelow(index, 3.5, 1.5 - .00001);
  const south = heightBelow(index, 3.5, 1.5 + .00001);
  assert.ok(Number.isFinite(north) && Number.isFinite(south));
  assert.ok(Math.abs(north - south) < .0001, `open seam at the shoulder: ${north} vs ${south}`);
});

test('an elevated crossing retains the underpass and a submerged candidate retains its ground', () => {
  const original = terrain();
  const top = height => roadTop(.41, 3.61, .76, 2.37, height);
  assert.ok(cutTerrainForRoads(original, top(4.8)) === original);
  assert.ok(cutTerrainForRoads(original, top(-2)) === original);
  // A nearly coincident shoreline must not leave microscopic cuts in the bed.
  const waterFaces = roadTop(.410004, 3.609996, .760004, 2.369996, .1);
  const water = {positions: new Float32Array(waterFaces.flatMap(face => face.points.flat())),
    indices: new Uint16Array([0, 1, 2, 3, 4, 5])};
  assert.ok(cutTerrainForRoads(original, top(roadHeight), water) === original);
});

test('the road imprint continues across a shared cell edge', () => {
  const left = terrain(column);
  const right = terrain(column + 1, (x, z) => gridHeight(x + 4, z));
  const shoulders = [];
  for (const [packet, edges, x] of [[left, [2.4, 4], 4], [right, [0, 1.6], 0]]) {
    const ribbon = roadTop(...edges, .76, 2.37);
    const trimmed = cutTerrainForRoads(packet, ribbon);
    const index = new TriangleIndex(trimmed.positions, trimmed.indices);
    assert.ok(heightBelow(index, x, 1.4) <= roadHeight + 1e-5);
    shoulders.push(heightBelow(index, x, 2.6));
    assert.ok(Math.abs(heightBelow(index, x, 3.4) - gridHeight(4, 3.4)) < 1e-6);
  }
  assert.ok(Math.abs(shoulders[0] - shoulders[1]) < 1e-6);
});

test('a retained road replaces deep soil and gives its wall the exact unlowered terrain edge', () => {
  const original = terrain(column, (x, z) => 11 + x*.1 + z*.2);
  const ribbon = roadTop(.41, 3.61, .76, 2.37, 0)
    .map((face, i) => ({ ...face, retained: true, retainingEdges: [[i, 2]] }));
  const cut = cutTerrainForRoads(original, ribbon);
  const index = new TriangleIndex(cut.positions, cut.indices);
  assert.equal(cast(index, [2,20,1], [0,-1,0], 24), Infinity, 'no terrain inside the excavation');
  assert.ok(Math.abs(cast(index, [2,20,2.38], [0,-1,0], 24) - (20 - (11 + .2 + 2.38*.2))) < .00001);
  assert.ok(Math.abs(cast(index, [3.6101,20,1.52], [0,-1,0], 24) - 20) < .02,
    'the unlined end tapers into the adjoining ground');
  assert.ok(cut.retainingStart < cut.indices.length);
  const vertices = Array.from(cut.indices.slice(cut.retainingStart), id => Array.from(cut.positions.slice(3*id,3*id+3)));
  assert.ok(vertices.some(([x,y,z]) => Math.abs(z - 2.37) < .00001 &&
    Math.abs(y - (11 + x*.1 + z*.2 + .045)) < .00001), 'concrete meets the original contour');
  assert.ok(vertices.some(([,y]) => Math.abs(y + .035) < .00001), 'concrete reaches the road floor');
  const walls = new TriangleIndex(cut.positions, cut.indices.subarray(cut.retainingStart));
  assert.equal(cast(walls, [3,5,1.52], [1,0,0], 1), Infinity, 'the portal stays open');
});
