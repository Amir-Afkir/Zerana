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

test('a defeated zombie stays defeated after saving and resuming', () => {
  const storage = memoryStorage();
  const zombie = { longitude: 1.94931, latitude: 47.932406, yaw: Math.PI, health: 0 };
  assert.equal(writeSave({ ...save, zombie }, storage), true);
  assert.deepEqual(loadSave(storage).zombie, zombie);
  assert.equal(writeSave({ ...save, zombie: { ...zombie, health: -1 } }, storage), true);
  assert.equal(loadSave(storage).zombie, undefined);
});

test('open doors and an indoor checkpoint are restored from the same save', () => {
  const storage = memoryStorage();
  const id = 'zerana-synthetic-district/v1/building-47';
  const interior = {...checkpoint,interior:id};
  assert.equal(writeSave({...save,checkpoint:interior,doors:[id,id,null,'\n']},storage),true);
  assert.deepEqual(loadSave(storage).doors,[id]);
  assert.deepEqual(loadSave(storage).checkpoint,interior);
  assert.equal(writeSave({...save,checkpoint:interior,doors:[]},storage),true);
  assert.equal(loadSave(storage).doors,undefined);
  assert.equal(loadSave(storage).checkpoint.interior,id);
});

test('an upstairs checkpoint keeps its elevation with its building identity', () => {
  const storage=memoryStorage();
  const upstairs={...checkpoint,interior:'district/house-2',interiorHeight:5.82};
  assert.equal(writeSave({...save,checkpoint:upstairs},storage),true);
  assert.deepEqual(loadSave(storage).checkpoint,upstairs);
  for (const invalid of [{...upstairs,interior:undefined},{...upstairs,interiorHeight:-4},{...upstairs,interiorHeight:1000}]) {
    assert.equal(writeSave({...save,checkpoint:invalid},storage),true);
    assert.equal(loadSave(storage).checkpoint.interiorHeight,undefined);
  }
});

test('a checkpoint under a deck preserves its outdoor elevation', () => {
  const storage=memoryStorage();
  const platform={...checkpoint,altitudeMeters:115.62};
  assert.equal(writeSave({...save,checkpoint:platform},storage),true);
  assert.deepEqual(loadSave(storage).checkpoint,platform);
  assert.equal(writeSave({...save,checkpoint:{...platform,altitudeMeters:Infinity}},storage),true);
  assert.deepEqual(loadSave(storage).checkpoint,checkpoint);
});

test('inventory saves quantities and equipped item and ignores invalid entries', () => {
  const storage = memoryStorage();
  assert.equal(writeSave({ ...save, inventory: { items: { radio: 1, bandage: 3, bat: -1, invalid: 9 }, equipped: 'bandage' } }, storage), true);
  assert.deepEqual(loadSave(storage).inventory, { items: { radio: 1, bandage: 3 }, equipped: 'bandage' });
  assert.equal(writeSave({ ...save, inventory: { items: {}, equipped: 'radio' } }, storage), true);
  assert.deepEqual(loadSave(storage).inventory, { items: {}, equipped: null });
});
