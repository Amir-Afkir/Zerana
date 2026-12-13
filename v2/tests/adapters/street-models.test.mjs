import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { BoxGeometry, Group, InstancedMesh, Mesh, MeshStandardMaterial, ShaderLib, Vector3, Matrix4, PerspectiveCamera, Texture, TextureLoader } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { disposeStreetModel, loadStreetFoliage, prepareStreetFurniture, STREET_FURNITURE_MODELS } from '../../demo/render/street-models.mjs';
import { StreetGreeneryView } from '../../demo/render/street-greenery.mjs';
import { DetailReveal } from '../../demo/render/detail-reveal.mjs';
import { groundPlantGeometry, groundPlantMaterial } from '../../demo/render/ground-plants.mjs';
import { canopyCardGeometry, WoodlandCanopyAtlases } from '../../demo/render/woodland-canopy.mjs';
import { woodlandTreeGeometry } from '../../demo/render/woodland-tree.mjs';
import { vehicleGeometry } from '../../demo/render/vehicle-models.mjs';
import { refitTraffic, trafficModelParts, trafficSolids } from '../../demo/render/traffic-fixtures.mjs';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { syntheticElevation } from '../../src/generation/terrain/synthetic-elevation.ts';
import { LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { BUILDING_VERSION } from '../../src/generation/buildings/model.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { PARKED_VEHICLES, parkedVehicles, VEHICLE_BODY, vehicleArrival, vehiclePoint, vehicleSolids } from '../../src/physics/parking-vehicles.ts';
import { buildBuildingWallIndex } from '../../src/physics/building-walls.ts';
import { TerrainPhysics } from '../../src/physics/terrain-physics.ts';

test('the furniture pack imports each PBR model and shares it between metric street instances', async () => {
  const file=await readFile(new URL('../demo/assets/streets/street-furniture.glb',import.meta.url));
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(file).buffer,'');
  const models=prepareStreetFurniture(scene);
  assert.deepEqual(new Set(models.keys()),STREET_FURNITURE_MODELS);
  for(const [kind,{geometry,material}] of models){
    const {min,max}=geometry.boundingBox;
    assert.ok(min.y>=-.025&&max.y>min.y,kind);
    assert.ok(geometry.index.count/3<3500,kind);
    assert.equal(geometry.groups.length,material.length,kind);
    assert.ok(material.every(surface=>surface.isMeshStandardMaterial),kind);
  }
  assert.ok(models.get('basket').material.some(surface=>surface.transparent));
  assert.ok(models.get('soccer_goal').material.some(surface=>surface.name==='cord'));

  const resources=new Set();
  const view=new StreetGreeneryView({resources,own(resource){resources.add(resource);}});
  view.furniture=models;
  const cell=()=>({root:new Group(),packet:{bounds:{min:[0,0,0],max:[30,0,30]}},resources:new Set()});
  const bundle={dressing:{trees:[],lamps:[],furnishings:[{
    id:'basket',kind:'basket',position:[5,0,5],bearingRad:0,widthMeters:1.45,heightMeters:3.75,lengthMeters:1.15,
  }]}};
  const a=view.stage(cell(),bundle), b=view.stage(cell(),bundle);
  assert.equal(a.meshes[0].geometry,b.meshes[0].geometry);
  assert.equal(a.meshes[0].geometry,models.get('basket').geometry);
  const size=a.meshes[0].boundingSphere.center;
  assert.ok(size.distanceTo(new Vector3(5,1.9,5))<.25);
  view.remove(a);
  view.remove(b);
  assert.equal(resources.size,0);
  view.dispose();
  // The cache owns the models even after the instances are removed.
  assert.equal(view.furniture,null);
});

