import assert from 'node:assert/strict';
import test from 'node:test';
import { AnimationClip, Group, PerspectiveCamera, Vector3 } from 'three';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { streetAmbush, behindFacade } from '../../demo/game/street-ambush.mjs';
import { NightHunt } from '../../demo/game/night-hunt.mjs';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { threeLocalToEcef } from '../../src/geo/three-frame.ts';

const frame = createGeoAnchor(geodeticDegrees(1.95, 47.93, 120));
const pose = { foot: [0, 0, 0], footEcef: frame.ecef, forward: [0, 0, -1], eye: [0, 1.56, 0], target: [0, 1.56, -1] };
const clear = {
  move({ foot }, delta) {
    return { position: foot.map((value, index) => value + delta[index]), limited: false };
  },
};

function encounterAt(...points) {
  const animations = ['attack', 'scratch', 'death', 'notice', 'recoil', 'sleep'].map(name => new AnimationClip(name, 1, []));
  const hunt = new NightHunt({ scene: new Group(), animations }, new Group());
  for (const point of points) {
    hunt.queueEncounter();
    const zombie = hunt.encounters.at(-1);
    zombie.position = threeLocalToEcef(point, frame);
    zombie.model.position.fromArray(point);
    zombie.model.visible = true;
    zombie.play('sleep');
  }
  return hunt;
}

test('pulse follows the camera, interrupts a bite and shares its cooldown with the bat', () => {
  const camera = new PerspectiveCamera();
  camera.position.set(.72, 2, 4);
  camera.lookAt(.56, 1.25, 0);
  const hunt = encounterAt([0, 0, -.85], [0, 0, -6], [0, 0, 1]);
  const [biting, farther, behind] = hunt.encounters;
  biting.play('attack');
  const result = hunt.strike(pose, frame, clear, 'pulse', camera);
  assert.equal(result.hits, 1);
  assert.equal(result.killed, false);
  assert.equal(result.target.z, -.85);
  assert.equal(biting.state, 'recoil');
  assert.equal(biting.health, 1);
  assert.equal(farther.health, 3);
  assert.equal(behind.health, 3);
  assert.equal(hunt.strike(pose, frame, clear, 'bat', camera), null);
});

test('a pulse selects the nearest centered zombie and alerts nearby sleepers', () => {
  const hunt = encounterAt([0, 0, -22], [.41, 0, -5], [0, 0, -13], [22, 0, -4], [40, 0, 0]);
  const result = hunt.strike(pose, frame, clear, 'pulse');
  assert.equal(result.target.z, -13);
  assert.deepEqual(hunt.encounters.map(zombie => zombie.health), [3, 3, 1, 3, 3]);
  assert.equal(hunt.encounters[3].pendingNoise.range, 36);
  assert.equal(hunt.encounters[4].pendingNoise, undefined);
});

test('a pulse cannot pass through an obstruction from either camera or player', () => {
  const camera = new PerspectiveCamera();
  camera.position.set(.72, 1.5, 4);
  camera.lookAt(0, 1.3, -9);
  for (const blockedCamera of [true, false]) {
    const physics = {
      move(body, delta) {
        return (body.foot[2] > 1) === blockedCamera ? { limited: true } : clear.move(body, delta);
      },
    };
    const hunt = encounterAt([0, 0, -9]);
    assert.equal(hunt.strike(pose, frame, physics, 'pulse', camera).missed, true);
    assert.equal(hunt.encounters[0].health, 3);
  }
});

test('an off-target pulse still makes noise, with no hits past its range', () => {
  const hunt = encounterAt([0, 0, -33], [2, 0, -6], [0, 0, 1]);
  assert.equal(hunt.strike(pose, frame, clear, 'pulse').missed, true);
  assert.ok(hunt.encounters.every(zombie => zombie.pendingNoise && zombie.health === 3));
});

test('a bat sweep covers up to three in front and counts every kill, while unarmed hits only one', () => {
  for (const equipped of [true, 'bat', false, null]) {
    const hunt = encounterAt([0, 0, -1], [.8, 0, -1], [-.8, 0, -1], [0, 0, -2], [0, 0, .9]);
    for (const zombie of hunt.encounters) zombie.health = 2;
    const result = hunt.strike(pose, frame, clear, equipped);
    assert.equal(result.hits, equipped ? 3 : 1);
    assert.equal(result.kills, equipped ? 3 : 0);
    assert.deepEqual(hunt.encounters.map(zombie => zombie.health), equipped ? [0, 0, 0, 2, 2] : [1, 2, 2, 2, 2]);
  }
});

