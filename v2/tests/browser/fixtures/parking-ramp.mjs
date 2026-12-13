// Isolated garage with a permanently open door. Drive at manoeuvring speed.
import * as T from 'three';
import {BuildingView} from '../../../demo/render/building-view.mjs';
import {ShelterLayer} from '../../../demo/game/shelter-layer.mjs';
import {newShelter} from '../../../demo/game/shelter-state.mjs';
import {geodeticDegrees} from '../../../src/geo/geodetic.ts';
import {createGeoAnchor} from '../../../src/geo/enu.ts';
const scene=new T.Scene(),camera=new T.PerspectiveCamera(63,1.6,.02,65);
const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
renderer.setSize(1040,650);
document.body.style='margin:0';document.body.appendChild(renderer.domElement);
scene.background=new T.Color(0x99b0bf);
const view={scene,camera,own(){},renderer};
scene.add(new T.HemisphereLight(0xfff9ed,0xe6d7cd,1.8));
const sun=new T.DirectionalLight(0xffe6be,2);sun.position.set(6,10,-10);scene.add(sun);
const building=new BuildingView(view,false,false,true);
building.shelterEnabled=true;building.deferInteriors=true;
  const shell={id:'parking',sourceKey:'fixture',kind:'industrial',profile:'loire',typology:'garage',houseAccess:{garage:'observed'},
    garageAccess:{edge:0,fraction:.5},outer:[[-9,0,0],[9,0,0],[9,0,42],[-9,0,42]],
    holes:[],baseY:.14,height:6.4,roofStyle:'flat',roofHeight:0,floors:2,groundFloorUse:'service',
    wallMaterial:'plaster',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};

import {DrivingSession} from '../../../demo/runtime/driving-session.mjs';
import {TerrainPhysics} from '../../../src/physics/terrain-physics.ts';
import {TriangleIndex} from '../../../src/physics/geometry.ts';
import {MetricPlayer} from '../../../src/runtime/metric-player.ts';
import {threeLocalToEcef,ecefToThreeLocal} from '../../../src/geo/three-frame.ts';
import {vehicleGeometry,vehicleMaterial} from '../../../demo/render/vehicle-models.mjs';
import {buildBuildingWallIndex} from '../../../src/physics/building-walls.ts';
import {BUILDING_VERSION} from '../../../src/generation/buildings/model.ts';
import {RefugeProps} from '../../../demo/render/refuge-props.mjs';
const grid={positions:new Float32Array([-30,0,-15,30,0,-15,-30,0,50,30,0,50]),indices:new Uint16Array([0,2,1,1,2,3]),
 altitudeAuthority:'ellipsoidal',verticalReference:'ELLIPSOIDAL_WGS84',sourceId:'fixture'};
const anchor=createGeoAnchor(geodeticDegrees(2,48,0));
const cell={root:new T.Group(),resources:new Set(),packet:{...grid,anchor}};
scene.add(cell.root);
const staged=building.stage(cell,{terrainSourceId:'fixture',buildings:[shell]});
staged.mesh.visible=true;

const physics=new TerrainPhysics([cell.packet],anchor);
const door=staged.doors.find(d=>d.shelter);
const props=new RefugeProps(view);
const shelter=new ShelterLayer(view,newShelter(42),null,null,props);
const detail={portals:{cell,physics,doors:staged.doors.map(plan=>({plan}))}};
building.commitInterior(building.stageInterior(staged,door));
const index=points=>new TriangleIndex(new Float32Array(points.flat()),Uint16Array.from(points,(_,i)=>i));
physics.setBuildingPortals(cell.packet,index(door.surfaces),null);
physics.setBuildingWalls(cell.packet,buildBuildingWallIndex(cell.packet,{schema:BUILDING_VERSION,terrainSourceId:'fixture',buildings:[shell]},undefined,undefined,new Map([[shell.id,[door.collision]]])));
shelter.mount(detail,door);
const room=shelter.rooms.values().next().value;
shelter.furnish(room,1);
shelter.collide(room.handle);
const pad=new T.Mesh(new T.PlaneGeometry(34,68),new T.MeshStandardMaterial({color:0x807d72}));
pad.rotation.x=-Math.PI*.5;pad.position.z=18;scene.add(pad);
view.controls={target:new T.Vector3()};
const driver={physics,view,player:new MetricPlayer(threeLocalToEcef([0,0,-5],anchor),anchor,physics,true),root:new T.Group(),draw(){}};
const district={refreshVehicles(){},records:new Map(),stream:{config:{level:19}},greenery:{vehicleAppearance:body=>({geometry:vehicleGeometry(body),material:vehicleMaterial()})}};
const drive=new DrivingSession(driver,district);
let car={cargo:{stock:{parts:5},searched:true},body:'hatchback',anchor,id:'web-mercator/19/260000/210000:1',fuel:1,tyres:1,battery:1,condition:1,
  pose:{body:'hatchback',seed:1,position:[0,0,-5],right:[1,0,0],up:[0,1,0],forward:[0,0,1]}};
drive.taken.set(car.id,car);
drive.mountCar(car);drive.enter(car,1);
drive.toggleView();
const target=door.parkingRamp.end+3.59;
const localCar=()=>ecefToThreeLocal(threeLocalToEcef(car.pose.position,car.anchor),anchor);
window.resumeAtBay=()=>{
  for(let i=0;i<30;i++)drive.step(1/60,{jump:true,forward:0,right:0});
  const saved=JSON.parse(JSON.stringify(drive.snapshot()));
  const before=localCar();
  drive.reset();
  drive.restore(saved);
  car=drive.active?.car;
  if(!car||car.cargo.stock.parts!==5||drive.taken.size!==1)throw Error('Missing car or cargo');
  const after=localCar();
  if(Math.abs(after[1]-door.parkingRamp.high)>.02||Math.abs(after[2]-before[2])>.01)throw Error('Incorrect deck');
  district.records.set(car.key,{stage:'ready',key:car.key,road:{cell,bundle:{packet:cell.packet}}});
  const exit=drive.interact();
  if(exit?.action!=='exited')throw Error('Exit failed '+exit?.message);
  const foot=ecefToThreeLocal(driver.player.state.ecefPosition,anchor);
  if(Math.abs(foot[1]-after[1])>.03)throw Error('Player on wrong deck '+foot);
  if(drive.interact()?.action!=='entered'||drive.active.car!==car)throw Error('Reentry failed');
  return {before,after,foot,stock:car.cargo.stock};
};
window.run=(destination,dir=1)=>{
  const goal=destination==='bay'?target:destination;
  for(let i=0;i<1000&&dir*(goal-localCar()[2])>.03;i++){
    drive.step(1/60,{forward:dir,jump:false,right:0});
    if(drive.active.blocked)throw Error(drive.active.blocked+' at '+car.pose.position);
    drive.active.speed=dir*Math.min(Math.abs(drive.active.speed),3.7);
  }
  if(Math.abs(goal-localCar()[2])>.1)throw Error('short');
  const pose=drive.draw(1);
  renderer.render(scene,camera);
  return {pos:localCar(),eye:pose.eye,grade:door.parkingRamp.grade,items:room.items.length,levels:room.heights};
};
