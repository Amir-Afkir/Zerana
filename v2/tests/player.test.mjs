import test from 'node:test';
import assert from 'node:assert/strict';
import { geodeticDegrees } from '../dist/geo/geodetic.js';
import { degrees, meters } from '../dist/geo/units.js';
import { createGeoAnchor } from '../dist/geo/enu.js';
import { ecefToGeodetic } from '../dist/geo/ecef.js';
import { ecefToThreeLocal, threeLocalToEcef } from '../dist/geo/three-frame.js';
import { frameTransform, transformPoint } from '../dist/geo/floating-origin.js';
import { rotate } from '../dist/geo/linear.js';
import { closestPoint, rayTriangle, segmentTriangle, TriangleIndex } from '../dist/physics/geometry.js';
import { TerrainPhysics, COLLISION } from '../dist/physics/terrain-physics.js';
import { MetricPlayer, PLAYER } from '../dist/runtime/metric-player.js';
import { FixedClock } from '../dist/runtime/fixed-clock.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { terrainPatchCells } from '../dist/world/terrain-patch.js';

const geo=(lon=0,lat=0,h=0)=>geodeticDegrees(degrees(lon),degrees(lat),meters(h));
const anchor=createGeoAnchor(geo());
const xyz=p=>[p.xMeters,p.yMeters,p.zMeters];
const distance=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
const idle={forward:0,right:0,sprint:false,jump:false};
function packet(vertices,indices=[0,2,1,1,2,3],origin=anchor){
  return {anchor:origin,positions:new Float32Array(vertices),indices:new Uint16Array(indices),
    altitudeAuthority:'ellipsoidal',verticalReference:'ELLIPSOIDAL_WGS84'};
}
function plane(size=100,slope=0){return packet([-size,-size*slope,-size,size,size*slope,-size,-size,-size*slope,size,size,size*slope,size]);}
function setup(packets=[plane()],foot=[0,0,0]){
  const physics=new TerrainPhysics(packets,anchor),player=new MetricPlayer(threeLocalToEcef(foot,anchor),anchor,physics);
  return {physics,player};
}
const capsule=(foot=[0,.015,0])=>({foot,up:[0,1,0],height:1.8,radius:.3});
const floorTriangle={a:[-20,0,-20],b:[-20,0,20],c:[20,0,-20]};

