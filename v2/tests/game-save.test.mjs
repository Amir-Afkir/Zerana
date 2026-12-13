import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSave, writeSave } from '../demo/game/save.mjs';

const checkpoint = { longitude: 1.949214, latitude: 47.932406, heading: 1, pitch: 0, source: 'district' };
const save = { name: 'Morgan', homeQuery: 'Semoy', checkpoint };
const starterInventory = { items: { bat: 1, pulse: 1, radio: 1 }, equipped: 'radio' };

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

test('only the camera preference survives migration from career saves', () => {
  const legacy = { version: 1, introComplete: true, ...save, career: { camera: 'first', credits: 220 } };
  const storage = memoryStorage(legacy);
  const resumed = loadSave(storage);
  assert.equal(resumed.camera, 'first');
  assert.equal('career' in resumed, false);
  assert.equal(writeSave({ ...legacy, camera: 'third' }, storage), true);
  const saved = JSON.parse(storage.getItem());
  assert.equal(saved.camera, 'third');
  assert.equal('career' in saved, false);
  assert.equal(loadSave(memoryStorage({ ...legacy, camera: 'invalid' })).camera, undefined);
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

test('door damage persists independently of the open state', () => {
  const id='district/house-2';
  const storage=memoryStorage();
  const doorDamage=[[id,3],[id,6],[id+'/garage',9],[id+'/access/back',0],['\n',1],null];
  assert.equal(writeSave({...save,doors:[],doorDamage},storage),true);
  assert.deepEqual(loadSave(storage).doorDamage,[[id,6],[id+'/garage',8]]);
  assert.equal(loadSave(storage).doors,undefined);
});

test('new and damaged door reinforcements persist, including garage durability', () => {
  const storage=memoryStorage();
  const doorDamage=[['shop',0,true],['house',9,true],['house/garage',12,true]];
  assert.equal(writeSave({...save,doorDamage},storage),true);
  assert.deepEqual(loadSave(storage).doorDamage,doorDamage);
});

test('an upstairs checkpoint keeps its elevation with its building identity', () => {
  const storage=memoryStorage();
  const upstairs={...checkpoint,interior:'district/house-2',interiorHeight:5.82};
  assert.equal(writeSave({...save,checkpoint:upstairs},storage),true);
  assert.deepEqual(loadSave(storage).checkpoint,upstairs);
  const cellar={...upstairs,interiorHeight:-2.445};
  assert.ok(writeSave({...save,checkpoint:cellar},storage));
  assert.deepEqual(loadSave(storage).checkpoint,cellar);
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
  const inventory = { items: { radio: 1, bandage: 3, bat: -1, flashlight: -1, invalid: 9 }, equipped: 'bandage' };
  assert.equal(writeSave({ ...save, inventory }, storage), true);
  assert.deepEqual(loadSave(storage).inventory, { items: { radio: 1, bandage: 3, bat: 1, pulse: 1 }, equipped: 'bandage' });
  assert.equal(writeSave({ ...save, inventory: { items: {}, equipped: 'radio' } }, storage), true);
  assert.deepEqual(loadSave(storage).inventory, { items: { bat: 1, pulse: 1 }, equipped: null });
});

test('a legacy bag gains missing gear once, preserving loot and the selected item', () => {
  const inventory = { items: { bat: 2, flashlight: 1 }, equipped: 'flashlight' };
  const storage = memoryStorage({ version: 1, introComplete: true, ...save, inventory });
  const record = loadSave(storage);
  assert.deepEqual(record.inventory, { items: { bat: 2, pulse: 1, flashlight: 1 }, equipped: 'flashlight' });
  record.inventory.equipped = 'pulse';
  assert.equal(writeSave(record, storage), true);
  assert.deepEqual(loadSave(storage).inventory, record.inventory);
});

test('only valid passenger vehicles survive a save, keyed by their original bay', () => {
  const storage=memoryStorage();
  const car={id:'web-mercator/19/264982/182397:1137456713',body:'cab',lon:1.9,lat:47.9,alt:123,
    heading:1,tilt:.03,roll:-.1,fuel:.72,condition:.65,occupied:true};
  const fleet=[{...car,fuel:1},car,{...car,id:'bad'},...[
    {body:'bus'},{lat:89},{alt:NaN},{fuel:-.1},{condition:1.1},{roll:2},
  ].map((props,i)=>({...car,id:'web-mercator/19/264982/182397:'+i,...props}))];
  assert.ok(writeSave({...save,health:100,fleet},storage));
  assert.deepEqual(loadSave(storage).fleet,[car]);
});

test('shattered panes have stable bounded ids independent of door damage',()=>{
  const storage=memoryStorage();
  const id='house/203/pane/2/631';
  assert.ok(writeSave({...save,brokenPanes:[null,'house','bad/pane/-2/12',id,id]},storage));
  assert.deepEqual(loadSave(storage).brokenPanes,[id]);
  assert.equal(loadSave(storage).doorDamage,undefined);
});

test('an interrupted storage write leaves the previous complete save readable',()=>{
  const storage=memoryStorage();
  assert.ok(writeSave({...save,health:74},storage));
  storage.setItem=()=>{throw new DOMException('Full','QuotaExceededError');};
  assert.equal(writeSave({...save,health:68},storage),false);
  assert.equal(loadSave(storage).health,74);
});

test('layered clothing survives closing and reopening the game',()=>{
  const store=memoryStorage();
  assert.ok(writeSave({...save,clothes:{knit:'on',harness:'off',invalid:true}},store));
  assert.deepEqual(loadSave(store).clothes,{knit:'on',harness:'off'});
});
