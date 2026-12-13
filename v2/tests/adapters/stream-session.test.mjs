import assert from 'node:assert/strict';
import test from 'node:test';
import { HydroSource } from '../../demo/hydro/source.mjs';
import { hydroSourceHorizon } from '../../demo/hydro/region-address.mjs';
import { planMapboxElevationTiles } from '../../demo/providers/mapbox-raster.mjs';
import { planRoadTiles } from '../../demo/roads/road-source.mjs';
import { georgeVApproachHeading } from '../../demo/regional/sites/orleans/george-v.mjs';
import { prepareRealPatch } from '../../demo/streaming/real-patch.mjs';
import { streamingRenderer, warmUniforms } from '../../demo/render/stream-renderer.mjs';
import { StreamSession } from '../../demo/streaming/stream-session.mjs';
import { StreamWorkerPool } from '../../demo/streaming/worker-pool.mjs';
import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { MercatorCellScheme, cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { degrees, meters } from '../../src/geo/units.ts';
import { canonicalizeEnvironmentTile } from '../../src/generation/environment/kernel.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { CellScheduler } from '../../src/streaming/scheduler.ts';
import { streamCellKey } from '../../src/streaming/selection.ts';
import { cellWindow, selectSlidingWindow } from '../../src/streaming/sliding-window.ts';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';

const scheme = new MercatorCellScheme();
const level = 19;
const spawn = cellId(level, 265566, 182383);
const moved = cellId(level, spawn.x + 1, spawn.y + 1);
const position = id => geodeticToEcef(scheme.getCenter(id));
const still = [0, 0, 0];
const initial = selectSlidingWindow(position(spawn), still, level, 5);
const next = selectSlidingWindow(position(moved), still, level, 5);
const inner = new Set(cellWindow(moved).map(streamCellKey));
const missing = next.wanted.find(({key}) => !initial.activeKeys.has(key) && !inner.has(key));

function fixture(source = 'mapbox', {from = initial, to = next, unavailable = missing.key,
  ecefPosition = position(moved)} = {}) {
  // Simulate committed packets and record the actual session's render and physics swaps.
  const published = {visible: from.activeKeys, colliders: from.activeKeys};
  const loaded = new Map([...from.wanted, ...to.wanted]
    .filter(({key}) => key !== unavailable).map(({key, id}) => [key, {packet: {id}}]));
  const scheduler = new CellScheduler();
  for (const interest of [...from.wanted, ...to.wanted.filter(({key}) => !from.activeKeys.has(key))]) {
    if (loaded.has(interest.key)) scheduler.seed(interest);
  }
  const reconcile = plan => scheduler.reconcile({...plan, retained: new Set(loaded.keys())}, new Set());
  reconcile(to);
  const {ticket} = scheduler.next(0);
  assert.equal(ticket.key, unavailable);
  const state = {ecefPosition, velocityEcefMetersPerSecond: still};
  const session = Object.assign(Object.create(StreamSession.prototype), {
    view: {setVisibleCells(ids) { published.visible = new Set(ids.map(streamCellKey)); }},
    player: {player: {state}, physics: {setActiveCells(ids) { published.colliders = new Set(ids.map(streamCellKey)); }}, report() {}},
    config: {source, level}, scheduler, loaded, controllers: new Map(), pool: {available: 0},
    shown: from.activeKeys, supported: from.activeKeys, pinned: new Set(), seen: new Set(from.activeKeys),
    active: true, sliding: true, windowSide: 5, plan: to, velocity: still, now: 0, nextSelection: Infinity,
    epoch: 1, mapRevision: 1, disposed: false,
    lastReport: 0, maxSwitchMs: 0, windowSwitches: 0,
    buttons() {}, report() {}, trimRecycled() {}, updateImagery() {},
  });
  return {session, scheduler, loaded, published, reconcile, state, ticket};
}

function tick(session) {
  const previous = globalThis.document;
  globalThis.document = {hidden: false};
  try { session.update(.016); }
  finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}

test('entering a stopped car immediately queues only its first band without changing the 25-cell view',()=>{
  const {session,state,published}=fixture('mapbox',{from:initial,to:initial,unavailable:initial.centerKey, ecefPosition:position(spawn)});
  session.config={...session.config,completeVisuals:true};
  session.plan=initial;session.loaded.set(initial.centerKey,{packet:{id:spawn}});
  session.scheduler=new CellScheduler();
  for(const interest of initial.wanted)session.scheduler.seed(interest);
  session.visualReadiness=()=>null;
  state.headingRad=0;
  session.player.player.frame=createGeoAnchor(scheme.getCenter(spawn));
  assert.equal(session.select(state.ecefPosition).prefetchKeys.size,0);
  let forecastSpeed=0;
  session.player.driving={active:{},forecastSpeed:()=>forecastSpeed};
  tick(session);
  const band=dy=>new Set(cellWindow(spawn,0,dy,5).map(streamCellKey).filter(key=>!initial.activeKeys.has(key)));
  const first=session.plan.prefetchKeys;
  assert.deepEqual(first,band(-1));
  assert.equal(session.scheduler.snapshot().states.QUEUED,5);
  assert.deepEqual(published.visible,initial.activeKeys);
  assert.deepEqual(published.colliders,initial.activeKeys);
  forecastSpeed=18;
  const accelerating=session.select(state.ecefPosition);
  assert.equal(accelerating.prefetchKeys.size,10);
  assert.ok([...first].every(key=>accelerating.prefetchKeys.has(key)));
  forecastSpeed=-4;
  const reversing=session.select(state.ecefPosition);
  assert.deepEqual(reversing.prefetchKeys,band(1));
  assert.deepEqual(reversing.activeKeys,initial.activeKeys);
  assert.ok(reversing.wanted.filter(cell=>reversing.prefetchKeys.has(cell.key)).every(cell=>!cell.visible&&!cell.physics));
});

test('George-V primes the incoming band after the playable core and before the outer startup cells',()=>{
  const at=(lon,lat)=>geodeticDegrees(degrees(lon),degrees(lat),meters(100));
  const south=at(1.904539,47.894889),north=at(1.904266,47.898145);
  assert.ok(Math.abs(georgeVApproachHeading(south,0))<.1);
  assert.ok(Math.abs(georgeVApproachHeading(north,Math.PI)-Math.PI)<.1);
  assert.equal(georgeVApproachHeading(south,Math.PI),undefined);
  assert.equal(georgeVApproachHeading(at(1.907244,47.899974),0),undefined);

  const {session}=fixture();
  session.config={...session.config,hydro:true,completeVisuals:true};
  session.player.player={state:{headingRad:0},frame:createGeoAnchor(south)};
  session.approachHeading=georgeVApproachHeading;
  const plan=session.select(geodeticToEcef(south));
  assert.equal(plan.activeKeys.size,25);
  assert.equal(plan.prefetchKeys.size,5);
  assert.equal(plan.primeApproach,true);
  session.plan=plan;
  session.preparingView=()=>true;
  session.shown=new Set([plan.centerKey]);
  session.scheduler=new CellScheduler();
  const core=plan.wanted.filter(cell=>cell.priority<=1),lastCore=core.at(-1);
  for(const interest of core.slice(0,-1))session.scheduler.seed(interest);
  session.scheduler.reconcile(plan,new Set());
  const collision=session.nextTerrainJob();
  assert.equal(collision.ticket.key,lastCore.key);
  session.scheduler.complete(collision.ticket,{},1);
  const outgoing=session.nextTerrainJob();
  assert.ok(plan.prefetchKeys.has(outgoing.ticket.key));
  assert.equal(session.shown.size,1);
});

test('the 9×9 horizon ranks the projected direction and wraps only longitude', () => {
  const center=cellId(level,16,16),east=cellId(level,20,15),west=cellId(level,12,16);
  assert.deepEqual(hydroSourceHorizon(center,[east,west]).map(r=>r.key),['16/2/2','16/2/1','16/1/2','16/1/1']);
  assert.deepEqual(hydroSourceHorizon(center,[west,east]).map(r=>r.key),['16/2/2','16/1/2','16/2/1','16/1/1']);
  const edge=cellId(level,0,0);
  assert.deepEqual(new Set(hydroSourceHorizon(edge,[]).map(r=>r.key)),new Set(['16/0/0','16/65535/0','16/0/1','16/65535/1']));
});

test('source prefetch yields to playable work and refunds unspent Mapbox requests',async()=>{
  const {session}=fixture();
  session.config={...session.config,hydro:true,subdivisions:32};
  session.sourceHorizon=hydroSourceHorizon(spawn,[]);session.sourcePrefetchSerial=0;
  session.sourceReady=new Set();session.sourceRetry=new Map();
  session.sourceStats={started:0,completed:0,interrupted:0,failed:0,requests:0,ms:0};
  session.httpCharged=session.httpActual=4;
  session.scheduler={hasQueuedWork:true};
  let signal;
  session.pool={available:1,run(ticket,job,abortSignal){
    assert.ok(ticket.revision<0);assert.equal(job.id.level,16);assert.equal(job.layer,'source-prefetch');
    signal=abortSignal;
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('ABORTED'),{attempts:2}))));
  }};
  session.prefetchSources();assert.equal(signal,undefined);
  session.scheduler.hasQueuedWork=false;
  session.pool.sceneryPending=true;
  session.prefetchSources();assert.equal(signal,undefined);
  session.pool.sceneryPending=false;
  session.prefetchSources();assert.equal(session.httpCharged,20);
  session.scheduler.hasQueuedWork=true;
  session.prefetchSources();assert.equal(signal.aborted,true);
  await new Promise(setImmediate);
  assert.equal(session.httpCharged,6);assert.equal(session.httpActual,6);
  assert.equal(session.sourceStats.interrupted,1);assert.equal(session.sourceStats.requests,2);
  assert.equal(session.sourcePrefetchFlight,null);
});

