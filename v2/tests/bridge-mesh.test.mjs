import assert from 'node:assert/strict';
import test from 'node:test';
import { createGeoAnchor } from '../dist/geo/enu.js';
import { geodeticRadians } from '../dist/geo/geodetic.js';
import { unprojectMercator } from '../dist/geo/mercator.js';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { ecefToThreeLocal, threeLocalToEcef } from '../dist/geo/three-frame.js';
import { meters } from '../dist/geo/units.js';
import { appendBridgeMeshes, prepareBridgeMeshes } from '../dist/generation/bridges/mesh.js';
import { metricAt } from '../dist/generation/roads/footprint.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { fraction } from '../dist/generation/roads/exact.js';
import { buildRoadSurface, validateRoadSurface } from '../dist/generation/roads/surface.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { cutTerrainForRoads } from '../dist/generation/terrain/road-contact.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { sampleTerrainPoint } from '../dist/generation/terrain/surface-query.js';
import { TriangleIndex } from '../dist/physics/geometry.js';
import { TerrainPhysics } from '../dist/physics/terrain-physics.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';

const level = 19, n = 2 ** level, x = n / 2;
const origin = {u: .5, v: .5 + .5 / n};
const [mx, my] = metricAt([origin.u, origin.v]);
const at = (east, heightMeters) => ({u: origin.u + east / mx, v: origin.v, heightMeters, distanceMeters: east + 33});
const bridge = {
  key: 'fixture/bridge', widthMeters: 7, roadwayWidthMeters: 5.5, thicknessMeters: .75,
  attributes: normalizeMapboxRoad({class: 'street', type: 'residential', structure: 'bridge', layer: 1}),
  stations: [[-33, 0], [-30, .18], [-21, 3], [-9, 6], [3, 6], [15, 6], [21, 3], [30, .18], [33, 0]].map(([east, height]) => at(east, height)),
  supports: [{...at(12, 6), baseHeightMeters: 0}],
};
const build = (column, profiles = [bridge]) => {
  const terrain = buildTerrainCell(cellId(level, column, x), new TerrainSampler(syntheticElevation('flat')), 32);
  const base = buildRoadSurface(buildRoadGraph([]), terrain);
  const road = appendBridgeMeshes(base, terrain, profiles);
  validateRoadSurface(road, terrain);
  return { terrain, road, base };
};
const geoAnchor = createGeoAnchor(geodeticRadians(unprojectMercator(origin).longitudeRad,
  unprojectMercator(origin).latitudeRad, meters(0)));

test('bridge mesh owns its clipped deck and joints in adjacent world cells', () => {
  const a = build(x - 1), b = build(x);
  const seam = ({terrain, road}, u) => {
    const values = [];
    for (let i = 0; i < road.positions.length / 3; i++) if (road.uvs[i * 2] === u) {
      const point = threeLocalToEcef(Array.from(road.positions.subarray(i * 3, i * 3 + 3)), terrain.anchor);
      values.push([point.xMeters, point.yMeters, point.zMeters]);
    }
    return values;
  };
  for (const {road} of [a,b]) {
    assert.deepEqual(road.bridges.keys, [bridge.key]);
    assert.ok(road.bridges.triangleCount > 10);
    assert.ok(road.walkableIndices.length >= 30);
  }
  const west = seam(a, 1), east = seam(b, 0);
  assert.ok(west.length > 10 && east.length > 10);
  for (const [side, other] of [[west,east], [east,west]]) for (const p of side) {
    assert.ok(other.some(q => Math.hypot(...p.map((v,i) => v-q[i])) < .001), `no match for seam point ${p}`);
  }
  const remote = build(x + 8);
  assert.equal(remote.road, remote.base);
});