test('street lamp glows follow lens bearings, street faces, night and cell residency', () => {
  const resources = new Set(), streetLampNight = { value: 0 };
  const cell = { root: new Group(), packet: { bounds: { min: [0,0,0], max: [30,0,30] } }, resources: new Set() };
  const view = new StreetGreeneryView({ resources, streetLampNight, own(resource) { resources.add(resource); }, findCell() { return cell; } });
  const lamps = [
    { id: 'street-lamp-v1/182397/264982/1', position: [1,0,2], bearingRad: Math.PI/2 },
    { id: 'street-lamp-v1/182396/264983/1', position: [8,0,8], bearingRad: 0 },
  ];
  const roadSurface = {
    indices: [0,1,2,3,4,5],
    positions: [0,.1,0, 0,.1,2, 2,.1,2, 0,0,0, 0,2,0, 0,0,2],
    normals: [0,1,0, 0,1,0, 0,1,0, 1,0,0, 1,0,0, 1,0,0],
  };
  const handle = view.stage(cell, { dressing: { lamps }, roadSurface });
  const { lampGlow } = handle;
  const positions = lampGlow.geometry.getAttribute('position');
  assert.equal(positions.count, 6 + 3);
  assert.ok(new Vector3().fromBufferAttribute(positions,0).distanceTo(new Vector3(1.51,3.465,2)) < .001);
  assert.ok(Math.abs(positions.getY(6)-.1) < .001);
  view.commit(handle);
  assert.equal(lampGlow.visible,false);
  streetLampNight.value = 1;
  view.updateLod(handle);
  assert.equal(lampGlow.visible,true);
  assert.equal(lampGlow.material.uniforms.lampNight,streetLampNight);
  assert.equal(lampGlow.material.depthTest,true);
  assert.equal(lampGlow.material.depthWrite,false);
  view.remove(handle);
  assert.equal(resources.size,0);
  assert.equal(cell.root.children.length,0);
  view.dispose();
});

test('imported vegetation selects exactly one level per plant and retains its metric placement', () => {
  const resources = new Set(), camera = new PerspectiveCamera();
  const cell = { root: new Group(), packet: { bounds: { min: [0, 0, 0], max: [65, 0, 65] } }, resources };
  const view = new StreetGreeneryView({ camera, resources, renderer: { shadowMap: {} },
    own(resource) { resources.add(resource); }, findCell() { return cell; } });
  const location = x => ({ position: [x, 0, 0], bearingRad: 0, radiusMeters: 1, heightMeters: 2 });
  const trees = [0, 34].flatMap(x => ['woodland', 'conifer'].map(variant => ({ ...location(x), leafTint: 0, variant })));
  const ferns = [1, 21, 60].map(location);
  const handle = view.stage(cell, { dressing: { trees, lamps: [], ferns } });
  view.commit(handle);

  const results = () => handle.plants.map(plant => plant.levels.map(mesh => mesh.count));
  assert.deepEqual(results(), [[1, 1], [1, 1], [1, 1]]);
  camera.position.x = -28;
  view.updateLod(handle, true);
  assert.deepEqual(results(), [[1, 1], [1, 1], [1, 0]]);
  camera.position.x = -32;
  view.updateLod(handle, true);
  assert.deepEqual(results(), [[1, 1], [2, 0], [1, 0]]);
  camera.position.x = 34;
  view.updateLod(handle, true);
  assert.deepEqual(results(), [[1, 1], [1, 1], [3, 0]]);
  for (const { levels: [, near] } of handle.plants.slice(0, 2)) {
    const matrix = new Matrix4();
    near.getMatrixAt(0, matrix);
    assert.deepEqual(new Vector3().setFromMatrixPosition(matrix).toArray(), [34, 0, 0]);
  }
  view.remove(handle);
  view.dispose();
  assert.equal(resources.size, 0);
});

test('budgeted street greenery keeps the same ordered instances and releases unfinished cells',t=>{
  const resources=new Set();
  const view=new StreetGreeneryView({resources,own(resource){resources.add(resource);}});
  const cell=()=>({packet:{bounds:{min:[0,0,0],max:[30,0,30]}},root:new Group(),resources:new Set()});
  const tree={position:[4,0,6],bearingRad:0,radiusMeters:1,heightMeters:4,variant:'conifer',leafTint:0};
  const fern={...tree,position:[1,0,2],radiusMeters:.5,heightMeters:.6};
  const bundle={dressing:{trees:[tree],ferns:[fern],lamps:[]}};
  const abandoned=cell(),work=view.prepare(abandoned,bundle);
  const disposed=t.mock.method(InstancedMesh.prototype,'dispose');
  assert.equal(work.next().done,false);
  assert.equal(abandoned.root.children.length,0);
  work.return();
  assert.equal(disposed.mock.callCount(),2);
  assert.equal(resources.size,0);

  const whole=view.stage(cell(),bundle),parts=view.prepare(cell(),bundle);
  let step=parts.next(),yields=0;
  while(!step.done){yields++;step=parts.next();}
  assert.ok(yields>=2);
  const instances=handle=>handle.meshes.map(mesh=>[mesh.name,mesh.instanceMatrix.array,mesh.instanceColor?.array]);
  assert.deepEqual(instances(step.value),instances(whole));
  assert.deepEqual(step.value.stats,whole.stats);
  view.remove(whole);
  view.remove(step.value);
  view.dispose();
  assert.equal(resources.size,0);
});

