import assert from 'node:assert/strict';
import test from 'node:test';
import { StreamSession } from '../../demo/streaming/stream-session.mjs';
import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { MercatorCellScheme, cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { CellScheduler } from '../../src/streaming/scheduler.ts';
import { streamCellKey } from '../../src/streaming/selection.ts';
import { cellWindow, selectSlidingWindow } from '../../src/streaming/sliding-window.ts';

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

function fixture(source = 'mapbox') {
  // Simulate committed packets and record the actual session's render and physics swaps.
  const published = {visible: initial.activeKeys, colliders: initial.activeKeys};
  const loaded = new Map([...initial.wanted, ...next.wanted]
    .filter(({key}) => key !== missing.key).map(({key, id}) => [key, {packet: {id}}]));
  const scheduler = new CellScheduler();
  for (const interest of [...initial.wanted, ...next.wanted.filter(({key}) => !initial.activeKeys.has(key))]) {
    if (loaded.has(interest.key)) scheduler.seed(interest);
  }
  const reconcile = plan => scheduler.reconcile({...plan, retained: new Set(loaded.keys())}, new Set());
  reconcile(next);
  const {ticket} = scheduler.next(0);
  assert.equal(ticket.key, missing.key);
  const state = {ecefPosition: position(moved), velocityEcefMetersPerSecond: still};
  const session = Object.assign(Object.create(StreamSession.prototype), {
    view: {setVisibleCells(ids) { published.visible = new Set(ids.map(streamCellKey)); }},
    player: {player: {state}, physics: {setActiveCells(ids) { published.colliders = new Set(ids.map(streamCellKey)); }}, report() {}},
    config: {source, level}, scheduler, loaded, controllers: new Map(), pool: {available: 0},
    shown: initial.activeKeys, supported: initial.activeKeys, pinned: new Set(), seen: new Set(initial.activeKeys),
    active: true, sliding: true, windowSide: 5, plan: next, velocity: still, now: 0, nextSelection: Infinity,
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

test('a terminal outer-cell failure can recenter a complete inner window and recover the full window', () => {
  const {session, scheduler, loaded, published, reconcile, ticket} = fixture();
  scheduler.fail(ticket, 'HYDRO_COHORT_CONTRACT', 0, false);
  tick(session);
  assert.equal(session.active, true);
  assert.equal(session.waiting, true);
  assert.deepEqual(published.visible, inner);
  assert.deepEqual(published.colliders, inner);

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

test('a healthy late outer cell keeps the previous full window while generation continues', () => {
  const {session, published} = fixture();
  tick(session);
  assert.equal(session.waiting, true);
  assert.deepEqual(published.visible, initial.activeKeys);
  assert.deepEqual(published.colliders, initial.activeKeys);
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
