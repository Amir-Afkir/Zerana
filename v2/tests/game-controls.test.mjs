import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conflictingAction, loadControls, resolveBindings, saveControls } from '../demo/runtime/controls.mjs';
import { directionSlot } from '../demo/game/inventory.mjs';

test('default bindings support both keyboard layouts and arrow keys', () => {
  assert.deepEqual(resolveBindings({}).forward, ['KeyZ', 'KeyW', 'ArrowUp']);
  assert.equal(conflictingAction({}, 'jump', 'ArrowUp')[0], 'forward');
});

test('custom bindings replace aliases, persist and can be reset', () => {
  const overrides = { forward: { code: 'KeyI', label: 'I' }, pause: { code: 'KeyP', label: 'P' } };
  let stored = null;
  const storage = { getItem: () => stored, setItem: (_, value) => { stored = value; } };
  assert.equal(saveControls(overrides, storage), true);
  assert.deepEqual(resolveBindings(loadControls(storage)).forward, ['KeyI']);
  assert.deepEqual(resolveBindings(loadControls(storage)).pause, ['KeyP']);
  assert.equal(conflictingAction(overrides, 'jump', 'ArrowUp'), undefined);
  saveControls({}, storage);
  assert.deepEqual(resolveBindings(loadControls(storage)).pause, ['Escape']);
});

test('conflicting saved overrides fall back to the defaults', () => {
  const storage = { getItem: () => JSON.stringify({ jump: { code: 'KeyW', label: 'W' } }) };
  assert.deepEqual(loadControls(storage), {});
});

test('new inventory actions do not replace pre-existing custom controls', () => {
  const storage = { getItem: () => JSON.stringify({ jump: { code: 'KeyX', label: 'X' }, sprint: { code: 'KeyB', label: 'B' } }) };
  const bindings = resolveBindings(loadControls(storage));
  assert.deepEqual(bindings.jump, ['KeyX']);
  assert.deepEqual(bindings.sprint, ['KeyB']);
  assert.notEqual(bindings.quickSelect[0], bindings.inventory[0]);
});

test('the gamepad wheel keeps the four cardinal slots and adds an upper-right pulse slot', () => {
  assert.equal(directionSlot(.01, .01), null);
  assert.equal(directionSlot(0, -1), 'weapon');
  assert.equal(directionSlot(-.4, -.9), 'weapon');
  assert.equal(directionSlot(.4, -.9), 'pulse');
  assert.equal(directionSlot(1, 0), 'aid');
  assert.equal(directionSlot(0, 1), 'tool');
  assert.equal(directionSlot(-1, 0), 'radio');
});

test('door reinforcement respects a custom binding to R',()=>{
  assert.deepEqual(resolveBindings({}).reinforce,['KeyR']);
  const bindings=resolveBindings({interact:{code:'KeyR'}});
  assert.deepEqual(bindings.interact,['KeyR']);
  assert.notEqual(bindings.reinforce[0],'KeyR');
});