test('closest points cover triangle face, edge and vertex',()=>{
  assert.deepEqual(closestPoint([0,5,-5],floorTriangle),[0,0,-5]);
  assert.deepEqual(closestPoint([-21,5,-21],floorTriangle),[-20,0,-20]);
  assert(distance(closestPoint([20,2,20],floorTriangle),[0,0,0])<1e-12);
});
test('capsule axis through face and degenerate sphere axis',()=>{
  assert.equal(segmentTriangle([0,2,-5],[0,-2,-5],floorTriangle).distance,0);
  assert.equal(segmentTriangle([0,2,-5],[0,2,-5],floorTriangle).distance,2);
  assert.deepEqual(segmentTriangle([0,2,-5],[0,3,-5],floorTriangle).normal,[0,1,0]);
});
test('support rays tolerate a shared edge gap without widening capsule contacts',()=>{
  const origin=[0,2,1e-5], direction=[0,-1,0];
  assert.equal(rayTriangle(origin,direction,floorTriangle),null);
  assert.equal(rayTriangle(origin,direction,floorTriangle,2e-5),2);
  assert.ok(segmentTriangle(origin,[0,-2,1e-5],floorTriangle).distance>0);
});
test('BVH rejects malformed, non-finite and degenerate geometry',()=>{
  assert.throws(()=>new TriangleIndex(new Float32Array([NaN,0,0]),new Uint16Array([0,0,0])));
  assert.throws(()=>new TriangleIndex(new Float32Array(9),new Uint16Array([0,1,2])));
  assert.throws(()=>new TriangleIndex(new Float32Array(9),new Uint16Array([0,1,20])));
});
test('sweep seats a capsule above a plane at its declared skin',()=>{
  const world=new TerrainPhysics([plane()],anchor),result=world.move(capsule([0,10,0]),[0,-20,0]);
  assert(Math.abs(result.position[1]-COLLISION.skinMeters)<2e-6);
  assert.equal(result.limited,false);assert(result.normals.some(n=>n[1]>.999999));
});
test('continuous sweep cannot tunnel through a thin wall at 100 m motion',()=>{
  const wall=packet([1,-10,-10,1,10,-10,1,-10,10,1,10,10]);
  const world=new TerrainPhysics([plane(),wall],anchor),hit=world.move(capsule(),[100,0,0]);
  assert(Math.abs(hit.position[0]-(1-.3-.015))<2e-6);assert.equal(hit.limited,false);
});
test('capsule slides along a wall without penetrating the floor',()=>{
  const wall=packet([1,-10,-10,1,10,-10,1,-10,10,1,10,10]);
  const world=new TerrainPhysics([plane(),wall],anchor),hit=world.move(capsule(),[5,-1,5]);
  assert(hit.position[0]<=.685002);assert(Math.abs(hit.position[2]-5)<1e-5);assert(hit.position[1]>=.014999);
});
test('two-wall corner stops both horizontal components',()=>{
  const x=packet([1,-10,-10,1,10,-10,1,-10,10,1,10,10]);
  const z=packet([-10,-10,1,-10,10,1,10,-10,1,10,10,1]);
  const world=new TerrainPhysics([plane(),x,z],anchor),hit=world.move(capsule(),[5,-1,5]);
  assert(hit.position[0]<=.685002 && hit.position[2]<=.685002);
});
test('sphere camera sweep uses the same continuous collision contract',()=>{
  const world=new TerrainPhysics([plane()],anchor);
  const hit=world.move({foot:[0,1,0],up:[0,1,0],height:.3,radius:.15},[0,-5,0]);
  assert(Math.abs(hit.position[1]-.015)<2e-6);
});
test('motion rejects invalid direction, units and excessive distance',()=>{
  const world=new TerrainPhysics([plane()],anchor);
  assert.throws(()=>world.move({...capsule(),up:[0,2,0]},[0,0,0]));
  assert.throws(()=>world.move(capsule(),[101,0,0]));
  assert.throws(()=>world.move({...capsule(),height:.2},[0,0,0]));
  assert.throws(()=>world.raycast([0,0,0],[0,1,0],Infinity));
});
test('collider copies remain valid after visual buffers are mutated',()=>{
  const p=plane(),world=new TerrainPhysics([p],anchor);
  p.positions.fill(999);p.indices.fill(0);
  assert.equal(world.raycast([0,1,0],[0,-1,0],2).distance,1);
});
test('foot probes prefer rendered stair treads while capsule queries keep the ramp',()=>{
  const terrain=plane(),world=new TerrainPhysics([terrain],anchor);
  const ramp=new TriangleIndex(Float32Array.of(0,.16,-1,1,.4,-1,0,.16,1,1,.4,1),Uint16Array.of(0,2,1,1,2,3));
  const treads=new TriangleIndex(Float32Array.of(0,.2,-1,.5,.2,-1,0,.2,1,.5,.2,1,
    .5,.4,-1,1,.4,-1,.5,.4,1,1,.4,1),Uint16Array.of(0,2,1,1,2,3,4,6,5,5,6,7));
  const support={ treads, ramps:ramp };
  assert.equal(world.setBuildingPortals(terrain,ramp,null,support),true);
  for (const [x,height] of [[.25,.2],[.75,.4]]) {
    const origin=[x,.65,0], up=[0,1,0];
    const boot=world.raycastFootSupport(origin,up,.7);
    const ground=world.raycast(origin,[0,-1,0],.7);
    assert.ok(Math.abs((origin[1]-boot.distance)-height)<1e-6);
    assert.deepEqual(boot.normal,up);
    assert.ok(Math.abs((origin[1]-ground.distance)-(.16+.24*x))<1e-6);
  }
  const overlapping=Float32Array.of(0,.30,-1,.5,.30,-1,0,.30,1,.5,.30,1,
    .1,.2,-.5,.1,.2,.5,.4,.8,-.5);
  const faces=Uint16Array.of(0,2,1,1,2,3,4,5,6);
  const floor=new TriangleIndex(overlapping,faces);
  const adoption=TriangleIndex.adopt(floor.snapshot(),overlapping,faces);
  let adopted=adoption.next();while(!adopted.done)adopted=adoption.next();
  for (const index of [floor,adopted.value]) {
    world.setBuildingPortals(terrain,index,null,support);
    const boot=world.raycastFootSupport([.25,.65,-.25],[0,1,0],.7);
    assert.ok(Math.abs((.65-boot.distance)-.30)<1e-6,'find the flat floor under the steep face');
  }
  assert.throws(()=>world.raycastFootSupport([0,1,0],[0,1,0],Infinity));
  world.setBuildingPortals(terrain,null,null);
  assert.ok(Math.abs(world.raycastFootSupport([.75,.65,0],[0,1,0],.7).distance-.65)<1e-6);
});
test('datum authority rejects unknown and preview without explicit opt-in',()=>{
  const p={...plane(),altitudeAuthority:'preview-only',verticalReference:'UNRESOLVED_DATUM_PREVIEW'};
  assert.throws(()=>new TerrainPhysics([p],anchor),/OPT_IN/);
  assert.equal(new TerrainPhysics([p],anchor,{allowPreview:true}).altitudeAuthority,'preview-only');
  assert.throws(()=>new TerrainPhysics([{...p,altitudeAuthority:'ellipsoidal'}],anchor,{allowPreview:true}));
});
test('query and collider budgets fail closed',()=>{
  assert.throws(()=>new TerrainPhysics([],anchor));
  assert.throws(()=>new TerrainPhysics(Array(10).fill(plane()),anchor));
  const world=new TerrainPhysics([plane()],anchor);world.dispose();assert.equal(world.colliderCount,0);
  assert.equal(world.hasSupport([0,0,0],[0,1,0],.3),false);
});
test('stationary player stays grounded and does not sink or bounce',()=>{
  const {player}=setup(),initial=player.state.ecefPosition;
  for(let i=0;i<600;i++){player.step(1/60);assert.equal(player.state.grounded,true);assert.equal(player.state.collisionLimited,false);}
  assert(distance(xyz(initial),xyz(player.state.ecefPosition))<1e-5);
  assert(Object.isFrozen(player.state));
});
for(const [name,input,speed] of [['walk',{...idle,forward:1},4],['sprint',{...idle,right:1,sprint:true},7],['diagonal',{...idle,forward:1,right:1},4]]){
  test(`${name} speed is metric and diagonal input is normalized`,()=>{
    const {player}=setup(),initial=player.state.ecefPosition;
    for(let i=0;i<120;i++) player.step(1/60,input);
    assert(Math.abs(distance(xyz(initial),xyz(player.state.ecefPosition))-speed*2)<.002);
  });
}
test('jump rises, lands, and does not auto-repeat while the key is held',()=>{
  const {player}=setup();let maxHeight=0,transitions=0,previousGrounded=true;
  for(let i=0;i<240;i++){
    player.step(1/60,{...idle,jump:true});
    const s=player.state;maxHeight=Math.max(maxHeight,ecefToThreeLocal(s.ecefPosition,anchor)[1]);
    if(previousGrounded&&!s.grounded)transitions++;previousGrounded=s.grounded;
  }
  assert(maxHeight>1.1 && maxHeight<1.4);assert.equal(transitions,1);assert.equal(player.state.grounded,true);
});
test('patch boundary holds the player on loaded terrain instead of falling',()=>{
  const {player}=setup([plane(3)]);
  for(let i=0;i<300;i++)player.step(1/60,{...idle,right:1});
  const local=ecefToThreeLocal(player.state.ecefPosition,anchor);
  assert(local[0]<2.66 && local[0]>2.4);assert.equal(player.state.boundaryBlocked,true);assert.equal(player.state.grounded,true);
});
test('unsupported and steep spawns are refused',()=>{
  assert.throws(()=>setup([plane(3)],[4,0,0]),/SPAWN/);
  assert.throws(()=>setup([plane(30,Math.tan(Math.PI/3))]),/WALKABLE/);
});
test('walking up a 30-degree ramp maintains capsule clearance',()=>{
  const ramp=packet([-30,0,-20,0,0,-20,-30,0,20,0,0,20,30,Math.tan(Math.PI/6)*30,-20,30,Math.tan(Math.PI/6)*30,20],[0,2,1,1,2,3,1,3,4,4,3,5]);
  const {player}=setup([ramp],[-2,0,0]);
  for(let i=0;i<180;i++)player.step(1/60,{...idle,right:1});
  const p=ecefToThreeLocal(player.state.ecefPosition,anchor);
  assert(p[0]>5);assert(p[1]>=Math.tan(Math.PI/6)*p[0]);assert(player.state.grounded);
  const support=player.groundNormalEcef;
  assert(distance(rotate(anchor.ecefToEnu,support),[-.5,0,Math.cos(Math.PI/6)])<1e-5);
  player.rebase(createGeoAnchor(ecefToGeodetic(player.state.ecefPosition)));
  assert.deepEqual(player.groundNormalEcef,support);
  player.step(1/60,{...idle,jump:true});
  assert.equal(player.groundNormalEcef,undefined);
});
test('a prepared street curb is walkable in both directions and taller walls still block',()=>{
  const ground=plane();
  function walkable(height){
    const curb=packet([0,0,-5,0,height,-5,0,0,5,0,height,5,4,height,-5,4,height,5],
      [0,2,1,1,2,3,1,3,4,4,3,5]);
    return new TriangleIndex(curb.positions,curb.indices);
  }
  const world=new TerrainPhysics([ground],anchor,{walkable:new Map([[ground,walkable(.12)]])});
  assert.equal(world.streetTriangleCount,4);
  const player=new MetricPlayer(threeLocalToEcef([-1,0,0],anchor),anchor,world);
  for(let i=0;i<45;i++)player.step(1/60,{...idle,right:1});
  const top=ecefToThreeLocal(player.state.ecefPosition,anchor);
  assert(top[0]>1.5 && top[1]>.13,JSON.stringify(top));
  assert(player.state.grounded);
  for(let i=0;i<65;i++)player.step(1/60,{...idle,right:-1});
  const street=ecefToThreeLocal(player.state.ecefPosition,anchor);
  assert(street[0]<-1 && street[1]<.02,JSON.stringify(street));
  const wallWorld=new TerrainPhysics([ground],anchor,{walkable:new Map([[ground,walkable(.5)]])});
  const blocked=new MetricPlayer(threeLocalToEcef([-1,0,0],anchor),anchor,wallWorld);
  for(let i=0;i<45;i++)blocked.step(1/60,{...idle,right:1});
  assert(ecefToThreeLocal(blocked.state.ecefPosition,anchor)[0]<0);
});
test('sprinting diagonally up a kerb preserves tangential travel and rejects a high riser',()=>{
  const ground=plane();
  for(const height of [.12,.18,.22,.23,.5]){
    const curb=packet([0,0,-12,0,height,-12,0,0,12,0,height,12,14,height,-12,14,height,12],
      [0,2,1,1,2,3,1,3,4,4,3,5]);
    const world=new TerrainPhysics([ground],anchor,{walkable:new Map([[ground,new TriangleIndex(curb.positions,curb.indices)]])});
    for(const right of [.1,.5,1]){
      const player=new MetricPlayer(threeLocalToEcef([-.32,0,3],anchor),anchor,world);
      for(let i=0;i<80;i++)player.step(1/60,{...idle,right,forward:1,sprint:true});
      const [x,y,z]=ecefToThreeLocal(player.state.ecefPosition,anchor);
      const note=JSON.stringify({height,right,x,y,z});
      if(height<=PLAYER.stepMeters){
        assert.ok(x>.25&&z<-3&&Math.abs(y-height-COLLISION.skinMeters)<.002,note);
      }else assert.ok(x<0&&y<.045,note);
    }
  }
});
test('footprint probes use a prepared deck beyond the owning terrain bounds',()=>{
  const ground=plane(2),deck=packet([5,2,-2,9,2,-2,5,2,2,9,2,2]);
  const snapshot=new TriangleIndex(deck.positions,deck.indices).snapshot();
  const prepared=TriangleIndex.adopt(snapshot,deck.positions,deck.indices);
  let result=prepared.next();while(!result.done)result=prepared.next();
  const physics=new TerrainPhysics([ground],anchor,{walkable:new Map([[ground,result.value]])});
  assert.equal(physics.hasSupport([7,2,0],[0,1,0],.3),true);
  assert.equal(physics.hasSupport([8.8,2,0],[0,1,0],.3),false);
});
test('steep ramp cannot turn forward motion into climbing',()=>{
  const ramp=packet([0,0,-20,20,Math.tan(Math.PI/3)*20,-20,0,0,20,20,Math.tan(Math.PI/3)*20,20]);
  const {player}=setup([plane(),ramp],[-2,0,0]);
  for(let i=0;i<180;i++)player.step(1/60,{...idle,right:1});
  const p=ecefToThreeLocal(player.state.ecefPosition,anchor);assert(p[0]<.05);assert(p[1]<.1);
});
for(const fps of [30,60,144]) test(`fixed clock: two seconds at ${fps} FPS gives 120 steps`,()=>{
  const clock=new FixedClock(),{player}=setup(),start=player.state.ecefPosition;
  for(let i=0;i<fps*2;i++)clock.advance(1/fps,dt=>player.step(dt,{...idle,right:1}));
  assert.equal(clock.steps,120);assert(Math.abs(distance(xyz(start),xyz(player.state.ecefPosition))-8)<.002);
});
test('fixed clock clamps background gaps, pause discards backlog',()=>{
  const clock=new FixedClock();clock.advance(10,()=>{});assert.equal(clock.steps,6);assert.equal(clock.droppedSeconds,9.9);
  clock.advance(.005,()=>{});clock.reset();assert.equal(clock.advance(.005,()=>{}),.3);
  assert.throws(()=>clock.advance(NaN,()=>{}));assert.throws(()=>clock.advance(-1,()=>{}));
});
test('first-person camera interpolates at eye height without sweeping the third-person camera',()=>{
  const {player,physics}=setup();
  player.step(1/60,{...idle,right:1});
  player.look(.6,.15,true);
  let sweeps=0;
  const move=physics.move.bind(physics);
  physics.move=(...args)=>{sweeps++;return move(...args);};
  const pose=player.renderFirstPersonPose(.4);
  assert.equal(sweeps,0);
  assert(Math.abs(distance(pose.foot,pose.eye)-(PLAYER.heightMeters-.16))<1e-10);
  const direction=pose.target.map((component,i)=>component-pose.eye[i]);
  const pitchComponent=direction.reduce((sum,value,i)=>sum+value*pose.up[i],0);
  assert(Math.abs(pitchComponent+Math.sin(player.state.pitchRad))<1e-10);
  const thirdPerson=player.renderPose(.4);
  assert.deepEqual(pose.footEcef,thirdPerson.footEcef);
  assert.equal(sweeps,1);
});
test('500 frame changes preserve ECEF state, interpolated feet, camera and colliders',()=>{
  const {player,physics}=setup();player.step(1/60,{...idle,right:1});
  const state=player.state,pose=player.renderPose(.4),count=physics.triangleCount;
  for(let i=0;i<500;i++){
    const next=createGeoAnchor(ecefToGeodetic(threeLocalToEcef([Math.sin(i)*512,0,Math.cos(i)*512],anchor)));
    player.rebase(next);
    assert.deepEqual(player.state,state);assert.equal(physics.triangleCount,count);
    const current=player.renderPose(.4);
    assert(distance(xyz(current.footEcef),xyz(pose.footEcef))<1e-9);
    assert(distance(xyz(current.eyeEcef),xyz(pose.eyeEcef))<1e-6);
    assert(physics.hasSupport(current.foot,current.up,.3));
  }
});
test('moving with frequent rebases agrees with unre-based reference simulation',()=>{
  const a=setup().player,b=setup().player;
  for(let i=0;i<180;i++){
    a.step(1/60,{...idle,right:1});b.step(1/60,{...idle,right:1});
    if(i%7===0)b.rebase(createGeoAnchor(ecefToGeodetic(b.state.ecefPosition)));
  }
  assert(distance(xyz(a.state.ecefPosition),xyz(b.state.ecefPosition))<1e-5);
});
for(const [lon,lat] of [[0,0],[2.35,48.86],[-5.81,35.76],[179.99999,35],[0,85]]) test(`real cell geometry supports fixed-scale walking at ${lon},${lat}`,()=>{
  const position=geo(lon,lat),world=createGeoAnchor(position),sampler=new TerrainSampler(syntheticElevation('flat'));
  const cells=terrainPatchCells(position,17,3).map(id=>buildTerrainCell(id,sampler,8));
  const physics=new TerrainPhysics(cells,world),player=new MetricPlayer(world.ecef,world,physics),start=player.state.ecefPosition;
  for(let i=0;i<60;i++)player.step(1/60,{...idle,right:1});
  assert(Math.abs(distance(xyz(start),xyz(player.state.ecefPosition))-4)<.005);
  assert(player.state.grounded);assert.equal(PLAYER.heightMeters,1.8);
});
test('point and direction frame changes do not confuse velocity with translation',()=>{
  const {player}=setup();player.step(1/60,{...idle,right:1});const state=player.state;
  const next=createGeoAnchor(ecefToGeodetic(threeLocalToEcef([100,0,0],anchor)));
  const expected=transformPoint(ecefToThreeLocal(state.ecefPosition,anchor),frameTransform(anchor,next));
  player.rebase(next);assert.deepEqual(player.state.velocityEcefMetersPerSecond,state.velocityEcefMetersPerSecond);
  assert(distance(ecefToThreeLocal(state.ecefPosition,next),expected)<1e-6);
});