test('hydro batches the active startup window by sector and keeps collision priority during play', () => {
  const interest=(x,y,priority)=> {
    const id=cellId(level,x,y);
    return {id,key:streamCellKey(id),priority,distanceMeters:priority,
      visible:priority<4,physics:priority<4};
  };
  const inner=interest(264921,182471,1),outer=interest(264923,182474,2);
  const upcoming=interest(264921,182475,4);
  const wanted=[inner,outer,upcoming],activeKeys=new Set([inner.key,outer.key]);
  function session(active,waiting=true){
    const scheduler=new CellScheduler(),plan={wanted,activeKeys,retained:new Set(wanted.map(cell=>cell.key))};
    scheduler.reconcile(plan,new Set());
    return Object.assign(Object.create(StreamSession.prototype),{
      config:{hydro:true,completeVisuals:true},scheduler,plan,player:{active},waiting,
      sliding:true,warmHydroRegion:'16/33115/22809',now:0,
    });
  }
  const startup=session(false);
  let preparing=true;
  startup.preparingView=()=>preparing;
  for(const key of [outer.key,inner.key]){
    const {ticket}=startup.nextTerrainJob();
    assert.equal(ticket.key,key);
    assert.equal(startup.scheduler.complete(ticket,{},1),true);
    startup.scheduler.installed(ticket);
  }
  startup.waiting=false;
  assert.equal(startup.nextTerrainJob(),null);
  preparing=false;
  assert.equal(startup.nextTerrainJob().ticket.key,upcoming.key);
  assert.equal(session(true).nextTerrainJob().ticket.key,inner.key);
  assert.equal(session(false,false).nextTerrainJob().ticket.key,inner.key);
});

