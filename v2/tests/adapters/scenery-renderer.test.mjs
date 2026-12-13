import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, BoxGeometry, Color, Group, InstancedBufferAttribute, InstancedBufferGeometry, InstancedMesh, Matrix4, Mesh, PerspectiveCamera, Scene, Texture, Vector3 } from 'three';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { frameTransform } from '../../src/geo/floating-origin.ts';
import { ReliefHorizon } from '../../demo/render/relief-horizon.mjs';
import { DetailReveal } from '../../demo/render/detail-reveal.mjs';
import { DAYLIGHT } from '../../demo/render/district-atmosphere.mjs';
import { updateGroundPlants } from '../../demo/render/ground-plants.mjs';
import { StreetGreeneryView } from '../../demo/render/street-greenery.mjs';
import { TerrainView } from '../../demo/render/terrain-view.mjs';
import { addSurfaceDetail, surfaceFrame } from '../../demo/render/surface-detail.mjs';
import { treeGround } from '../../demo/render/tree-ground.mjs';
import { unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';

const anchor = createGeoAnchor(geodeticDegrees(2.34,48.86,42));
const tile = {level:16,x:33193,y:22520};
const detailCell = (x,y) => ({level:17,x:tile.x*2+x,y:tile.y*2+y});

test('Semoy road and ground detail keep the same phase on both sides of an origin wrap',()=>{
  const local=(lon,alt)=>createGeoAnchor(geodeticDegrees(lon,47.93203,alt));
  const a=local(1.949,120),b=local(1.9508,123),point=local(1.9499,121);
  const frame=surfaceFrame(a);
  assert.deepEqual(frame,surfaceFrame(b));
  function project(anchor,kind){
    const material=addSurfaceDetail({},null,anchor,kind,{frame});
    const shader={uniforms:{},vertexShader:'',fragmentShader:''};
    material.onBeforeCompile(shader);
    const {zeranaBasis,zeranaOffset}=shader.uniforms;
    return new Vector3(...ecefToThreeLocal(point.ecef,anchor)).applyMatrix3(zeranaBasis.value).add(zeranaOffset.value);
  }
  const delta=project(a,'road').sub(project(b,'ground'));
  assert.ok(Math.abs(delta.x)>127);
  for(const d of [delta.x,delta.z]){
    for(const period of [128,16,4,2,128/48,128/86,128/43,.8,.5]){
      assert.ok(Math.abs(d/period-Math.round(d/period))<1e-6);
    }
  }
});

test('a tree on an edge shades a late neighbour and leaves neither a stain nor a GPU texture after eviction',()=>{
  const view=Object.assign(Object.create(TerrainView.prototype),{cellIndex:new Map(),cellViews:[],resources:new Set(),scans:null});
  const level=19,x=264990,y=182396;
  const trunk=createGeoAnchor({...unprojectMercator({u:(x+1)/2**level,v:(y+.5)/2**level}),ellipsoidHeightMeters:110});
  const cover={size:4,rgba:new Uint8Array(64).fill(255),materialIds:new Uint8Array(16).fill(11)};
  function install(column) {
    const id={x:column,y,level},packet={id,anchor:trunk};
    const cell={packet,resources:new Set(),root:new Group()};
    cell.groundMaterial=view.makeGroundMaterial(packet,cover,r=>{cell.resources.add(r);return view.own(r);});
    view.cellIndex.set(`web-mercator/${level}/${column}/${y}`,cell);
    view.cellViews.push(cell);
    view.stitchGround(id);
    return cell;
  }
  const west=install(x);
  view.paintDistrictFrontage(west,null,{trees:[{variant:'street',radiusMeters:2,position:[0,0,0]}]});
  const east=install(x+1);
  const left=west.groundMaterial[treeGround],right=east.groundMaterial[treeGround];
  const {data,width}=left.trunks.value.image;
  const edge=width*width/2;
  assert.ok(data[edge+width-1]>160);
  assert.equal(data[edge+width-1],right.trunks.value.image.data[edge]);
  let releases=0;
  for(const mask of [left,right])mask.trunks.value.addEventListener('dispose',()=>releases++);
  view.removeCell(west.packet.id);
  assert.equal(releases,2);
  assert.equal(right.hasTrunks.value,false);
  assert.equal(right.trunks.value,null);
  view.removeCell(east.packet.id);
  assert.equal(view.resources.size,0);
});

test('streamed vegetation uploads real instance buffers in small batches without revealing the cell',()=>{
  const scene=new Scene(), group=new Group(), geometry=new BoxGeometry();
  geometry.setDrawRange(6,12);
  scene.add(group);
  group.visible=false;
  const map=new Texture();
  const meshes=Array.from({length:5},(_,i)=>{
    const mesh=new InstancedMesh(geometry,undefined,2);
    mesh.material.map=map;
    mesh.setColorAt(0,new Color(i%2 ? 0xeeeeee : 0xffffff));
    group.add(mesh);
    return mesh;
  });
  let target=null, fail=false;
  const batches=[], texturing=[];
  const view=Object.assign(Object.create(TerrainView.prototype),{scene,renderer:{
    shadowMap:{autoUpdate:false,needsUpdate:true},
    getRenderTarget:()=>target,
    setRenderTarget:value=>{target=value;},
    initTexture:texture=>texturing.push(texture),
    render(warmScene){
      assert.equal(geometry.drawRange.count,12);
      assert.equal(this.shadowMap.needsUpdate,false);
      assert.ok(warmScene.children.every(proxy=>proxy.isInstancedMesh&&proxy.geometry===geometry&&!proxy.material.visible));
      const actual=warmScene.children.map(proxy=>meshes.findIndex(mesh=>
        mesh.instanceMatrix===proxy.instanceMatrix&&mesh.instanceColor===proxy.instanceColor));
      batches.push(actual);
      if(fail)throw new Error('test upload failure');
    },
  }});
  const greenery=new StreetGreeneryView(view), handle={meshes,uploadCursor:0};
  assert.equal(greenery.warmNext(handle),false);
  assert.equal(greenery.warmNext(handle),true);
  assert.deepEqual(batches,[[0,1,2],[3,4]]);
  assert.deepEqual(texturing,[map]);
  map.needsUpdate=true;
  fail=true;
  assert.throws(()=>view.warmMesh(meshes[0]),/test upload failure/);
  assert.deepEqual(texturing,[map,map]);
  assert.deepEqual(geometry.drawRange,{start:6,count:12});
  assert.equal(view.warmScene.children.length,0);
  assert.equal(view.renderer.shadowMap.needsUpdate,true);
  assert.equal(target,null);
  assert.equal(group.visible,false);
  assert.deepEqual(group.children,meshes);
  view.warmTarget.dispose();
  view.warmMaterial.dispose();
});

test('ground plant batches keep all roots within the fade through movement, reflections and a rebase',()=>{
  const geometry=new InstancedBufferGeometry();
  const plots=new Float32Array([0,2,0,0, 10,2,0,1, 21,3,0,2, 24,3,0,4, 41,3,0,0]);
  const data=new InstancedBufferAttribute(new Float32Array(plots.length),4);
  geometry.setAttribute('groundPlant',data);
  geometry.boundingBox=new Box3(new Vector3(0,0,0),new Vector3(45,5,0));
  const mesh=new Mesh(geometry);
  mesh.userData.selection={plots,eye:new Vector3(Infinity,Infinity,Infinity),world:null};
  mesh.position.x=4;
  const world={},eye=new Vector3(0,0,0);
  const selected=()=>Array.from(data.array.slice(0,geometry.instanceCount*4)).filter((_,i)=>i%4===0);
  updateGroundPlants(mesh,eye,world);
  assert.deepEqual(selected(),[0,10,21]);
  updateGroundPlants(mesh,eye.set(2,12,0),world);
  assert.deepEqual(selected(),[0,10,21]);
  updateGroundPlants(mesh,eye.set(7,-12,0),world);
  assert.deepEqual(selected(),[0,10,21,24]);
  mesh.position.x=30;
  updateGroundPlants(mesh,eye,{});
  assert.deepEqual(selected(),[0]);
  mesh.position.x=60;
  updateGroundPlants(mesh,eye,{});
  assert.equal(geometry.instanceCount,0);
  assert.equal(mesh.visible,false);
  mesh.geometry.dispose();
  mesh.material.dispose();
});
function triangle(kind) {
  return {kind, positions:new Float32Array([0,0,0,0,0,1,1,0,0]),
    normals:new Float32Array([0,1,0,0,1,0,0,1,0]),uvs:new Float32Array([0,0,0,1,1,0]),
    indices:new Uint16Array([0,1,2]),colors:new Uint8Array(9).fill(255),
    ...(kind === 'cover' ? {map:{size:1,rgba:new Uint8Array([123,125,90,255])}} : {})};
}

test('distant scenery hands each layer to its ready, visible cell independently', () => {
  const scene=new Scene();
  scene.matrixAutoUpdate=false;
  const horizon = new ReliefHorizon(scene);
  const [northWest,southEast] = [detailCell(0,0),detailCell(1,1)];
  horizon.sync(anchor,[northWest,southEast],[],{cover:[northWest,southEast],roads:[northWest]});
  horizon.installScenery([{id:tile,revision:'sample',anchor,layers:['cover','road','water','buildings','trees'].map(triangle)}],anchor);
  const sector = horizon.scenery.values().next().value;
  const layer = kind => sector.layers.find(value => value.kind === kind);
  const mask = kind => Array.from(layer(kind).coverage.value.image.data);
  assert.deepEqual(mask('cover'),[255,0,0,255]);
  assert.deepEqual(mask('road'),[255,0,0,0]);
  assert.deepEqual(mask('water'),[0]);
  assert.deepEqual(mask('buildings'),[0]);
  assert.deepEqual(mask('trees'),[0]);

  const prior = layer('road').coverage.value;
  horizon.sync(anchor,[southEast],[],{cover:[southEast],water:[southEast],buildings:[southEast],vegetation:[southEast]});
  assert.deepEqual(mask('cover'),[0,0,0,255]);
  assert.notEqual(layer('road').coverage.value,prior);
  assert.deepEqual(mask('road'),[0]);
  assert.deepEqual(mask('water'),[0,0,0,255]);
  assert.deepEqual(mask('buildings'),[0,0,0,255]);
  assert.deepEqual(mask('trees'),[0,0,0,255]);
  const next = createGeoAnchor(geodeticDegrees(2.341,48.861,54));
  horizon.sync(next,[southEast]);
  const {translationMeters} = frameTransform(anchor,next);
  assert.deepEqual(sector.group.matrix.elements.slice(12,15),Array.from(translationMeters));
  scene.updateMatrixWorld();
  assert.deepEqual(layer('water').mesh.matrixWorld.elements.slice(12,15),Array.from(translationMeters));
  assert.deepEqual(mask('water'),[0,0,0,255],'floating origin preserves ownership');
  horizon.setSceneryLayers({roads:false,water:false});
  assert.deepEqual(horizon.scenerySnapshot().visible,{cover:1,buildings:1,trees:1});
  horizon.setPhotoReference(true);
  assert.deepEqual(horizon.scenerySnapshot().visible,{});
  horizon.clear();
  assert.equal(horizon.scenerySnapshot().bytes,0);
});

test('only building and vegetation masks follow an in-flight detail reveal',()=>{
  const horizon = new ReliefHorizon(new Scene());
  const id = detailCell(0,0), name = `${id.level}/${id.x}/${id.y}`;
  const progress = new Map([[name,.5]]);
  const coverage = {cover:[id],roads:[id],buildings:[id],vegetation:[id]};
  horizon.sync(anchor,[id],[],coverage,progress);
  horizon.installScenery([{id:tile,revision:'reveal',anchor,layers:['cover','road','buildings','trees'].map(triangle)}],anchor);
  const layers = horizon.scenery.values().next().value.layers;
  assert.deepEqual(layers.map(layer=>layer.coverage.value.image.data[0]),[255,255,128,128]);
  progress.set(name,.75);
  horizon.syncSceneryReveal(progress);
  assert.deepEqual(layers.map(layer=>layer.coverage.value.image.data[0]),[255,255,191,191]);
  progress.clear();
  horizon.syncSceneryReveal(progress);
  assert.deepEqual(layers.map(layer=>layer.coverage.value.image.data[0]),[255,255,255,255]);
  horizon.clear();
});

test('distant cells dissolve once while a cell close to the player is revealed immediately',()=>{
  const reveal = new DetailReveal(), id = detailCell(0,0);
  const key = `${id.level}/${id.x}/${id.y}`;
  const root = new Group();
  root.matrix.makeTranslation(80,0,0);
  const cell = {root,packet:{id,bounds:{min:[-10,0,-10],max:[10,0,10]}}};
  const detail = {key:'web-mercator/'+key,stage:'ready'};
  const records = new Map([[detail.key,detail]]);
  reveal.update([cell],records,[0,0,0],1000);
  assert.equal(reveal.progress.get(key),0);
  reveal.update([cell],records,[0,0,0],1240);
  assert.ok(reveal.progress.get(key)>0&&reveal.progress.get(key)<1);
  assert.equal(reveal.uniforms.detailRevealTiles.value[0].x,80);
  reveal.update([cell],records,[64,0,0],1250);
  assert.equal(reveal.progress.size,0);
  assert.equal(reveal.uniforms.detailRevealCount.value,0);
  root.visible = false;
  reveal.update([cell],records,[0,0,0],1260);
  root.visible = true;
  reveal.update([cell],records,[0,0,0],1270);
  assert.equal(reveal.progress.size,0);
});

test('scenery refresh deduplicates sectors and preserves the last valid revision on a rejected update', () => {
  const scene = new Scene(), horizon = new ReliefHorizon(scene);
  const packet = {id:tile,revision:'first',anchor,layers:[triangle('road'),triangle('cover')]};
  horizon.installScenery([packet,packet],anchor);
  const first = horizon.scenery.values().next().value;
  assert.equal(horizon.scenerySnapshot().triangles,2);
  const bad = {...packet,revision:'bad',layers:[triangle('road'),{...triangle('cover'),uvs:new Float32Array(0)}]};
  horizon.installScenery([bad],anchor);
  assert.equal(horizon.scenery.values().next().value,first);
  let disposed = 0;
  for (const layer of first.layers) layer.mesh.geometry.addEventListener('dispose',() => disposed++);
  horizon.installScenery([{...packet,revision:'next'}],anchor);
  assert.equal(disposed,2);
  assert.equal(horizon.scenery.values().next().value.revision,'next');
  horizon.clear();
  assert.equal(scene.children.length,0);
});

test('a scenery revision keeps the old sector visible until its shaders are ready', async () => {
  const scene=new Scene(),horizon=new ReliefHorizon(scene);
  const first={id:tile,revision:'first',anchor,layers:[triangle('cover')]};
  horizon.installScenery([first],anchor);
  let release;
  const compiling=new Promise(resolve=>{release=resolve;});
  const replacement=horizon.installScenery([{...first,revision:'next'}],anchor,[0,0,0],undefined,()=>compiling);
  assert.equal(horizon.scenery.values().next().value.revision,'first');
  release();
  await replacement;
  assert.equal(horizon.scenery.values().next().value.revision,'next');

  let staged;
  const cancelled=horizon.installScenery([{...first,revision:'cancelled'}],anchor,[0,0,0],undefined,
    group=>{staged=group;return new Promise(resolve=>{release=resolve;});});
  await Promise.resolve();
  let disposed=0;
  staged.children[0].geometry.addEventListener('dispose',()=>disposed++);
  horizon.clear();
  release();
  await cancelled;
  assert.equal(disposed,1);
  assert.equal(horizon.scenery.size,0);
  assert.equal(scene.children.length,0);
});

test('scenery keeps seam triangles and restores building indices as detailed cells move',()=>{
  const scene=new Scene(),horizon=new ReliefHorizon(scene);
  const northwest=detailCell(0,0),northeast=detailCell(1,0);
  const positions=new Float32Array(27),normals=new Float32Array(27),colors=new Uint8Array(27).fill(255);
  const uvs=new Float32Array([
    .10,.20,.14,.20,.10,.24,
    .48,.20,.53,.20,.48,.24,
    .65,.20,.70,.20,.65,.25,
  ]);
  const indices=new Uint16Array([0,1,2,3,4,5,6,7,8]);
  horizon.sync(anchor,[northwest],[],{buildings:[northwest]});
  horizon.installScenery([{id:tile,revision:'coverage',anchor,layers:[{kind:'buildings',positions,normals,colors,uvs,indices}]}],anchor);
  const [{mesh}]=horizon.scenery.values().next().value.layers;
  const active=()=>Array.from(mesh.geometry.index.array.subarray(0,mesh.geometry.drawRange.count));
  assert.deepEqual(active(),[3,4,5,6,7,8]);
  assert.equal(horizon.scenerySnapshot().coveredBuildingTriangles,1);
  horizon.sync(anchor,[northeast],[],{buildings:[northeast]});
  assert.deepEqual(active(),[0,1,2,3,4,5]);
  horizon.sync(anchor,[],[],{buildings:[]});
  assert.deepEqual(active(),Array.from(indices));
  assert.deepEqual(Array.from(indices),[0,1,2,3,4,5,6,7,8]);
  assert.deepEqual(mesh.geometry.index.updateRanges,[{start:0,count:9}]);
  horizon.clear();
  assert.equal(horizon.scenerySnapshot().buildingIndexBytes,0);
});

test('one foliage batch keeps observed dimensions and shares the atlas between trees and shrubs',()=>{
  const horizon=new ReliefHorizon(new Scene());
  const data=new Float32Array([0,5,0,.24,.25,17,5,0,2,2, 20,3,-2,.75,.73,2,3,0,3,3]);
  const sector={id:tile,revision:'canopies',anchor,layers:[{kind:'trees',canopies:data}]};
  horizon.installScenery([sector],anchor);
  const record=horizon.scenery.values().next().value.layers[0],{mesh}=record;
  assert.equal(mesh.count,2);
  assert.equal(horizon.scenerySnapshot().triangles,8);
  assert.deepEqual(Array.from(mesh.geometry.attributes.canopyOwner.array),[data[3],data[4],2,data[13],data[14],3]);
  const matrix=new Matrix4();mesh.getMatrixAt(0,matrix);
  assert.equal(matrix.elements[5],17);
  assert.equal(matrix.elements[13],5);
  assert.ok(mesh.boundingBox.max.y>=22);
  const near=detailCell(0,0);
  horizon.sync(anchor,[near],[],{vegetation:[near]});
  assert.deepEqual(Array.from(record.coverage.value.image.data),[255,0,0,0]);
  const shader={uniforms:{},vertexShader:'#include <begin_vertex>\n#include <project_vertex>',
    fragmentShader:'#include <clipping_planes_fragment>\n#include <map_fragment>'};
  mesh.material.onBeforeCompile(shader);
  assert.match(shader.vertexShader,/vReliefUv=canopyOwner\.xy/);
  assert.match(shader.fragmentShader,/sampleCanopy\(pineCanopy/);
  assert.match(shader.fragmentShader,/clamp\(uv,vCanopyAtlasOrigin\+inset/);
  horizon.installScenery([{...sector,revision:'invalid',layers:[{kind:'trees',canopies:data.slice(0,17)}]}],anchor);
  assert.equal(horizon.scenery.values().next().value.layers[0].mesh,mesh);
  horizon.clear();
});

test('opaque distance haze culls a scenery layer without evicting its geometry',()=>{
  const horizon=new ReliefHorizon(new Scene());
  horizon.installScenery([{id:tile,revision:'fog',anchor,layers:[triangle('road')]}],anchor);
  const layer=horizon.scenery.values().next().value.layers[0];
  const camera=new PerspectiveCamera();
  camera.position.set(-80,0,0);
  camera.lookAt(0,0,0);
  horizon.cullFoggedScenery(camera,70);
  assert.equal(layer.mesh.visible,false);
  assert.equal(horizon.fogCulledTriangles,1);
  assert.equal(horizon.scenery.size,1);
  horizon.cullFoggedScenery(camera,90);
  assert.equal(layer.mesh.visible,true);
  horizon.setSceneryLayers({roads:false});
  horizon.cullFoggedScenery(camera,70);
  horizon.cullFoggedScenery(camera,90);
  assert.equal(layer.mesh.visible,false);
  horizon.clear();
});

test('byte pressure retains playable and nearby sectors instead of evicting by arrival order', () => {
  const horizon = new ReliefHorizon(new Scene());
  const payload = {...triangle('road'),indices:new Uint32Array(210000)};
  function sector(offset,long) {
    return {id:{...tile,x:tile.x+offset},revision:'one',
      anchor:createGeoAnchor(geodeticDegrees(long,48.86,42)),layers:[payload]};
  }
  const key = packet => `${packet.id.level}/${packet.id.x}/${packet.id.y}`;
  const packets = Array.from({length:14},(_,i) => sector(i,2.34+i*.001));
  horizon.sync(anchor,[detailCell(0,0)]);
  horizon.installScenery(packets,anchor);
  assert.equal(horizon.scenerySnapshot().sectors,14);
  const remote = sector(14,2.46);
  horizon.installScenery([remote],anchor,[0,0,0]);
  assert.deepEqual(horizon.scenerySnapshot().loadedKeys,packets.map(key));
  const closer = sector(15,2.3398);
  horizon.installScenery([closer],anchor,[0,0,0]);
  assert.ok(horizon.scenery.has(key(closer)));
  assert.ok(horizon.scenery.has(key(packets[0])));
  assert.ok(!horizon.scenery.has(key(packets.at(-1))));

  const focus = frameTransform(remote.anchor,anchor).translationMeters;
  horizon.installScenery([remote],anchor,focus);
  assert.ok(horizon.scenery.has(key(remote)));
  assert.ok(horizon.scenery.has(key(packets[0])),'visible playable footprint stays protected even if the view pans');
  assert.ok(!horizon.scenery.has(key(closer)));
  assert.equal(horizon.scenerySnapshot().sectors,14);
  horizon.clear();
});

test('complete cover replaces the overlapping DEM and restores it in the photo reference view', () => {
  const horizon = new ReliefHorizon(new Scene());
  const coarse = {level:15,x:Math.floor(tile.x/2),y:Math.floor(tile.y/2)};
  horizon.install([{...triangle('cover'),id:coarse, revision:'dem', anchor}],anchor);
  const relief = horizon.tiles.values().next().value;
  const mask = () => Array.from(relief.coverage.value.image.data);
  const packet = {id:tile,revision:'partial',anchor,layers:[triangle('cover')]};
  horizon.installScenery([packet],anchor);
  assert.deepEqual(mask(),[0]);
  horizon.installScenery([{...packet,revision:'complete',layers:[{...triangle('cover'),complete:true}]}],anchor);
  assert.deepEqual(mask(),[0,255,0,0]);
  horizon.setPhotoReference(true);
  assert.deepEqual(mask(),[0]);
  horizon.setPhotoReference(false);
  assert.deepEqual(mask(),[0,255,0,0]);
  horizon.installScenery([{...packet,revision:'partial again'}],anchor);
  assert.deepEqual(mask(),[0]);
  horizon.clear();
});

test('cell handoff updates only the affected sector masks and reuses their storage', () => {
  const horizon = new ReliefHorizon(new Scene());
  const adjacent = {...tile,x:tile.x+1}, west = detailCell(0,0), east = detailCell(2,0), next = detailCell(3,0);
  horizon.sync(anchor,[west,east],[],{cover:[west,east]});
  horizon.install([tile,adjacent].map(id => ({...triangle('cover'),id,revision:'dem',anchor})),anchor);
  horizon.installScenery([tile,adjacent].map(id => ({id,revision:'cover',anchor,layers:[triangle('cover')]})),anchor);
  const [westRelief,eastRelief] = [...horizon.tiles.values()];
  const [westCover,eastCover] = [...horizon.scenery.values()].map(sector => sector.layers[0]);
  const records = [westRelief,westCover,eastRelief,eastCover];
  const masks = records.map(record => record.mask), versions = masks.map(mask => mask.version);
  horizon.sync(anchor,[west,next],[],{cover:[west,next]});
  assert.deepEqual(records.map(record => record.mask),masks);
  for (const [i,mask] of masks.entries()) {
    assert.equal(mask.version,versions[i]+(i<2?0:1));
    assert.deepEqual(Array.from(mask.image.data),i<2?[255,0,0,0]:[0,255,0,0]);
  }
  horizon.clear();
});

test('distant meshes are skipped only while the entire footprint belongs to detailed cells', () => {
  const horizon = new ReliefHorizon(new Scene());
  const cells = [detailCell(0,0),detailCell(1,0),detailCell(0,1),detailCell(1,1)];
  horizon.install([{...triangle('cover'),id:tile,revision:'dem',anchor}],anchor);
  horizon.installScenery([{id:tile,revision:'road',anchor,layers:[triangle('road')]}],anchor);
  const relief = horizon.tiles.values().next().value.mesh;
  const road = horizon.scenery.values().next().value.layers[0].mesh;
  horizon.sync(anchor,cells,[],{roads:cells});
  assert.equal(relief.visible,false);
  assert.equal(road.visible,false);
  horizon.setSceneryLayers({roads:false});
  horizon.setSceneryLayers({roads:true});
  assert.equal(road.visible,false);
  const partial = cells.slice(1);
  horizon.sync(anchor,partial,[],{roads:partial});
  assert.equal(relief.visible,true);
  assert.equal(road.visible,true);
  horizon.clear();
});

test('perimeter changes reuse the join buffers and rebasing only moves the join transform', () => {
  const horizon = new ReliefHorizon(new Scene());
  const square = height => ({subdivisions:1,positions:new Float32Array([0,height,0,10,height,0,0,height,10,10,height,10]),
    normals:new Float32Array([0,1,0,0,1,0,0,1,0,0,1,0]),uvs:new Float32Array([0,0,1,0,0,1,1,1]),
    indices:new Uint16Array([0,2,1,1,2,3]),valid:new Uint8Array(4).fill(1)});
  const west = detailCell(0,0), east = detailCell(1,0), south = detailCell(0,1);
  const packet = {id:west,anchor,...square(10)};
  horizon.install([{id:tile,anchor,revision:'dem',...square(2)}],anchor);
  horizon.sync(anchor,[west],[packet]);
  const join = horizon.join, {geometry} = join, positions = geometry.attributes.position;
  assert.equal(geometry.drawRange.count,12);
  [10,10,0,5,2,0,10,10,10,5,2,5].forEach((value,i) => assert.ok(Math.abs(positions.array[i]-value) < 1e-6));
  assert.ok(geometry.boundingBox.min.y < 2.01 && geometry.boundingBox.max.y > 9.99);

  const {waterEdge}=geometry.attributes;
  const heightVersion=positions.version;
  const cover={...triangle('cover'),map:{size:2,water:true,rgba:new Uint8Array(16)}};
  cover.map.rgba[7]=255;
  horizon.installScenery([{id:tile,revision:'wet-cover',anchor,layers:[cover]}],anchor);
  assert.deepEqual(Array.from(waterEdge.array.slice(0,8)),[255,255,0,0,0,0,0,0]);
  assert.equal(positions.version,heightVersion);
  horizon.setPhotoReference(true);
  assert.ok(waterEdge.array.slice(0,8).every(value=>value===0));
  horizon.setPhotoReference(false);
  assert.equal(waterEdge.array[0],255);

  const liftedCover={...cover,...square(2.08),colors:new Uint8Array(12).fill(255),complete:true};
  horizon.installScenery([{id:tile,revision:'lifted-cover',anchor,layers:[liftedCover]}],anchor);
  assert.equal(horizon.join.geometry,geometry);
  const farHeight=()=>positions.array[4];
  assert.ok(Math.abs(farHeight()-2.18)<1e-6,'the perimeter slightly overlaps the water drawn above the DEM');
  assert.ok(Math.abs(positions.array[10]-2.08)<1e-6,'dry ground keeps the displayed elevation');
  horizon.setPhotoReference(true);
  assert.ok(Math.abs(farHeight()-2)<1e-6,'the perimeter meets the raw DEM in photo mode');
  horizon.setPhotoReference(false);
  assert.ok(Math.abs(farHeight()-2.18)<1e-6);

  const initialVersion = positions.version, initialEdges = horizon.joinEdges;
  const next = createGeoAnchor(geodeticDegrees(2.341,48.861,54));
  horizon.sync(next,[west],[packet]);
  assert.equal(positions.version,initialVersion);
  assert.deepEqual(join.matrix.elements.slice(12,15),Array.from(frameTransform(anchor,next).translationMeters));
  horizon.sync(next,[west,east],[packet]);
  assert.equal(horizon.join.geometry,geometry);
  assert.equal(positions.version,initialVersion+1);
  assert.equal(geometry.drawRange.count,6);
  assert.equal(horizon.joinEdges[0],initialEdges[1]);
  horizon.sync(next,[west,east,south],[packet]);
  assert.equal(join.parent,null);
  horizon.sync(next,[west],[packet]);
  assert.equal(horizon.join,join);
  assert.equal(join.geometry,geometry);
  assert.equal(geometry.drawRange.count,12);
  horizon.clear();
});

test('distant water shares lighting and consumes the live geographic ownership mask', () => {
  const horizon = new ReliefHorizon(new Scene());
  horizon.installScenery([{id:tile,revision:'water',anchor,layers:[triangle('water')]}],anchor);
  const [water] = horizon.scenery.values().next().value.layers;
  assert.equal(water.mesh.material.defines.DISTANT_WATER,1);
  assert.equal(water.mesh.material.uniforms.waterCoverage,water.coverage);
  const northWest = detailCell(0,0);
  horizon.sync(anchor,[northWest],[],{water:[northWest]});
  assert.deepEqual(Array.from(water.mesh.material.uniforms.waterCoverage.value.image.data),[255,0,0,0]);
  horizon.setSceneryLighting({...DAYLIGHT,night:1});
  assert.equal(water.mesh.material.uniforms.nightWater.value,1);
  horizon.setSceneryLighting(null);
  assert.equal(water.mesh.material.uniforms.nightWater.value,0);
  horizon.clear();
});

test('skyline survives a failed compile and never displaces a complete sector',async()=>{
  const horizon=new ReliefHorizon(new Scene());
  const first={id:tile,revision:'skyline/a',skyline:true,anchor,layers:[triangle('buildings')]};
  const next={id:tile,revision:'b',anchor,layers:[triangle('buildings'),triangle('road')]};
  const key='16/33193/22520';
  horizon.installScenery([first],anchor);
  assert.deepEqual(horizon.scenerySnapshot().skylineKeys,[key]);
  assert.deepEqual(horizon.scenerySnapshot().loadedKeys,[]);
  await horizon.installScenery([next],anchor,undefined,undefined,()=>Promise.reject(new Error('compile')));
  assert.equal(horizon.scenery.get(key).revision,first.revision);
  await horizon.installScenery([next],anchor,undefined,undefined,async()=>{});
  horizon.installScenery([first],anchor);
  assert.deepEqual(horizon.scenerySnapshot().skylineKeys,[]);
  assert.deepEqual(horizon.scenerySnapshot().loadedKeys,[key]);
  assert.equal(horizon.scenery.get(key).revision,next.revision);
  horizon.clear();
  assert.equal(horizon.scenerySnapshot().sectors,0);
});
