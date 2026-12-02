import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSave, writeSave } from '../demo/game/save.mjs';

const checkpoint = { longitude: 1.949214, latitude: 47.932406, heading: 1, pitch: 0, source: 'district' };
const save = { name: 'Morgan', homeQuery: 'Semoy', checkpoint };
const starterInventory = { items: { radio: 1 }, equipped: 'radio' };

function memoryStorage(initial) {
  let value = initial && JSON.stringify(initial);
  return { getItem: () => value, setItem: (_key, next) => { value = next; } };
}

test('free exploration saves and restores the player location and health', () => {
  const storage = memoryStorage();
  for (const health of [65, 0]) {
    assert.equal(writeSave({ ...save, health }, storage), true);
    assert.deepEqual(loadSave(storage), { version: 1, introComplete: true, ...save, health, inventory: starterInventory });
  }
});

test('older saves resume at their checkpoint without retired mission data', () => {
  const storage = memoryStorage({
    version: 1, introComplete: true, ...save, objective: 'reconquest', pilot: { version: 2, stage: 'access' },
  });
  assert.deepEqual(loadSave(storage), { version: 1, introComplete: true, ...save, health: 100, inventory: starterInventory });
});

test('inventory saves quantities and equipped item and ignores invalid entries', () => {
  const storage = memoryStorage();
  assert.equal(writeSave({ ...save, inventory: { items: { radio: 1, bandage: 3, bat: -1, invalid: 9 }, equipped: 'bandage' } }, storage), true);
  assert.deepEqual(loadSave(storage).inventory, { items: { radio: 1, bandage: 3 }, equipped: 'bandage' });
  assert.equal(writeSave({ ...save, inventory: { items: {}, equipped: 'radio' } }, storage), true);
  assert.deepEqual(loadSave(storage).inventory, { items: {}, equipped: null });
});