test('a terminal outer-cell failure keeps the rest of the window playable and can recover', () => {
  const {session, scheduler, loaded, published, reconcile, ticket} = fixture();
  scheduler.fail(ticket, 'HYDRO_COHORT_CONTRACT', 0, false);
  tick(session);
  assert.equal(session.active, true);
  assert.equal(session.waiting, true);
  assert.deepEqual(published.visible, new Set([...next.activeKeys].filter(key => key !== missing.key)));
  assert.deepEqual(published.colliders, published.visible);

  // Revisiting this location can produce a new result for the formerly failed tile.
  reconcile(initial);
  reconcile(next);
  const retry = scheduler.next(0);
  assert.equal(retry.ticket.key, missing.key);
  const bundle = {packet: {id: missing.id}};
  assert.equal(scheduler.complete(retry.ticket, bundle, 1), true);
  scheduler.installed(retry.ticket);
  loaded.set(missing.key, bundle);

  tick(session);
  assert.equal(session.waiting, false);
  assert.deepEqual(published.visible, next.activeKeys);
  assert.deepEqual(published.colliders, next.activeKeys);
});

test('a complete starting 3×3 is playable while the outer 5×5 is prepared', () => {
  const {session,published,loaded,scheduler,ticket}=fixture('synthetic');
  session.config.completeVisuals=true;
  session.shown=session.supported=new Set([next.centerKey]);
  const delayed=[...inner].find(key=>key!==next.centerKey);
  session.visualReadiness=key=>key===delayed?'nearby-details':null;
  tick(session);
  assert.equal(session.shown.size,1);
  session.visualReadiness=()=>null;
  tick(session);
  assert.deepEqual(published.visible,inner);
  assert.deepEqual(published.colliders,inner);
  assert.deepEqual(session.playableWindow(),inner);
  assert.equal(session.waiting,true);
  const bundle={packet:{id:missing.id}};
  assert.equal(scheduler.complete(ticket,bundle,1),true);
  scheduler.installed(ticket);
  loaded.set(missing.key,bundle);
  tick(session);
  assert.deepEqual(published.visible,next.activeKeys);
  assert.deepEqual(session.playableWindow(),next.activeKeys);
  assert.equal(session.waiting,false);
});

test('a late outer cell keeps the old full window until the next one can swap once', () => {
  const {session, scheduler, loaded, published, ticket} = fixture();
  tick(session);
  assert.equal(session.waiting, true);
  assert.equal(session.windowSwitches, 0);
  assert.deepEqual(published.visible, initial.activeKeys);
  assert.deepEqual(published.colliders, published.visible);

  const bundle = {packet: {id: missing.id}};
  assert.equal(scheduler.complete(ticket, bundle, 1), true);
  scheduler.installed(ticket);
  loaded.set(missing.key, bundle);
  tick(session);
  assert.equal(session.waiting, false);
  assert.equal(session.windowSwitches, 1);
  assert.deepEqual(published.visible, next.activeKeys);
  assert.deepEqual(published.colliders, published.visible);
});

test('geometry pressure can retire an outgoing cell and publish the next playable core', () => {
  const {session,published}=fixture('synthetic');
  session.config.completeVisuals=true;
  const outgoing=[...initial.activeKeys].find(key=>!next.activeKeys.has(key));
  assert.equal(session.releaseOuterCell(next.centerKey),false);
  assert.equal(session.releaseOuterCell(outgoing),true);
  assert.deepEqual(published.visible,new Set([...initial.activeKeys].filter(key=>key!==outgoing)));
  assert.deepEqual(published.colliders,published.visible);
  session.visualReadiness=key=>inner.has(key)?null:'nearby-details';
  tick(session);
  assert.deepEqual(published.visible,inner);
  assert.deepEqual(published.colliders,inner);
});

test('gameplay keeps the previous street visible until entering cells have finished their scenery', () => {
  const {session, scheduler, loaded, published, ticket} = fixture('synthetic');
  session.config.completeVisuals = true;
  const prepared = new Set(initial.activeKeys);
  session.visualReadiness = key => prepared.has(key) ? null : 'nearby-details';
  const bundle = {packet: {id: missing.id}};
  assert.equal(scheduler.complete(ticket, bundle, 1), true);
  scheduler.installed(ticket);
  loaded.set(missing.key, bundle);

  tick(session);
  assert.equal(session.waiting, true);
  assert.equal(session.presentationBlock.reason, 'nearby-details');
  assert.equal(session.windowSwitches, 0);
  assert.deepEqual(published.visible, initial.activeKeys);
  assert.deepEqual(published.colliders, initial.activeKeys);

  for (const key of next.activeKeys) prepared.add(key);
  tick(session);
  assert.equal(session.waiting, false);
  assert.equal(session.presentationBlock, null);
  assert.equal(session.windowSwitches, 1);
  assert.deepEqual(published.visible, next.activeKeys);
  assert.deepEqual(published.colliders, next.activeKeys);
});

test('a predictive window keeps 25 visible cells while the outer building colliders prepare',()=>{
  const {session,published,loaded,scheduler,ticket}=fixture();
  session.config.completeVisuals=true;
  const prepared=new Set(inner);
  session.visualReadiness=(key,_,includeDetails=true)=>includeDetails&&!prepared.has(key)?'nearby-details':null;
  tick(session);
  assert.deepEqual(published.visible,initial.activeKeys);
  assert.equal(session.waiting,true);
  const bundle={packet:{id:missing.id}};
  assert.ok(scheduler.complete(ticket,bundle,1));
  scheduler.installed(ticket);
  loaded.set(missing.key,bundle);
  tick(session);
  assert.deepEqual(published.visible,next.activeKeys);
  assert.deepEqual(published.colliders,inner);
  assert.equal(session.waiting,false);
  prepared.add(missing.key);
  tick(session);
  assert.deepEqual(published.colliders,new Set([...inner,missing.key]));
  assert.equal(session.releaseOuterCell(missing.key),true);
  assert.deepEqual(published.visible,next.activeKeys);
  assert.deepEqual(published.colliders,inner);
});

