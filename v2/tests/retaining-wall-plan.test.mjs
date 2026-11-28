import test from 'node:test';
import assert from 'node:assert/strict';
import { planRetainingWalls } from '../dist/generation/bridges/retaining-wall-plan.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { metricAt } from '../dist/generation/roads/footprint.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';

const sourceLevel = 16, sourceX = 32768, sourceY = 32768, extent = 4096, scale = 2 ** sourceLevel;
const u = (sourceX + .5) / scale, v = (sourceY + .5) / scale;
const [east, south] = metricAt([u, v]);
const terrain = {id: 'flat-dry', verticalReference: 'ELLIPSOIDAL_WGS84', provenance: 'synthetic', heightAt: () => 10};
const xy = station => [(station.u - u) * east, (station.v - v) * south];
const station = (x, y, heightMeters, distanceMeters) => ({u: u + x / east, v: v + y / south, heightMeters, distanceMeters});
const attributes = (category, structure = 'none', layer = 0) => normalizeMapboxRoad({class: category, type: category, structure, layer});
const road = (className, points, layer) => ({attributes: attributes(className, 'none', layer),
  lines: [points.map(([x, y]) => [Math.round((.5 + x * scale / east) * extent), Math.round((.5 + y * scale / south) * extent)])]});
const graph = features => buildRoadGraph([{providerId: 'fixture', version: '1', digest: 'a'.repeat(64),
  z: sourceLevel, x: sourceX, y: sourceY, extent, features}]);
const deck = (height = 16) => ({key: 'deck', attributes: attributes('secondary', 'bridge', 1), widthMeters: 9.7, thicknessMeters: .7,
  spanStartMeters: 0, spanEndMeters: 42, stations: [station(-21, 0, height, 0), station(21, 0, height, 42)]});
const lower = [road('primary', [[-4.4, -75], [-4.4, 65]]), road('primary', [[4.4, 65], [4.4, -75]])];
const approach = road('primary_link', [[-11, 2], [-11, 42]]);
const ramp = (sourceKeys, parent = 'deck') => ({key: 'ramp', attributes: approach.attributes, widthMeters: 4, thicknessMeters: .26,
  ramp: true, rampParentKey: parent, rampSourceKeys: sourceKeys, stations: [station(-11, 2, 16, 0), station(-11, 42, 10, 40)]});

test('abutments hold the slab from outside both lower carriageways', () => {
  const walls = planRetainingWalls([deck()], graph(lower), terrain);
  assert.equal(walls.length, 2);
  for (const wall of walls) {
    assert.ok(wall.stations.length > 2);
    assert.ok(wall.stations.every(s => s.guardHeightMeters === 0 && s.topMeters === 15.3 && s.bottomMeters < 10));
    assert.ok(wall.stations.every(s => Math.abs(xy(s)[0]) - wall.thicknessMeters / 2 > 8.35));
    const southings = wall.stations.map(s => xy(s)[1]);
    assert.ok(Math.min(...southings) < -4.84 && Math.max(...southings) > 4.84);
  }
  assert.deepEqual(planRetainingWalls([deck()], graph([...lower].reverse()), terrain), walls);
});

test('the raised ramp wall takes over its exact mapped link, tapers, and joins the abutment', () => {
  const sourceGraph = graph([...lower, approach]);
  const rampKeys = sourceGraph.edges.filter(e => e.attributes.sourceClass.endsWith('_link')).map(e => e.key);
  const walls = planRetainingWalls([deck(), ramp(rampKeys)], sourceGraph, terrain);
  const guarded = walls.filter(wall => wall.stations.some(s => s.guardHeightMeters > .5));
  assert.equal(guarded.length, 1);
  const wall = guarded[0];
  const pavement = wall.stations.filter(s => s.guardHeightMeters > 0);
  assert.ok(pavement.every(s => xy(s)[0] > -11 + 2 + wall.thicknessMeters / 2 && xy(s)[0] < -8.4));
  assert.ok(wall.stations.some(s => s.guardHeightMeters === .92));
  assert.ok(wall.stations.at(-1).guardHeightMeters < .02);
  assert.ok(xy(wall.stations.at(-1))[1] < 42);
  assert.ok(walls.some(other => other !== wall && other.stations.some(section =>
    section.u === wall.stations[0].u && section.v === wall.stations[0].v && section.topMeters === wall.stations[0].topMeters)));
  assert.ok(planRetainingWalls([deck(), ramp([])], sourceGraph, terrain).every(other => other.stations.every(s => s.guardHeightMeters === 0)));
  assert.deepEqual(planRetainingWalls([ramp(rampKeys), deck()], graph([approach, ...lower]), terrain), walls);
});