function vegetationShader(material) {
  const shader={...ShaderLib.standard,uniforms:{}};
  new DetailReveal().apply(material);
  material.onBeforeCompile(shader);
  // The fragment stage would otherwise discard plants in fully loaded cells.
  assert.match(shader.vertexShader,/vDetailReveal=1\./);
  assert.equal(shader.vertexShader.split('#include <begin_vertex>').length,2);
  return shader;
}

test('ground plants keep the reveal hook and animate separate blades in the original triangle budget',()=>{
  const geometry=groundPlantGeometry(),wind={value:1},material=groundPlantMaterial(wind);
  const shoot=geometry.attributes.shoot;
  assert.equal(geometry.index.count/3,45);
  assert.equal(shoot.count,geometry.attributes.position.count);
  assert.equal(shoot.array.byteLength,126);
  const phases=new Set();
  for(let i=0;i<shoot.count;i+=7){
    assert.equal(shoot.getX(i),0);
    assert.ok(shoot.getX(i+6)>.9);
    assert.equal(shoot.getY(i),shoot.getY(i+6));
    phases.add(shoot.getY(i));
  }
  assert.equal(phases.size,9);
  assert.equal(vegetationShader(material).uniforms.groundPlantClock,wind);
  disposeStreetModel({geometry,material});
});

test('near tree bark and cutout leaves share wind and reveal while retaining separate materials',async t=>{
  const scene=new Group(),wind={value:1};
  for(const alphaTest of [0,.5])scene.add(new Mesh(new BoxGeometry(1,2,1),new MeshStandardMaterial({alphaTest})));
  t.mock.method(GLTFLoader.prototype,'loadAsync',async()=>({scene}));
  const model=await loadStreetFoliage('oak-mesh',wind);
  assert.equal(model.geometry.groups.length,2);
  const [bark,leaves]=model.material;
  for(const material of [bark,leaves])assert.equal(vegetationShader(material).uniforms.streetWindTime,wind);
  assert.notEqual(bark.customProgramCacheKey(),leaves.customProgramCacheKey());
  const shadow={...ShaderLib.depth,uniforms:{}};
  model.depthMaterial.onBeforeCompile(shadow);
  assert.equal(shadow.uniforms.streetWindTime,wind);
  assert.equal(model.geometry.boundingBox.max.y,1);
  disposeStreetModel(model);
});

test('the oak retains unit bounds, buried roots, outward bark and complete leaf sprays in the scan budget',()=>{
  const geometry=woodlandTreeGeometry();
  const {position,normal,uv}=geometry.attributes,index=geometry.index.array;
  const [bark,leaves]=geometry.groups;
  assert.ok(index.length/3<=4479 && position.count<=5141);
  assert.ok(geometry.boundingBox.min.y<0&&geometry.boundingBox.min.y>-.04);
  assert.equal(geometry.boundingBox.max.y,1);
  const a=new Vector3(),b=new Vector3(),c=new Vector3(),n=new Vector3();
  for(let i=0;i<position.count;i++){
    assert.ok(Math.hypot(position.getX(i),position.getZ(i))<=1.00001);
    assert.ok(Math.abs(n.fromBufferAttribute(normal,i).length()-1)<1e-5);
  }
  for(let i=0;i<index.length;i+=3){
    a.fromBufferAttribute(position,index[i]);
    b.fromBufferAttribute(position,index[i+1]).sub(a);
    c.fromBufferAttribute(position,index[i+2]).sub(a);
    b.cross(c);
    assert.ok(b.lengthSq()>1e-20);
    if(i<bark.count){
      n.fromBufferAttribute(normal,index[i]).add(a.fromBufferAttribute(normal,index[i+1]))
        .add(a.fromBufferAttribute(normal,index[i+2]));
      assert.ok(n.dot(b)>0);
    }
  }
  const first=index[leaves.start];
  assert.equal((position.count-first)%9,0);
  for(let i=first;i<position.count;i+=9){
    // The local texture starts at the top. Each attached stem sits at bottom centre.
    assert.equal(uv.getX(i),0);
    assert.equal(uv.getX(i+1),.5);
    assert.equal(uv.getY(i+1),1);
    assert.equal(uv.getX(i+8),1);
    assert.equal(uv.getY(i+8),0);
  }
  geometry.dispose();
});

