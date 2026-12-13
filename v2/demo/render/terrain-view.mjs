import { LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { createScannedMaterials } from './scanned-materials.mjs';
import * as THREE from 'three';
import { streamingRenderer } from './stream-renderer.mjs';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { projectMercator } from '../../src/geo/mercator.ts';
import { nearMakkah } from '../../src/generation/landmarks/catalog.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { frameTransform, transformPoint } from '../../src/geo/floating-origin.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { addSurfaceDetail, createSurfaceDetailTexture, surfaceFrame } from './surface-detail.mjs';
import { groundCover, groundCoverTexture, stitchGroundSide } from './ground-cover.mjs';
import { treeGround, treeContacts, stampContacts, updateTreeMask } from './tree-ground.mjs';
import { DistrictField } from './district-field.mjs';
import { WoodlandCanopyAtlases } from './woodland-canopy.mjs';
import { districtPaving, updateDistrictApproaches } from './district-paving.mjs';
import { sportPaintUniforms } from './sport-paint.mjs';
import { parkingPaintUniforms } from './parking-paint.mjs';
import { WaterReflections } from './water-reflections.mjs';
import { createWaterRippleTexture } from './water-ripples.mjs';
import { updateGroundPlants } from './ground-plants.mjs';
import { FrameProfile } from './frame-profile.mjs';
import { RadianceLighting } from './radiance/lighting.mjs';
import { DetailReveal } from './detail-reveal.mjs';

const MARKER_HEIGHT_METERS=1.8;
const INITIAL_MODES=Object.freeze({wireframe:true,normals:false,metricGrid:false});
const renderCellKey=({level,x,y})=>`web-mercator/${level}/${x}/${y}`;
function applyFrame(object,transform){
  const r=transform.rotation,t=transform.translationMeters;
  object.matrixAutoUpdate=false;
  object.matrix.set(r[0],r[1],r[2],t[0],r[3],r[4],r[5],t[1],r[6],r[7],r[8],t[2],0,0,0,1);
  object.matrixWorldNeedsUpdate=true;
}
function vector(point){return new THREE.Vector3(...point);}
function checkerTexture(){
  const size=128,data=new Uint8Array(size*size*4);
  for(let row=0;row<size;row++)for(let col=0;col<size;col++){
    let color=((row>>4)+(col>>4))%2?[63,95,106]:[84,124,132];
    // DataTexture row 0 is v=0 (south). North is the high-v row.
    if(col<8&&row>=size-8)color=[237,88,73];
    if(col>=size-8&&row>=size-8)color=[78,151,244];
    if(col<8&&row<8)color=[247,201,72];
    if(col>=size-8&&row<8)color=[239,245,251];
    data.set([...color,255],(row*size+col)*4);
  }
  const texture=new THREE.DataTexture(data,size,size);
  texture.colorSpace=THREE.SRGBColorSpace;texture.flipY=false;
  texture.magFilter=THREE.NearestFilter;texture.minFilter=THREE.LinearFilter;
  texture.generateMipmaps=false;texture.needsUpdate=true;return texture;
}

function imageryTexture(image) {
  const texture=new THREE.DataTexture(image.rgba,image.width,image.width);
  texture.colorSpace=THREE.SRGBColorSpace;texture.flipY=false;texture.generateMipmaps=false;
  texture.minFilter=THREE.LinearFilter;texture.magFilter=THREE.LinearFilter;
  texture.wrapS=texture.wrapT=THREE.ClampToEdgeWrapping;
  texture.repeat.setScalar(image.uvScale);texture.offset.setScalar(image.uvOffset);texture.needsUpdate=true;
  return texture;
}

const courtMask = Symbol('ground sport ownership mask');
const frontageMask = Symbol('district frontage mask');
/** All Three.js ownership stays inside this render adapter. No providers or scheduling. */
export class TerrainView{
  constructor(container,onError,{profile=false,radiance=false,radianceQuality,detailReveal=false}={}){
    this.container=container;this.onError=onError;this.disposed=false;
    this.scene=new THREE.Scene();this.scene.matrixAutoUpdate=false;this.scene.background=new THREE.Color('#101820');
    this.camera=new THREE.PerspectiveCamera(50,1,0.05,20000);
    this.groundPlantEye=new THREE.Vector3();
    this.renderer=streamingRenderer(new THREE.WebGLRenderer({alpha:true,antialias:true,powerPreference:'high-performance'}));
    this.radiance=new RadianceLighting(this.renderer,radianceQuality);
    this.radiance.setEnabled(radiance);
    this.detailReveal=detailReveal ? new DetailReveal() : null;
    this.profile=profile ? new FrameProfile(this.renderer) : null;
    this.basePixelRatio=Math.min(window.devicePixelRatio||1,1.5);
    this.resolutionLevel=0;
    this.resolutionFrames=0;
    this.resolutionSlow=0;
    this.resolutionFast=0;
    this.resolutionChangedAt=-Infinity;
    this.renderer.setPixelRatio(this.basePixelRatio);
    this.renderer.outputColorSpace=THREE.SRGBColorSpace;
    this.renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    const anisotropy=this.renderer.capabilities.getMaxAnisotropy();
    this.scans=createScannedMaterials(anisotropy);
    this.canopies=new WoodlandCanopyAtlases(this.renderer);
    this.surfaceDetail=createSurfaceDetailTexture(anisotropy);
    this.districtField=new DistrictField();
    this.waterRipples=createWaterRippleTexture(anisotropy);
    this.waterReflections=new WaterReflections();
    this.reflectionsReady=true;
    this.renderer.domElement.setAttribute('aria-label','Terrain 3D');
    container.appendChild(this.renderer.domElement);
    this.controls=new OrbitControls(this.camera,this.renderer.domElement);this.controls.enableDamping=true;
    this.controls.minDistance=1;this.controls.maxDistance=15000;
    this.scene.add(new THREE.HemisphereLight(0xe8f4ff,0x273948,2));
    const light=new THREE.DirectionalLight(0xffffff,2.2);light.position.set(1000,1800,600);this.scene.add(light);
    this.shadowLight=light;
    this.shadowBounds=new THREE.Sphere();
    this.patchRoot=new THREE.Group();this.patchRoot.matrixAutoUpdate=false;this.scene.add(this.patchRoot);
    this.resources=new Set();this.cellViews=[];this.cellIndex=new Map();
    this.photoReference=false;this.aerialDepth=false;
    this.resize=()=>{
      const width=Math.max(1,container.clientWidth),height=Math.max(1,container.clientHeight);
      this.camera.aspect=width/height;this.camera.updateProjectionMatrix();this.renderer.setSize(width,height);
      // Resizing clears the WebGL drawing buffer even under the pause overlay.
      if(this.idle)this.idleRedraw=true;
    };
    this.observer=new ResizeObserver(this.resize);this.observer.observe(container);this.resize();
    this.contextLost=event=>{event.preventDefault();onError('Contexte WebGL perdu. Recharge la page pour reconstruire la démo.');};
    this.renderer.domElement.addEventListener('webglcontextlost',this.contextLost);
    this.frameIntervals=new Float32Array(120);this.frameSamples=0;
    this.animate=now=>{
      if(this.disposed)return;
      if(this.suspended){this.previousTime=undefined;this.frame=requestAnimationFrame(this.animate);return;}
      if(this.idle){
        this.previousTime=undefined;
        if(this.idleRedraw){
          this.idleRedraw=false;
          this.render();
        }
        this.frame=requestAnimationFrame(this.animate);
        return;
      }
      const dt=this.previousTime===undefined?0:Math.max(0,(now-this.previousTime)/1000);this.previousTime=now;
      if(this.cellViews.length&&!document.hidden&&dt>0){
        this.frameIntervals[this.frameSamples++%this.frameIntervals.length]=dt*1000;
        if(this.cabinMirror?.root.visible)this.cabinMirror.trackFrame(dt*1000);
        if(!this.deferRender&&!this.photoReference)this.radiance.observeFrame(dt*1000,now);
        if(this.adaptiveResolution&&!this.deferRender&&!this.photoReference)this.observeResolution(dt*1000,now);
      }
      const profile=this.profile;
      const started=profile&&performance.now();
      this.onBeforeFrame?.(dt);
      const prepared=profile&&performance.now();
      this.onFrame?.(dt);
      if(this.controls.enabled)this.controls.update();
      const simulated=profile&&performance.now();
      this.render();
      profile?.recordCpuFrame(started,prepared,simulated,performance.now());
      this.frame=requestAnimationFrame(this.animate);
    };
    this.animate(performance.now());
  }
  observeResolution(ms,now) {
    if(ms>110)return;
    this.resolutionFrames++;
    this.resolutionSlow+=Number(ms>24);
    this.resolutionFast+=Number(ms<18.5);
    if(this.resolutionFrames<64)return;
    const weights=[1,.89,.77];
    const previous=this.resolutionLevel, elapsed=now-this.resolutionChangedAt;
    if(this.resolutionSlow>=10&&elapsed>2400)this.resolutionLevel=Math.min(weights.length-1,previous+1);
    else if(this.resolutionFast>=61&&elapsed>8000)this.resolutionLevel=Math.max(0,previous-1);
    this.resolutionFrames=this.resolutionSlow=this.resolutionFast=0;
    if(previous===this.resolutionLevel)return;
    this.resolutionChangedAt=now;
    this.renderer.setPixelRatio(this.basePixelRatio*weights[this.resolutionLevel]);
  }
  own(resource){
    const materials=resource.isMaterial?[resource]:resource.isMesh?[resource.material].flat():[];
    for(const material of materials){
      this.haze?.apply(material);
      this.radiance?.apply(material);
    }
    this.resources.add(resource);return resource;
  }
  clearPatch(){
    this.districtField?.reset();
    this.profile?.reset();
    this.waterReflections?.reset();
    this.radiance?.reset();
    this.patchRoot.clear();for(const resource of this.resources)resource.dispose();this.resources.clear();
    this.cellViews=[];this.cellIndex.clear();this.markerRoot=null;this.grid=null;
  }
  setPatch(packets,world,markerEcef,imagery=new Map(),bundles=[]){
    this.scans.load();
    this.clearPatch();this.world=world;this.markerEcef=markerEcef;
    this.surfaceFrame=surfaceFrame(world);
    this.frameSamples=0;
    this.texture=this.own(checkerTexture());
    this.surfaceMaterial=this.own(new THREE.MeshStandardMaterial({map:this.texture,roughness:1,metalness:0}));
    this.normalMaterial=this.own(new THREE.MeshNormalMaterial());
    const wireMaterial=this.wireMaterial=this.own(new THREE.LineBasicMaterial({color:0x86c8b6,transparent:true,opacity:0.23}));
    const borderMaterial=this.borderMaterial=this.own(new THREE.LineBasicMaterial({color:0x90f0cc}));
    // Install prepared ground once, just as for subsequent streaming arrivals.
    const covers=new Map(bundles.map(({packet,landCover})=>[renderCellKey(packet.id),landCover]));
    for(const packet of packets)this.addCell(packet,imagery.get(`${packet.id.level}/${packet.id.x}/${packet.id.y}`),
      {landCover:covers.get(renderCellKey(packet.id))});
    this.markerAnchor=createGeoAnchor(ecefToGeodetic(markerEcef));this.markerRoot=new THREE.Group();
    const capsule=new THREE.Mesh(this.own(new THREE.CapsuleGeometry(0.25,MARKER_HEIGHT_METERS-0.5,4,12)),
      this.own(new THREE.MeshStandardMaterial({color:0xffc768,roughness:0.7})));
    capsule.position.y=MARKER_HEIGHT_METERS/2;this.markerRoot.add(capsule);
    this.grid=new THREE.GridHelper(100,20,0x63839a,0x314858);this.grid.position.y=0.015;
    this.own(this.grid.geometry);this.own(this.grid.material);this.markerRoot.add(this.grid);
    const axes=this.axes=new THREE.AxesHelper(10);this.own(axes.geometry);this.own(axes.material);this.markerRoot.add(axes);
    applyFrame(this.markerRoot,frameTransform(this.markerAnchor,world));this.patchRoot.add(this.markerRoot);
    this.scene.updateMatrixWorld(true);
  }
  addCell(packet,imagePacket,{visible=true,landCover=null}={}){
    const key=renderCellKey(packet.id);
    if(this.cellIndex.has(key))throw new Error('DUPLICATE_RENDER_CELL');
    const resources=new Set();
    const own=resource=>{resources.add(resource);this.own(resource);return resource;};
    const root=new THREE.Group();
    try{
      const geometry=own(new THREE.BufferGeometry());
      geometry.setAttribute('position',new THREE.BufferAttribute(packet.positions,3));
      geometry.setAttribute('normal',new THREE.BufferAttribute(packet.normals,3));
      geometry.setAttribute('uv',new THREE.BufferAttribute(packet.uvs,2));
      geometry.setIndex(new THREE.BufferAttribute(packet.indices,1));
      // The worker already measured these extents, including cut terrain.
      if(packet.bounds){
        geometry.boundingBox=new THREE.Box3(new THREE.Vector3(...packet.bounds.min),new THREE.Vector3(...packet.bounds.max));
        geometry.boundingSphere=geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
      }else geometry.computeBoundingSphere();
      const groundMaterial=this.makeGroundMaterial(packet,landCover,own);
      const photoMaterial=imagePacket?own(this.makePhotoMaterial(own(imageryTexture(imagePacket)))):null;
      const surfaceMaterial=photoMaterial||groundMaterial;
      const earth=packet.shoreMaterial==='earth';
      const retainingStart=packet.retainingStart??packet.indices.length;
      const wallMaterials=[];
      if(packet.wallStart<retainingStart){
        geometry.addGroup(packet.wallStart,retainingStart-packet.wallStart,wallMaterials.length+1);
        wallMaterials.push(own(addSurfaceDetail(new THREE.MeshStandardMaterial({
          color:earth?0x756144:0x998e7c,roughness:.93,side:THREE.DoubleSide,
        }),this.surfaceDetail,packet.anchor,earth?'shore-earth':'shore-wall',{frame:this.surfaceFrame,scans:this.scans})));
      }
      if(retainingStart<packet.indices.length){
        geometry.addGroup(retainingStart,packet.indices.length-retainingStart,wallMaterials.length+1);
        wallMaterials.push(own(addSurfaceDetail(new THREE.MeshStandardMaterial({
          color:0x8e8982,roughness:.87,side:THREE.DoubleSide,
        }),this.surfaceDetail,packet.anchor,'retaining-wall',{frame:this.surfaceFrame,scans:this.scans})));
      }
      if(wallMaterials.length)geometry.addGroup(0,packet.wallStart,0);
      const mesh=new THREE.Mesh(geometry,wallMaterials.length?[surfaceMaterial,...wallMaterials]:surfaceMaterial);root.visible=visible;
      mesh.matrixAutoUpdate=false;
      mesh.receiveShadow=true;
      root.add(mesh);
      applyFrame(root,frameTransform(packet.anchor,this.world));
      const cell={packet,root,mesh,wire:null,edge:null,surfaceMaterial,groundMaterial,photoMaterial,wallMaterials,resources};
      this.modes??=INITIAL_MODES;
      this.applyCellModes(cell);
      this.applyMetricGridMode();
      this.patchRoot.add(root);
      this.cellViews.push(cell);
      this.cellIndex.set(key,cell);
      if (groundMaterial[groundCover]) this.stitchGround(packet.id);
    }catch(error){
      root.removeFromParent();
      this.cellViews=this.cellViews.filter(cell=>cell.root!==root);
      this.cellIndex.delete(key);
      for(const resource of resources){resource.dispose();this.resources.delete(resource);}
      throw error;
    }
  }
  findCell(id){return this.cellIndex.get(renderCellKey(id));}
  touchesShadowVolume(mesh){
    const {shadow}=this.shadowLight;
    if(!shadow.map||this.renderer.shadowMap.needsUpdate||!mesh.boundingSphere)return true;
    mesh.updateWorldMatrix(true,false);
    this.shadowBounds.copy(mesh.boundingSphere).applyMatrix4(mesh.matrixWorld);
    // Include the maximum displacement of wind-animated street foliage.
    this.shadowBounds.radius+=2;
    return shadow.getFrustum().intersectsSphere(this.shadowBounds);
  }
  stitchGround({level,x,y}) {
    const n=2**level;
    const cell=this.findCell({level,x,y}),tile=cell?.groundMaterial?.[groundCover];
    let hasContacts=cell?.contacts?.length;
    // Only the two facing strips (or diagonal corners) can have changed.
    for (let north=-1;north<=1;north++) for (let east=-1;east<=1;east++) {
      if (!east&&!north) continue;
      const neighbour=this.findCell({level,x:(x+east+n)%n,y:y-north});
      const other=neighbour?.groundMaterial?.[groundCover];
      if (!other) continue;
      hasContacts||=neighbour.contacts?.length;
      if (tile) stitchGroundSide(tile,east,north,other.source);
      stitchGroundSide(other,-east,-north,tile?.source);
    }
    if(tile&&hasContacts)this.refreshTreeMask(cell);
  }
  makeGroundMaterial(packet,cover,own){
    const samples=cover?.materialIds?groundCoverTexture(cover):null;
    const texture=cover?own(samples?.texture??imageryTexture({rgba:cover.rgba,width:cover.size,uvScale:1,uvOffset:0})):null;
    if(samples && ['SNOW','ICE','BEACH','ROCK'].some(kind=>cover.materialIds.includes(LAND_SURFACE_IDS[kind])))this.scans.loadBiomes();
    const {u,v}=projectMercator(packet.anchor.geodetic.longitudeRad,packet.anchor.geodetic.latitudeRad);
    const groundColor=nearMakkah(u,v,4500)?0x9b8876:0x737850;
    const material=new THREE.MeshStandardMaterial({map:texture,color:texture?0xffffff:groundColor,roughness:1,metalness:0});
    const district=!texture&&packet.sourceId==='synthetic-district-v1'?districtPaving(packet):null;
    if(district?.paths)material[frontageMask]=own(district.paths);
    if(samples){
      material[groundCover]=samples;
      const tile=material[treeGround]={trunks:{value:null},hasTrunks:{value:false}};
      material.addEventListener('dispose',()=>updateTreeMask(tile,null));
    }
    const courts=cover?.sportCourts ? sportPaintUniforms(cover.sportCourts,cover.size,own) : null;
    if(courts)material[courtMask]=courts.zeranaCourtMask.value;
    const parking=samples && cover.parkingPaint ? parkingPaintUniforms(cover.parkingPaint) : null;
    return own(addSurfaceDetail(material,this.surfaceDetail,packet.anchor,district?'district':'ground',
      {frame:this.surfaceFrame,district,cover:samples?.texture,scans:this.scans,courts,parking,trees:material[treeGround],sky:this.daySky}));
  }
  makePhotoMaterial(texture){return new THREE.MeshBasicMaterial({map:texture,fog:false,toneMapped:false});}
  paintDistrictFrontage(cell,building,trees,pixels){
    if(this.districtField&&cell?.root?.visible)this.districtField.dirty=true;
    if(cell?.groundMaterial?.[treeGround]&&this.findCell(cell.packet.id)===cell){
      this.setTreeContacts(cell,trees?.trees??[]);
      return;
    }
    const texture=cell?.groundMaterial[frontageMask];
    if(!texture||this.findCell(cell.packet.id)!==cell)return;
    if(pixels){
      texture.image.data.set(pixels);
      texture.needsUpdate=true;
    }else{
      updateDistrictApproaches(texture,cell.packet,building?.approaches??[],building?.renderedBuildings??[],building?.gardenWalls??[],trees?.trees??[]);
    }
    this.renderer.initTexture(texture);
  }
  setTreeContacts(cell,trees){
    const {level,x,y}=cell.packet.id,n=2**level;
    const before=cell.contacts??[],after=treeContacts(cell.packet,trees);
    if(!before.length&&!after.length)return;
    cell.contacts=after;
    this.refreshTreeMask(cell);
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      if(!dx&&!dy)continue;
      const overlaps=t=>t.x+1.6*t.rx>dx&&t.x-1.6*t.rx<dx+1&&t.y+1.6*t.ry>dy&&t.y-1.6*t.ry<dy+1;
      if(before.some(overlaps)||after.some(overlaps))this.refreshTreeMask(this.findCell({level,x:(x+dx+n)%n,y:y+dy}));
    }
  }
  refreshTreeMask(cell){
    const tile=cell?.groundMaterial?.[treeGround];
    if(!tile)return;
    const {level,x,y}=cell.packet.id,n=2**level;
    let mask=null;
    for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
      const contacts=this.findCell({level,x:(x+i+n)%n,y:y+j})?.contacts;
      if(contacts?.length)mask=stampContacts(mask,contacts,-i,-j);
    }
    updateTreeMask(tile,mask);
  }
  /** Prepare the actual material variant before any visibility switch. */
  compileCell(id){
    const cell=this.findCell(id);if(!cell)throw new Error('MISSING_RENDER_CELL');
    return this.renderer.compileAsync(cell.mesh,this.camera,this.scene);
  }
  /** Upload a hidden cell's buffers after compiling its display shaders. */
  warmCell(id){
    const cell=this.findCell(id);if(!cell)throw new Error('MISSING_RENDER_CELL');
    this.warmMesh(cell.mesh);
  }
  warmMesh(source){
    this.warmMeshes([source]);
  }
  warmMeshes(sources){
    if(!sources.length)return;
    if(!this.warmTarget){
      this.warmTarget=new THREE.WebGLRenderTarget(1,1,{depthBuffer:false});
      this.warmScene=new THREE.Scene();
      this.warmCamera=new THREE.Camera();
      this.warmMaterial=new THREE.MeshBasicMaterial({visible:false});
      this.warmTextureVersions=new WeakMap();
    }
    const renderer=this.renderer,previous=renderer.getRenderTarget(),shadow=renderer.shadowMap;
    const autoUpdate=shadow?.autoUpdate,needsUpdate=shadow?.needsUpdate;
    const maps=new Set();
    try{
      for(const source of sources){
        const {geometry,material}=source;
        const mesh=source.isInstancedMesh ? new THREE.InstancedMesh(geometry,this.warmMaterial,0) :
          source.isLineSegments ? new THREE.LineSegments(geometry,this.warmMaterial) : new THREE.Mesh(geometry,this.warmMaterial);
        if(source.isInstancedMesh){
          mesh.instanceMatrix=source.instanceMatrix;
          mesh.instanceColor=source.instanceColor;
          mesh.boundingSphere=source.boundingSphere;
        }
        mesh.frustumCulled=false;
        // Three uploads visible objects before it checks material.visible.
        // The invisible material keeps the object out of the draw list and
        // avoids compiling an extra colour/tone-mapping variant for this target.
        this.warmScene.add(mesh);
        for(const surface of Array.isArray(material)?material:[material])
          for(const map of [surface.map,surface.normalMap,surface.roughnessMap,surface.aoMap,surface.alphaMap])if(map)maps.add(map);
      }
      for(const map of maps)if(this.warmTextureVersions.get(map)!==map.version){
        renderer.initTexture(map);
        this.warmTextureVersions.set(map,map.version);
      }
      if(shadow){shadow.autoUpdate=false;shadow.needsUpdate=false;}
      renderer.setRenderTarget(this.warmTarget);renderer.render(this.warmScene,this.warmCamera);
    }finally{
      if(shadow){shadow.autoUpdate=autoUpdate;shadow.needsUpdate=needsUpdate;}
      renderer.setRenderTarget(previous);
      this.warmScene.clear();
    }
  }
  /** Imagery changes the material only; terrain vertices/collision are untouched. */
  applyTexture(id,image){
    const cell=this.findCell(id);if(!cell)throw new Error('MISSING_RENDER_CELL');
    const texture=imageryTexture(image);
    const material=this.makePhotoMaterial(texture);
    try{this.renderer.initTexture(texture);}catch(error){texture.dispose();material.dispose();throw error;}
    this.clearTexture(id);
    for(const resource of [material,texture]){this.own(resource);cell.resources.add(resource);}
    cell.photoMaterial=material;this.applyCellMaterial(cell);
  }
  clearTexture(id){
    const cell=this.findCell(id);if(!cell?.photoMaterial)return;
    const previous=cell.photoMaterial;
    cell.photoMaterial=null;this.applyCellMaterial(cell);
    const water=cell.waterSurface?.material.uniforms;
    if(water){water.waterPhoto.value=null;water.waterPhotoMix.value=0;}
    this.releaseMaterial(cell,previous);
  }
  applyLandCover(id,cover){
    const cell=this.findCell(id);if(!cell)throw new Error('MISSING_RENDER_CELL');
    const previous=cell.groundMaterial;
    const own=resource=>{this.own(resource);cell.resources.add(resource);return resource;};
    cell.groundMaterial=this.makeGroundMaterial(cell.packet,cover,own);
    this.applyCellMaterial(cell);this.releaseMaterial(cell,previous);
    if (cell.groundMaterial[groundCover] || previous[groundCover]) this.stitchGround(id);
  }
  releaseMaterial(cell,material){
    for(const resource of [material,material.map,material[courtMask],material[frontageMask]])if(resource&&cell.resources.delete(resource)){
      this.resources.delete(resource);resource.dispose();
    }
  }
  applyCellMaterial(cell){
    const material=cell.photoMaterial||cell.groundMaterial;
    cell.surfaceMaterial=material;
    const showUvLegend=this.modes?.wireframe&&cell.packet.altitudeAuthority==='ellipsoidal'&&!material.map;
    cell.mesh.material=this.modes?.normals?this.normalMaterial:showUvLegend?this.surfaceMaterial:
      cell.wallMaterials.length?[material,...cell.wallMaterials]:material;
  }
  clearRoadDebug(){
    for(const cell of this.cellViews){
      const line=cell.roadDebug;if(!line)continue;
      line.removeFromParent();
      for(const resource of [line.geometry,line.material]){resource.dispose();cell.resources.delete(resource);this.resources.delete(resource);}
      cell.roadDebug=null;
    }
  }
  setRoadDebugVisible(visible){for(const cell of this.cellViews)if(cell.roadDebug)cell.roadDebug.visible=visible;}
  setRoadDebugPackets(packets){
    if(!Array.isArray(packets)||packets.length>9)throw new Error('ROAD_RENDER_BUDGET');
    const staged=[];let segments=0;
    try{
      for(const p of packets){
        const cell=this.cellIndex.get(p.cellKey);
        if(!cell||!(p.positions instanceof Float32Array)||!(p.colors instanceof Float32Array)||p.colors.length!==p.positions.length||p.positions.length%6||!p.positions.every(Number.isFinite)||!p.colors.every(Number.isFinite))throw new Error('ROAD_RENDER_PACKET');
        segments+=p.positions.length/6;if(segments>60000)throw new Error('ROAD_RENDER_BUDGET');
        if(!p.positions.length)continue;
        const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(p.positions,3));geometry.setAttribute('color',new THREE.BufferAttribute(p.colors,3));
        const material=new THREE.LineBasicMaterial({vertexColors:true,depthTest:false,depthWrite:false});
        const line=new THREE.LineSegments(geometry,material);line.renderOrder=50;line.name='road-cartographic-diagnostic';
        staged.push({cell,line});
      }
    }catch(error){for(const {line} of staged){line.geometry.dispose();line.material.dispose();}throw error;}
    this.clearRoadDebug();
    for(const {cell,line} of staged){
      for(const resource of [line.geometry,line.material]){this.own(resource);cell.resources.add(resource);}
      cell.roadDebug=line;cell.root.add(line);
    }
  }
  setVisibleCells(ids){
    const keys=new Set(ids.map(renderCellKey));
    if(!keys.size || [...keys].some(key=>!this.cellIndex.has(key)))throw new Error('VISIBLE_CELL_NOT_RESIDENT');
    for(const [key,cell] of this.cellIndex){
      const visible=keys.has(key);
      if(this.districtField&&cell.root.visible!==visible)this.districtField.dirty=true;
      cell.root.visible=visible;
    }
    this.onVisibleCells?.();
  }
  removeCell(id){
    const key=renderCellKey(id),cell=this.cellIndex.get(key);
    if(!cell)return;
    if(this.districtField&&cell.root.visible)this.districtField.dirty=true;
    if(cell.contacts?.length)this.setTreeContacts(cell,[]);
    cell.root.removeFromParent();
    for(const resource of cell.resources){resource.dispose();this.resources.delete(resource);}
    this.cellViews=this.cellViews.filter(c=>c!==cell);
    this.cellIndex.delete(key);
    if (cell.groundMaterial[groundCover]) this.stitchGround(id);
  }
  setModes({wireframe,normals,metricGrid}){
    this.modes={wireframe,normals,metricGrid};
    for(const cell of this.cellViews)this.applyCellModes(cell);
    this.applyMetricGridMode();
  }
  applyCellModes(cell){
    const {wireframe}=this.modes;
    if(wireframe&&!cell.edge){
      const {positions,subdivisions:n}=cell.packet,w=n+1;
      const border=[];
      const add=i=>border.push(positions[i*3],positions[i*3+1],positions[i*3+2]);
      for(let col=0;col<=n;col++)add(col);
      for(let row=1;row<=n;row++)add(row*w+n);
      for(let col=n-1;col>=0;col--)add(n*w+col);
      for(let row=n-1;row>0;row--)add(row*w);
      const geometry=this.own(new THREE.BufferGeometry());cell.resources.add(geometry);
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(border,3));
      cell.edge=new THREE.LineLoop(geometry,this.borderMaterial);cell.root.add(cell.edge);
    }
    if(wireframe&&!cell.wire){
      const geometry=this.own(new THREE.WireframeGeometry(cell.mesh.geometry));cell.resources.add(geometry);
      cell.wire=new THREE.LineSegments(geometry,this.wireMaterial);cell.root.add(cell.wire);
    }
    if(cell.edge)cell.edge.visible=wireframe;
    if(cell.wire)cell.wire.visible=wireframe;
    this.applyCellMaterial(cell);
  }
  applyMetricGridMode(){
    const {metricGrid}=this.modes;
    if(this.grid)this.grid.visible=metricGrid;
    if(this.axes)this.axes.visible=metricGrid;
  }
  overview(bounds=new THREE.Box3()){
    this.aerialDepth=false;
    this.scene.updateMatrixWorld(true);
    if(bounds.isEmpty())for(const cell of this.cellViews)if(cell.root.visible)bounds.expandByObject(cell.mesh);
    if(bounds.isEmpty())return;
    const center=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
    const extent=Math.max(size.x,size.y,size.z,10);
    this.camera.up.set(0,1,0);this.camera.position.copy(center).add(new THREE.Vector3(extent*.8,extent*.85,extent*.95));
    this.controls.target.copy(center);this.controls.update();
  }
  mapView(bounds=new THREE.Box3(),oblique=false,minimumSpan=0){
    this.scene.updateMatrixWorld(true);
    if(bounds.isEmpty())for(const cell of this.cellViews)if(cell.root.visible)bounds.expandByObject(cell.mesh);
    if(bounds.isEmpty())return;
    const center=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());
    const tanY=Math.tan(THREE.MathUtils.degToRad(this.camera.getEffectiveFOV()/2));
    if(oblique){
      // Look north over the monument. Fit the nearest and farthest box corners in perspective.
      const elevation=Math.PI/5, up=Math.sin(elevation), south=Math.cos(elevation);
      let distance=5;
      for(const y of [-size.y/2,size.y/2])for(const z of [-size.z/2,size.z/2]){
        const depth=y*up+z*south, vertical=Math.abs(y*south-z*up);
        distance=Math.max(distance,depth+1.12*Math.max(vertical,size.x/(2*this.camera.aspect))/tanY);
      }
      this.camera.up.set(0,1,0);this.camera.position.copy(center).add(new THREE.Vector3(0,up*distance,south*distance));
    }else{
      const fit=Math.max(5,minimumSpan/2,size.z/2,size.x/(2*this.camera.aspect));
      const height=size.y/2+fit*1.12/tanY;
      this.camera.up.set(0,0,-1);this.camera.position.copy(center).add(new THREE.Vector3(0,height,0));
    }
    this.controls.target.copy(center);this.controls.update();this.aerialDepth=true;
  }
  setAerialDepth(enabled){this.aerialDepth=enabled;this.updateCameraDepth();}
  updateCameraDepth(){
    // Keep millimetre-scale depth differences readable at map altitude.
    const near=this.aerialDepth&&this.controls.enabled?THREE.MathUtils.clamp(this.camera.position.distanceTo(this.controls.target)/48,.05,16):.05;
    if(Math.abs(near-this.camera.near)<.001)return;
    this.camera.near=near;this.camera.updateProjectionMatrix();
  }
  setPhotoReference(enabled){
    this.photoReference=enabled===true;
    if(this.photoReference)this.waterReflections.reset();
  }
  humanView(){
    if(!this.markerAnchor)return;
    this.aerialDepth=false;
    const frame=frameTransform(this.markerAnchor,this.world);
    this.camera.up.copy(vector([frame.rotation[1],frame.rotation[4],frame.rotation[7]]));
    this.camera.position.copy(vector(transformPoint([4,3,5],frame)));
    this.controls.target.copy(vector(transformPoint([0,0.9,0],frame)));this.controls.update();
  }
  rebase(next){
    if(this.districtField)this.districtField.dirty=true;
    this.radiance?.reset();
    const transform=frameTransform(this.world,next);
    const rotation=new THREE.Matrix4(),r=transform.rotation;
    rotation.set(r[0],r[1],r[2],0,r[3],r[4],r[5],0,r[6],r[7],r[8],0,0,0,0,1);
    this.camera.position.copy(vector(transformPoint(this.camera.position.toArray(),transform)));
    this.controls.target.copy(vector(transformPoint(this.controls.target.toArray(),transform)));
    this.camera.up.transformDirection(rotation);
    this.world=next;
    for(const cell of this.cellViews)applyFrame(cell.root,frameTransform(cell.packet.anchor,next));
    applyFrame(this.markerRoot,frameTransform(this.markerAnchor,next));
    if(this.controls.enabled)this.controls.update();this.scene.updateMatrixWorld(true);
  }
  render(){
    if(this.disposed||this.deferRender)return;
    if(this.aerialDepth||this.camera.near!==.05)this.updateCameraDepth();
    if(this.world&&this.cellViews.length&&this.atmosphereLighting&&!this.photoReference&&(!this.aerialDepth||!this.controls.enabled)){
      this.districtField.update(this.cellViews,this.camera.position,this.haze.uniforms.streetGroundHeight.value,
        this.daySky.uniforms.districtWeather.value.z,this.daySky.uniforms.districtGrid.value);
      this.radiance.update(this.scene,this.camera);
    }else{
      this.districtField.reset();
      this.radiance.suspendFrame();
    }
    let eye;
    for(const cell of this.cellViews){
      const plants=cell.streetGreenery?.groundPlants;
      if(cell.root.visible&&plants){
        eye??=this.camera.getWorldPosition(this.groundPlantEye);
        updateGroundPlants(plants,eye,this.world);
      }
    }
    if(!this.photoReference){
      this.reflectionsReady=this.waterReflections.update(this,undefined,this.prepareReflections);
      this.renderScene();return;
    }
    this.reflectionsReady=true;
    const hidden=[];
    for(const cell of this.cellViews)if(cell.root.visible&&cell.photoMaterial){
      for(const child of cell.root.children)if(child.visible&&child!==cell.mesh&&child!==cell.edge&&child!==cell.wire&&
        child.name!=='environment-cartographic-diagnostic'){
        hidden.push(child);child.visible=false;
      }
    }
    // Restore overrides after this draw. Layer admission and diagnostic toggles
    // keep ownership of their own persistent visibility.
    try{this.renderScene();}finally{for(const child of hidden)child.visible=true;}
  }
  renderScene(){
    const shadow=this.renderer.shadowMap;
    const sample=this.profile?.begin(shadow.enabled&&(shadow.autoUpdate||shadow.needsUpdate));
    let rear;
    try{
      if(this.cabinMirror?.root.visible)rear=this.cabinMirror.render(this.renderer,this.scene,performance.now());
      this.renderer.render(this.scene,this.camera);
    }finally{
      if(sample){
        const {calls,triangles}=this.renderer.info.render;
        this.profile.finish(sample,{calls:calls+(rear?.calls??0),triangles:triangles+(rear?.triangles??0)});
      }
    }
  }
  snapshot(){
    this.scene.updateMatrixWorld(true);this.camera.updateMatrixWorld(true);
    const marker=this.markerEcef?vector(ecefToThreeLocal(this.markerEcef,this.world)):new THREE.Vector3();
    const projected=marker.clone().project(this.camera);
    const samples=this.frameIntervals.slice(0,Math.min(this.frameSamples,this.frameIntervals.length)).sort();
    return {roadCells:this.cellViews.filter(c=>c.roadDebug).map(c=>({key:`web-mercator/${c.packet.id.level}/${c.packet.id.x}/${c.packet.id.y}`,geometryId:c.roadDebug.geometry.uuid,visible:c.roadDebug.visible&&c.root.visible,segments:c.roadDebug.geometry.attributes.position.count/2})),geometries:this.renderer.info.memory.geometries,textures:this.renderer.info.memory.textures,
      frameP95Ms:samples.length>=30?samples[Math.ceil(.95*samples.length)-1]:null,
      scanWorkerDecodes:this.scans.workerDecodes,
      drawCalls:this.renderer.info.render.calls,altitudeAuthority:this.cellViews[0]?.packet.altitudeAuthority,
      texturedCells:this.cellViews.filter(cell=>cell.photoMaterial).length,
      landCoverCells:this.cellViews.filter(cell=>cell.groundMaterial.map).length,photoReference:this.photoReference,markerHeightMeters:MARKER_HEIGHT_METERS,
      markerEcef:this.markerEcef,markerNdc:projected.toArray(),
      geometryIds:this.cellViews.map(cell=>cell.mesh.geometry.uuid),
      cellResources:this.cellViews.map(cell=>({key:`web-mercator/${cell.packet.id.level}/${cell.packet.id.x}/${cell.packet.id.y}`,
        visible:cell.root.visible,geometryId:cell.mesh.geometry.uuid})),
      bufferFirstVertices:this.cellViews.map(cell=>Array.from(cell.packet.positions.slice(0,3)))};
  }
  dispose(){
    if(this.disposed)return;this.disposed=true;cancelAnimationFrame(this.frame);
    this.observer.disconnect();this.controls.dispose();
    this.renderer.domElement.removeEventListener('webglcontextlost',this.contextLost);
    this.clearPatch();this.districtField.dispose();this.radiance.dispose();this.scans.dispose();this.canopies.dispose();this.surfaceDetail.dispose();this.waterRipples.dispose();this.waterReflections.dispose();this.warmTarget?.dispose();this.warmMaterial?.dispose();this.renderer.dispose();this.renderer.forceContextLoss();this.renderer.domElement.remove();
  }
}