test('walls cannot close a same-height upper ramp crossing', () => {
  const sourceGraph = graph([...lower, approach]);
  const rampKeys = sourceGraph.edges.filter(e => e.attributes.sourceClass.endsWith('_link')).map(e => e.key);
  const shared = {...ramp([]), key: 'branch', stations: [station(-16, 12, 14.5, 0), station(-7.9, 12, 14.5, 8.1)]};
  const guarded = planRetainingWalls([deck(), ramp(rampKeys), shared], sourceGraph, terrain)
    .filter(wall => wall.stations.some(s => s.guardHeightMeters > .5));
  assert.ok(guarded.length >= 2);
  assert.ok(guarded.every(wall => wall.stations.every(s => {
    const [x, y] = xy(s);
    return x < -9 || x > -8.4 || y < 10 || y > 14;
  })));
});

test('at-grade, parallel and unmatched span data do not create barriers', () => {
  assert.deepEqual(planRetainingWalls([deck(11), ramp([])], graph(lower), terrain), []);
  assert.deepEqual(planRetainingWalls([deck()], graph([road('primary', [[-35, 1], [35, 1]])]), terrain), []);
  assert.deepEqual(planRetainingWalls([deck(), ramp([])], graph([road('primary', [[-4.4, -75], [-4.4, 65]], 1)]), terrain), []);
  assert.deepEqual(planRetainingWalls([deck(), ramp([], 'another')], graph(lower), terrain).map(wall => wall.stations[0].guardHeightMeters), [0, 0]);
  const outside = {...terrain, heightAt: () => { throw new RangeError('Missing raster coverage: fixture'); }};
  assert.deepEqual(planRetainingWalls([deck()], graph(lower), outside), []);
});

test('linear cut walls share the actual shoulders, support the deck and open at crossings', () => {
  const bank = x => [-28, -18, -4, 0, 4, 18, 28].map(y => ({...station(x,y,13,0),
    topMeters:13,bottomMeters: Math.abs(y)===28 ? 12.78 : 9.78}));
  const shoulders = [{bridgeKey:'deck',sides:[bank(-8.95),bank(8.95)]}];
  const crossing = {...ramp([]),stations:[station(-16,18,13,0),station(-7,18,13,9)]};
  const walls = planRetainingWalls([deck(),crossing],graph(lower),terrain,shoulders);
  assert.equal(walls.length,2);
  const [west,east] = walls;
  for (const wall of walls) {
    const lane = xy(wall.stations[0])[0];
    assert.ok(wall.stations.every(s=>Math.abs(xy(s)[0]-lane)<1e-8));
    const under = wall.stations.filter(s=>Math.abs(xy(s)[1])<4);
    assert.ok(under.length>2&&under.every(s=>s.topMeters===15.3&&s.guardHeightMeters===0));
    assert.ok(wall.stations.some(s=>s.guardHeightMeters===.92));
    assert.ok(wall.stations.at(-1).guardHeightMeters<.02);
  }
  const crossingZone = wall => wall.stations.filter(s=>Math.abs(xy(s)[1]-18)<1);
  assert.ok(crossingZone(west).length&&crossingZone(west).every(s=>s.guardHeightMeters===0));
  assert.ok(crossingZone(east).some(s=>s.guardHeightMeters===.92));
});
