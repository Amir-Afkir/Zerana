import * as THREE from 'three';
import { disposeStreetModel } from './street-models.mjs';
import { PROP } from '../buildings/shelter-layout.mjs';

const asset = new URL('../assets/streets/refuge-props.glb', import.meta.url);
const names = ['box', 'chair', 'crate', 'stool', 'camp'];

function contactMaterial() {
  const size=32, data=new Uint8Array(size*size*4).fill(255);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const u=2*(x+.5)/size-1, v=2*(y+.5)/size-1;
    const falloff=THREE.MathUtils.smoothstep(u**4+v**4,.06,.97);
    data[(y*size+x)*4+3]=Math.round(96*(1-falloff));
  }
  const map=new THREE.DataTexture(data,size,size);
  map.magFilter=THREE.LinearFilter;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.generateMipmaps=true;
  map.needsUpdate=true;
  return new THREE.MeshBasicMaterial({map,color:0x15120e,transparent:true,depthWrite:false,toneMapped:false});
}

function release(scene) {
  const shared=new Set(), geometries=new Set();
  scene?.traverse(mesh=>{
    if(!mesh.isMesh||geometries.has(mesh.geometry))return;
    geometries.add(mesh.geometry);
    disposeStreetModel(mesh,shared);
  });
}

export class RefugeProps {
  constructor(view) {
    this.view=view;
    this.models=new Map();
    this.contactPlane=new THREE.PlaneGeometry(1,1).rotateX(-Math.PI/2);
    this.contactFinish=contactMaterial();
    this.dummy=new THREE.Object3D();
  }

  load() {
    this.loading??=this.loadPack().catch(()=>{ /* The procedural props remain usable on a failed download. */ });
    return this.loading;
  }

  async loadPack() {
    const [response,{ GLTFLoader },{ MeshoptDecoder }]=await Promise.all([
      fetch(asset,{signal:AbortSignal.timeout(3500)}),
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js'),
    ]);
    if(!response.ok||this.disposed)return;
    const {scene}=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await response.arrayBuffer(),'');
    const models=new Map(names.map(name=>[name,scene.getObjectByName(name)]));
    if(this.disposed||[...models.values()].some(mesh=>!mesh?.isMesh)){
      release(scene);
      return;
    }
    const {renderer}=this.view;
    const anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
    const uploaded=new Set();
    try {
      for (const mesh of models.values()) {
        mesh.receiveShadow=true;
        for (const texture of Object.values(mesh.material)) {
          if(!texture?.isTexture||uploaded.has(texture))continue;
          texture.anisotropy=anisotropy;
          renderer.initTexture(texture);
          uploaded.add(texture);
        }
      }
    } catch (error) {
      release(scene);
      throw error;
    }
    this.template=scene;
    this.models=models;
  }

  model(kind) {
    // Reuse the paint, UVs and wear of the fallen chair. Build the upright
    // geometry only on the first repair and share it across the district.
    if(kind==='restoredChair'&&!this.models.has(kind)&&this.models.has('chair')){
      const {geometry,material}=this.models.get('chair');
      const upright=geometry.clone().rotateX(Math.PI/2-.095);
      upright.computeBoundingBox();
      const bounds=upright.boundingBox;
      const centre=bounds.getCenter(new THREE.Vector3());
      const size=bounds.getSize(new THREE.Vector3());
      upright.translate(-centre.x,-bounds.min.y,-centre.z);
      upright.scale(1,.92/size.y,1);
      this.models.set(kind,{geometry:upright,material});
    }
    return this.models.get(kind);
  }

  warm() {
    const {renderer,camera,scene}=this.view;
    if(this.template)this.compiling??=renderer.compileAsync(this.template,camera,scene).catch(()=>{});
    return this.compiling;
  }

  contactShadows(items) {
    const shadows=new THREE.InstancedMesh(this.contactPlane,this.contactFinish,items.length);
    shadows.name='refuge-contact-shadows';
    this.updateContacts(shadows,items);
    return shadows;
  }

  updateContacts(shadows,items) {
    let count=0;
    for (const item of items) {
      if (!item.mesh.visible||PROP[item.kind].litter) continue;
      const [width,,depth]=item.size??PROP[item.kind].size;
      const spread=item.kind==='stool'||item.kind==='chair' ? .79 : 1.22;
      this.dummy.position.fromArray(item.position);
      this.dummy.position.y+=.023;
      this.dummy.rotation.y=item.yaw;
      this.dummy.scale.set(width*spread,1,depth*spread);
      this.dummy.updateMatrix();
      shadows.setMatrixAt(count++,this.dummy.matrix);
    }
    shadows.count=count;
    shadows.instanceMatrix.needsUpdate=true;
    shadows.computeBoundingSphere();
  }

  dispose() {
    this.disposed=true;
    this.models.get('restoredChair')?.geometry.dispose();
    release(this.template);
    this.models.clear();
    this.contactPlane.dispose();
    this.contactFinish.map.dispose();
    this.contactFinish.dispose();
  }
}
