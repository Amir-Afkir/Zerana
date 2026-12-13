import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {Box3,Group,Matrix4,PerspectiveCamera,Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {StreetGreeneryView} from '../../demo/render/street-greenery.mjs';
import {prepareStreetFurniture} from '../../demo/render/street-models.mjs';
import {distantFurniture} from '../../demo/render/street-furniture.mjs';

async function loadScene() {
  const file=await readFile(new URL('../demo/assets/streets/street-furniture.glb',import.meta.url));
  const {scene}=await new GLTFLoader().parseAsync(Uint8Array.from(file).buffer,'');
  return scene;
}

function setup(t) {
  const camera=new PerspectiveCamera(),resources=new Set();
  const cell={root:new Group(),packet:{bounds:{min:[0,0,0],max:[65,0,65]}},resources:new Set()};
  const view=new StreetGreeneryView({camera,resources,streetLampNight:{value:1},
    own(resource){resources.add(resource);},findCell(){return cell;},
    renderer:{shadowMap:{},async compileAsync(){}}});
  t.after(()=>{view.remove(cell.streetGreenery);view.dispose();assert.equal(resources.size,0);});
  return {camera,cell,view};
}

test('street fittings stay inside metric bounds and reuse the GLB finishes',async t=>{
  const {view}=setup(t);
  const models=view.furniture=prepareStreetFurniture(await loadScene());
  const budgets={lamp:[1800,300,3],bench:[2600,225,4],bin:[700,180,4],bollard:[600,150,3]};
  for(const [kind,[closeBudget,distanceBudget,groups]] of Object.entries(budgets)){
    const {geometry,material}=models.get(kind);
    const far=distantFurniture(kind);
    t.after(()=>far.dispose());
    assert.ok(geometry.index.count/3<=closeBudget,kind);
    assert.ok(far.index.count/3<=distanceBudget,kind);
    assert.equal(geometry.groups.length,groups);
    assert.equal(material.length,groups);
    assert.equal(far.groups.length,0);
    for(const shape of [geometry,far]){
      for(const attribute of Object.values(shape.attributes))assert.ok(attribute.array.every(Number.isFinite));
      shape.computeBoundingBox();
      const {min,max}=shape.boundingBox;
      assert.ok(min.y>=-.005 && min.y<=.01,kind);
      if(kind!=='lamp')assert.ok(min.x>=-.51&&max.x<=.51&&min.z>=-.51&&max.z<=.51&&max.y<=1.01,kind);
    }
    assert.ok(Math.abs(geometry.boundingBox.max.y-far.boundingBox.max.y)<.04,kind);
  }
  const shelter=models.get('bus_shelter');
  assert.ok(shelter.geometry.boundingBox.min.z>-.52);
  assert.ok(shelter.geometry.boundingBox.max.z<.52);
  assert.ok(shelter.material.find(m=>m.name==='glass').transparent);
});

test('both lamp meshes surround the halo and the asynchronous GLB swap only affects the close batch',async t=>{
  const {view,cell,camera}=setup(t);
  const lamp={id:'street-lamp-v1/182397/264982/1',position:[1,.5,2],bearingRad:Math.PI/2};
  const handle=view.stage(cell,{dressing:{lamps:[lamp]}});
  const [far,near]=handle.furnitureLods[0].levels;
  assert.equal(near.geometry,far.geometry);
  const scene=await loadScene();
  const load=t.mock.method(GLTFLoader.prototype,'loadAsync',async()=>({scene}));
  await view.compile(handle);
  assert.equal(load.mock.callCount(),1);
  assert.equal(await view.loadFurniture(),view.furniture);
  assert.equal(load.mock.callCount(),1);
  assert.equal(near.geometry,view.furniture.get('lamp').geometry);
  assert.notEqual(far.geometry,near.geometry);
  view.commit(handle);
  const glow=new Vector3().fromBufferAttribute(handle.lampGlow.geometry.attributes.position,0);
  for(const [mesh,distance] of [[near,0],[far,45]]){
    camera.position.set(distance,1.5,0);
    view.updateLod(handle,true);
    assert.ok(mesh.visible&&mesh.count===1&&mesh.castShadow&&mesh.receiveShadow);
    const matrix=new Matrix4();
    mesh.getMatrixAt(0,matrix);
    const box=new Box3(),color=mesh.geometry.attributes.color,point=new Vector3();
    const group=mesh===near?mesh.geometry.groups[near.material.findIndex(m=>m.name==='lens')]:null;
    for(let i=group?.start??0;i<(group?group.start+group.count:mesh.geometry.index.count);i++){
      const vertex=mesh.geometry.index.getX(i);
      if(!group&&color.getX(vertex)<.75)continue;
      box.expandByPoint(point.fromBufferAttribute(mesh.geometry.attributes.position,vertex).applyMatrix4(matrix));
    }
    assert.ok(box.getCenter(point).distanceTo(glow)<.01);
    assert.ok(box.getSize(point).y>.23);
  }
});

test('street batches preserve placements, avoid LOD oscillation and release all instance buffers',t=>{
  const {view,camera,cell}=setup(t);
  const furniture=(x,kind)=>({id:kind+x,kind,position:[x,0,0],bearingRad:0,widthMeters:.55,heightMeters:.85,lengthMeters:1.55});
  const furnishings=[furniture(1,'bench'),furniture(41,'bench'),furniture(4,'bin'),furniture(40,'bollard')];
  const handle=view.stage(cell,{dressing:{furnishings}});
  view.commit(handle);
  const [far,near]=handle.furnitureLods[0].levels;
  const matrix=new Matrix4();
  function verify(x,counts){
    camera.position.x=x;
    view.updateLod(handle,true);
    const seen=[];
    for(const {levels} of handle.furnitureLods)for(const mesh of levels){
      assert.equal(mesh.visible,mesh.count>0);
      for(let i=0;i<mesh.count;i++){
        mesh.getMatrixAt(i,matrix);
        seen.push(matrix.elements[12]);
      }
    }
    assert.deepEqual(seen.sort((a,b)=>a-b),[1,4,40,41]);
    assert.deepEqual([far.count,near.count],counts);
  }
  verify(0,[1,1]);
  verify(23,[0,2]);
  verify(27,[1,1]);
  verify(23,[1,1]);
  const version=near.instanceMatrix.version;
  handle.lastLodUpdate=-Infinity;
  view.updateLod(handle);
  assert.equal(near.instanceMatrix.version,version);
  verify(20,[0,2]);
  let releases=0;
  for(const mesh of handle.meshes)mesh.addEventListener('dispose',()=>releases++);
  view.remove(handle);
  assert.equal(releases,6);
  assert.equal(cell.root.children.length,0);
});
