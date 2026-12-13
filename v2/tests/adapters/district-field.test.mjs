import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, MeshStandardMaterial, PerspectiveCamera, Scene, ShaderLib, Vector3 } from 'three';
import { createDaySky } from '../../demo/render/day-sky.mjs';
import { addSurfaceDetail } from '../../demo/render/surface-detail.mjs';
import { grassFibres, SCAN_SIZE } from '../../demo/render/scan-atlas.mjs';
import { DrivingSession } from '../../demo/runtime/driving-session.mjs';
import { DistrictDetails } from '../../demo/render/district-details.mjs';
import { DistrictField, LIGHTS } from '../../demo/render/district-field.mjs';
import { lampGlowGeometry } from '../../demo/render/street-lamp-glow.mjs';
import { TerrainView } from '../../demo/render/terrain-view.mjs';
import { buildingSeed } from '../../src/generation/buildings/model.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { VEHICLE_BODY } from '../../src/physics/parking-vehicles.ts';

const anchor=createGeoAnchor(geodeticDegrees(1.95,47.93,110));
const rectangle=(x,z,w,d)=>[[x,0,z],[x+w,0,z],[x+w,0,z+d],[x,0,z+d]];
const building=outer=>({outer,holes:[],baseY:0,height:8,roofHeight:0,wallColor:0xaaaaaa});
const car={body:'estate',position:[3,0,-6],forward:[1,0,0],up:[0,1,0],right:[0,0,-1]};

function fixture(t) {
  const field=new DistrictField(),u=field.uniforms,texture=u.zeranaDistrictField.value;
  const view=Object.assign(Object.create(TerrainView.prototype),{
    districtField:field,world:anchor,markerAnchor:anchor,markerRoot:new Group(),
    scene:new Scene(),camera:new PerspectiveCamera(),controls:{target:new Vector3(),enabled:false},
    cellViews:[],cellIndex:new Map(),
  });
  t.after(()=>field.dispose());
  function add(x=0,y=0,z=0){
    const id={level:19,x:264990+view.cellViews.length,y:182396};
    const cell={packet:{anchor,id},root:new Group(),resources:new Set(),groundMaterial:{}};
    cell.root.matrixAutoUpdate=false;
    cell.root.matrix.makeTranslation(x,y,z);
    view.cellViews.push(cell);
    view.cellIndex.set(`web-mercator/${id.level}/${id.x}/${id.y}`,cell);
    return cell;
  }
  const update=(height=0)=>field.update(view.cellViews,view.camera.position,height);
  // Read the texel seen by a world point using the same frame as the shaders.
  function sample(x,z) {
    const frame=u.zeranaFieldFrame.value,{width,height,data}=texture.image;
    const i=Math.floor(width*(.5+(x-frame.x)*frame.w)),j=Math.floor(height*(.5+(z-frame.y)*frame.w));
    assert.ok(frame.w>0 && i>=0 && i<width && j>=0 && j<height);
    const at=4*(j*width+i);
    return {contact:data[at],roof:data[at+1],tone:data[at+2],canopy:data[at+3]};
  }
  return {view,field,u,texture,add,update,sample};
}

test('footprints leave open courtyards, shade both wall faces and retain the highest facade',t=>{
  const {add,update,sample}=fixture(t);
  const block={...building(rectangle(-12,-12,24,24)),holes:[rectangle(-5,-5,10,10)],roofHeight:4};
  const tower={...building(rectangle(7,7,5,5)),height:18,wallColor:0x555555};
  const raised={...building(rectangle(-2,-2,4,4)),minHeightMeters:4};
  add(4,2,-3).buildingSurface={renderedBuildings:[tower,block,raised],
    gardenWalls:[{line:[[13,0,13],[25,0,25]]}]};
  update(2);
  const local=(x,z)=>sample(x+4,z-3);
  assert.deepEqual(local(0,0),{contact:0,roof:0,tone:0,canopy:0});
  assert.equal(local(1,0).contact,0);
  assert.ok(local(-5,0).contact>local(-4,0).contact && local(-4,0).contact>0);
  assert.ok(local(12,0).contact>local(13,0).contact && local(13,0).contact>0);
  assert.equal(local(13,0).roof,0);
  assert.equal(local(8,0).tone,170);
  assert.ok(Math.abs((local(8,0).roof/255-.25)*64-9.4)<.13);
  assert.equal(local(9,9).tone,85);
  assert.ok(local(9,9).roof>local(8,0).roof);
  assert.ok(local(20,20).contact>150);
  assert.equal(local(20,22).contact,0);
});

