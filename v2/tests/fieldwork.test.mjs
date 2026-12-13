import test from 'node:test';
import assert from 'node:assert/strict';
import { alarmStress, begin, complete, crafts, installations, remainingBoards, live, needs, salvage, tend, thirstAfter, workTick } from '../demo/game/fieldwork.mjs';
import { expeditionState, registerBase, takeImpact } from '../demo/game/expedition.mjs';
import { normalizeShelter } from '../demo/game/shelter-state.mjs';
import { normalizeFleet } from '../demo/game/fleet-save.mjs';

const foot={xMeters:6378137,yMeters:0,zMeters:0};
const context=()=>({foot,room:'house',base:registerBase(expeditionState(),'house',foot),safe:true});
test('crafts charge at completion once, including aborted jobs, changed stock and a different base',()=>{
  const ctx=context(),record={inventory:{items:{cloth:2,wood:2}}};
  const items=record.inventory.items;
  const job=begin(crafts.bandage,ctx,items);
  assert.equal(workTick(job,.1,{...foot,yMeters:1}),'cancel');
  assert.equal(complete(job,ctx,record),false);
  assert.equal(items.cloth,2);
  const retry=begin(crafts.bandage,ctx,items);
  for(let i=0;i<12;i++)workTick(retry,.25,foot);
  assert.equal(complete(retry,ctx,record),true);
  assert.equal(complete(retry,ctx,record),false);
  assert.deepEqual(items,{bandage:1,wood:2});
  const locker=begin(crafts.locker,ctx,items);
  locker.left=0;
  assert.equal(complete(locker,{...ctx,base:{...ctx.base,id:'house2'}},record),false);
  const broken=begin(crafts.locker,ctx,items);
  broken.left=0;
  items.wood=1;
  assert.equal(complete(broken,ctx,record),false);
  assert.equal(items.wood,1);
});
test('old stocks migrate, collectors depend on rain, lighting needs charge, home data is local',()=>{
  const s=normalizeShelter({seed:0,expedition:{version:1,bases:[{id:'house',at:foot,stock:{wood:1}}]}});
  const b=s.expedition.bases[0];
  assert.equal(s.expedition.version,2);
  assert.equal(b.stock.wood,1);
  b.gear=installations({rain:true,lamp:true,solar:true,garden:true});
  const w={rain:0,wind:.1,snow:0,fog:0};
  tend(b,w,true,100);
  assert.ok(b.gear.charge>0);
  assert.equal(b.stock.water,undefined);
  tend(b,{...w,rain:1},false,110);
  assert.equal(b.stock.water,1);
  assert.equal(normalizeShelter(s).expedition.bases[0].stock.water,1);
  assert.equal(b.gear.growth,.11);
});
test('frost, wounds, fatigue, stress and exertion subside in a secured shelter',()=>{
  const n=needs({wound:.71}),weather={wind:.8,rain:0,snow:1};
  for(let i=0;i<3000;i++)live(n,.1,{inside:false,driving:false,night:true,running:true,safe:false,weather});
  assert.ok(n.stress>.5&&n.cold>.9&&n.hunger>.3&&n.sleep>.2);
  for(let i=0;i<3000;i++)live(n,.1,{inside:true,driving:false,night:true,running:false,safe:true,weather});
  assert.ok(n.wound<.5&&n.stress===0&&n.cold<.01&&n.sleep===0);
  assert.equal(needs({wound:Infinity}).wound,0);
});
test('cargo persists under the same vehicle identity with bounded parts, charges and wear',()=>{
  const car={id:'web-mercator/16/121/123:1204',body:'estate',lon:1,lat:48,alt:123,heading:1,roll:0,tilt:0,
    fuel:.4,condition:.8,battery:.5,tyres:.6,cargo:{stock:{wood:3,cloth:-1,unknown:50},searched:true}};
  const fleet=normalizeFleet([car,car]);
  assert.equal(fleet.length,1);
  assert.deepEqual(fleet[0].cargo,{stock:{wood:3},searched:true});
  assert.equal(fleet[0].tyres,.6);
  assert.equal(fleet[0].battery,.5);
});
test('store shelves and school desks vary by location and remain deterministic',()=>{
  const supplies=new Set();
  for(let i=0;i<40;i++){
    const args=[8,'school'+i,3,'schoolDesk','school',1,0];
    const found=salvage(...args);
    assert.equal(found,salvage(...args));
    supplies.add(found);
  }
  assert.deepEqual(supplies,new Set(['cells','cloth','bandage']));
});