test('ready colliders in the current view are enabled even when a different nearby cell is delayed',()=>{
  const {session,published}=fixture();
  session.config.completeVisuals=true;
  const [delayed,ready]=[...inner].filter(key=>initial.activeKeys.has(key)&&key!==next.centerKey);
  session.supported=published.colliders=new Set([...initial.activeKeys].filter(key=>key!==delayed&&key!==ready));
  session.visualReadiness=key=>key===delayed?'nearby-details':null;
  tick(session);
  assert.equal(session.waiting,true);
  assert.equal(session.presentationBlock.key,delayed);
  assert.deepEqual(published.visible,initial.activeKeys);
  assert.equal(published.colliders.has(delayed),false);
  assert.equal(published.colliders.has(ready),true);
});

test('street haze can use the visible ground edge until the new window is presented',()=>{
  const {session}=fixture();
  session.config.completeVisuals=true;
  const retainedRange=session.visibleGroundRange(position(moved));
  assert.ok(retainedRange>70&&retainedRange<85,retainedRange);
  session.shown=next.activeKeys;
  session.supported=inner;
  assert.ok(Math.abs(session.visibleGroundRange(position(moved))-retainedRange)<.001);
  session.supported=next.activeKeys;
  assert.equal(session.visibleGroundRange(position(moved)),Infinity);
});

test('the window follows the route towards the Haram when an off-route cell is unavailable', () => {
  const eastLon = 39.83715064316549;
  const routePosition = lon => geodeticToEcef(geodeticDegrees(degrees(lon), degrees(21.422569699953582), meters(0)));
  const from = selectSlidingWindow(routePosition(eastLon), still, level, 5);
  const west = routePosition(eastLon - .0001);
  const to = selectSlidingWindow(west, still, level, 5);
  const keyAt = (x, y = 230191) => streamCellKey(cellId(level, x, y));
  const hole = keyAt(320158, 230190);
  assert.equal(from.centerKey, keyAt(320161));
  assert.equal(to.centerKey, keyAt(320160));
  const {session, scheduler, loaded, state, published, ticket} = fixture('mapbox', {from, to, unavailable: hole, ecefPosition: west});
  scheduler.fail(ticket, 'HYDRO_CLEARANCE_LIMIT', 0, false);
  tick(session);
  assert.equal(published.visible.size, 24);
  assert.ok(published.colliders.has(keyAt(320158)));

  for (const [lon, centerKey] of [[eastLon - .0008, keyAt(320159)], [eastLon - .0015, keyAt(320158)]]) {
    state.ecefPosition = routePosition(lon);
    session.nextSelection = 0;
    tick(session);
    assert.equal(session.plan.centerKey, centerKey);
    assert.equal(scheduler.terminalFailure(session.plan.activeKeys), 'HYDRO_CLEARANCE_LIMIT');
    assert.ok(published.visible.has(centerKey));
    assert.equal(published.colliders.has(hole), false);
    assert.deepEqual(published.colliders, published.visible);
    assert.ok([...published.visible].every(key => session.plan.activeKeys.has(key) && loaded.has(key)));

    let job;
    while ((job = scheduler.next(session.now))) {
      const bundle = {packet: {id: job.interest.id}};
      assert.equal(scheduler.complete(job.ticket, bundle, 1), true);
      scheduler.installed(job.ticket);
      loaded.set(job.ticket.key, bundle);
    }
    tick(session);
    assert.equal(published.visible.size, 24);
  }
});

for (const [source, aborted] of [['mapbox', false], ['synthetic', true]]) {
  test(`leaving the wanted window ${aborted ? 'cancels' : 'lets finish'} a ${source} terrain job`, () => {
    const {session, scheduler, state, ticket} = fixture(source);
    const controller = new AbortController();
    session.controllers.set(ticket.revision, controller);
    state.ecefPosition = position(spawn);
    session.nextSelection = 0;

    tick(session);
    assert.equal(session.plan.centerKey, initial.centerKey);
    assert.equal(scheduler.snapshot().states.GENERATING, 0);
    assert.equal(controller.signal.aborted, aborted);
    assert.equal(scheduler.complete(ticket, {}, 1), false, 'the stale result cannot be installed');
  });
}

test('an exhausted HTTP budget still lets the worker try cached terrain without stopping the stream', async () => {
  const {session, scheduler, ticket} = fixture();
  const calls = [];
  session.config = {...session.config, hydro: true, subdivisions: 32};
  session.httpCharged = session.httpActual = 256;
  session.cache = {take() { return undefined; }};
  session.pool = {run(_ticket, job) {
    calls.push(job.httpGrant);
    return Promise.reject(Object.assign(new Error('STREAM_HTTP_BUDGET'), {attempts: 0}));
  }};
  session.stop = () => { session.active = false; };

  session.dispatch({ticket, interest: missing});
  await new Promise(setImmediate);

  assert.deepEqual(calls, [0]);
  assert.equal(session.httpCharged, 256);
  assert.equal(session.httpActual, 256);
  assert.equal(session.active, true);
  assert.deepEqual(scheduler.snapshot().errors, ['STREAM_HTTP_BUDGET']);
});

