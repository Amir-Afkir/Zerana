import * as THREE from 'three';
import { ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';
import { addSurfaceDetail } from './surface-detail.mjs';

const featheredModes=new Set([ROAD_MATERIAL_MODE.earth,ROAD_MATERIAL_MODE.earthJoin,
  ROAD_MATERIAL_MODE.compactedTrail,ROAD_MATERIAL_MODE.compactedTrailJoin,ROAD_MATERIAL_MODE.ballast]);

/** Per-cell ownership: the terrain root supplies visibility and rebase, while
 * its resource set supplies final disposal. No independent road coordinates. */
export class RoadSurfaceView {
  constructor(view) { this.view = view; }
  stage(cell, packet) {
    const geometry = new THREE.BufferGeometry();
    const multisampled=this.view.renderer.getContext().getContextAttributes()?.antialias;
    const feathered=!!multisampled&&packet.paintCoordinates.some((mode,index)=>index%3===2&&featheredModes.has(mode));
    const material = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.93,metalness:0,
      polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1,depthTest:true,depthWrite:true,alphaToCoverage:feathered});
    try {
      const kind=cell.packet.sourceId==='synthetic-district-v1'?'district-road':'road';
      // The synthetic district demonstrates wet asphalt. Geographic scenes
      // use the dry material until a weather state describes wet roads.
      const wetRoadSky=kind==='district-road'?this.view.daySky:null;
      addSurfaceDetail(material,this.view.surfaceDetail,cell.packet.anchor,kind,null,null,this.view.scans,null,wetRoadSky);
      geometry.setAttribute('position',new THREE.BufferAttribute(packet.positions,3));
      geometry.setAttribute('normal',new THREE.BufferAttribute(packet.normals,3));
      geometry.setAttribute('color',new THREE.BufferAttribute(packet.colors,3));
      geometry.setAttribute('uv',new THREE.BufferAttribute(packet.uvs,2));
      geometry.setAttribute('roadPaint',new THREE.BufferAttribute(packet.paintCoordinates,3));
      geometry.setIndex(new THREE.BufferAttribute(packet.indices,1));
      geometry.computeBoundingBox();geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry,material);mesh.visible=false;mesh.renderOrder=2;
      mesh.receiveShadow=true;mesh.castShadow=Boolean(packet.bridges||packet.buildingShellTriangles);
      cell.root.add(mesh);
      for(const resource of [geometry,material]){this.view.own(resource);cell.resources.add(resource);}
      return {cell,packet,mesh,geometry,material,disposed:false};
    } catch(error) {geometry.dispose();material.dispose();throw error;}
  }
  compile(handle) {return this.view.renderer.compileAsync(handle.mesh,this.view.camera,this.view.scene);}
  warm(handle) {if(handle.packet.triangleCount)this.view.warmMesh(handle.mesh);}
  commit(handle) {
    if(handle.disposed||this.view.findCell(handle.cell.packet.id)!==handle.cell)throw new Error('ROAD_STALE_RENDER_CELL');
    this.remove(handle.cell.roadSurface);
    handle.cell.roadSurface=handle;handle.mesh.visible=true;
  }
  remove(handle) {
    if(!handle||handle.disposed)return;
    handle.disposed=true;handle.mesh.removeFromParent();
    for(const resource of [handle.geometry,handle.material]){
      // A terrain eviction may already have released these resources.
      if(handle.cell.resources.has(resource)&&this.view.resources.has(resource))resource.dispose();
      handle.cell.resources.delete(resource);this.view.resources.delete(resource);
    }
    if(handle.cell.roadSurface===handle)handle.cell.roadSurface=null;
  }
}
