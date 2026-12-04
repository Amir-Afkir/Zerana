import * as THREE from 'three';
import { EIFFEL_FOOTING, RENDERED_LANDMARKS, MAKKAH_HARAM, MAKKAH_HARAM_SITE, MAKKAH_CLOCK_SITE, MAKKAH_CLOCK_TOWERS,
  SUAVE_HULL, siteLocal, siteMercator } from '../../src/generation/landmarks/catalog.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { geodeticDegrees, geodeticRadians } from '../../src/geo/geodetic.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { frameTransform } from '../../src/geo/floating-origin.ts';
import { sampleTerrainPoint } from '../../src/generation/terrain/surface-query.ts';
import { fraction } from '../../src/generation/roads/exact.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { haramObstacles } from './makkah-haram.mjs';

export function landmarkSpawnView(site,frame) {
  const {longitudeRad,latitudeRad,ellipsoidHeightMeters}=frame.geodetic;
  let target=geodeticDegrees(site.lon,site.lat,ellipsoidHeightMeters+site.height*.45);
  if(site.form==='haram'){
    const {u,v}=projectMercator(longitudeRad,latitudeRad);
    const [,z]=siteLocal(site,u,v);
    const {gate}=MAKKAH_HARAM, approaching=z>=gate.z;
    // From the south apron the gate axis must be crossed before turning towards the Kaaba.
    const aim=unprojectMercator(siteMercator(site,approaching?gate.x:0,approaching?gate.z-18:0));
    target=geodeticRadians(aim.longitudeRad,aim.latitudeRad,ellipsoidHeightMeters+(approaching?2.1:6));
  }
  const [east,up,south]=ecefToThreeLocal(createGeoAnchor(target).ecef,frame);
  return {heading:Math.atan2(east,-south),pitch:-Math.atan2(up-1.64,Math.hypot(east,south))};
}

function groundAt(site,cells,x,z){
  const {u,v}=siteMercator(site,x,z);
  const cell=cells.find(({packet:{id}})=>Math.floor(u*2**id.level)===id.x&&Math.floor(v*2**id.level)===id.y);
  if(!cell)return;
  const den=2**48;
  const point=sampleTerrainPoint({u:fraction(Math.round(u*den),den),v:fraction(Math.round(v*den),den)},cell.packet);
  return ecefToGeodetic(threeLocalToEcef(point,cell.packet.anchor)).ellipsoidHeightMeters;
}

function terrainBase(site,sample) {
  if(site.form==='fountain'){
    const shoulders=[sample(-5.4,3.8),sample(5.4,3.8)].filter(Number.isFinite);
    return shoulders.length===2 ? Math.min(...shoulders)-.13 : undefined;
  }
  if(site.form==='haram'){
    // These points share the graded Mataf elevation, including the spawn apron.
    return sample(0,0)??sample(MAKKAH_HARAM.gate.x,191)??sample(-17,31);
  }
  // Sample outside the footprint; a height model can contain the landmark itself.
  const width=site.form==='clock-complex'?88:site.width,depth=site.form==='clock-complex'?88:site.depth;
  const heights=[];
  for(const [a,b] of [[-1,-1],[1,-1],[-1,1],[1,1],[0,-1],[0,1],[-1,0],[1,0]]) {
    const height=sample(a*(width/2+4),b*(depth/2+4));
    if(height!==undefined)heights.push(height);
  }
  return heights.length>=2 ? heights.sort((a,b)=>a-b)[Math.floor((heights.length-1)/2)] : undefined;
}

function waterHeight(cell,{u,v}) {
  const {anchor}=cell.packet, {positions,indices}=cell.waterSurface.packet;
  const {longitudeRad,latitudeRad}=unprojectMercator({u,v});
  const local=height=>new THREE.Vector3(...ecefToThreeLocal(
    createGeoAnchor(geodeticRadians(longitudeRad,latitudeRad,height)).ecef,anchor));
  const reference=anchor.geodetic.ellipsoidHeightMeters;
  const origin=local(reference+24),direction=local(reference).sub(origin).normalize();
  const ray=new THREE.Ray(origin,direction), a=new THREE.Vector3(), b=new THREE.Vector3(), c=new THREE.Vector3(), hit=new THREE.Vector3();
  for(let i=0;i<indices.length;i+=3){
    if(ray.intersectTriangle(a.fromArray(positions,indices[i]*3),b.fromArray(positions,indices[i+1]*3),
      c.fromArray(positions,indices[i+2]*3),false,hit))
      return ecefToGeodetic(threeLocalToEcef(hit.toArray(),anchor)).ellipsoidHeightMeters;
  }
}

/** Match the rendered water at the bow, centre and stern. A dry or missing
 * packet must not leave the barge grounded on the terrain or across a lock. */