import {archetype,hordeSize,Sectors} from '../demo/game/sector-horde.mjs';
test('horde membership balances across unloading, death, shifts of origin, dawn and a reload',()=>{
  const sectors=new Sectors(7,foot),initial=hordeSize(7);
  const remote={...foot,yMeters:150};
  assert.ok(initial>hordeSize(6));
  const tickets=Array.from({length:initial+1},()=>sectors.take(foot,220));
  assert.equal(tickets.pop(),undefined);
  assert.equal(sectors.busy.reduce((a,b)=>a+b),initial);
  sectors.release(tickets[0],true);
  sectors.release(tickets[0],true);
  tickets.slice(1).forEach(t=>sectors.release(t,false,foot));
  assert.equal(sectors.take(remote),undefined);
  for(let second=0;second<55;second++)sectors.tick(1,remote);
  assert.ok(sectors.take(remote));
  const loaded=new Sectors(7,remote,null,sectors.snapshot());
  assert.equal(loaded.groups.reduce((n,g)=>n+g.left,0),initial-1);
  assert.equal(new Sectors(8,foot,null,loaded.snapshot()).groups.reduce((n,g)=>n+g.left,0),hordeSize(8));
  assert.equal(new Set(Array.from({length:12},(_,i)=>archetype(7,i))).size,7);
});

test('cold protection takes effect when worn and the same garment cannot be crafted twice',()=>{
  const ctx=context(),record={inventory:{items:{cloth:4}}};
  const sew=()=>begin(crafts.knit,ctx,record.inventory.items);
  const a=sew(),b=sew();
  a.left=b.left=0;
  assert.ok(complete(a,ctx,record));
  assert.equal(record.clothes.knit,'on');
  assert.equal(complete(b,ctx,record),false);
  assert.equal(record.inventory.items.cloth,2);
  const dressed=needs(),plain=needs(),weather={snow:1,wind:0,rain:0};
  for(let i=0;i<300;i++){
    live(dressed,.25,{weather,insulated:true});
    live(plain,.25,{weather});
  }
  assert.ok(dressed.cold<.62&&plain.cold>.62);
});

test('partly depleted lamp accepts one new cell',()=>{
  const ctx=context(),record={inventory:{items:{cells:2}}};
  ctx.base.gear=installations({lamp:true,charge:.24});
  const job=begin(crafts.charge,ctx,record.inventory.items);
  job.left=0;
  assert.ok(complete(job,ctx,record));
  assert.equal(ctx.base.gear.charge,1);
  assert.equal(record.inventory.items.cells,1);
  assert.equal(begin(crafts.charge,ctx,record.inventory.items),undefined);
});

import {roofPad,roofEquipment,equipmentParts} from '../demo/buildings/refuge-equipment.mjs';
test('roof attachments stay on simple decks, entirely inside the lot',()=>{
  const shell={floors:1,baseY:2,height:4,roofStyle:'flat',roofHeight:.21,
    outer:[[0,0,0],[6,0,0],[6,0,6],[0,0,6]],holes:[]};
  const pad=(changes={},camp=[3,0,3])=>roofPad({building:{...shell,...changes},shelter:{camp}});
  assert.deepEqual(pad(),[3,6.21,3]);
  assert.deepEqual(pad({roofStyle:'terrace'}),[3,6,3]);
  for(const data of [{roofStyle:'gable'},{holes:[[]]},{storeyStep:{}},{floors:4},{roofFitted:true}]){
    assert.equal(pad(data),undefined);
  }
  assert.equal(pad({},[1,0,3]),undefined);
  const kit=equipmentParts((...args)=>args);
  for(const {kind,x,z,size} of roofEquipment){
    assert.ok(size.every(v=>v>0));
    for(const [w,,d,u,,v] of kit[kind])assert.ok(Math.hypot(Math.abs(u+x)+w/2,Math.abs(v+z)+d/2)<1.62);
  }
});

test('full heat leaves three minutes for a sprint and a cool shelter preserves water',()=>{
  let hot=0,walking=0,inside=0;
  for(let i=0;i<1800;i++){
    hot=thirstAfter(hot,.1,1,true);
    walking=thirstAfter(walking,.1,1,false);
    inside=thirstAfter(inside,.1,0,false);
  }
  assert.ok(hot<.63&&hot>walking&&walking>inside);
  assert.ok(thirstAfter(hot,30,1,true)>.63);
  assert.equal(thirstAfter(.99,22,1,true),1);
});

