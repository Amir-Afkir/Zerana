import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceDay, baseFor, damageSummary, recordBreak, dailyCache, expeditionState, improve, registerBase, survey, takeImpact, transfer, transferable, tune } from '../demo/game/expedition.mjs';
import { loadSave, writeSave } from '../demo/game/save.mjs';
import { persistentKey } from '../demo/buildings/persistent-key.mjs';

const origin={xMeters:6378137,yMeters:0,zMeters:0};
const room='demo/house';
const record={name:'Camille',homeQuery:'Centre',health:89,checkpoint:{
  longitude:0,latitude:0,source:'district',heading:0,pitch:0,interior:room,
}};
test('a tile revision does not reset a refuge, its windows, doors or looted furniture',()=>{
  const makeKey=rev=>'mapbox.mapbox-streets-v8/'+rev+'/16/33/25@'+String(rev).repeat(64)+'/mapbox.mapbox-streets-v8/building/123/shape';
  const id=makeKey(1),key=persistentKey(makeKey(2));
  assert.equal(persistentKey(id),key);
  assert.notEqual(persistentKey(id.replace('/shape','/other')),key);
  const old={...record,version:1,introComplete:true,checkpoint:{...record.checkpoint,interior:id},
    doors:[id],brokenPanes:[id+'/pane/2/50'],doorDamage:[[id,2,true]],
    shelter:{seed:0,refuge:id,changes:[{room:id,item:2,searched:true}],carried:{room:id,item:1},
      flashlights:[{room:id,position:[0,0,0],yaw:0}]}};
  const save=loadSave({getItem:()=>JSON.stringify(old)});
  assert.equal(save.checkpoint.interior,key);
  assert.deepEqual(save.doors,[key]);
  assert.deepEqual(save.brokenPanes,[key+'/pane/2/50']);
  assert.deepEqual(save.doorDamage,[[key,2,true]]);
  assert.equal(save.shelter.changes[0].room,key);
  assert.equal(save.shelter.refuge,key);
  assert.equal(save.shelter.carried.room,key);
  assert.equal(save.shelter.flashlights[0].room,key);
});

test('quick stacks preserve leftovers, respect weight and reject stale transfers atomically',()=>{
  const bag={wood:20,water:1},stock={water:1};
  assert.equal(transferable(bag,stock,'wood',12),7);
  assert.equal(transfer(bag,stock,'wood',8,12),false);
  assert.equal(transfer(bag,stock,'wood',7,12),true);
  assert.equal(transfer(bag,stock,'wood',7,12),false);
  assert.deepEqual(bag,{wood:13,water:1});
  assert.deepEqual(stock,{wood:7,water:1});
  assert.equal(transferable(stock,bag,'wood'),7);
  assert.ok(transfer(stock,bag,'wood',7));
  assert.deepEqual(stock,{water:1});
  assert.deepEqual(bag,{wood:20,water:1});
  assert.equal(transferable({seeds:1000},{seeds:998},'seeds'),1);
  assert.equal(transferable({cells:105},{},'cells',18),100);
  for(const n of [0,-1,.3,NaN,Infinity,21])assert.equal(transfer(bag,stock,'wood',n),false);
  assert.equal(transfer(bag,bag,'wood',1),false);
  assert.equal(transfer(bag,stock,'unknown',1),false);
  assert.deepEqual(bag,{wood:20,water:1});
});

test('one daily supply, one physical stock, three absorbed impacts and an honest dawn report',()=>{
  const state=expeditionState(),base=registerBase(state,room,origin),bag={};
  advanceDay(state,2);
  assert.equal(dailyCache(state,2,origin,origin,'wood',bag),false);
  const field={...origin,yMeters:24};
  assert.ok(dailyCache(state,2,field,origin,'wood',bag));
  assert.equal(dailyCache(state,2,field,origin,'wood',bag),false);
  assert.ok(transfer(bag,base.stock,'wood'));
  assert.equal(transfer(bag,base.stock,'wood'),false);
  assert.ok(improve(state,base,'wood'));
  assert.equal(improve(state,base,'wood'),false);
  assert.equal(takeImpact(state,'another'),false);
  for(let n=0;n<3;n++)assert.equal(takeImpact(state,room),true);
  assert.equal(takeImpact(state,room),false);
  advanceDay(state,3);
  assert.deepEqual(state.report,{hits:4,breaches:0,glass:0});
  assert.equal(advanceDay(state,3),false);
  assert.equal(state.report.hits,4);
});