function updateMooring(entry,cells) {
  const stations=entry.mooringStations??=[-12.5,0,12.5].map(z=>siteMercator(entry.site,0,z));
  const owners=stations.map(({u,v})=>cells.find(({packet:{id}})=>
    Math.floor(u*2**id.level)===id.x&&Math.floor(v*2**id.level)===id.y));
  const packets=owners.map(cell=>cell?.waterSurface?.packet);
  if(entry.waterPackets?.every((packet,i)=>packet===packets[i]))return false;
  entry.waterPackets=packets;
  const levels=stations.map((station,i)=>packets[i]?waterHeight(owners[i],station):undefined);
  const base=levels.every(Number.isFinite)&&Math.max(...levels)-Math.min(...levels)<.24 ? levels[1] : undefined;
  if(base===undefined){const hadWater=entry.grounded;entry.grounded=false;return hadWater;}
  if(entry.grounded&&entry.base===base)return false;
  entry.base=base;entry.grounded=true;entry.anchor=null;
  return true;
}

function bargeMaterial(detail) {
  const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.77,metalness:.08});
  if(!detail)return material;
  material.onBeforeCompile=shader=>{
    shader.uniforms.hullGrain={value:detail};
    shader.vertexShader=`varying vec3 vHullPoint;\n${shader.vertexShader}`.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvHullPoint=position;');
    shader.fragmentShader=`uniform sampler2D hullGrain; varying vec3 vHullPoint;\n${shader.fragmentShader}`.replace(
      '#include <color_fragment>',`#include <color_fragment>
      vec2 plateUv=vHullPoint.zy*vec2(.19,.62);
      vec2 grain=texture2D(hullGrain,plateUv).rb;
      float streak=texture2D(hullGrain,vHullPoint.zy*vec2(.71,.093)).r;
      float hull=1.-smoothstep(.72,.93,vHullPoint.y);
      float tide=1.-smoothstep(.02+.12*grain.x,.34,vHullPoint.y);
      float runoff=smoothstep(.57,.76,streak)*(.42+.58*grain.y);
      vec3 patina=mix(vec3(.64,.66,.57),vec3(1.05,1.03,.96),grain.x);
      patina*=mix(vec3(1.),vec3(.71,.64,.50),runoff*(.34+.42*tide));
      diffuseColor.rgb*=mix(vec3(1.),patina,hull*.81);
    `);
  };
  return material;
}

export function landmarkCollider(site) {
  const positions=[],indices=[],c=Math.cos(site.rotation),s=Math.sin(site.rotation);
  const vertex=([x,y,z])=>{positions.push(x*c+z*s,y,-x*s+z*c);return positions.length/3-1;};
  const quad=(a,b,d,e)=>{const i=vertex(a);vertex(b);vertex(d);vertex(e);indices.push(i,i+1,i+2,i,i+2,i+3);};
  const piers=(x,z,w,d,h,rotation=0)=>{
    const cos=Math.cos(rotation),sin=Math.sin(rotation);
    const ring=[[-w,-d],[w,-d],[w,d],[-w,d]].map(([a,b])=>[a*cos+b*sin,-a*sin+b*cos]);
    for(let i=0;i<4;i++){
      const [a,b]=ring[i],[e,f]=ring[(i+1)%4];
      quad([x+a,-1,z+b],[x+e,-1,z+f],[x+e,h,z+f],[x+a,h,z+b]);
    }
  };
  if(site.form==='pyramid'){
    const w=site.width/2,d=site.depth/2, corners=[[-w,-d],[-w,d],[w,d],[w,-d]];
    for(let i=0;i<4;i++){const [x,z]=corners[i],[xx,zz]=corners[(i+1)%4];indices.push(vertex([x,-.12,z]),vertex([xx,-.12,zz]),vertex([0,site.height,0]));}
  } else if(site.form==='tower'){
    const {offset,halfSpan,height}=EIFFEL_FOOTING;
    for(const x of [-offset,offset]) for(const z of [-offset,offset]) piers(x,z,halfSpan,halfSpan,height);
  } else if(site.form==='haram') {
    for(const {x,z,width,depth,height,rotation} of haramObstacles)piers(x,z,width/2,depth/2,height,rotation);
  } else if(site.form==='clock-complex') {
    for(const {x,z,width,depth,height} of MAKKAH_CLOCK_TOWERS)piers(x,z,width/2,depth/2,height);
  } else if(site.form==='fountain') {
    piers(0,-.8,3.4,2.1,3.12);
    for(const side of [-1,1])piers(2.62*side,2.1,.86,.61,2);
  } else if(site.form==='barge') {
    for(let i=1;i<SUAVE_HULL.length;i++){
      const [z,w,h]=SUAVE_HULL[i-1],[nextZ,nextW,nextH]=SUAVE_HULL[i];
      for(const side of [-1,1])quad([side*w,-.52,z],[side*nextW,-.52,nextZ],
        [side*nextW,.91+nextH,nextZ],[side*w,.91+h,z]);
      quad([-w,.91+h,z],[-nextW,.91+nextH,nextZ],[nextW,.91+nextH,nextZ],[w,.91+h,z]);
    }
    for(const [z,w,h] of [SUAVE_HULL[0],SUAVE_HULL.at(-1)])
      quad([-w,-.52,z],[w,-.52,z],[w,.91+h,z],[-w,.91+h,z]);
    piers(0,-10.55,1,.99,2.25);
  } else {
    for(let i=0;i<80;i++){const a=i*Math.PI/40,r=Math.sin((i+.5)*Math.PI/40)<.10?1:.86;piers(Math.cos(a)*r*94.5,Math.sin(a)*r*78,.85,1.03,8.2);}
  }
  return new TriangleIndex(new Float32Array(positions),new Uint16Array(indices));
}