test('window damage is local, independent of braces, persistent and repairable',()=>{
  let state=expeditionState(),base=registerBase(state,'house',foot);
  const a='house/pane/0/420',b='house/pane/1/80';
  const record={inventory:{items:{wood:4,parts:2}}};
  const boards=()=>{
    const ctx={base,foot,room:'house',paneCount:2};
    const job=begin(crafts.shutters,ctx,record.inventory.items);
    assert.ok(job);
    for(let i=0;i<20;i++)workTick(job,.25,foot);
    assert.ok(complete(job,ctx,record));
    assert.ok(!complete(job,ctx,record));
  };
  assert.equal(begin(crafts.shutters,{base,paneCount:0,foot},record.inventory.items),undefined);
  boards();
  base.braces=3;
  assert.ok(takeImpact(state,'house'));
  assert.equal(remainingBoards(base.gear,a),2);
  assert.ok(!takeImpact(state,'house','other/pane/1/80'));
  assert.ok(takeImpact(state,'house',a));
  state=expeditionState(JSON.parse(JSON.stringify(state)));
  base=state.bases[0];
  assert.equal(remainingBoards(base.gear,a),1);
  assert.ok(takeImpact(state,'house',a));
  assert.ok(!takeImpact(state,'house',a));
  assert.equal(remainingBoards(base.gear,a),0);
  assert.equal(remainingBoards(base.gear,b),2);
  assert.equal(base.braces,2);
  boards();
  assert.equal(remainingBoards(base.gear,a),2);
  assert.deepEqual(record.inventory.items,{});
  assert.equal(remainingBoards(installations({shutters:true,wear:.5}),a),1);
});

test('stress follows audible events, builds once outdoors and recovers in a closed refuge',()=>{
  const weather={snow:0,rain:0,wind:0},street=needs(),room=needs();
  const situation={weather,night:true,running:false,inside:false,safe:false};
  const warnings=[];
  for(let i=0;i<3000;i++){
    const warning=live(street,.1,situation);
    if(warning)warnings.push(warning);
    live(room,.1,{...situation,inside:true});
  }
  assert.equal(warnings.length,1);
  assert.match(warnings[0],/Stress/);
  assert.ok(room.stress<.5&&street.stress>.9);
  const close=needs({stress:.6}),behind=needs({stress:.6});
  assert.equal(alarmStress(close,'screamer',4),true);
  assert.equal(alarmStress(behind,'screamer',4,true),false);
  assert.ok(close.stress>behind.stress&&behind.stress>.6);
  const unchanged=behind.stress;
  alarmStress(behind,'walker',30);
  alarmStress(behind,'screamer',Number.NaN);
  assert.equal(behind.stress,unchanged);
  alarmStress(close,'breach');
  assert.equal(close.stress,1);
  for(let i=0;i<1200;i++)live(close,.1,{...situation,inside:true,safe:true});
  assert.equal(close.stress,0);
});

test('chair work rechecks the exact room and slot, charges once and leaves the cot preferable',()=>{
  let repairs=0;
  const ctx={...context(),chair:0,fixChair:()=>++repairs===1},items={parts:2},record={inventory:{items},needs:needs()};
  const job=()=>({...begin(crafts.chair,ctx,items),left:0});
  assert.equal(begin(crafts.chair,{...ctx,driving:true},items),undefined);
  assert.equal(complete(job(),{...ctx,room:'other'},record),false);
  assert.equal(complete(job(),{...ctx,chair:1},record),false);
  assert.equal(complete(job(),{...ctx,fixChair:()=>false},record),false);
  assert.equal(items.parts,2);
  const once=job();
  assert.ok(complete(once,ctx,record));
  assert.equal(complete(once,ctx,record),false);
  assert.equal(repairs,1);
  assert.equal(items.parts,1);
  for(const [seat,cot,sleep] of [[false,false,.55],[true,false,.25],[true,true,0]]){
    record.needs.sleep=1;
    ctx.base.gear.cot=cot;
    assert.ok(complete({...begin(crafts.rest,ctx,items),left:0},{...ctx,seat},record));
    assert.equal(record.needs.sleep,sleep);
  }
});
