import assert from 'node:assert/strict';
import test from 'node:test';
import { CYCLE_SECONDS, DAY_SECONDS, NIGHT_SECONDS, findInHouse, newShelter, normalizeShelter, ShelterMission, shelterTime } from '../demo/game/shelter-state.mjs';
import { loadSave, writeSave } from '../demo/game/save.mjs';

const room='fixture/house-1';
const checkpoint={longitude:1.949,latitude:47.932,heading:1,pitch:0,source:'district',interior:room};

test('a refuge keeps its global position across saves and drops it when moving house', () => {
  const shelter = { ...newShelter(2), refuge: room, sheltered: 16 };
  const mission = new ShelterMission(shelter);
  const position = { xMeters: 4279000, yMeters: 145500, zMeters: 4712000 };
  mission.choose(room, position);
  let raw;
  const storage = { getItem: () => raw, setItem: (_, value) => { raw = value; } };
  assert.ok(writeSave({ name: 'Camille', homeQuery: 'Semoy', checkpoint, shelter: mission.snapshot() }, storage));
  const resumed = new ShelterMission(loadSave(storage).shelter);
  assert.deepEqual(resumed.state.refugeEcef, position);
  assert.equal(resumed.state.sheltered, 16);
  resumed.choose('fixture/other');
  assert.equal(resumed.state.refugeEcef, undefined);
  assert.equal(resumed.state.sheltered, 0);
  for (const invalid of [{ ...position, zMeters: Infinity }, { xMeters: 0, yMeters: 8, zMeters: 12 }, [1,2,3]]) {
    assert.deepEqual(normalizeShelter({ ...shelter, refugeEcef: invalid }), shelter);
  }
  assert.equal(normalizeShelter({ ...newShelter(2), refugeEcef: position }).refugeEcef, undefined);
});

test('wooden crates yield exactly one plank while seeded box finds remain available', () => {
  const semoy = 'zerana-synthetic-district/v1/zerana-synthetic-district/v1/264982/182397/0/1';
  assert.equal(findInHouse(42,semoy,0,'box'),'bat');
  assert.equal(findInHouse(67,semoy,0,'box'),'flashlight');
  for (const seed of [0,42,67,0xffffffff]) {
    const mission = new ShelterMission(newShelter(seed));
    assert.deepEqual(mission.search(room,2,'crate'),{item:'wood'});
    assert.equal(new ShelterMission(mission.snapshot()).search(room,2,'crate'),null);
  }
  const found = Array.from({length:2000},(_,seed)=>findInHouse(seed,room,0,'bag'));
  const planks = found.filter(item=>item==='wood').length;
  const empty = found.filter(item=>!item).length;
  assert.ok(Math.abs(planks/(planks+empty)-.2)<.04);
});

test('a meal at a secured refuge advances only the current day and never skips the night', () => {
  const elapsed = CYCLE_SECONDS * 2 + 160;
  const mission = new ShelterMission({...newShelter(4),elapsed});
  const items = {water:1,cannedFood:1};
  assert.equal(mission.prepareNight(room,true,items),null);
  mission.choose(room);
  assert.equal(mission.prepareNight(room,false,items),null);
  assert.equal(mission.prepareNight('other',true,items),null);
  assert.equal(mission.prepareNight(room,true,{water:1}).spent,undefined);
  assert.equal(mission.prepareNight(room,true,{cannedFood:1}).spent,undefined);
  assert.equal(mission.state.elapsed,elapsed);
  assert.deepEqual(mission.prepareNight(room,true,items).spent,['water','cannedFood']);
  const dusk = mission.state.elapsed;
  assert.equal(dusk, CYCLE_SECONDS * 2 + DAY_SECONDS - 8);
  assert.equal(mission.prepareNight(room,true,items),null);
  for (let step=0;step<32;step++) mission.tick(.25,true);
  assert.equal(mission.prepareNight(room,true,items),null);
  assert.equal(mission.state.elapsed,dusk+8);
  assert.equal(mission.state.sheltered,0);
  assert.equal(mission.state.complete,false);
});