test('streaming edge rejects a collision projection beyond the supported input endpoint',()=>{
  const {player,physics}=setup([plane(3)]),before=player.state.ecefPosition;
  const original=physics.move.bind(physics);let projected=false;
  physics.move=(cap,delta)=>{
    const result=original(cap,delta);projected=true;
    return {...result,position:[3.01,result.position[1],result.position[2]],normals:[[0,1,0]]};
  };
  player.step(1/60,{...idle,right:1});assert.ok(projected);
  assert.deepEqual(player.state.ecefPosition,before);
  assert.equal(player.state.boundaryBlocked,true);assert.equal(player.state.grounded,true);
  assert.deepEqual(player.state.velocityEcefMetersPerSecond,[0,0,0]);
  physics.move=original;player.step(1/60,{...idle,right:1});
  assert.ok(ecefToThreeLocal(player.state.ecefPosition,anchor)[0]>.05);
  assert.equal(player.state.boundaryBlocked,false);
});

test('repeated unsupported slide results cannot leak vertical gravity below the world',()=>{
  const {player,physics}=setup([plane(3)]),before=player.state.ecefPosition;
  const original=physics.move.bind(physics);
  physics.move=(cap,delta)=>({...original(cap,delta),position:[3.1,cap.foot[1]-.01,0],normals:[[0,1,0]]});
  for(let i=0;i<600;i++)player.step(1/60,{...idle,right:1});
  assert.deepEqual(player.state.ecefPosition,before);assert.equal(player.state.grounded,true);
});