test('returning to a visited point or following a new path only gives one radio reward across reloads',()=>{
  for(const alternate of [true,false]){
    const s=expeditionState();
    const base=registerBase(s,room,origin);
    advanceDay(s,2);
    survey(s,2,{...origin,yMeters:20},origin);
    advanceDay(s,3);
    assert.ok(!survey(s,3,origin,origin));
    assert.deepEqual(s.target,s.outing);
    assert.ok(survey(s,3,{...origin,yMeters:alternate?-46:19},origin));
    assert.ok(tune(s,base,'cache'));
    let raw;
    const store={getItem:()=>raw,setItem:(k,v)=>{raw=v;}};
    assert.ok(writeSave({...record,shelter:{seed:13,expedition:s}},store));
    const saved=loadSave(store).shelter.expedition;
    const b=baseFor(saved,room);
    assert.equal(b.stock.medicine,1);
    assert.equal(tune(saved,b,'cache'),false);
    assert.equal(tune(saved,b,'relay'),false);
    assert.equal(b.stock.medicine,1);
  }
});

import { chapter, decide, dispatch, ready } from '../demo/game/channel-seven.mjs';
import { radioBrief } from '../demo/game/expedition.mjs';

test('thirty dawns, walking alternatives, skipped dispatches and mutually exclusive endings survive restart',()=>{
  for(const ending of ['beacon','silence']){
    let state=expeditionState();
    registerBase(state,room,origin);
    const items={};
    const pt={...origin,zMeters:66};
    for(let day=1;day<=31;day++){
      assert.ok(advanceDay(state,day));
      const b=baseFor(state,room);
      if(day===2)survey(state,day,pt,origin);
      if(day===3){
        survey(state,day,pt,origin);
        assert.ok(tune(state,b,'relay'));
      }
      if(day>=4&&day<30){
        const [,,,need,reward]=chapter(day);
        assert.ok(radioBrief(state,room,room,items).title);
        if(day===9)continue;
        if(need==='route'){
          assert.ok(!ready(state,b,items));
          assert.ok(survey(state,day,pt,origin));
        }else if(!b.stock[need]){
          assert.ok(dailyCache(state,day,pt,origin,need,items));
        }
        const before=b.stock[reward]??0;
        assert.ok(dispatch(state,b,items),String(day));
        assert.equal(b.stock[reward],before+1);
        assert.equal(dispatch(state,b,items),false);
      }
      if(day===30){
        assert.ok(decide(state,b,ending));
        assert.ok(!decide(state,b,ending==='beacon'?'silence':'beacon'));
      }
      const raw={...record,shelter:{seed:15,nightSeconds:300,elapsed:(day-1)*780,expedition:state}};
      let text;
      const store={getItem:()=>text,setItem:(key,value)=>{text=value;}};
      assert.ok(writeSave(raw,store));
      state=loadSave(store).shelter.expedition;
    }
    assert.equal(state.journal.outcome,ending);
    assert.equal(state.journal.done.length,25);
    assert.ok(state.journal.aid);
    assert.ok(!state.journal.done.includes(9));
  }
});

test('full stock never spends a cure, loses a radio choice or overflows through automatic deliveries',()=>{
  const state=expeditionState(),base=registerBase(state,room,origin);
  base.stock.wood=8;
  const items={medicine:1};
  advanceDay(state,14);
  state.found=true;
  assert.equal(dispatch(state,base,items),false);
  assert.equal(items.medicine,1);
  assert.equal(tune(state,base,'cache'),false);
  assert.equal(state.signal,undefined);
  advanceDay(state,30);
  decide(state,base,'beacon');
  const second=registerBase(state,'another',origin);
  advanceDay(state,31,room);
  assert.deepEqual(second.stock,{});
  assert.deepEqual(base.stock,{wood:8});
  base.stock.wood=5;
  advanceDay(state,32,room);
  assert.equal(base.stock.cannedFood,1);
});