test('the distant and street canopies borrow one atlas with a shared lifetime',async t=>{
  const atlas=new Texture(),canopies=new WoodlandCanopyAtlases();
  let disposed=0;
  atlas.addEventListener('dispose',()=>disposed++);
  const loader=t.mock.method(TextureLoader.prototype,'loadAsync',async()=>atlas);
  const [map,street]=await Promise.all([canopies.load('oak'),loadStreetFoliage('oak-canopy',undefined,canopies)]);
  assert.equal(loader.mock.callCount(),1);
  assert.equal(map,street.material.map);
  assert.equal(map,canopies.uniforms.oakCanopy.value);
  const horizon=canopyCardGeometry();
  assert.equal(horizon.index.count/3,4);
  const {position}=street.geometry.attributes;
  assert.ok(street.geometry.index.count/3<=28);
  assert.ok(Array.from({length:position.count},(_,i)=>position.getZ(i)).some(z=>z>0&&z<.5));
  horizon.dispose();
  disposeStreetModel(street);
  assert.equal(disposed,0);
  canopies.dispose();
  assert.equal(disposed,1);
});

test('mapped signposts sit on the curb and the solid pole stays clear of door approaches',()=>{
  const terrain=buildTerrainCell(new MercatorCellScheme().getCellAt(geodeticDegrees(2,48,0),19),
    new TerrainSampler(syntheticElevation('flat')),8);
  const street=new TriangleIndex(new Float32Array([-2,.12,-2,2,.12,-2,2,.12,2,-2,.12,2]),new Uint16Array([0,2,1,0,3,2]));
  const post={position:[0,0,0],model:'signal',bearingRad:0,id:'control/signal/test',origin:'mapped'};
  const [fixture]=refitTraffic([post],street,[]);
  assert.ok(Math.abs(fixture.position[1]-.12)<1e-6);
  assert.deepEqual(refitTraffic([post],street,[{hinge:[-.45,0,2],floor:0,width:.9,dx:1,dz:0}]),[]);
  const world=new TerrainPhysics([terrain],terrain.anchor);
  world.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,
    {schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings:[]},
    undefined,undefined,undefined,[],undefined,trafficSolids([fixture])));
  const walk=z=>world.move({foot:[-1,.16,z],up:[0,1,0],height:1.8,radius:.3},[2,0,0]).position[0];
  assert.ok(walk(0)<-.37);
  assert.ok(walk(.62)>.97);
  world.dispose();
  for(const kind of ['signal','signal-horizontal','stop','stop-jp']){
    const parts=trafficModelParts(kind);
    assert.ok(parts.some(([mesh])=>mesh.attributes.position.count>=8));
    for(const [mesh] of parts){
      assert.ok(mesh.attributes.position.array.every(Number.isFinite));
      mesh.dispose();
    }
  }
});

test('parked vehicles claim complete paved bays and use the same poses for rendering and collisions',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(2,48,0),19);
  const sampler=new TerrainSampler(syntheticElevation('flat'));
  const terrain=buildTerrainCell(id,sampler,8);
  const cover={size:64,materialIds:new Uint8Array(64**2).fill(LAND_SURFACE_IDS.ASPHALT),
    parkingPaint:new Float32Array([-8,51,0,45,-8,0,51,4.8])};
  const vehicles=parkedVehicles(terrain,cover);
  assert.ok(vehicles.length>0&&vehicles.length<=PARKED_VEHICLES.maxPerCell);
  assert.deepEqual(parkedVehicles(terrain,cover),vehicles);
  assert.equal(parkedVehicles(terrain,{...cover,materialIds:new Uint8Array(64**2).fill(LAND_SURFACE_IDS.WATER)}).length,0);
  assert.equal(parkedVehicles(terrain,{...cover,parkingPaint:new Float32Array([-8,51,0,45,.8,0,51,4.8])}).length,0);
  const near=vehicles[0], {width,length}=VEHICLE_BODY[near.body];
  const doorway={hinge:vehiclePoint(near,[-.5,0,.4]),dx:1,dz:0,width:1.55};
  const qualified=parkedVehicles(terrain,cover,{entrances:[doorway]});
  assert.ok(qualified.every(car=>car.seed!==near.seed));
  assert.equal(vehicleSolids(vehicles).length,vehicles.length*PARKED_VEHICLES.trianglesPerVehicle*3);

  const walls=buildBuildingWallIndex(terrain,{schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings:[]},
    undefined,undefined,undefined,[],undefined,vehicleSolids([near]));
  const world=new TerrainPhysics([terrain],terrain.anchor);
  assert.equal(world.setBuildingWalls(terrain,walls),true);
  const cross=(z)=>world.move({foot:vehiclePoint(near,[width*.5+1,0,z]),up:[0,1,0],height:1.8,radius:.3},
    near.right.map(v=>-v*4));
  const sideDistance=result=>result.position.reduce((sum,value,i)=>sum+(value-near.position[i])*near.right[i],0);
  assert.ok(sideDistance(cross(0))>width*.5,'the side of the car stops a walking player');
  assert.ok(sideDistance(cross(length*.5+.65))<-width*.5,'the lane ahead of the car stays clear');
  assert.equal(vehicleArrival([near],near.position).length,4);
  world.dispose();

  for(const body of ['hatchback','estate']){
    const close=vehicleGeometry(body), far=vehicleGeometry(body,true);
    for (const model of [close,far]) {
      model.computeBoundingBox();
      assert.ok(model.boundingBox.min.y>=-.002&&model.boundingBox.max.y>=VEHICLE_BODY[body].roof-.001);
      assert.ok(model.attributes.position.array.every(Number.isFinite));
    }
    assert.ok(far.attributes.position.count<close.attributes.position.count*.55);
    assert.ok(close.boundingBox.min.distanceTo(far.boundingBox.min)<.035);
    close.dispose();
    far.dispose();
  }
});