test('authorizing a new Mapbox batch resumes the same travel window and keeps the player in place', async () => {
  const {session, scheduler, loaded, state, published, ticket} = fixture();
  session.config={...session.config,allowPreview:true,subdivisions:32};
  session.httpCharged=session.httpActual=256;
  session.workerCompleted=session.workerBuildMs=session.peakQueuedBytes=0;
  scheduler.fail(ticket,'STREAM_HTTP_BUDGET',0,false);
  session.imageryError='STREAM_HTTP_BUDGET';
  session.imageBudgetKey=missing.key;
  session.imageFailures=new Set([missing.key,'other-image-error']);
  const previousFrame=state.ecefPosition,oldPackets=new Map(loaded);
  assert.equal(session.continueMapbox(),true);
  assert.equal(session.requestLimit,512);
  assert.equal(session.httpCharged,256);
  assert.equal(session.continueMapbox(),false);
  assert.equal(session.epoch,1);
  assert.equal(session.mapRevision,1);
  assert.equal(state.ecefPosition,previousFrame);
  assert.equal(session.imageryError,null);
  assert.deepEqual([...session.imageFailures],['other-image-error']);
  assert.deepEqual(loaded,oldPackets);

  const retry=scheduler.next(0);
  assert.equal(retry.ticket.key,missing.key);
  assert.notEqual(retry.ticket.revision,ticket.revision);
  session.cache={take() { return undefined; }};
  session.pool.run=(_ticket,job)=>{
    assert.ok(job.httpGrant>0&&job.httpGrant<=128);
    const sampler=new TerrainSampler(mapboxElevation(28),undefined,{allowUnresolvedDatumPreview:true});
    const packet=buildTerrainCell(job.id,sampler,job.subdivisions);
    const collider=new TriangleIndex(packet.positions,packet.indices).snapshot();
    return Promise.resolve({attempts:1,bundle:{packet,collider}});
  };
  session.dispatch(retry);
  await new Promise(setImmediate);
  assert.equal(session.httpCharged,257);
  assert.equal(session.httpActual,257);
  assert.deepEqual(scheduler.snapshot().errors,[]);
  assert.equal(session.continueMapbox(),false);
  const ready=scheduler.ready();
  assert.equal(ready.ticket.key,missing.key);
  loaded.set(missing.key,ready.value);
  scheduler.installed(ready.ticket);
  tick(session);
  assert.deepEqual(published.visible,next.activeKeys);
  assert.deepEqual(published.colliders,next.activeKeys);
  assert.equal(state.ecefPosition,previousFrame);
});

test('a streamed hydro clearance failure requests recovery only for a cell still in the active window', async () => {
  for (const movedAway of [false, true]) {
    const {session, reconcile, ticket} = fixture();
    assert.equal(session.plan.activeKeys.has(ticket.key), true);
    session.config = {...session.config, hydro:true, subdivisions:32};
    session.httpCharged = session.httpActual = 20;
    session.cache = {take() { return undefined; }};
    let rejectWorker;
    session.pool = {run:() => new Promise((_, reject) => { rejectWorker = reject; })};
    const recovery = [];
    session.onHydroClearance = (charged,limit) => recovery.push([charged,session.httpActual,limit]);

    session.dispatch({ticket, interest:missing});
    assert.equal(session.httpCharged, 148);
    if (movedAway) {
      session.plan = initial;
      reconcile(initial);
    }
    rejectWorker(Object.assign(new Error('HYDRO_CLEARANCE_LIMIT'), {attempts:7}));
    await new Promise(setImmediate);

    assert.equal(session.httpCharged, 27);
    assert.equal(session.httpActual, 27);
    assert.deepEqual(recovery, movedAway ? [] : [[27,27,256]]);
  }
});

test('the terrain worker preserves safe provider errors and identifies an unexpected result-transfer failure', async t => {
  const previous = globalThis.self;
  const messages = [];
  const scope = {postMessage(message, transfer) {
    if (message.kind === 'result') throw new DOMException('Private transfer details', 'DataCloneError');
    messages.push(structuredClone(message, {transfer}));
  }};
  globalThis.self = scope;
  t.after(() => {
    if (previous === undefined) delete globalThis.self;
    else globalThis.self = previous;
  });
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('Private request details'); });
  await import('../../demo/streaming/terrain.worker.mjs');
  const task = {id:spawn,source:'mapbox',token:'pk.fixture',profile:'flat',subdivisions:32,
    allowPreview:true,layer:'terrain',httpGrant:1,persistent:false};
  const ticket = {key:streamCellKey(spawn),revision:1};
  await scope.onmessage({data:{kind:'build',ticket,job:task}});
  assert.deepEqual(messages.pop(), {kind:'error',ticket,code:'PROVIDER_NETWORK_OR_CORS_ERROR',attempts:1});

  const nextTicket = {...ticket,revision:2};
  await scope.onmessage({data:{kind:'build',ticket:nextTicket,job:{...task,source:'synthetic'}}});
  assert.deepEqual(messages, [{kind:'error',ticket:nextTicket,code:'STREAM_RESULT_TRANSFER_ERROR',attempts:0}]);
});

test('the terrain worker prefetches vectors and relief without publishing geometry',async t=>{
  const previous=globalThis.self,messages=[];
  const scope={postMessage(message){messages.push(message);}};
  globalThis.self=scope;
  t.after(()=>{
    if(previous===undefined)delete globalThis.self;
    else globalThis.self=previous;
  });
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.includes('.json?'))return Response.json({maxzoom:16,scheme:'xyz',vector_layers:[{id:'road'}],attribution:'fixture'});
    if(url.includes('.vector.pbf?'))return new Response(new Uint8Array([0]));
    return Response.json({message:'Tile does not exist'},{status:404});
  });
  await import('../../demo/streaming/terrain.worker.mjs?source-prefetch');
  const {id,key}=hydroSourceHorizon(spawn,[])[0];
  const context=planRoadTiles([id],16).map(tile=>cellId(tile.z,tile.x,tile.y));
  const count=1+context.length+planMapboxElevationTiles(context,15,32).length;
  const job={id,source:'mapbox',hydro:true,token:'pk.fixture',profile:'flat',subdivisions:32,
    allowPreview:true,layer:'source-prefetch',httpGrant:32};
  for(const [revision,attempts] of [[-1,count],[-2,0]]){
    const ticket={key,revision};
    await scope.onmessage({data:{kind:'build',ticket,job:{...job,httpGrant:revision===-1?32:0}}});
    const message=messages.shift();
    assert.equal(message.kind,'result');assert.deepEqual(message.ticket,ticket);
    assert.equal(message.attempts,attempts);assert.ok(message.sourceCacheBytes>0);
    assert.equal(message.bundle,undefined);
  }
  assert.deepEqual(messages,[]);
});