const night = { phase: 'night', time: 600, cycle: 0 };
const pavement = { ...clear, raycast: origin => ({distance:origin[1],normal:[0,1,0]}), hasSupport: () => true };
const scheme = new MercatorCellScheme();
const block = {id:'corner',outer:[[-6,0,-15],[6,0,-15],[6,0,-6],[-6,0,-6]],baseY:0,height:4,holes:[]};

function street(buildings = [block]) {
  const id = scheme.getCellAt(frame.geodetic, 16);
  const road = {bundle:{packet:{anchor:frame,id}},cell:{root:{visible:true}},buildings:{buildings}};
  const detail = {road,stage:'ready',hasWalls:true,building:{mesh:{visible:true},renderedBuildings:buildings,doors:[]}};
  const camera = new PerspectiveCamera(65,1.5,.1,100);
  camera.position.fromArray(pose.eye);
  return {detail,camera,doors:[],grounded:true,records:new Map([[scheme.getStableKey(id),detail]])};
}

test('night places a sleeper beyond the facade even within the camera frustum, for either winding', () => {
  for (const outer of [block.outer, [...block.outer].reverse()]) {
    const hunt = encounterAt();
    const context = street([{...block,outer}]);
    hunt.update(.02,night,pose,frame,pavement,context);
    const zombie = hunt.encounters[0];
    const point = zombie.model.position;
    assert.ok(point.z < -15 && Math.abs(point.x) < 6);
    assert.ok(point.distanceTo(new Vector3()) >= 10);
    assert.equal(hunt.offCamera(point),false);
    assert.equal(zombie.state,'sleep');
    assert.equal(zombie.engaged,false);
    hunt.dispose();
  }
});

test('the entire sleeper must fit behind solid wall, including the animated arms and head', () => {
  const wall = {a:[-5,0,-10],dx:1,dz:0,length:10,bottomA:0,bottomB:0,top:4,openings:[]};
  const here = [0,.02,-11];
  assert.ok(behindFacade(wall,pose.eye,here));
  assert.ok(!behindFacade({...wall,top:1.55},pose.eye,here));
  assert.ok(!behindFacade(wall,pose.eye,[4.7,.02,-11]));
  assert.ok(!behindFacade(wall,pose.eye,[0,-.8,-11]));
  assert.ok(!behindFacade(wall,[0,1.6,-10.5],here));
  // An off-centre gap intersects the silhouette but misses a centre ray.
  assert.ok(!behindFacade({...wall,openings:[{left:.55,right:.62}]},pose.eye,here));
});

test('camera peeking over the building, open door spans and fading cells cannot conceal a spawn', () => {
  const {detail,records,camera} = street();
  const sites = reveal => streetAmbush(records,frame,pose,camera,0,reveal);
  assert.ok(sites().corners.length);
  camera.position.y = 95;
  assert.equal(sites().corners.length,0);
  camera.position.y = 1.56;
  detail.building.doors.push({building:block,collision:{edge:0,left:0,right:1}});
  assert.ok(sites().corners.every(({point})=>point.z > -15));
  // The other two walls are still usable until their openings are present.
  for (const edge of [1,3]) detail.building.doors.push({building:block,collision:{edge,left:0,right:1}});
  assert.equal(sites().corners.length,0);
  detail.building.doors.length=0;
  const fading = sites({settled:()=>false});
  assert.equal(fading.corners.length,0);
  assert.ok(!fading.outside(new Vector3(1,0,1)));
  detail.road.cell.root.visible = false;
  assert.equal(sites().corners.length,0);
  detail.road.cell.root.visible = true;
  detail.stage = 'waiting';
  assert.ok(!sites().outside(new Vector3(1,0,1)));
});