export class LandmarkView {
  constructor(view) { this.view=view; this.sites=new Map(); this.lastUpdate=-Infinity; }
  clear() {
    this.worker?.terminate();this.worker=null;this.pending=null; this.lastUpdate=-Infinity;
    for(const entry of this.sites.values()) this.release(entry);
    this.sites.clear(); this.physics?.setLandmarks([]); this.physics=null;
  }
  release({root}) {
    root.traverse(obj=>{obj.geometry?.dispose();});
    root.removeFromParent();
  }
  dispose(){this.clear();this.material?.dispose();this.haramMaterial?.dispose();this.bargeMaterial?.dispose();}
  get foregroundPending(){
    return [...this.sites.values()].some(entry=>(entry.site.form==='fountain'||entry.site.form==='barge'&&entry.grounded)&&
      entry.foreground&&!entry.ready&&!entry.failed);
  }
  request(entry,high) {
    if (this.pending || entry.failed || entry.workerFailed) return;
    const request={entry,high};
    this.pending=request;
    const current=()=>this.pending===request && this.sites.get(entry.site.id)===entry;
    const install=(geometry,detailed)=>{
      entry.mesh.geometry.dispose();entry.mesh.geometry=geometry;
      entry.high=detailed;entry.ready=true;this.collisionChanged=true;
      if(entry.mesh.castShadow&&this.view.renderer?.shadowMap)this.view.renderer.shadowMap.needsUpdate=true;
    };
    const fallback=async()=>{
      if(this.pending!==request)return;
      this.worker?.terminate();this.worker=null;
      try{
        if(!current())return;
        entry.workerFailed=true;
        if(entry.ready)return;
        const {landmarkGeometry}=await import('./landmark-meshes.mjs');
        if(current())install(landmarkGeometry(entry.site,false),false);
      } catch(error){
        if(current()){entry.failed=true;console.error('Monument indisponible',entry.site.name,error);}
      } finally {if(this.pending===request)this.pending=null;}
    };
    try {
      this.worker??=new Worker(new URL('./landmark.worker.mjs',import.meta.url),{type:'module'});
      this.worker.onmessage=({data})=>{
        if(this.pending!==request)return;
        if(!current()){this.pending=null;return;}
        if(data.failed || data.id!==entry.site.id || data.high!==high){void fallback();return;}
        const geometry=new THREE.BufferGeometry();
        for(const key of ['position','normal','color'])geometry.setAttribute(key,new THREE.BufferAttribute(data[key],3));
        if(data.index)geometry.setIndex(new THREE.BufferAttribute(data.index,1));
        geometry.computeBoundingSphere();install(geometry,high);this.pending=null;
      };
      this.worker.onerror=fallback;
      this.worker.onmessageerror=fallback;
      this.worker.postMessage({id:entry.site.id,high});
    } catch {void fallback();}
  }
  update({enabled,physics,position,force=false,flatBase,horizon}) {
    const view=this.view;
    if(!enabled || !view.world || !position){if(this.sites.size || this.worker)this.clear();return;}
    const now=performance.now();
    if(!force && now-(this.lastUpdate??-Infinity)<180)return;
    this.lastUpdate=now;
    const lon=position.longitudeRad*180/Math.PI,lat=position.latitudeRad*180/Math.PI;
    const dist=site=>Math.hypot((site.lon-lon)*111200*Math.cos(position.latitudeRad),(site.lat-lat)*111200);
    const nearby=RENDERED_LANDMARKS.filter(site=>dist(site)<
      (site.form==='barge'?320:site.form==='fountain'?480:1800));
    if(!nearby.length && !this.sites.size)return;
    this.material??=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.9});
    let changed=physics!==this.physics || this.collisionChanged; this.collisionChanged=false;
    if(changed)this.physics?.setLandmarks([]);
    this.physics=physics;
    for(const [id,entry] of this.sites)if(!nearby.includes(entry.site)){
      this.release(entry);this.sites.delete(id);changed=true;
    }
    // Stage at most one new mesh per update. Keep the coarse silhouette while approaching.
    let built=false;
    for(const site of nearby.sort((a,b)=>dist(a)-dist(b))){
      let entry=this.sites.get(site.id);
      if(!entry){
        if(built)continue;
        const material=site.form==='haram'?(this.haramMaterial??=new THREE.MeshStandardMaterial({
          vertexColors:true,roughness:.9,polygonOffset:true,polygonOffsetUnits:-2,
        })):site.form==='barge'?(this.bargeMaterial??=bargeMaterial(view.surfaceDetail)):this.material;
        const root=new THREE.Group(), mesh=new THREE.Mesh(new THREE.BufferGeometry(),material);
        mesh.rotation.y=site.rotation;mesh.receiveShadow=true;
        mesh.castShadow=site.form==='haram'||site.form==='clock-complex'||site.form==='fountain'||site.form==='barge';
        root.name=site.name;root.add(mesh);view.patchRoot.add(root);
        entry={site,root,mesh,base:flatBase??site.baseEstimate,grounded:site.form!=='barge'&&flatBase!==undefined,
          collider:landmarkCollider(site)};
        this.sites.set(site.id,entry);changed=true;built=true;
      }
      if(site.form==='barge'){
        if(updateMooring(entry,view.cellViews))changed=true;
      }else if(!entry.grounded && dist(site)<500){
        const base=terrainBase(site,(x,z)=>groundAt(site,view.cellViews,x,z));
        if(base!==undefined){entry.base=base;entry.grounded=true;entry.anchor=null;changed=true;}
        else if(site.form==='clock-complex'&&!entry.reliefBase&&horizon){
          const estimate=terrainBase(site,(x,z)=>{const {u,v}=siteMercator(site,x,z);return horizon.elevationAt(u,v);});
          if(estimate!==undefined){entry.base=estimate;entry.reliefBase=true;entry.anchor=null;changed=true;}
        }
      }
      entry.anchor??=createGeoAnchor(geodeticDegrees(site.lon,site.lat,entry.base));
      const small=site.form==='fountain'||site.form==='barge';
      const near=small?120:380,far=small?160:510;
      entry.foreground=dist(site)<near;
      if(!entry.ready) this.request(entry,small&&entry.foreground);
      else if (!entry.high && entry.foreground) this.request(entry,true);
      else if (entry.high && dist(site)>far) this.request(entry,false);
      this.place(entry,view.world);
    }
    if(changed && physics)physics.setLandmarks([...this.sites.values()].filter(e=>e.ready&&(e.site.form!=='barge'||e.grounded))
      .map(e=>({anchor:e.anchor,index:e.collider})));
  }
  place(entry,world){
    const {rotation:r,translationMeters:t}=frameTransform(entry.anchor,world);
    entry.root.matrixAutoUpdate=false;
    entry.root.matrix.set(r[0],r[1],r[2],t[0],r[3],r[4],r[5],t[1],r[6],r[7],r[8],t[2],0,0,0,1);
    entry.root.matrixWorldNeedsUpdate=true;
    entry.root.visible=!this.view.photoReference&&(entry.site.form!=='barge'||entry.grounded);
  }
  refresh(world){for(const e of this.sites.values())this.place(e,world);}

  attach(view) {
    this.view=view;
    for(const entry of this.sites.values()){
      view.patchRoot.add(entry.root);
      this.place(entry,view.world);
    }
    this.lastUpdate=-Infinity;
  }

  bounds(site,world,flatBase) {
    const sites=site.form==='haram'||site.form==='clock-complex'?[MAKKAH_HARAM_SITE,MAKKAH_CLOCK_SITE]:[site];
    const result=new THREE.Box3();
    for(const model of sites){
      const entry=this.sites.get(model.id);
      const anchor=entry?.anchor??createGeoAnchor(geodeticDegrees(model.lon,model.lat,flatBase??model.baseEstimate));
      const centre=new THREE.Vector3(...ecefToThreeLocal(anchor.ecef,world));
      const radius=Math.hypot(model.width,model.depth)*.5;
      const extent=model.form==='haram'?[-220,-340,205,200]:model.form==='clock-complex'?[-158,-169,177,40]:[-radius,-radius,radius,radius];
      result.union(new THREE.Box3(new THREE.Vector3(extent[0],0,extent[1]),new THREE.Vector3(extent[2],model.height,extent[3])).translate(centre));
    }
    return result;
  }
}
