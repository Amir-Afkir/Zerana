import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeoAnchor } from '../dist/geo/enu.js';
import { ecefToGeodetic } from '../dist/geo/ecef.js';
import { frameTransform, transformDirection } from '../dist/geo/floating-origin.js';
import { geodeticDegrees } from '../dist/geo/geodetic.js';
import { ecefToThreeLocal, threeLocalToEcef } from '../dist/geo/three-frame.js';
import { degrees, meters } from '../dist/geo/units.js';
import { BUILDING_VERSION } from '../dist/generation/buildings/model.js';
import { buildBuildingWallIndex } from '../dist/physics/building-walls.js';
import { TriangleIndex } from '../dist/physics/geometry.js';
import { TerrainPhysics } from '../dist/physics/terrain-physics.js';
import { MetricPlayer } from '../dist/runtime/metric-player.js';

const anchor = createGeoAnchor(geodeticDegrees(degrees(0), degrees(0), meters(0)));
const terrain = {
  id: {scheme:'web-mercator',level:19,x:262144,y:262144},
  anchor, sourceId:'synthetic-district-v1', altitudeAuthority:'ellipsoidal', verticalReference:'ELLIPSOIDAL_WGS84',
  positions:new Float32Array([-10,0,-10,10,0,-10,-10,0,10,10,0,10]),
  indices:new Uint16Array([0,2,1,1,2,3]),
};
const foot = [0,.015,0];
const capsule = {foot,up:[0,1,0],height:1.8,radius:.3};
const building = {baseY:.3,height:5,outer:[[1,0,-2],[5,0,-2],[5,0,2],[1,0,2]],holes:[]};
const packet = {schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings:[building]};

test('distant cells skip collision work, but a long sweep still meets a wall in the next cell',()=>{
  const farAnchor=createGeoAnchor(ecefToGeodetic(threeLocalToEcef([72,0,0],anchor)));
  const far={...terrain,anchor:farAnchor,id:{...terrain.id,x:terrain.id.x+1}};
  const world=new TerrainPhysics([terrain,far],anchor);
  const walls=buildBuildingWallIndex(far,packet);
  let visits=0;
  const query=walls.query.bind(walls);
  walls.query=area=>{visits++;return query(area);};
  world.setBuildingWalls(far,walls);
  assert.equal(world.move(capsule,[5,0,0]).position[0],5);
  assert.equal(visits,0);
  const hit=world.move({...capsule,foot:[0,.5,0]},[96,0,0]);
  assert.ok(Math.abs(hit.position[0]-72.685)<.001);
  assert.ok(visits>0);
  world.rebase(farAnchor);
  assert.ok(Math.abs(world.move(capsule,[5,0,0]).position[0]-.685)<.001);
});

test('a late object outside its owning cell expands the collision and support bounds immediately',()=>{
  const far={...terrain,anchor:createGeoAnchor(ecefToGeodetic(threeLocalToEcef([72,0,0],anchor))),
    id:{...terrain.id,x:terrain.id.x+1}};
  const world=new TerrainPhysics([terrain,far],anchor);
  const index=points=>new TriangleIndex(new Float32Array(points.flat()),new Uint16Array([0,1,2,0,2,3]));
  const wall=index([[-71,0,-2],[-71,0,2],[-71,3,2],[-71,3,-2]]);
  const floor=index([[-74,1,-2],[-74,1,2],[-70,1,2],[-70,1,-2]]);
  const move=()=>world.move({...capsule,foot:[0,.5,0]},[3,0,0]).position[0];
  const ray=()=>world.raycast([0,3,0],[0,-1,0],6).distance;
  for(const set of [i=>world.setBuildingWalls(far,i),i=>world.setBuildingPortals(far,null,i),
    i=>world.setParkedVehicles(far,i),i=>world.setInteriorProps(far,i)]){
    assert.equal(move(),3);
    set(wall);
    assert.ok(Math.abs(move()-.685)<.001);
    set(null);
  }
  assert.equal(ray(),3);
  world.setWalkable(far,floor);
  assert.ok(Math.abs(ray()-2)<.001);
  world.setWalkable(far,undefined);
  assert.equal(ray(),3);
  world.setBuildingPortals(far,null,null,{treads:floor,ramps:null});
  const boot=world.raycastFootSupport([0,3,0],[0,1,0],6);
  assert.ok(Math.abs(boot.distance-2)<.001);
});

test('building foundations and walls stop player and camera without changing ground support', () => {
  const world = new TerrainPhysics([terrain],anchor);
  assert.equal(world.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,packet)),true);
  assert.equal(world.triangleCount,2);
  assert.equal(world.bvhBuildCount,1);
  const hit = world.move(capsule,[4,0,0]);
  assert.ok(Math.abs(hit.position[0]-.685)<3e-6);
  const camera = world.move({...capsule,height:.3,radius:.15},[4,0,0]);
  assert.ok(Math.abs(camera.position[0]-.835)<3e-6);
  assert.equal(world.raycast([2,4,0],[0,-1,0],8)?.distance,4);
  assert.equal(world.hasSupport([2,.015,0],[0,1,0],.3),true);
});

