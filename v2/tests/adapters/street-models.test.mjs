import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Group, InstancedMesh, Vector3, Matrix4, PerspectiveCamera, Texture, TextureLoader } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { disposeStreetModel, loadStreetFoliage, prepareStreetFurniture, STREET_FURNITURE_MODELS } from '../../demo/render/street-models.mjs';
import { StreetGreeneryView } from '../../demo/render/street-greenery.mjs';
import {WoodlandCanopyAtlases} from '../../demo/render/woodland-canopy.mjs';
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

test('a mapped palm has two shared meshes with the same trunk placement', () => {
  const resources = new Set(), camera = new PerspectiveCamera();
  const cell = { root: new Group(), packet: { bounds: { min: [0, 0, 0], max: [65, 0, 65] } }, resources };
  const view = new StreetGreeneryView({camera,resources,renderer:{shadowMap:{}},
    own(resource){resources.add(resource);},findCell(){return cell;}});
  const palm={position:[12,0,9],bearingRad:.3,radiusMeters:2.1,heightMeters:8,leafTint:0,variant:'palm'};
  const handle=view.stage(cell,{dressing:{trees:[palm],lamps:[]}});
  view.commit(handle);
  const [{near,distant}]=handle.loadLevels;
  assert.equal(near.count,1);
  assert.equal(near.instanceMatrix,distant.instanceMatrix);
  assert.ok(distant.geometry.attributes.position.count<near.geometry.attributes.position.count);
  const matrix=new Matrix4(); near.getMatrixAt(0,matrix);
  assert.deepEqual(new Vector3().setFromMatrixPosition(matrix).toArray(),palm.position);
  assert.equal(matrix.elements[5],8);
  view.remove(handle);
  view.dispose();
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

test('the distant and street canopies borrow one atlas with a shared lifetime',async t=>{
  const atlas=new Texture(),canopies=new WoodlandCanopyAtlases();
  let disposed=0;
  atlas.addEventListener('dispose',()=>disposed++);
  const loader=t.mock.method(TextureLoader.prototype,'loadAsync',async()=>atlas);
  const [map,street]=await Promise.all([canopies.load('oak'),loadStreetFoliage('oak-canopy',undefined,canopies)]);
  assert.equal(loader.mock.callCount(),1);
  assert.equal(map,street.material.map);
  assert.equal(map,canopies.uniforms.oakCanopy.value);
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
