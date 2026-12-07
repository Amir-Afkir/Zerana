import test from 'node:test';
import assert from 'node:assert/strict';
import { loadMapboxPatch, planMapboxElevationTiles } from '../../demo/providers/mapbox-raster.mjs';
import { cellId, MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { MAKKAH_HARAM_SITE,siteMercator } from '../../src/generation/landmarks/catalog.ts';
import { makkahGroundSource } from '../../src/generation/landmarks/makkah-ground.ts';
import { planRasterTiles } from '../../src/providers/raster/request-plan.ts';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';

function fixture(t, {alwaysSlow = false, focus, onFirstRelief} = {}) {
  t.mock.timers.enable({apis:['setTimeout']});
  const controller = new AbortController();
  const calls = new Map();
  let slowTile, onSiblings;
  let charged = 0;
  const siblings = new Promise(resolve => { onSiblings = resolve; });
  t.mock.method(globalThis, 'fetch', async (url, {signal}) => {
    const path = new URL(url).pathname;
    calls.set(path, (calls.get(path) ?? 0) + 1);
    if (path.endsWith('terrain-rgb.json')) return Response.json({attribution:'Mapbox fixture'});
    slowTile ??= path;
    if (path === slowTile && (alwaysSlow || calls.get(path) === 1)) {
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {once:true}));
    }
    return Response.json({message:'Tile does not exist'}, {status:404});
  });
  // The exact DEM tile corner requires four distinct tiles for the normal halo.
  const patch = loadMapboxPatch({
    cells:[cellId(19, 16*18000, 16*15000)], subdivisions:32, token:'pk.fixture',
    allowPreview:true, signal:controller.signal, focus, onFirstRelief,
    onProgress:finished => { if (finished === 3) onSiblings(); },
    onHttpAttempt:() => { charged++; },
  });
  return {controller, calls, patch, siblings, slowCalls:() => calls.get(slowTile), charged:() => charged};
}

const turn = () => new Promise(resolve => setImmediate(resolve));

test('one stalled relief tile retries without downloading successful siblings again', async t => {
  const previews = [];
  const f = fixture(t, {onFirstRelief:preview => previews.push(preview)});
  await f.siblings;
  assert.equal(f.charged(), 5);
  assert.equal(previews.length, 1);
  const first = previews[0];
  assert.equal(first.evidence.length, 1);
  assert.equal(first.evidence[0].layer, 'elevation');
  assert.notEqual(first.evidence[0].tile, '15/17999/14999');
  assert.equal(first.elevationZoom, 15);
  assert.deepEqual(first.attributions, ['Mapbox fixture']);
  const id = cellId(...first.evidence[0].tile.split('/').map(Number));
  assert.equal(first.source.heightAt(new MercatorCellScheme().getCenter(id)), 0);
  t.mock.timers.tick(12000);
  await turn();
  t.mock.timers.tick(499);
  assert.equal(f.slowCalls(), 1);
  t.mock.timers.tick(1);
  const patch = await f.patch;
  assert.equal(patch.requestCount, 6);
  assert.equal(patch.evidence.length, 4);
  assert.equal(previews.length, 1);
  assert.equal(f.charged(), 6);
  assert.equal(f.slowCalls(), 2);
  assert.deepEqual([...f.calls.values()].sort(), [1,1,1,1,2]);
});

test('starts with the DEM tile containing the player without adding requests', async t => {
  const focus = cellId(19, 16*18000, 16*15000);
  const f = fixture(t, {focus});
  await f.siblings;
  assert.deepEqual([...f.calls.keys()].slice(0,2), [
    '/v4/mapbox.terrain-rgb.json', '/v4/mapbox.terrain-rgb/15/18000/15000.pngraw',
  ]);
  assert.equal(f.charged(), 5);
  f.controller.abort();
  await assert.rejects(f.patch, {name:'AbortError'});
});

test('cancelling the patch during the retry delay prevents another billed request', async t => {
  const f = fixture(t);
  await f.siblings;
  t.mock.timers.tick(12000);
  await turn();
  f.controller.abort();
  await assert.rejects(f.patch, {name:'AbortError'});
  t.mock.timers.tick(12000);
  assert.equal(f.charged(), 5);
});

test('a second timeout rejects the patch within the existing attempt limit', async t => {
  const f = fixture(t, {alwaysSlow:true});
  await f.siblings;
  t.mock.timers.tick(12000);
  await turn();
  t.mock.timers.tick(500);
  await turn();
  assert.equal(f.slowCalls(), 2);
  const failed = assert.rejects(f.patch, /PROVIDER_TIMEOUT/);
  t.mock.timers.tick(12000);
  await failed;
  assert.equal(f.charged(), 6);
});

test('adjacent patches reuse the exact decoded DEM and rebuild it when the response changes',async t=>{
  let version=1;
  const fetch=t.mock.method(globalThis,'fetch',async url=>url.includes('.json?')
    ? Response.json({attribution:'Mapbox fixture'})
    : Response.json({message:'Tile does not exist',version},{status:404}));
  const byteCache=new WeightedLru(1024*1024,16),elevationCache=new WeightedLru(4*1024*1024,8);
  const options={subdivisions:32,token:'pk.fixture',allowPreview:true,signal:new AbortController().signal,
    layers:'terrain',byteCache,elevationCache};
  const firstCell=cellId(19,16*18000+5,16*15000+5),nextCell=cellId(19,firstCell.x+1,firstCell.y);
  const first=await loadMapboxPatch({...options,cells:[firstCell]});
  const initial=elevationCache.peek(first.evidence[0].tile);
  assert.ok(initial);
  const warm=await loadMapboxPatch({...options,cells:[nextCell]});
  assert.equal(fetch.mock.callCount(),2);
  assert.equal(warm.requestCount,0);
  assert.equal(warm.snapshotId,first.snapshotId);
  assert.strictEqual(elevationCache.peek(warm.evidence[0].tile),initial);
  assert.equal(warm.source.heightAt(new MercatorCellScheme().getCenter(nextCell)),0);

  byteCache.clear();
  version++;
  const fresh=await loadMapboxPatch({...options,cells:[nextCell]});
  assert.notEqual(fresh.snapshotId,first.snapshotId);
  assert.notStrictEqual(elevationCache.peek(fresh.evidence[0].tile),initial);
});

test('the south approach requests the Mataf reference tile and grades to the same level',()=>{
  const site=MAKKAH_HARAM_SITE;
  const position=(x,z)=>{
    const {longitudeRad,latitudeRad}=unprojectMercator(siteMercator(site,x,z));
    return geodeticRadians(longitudeRad,latitudeRad,0);
  };
  const id=new MercatorCellScheme().getCellAt(position(-35,191),19);
  const base=planRasterTiles([id],15,256,32,1), planned=planMapboxElevationTiles([id],15,32);
  assert.equal(planned.length,base.length+1);
  const raw={id:'fixture-makkah',heightAt({longitudeRad,latitudeRad}){
    return 300+(projectMercator(longitudeRad,latitudeRad).v-site.v)*site.mz*.06;
  }};
  const grade=makkahGroundSource(raw);
  assert.ok(Math.abs(grade.heightAt(position(-35,191))-300)<1e-6);
  assert.ok(Math.abs(grade.heightAt(position(0,0))-300)<1e-6);
  const transition=position(-35,220);
  assert.ok(grade.heightAt(transition)>300&&grade.heightAt(transition)<raw.heightAt(transition));
  assert.equal(grade.heightAt(position(-35,250)),raw.heightAt(position(-35,250)));
});
