import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conflictingAction, loadControls, resolveBindings, saveControls } from '../demo/runtime/controls.mjs';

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

test('vehicle summon has a default shortcut and respects a saved binding to V',()=>{
  assert.deepEqual(resolveBindings({}).summonVehicle,['KeyV']);
  const bindings=resolveBindings({interact:{code:'KeyV'}});
  assert.deepEqual(bindings.interact,['KeyV']);
  assert.notEqual(bindings.summonVehicle[0],'KeyV');
});