test('Nadir retains pedestrian stops for the evacuation chapter and accepts a detour',()=>{
  const s=expeditionState();
  registerBase(s,room,origin);
  advanceDay(s,2);
  survey(s,2,{...origin,yMeters:25},origin,false);
  assert.equal(s.outing,undefined);
  assert.equal(s.trail.length,0);
  for(const zMeters of [21,44,69])survey(s,2,{...origin,zMeters},origin);
  advanceDay(s,10,room);
  assert.equal(s.target.zMeters,44);
  assert.equal(survey(s,10,{...origin,yMeters:71},origin),true);
  assert.equal(s.target,undefined);
  assert.equal(expeditionState(s).station.yMeters,71);
  assert.equal(s.journal.received,10);
});

import {collectRegister, rememberDesk, requestCopy} from '../demo/game/expedition.mjs';

test('evacuation uses a previously searched public desk, never a residential or invalid one',()=>{
  let s=expeditionState();
  registerBase(s,room,origin);
  advanceDay(s,2);
  const school={room:'school',venue:'school',item:12,kind:'schoolDesk',at:{...origin,zMeters:66}};
  for(const d of [school,school,{...school,room:'far',at:{...origin,zMeters:900}},
      {...school,venue:'apartment',room:'house'},{...school,room:'office',venue:'office',kind:'desk'},
      {...school,room:'bad',at:{}},{...school,room:'bed',kind:'bed'}])rememberDesk(s,d);
  assert.equal(s.desks.length,3);
  assert.equal(collectRegister(s,'school',12,'schoolDesk'),false);
  advanceDay(s,10,room);
  s=expeditionState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(s.centre,school);
  assert.deepEqual(s.target,school.at);
  assert.match(radioBrief(s,room,room,{}).objective,/registre bleu/);
  assert.equal(survey(s,10,school.at,origin),false);
  assert.equal(collectRegister(s,'school',13,'schoolDesk'),false);
  assert.equal(collectRegister(s,'other',12,'schoolDesk'),false);
  assert.equal(collectRegister(s,'school',12,'desk'),false);
  assert.equal(collectRegister(s,'school',12,'schoolDesk'),true);
  assert.equal(s.target,undefined);
  s=expeditionState(s);
  assert.equal(s.original,true);
  assert.equal(collectRegister(s,'school',12,'schoolDesk'),false);
  assert.equal(requestCopy(s,school.at,origin),false);
  const b=baseFor(s,room);
  assert.ok(dispatch(s,b,{}));
  assert.equal(dispatch(s,b,{}),false);
  assert.equal(b.stock.medicine,1);
});

test('a blocked centre can be bypassed explicitly, even after reloading the mission',()=>{
  const s=expeditionState();
  registerBase(s,room,origin);
  advanceDay(s,8);
  rememberDesk(s,{room:'shop',venue:'market',item:13,kind:'counter',at:{...origin,yMeters:88}});
  advanceDay(s,10,room);
  const save=expeditionState(s);
  assert.equal(requestCopy(save,{...origin,zMeters:37.9},origin),false);
  assert.equal(requestCopy(save,{...origin,zMeters:38},origin),true);
  assert.equal(collectRegister(save,'shop',13,'counter'),false);
  assert.equal(save.original,false);
  assert.equal(save.target,undefined);
});

test('the morning counts broken windows separately at occupied bases and survives two reloads',()=>{
  let state=expeditionState({day:3,report:{hits:1,breaches:0}});
  registerBase(state,room,origin);
  assert.equal(damageSummary(state.report),'1 impact');
  for(const building of [room,'elsewhere']){
    takeImpact(state,building,building+'/pane/0/1');
    recordBreak(state,{building,window:true});
    recordBreak(state,{building,interior:true});
  }
  state=expeditionState(state);
  takeImpact(state,room);
  recordBreak(state,{building:room});
  advanceDay(state,4,room);
  state=expeditionState(state);
  assert.equal(damageSummary(state.report),'2 impacts · 1 porte brisée · 1 vitre brisée');
  advanceDay(state,5,room);
  assert.equal(damageSummary(state.report),'Aucun impact signalé');
});