test('canopies extend beyond trunks and street furniture has no roof silhouette',t=>{
  const {add,update,sample}=fixture(t);
  add().streetGreenery={trees:[{position:[-6,0,8],radiusMeters:4}],furnishings:[
    {kind:'bench',position:[1,0,2]},{kind:'bollard',position:[4,0,2]},{kind:'fence',position:[7,0,2]},
  ]};
  update();
  const trunk=sample(-6,8),leaves=sample(-3,8);
  assert.ok(trunk.contact>100 && trunk.canopy>leaves.canopy && leaves.canopy>0);
  assert.equal(leaves.contact,0);
  assert.equal(sample(-1,8).canopy,0);
  assert.equal(trunk.roof,0);
  assert.ok(sample(1,2).contact>0 && sample(4,2).contact>0);
  assert.ok(sample(1.5,2).contact>0);
  assert.equal(sample(4.5,2).contact,0);
  assert.equal(sample(7,2).contact,0);
});

test('only nearby working lamp heads illuminate the street, in distance order and within budget',t=>{
  const {add,update,u,sample,view,field}=fixture(t);
  const ids=Array.from({length:64},(_,i)=>'lamp-'+i);
  const working=ids.filter(id=>buildingSeed(id)%5!==0);
  const broken=ids.find(id=>buildingSeed(id)%5===0);
  const lamp=(id,x)=>({id,position:[x,1,0],bearingRad:Math.PI/2});
  const lamps=[lamp(broken,0),lamp(working[0],43),...working.slice(1,LIGHTS+3).map((id,i)=>lamp(id,3+i*2)).reverse()];
  const cell=add(1,2,3);
  cell.root.matrix.makeRotationY(.2).setPosition(1,2,3);
  cell.streetGreenery={lamps,lampGlow:{}};
  update();
  assert.ok(sample(1,3).contact>0);
  assert.equal(u.zeranaLampCount.value,LIGHTS);
  const geometry=lampGlowGeometry(lamps.slice(2).reverse());
  for(let i=0;i<LIGHTS;i++){
    const head=new Vector3().fromBufferAttribute(geometry.attributes.position,i*6).applyMatrix4(cell.root.matrix);
    assert.ok(u.zeranaLamps.value[i].distanceTo(head)<1e-5);
  }
  geometry.dispose();
  field.reset();
  assert.equal(u.zeranaLampCount.value,0);
  update();
  assert.equal(u.zeranaLampCount.value,LIGHTS);
  cell.streetGreenery.lamps=lamps.slice(0,2);
  view.paintDistrictFrontage(cell);
  update();
  assert.equal(u.zeranaLampCount.value,0);
});

test('a footprint crossing the texture border continues up to the edge without wrapping or drawing a seam',t=>{
  const {add,update,sample,u,view}=fixture(t);
  const cell=add();
  update();
  const edge=.5/u.zeranaFieldFrame.value.w;
  cell.buildingSurface={renderedBuildings:[building(rectangle(edge-5,-3,20,6))]};
  cell.streetGreenery={trees:[{position:[edge+.5,0,9],radiusMeters:2}]};
  view.paintDistrictFrontage(cell);
  update();
  const cut=sample(edge-.1,0);
  assert.ok(cut.roof>0);
  assert.equal(cut.contact,0);
  assert.ok(sample(edge-.1,9).canopy>0);
  assert.equal(sample(-edge+.1,0).roof,0);
  assert.equal(sample(-edge+.1,9).canopy,0);
});

