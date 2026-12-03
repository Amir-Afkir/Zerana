import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Group, Vector3, Matrix4, PerspectiveCamera, Texture, TextureLoader } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { disposeStreetModel, loadStreetFoliage, prepareStreetFurniture, STREET_FURNITURE_MODELS } from '../../demo/render/street-models.mjs';
import { StreetGreeneryView } from '../../demo/render/street-greenery.mjs';
import {WoodlandCanopyAtlases} from '../../demo/render/woodland-canopy.mjs';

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