test('the open ground fallback stays off camera, outside all footprints and on supported terrain', () => {
  const hunt = encounterAt();
  const context = street([]);
  hunt.update(.02,night,pose,frame,pavement,context);
  assert.ok(hunt.encounters[0].position && hunt.offCamera(hunt.encounters[0].model.position));
  const surrounding = {...block,outer:[[-36,0,-36],[36,0,-36],[36,0,36],[-36,0,36]]};
  const closed = encounterAt();
  closed.update(.02,night,pose,frame,pavement,street([surrounding]));
  assert.ok(!closed.encounters[0].position);
  const voidHunt = encounterAt();
  voidHunt.update(.02,night,pose,frame,{...pavement,hasSupport:()=>false},street());
  assert.ok(!voidHunt.encounters[0].position);
  for (const active of [hunt,closed,voidHunt]) active.dispose();
});

test('a narrow passage needs clearance for a sleeping body on both sides', () => {
  const {records,camera} = street();
  const {outside} = streetAmbush(records, frame, pose, camera, 0);
  assert.equal(outside(new Vector3(0,0,-5.4)),false);
  assert.equal(outside(new Vector3(0,0,-5)),true);
});

test('empty visible terrain accepts sleepers, but never when a building packet is still pending', () => {
  const {records,camera,detail} = street();
  const road = detail.road;
  const roads = new Map([[records.keys().next().value,road]]);
  const {outside} = streetAmbush(new Map(), frame, pose, camera, 0, undefined, roads);
  const point = new Vector3(0,0,10);
  assert.equal(outside(point),false);
  delete road.buildings;
  assert.ok(outside(point));
  road.cell.root.visible = false;
  assert.equal(outside(point),false);
});

test('moving on to another block recycles only distant off-screen sleepers', () => {
  const hunt = encounterAt([0,0,-45],[0,0,32],...Array.from({length:10},(_,i)=>[i*4,0,45]));
  hunt.cycle = 0;
  hunt.nextSpawn = 0;
  const keep = hunt.encounters.slice(0,2);
  hunt.update(0,night,pose,frame,pavement,street());
  assert.deepEqual(hunt.encounters,keep);
  hunt.dispose();
});

test('a dark alley stays quiet until line of sight opens, with one spatial cue on wake', () => {
  const context = street();
  const hunt = encounterAt();
  const notices = [];
  hunt.onNotice = (...args) => notices.push(args);
  const hidden = {...pavement,move: (body,delta)=> delta[2] ? {limited:true} : clear.move(body,delta)};
  hunt.update(.02,night,pose,frame,hidden,context);
  const sleeper = hunt.encounters[0];
  const point = sleeper.model.position;
  const foot = [point.x+Math.sin(sleeper.yaw)*4,point.y,point.z+Math.cos(sleeper.yaw)*4];
  const passerby = {...pose,foot,footEcef:threeLocalToEcef(foot,frame)};
  sleeper.visionDelay = 0;
  hunt.update(.02,night,passerby,frame,{...pavement,move:()=>({limited:true})},context);
  assert.equal(sleeper.state,'sleep');
  assert.equal(notices.length,0);
  sleeper.visionDelay = 0;
  hunt.update(.02,night,passerby,frame,pavement,context);
  hunt.update(.02,night,passerby,frame,pavement,context);
  assert.equal(sleeper.state,'notice');
  assert.ok(sleeper.engaged);
  assert.equal(notices.length,1);
  assert.ok(Math.abs(notices[0][0]) > .95);
  hunt.dispose();
});

import { CarAlarm } from '../../demo/game/car-alarm.mjs';
import { normalizeShelter } from '../../demo/game/shelter-state.mjs';

test('running past an armed car attracts the dead to the original car, once per save',()=>{
  const alarm=new CarAlarm(), state={seed:42}, clock={time:511,cycle:0};
  const key='web-mercator/19/230114/123154';
  const car={body:'cab',position:[-2,0,1],seed:42};
  const records=[{stage:'ready',road:{cell:{root:{visible:true}},bundle:{packet:{anchor:frame}}},
    key,trees:{vehicles:[car]}}];
  const camera=new PerspectiveCamera(), sounds=[];
  const update=(running,taken=new Map())=>alarm.update(.3,clock,pose,frame,clear,camera,records,
    {taken},state,running,(...args)=>sounds.push(args));
  update(false);
  assert.equal(alarm.active,undefined);
  update(true,new Map([[key+':42',{}]]));
  assert.equal(alarm.active,undefined);
  update(true);
  assert.deepEqual(update(false),threeLocalToEcef(car.position,frame));
  assert.ok(sounds[0][0]<0);
  assert.equal(update(false),undefined);
  clock.time+=10;
  update(false);
  assert.equal(alarm.active,null);
  assert.deepEqual(normalizeShelter(state).alarms,[key+':42']);
  alarm.delay=0;
  update(true);
  assert.equal(alarm.active,null);
});

