import assert from 'node:assert/strict';
import test from 'node:test';
import { CityCareer, CONTRACTS, normalizeCareer, rallyUnlocked } from '../demo/game/city-career.mjs';

function route(kind) {
  const gates = Array.from({length:CONTRACTS[kind].stops},(_,i)=>[.505+i/1e6,.35]);
  return {gates,route:gates,meters:135};
}

test('a delivery pays once, checks that the car is stopped, and pauses until dawn',()=>{
  const career=new CityCareer();
  assert.equal(career.start('courier',route('courier')),true);
  const driving={phase:'day',distance:2,driving:true,speed:14};
  assert.equal(career.tick(.15,driving),null);
  const remaining=career.state.active.remaining;
  assert.equal(career.tick(.2,{...driving,phase:'night',speed:0}),null);
  assert.equal(career.state.active.remaining,remaining);
  assert.deepEqual(career.tick(.2,{...driving,speed:8}),{passed:1});

  const resumed=new CityCareer(career.snapshot());
  const stop={...driving,speed:0};
  assert.deepEqual(resumed.tick(.2,stop),{earned:174,bonus:29});
  assert.equal(resumed.tick(.2,stop),null);
  assert.equal(resumed.state.credits,249);
  assert.equal(resumed.state.jobs,1);
});

test('night bounties reset each night and the finale requires jobs, a car and a bounty',()=>{
  const career=new CityCareer({...normalizeCareer(),jobs:3});
  assert.equal(career.start('rally',route('rally')),false);
  assert.equal(career.garage('traverse'),false);
  assert.equal(career.hunt(0).earned,45);
  assert.equal(career.hunt(0).earned,45);
  assert.equal(career.hunt(1).bonus,0);
  assert.equal(career.hunt(1).earned,45);
  assert.equal(career.hunt(1).bonus,135);
  assert.equal(career.state.hunts,1);
  assert.equal(career.garage('traverse'),true);
  assert.equal(rallyUnlocked(career.state),true);
  assert.equal(career.start('rally',route('rally')),true);
  for(let i=0;i<7;i++)career.tick(.1,{phase:'day',distance:2,driving:true,speed:15});
  assert.equal(career.snapshot().finished,true);
});

test('invalid saved waypoints and unowned selected cars are ignored',()=>{
  const malformed={...route('pickup'),kind:'pickup',remaining:3,index:0};
  malformed.gates[1]=[Infinity,.3];
  const career=normalizeCareer({credits:125,owned:['invalid'],ride:'aster',active:malformed});
  assert.deepEqual(career.owned,['elan']);
  assert.equal(career.ride,'elan');
  assert.equal(career.active,undefined);
  assert.equal(career.credits,125);
});

test('a taxi loses the comfort bonus only for impacts with a passenger aboard',()=>{
  const career=new CityCareer();
  const arrival={phase:'day',distance:1,driving:true,speed:0};
  assert.equal(career.start('taxi',route('taxi')),true);
  assert.equal(career.bumpPassenger(),false);
  assert.deepEqual(career.tick(.2,arrival),{passed:1});
  assert.equal(career.bumpPassenger(),true);
  assert.equal(career.bumpPassenger(),false);
  const resumed=new CityCareer(career.snapshot());
  assert.deepEqual(resumed.tick(.2,arrival),{earned:170,bonus:0});
  assert.equal(resumed.start('taxi',route('taxi')),true);
  resumed.tick(.2,arrival);
  assert.deepEqual(resumed.tick(.2,arrival),{earned:215,bonus:45});
});