test('leaving a parking space clears its contact and the driven car follows its pose without repainting',t=>{
  const {add,update,field,view,sample,texture,u}=fixture(t);
  const cell=add(-10,0,9),detail={road:{cell,bundle:cell.packet},trees:{vehicles:[car]}};
  const details=Object.assign(Object.create(DistrictDetails.prototype),{buildings:{view},stream:{player:{}}});
  update();
  details.refreshVehicles(detail);
  update();
  assert.ok(sample(-7,3).contact>200);
  assert.ok(sample(-5.5,3).contact>sample(-7,4.5).contact);
  detail.trees.vehicles=[];
  details.refreshVehicles(detail);
  update();
  assert.equal(sample(-7,3).contact,0);
  const version=texture.version;
  field.trackCar({...car,position:[-9,1,4],forward:[0,0,-1]});
  update();
  assert.deepEqual(u.zeranaCarFrame.value.toArray(),[-9,4,0,-1]);
  const {width,length}=VEHICLE_BODY[car.body];
  assert.deepEqual(u.zeranaCarSize.value.toArray(),[1,width/2,length/2]);
  field.trackCar(null);
  assert.equal(u.zeranaCarSize.value.z,0);
  assert.equal(texture.version,version);
});

test('cell visibility, eviction and reset invalidate the field while small steps reuse the same upload',t=>{
  const {add,update,view,sample,texture,field,u}=fixture(t);
  const west=add(-10),east=add(10);
  for(const cell of [west,east])cell.buildingSurface={renderedBuildings:[building(rectangle(-3,-3,6,6))]};
  view.setVisibleCells([west.packet.id]);
  update();
  const roof=sample(-10,0).roof,version=texture.version;
  view.setVisibleCells([west.packet.id]);
  update();
  assert.equal(texture.version,version);
  assert.ok(roof>0);
  assert.equal(sample(10,0).roof,0);
  view.camera.position.set(6,1.7,-2);
  update(1);
  assert.equal(texture.version,version);
  view.camera.position.x=11;
  update();
  assert.ok(texture.version>version);
  assert.equal(sample(-10,0).roof,roof);
  update(6);
  assert.ok(sample(-10,0).roof<roof);
  view.setVisibleCells([east.packet.id]);
  update(6);
  assert.equal(sample(-10,0).roof,0);
  assert.ok(sample(10,0).roof>0);
  view.removeCell(east.packet.id);
  update(6);
  assert.equal(sample(10,0).roof,0);
  field.trackCar(car);
  field.reset();
  assert.equal(u.zeranaCarSize.value.z,0);
  assert.equal(u.zeranaFieldFrame.value.w,0);
  const previous=texture.version;
  update(6);
  assert.ok(texture.version>previous);
  assert.equal(u.zeranaDistrictField.value,texture);
  let releases=0;
  texture.addEventListener('dispose',()=>releases++);
  t.after(()=>assert.equal(releases,1));
});