test('a covered roadway carries both levels across the same world-cell seam',()=>{
  const underpass={...bridge,key:'fixture/underpass',widthMeters:6,roadwayWidthMeters:6,
    ramp:true,rampGroundStart:false,rampGroundEnd:false,embeddedRoadway:true,coveredClearanceMeters:3.65,surveyedCutMeters:9,
    spanStartMeters:12,spanEndMeters:54,supports:[],stations:[-33,-21,-9,3,15,21,33].map(east=>at(east,0))};
  const sampler=new TerrainSampler({...syntheticElevation('flat'),heightAt:()=>meters(4.5)});
  const walkable=new Map();
  for(const column of [x-1,x]){
    const terrain=buildTerrainCell(cellId(level,column,x),sampler,32);
    const prepared=prepareBridgeMeshes(terrain,[underpass],{cutGround:true});
    const road=prepared.appendTo(buildRoadSurface(buildRoadGraph([]),terrain,undefined,undefined,prepared.contacts));
    const beyondSeam=column===x-1?1:-1;
    const eastInFixture=p=>ecefToThreeLocal(threeLocalToEcef(p,terrain.anchor),geoAnchor)[0];
    assert.ok(prepared.terrainContacts.some(face=>face.points.some(p=>eastInFixture(p)*beyondSeam>.18)));
    assert.ok([...road.walkableIndices].every(i=>eastInFixture(road.positions.subarray(i*3,i*3+3))*beyondSeam<.001));
    const cut=cutTerrainForRoads(terrain,prepared.terrainContacts);
    walkable.set(cut,new TriangleIndex(road.positions,road.walkableIndices));
  }
  const physics=new TerrainPhysics([...walkable.keys()],geoAnchor,{walkable});
  for(const east of [-.35,.35]){
    const roof=physics.raycast([east,6,0],[0,-1,0],4);
    const ceiling=physics.raycast([east,2,0],[0,1,0],4);
    const floor=physics.raycast([east,2,0],[0,-1,0],4);
    assert.ok(roof&&Math.abs(roof.distance-1.535)<.01);
    assert.ok(ceiling&&Math.abs(ceiling.distance-1.65)<.01&&ceiling.normal[1]<-.99);
    assert.ok(floor&&Math.abs(floor.distance-2)<.01);
  }
  const across=physics.move({foot:[-.8,.015,0],up:[0,1,0],height:1.8,radius:.25},[1.6,0,0]);
  assert.ok(across.position[0]>.75&&!across.limited);
  physics.dispose();
});

test('zebra paint follows the approach top and leaves the separated span above a lower crossing unpainted',()=>{
  const marking=east=>{
    const west=origin.u+(east-1)/mx,eastEdge=origin.u+(east+1)/mx;
    const north=origin.v-3/my,south=origin.v+3/my,a=[west,north];
    return {key:`crossing/${east}`,a,b:[west,south],polygon:[a,[eastEdge,north],[eastEdge,south],[west,south]],
      projection:{origin:a,along:[0,my],across:[mx,0]}};
  };
  const {terrain,base}=build(x-1,[]);
  const plain=prepareBridgeMeshes(terrain,[bridge],{cutGround:true});
  const painted=prepareBridgeMeshes(terrain,[bridge],{cutGround:true,crossings:[marking(-32)]});
  const road=painted.appendTo(base);
  assert.deepEqual(painted.terrainContacts,plain.terrainContacts);
  const marks=[...road.walkableIndices].filter(i=>road.paintCoordinates[3*i+2]===4);
  assert.ok(marks.length>0);
  assert.ok(marks.every(i=>Math.abs(road.positions[3*i+1])<.45));
  const lower=prepareBridgeMeshes(terrain,[bridge],{cutGround:true,crossings:[marking(-5)]}).appendTo(base);
  assert.equal(lower.paintCoordinates.some((v,i)=>i%3===2&&v===4),false);
});

test('bridge collider supports travel over the seam, leaves space below and blocks the rail', () => {
  const patches = [build(x - 1), build(x)];
  const walkable = new Map(patches.map(({terrain, road}) => [terrain, new TriangleIndex(road.positions, road.walkableIndices)]));
  const physics = new TerrainPhysics(patches.map(p => p.terrain), geoAnchor, {walkable});
  const top = physics.raycast([0,10,0], [0,-1,0], 8);
  const underside = physics.raycast([0,2,0], [0,1,0], 8);
  assert.ok(Math.abs(top.distance - 4) < .002 && top.normal[1] > .999);
  assert.ok(Math.abs(underside.distance - 3.25) < .002 && underside.normal[1] < -.999);
  assert.equal(physics.raycast([-4,1.7,0], [1,0,0], 8), null);
  assert.ok(physics.raycast([12,2,-5],[0,0,1],6), 'the generated pier is solid');
  const capsule = foot => ({foot, up: [0,1,0], height: 1.8, radius: .25});
  const acrossSeam = physics.move(capsule([-.8,6.02,0]),[1.6,0,0]);
  assert.ok(acrossSeam.position[0] > .75 && !acrossSeam.limited);
  const againstRail = physics.move(capsule([0,6.02,0]),[0,0,4.2]);
  assert.ok(againstRail.position[2] > 2.6 && againstRail.position[2] < 3.35);
});