import { addCurbVehicles } from '../../src/physics/parking-vehicles.ts';
import { curbBays } from '../../src/generation/dressing/curb-bays.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { restoredCar, savedCar, updateCondition } from '../../demo/runtime/vehicle-state.mjs';

test('curb parking follows traffic, respects crossings and needs a usable sidewalk and lane',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(-73.99,40.741,0),19);
  const n=2**id.level, origin=[id.x/n,id.y/n], [mx,my]=metricAt(origin);
  const at=(x,y)=>[origin[0]+x/mx,origin[1]+y/my];
  const point=([x,y])=>({u:{n:x,d:1},v:{n:y,d:1}});
  const survey={edges:[[at(2,12),at(55,12),at(55,29),at(2,29)]],depth:()=>16,sidewalk:()=>true};
  const attributes={structure:'ground',sourceClass:'primary',category:'PRIMARY',oneway:'forward'};
  const graph={edges:[{a:point(at(0,20)),b:point(at(58,20)),attributes}]};
  const bays=curbBays(id,survey,graph,[],true);
  assert.ok(bays.length>0&&bays.length<=6);
  assert.ok(bays.every(b=>Math.sin(b.heading)>.99));
  assert.deepEqual(curbBays(id,{...survey,depth:()=>5},graph,[],true),[]);
  assert.deepEqual(curbBays(id,{...survey,sidewalk:()=>false},graph,[],true),[]);
  const x=bays[0].u*mx/n;
  assert.ok(!curbBays(id,survey,graph,[{a:at(x,8),b:at(x,32)}],true).some(b=>b.seed===bays[0].seed));
  attributes.bikeLane='both';
  assert.deepEqual(curbBays(id,survey,graph,[],true),[]);
  const terrain=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),8);
  const cars=[], bay={seed:16,body:'cab',u:.5,v:.5,heading:Math.PI/2};
  addCurbVehicles(cars,[bay,{...bay,seed:18},{...bay,u:.99,seed:19}],terrain,{});
  assert.equal(cars.length,1);
  assert.ok(cars[0].forward[0]>.99);
  const blocked=[];
  addCurbVehicles(blocked,[bay],terrain,{obstacles:[cars[0].position]});
  assert.equal(blocked.length,0);
});

test('vehicle pose survives a change of anchor and streaming never causes crash damage',()=>{
  const row={id:'web-mercator/19/264982/182397:16',body:'cab',lon:-73.99,lat:40.741,alt:15,
    heading:-2.34,tilt:.12,roll:-.07,fuel:.48,condition:1};
  const car=restoredCar(row,19), saved=savedCar(car);
  assert.notEqual(car.key,row.id.split(':')[0]);
  for(const key of ['lon','lat','alt','heading','tilt','roll','fuel','condition'])
    assert.ok(Math.abs(saved[key]-row[key])<1e-6,key);
  updateCondition(car,12,0,'streaming',.02);
  assert.equal(car.condition,1);
  updateCondition(car,12,0,'obstacle',.02);
  assert.ok(car.condition<1&&car.fuel<row.fuel);
});

import { SIDEWALK_SCENES, sidewalkScene } from '../../src/generation/dressing/sidewalk-scenes.ts';
import { sidewalkGeometry } from '../../demo/render/sidewalk-scenes.mjs';
import { cityStreetObstacles } from '../../demo/render/traffic-fixtures.mjs';
import { weatherAt } from '../../demo/game/weather.mjs';
import { roofPad } from '../../demo/render/city-roofs.mjs';