test('scenery can arrive after terrain and while another ticket owns the same slot', async () => {
  const worker = {postMessage() {}, terminate() {}};
  const pool = new StreamWorkerPool(1, () => worker);
  const first = {key:streamCellKey(spawn),revision:1}, second = {key:streamCellKey(moved),revision:2};
  const seen = [], signal = new AbortController().signal;
  const send = data => worker.onmessage({data});
  try {
    assert.equal(pool.sceneryPending, false);
    const terrain = pool.run(first, {}, signal, preview => seen.push(preview));
    send({kind:'result',ticket:first,sceneryPending:true});
    assert.equal((await terrain).ticket, first);
    assert.equal(pool.available, 1);
    assert.equal(pool.sceneryPending, true);

    const next = pool.run(second, {}, signal, () => assert.fail('misrouted preview'));
    const firstSlice = {kind:'scenery',ticket:first,scenery:[{sector:1}],tiles:[],sceneryDone:false};
    const lastSlice = {kind:'scenery',ticket:first,scenery:[{sector:2}],tiles:[],sceneryDone:true};
    send(firstSlice);
    send({kind:'result',ticket:second});
    assert.equal((await next).ticket, second);
    assert.equal(pool.sceneryPending, true);
    send(lastSlice);
    send(lastSlice);
    assert.deepEqual(seen, [firstSlice,lastSlice]);
    assert.equal(pool.lateResults, 0);
    assert.equal(pool.sceneryPending, false);
  } finally { pool.dispose(); }
});

const patchConfig = {source:'mapbox', profile:'flat', level, subdivisions:32, allowPreview:true,
  token:'pk.fixture', engineering:false, hydro:true, reliefPreview:true};