test('a vaulted bridge keeps its openings, solid pier and continuous road above embedded tram rails', () => {
  const profile={...bridge,spanStartMeters:9,spanEndMeters:57,supports:[],railOffsetsMeters:[-.8,.8],
    stations:[-33,-25,-14,0,14,25,33].map(east=>at(east,8)),
    masonryVault:{openingsMeters:[20,20],springingDepthMeters:6,crownDepthMeters:2,foundationDepthMeters:9}};
  const patches=[build(x-1,[profile]),build(x,[profile])];
  const walkable=new Map(patches.map(({terrain,road})=>[terrain,new TriangleIndex(road.positions,road.walkableIndices)]));
  const physics=new TerrainPhysics(patches.map(p=>p.terrain),geoAnchor,{walkable});
  const deck=physics.raycast([0,12,0],[0,-1,0],6);
  const soffit=physics.raycast([-14,3,0],[0,1,0],5);
  assert.ok(deck&&Math.abs(deck.distance-4)<.002&&deck.normal[1]>.99);
  assert.ok(soffit&&Math.abs(soffit.distance-3)<.002&&soffit.normal[1]<-.96);
  assert.ok(physics.raycast([0,3,-6],[0,0,1],10),'the masonry pier is solid');
  assert.equal(physics.raycast([-14,3,-6],[0,0,1],10),null);
  const walk={foot:[-.7,8.015,0],up:[0,1,0],height:1.8,radius:.25};
  assert.ok(physics.move(walk,[1.4,0,0]).position[0]>.65);
  for(const {road} of patches){
    const rails=[...road.indices].filter(i=>Math.abs(road.colors[i*3]-.36)<1e-6);
    assert.ok(rails.length>0&&rails.every(i=>!road.walkableIndices.includes(i)));
  }
  physics.dispose();
});

test('the parapet stays on the full-width sidewalk edge at both approaches', () => {
  for (const column of [x - 1, x]) {
    const {road} = build(column);
    const guards = [...new Set(road.walkableIndices)].filter(i => Math.abs(road.colors[3 * i] - .38) < 1e-6);
    assert.ok(guards.length > 0);
    const offsets = guards.map(i => Math.abs(road.positions[3 * i + 2]));
    assert.ok(offsets.every(offset => offset >= bridge.widthMeters / 2 - .26 - .002),
      `The parapet enters the sidewalk by ${bridge.widthMeters / 2 - .26 - Math.min(...offsets)} m`);
  }
});

test('a shared crossing keeps the parapet on the outside of its measured sidewalk', () => {
  const profile = {...bridge,widthMeters:9,roadwayWidthMeters:6,
    sidewalkWidthsMeters:[.5,2.5],parapetSides:[1],markedRoadway:false};
  const {road} = build(x,[profile]);
  const guards = [...new Set(road.walkableIndices)].filter(i => Math.abs(road.colors[3 * i] - .38) < 1e-6);
  assert.ok(guards.length > 0);
  assert.ok(guards.every(i => road.positions[3 * i + 2] >= 5.23));
  assert.ok(!road.paintCoordinates.some((mode,i) => i % 3 === 2 && (mode === 1 || mode === 2)));
});