test('paving and roads share the same local shadows, only wet surfaces trace puddle reflections',t=>{
  const {u}=fixture(t),sky=createDaySky();
  Object.assign(sky.uniforms,u);
  t.after(()=>sky.dispose());
  function surface(kind,options) {
    const material=addSurfaceDetail(new MeshStandardMaterial(),null,anchor,kind,options);
    t.after(()=>material.dispose());
    const shader={...ShaderLib.standard,uniforms:{}};
    material.onBeforeCompile(shader);
    return {...shader,key:material.customProgramCacheKey()};
  }
  const plain=surface('road',{}),dry=surface('road',{sky}),wet=surface('district-road',{sky});
  const paving=surface('ground',{sky,cover:{},scans:{uniforms:{}}});
  assert.notEqual(plain.key,dry.key);
  assert.doesNotMatch(plain.fragmentShader,/zeranaDistrictField|streetPools/);
  for(const shader of [paving,dry,wet]){
    assert.equal(shader.uniforms.zeranaDistrictField,u.zeranaDistrictField);
    assert.equal(shader.uniforms.zeranaLamps,u.zeranaLamps);
    assert.match(shader.fragmentShader,/carContact\(p\)/);
    assert.match(shader.fragmentShader,/streetPools\(p,diffuseColor/);
    assert.match(shader.fragmentShader,/slabSlope\*slabJacobian/);
  }
  assert.doesNotMatch(paving.fragmentShader,/reflectedStreet|waterEdge/);
  assert.match(dry.fragmentShader,/reflectedStreet\(p,ray/);
  assert.equal(dry.uniforms.districtWeather,sky.uniforms.districtWeather);
  assert.match(wet.fragmentShader,/reflectedStreet\(p,ray/);
  assert.match(paving.fragmentShader,/dFdx\(turfFibre\)/);
});

test('grass fibres are repeatable and only use the alpha of the grass layer',()=>{
  const bytes=4*SCAN_SIZE*SCAN_SIZE;
  const first=new Uint8Array(bytes*3).fill(255),again=first.slice();
  grassFibres(first,1);
  grassFibres(again,1);
  assert.deepEqual(first,again);
  assert.ok(first.every((v,i)=>v===255 || (i>=bytes && i<2*bytes && i%4===3)));
  assert.ok(first.some(v=>v<80) && first.some(v=>v>180&&v<255));
});

test('headlights change intensity without changing the shader light count on entry, exit or reset',()=>{
  const scene=new Scene(),driving=new DrivingSession({view:{scene}},{});
  const beam=scene.getObjectByName('player-car-headlights');
  assert.equal(beam.intensity,0);
  driving.setNight(true);
  driving.lightRoad(car);
  assert.ok(beam.visible&&beam.intensity>0);
  assert.ok(beam.position.distanceTo(beam.target.position)>10);
  driving.setNight(false);
  assert.equal(beam.intensity,0);
  driving.setNight(true);
  driving.lightRoad(car);
  driving.draw(1);
  assert.equal(beam.intensity,0);
  driving.reset();
  assert.ok(beam.visible&&scene.children.includes(beam));
  driving.dispose();
  assert.equal(scene.children.length,0);
});

test('the same geographic wall and tree survive a floating-origin rebase inside the refresh threshold',t=>{
  const {add,update,view,sample,texture}=fixture(t);
  const cell=add();
  cell.buildingSurface={renderedBuildings:[building(rectangle(0,0,8,8))]};
  cell.streetGreenery={trees:[{position:[-9,0,-4],radiusMeters:2}]};
  update();
  const version=texture.version,roof=sample(4,4).roof;
  const next=createGeoAnchor(geodeticDegrees(1.95008,47.93001,111));
  view.rebase(next);
  update(view.camera.position.y);
  assert.ok(texture.version>version);
  const at=(x,z)=>{
    const [east,,south]=ecefToThreeLocal(threeLocalToEcef([x,0,z],anchor),next);
    return sample(east,south);
  };
  assert.equal(at(4,4).roof,roof);
  assert.ok(at(0,4).contact>170);
  assert.ok(at(-9,-4).canopy>180);
  assert.equal(sample(-9,-4).canopy,0);
});

import { NightShadows } from '../../demo/render/night-shadows.mjs';
import { SnowTracks } from '../../demo/render/snow-tracks.mjs';

test('a nearby lamp projects away from the bulb until a wall intervenes',()=>{
  const scene=new Scene(), field=new DistrictField(), shadows=new NightShadows(scene);
  field.uniforms.zeranaLampCount.value=1;
  field.uniforms.zeranaLamps.value[0].set(-3,4,0);
  const crowd=[{health:1,position:{},model:{visible:true,position:new Vector3()}}];
  shadows.update(crowd,field,{raycast:(_,dir)=>dir[1]===-1?{normal:[0,1,0],distance:.35}:null});
  assert.equal(shadows.mesh.count,1);
  assert.ok(shadows.mesh.instanceMatrix.array[12]>0);
  shadows.update(crowd,field,{raycast:()=>({distance:.5})});
  assert.equal(shadows.mesh.visible,false);
  field.dispose();
  shadows.dispose();
  assert.equal(scene.children.length,0);
});

test('snow prints stay at the same geographic coordinates after a rebase and melt away',()=>{
  const tracks=new SnowTracks(new Scene());
  const step=x=>{
    const foot=[x,0,0];
    tracks.update(1,x,true,{foot,footEcef:threeLocalToEcef(foot,anchor)},anchor,
      {raycast:()=>({distance:.23,normal:[0,1,0]})});
  };
  step(0);
  step(1);
  const next=createGeoAnchor(geodeticDegrees(1.951,47.93,110));
  tracks.update(1,2,false,null,next);
  const expected=ecefToThreeLocal(threeLocalToEcef([1,0,0],anchor),next);
  assert.equal(tracks.mesh.count,1);
  assert.ok(Math.abs(tracks.mesh.instanceMatrix.array[12]-expected[0])<.001);
  tracks.update(0,3,false,null,next);
  assert.equal(tracks.mesh.visible,false);
  tracks.dispose();
});

import { lampPhase, lampPower } from '../../demo/render/street-lamp-glow.mjs';
test('a flicker reaches puddles and walls even when a stationary field is cached',t=>{
  const {add,u,view,field}=fixture(t);
  const lamp={id:'0',position:[1,0,1],bearingRad:0};
  for(let n=1;!lampPhase(lamp)||buildingSeed(lamp.id)%5===0;n++)lamp.id=String(n);
  add().streetGreenery={lamps:[lamp],lampGlow:{}};
  const phase=lampPhase(lamp);
  const t0=Math.ceil(phase/6.9)*6.9-phase+.14;
  field.update(view.cellViews,view.camera.position,0,t0);
  assert.ok(Math.abs(u.zeranaLampPower.value[0]-lampPower(phase,t0))<1e-6);
  assert.ok(u.zeranaLampPower.value[0]<1);
  const version=u.zeranaDistrictField.value.version;
  field.update(view.cellViews,view.camera.position,0,t0+1);
  assert.equal(u.zeranaLampPower.value[0],1);
  assert.equal(u.zeranaDistrictField.value.version,version);
});

import { circuitIndex, gridPower } from '../../demo/game/power-grid.mjs';
test('rolling outage survives a clock restore and reaches cached lighting without repainting terrain',t=>{
  const {add,u,view,field}=fixture(t);
  const cell=add();
  const lamp={id:'0',position:[1,0,1],bearingRad:0};
  for(let n=1;lampPhase(lamp)||buildingSeed(lamp.id)%5===0;n++)lamp.id=String(n);
  cell.streetGreenery={lamps:[lamp],lampGlow:{}};
  const circuit=circuitIndex(cell.packet.id);
  const {x,y}=cell.packet.id;
  assert.equal(circuitIndex({level:21,x:x*4+3,y:y*4+2}),circuit);
  assert.notEqual(circuitIndex({level:19,x:x+4,y}),circuit);
  const grid=createDaySky().uniforms.districtGrid.value;
  const power=time=>gridPower(circuit,0,time);
  assert.deepEqual(power(479),[1,1,1,1]);
  assert.equal(power(540)[circuit],0);
  assert.equal(power(540).filter(v=>v===0).length,1);
  assert.deepEqual(power(540),gridPower(circuit,0,540));
  assert.deepEqual(power(600),[1,1,1,1]);
  field.update(view.cellViews,view.camera.position,0,540,grid.fromArray(power(540)));
  assert.equal(u.zeranaLampCount.value,1);
  assert.equal(u.zeranaLampPower.value[0],0);
  const version=u.zeranaDistrictField.value.version;
  field.update(view.cellViews,view.camera.position,0,600,grid.fromArray(power(600)));
  assert.equal(u.zeranaLampPower.value[0],1);
  assert.equal(u.zeranaDistrictField.value.version,version);
});
