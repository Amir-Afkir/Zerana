import assert from 'node:assert/strict';
import test from 'node:test';
import { CYCLE_SECONDS, DAY_SECONDS, findInHouse, newShelter, ShelterMission, shelterTime } from '../demo/game/shelter-state.mjs';
import { loadSave, writeSave } from '../demo/game/save.mjs';

const room='fixture/house-1';
const checkpoint={longitude:1.949,latitude:47.932,heading:1,pitch:0,source:'district',interior:room};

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
    inventory:{items:{water:2,cannedFood:1,radio:1},equipped:'radio'},shelter:mission.snapshot()},storage),true);
  const saved=loadSave(storage);
  assert.deepEqual(saved.inventory.items,{water:2,cannedFood:1,radio:1});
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
  assert.deepEqual(saved.inventory.items,{water:2,cannedFood:1,radio:1});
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
