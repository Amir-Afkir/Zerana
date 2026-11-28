import test from 'node:test';
import assert from 'node:assert/strict';
import { geodeticRadians } from '../dist/geo/geodetic.js';
import { unprojectMercator } from '../dist/geo/mercator.js';
import { buildDryRoadCuts } from '../dist/generation/bridges/road-cut.js';
import { HydroConditionedElevationSource } from '../dist/generation/hydro/conditioned-elevation.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';

const n = 4096 * 2 ** 16;
const uv = (x, y) => [.5 + x / n, .5 + y / n];
const at = (x, y) => {
  const [u, v] = uv(x, y), { longitudeRad, latitudeRad } = unprojectMercator({ u, v });
  return geodeticRadians(longitudeRad, latitudeRad, 0);
};
const attributes = (sourceClass, category, structure = 'ground', oneway = 'forward') => ({
  category, sourceClass, sourceType: sourceClass, structure, oneway, layer: structure === 'bridge' ? 1 : null,
  surface: 'paved', access: 'unknown', widthMeters: null, widthProvenance: 'unknown',
});
const road = (points, sourceClass = 'primary') => ({ attributes: attributes(sourceClass, 'PRIMARY'), lines: [points] });
const graph = features => buildRoadGraph([{
  z: 16, x: 32768, y: 32768, extent: 4096, providerId: 'fixture', version: '1', digest: 'a'.repeat(64), features,
}]);
const north = road([[2008, 600], [2008, 2070], [2008, 3500]]);
const south = road([[2088, 3500], [2088, 1970], [2088, 600]]);
const aRamp = road([[1920, 2048], [1910, 2600]], 'primary_link');
const bRamp = road([[2188, 2450], [2188, 2048]], 'primary_link');
const station = (x, elapsed, heightMeters) => {
  const [u, v] = uv(x, 2048);
  return { u, v, distanceMeters: elapsed, heightMeters };
};
const bridge = { key: 'bridge', attributes: attributes('secondary', 'SECONDARY', 'bridge', 'both'),
  widthMeters: 9.7, thicknessMeters: .7, supports: [], spanStartMeters: 10, spanEndMeters: 30,
  stations: [station(1920, 0, 120), station(1980, 10, 124.2), station(2048, 20, 125.5),
    station(2115, 30, 124.2), station(2188, 40, 120)] };
const raw = { id: 'dem', provenance: 'synthetic', verticalReference: 'ELLIPSOIDAL_WGS84', heightAt: () => 120 };
const hydro = (footprints = []) => new HydroConditionedElevationSource(raw, {
  revision: 'fixture', authority: 'estimated-not-hydraulically-qualified', verticalReference: raw.verticalReference,
  footprints, levelAt: () => 118,
});
const four = [north, south, aRamp, bRamp];

test('one certified corridor lowers both lanes and their median together with stable shoulders', () => {
  const cut = buildDryRoadCuts(graph(four), hydro(), [bridge]);
  assert.equal(cut.cutCount, 1);
  assert.deepEqual([...cut.bridgeKeys], [bridge.key]);
  assert.ok(cut.bytes > 0);
  for (const x of [2008, 2048, 2088]) assert.equal(cut.loweringAt(at(x, 2048)), 5.2);
  for (const x of [1920, 2188]) assert.equal(cut.loweringAt(at(x, 2048)), 0);
  assert.ok(cut.loweringAt(at(2048, 2430)) > 0 && cut.loweringAt(at(2048, 2430)) < 5);
  assert.equal(cut.loweringAt(at(2048, 3100)), 0);
  const reversed = buildDryRoadCuts(graph([...four].reverse()), hydro(), [bridge]);
  assert.deepEqual(cut.shoulders, reversed.shoulders);
  const { sides } = cut.shoulders[0];
  assert.deepEqual(sides.map(s => Math.max(...s.map(p => +(p.topMeters - p.bottomMeters).toFixed(2)))), [5.42, 5.42]);
  assert.ok(sides.every(s => s.length < 192 && Math.abs(s[0].topMeters - s[0].bottomMeters - .22) < 1e-6));
});

test('single and same-flow roads or a missing mapped ramp direction never authorize excavation', () => {
  for (const features of [[north, aRamp, bRamp], [north, road([[2088, 600], [2088, 3500]]), aRamp, bRamp],
    [north, south, aRamp], [north, south, bRamp]]) {
    const cut = buildDryRoadCuts(graph(features), hydro(), [bridge]);
    assert.equal(cut.cutCount, 0);
    assert.equal(cut.loweringAt(at(2048, 2048)), 0);
  }
});

test('wet separation or a separate major road occupying the shoulder defers the cut', () => {
  const ring = [uv(1990, 1990), uv(2100, 1990), uv(2100, 2100), uv(1990, 2100)];
  const water = hydro([{ key: 'water', kind: 'FLOWING_WATER', rings: [ring], level: 118, core: [.5, .5, .501, .501] }]);
  assert.equal(buildDryRoadCuts(graph(four), water, [bridge]).cutCount, 0);
  const competing = road([[2115, 2600], [2115, 2800]]);
  assert.equal(buildDryRoadCuts(graph([...four, competing]), hydro(), [bridge]).cutCount, 0);
  const shallow = {...bridge, stations: bridge.stations.map(s => ({...s, heightMeters: 122.2}))};
  assert.equal(buildDryRoadCuts(graph(four), hydro(), [shallow]).cutCount, 0);
});