test('fractional opening endpoints leave only pavement between parapet sections', () => {
  const radius = 3.2;
  const profile = {...bridge, rampOpenings: [{distanceMeters: 33, radiusMeters: radius, side: 1}]};
  let adjoiningCapstones = 0;
  for (const column of [x - 1, x]) {
    const {terrain, road} = build(column, [profile]);
    for (let i = 0; i < road.indices.length; i += 3) {
      const face = [...road.indices.subarray(i, i + 3)];
      const vertex = 3 * face[0];
      if (Math.abs(road.colors[vertex] - .46) > 1e-6 || Math.abs(road.colors[vertex + 1] - .425) > 1e-6 ||
          road.positions[vertex + 2] <= 0) continue;
      const east = face.reduce((sum, index) => sum + road.positions[3 * index] / 3, 0) +
        (terrain.id.x - x + .5) * mx / n;
      assert.ok(Math.abs(east) >= radius - .001, `Capstone covers the opening at ${east} m`);
      if (Math.abs(east) < radius + 2) adjoiningCapstones++;
    }
  }
  assert.ok(adjoiningCapstones > 0, 'the parapet resumes outside the opening');
});

test('an elevated ramp joins the apron across the cell seam without a curb or rail in the crossing', () => {
  const roadProfile = {...bridge,
    stations: [...bridge.stations.slice(0, 4), at(0, 6), ...bridge.stations.slice(4)],
    rampOpenings: [{distanceMeters: 33, radiusMeters: 3.25, side: 1}]};
  const ramp = {key: 'fixture/ramp', ramp: true, rampParentKey: bridge.key,
    widthMeters: 4, roadwayWidthMeters: 4, thicknessMeters: .5, supports: [],
    attributes: normalizeMapboxRoad({class: 'primary_link', type: 'primary_link', structure: 'none'}),
    stations: [[0, 6], [3, 5.55], [6, 5.1], [12, 4.2], [30, .65], [36, 0]].map(([south, heightMeters]) => ({
      u: origin.u, v: origin.v + south / my, heightMeters, distanceMeters: south,
    }))};
  const patches = [build(x - 1, [roadProfile, ramp]), build(x, [roadProfile, ramp])];
  const walkable = new Map(patches.map(({terrain, road}) => [terrain, new TriangleIndex(road.positions, road.walkableIndices)]));
  const physics = new TerrainPhysics(patches.map(p => p.terrain), geoAnchor, {walkable});
  const heightAt = (east, south) => 10 - physics.raycast([east, 10, south], [0, -1, 0], 12).distance;
  for (const east of [-.7, .7]) {
    assert.ok(Math.abs(heightAt(east, 3.49) - heightAt(east, 3.51)) < .01);
    const start = {foot: [east,6.02,2.3], up: [0,1,0], height: 1.8, radius: .25};
    assert.ok(physics.move(start, [0,0,2.1]).position[2] > 4);
  }
  assert.ok(physics.raycast([0,6.45,0], [0,0,-1], 5), 'opposite rail remains solid');
  assert.ok(Math.abs(heightAt(.7, 35.9)) < .04, 'ramp lands on terrain');
  physics.dispose();
});

test('the approach follows the published road terrain even when its vertex heights are adjusted', () => {
  const { terrain, base } = build(x - 1, []);
  for (let i = 1; i < terrain.positions.length; i += 3) terrain.positions[i] += .65 + terrain.positions[i + 1] * .008;
  const road = appendBridgeMeshes(base, terrain, [bridge]);
  const scale = 2 ** 49, point = bridge.stations[0];
  const center = sampleTerrainPoint({u: fraction(Math.round(point.u * scale), scale),
    v: fraction(Math.round(point.v * scale), scale)}, terrain);
  const vertices = Array.from({length: road.positions.length / 3}, (_, i) => road.positions.subarray(i * 3, i * 3 + 3));
  assert.ok(vertices.some(p => Math.hypot(...p.map((v, i) => v - center[i])) < .0001));
  assert.equal(appendBridgeMeshes(road, terrain, [bridge]), road);
});

function bridgePhysics(profile) {
  const patches = [build(x - 1, [profile]), build(x, [profile])];
  const walkable = new Map(patches.map(({terrain, road}) => [terrain, new TriangleIndex(road.positions, road.walkableIndices)]));
  return {patches, physics: new TerrainPhysics(patches.map(p => p.terrain), geoAnchor, {walkable})};
}