function patchWorkers(t, build) {
  const workers = [];
  const globals = {Worker:globalThis.Worker, requestAnimationFrame:globalThis.requestAnimationFrame};
  globalThis.Worker = class {
    constructor() {
      this.jobs = [];
      this.terminated = false;
      workers.push(this);
    }
    postMessage({kind, ticket, job}) {
      if (kind !== 'build') return;
      this.jobs.push({ticket, job});
      Promise.resolve().then(() => build(job)).then(
        result => this.onmessage({data:{ticket, ...result}}),
        error => this.onmessage({data:{ticket, kind:'error', code:error.message, attempts:0}}),
      );
    }
    terminate() { this.terminated = true; }
  };
  globalThis.requestAnimationFrame = setImmediate;
  t.after(() => {
    for (const [key, value] of Object.entries(globals)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  return workers;
}

function mapboxElevation(height) {
  return {id:'mapbox.terrain-rgb/fixture', verticalReference:'UNRESOLVED_DATUM_PREVIEW',
    provenance:'estimated', heightAt:() => height,
    heightBounds:() => ({minimumMeters:height, maximumMeters:height})};
}

function dryHydroFixture(elevation) {
  const region = cellId(16, Math.floor(spawn.x / 8), Math.floor(spawn.y / 8));
  const tiles = planRoadTiles([region], region.level).map(id => {
    const tile = {...id, extent:4096, providerId:'fixture', version:'1', digest:'a'.repeat(64), features:[]};
    return {...tile, environment:canonicalizeEnvironmentTile({...tile, layers:[]})};
  });
  return new HydroSource(new WeightedLru(1024, 2), {
    roads:{load:async () => ({sourceZoom:region.level, tiles, attribution:'fixture'})},
    raster:async () => ({source:elevation, evidence:[{layer:'elevation', tile:'15/16597/11398', sha256:'b'.repeat(64)}], attributions:[]}),
  });
}

test('new terrain work supersedes pending scenery before it reads the provider caches', async t => {
  const previous = globalThis.self;
  const messages = [], reads = [];
  const scope = {postMessage(message) { messages.push(message); }};
  globalThis.self = scope;
  t.after(() => {
    if (previous === undefined) delete globalThis.self;
    else globalThis.self = previous;
  });
  const fixture = dryHydroFixture(mapboxElevation(16));
  t.mock.method(HydroSource.prototype, 'build', fixture.build.bind(fixture));
  t.mock.method(HydroSource.prototype, 'sceneryContext', ({id}) => { reads.push(id); return null; });
  t.mock.timers.enable({apis:['setTimeout']});
  await import('../../demo/streaming/terrain.worker.mjs?scenery-idle');
  const neighbor = cellId(level, spawn.x + 1, spawn.y);
  const build = (id, revision) => scope.onmessage({data:{kind:'build',ticket:{key:streamCellKey(id),revision},
    job:{...patchConfig,id,visuals:true,httpGrant:0}}});
  const resultsAndScenery = () => messages.filter(({kind}) => kind!=='relief');

  await build(spawn,1);
  assert.deepEqual(resultsAndScenery().map(({kind,sceneryPending}) => [kind,sceneryPending]), [['result',true]]);
  t.mock.timers.tick(20);
  const pending = build(neighbor,2);
  t.mock.timers.tick(200);
  assert.deepEqual(reads, []);

  await pending;
  assert.deepEqual(resultsAndScenery().map(({kind}) => kind), ['result','result']);
  t.mock.timers.tick(200);
  assert.deepEqual(reads,[neighbor]);
  assert.equal(messages.at(-1).sceneryDone,true);
  assert.equal(messages.at(-1).ticket.revision,2);
  assert.ok(messages.every(message => message.attempts === undefined || message.attempts === 0));
});

test('scenery borrows only matching warm vector and DEM snapshots after terrain', async () => {
  const source = dryHydroFixture(mapboxElevation(16));
  const cache = source.roads.cache = new WeightedLru(4096, 12);
  let vectorCalls = 0, rasterCalls = 0;
  const originalRoads = source.roads.load, originalRaster = source.raster;
  source.roads.load = async (...args) => {
    vectorCalls++;
    const vectors = await originalRoads(...args);
    for (const tile of vectors.tiles) cache.set(`${tile.z}/${tile.x}/${tile.y}:1`, tile, 1);
    return vectors;
  };
  source.raster = (...args) => { rasterCalls++; return originalRaster(...args); };
  const job = {...patchConfig,id:spawn,visuals:true};
  assert.equal(source.sceneryContext(job), null);
  await source.build(job, new AbortController().signal, () => assert.fail('unexpected provider attempt'));
  const context = source.sceneryContext(job), owner = context.sectors[0];
  assert.equal(owner.key, `16/${Math.floor(spawn.x / 8)}/${Math.floor(spawn.y / 8)}`);
  assert.deepEqual(context.sectors.map(sector => sector.elevation.tile), Array(context.sectors.length).fill('15/16597/11398'));
  assert.equal(owner.tile().digest, 'a'.repeat(64));

  cache.set(`${owner.key}:1`, {digest:'wrong-snapshot'}, 1);
  assert.equal(owner.tile(), null);
  const warm = context.sectors.at(-1);
  cache.delete(`${warm.key}:1`);
  assert.equal(warm.tile(), null);
  assert.deepEqual([vectorCalls, rasterCalls], [1, 1]);
});

test('a hydro clearance failure restarts the entire patch on the same worker and charges all HTTP attempts', async t => {
  const neighbor = cellId(level, spawn.x + 1, spawn.y);
  const signal = new AbortController().signal;
  const hydro = dryHydroFixture(mapboxElevation(16));
  const raw = new TerrainSampler(mapboxElevation(24), undefined, {allowUnresolvedDatumPreview:true});
  const progress = [];
  const jobsAtProgress=[];
  const workers = patchWorkers(t, async job => {
    if (job.hydro && !job.probe) return {kind:'error', code:'HYDRO_CLEARANCE_LIMIT', attempts:90};
    const bundle = job.hydro ? await hydro.build(job, signal, () => {}) : {
      packet:buildTerrainCell(job.id, raw, job.subdivisions),
      probeHeight:job.probe ? raw.source.heightAt(job.probe) : undefined,
    };
    bundle.collider = new TriangleIndex(bundle.packet.positions, bundle.packet.indices).snapshot();
    return {kind:'result', bundle, attempts:job.hydro ? 30 : job.probe ? 4 : 7, sourceCacheBytes:32};
  });

  const patch = await prepareRealPatch([neighbor, spawn], scheme.getCenter(spawn), patchConfig, signal,
    (...args) => {
      progress.push(args);
      jobsAtProgress.push(workers[0].jobs.length);
    }, undefined, {recoverHydro:true, httpUsed:120});
  try {
    assert.equal(workers.length, 1);
    assert.equal(workers[0].terminated, false);
    assert.deepEqual(workers[0].jobs.map(({ticket, job}) =>
      [ticket.key, ticket.revision, job.hydro, job.httpGrant, Boolean(job.probe)]), [
      [streamCellKey(spawn), -1, true, 128, true],
      [streamCellKey(neighbor), -2, true, 106, false],
      [streamCellKey(spawn), -3, false, 16, true],
      [streamCellKey(neighbor), -4, false, 12, false],
    ]);
    assert.deepEqual(progress, [[1, 2, true], [0, 2, false], [1, 2, false], [2, 2, false]]);
    assert.deepEqual(jobsAtProgress,[2,2,4,4]);
    assert.equal(patch.httpActual, 251);
    assert.equal(patch.probeHeight, 24);
    assert.deepEqual(patch.config, {...patchConfig, hydro:false,
      hydroFallback:'HYDRO_CLEARANCE_LIMIT'});
    assert.deepEqual(patch.bundles.map(bundle => streamCellKey(bundle.packet.id)),
      [streamCellKey(spawn), streamCellKey(neighbor)]);
    assert.equal(patch.prepared.size, 2);
    for (const bundle of patch.bundles) {
      assert.equal(bundle.packet.sourceId, raw.source.id);
      assert.equal(bundle.hydro, undefined);
      assert.equal(patch.prepared.get(bundle.packet), bundle.colliderIndex);
    }
  } finally {
    patch.pool.dispose();
  }
});

test('strict hydro and other failures reject the patch without retrying', async t => {
  let code = 'HYDRO_CLEARANCE_LIMIT';
  const workers = patchWorkers(t, () => ({kind:'error', code, attempts:3}));
  const build = options => prepareRealPatch([spawn], scheme.getCenter(spawn), patchConfig,
    new AbortController().signal, undefined, undefined, options);

  await assert.rejects(build(), {message:code});
  code = 'HYDRO_VECTOR_CONTEXT_INVALID';
  await assert.rejects(build({recoverHydro:true}), {message:code});
  assert.deepEqual(workers.map(worker => [worker.jobs.length, worker.terminated]), [[1, true], [1, true]]);
});

test('one transient neighbour retries on the existing worker with the remaining grant and intact spawn',async t=>{
  const neighbor=cellId(level,spawn.x+1,spawn.y);
  const raw=new TerrainSampler(mapboxElevation(24),undefined,{allowUnresolvedDatumPreview:true});
  let failed=false;
  const workers=patchWorkers(t,job=>{
    if(!job.probe&&!failed){
      failed=true;
      return {kind:'error',code:'ROAD_TEMPORARILY_UNAVAILABLE',attempts:6};
    }
    const packet=buildTerrainCell(job.id,raw,job.subdivisions);
    const bundle={packet,collider:new TriangleIndex(packet.positions,packet.indices).snapshot(),
      ...(job.probe?{probeHeight:24}:{})};
    return {kind:'result',bundle,attempts:3,sourceCacheBytes:120};
  });
  const patch=await prepareRealPatch([neighbor,spawn],scheme.getCenter(spawn),{...patchConfig,hydro:false},
    new AbortController().signal,null,null,{httpUsed:240});
  try{
    assert.equal(workers.length,1);
    assert.deepEqual(workers[0].jobs.map(({job,ticket})=>[job.id.x,ticket.revision,job.httpGrant]),
      [[spawn.x,-1,16],[neighbor.x,-2,13],[neighbor.x,-3,7]]);
    assert.equal(patch.recoveries,1);
    assert.equal(patch.httpActual,252);
    assert.equal(patch.prepared.size,2);
  }finally{patch.pool.dispose();}
});

test('retry respects cancellation, refused data, unknown spending and the start budget',async t=>{
  let code='PROVIDER_TIMEOUT',attempts=1;
  const workers=patchWorkers(t,()=>({kind:'error',code,attempts}));
  const start=(used=0,controller=new AbortController())=>prepareRealPatch([spawn],
    scheme.getCenter(spawn),patchConfig,controller.signal,null,null,{httpUsed:used});
  await assert.rejects(start(255),{message:code});
  const controller=new AbortController(),pending=start(0,controller);
  await new Promise(setImmediate);
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  for(code of ['PROVIDER_RATE_LIMIT','PROVIDER_TEMPORARILY_UNAVAILABLE','PROVIDER_RETRY_LATER','ROAD_PROVIDER_AUTH','ROAD_PROVIDER_HTTP','ROAD_RATE_LIMIT']){
    await assert.rejects(start(),{message:code});
  }
  code='ROAD_NETWORK_OR_CORS';
  attempts=null;
  await assert.rejects(start(),{message:'ROAD_ENGINEERING_HTTP_ACCOUNT'});
  code='STREAM_WORKER_TIMEOUT';
  await assert.rejects(start(),{message:code});
  code='ROAD_NETWORK_OR_CORS';
  assert.ok(workers.every(w=>w.terminated&&w.jobs.length===1));
  attempts=2;
  await assert.rejects(start(),{message:code});
  assert.equal(workers.at(-1).jobs.length,2);
});

test('a temporary vector outage keeps the published ground live while a driving cell waits for retry',async()=>{
  for(const code of ['ROAD_TEMPORARILY_UNAVAILABLE','ROAD_RATE_LIMIT','PROVIDER_RETRY_LATER','PROVIDER_TEMPORARILY_UNAVAILABLE']){
    const {session,scheduler,ticket,published}=fixture();
    session.config={...patchConfig};
    session.httpCharged=session.httpActual=0;
    session.cache={take:()=>null};
    session.pool.run=()=>Promise.reject(Object.assign(new Error(code),{attempts:3}));
    session.dispatch({ticket,interest:missing});
    await new Promise(setImmediate);
    assert.equal(session.httpCharged,3);
    assert.equal(session.httpActual,3);
    assert.equal(published.colliders,initial.activeKeys);
    assert.equal(scheduler.next(499),null);
    if(code==='ROAD_TEMPORARILY_UNAVAILABLE')assert.equal(scheduler.next(500).ticket.key,missing.key);
    else assert.equal(scheduler.next(60000),null);
  }
});

test('shader warmup follows live materials while a recycled neighbour disappears',async()=>{
  const retired={},live={},scene={},camera={},fragment={};
  let polls=0,stale=0;
  const properties=new Map([
    [retired,{currentProgram:{isReady:()=>{stale++;return false;}}}],
    [live,{currentProgram:{isReady:()=>++polls>=3}}],
  ]);
  const renderer=streamingRenderer({
    extensions:{has:()=>true},properties,
    compile(object,view,target){
      assert.equal(object,fragment);assert.equal(view,camera);assert.equal(target,scene);
      return new Set([retired,live]);
    },
  });
  const task=renderer.compileAsync(fragment,camera,scene);
  properties.delete(retired);
  assert.equal(await task,fragment);
  assert.equal(stale,1);
  assert.equal(polls,3);
  properties.set(live,{currentProgram:{isReady:()=>{throw new Error('driver failure');}}});
  await assert.rejects(renderer.compileAsync(fragment,camera,scene),/driver failure/);
});

test('shader preparation without parallel compilation still submits once',async()=>{
  let count=0;
  const renderer=streamingRenderer({extensions:{has:()=>false},compile(){count++;return new Set();}});
  const model={};
  assert.equal(await renderer.compileAsync(model,{}),model);
  assert.equal(count,1);
});

test('shader warmup skips disposed, detached and unlinked programs',()=>{
  let linked=false,calls=0;
  const material={},properties=new WeakMap();
  const resolve=()=>warmUniforms({properties},material);
  resolve();
  const entry={};
  properties.set(material,entry);
  resolve();
  entry.currentProgram={isReady:()=>linked,getUniforms(){calls++;}};
  resolve();
  linked=true;
  resolve();
  properties.delete(material);
  resolve();
  assert.equal(calls,1);
});