test('sidewalk furnishings use venue context and share their width with collision',()=>{
  assert.equal(sidewalkScene(1,{use:'healthcare'}),'street-aid');
  assert.equal(sidewalkScene(1,{storefrontCategory:'dining'}),'street-coffee');
  assert.equal(sidewalkScene(1,{typology:'station'}),'street-suitcase');
  assert.equal(sidewalkScene(1,{use:'education'}),'street-bike');
  for(const [kind,[height,width,depth]] of Object.entries(SIDEWALK_SCENES)){
    const entries=[{kind,position:[0,0,0],bearingRad:0}];
    const geometry=sidewalkGeometry(entries);
    geometry.computeBoundingBox();
    const {min,max}=geometry.boundingBox;
    assert.ok(min.y>-.041&&max.y<=height+.06,kind);
    assert.ok(Math.max(-min.x,max.x)<width/2+.065,kind);
    assert.ok(Math.max(-min.z,max.z)<depth/2+.07,kind);
    assert.ok(geometry.index.count/3<950,kind);
    const [bounds]=cityStreetObstacles(entries,[]);
    assert.equal(bounds.halfWidth,width/2);
    assert.equal(bounds.radius,depth/2);
    geometry.dispose();
  }
});

test('rooftop pads reject slots, narrow decks and courtyards',()=>{
  const ring=(w,d)=>[[-w,0,-d],[w,0,-d],[w,0,d],[-w,0,d]];
  assert.ok(roofPad({outer:ring(6,5),holes:[]},2.1));
  assert.equal(roofPad({outer:ring(6,1),holes:[]},2.1),undefined);
  assert.equal(roofPad({outer:ring(6,5),holes:[ring(4,4)]},2.1),undefined);
});

test('weather follows the save clock and heavy precipitation affects grip and detection',()=>{
  const at=t=>weatherAt(42,0,t);
  assert.deepEqual(at(456),weatherAt(42,0,456));
  assert.equal(at(78).rain,0);
  assert.ok(at(449).rain>at(220).rain&&at(449).hearing<at(220).hearing);
  assert.equal(at(449).grip,.76);
  assert.ok(weatherAt(42,2,372).snow>.9);
  assert.ok(weatherAt(42,1,152).heat>.9);
  for(const t of [100,200,300,400,500,600,700])for(const field of ['fog','wet','rain','grip','wind'])
    assert.ok(Math.abs(at(t-.001)[field]-at(t)[field])<.001);
});

import { drivenBody, sampleCarHandle, swingDoor, updateDoor } from '../../demo/render/driven-car.mjs';
test('the access door pivots out on either side, leaving one active instance after closing',()=>{
  const geometry=new BoxGeometry();
  const source=new MeshStandardMaterial();
  const {rig,material}=drivenBody(source,'estate');
  const mesh=new InstancedMesh(geometry,material,2);
  const car={rig,mesh};
  for(const side of [-1,1]){
    swingDoor(car,side,100);
    updateDoor(car,510);
    const matrix=new Matrix4();
    mesh.getMatrixAt(1,matrix);
    const hinge=new Vector3(side*rig.size.value.x*.93,0,rig.size.value.z-.39);
    assert.ok(hinge.clone().applyMatrix4(matrix).distanceTo(hinge)<1e-6);
    assert.ok(hinge.clone().add(new Vector3(0,0,-1)).applyMatrix4(matrix).x*side>1.3);
    updateDoor(car,921);
    assert.equal(mesh.count,1);
    assert.equal(rig.state.value.w,0);
  }
  geometry.dispose();source.dispose();material.dispose();mesh.dispose();
});

import { streetStairs } from '../../demo/regional/streets/subway.mjs';
import { stairLanding } from '../../src/generation/dressing/sidewalk-scenes.ts';

test('23 St stairs have a single owner and require an uninterrupted pedestrian side',()=>{
  const points=[];
  for(let x=154388;x<=154389;x++)for(let y=197066;y<=197068;y++)
    points.push(...streetStairs({x,y,level:19}));
  assert.equal(new Set(points.map(String)).size,8);
  const curb=[[[-10,0],[10,0]]];
  assert.equal(stairLanding([0,1.25],curb,1,1,([,z])=>z>0&&z<3),undefined);
  assert.equal(stairLanding([0,1.25],[],1,1,()=>true),undefined);
  const fit=stairLanding([0,1.25],curb,1,1,([x,z])=>x<1&&z>0&&z<5);
  assert.ok(fit.map[0]<0);
  assert.ok(Math.abs(fit.bearingRad)<.001);
});