test('container loot is seeded, can be empty, and cannot be collected twice across saves', () => {
  const mission=new ShelterMission(newShelter(42));
  const empty=Array.from({length:24},(_,i)=>i).find(i=>!findInHouse(42,room,i));
  const full=Array.from({length:24},(_,i)=>i).find(i=>findInHouse(42,room,i));
  assert.ok(Number.isInteger(empty) && Number.isInteger(full));
  assert.deepEqual(mission.search(room,empty),{item:undefined});
  const {item}=mission.search(room,full);
  assert.equal(item,findInHouse(42,room,full));
  assert.ok(mission.carry(room,full));
  assert.ok(mission.place([4.5,.05,12.25]));
  mission.choose(room);

  let raw;
  const storage={getItem:()=>raw,setItem:(_,value)=>{raw=value;}};
  assert.equal(writeSave({name:'Camille',homeQuery:'Semoy',checkpoint,
    inventory:{items:{water:2,cannedFood:1,radio:1,wood:3},equipped:'radio'},shelter:mission.snapshot()},storage),true);
  const saved=loadSave(storage);
  assert.deepEqual(saved.inventory.items,{water:2,cannedFood:1,radio:1,bat:1,pulse:1,wood:3});
  const resumed=new ShelterMission(saved.shelter);
  assert.equal(resumed.state.refuge,room);
  assert.equal(resumed.search(room,empty),null);
  assert.equal(resumed.search(room,full),null);
  assert.deepEqual(resumed.get(room,full).position,[4.5,.05,12.25]);
});

test('a save drops removed reserve containers and keeps collected supplies', () => {
  const payload = {
    name:'Camille',homeQuery:'Semoy',checkpoint,inventory:{items:{water:2,cannedFood:1,radio:1},equipped:'radio'},
    shelter:{...newShelter(42),carried:{room,item:24},changes:[
      {room,item:2,searched:true},{room,item:24,searched:true},{room,item:25,searched:true},
    ]},
  };
  const raw=JSON.stringify({...payload,version:1,introComplete:true});
  const saved=loadSave({getItem:()=>raw});
  assert.deepEqual(saved.inventory.items,{water:2,cannedFood:1,radio:1,bat:1,pulse:1});
  assert.deepEqual(saved.shelter.changes,[{room,item:2,searched:true}]);
  assert.equal(saved.shelter.carried,undefined);
  assert.equal(saved.checkpoint.interior,room);
});

test('the first night finishes at dawn only after time spent in the secured refuge', () => {
  assert.equal(shelterTime(0).phase,'day');
  assert.equal(shelterTime(DAY_SECONDS-1).phase,'dusk');
  assert.equal(shelterTime(DAY_SECONDS).phase,'night');
  const attempt = safe=>{
    const mission=new ShelterMission({...newShelter(2),refuge:room,elapsed:CYCLE_SECONDS-32});
    for (let i=0;i<128;i++) mission.tick(.25,safe);
    assert.equal(shelterTime(mission.state.elapsed).phase,'day');
    return mission.state.complete;
  };
  assert.equal(attempt(false),false);
  assert.equal(attempt(true),true);
  const late=new ShelterMission({...newShelter(2),refuge:room,elapsed:CYCLE_SECONDS-.25});
  late.tick(.25,true);
  assert.equal(late.state.complete,false);
  assert.equal(late.state.sheltered,0);
});

test('the longer night preserves the cycle and time of a legacy save', () => {
  const saved = normalizeShelter({seed: 2, elapsed: DAY_SECONDS + 105 + DAY_SECONDS + 47});
  assert.equal(NIGHT_SECONDS, 300);
  assert.deepEqual(shelterTime(saved.elapsed), {
    cycle: 1, time: DAY_SECONDS + 47, phase: 'night', seconds: NIGHT_SECONDS - 47,
  });
  assert.deepEqual(normalizeShelter(saved), saved);
});

test('an upright chair survives saving in place and after carrying, rotating and moving',()=>{
  let m=new ShelterMission(newShelter(4));
  const reload=()=>{m=new ShelterMission(JSON.parse(JSON.stringify(m.snapshot())));};
  assert.ok(m.updateItem(room,0,{restored:true}));
  reload();
  assert.ok(m.get(room,0).restored);
  assert.ok(m.carry(room,0));
  reload();
  assert.ok(m.place([1,0,2],Math.PI/2));
  reload();
  assert.deepEqual(m.get(room,0),{room,item:0,restored:true,position:[1,0,2],yaw:Math.PI/2});
  m.updateItem(room,0,{removed:true});
  reload();
  assert.equal(m.get(room,0).restored,undefined);
  assert.equal(m.get(room,0).removed,true);
});
