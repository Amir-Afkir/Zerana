import assert from 'node:assert/strict';
import test from 'node:test';
import { attachBridgeRamps } from '../dist/generation/bridges/ramps.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';

const sourceScale = 4096 * 2 ** 16;
const station = (x, distanceMeters, heightMeters) => ({
  u: .5 + x / sourceScale, v: .5 + 1000 / sourceScale, distanceMeters, heightMeters,
});
const attributes = (kind, structure = 'none') =>
  normalizeMapboxRoad({class:kind, type:kind, structure, layer:structure === 'bridge' ? 1 : 0});
const line = (coordinates, kind) => ({attributes:attributes(kind), lines:[coordinates]});
const graph = buildRoadGraph([{
  providerId:'fixture', version:'1', digest:'0'.repeat(64), z:16, x:32768, y:32768, extent:4096,
  features:[
    line([[940,1000],[1000,1000],[1060,1000],[1100,1000],[1160,1000]],'secondary'),
    line([[1000,1000],[1000,1100]],'tertiary'),
    line([[1060,1000],[1060,1100]],'tertiary'),
    line([[1020,900],[1020,1100]],'tertiary'),
    line([[1100,1000],[1100,900]],'tertiary'),
  ],
}]);
const terrain = {id:'flat-junctions', verticalReference:'ELLIPSOIDAL_WGS84', provenance:'synthetic', heightAt:()=>10};
const bridge = {
  key:'bridge', attributes:attributes('secondary','bridge'), widthMeters:9.7, roadwayWidthMeters:6.5,
  thicknessMeters:.7, spanStartMeters:22, spanEndMeters:31, supports:[],
  stations:[
    station(940,0,10), station(1000,9,10.12), station(1020,12,10.12),
    station(1060,18,10.17), station(1100,24,10), station(1160,33,10),
  ],
};

test('the bridge approach opens both connected ground branches without cutting unconnected or elevated edges', () => {
  const [parent, ...ramps] = attachBridgeRamps([bridge], graph, terrain);
  assert.equal(ramps.length, 0);
  assert.deepEqual(parent.rampOpenings.map(({distanceMeters,side})=>[distanceMeters,side]), [[9,1],[18,1]]);
  assert.ok(parent.rampOpenings.every(opening=>opening.radiusMeters>4));
  assert.ok(parent.rampOpenings.reduce((sum,opening)=>sum+opening.radiusMeters,0)<9);
  const lifted = {...bridge, stations:bridge.stations.map(s=>({...s,heightMeters:s.heightMeters+1}))};
  assert.deepEqual(attachBridgeRamps([lifted], graph, terrain), [lifted]);
});