import { DrivingSession } from '../../demo/runtime/driving-session.mjs';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { MetricPlayer } from '../../src/runtime/metric-player.ts';
import { streamCellKey } from '../../src/streaming/selection.ts';

test('exiting a car by a wall uses the other side or stays seated between walls',t=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(2,48,0),19);
  const base=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),8);
  const terrain={...base,positions:new Float32Array([-9,0,-9,9,0,-9,-9,0,9,9,0,9]),
    indices:new Uint16Array([0,2,1,1,2,3])};
  const frame=terrain.anchor,physics=new TerrainPhysics([terrain],frame);
  t.after(()=>physics.dispose());
  const driver=new MetricPlayer(threeLocalToEcef([0,0,0],frame),frame,physics,true);
  const session={player:driver,physics,view:{scene:new Group(),renderer:{shadowMap:{}}},root:new Group(),draw(){}};
  const district={stream:{config:{level:id.level}},records:new Map([[streamCellKey(id),{stage:'ready'}]]),refreshVehicles(){}};
  const driving=new DrivingSession(session,district);
  const pose={body:'estate',position:[0,0,0],forward:[0,0,1],up:[0,1,0],right:[1,0,0]};
  const car={pose,anchor:frame};
  const side=VEHICLE_BODY.estate.width/2+.49;
  function walls(sides){
    const points=sides.flatMap(x=>[x,0,-4,x,3,-4,x,3,4,x,0,4]);
    const indices=sides.flatMap((_,i)=>[0,1,2,0,2,3,2,1,0,3,2,0].map(k=>k+i*4));
    physics.setBuildingWalls(terrain,new TriangleIndex(Float32Array.from(points),Uint16Array.from(indices)));
  }
  driving.active={car,speed:0,side:1};
  walls([side,-side]);
  assert.equal(driving.exit().action,'blocked');
  assert.equal(session.player,driver);
  assert.equal(driving.parked.size,0);
  assert.equal(car.doorSwing,undefined);
  walls([side]);
  assert.equal(driving.exit().action,'exited');
  assert.equal(car.doorSwing.side,-1);
  assert.equal(driving.active,null);
  assert.ok(ecefToThreeLocal(session.player.state.ecefPosition,frame)[0]<-side);
  assert.ok(session.player.state.grounded);
  assert.equal(driving.parked.get(car.key).size,1);
});

test('preparing the common tree textures shares each model with cells and skips a disposed view', async t=>{
  const uploads=[],textures=[],canopies=new WoodlandCanopyAtlases();
  const fetch=async()=>{const map=new Texture();textures.push(map);return map;};
  t.mock.method(TextureLoader.prototype,'loadAsync',fetch);
  t.mock.method(canopies,'fetch',fetch);
  const view=new StreetGreeneryView({canopies,warmMesh(mesh){uploads.push(mesh.material.map);}});
  view.primeFoliage();
  const pending=new InstancedMesh(new BoxGeometry(),new MeshStandardMaterial(),1);
  pending.userData.streetModel='oak-canopy';
  await view.requestModel(pending);
  await Promise.all([...view.models.values()].map(entry=>entry.loading));
  assert.equal(textures.length,2);
  assert.equal(uploads.length,2);
  assert.ok(uploads.includes(pending.material.map));
  assert.equal(pending.material.map,canopies.uniforms.oakCanopy.value);
  const other=new StreetGreeneryView({canopies,warmMesh(){uploads.push(null);}});
  other.primeFoliage();
  const work=[...other.models.values()].map(entry=>entry.loading);
  other.dispose();
  await Promise.all(work);
  assert.equal(uploads.length,2);
  view.dispose();
  canopies.dispose();
});

test('parked-car warmup uses the lit instancing variant and releases the temporary batch',async()=>{
  let compiled=0,uploaded=0,released=0;
  const scene=new Group(),material=new MeshStandardMaterial(),geometry=new BoxGeometry();
  const view=new StreetGreeneryView({scene,renderer:{
    async compileAsync(group,camera,world){
      assert.equal(world,scene);
      assert.equal(scene.children.length,0);
      assert.equal(group.children[0].material,material);
      assert.ok(group.children[0].instanceColor);
      group.children[0].addEventListener('dispose',()=>released++);
      compiled++;
    }
  },warmMeshes(meshes){assert.equal(meshes[0].geometry,geometry);uploaded++;}});
  view.loadVehicles=async()=>new Map([['estate',{near:{geometry,material}}]]);
  await view.prepareVehicles();
  assert.deepEqual([compiled,uploaded,released],[1,1,1]);
  view.dispose();
  await view.prepareVehicles();
  assert.deepEqual([compiled,uploaded,released],[1,1,1]);
  geometry.dispose();material.dispose();
});