test('building collision follows the cell frame and never outlives its owning packet', () => {
  const neighbor = {...terrain,id:{...terrain.id,x:262145}};
  const world = new TerrainPhysics([terrain,neighbor],anchor);
  const index = buildBuildingWallIndex(terrain,packet);
  assert.equal(world.setBuildingWalls(terrain,index),true);
  world.setActiveCells([neighbor.id]);
  assert.equal(world.move(capsule,[4,0,0]).position[0],4);
  world.setActiveCells([terrain.id]);
  const shifted = createGeoAnchor(ecefToGeodetic(threeLocalToEcef([137,0,0],anchor)));
  world.rebase(shifted);
  const transform = frameTransform(anchor,shifted);
  const following = world.move({
    ...capsule, foot:ecefToThreeLocal(threeLocalToEcef(foot,anchor),shifted), up:transformDirection(capsule.up,transform),
  },transformDirection([4,0,0],transform));
  const local = ecefToThreeLocal(threeLocalToEcef(following.position,shifted),anchor);
  assert.ok(Math.abs(local[0]-.685)<3e-6);

  world.rebase(anchor);
  const replacement = {...terrain};
  world.syncPackets([replacement,neighbor]);
  assert.equal(world.setBuildingWalls(terrain,index),false);
  assert.equal(world.move(capsule,[4,0,0]).position[0],4);
  assert.equal(world.setBuildingWalls(replacement,index),true);
  assert.equal(world.setBuildingWalls(replacement,null),true);
  assert.equal(world.move(capsule,[4,0,0]).position[0],4);
});

test('a late building skips its walls when they would trap the player', () => {
  const courtyard = [[2,0,-1],[4,0,-1],[4,0,1],[2,0,1]];
  const withCourtyard = {...packet,buildings:[{...building,holes:[courtyard]}]};
  assert.equal(buildBuildingWallIndex(terrain,packet,[2,.015,0]),null);
  assert.equal(buildBuildingWallIndex(terrain,packet,[.8,.015,0]),null);
  assert.equal(buildBuildingWallIndex(terrain,packet,foot,[2,.015,0]),null);
  assert.equal(buildBuildingWallIndex(terrain,withCourtyard,[3,.015,0])?.triangleCount,16);
  assert.throws(() => buildBuildingWallIndex({...terrain,sourceId:'other'},packet),/INVALID_BUILDING_WALLS/);
});

test('a building entry lets the player cross only when its moving leaf clears the threshold', () => {
  const house = { ...building, id:'house', baseY:.03 };
  const entries = new Map([[house.id,{edge:3,left:.35,right:.65,floor:.045,top:2.1,solids:[]}]]);
  const world = new TerrainPhysics([terrain],anchor);
  const walls = buildBuildingWallIndex(terrain,{...packet,buildings:[house]},[2,.06,0],foot,entries);
  const index = points => new TriangleIndex(new Float32Array(points.flat()),new Uint16Array([0,1,2,0,2,3]));
  const floor = index([[1,.045,-2],[1,.045,2],[5,.045,2],[5,.045,-2]]);
  const closed = index([[1,.045,-.6],[1,.045,.6],[1,2.1,.6],[1,2.1,-.6]]);
  const open = index([[1,.045,.6],[2.2,.045,.6],[2.2,2.1,.6],[1,2.1,.6]]);
  const approach = {...capsule,foot:[0,.061,0]};
  assert.ok(world.setBuildingWalls(terrain,walls));
  assert.ok(world.setBuildingPortals(terrain,floor,closed));
  assert.ok(world.move(approach,[3,0,0]).position[0] < .7);

  assert.ok(world.setBuildingPortals(terrain,floor,open));
  assert.equal(world.move(approach,[3,0,0]).position[0],3);
  assert.ok(world.move({...approach,foot:[0,.061,1.3]},[3,0,0]).position[0] < .7);
  assert.ok(world.move({...approach,foot:[0,.65,0]},[3,0,0]).position[0] < 1);
  assert.ok(Math.abs(world.raycast([3,3,0],[0,-1,0],6).distance-2.955)<.00001);
  assert.equal(world.move({...approach,foot:[2,.061,0]},[-2,0,0]).position[0],0);

  const replacement = {...terrain};
  world.syncPackets([replacement]);
  assert.equal(world.raycast([3,3,0],[0,-1,0],6).distance,3);
  assert.equal(world.setBuildingPortals(terrain,floor,closed),false);
});

test('a saved player can stand on the interior floor beneath a residential ceiling', () => {
  const house = {...building,id:'home',baseY:.03};
  const a=[1,2.545,-2], b=[1,2.545,2], c=[5,2.545,2], d=[5,2.545,-2];
  const walls = buildBuildingWallIndex(terrain,{...packet,buildings:[house]},undefined,undefined,
    new Map([[house.id,{edge:3,left:.38,right:.62,floor:.045,top:2.103,solids:[a,c,b,a,d,c]}]]));
  const floor = new TriangleIndex(new Float32Array([1,.045,-2,1,.045,2,5,.045,2,5,.045,-2]),
    new Uint16Array([0,1,2,0,2,3]));
  const world = new TerrainPhysics([terrain],anchor);
  world.setBuildingWalls(terrain,walls);
  world.setBuildingPortals(terrain,floor,null);
  const player = new MetricPlayer(threeLocalToEcef([3,.06,0],anchor),anchor,world);
  assert.equal(player.state.grounded,true);
  const [x,y,z] = ecefToThreeLocal(player.state.ecefPosition,anchor);
  assert.ok(Math.hypot(x-3,y-.06,z)<.00001);
});