test('all superstructures have distinct visible geometry and keep the closed deck aligned', () => {
  const beam = build(x).road;
  const digests = new Set();
  for (const structuralStyle of ['arch', 'cable-stayed', 'suspension', 'viaduct', 'lift', 'bascule']) {
    const {patches, physics} = bridgePhysics({...bridge, structuralStyle});
    const {road} = patches[1];
    const deck = physics.raycast([0,10,0], [0,-1,0], 8);
    const underside = physics.raycast([0,2,0], [0,1,0], 8);
    assert.deepEqual(road.bridges.structures, [{key: bridge.key, kind: structuralStyle, use: 'road', openFraction: 0}]);
    assert.ok(road.triangleCount > beam.triangleCount, structuralStyle);
    digests.add(road.triangleCount);
    assert.ok(Math.abs(deck.distance - 4) < .002, structuralStyle);
    assert.ok(Math.abs(underside.distance - 3.25) < .002, structuralStyle);
  }
  assert.ok(digests.size >= 5);
});

test('a lift raises the center slab and a bascule rotates leaves with physical gates at the approaches', () => {
  const roof = (physics,east) => 30 - physics.raycast([east,30,0], [0,-1,0], 32).distance;
  for (const structuralStyle of ['lift', 'bascule']) {
    const {physics, patches} = bridgePhysics({...bridge, structuralStyle, openFraction: 1});
    assert.equal(patches[0].road.bridges.structures[0].openFraction, 1);
    if (structuralStyle === 'lift') assert.ok(roof(physics,0) > 15);
    else {
      assert.ok(roof(physics,0) < .01);
      assert.ok(roof(physics,-11) > 11 && roof(physics,11) > 11);
    }
    assert.equal(physics.raycast([12,2,-5], [0,0,1], 10), null, 'no pier under the open leaves');
    const closed = bridgePhysics({...bridge,structuralStyle}).physics;
    assert.equal(closed.raycast([12,2,-5], [0,0,1], 10), null, 'no pier under the closed leaves');
    const {colors, walkableIndices} = patches[0].road;
    assert.ok(walkableIndices.some(i => colors[i * 3] > .6 && colors[i * 3 + 1] < .06), 'red gates use visible collision');
    const start = [-17, roof(physics,-17) + .02, 0];
    const stopped = physics.move({foot: start, up: [0,1,0], height: 1.8, radius: .25}, [2.8,0,0]);
    assert.ok(stopped.position[0] < -15.6, `${structuralStyle} blocked at the gate (${stopped.position[0]})`);
  }
});

test('a railway bridge has continuous steel tracks and sleepers without a second collision surface', () => {
  const attributes = normalizeMapboxRoad({class: 'major_rail', type: 'rail', structure: 'bridge', layer: 1});
  const profile = {...bridge, attributes, widthMeters: 3.05, roadwayWidthMeters: 3.05};
  const {patches, physics} = bridgePhysics(profile);
  for (const {road} of patches) {
    assert.equal(road.bridges.structures[0].use, 'rail');
    assert.ok(road.colors.some((color,i)=>i%3===0&&Math.abs(color-.36)<1e-6), 'steel rail');
    assert.ok(road.colors.some((color,i)=>i%3===0&&Math.abs(color-.15)<1e-6), 'sleepers');
    assert.ok(road.indices.length > road.walkableIndices.length, 'track details reuse the deck collider');
  }
  assert.ok(Math.abs(physics.raycast([0, 10, -.758], [0,-1,0], 8).distance - 4) < .002);
});

test('bridge packet metadata remains optional and rejects mismatched keys and impossible open states', () => {
  const {terrain, road} = build(x);
  const {structures, ...legacy} = road.bridges;
  const [beam] = structures;
  assert.doesNotThrow(() => validateRoadSurface({...road, bridges: legacy}, terrain));
  for (const bad of [{...beam, key: 'unknown'}, {...beam, openFraction: .5}, {...beam, use: 'vehicle'}]) {
    assert.throws(() => validateRoadSurface({...road, bridges: {...legacy, structures: [bad]}}, terrain), /ROAD_SURFACE_PACKET_CONTRACT/);
  }
});