test('righting the chair preserves its paint, feet and shared geometry until disposal',async t=>{
  const {RefugeProps}=await import('../../demo/render/refuge-props.mjs');
  const {MeshoptDecoder}=await import('three/addons/libs/meshopt_decoder.module.js');
  const prior={self:globalThis.self,createImageBitmap:globalThis.createImageBitmap};
  t.after(()=>{for(const [k,v] of Object.entries(prior))if(v===undefined)delete globalThis[k];else globalThis[k]=v;});
  globalThis.self=globalThis;
  globalThis.createImageBitmap=async()=>({width:1,height:1});
  const file=await readFile(new URL('../demo/assets/streets/refuge-props.glb',import.meta.url));
  const {scene}=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(Uint8Array.from(file).buffer,'');
  const props=new RefugeProps({});
  assert.equal(props.model('restoredChair'),undefined);
  props.template=scene;
  const chair=scene.getObjectByName('chair');
  props.models.set('chair',chair);
  const model=props.model('restoredChair');
  assert.equal(model,props.model('restoredChair'));
  assert.equal(model.material,chair.material);
  assert.notEqual(model.geometry,chair.geometry);
  assert.ok(Math.abs(chair.geometry.boundingBox.max.y-.47)<.001);
  const {min,max}=model.geometry.boundingBox;
  assert.ok(Math.abs(min.y)<.001&&Math.abs(max.y-.92)<.001);
  assert.ok(max.x-min.x<.461&&max.z-min.z<.68);
  const feet=new Set(),a=model.geometry.attributes.position;
  for(let i=0;i<a.count;i++)if(a.getY(i)<.008)feet.add([a.getX(i)>0,a.getZ(i)>0].join());
  assert.equal(feet.size,4);
  let freed=0;
  model.geometry.addEventListener('dispose',()=>freed++);
  props.dispose();
  assert.equal(freed,1);
});

test('the door is clear before the driver steps through and closes after the move',()=>{
  const geometry=new BoxGeometry(),source=new MeshStandardMaterial();
  const {rig,material}=drivenBody(source,'hatchback');
  const mesh=new InstancedMesh(geometry,material,2);
  const car={rig,mesh};
  for(const s of [-1,1]){
    for(const entry of [true,false]){
      swingDoor(car,s,0,entry);
      updateDoor(car,101);
      if(entry)assert.equal(mesh.count,1);
      else assert.ok(s*rig.state.value.w>.2);
      for(const ms of entry?[455,520,635]:[228,329,452]){
        updateDoor(car,ms);
        assert.equal(mesh.count,2);
        assert.ok(s*rig.state.value.w>.89);
      }
      updateDoor(car,821);
      assert.equal(mesh.count,1);
    }
  }
  geometry.dispose();source.dispose();material.dispose();mesh.dispose();
});

test('hand IK goal rides the actual door instance in a rotated car on either side',()=>{
  const geometry=new BoxGeometry(),source=new MeshStandardMaterial();
  const {rig,material}=drivenBody(source,'cab');
  const mesh=new InstancedMesh(geometry,material,2);
  mesh.rotation.y=.78;
  mesh.position.set(6,.4,-1);
  const car={rig,mesh},point=new Vector3(),normal=new Vector3(),m=new Matrix4();
  for(const s of [-1,1]){
    swingDoor(car,s,0,true);
    updateDoor(car,0);
    assert.ok(sampleCarHandle(car,s,point,normal));
    const local=mesh.worldToLocal(point.clone());
    assert.equal(sampleCarHandle(car,-s,point,normal),false);
    for(const now of [120,176,266,442]){
      updateDoor(car,now);
      assert.ok(sampleCarHandle(car,s,point,normal));
      if(mesh.count===2)mesh.getMatrixAt(1,m);else m.identity();
      assert.ok(local.clone().applyMatrix4(m).applyMatrix4(mesh.matrixWorld).distanceTo(point)<1e-6);
      assert.ok(Math.abs(normal.length()-1)<1e-6);
    }
    updateDoor(car,822);
    assert.equal(sampleCarHandle(car,s,point,normal),false);
  }
  geometry.dispose();source.dispose();material.dispose();mesh.dispose();
});
