import test from 'node:test';
import assert from 'node:assert/strict';
import { inferUrbanGround } from '../dist/generation/environment/urban-ground.js';
import { inRing } from '../dist/generation/hydro/conditioned-elevation.js';
import { fraction } from '../dist/generation/roads/exact.js';
import { metricAt } from '../dist/generation/roads/footprint.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';

const [east, south] = metricAt([.5,.5]);
const point = ([x,y]) => [.5 + x / east, .5 + y / south];
const exact = value => fraction(Math.round(value * 2 ** 45), 2 ** 45);
const roadPoint = metres => { const [u,v] = point(metres); return {u:exact(u), v:exact(v)}; };
const rectangle = (west,north,east,south) => [[west,north],[east,north],[east,south],[west,south]].map(point);
const includes = (areas, metres) => areas.some(area => inRing(point(metres),area.rings[0]));
const building = (id, outer, use, entryEdge) => ({id, outer, kind:'residential', use, entryEdge, holes:[],
  sourceKey:'fixture/v1', heightMeters:7, levels:2});

function footway(from,to, tags={}) {
  const a = roadPoint(from), b = roadPoint(to);
  const attributes = normalizeMapboxRoad({class:'path',type:'sidewalk',surface:'paved',structure:'none',layer:0,...tags});
  return { schema:'zerana-road-kernel-v1',topologyAuthority:'cartographic-not-routable',
    edges:[{key:'footway',a,b,context:[a,b],attributes,evidence:[]}],
    nodes:[],duplicateSegments:0,unresolvedSourcePorts:0,sourceTiles:[] };
}

test('public and commercial entrances meet an accessible paved network outside the façade',()=>{
  const outline = rectangle(-6,-10,6,-2);
  const walk = footway([-8,5],[8,5]);
  const civic = building('civic',outline,'civic',2);
  const shop = building('shop',outline,'commercial',2);
  const civicCourt = inferUrbanGround([civic],walk);
  assert.equal(civicCourt.length,1);
  assert.equal(civicCourt[0].cover,'PAVERS');
  assert.ok(includes(civicCourt,[0,2]));
  assert.ok(!includes(civicCourt,[0,-4]));
  assert.ok(!includes(civicCourt,[7,2]));
  assert.equal(inferUrbanGround([shop],walk)[0].cover,'CONCRETE');
  assert.deepEqual(inferUrbanGround([{...civic,entryEdge:0}],walk),[]);
  assert.deepEqual(inferUrbanGround([civic],footway([-8,5],[8,5],{access:'restricted'})),[]);
  assert.deepEqual(inferUrbanGround([civic],footway([-8,5],[8,5],{structure:'bridge'})),[]);
  assert.deepEqual(inferUrbanGround([{...civic,use:'residential'}],walk),[]);
});

test('a compact public basin receives a bounded forecourt with a real pedestrian join',()=>{
  const civic = building('civic',rectangle(-26,-24,-22,-19),'civic');
  const frontage = building('frontage',rectangle(-5,-16,5,-8),'residential');
  const basin = {key:'basin',kind:'COMPACT_STANDING_WATER',rings:[rectangle(-1,-1,1,1)],core:[.49,.49,.51,.51],level:5};
  const walk = footway([12,-5],[12,5]);
  const areas = inferUrbanGround([civic,frontage],walk,[basin]);
  assert.equal(areas.length,2);
  assert.ok(areas.every(area => area.cover === 'PAVERS'));
  assert.ok(includes(areas,[0,-4]));
  assert.ok(includes(areas,[10,0]));
  assert.ok(!includes(areas,[0,7]));
  assert.deepEqual(inferUrbanGround([frontage,civic],walk,[basin]),areas);
  assert.deepEqual(inferUrbanGround([frontage],walk,[basin]),[]);
  assert.deepEqual(inferUrbanGround([civic,frontage],footway([12,-5],[12,5],{surface:'unpaved'}),[basin]),[]);
});