test('a dark street hides a distant survivor from a sleeper until the power returns',()=>{
  const hunt=encounterAt([0,0,-13]), zombie=hunt.encounters[0];
  hunt.cycle=night.cycle;
  hunt.nextSpawn=10;
  zombie.yaw=0;
  zombie.visionDelay=0;
  hunt.update(.02,night,pose,frame,pavement,{...street([]),sight:.69});
  assert.equal(zombie.state,'sleep');
  zombie.visionDelay=0;
  hunt.update(.02,night,pose,frame,pavement,{...street([]),sight:1});
  assert.equal(zombie.state,'notice');
  hunt.dispose();
});

test('blows alert other walkers without masking the original sound for the attacker',()=>{
  const hunt=encounterAt([0,0,1],[0,0,3]);
  const [first,other]=hunt.encounters;
  first.doorStrike='building/1/studio/1';
  const sound=threeLocalToEcef([0,0,.4],frame);
  hunt.disturb(sound,12,first.doorStrike);
  assert.equal(first.pendingNoise,undefined);
  assert.equal(other.pendingNoise.position,sound);
  hunt.disturb(pose.footEcef,15);
  assert.equal(first.pendingNoise.position,pose.footEcef);
  hunt.dispose();
});

test('each summons is audible from the correct floor and direction even after waking',()=>{
  const hunt=encounterAt([3,3,-4],[8,0,1]);
  hunt.cycle=0;
  hunt.nextSpawn=80;
  const [caller,listener]=hunt.encounters;
  const heard=[],alarms=[];
  hunt.onNotice=(...args)=>heard.push(args);
  caller.kind='screamer';
  caller.engaged=true;
  caller.update=listener.update=()=>{};
  listener.disturb=(position,radius)=>alarms.push([position,radius]);
  const context=street();
  context.camera.rotation.x=.8;
  const step=(physics=pavement)=>hunt.update(.08,night,pose,frame,physics,context);
  hunt.noticeDelay=.5;
  step();
  assert.equal(heard.length,1);
  assert.equal(heard[0][4],true);
  assert.equal(heard[0][5],'screamer');
  assert.ok(heard[0][0]>.49&&heard[0][3]<-.6&&heard[0][6]>.49);
  assert.ok(Math.abs(Math.hypot(heard[0][0],heard[0][3],heard[0][6])-1)<1e-6);
  assert.deepEqual(alarms,[[caller.position,34]]);
  for(let i=0;i<148;i++)step();
  assert.equal(heard.length,1);
  context.camera.rotation.set(0,Math.PI,0);
  for(let i=0;i<4;i++)step(clear);
  assert.equal(heard.length,2);
  assert.equal(alarms.length,2);
  assert.ok(heard[1][0]<-.49&&heard[1][3]>.6&&!heard[1][4]);
  caller.health=0;
  caller.callIn=0;
  step();
  assert.equal(heard.length,2);
  assert.equal(alarms.length,2);
  hunt.dispose();
});

import { prepareZombie } from '../../demo/game/zombie.mjs';
test('the first infected skin uses the configured scene and never mounts an extra actor',async()=>{
  const scene=new Group(),skin={isSkinnedMesh:true,material:{}};
  const calls=[];
  const view={scene,camera:new PerspectiveCamera(),renderer:{
    async compileAsync(source,camera,world){calls.push([camera===view.camera,world===scene]);},
  },warmMeshes(meshes){calls.push(meshes);}};
  const template={traverse(fn){fn(skin);fn({});}};
  await prepareZombie(view,template);
  assert.deepEqual(calls,[[true,true],[skin]]);
  const next=prepareZombie(view,template);
  view.disposed=true;
  await next;
  assert.equal(calls.length,3);
  assert.equal(scene.children.length,0);
});