test('walking past two Semoy cell boundaries and back preserves the ground contact',()=>{
  const spawn=geo(1.949214,47.932406,0),frame=createGeoAnchor(spawn),sampler=new TerrainSampler(syntheticElevation('flat'));
  const [start]=terrainPatchCells(spawn,19,1);
  const wide=[0,1,2,3].map(offset=>({...start,x:start.x+offset}));
  const cells=wide.map(id=>buildTerrainCell(id,sampler,8)), physics=new TerrainPhysics(cells,frame);
  const player=new MetricPlayer(frame.ecef,frame,physics),visited=new Set();
  for(const right of [1,-1])for(let step=0;step<1450;step++){
    player.step(1/60,{...idle,right});
    const p=ecefToGeodetic(player.state.ecefPosition);
    visited.add(Math.floor((p.longitudeRad/Math.PI+1)*2**18));
    assert.ok(player.state.grounded && !player.state.collisionLimited);
  }
  assert.ok(visited.size>=3);
  assert.ok(distance(xyz(frame.ecef),xyz(player.state.ecefPosition))<.15);
});

test('forward jump checks a low barrier, overhead clearance and supported landing',()=>{
  const wall=h=>packet([-4,0,-.52,4,0,-.52,-4,h,-.52,4,h,-.52]);
  for(const [surfaces,allowed] of [[[plane(),wall(1.18)],true],[[plane(),wall(3)],false],
    [[plane(),wall(1.18),packet([-3,2.4,-3,3,2.4,-3,-3,2.4,3,3,2.4,3])],false]]){
    const {player}=setup(surfaces);
    const input={...idle,forward:.34,jump:true};
    player.step(1/60,input);
    assert.equal(player.vaulting,allowed);
    for(let i=0;i<100;i++)player.step(1/60,input);
    assert.equal(player.vaulting,false);
    assert.equal(player.state.grounded,true);
    if(allowed)assert.ok(ecefToThreeLocal(player.state.ecefPosition,anchor)[2]<-1);
  }
});

test('a short window mantle stays in ECEF across rebases, then returns control on the far side',()=>{
  const {player}=setup([plane()],[0,.01,-1]);
  assert.equal(player.beginPassage([[0,1,-.38],[0,1,.38],[0,0,9]]),false);
  assert.equal(player.beginPassage([[0,.7,-.38],[0,.7,.38],[0,.006,.93]]),true);
  for(let i=0;i<45;i++){
    if(i===20)player.rebase(createGeoAnchor(geo(.00001)));
    player.step(1/60,{...idle,jump:true});
    assert.equal(player.state.grounded,i===44);
  }
  assert.ok(distance(ecefToThreeLocal(player.state.ecefPosition,anchor),[0,.006,.93])<.001);
  assert.equal(player.mantling,false);
  assert.equal(player.crouch,0);
});
