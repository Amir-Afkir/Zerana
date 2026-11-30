import * as THREE from 'three';
import { ENV_LIMITS } from '../../src/generation/environment/model.ts';
import { ENVIRONMENT_CATEGORIES,environmentPacketBytes,validateEnvironmentPacket } from '../../src/generation/environment/debug-packet.ts';
import { packetBytes } from '../streaming/packet.mjs';

const labels={
  'water-area':'Surfaces en eau',waterway:'Cours d’eau',wetland:'Zones humides',
  wood:'Bois et forêts','open-vegetation':'Prairies et broussailles',agriculture:'Terres agricoles',bare:'Roche, sable et glace',
  'green-space':'Parcs, réserves et cimetières',residential:'Zones résidentielles',economic:'Commerces et industries',
  public:'Équipements et sports',transport:'Aéroports et parkings',other:'Autres classes',
};
const groups={water:'Eau',cover:'Couvert du sol',use:'Usages du sol'};

function categoriesMarkup(){
  return Object.entries(groups).map(([group,title])=>{
    const choices=ENVIRONMENT_CATEGORIES.filter(category=>category.group===group).map(({id,color})=>{
      const swatch=new THREE.Color().setRGB(...color).getHexString();
      return `<label class="environment-category"><input type="checkbox" data-environment-category="${id}" ${id==='other'?'':'checked'} />
        <span class="environment-swatch" style="background-color:#${swatch}" aria-hidden="true"></span><span>${labels[id]}</span></label>`;
    }).join('');
    return `<fieldset class="environment-category-group"><legend>${title}</legend>${choices}</fieldset>`;
  }).join('');
}

function contourMaterial(depthMode){
  const material=new THREE.LineBasicMaterial({vertexColors:true,depthTest:depthMode==='ground',depthWrite:false,toneMapped:false,fog:false});
  material.onBeforeCompile=shader=>{
    // Lines do not support the polygon offset used by draped surface decals.
    shader.vertexShader=shader.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\n gl_Position.z -= 0.000002 * gl_Position.w;');
  };
  return material;
}

/** Passive consumer of the shared vector job: no HTTP, worker, cell selection,
 * physics or independent streaming. Resource ownership stays with the terrain. */
export class EnvironmentDiagnostics {
  constructor(session,stream){
    this.session=session;this.stream=stream;this.view=session.view;this.records=new Map();this.bytes=0;
    this.enabled=new URLSearchParams(location.search).get('environment')==='1';this.depthMode='overlay';
    this.error=null;this.reused=0;this.evicted=0;this.decodedSnapshots=0;this.nextReport=0;
    const panel=document.createElement('section');panel.className='environment-panel';
    panel.innerHTML=`<h2>Contours environnementaux</h2>
      <label class="consent"><input id="environment-visible" type="checkbox" /> Afficher les contours</label>
      <div class="environment-controls">
        <label for="environment-depth">Affichage</label>
        <select id="environment-depth">
          <option value="overlay">En surimpression</option>
          <option value="ground">Sur le relief visible</option>
        </select>
        <div class="environment-categories">${categoriesMarkup()}</div>
      </div>
      <p id="environment-status" class="footnote" role="status"></p>`;
    session.panel.append(panel);
    this.status=panel.querySelector('#environment-status');
    this.toggle=panel.querySelector('#environment-visible');
    this.filterControls=panel.querySelector('.environment-controls');
    this.depthControl=panel.querySelector('#environment-depth');
    this.categoryToggles=new Map([...panel.querySelectorAll('[data-environment-category]')]
      .map(input=>[input.dataset.environmentCategory,input]));
    const events={signal:session.events.signal};
    this.toggle.checked=this.enabled;
    this.toggle.addEventListener('change',()=>this.setEnabled(this.toggle.checked),events);
    this.depthControl.addEventListener('change',()=>this.setDepthMode(this.depthControl.value),events);
    for(const [id,input] of this.categoryToggles){
      input.addEventListener('change',()=>this.setCategoryEnabled(id,input.checked),events);
    }
    this.report();
  }
  setEnabled(enabled){
    this.enabled=enabled===true;
    this.toggle.checked=this.enabled;
    for(const r of this.records.values())if(r.group)r.group.visible=this.enabled&&r.stage==='ready';
    this.onEnabledChange?.(this.enabled);
    this.report();
  }
  setCategoryEnabled(id,enabled){
    const input=this.categoryToggles.get(id);
    if(!input)return;
    input.checked=enabled===true;
    for(const r of this.records.values()){
      const mesh=r.meshes.get(id);
      if(mesh)mesh.visible=input.checked;
    }
    this.report();
  }
  setDepthMode(mode){
    if(mode!=='overlay'&&mode!=='ground')return;
    this.depthMode=mode;
    this.depthControl.value=mode;
    for(const r of this.records.values())if(r.material)r.material.depthTest=mode==='ground';
    this.report();
  }
  current(r){return this.stream.loaded.get(r.key)===r.bundle&&this.view.findCell(r.bundle.packet.id)===r.cell;}
  get residentLimit(){return ENV_LIMITS.residentBytes*(this.stream.config?.wideWindow?2:1);}
  payloadBytes(key){const r=this.records.get(key);return r?.bundle.hydro?0:r?.bytes||0;}
  resize(r){if(this.stream.recycling&&this.stream.loaded.get(r.key)===r.bundle)this.stream.recycling.resize(r.key,packetBytes(r.bundle)+this.stream.layerPayloadBytes(r.key));}
  remove(key){
    const r=this.records.get(key);if(!r)return;r.group?.removeFromParent();
    for(const resource of r.resources){
      if(r.cell.resources.has(resource)&&this.view.resources.has(resource))resource.dispose();
      r.cell.resources.delete(resource);this.view.resources.delete(resource);
    }
    this.records.delete(key);this.bytes-=r.bytes;this.evicted++;this.resize(r);
  }
  reset(){for(const key of [...this.records.keys()])this.remove(key);this.error=null;this.reused=0;this.evicted=0;this.decodedSnapshots=0;this.report();}
  offer(key,bundle,cell,packet,error,decodedSnapshots){
    if(Number.isInteger(decodedSnapshots))this.decodedSnapshots=decodedSnapshots;
    if(error){this.error=error;return;}
    if(!packet)return;
    try{
      validateEnvironmentPacket(packet,bundle.packet);if(this.records.has(key))return;
      const revisions=new Map(packet.sourceTiles.map(s=>s.split('@')));
      for(const r of this.records.values())if(this.current(r))for(const s of r.packet.sourceTiles){
        const [tile,digest]=s.split('@');if(revisions.has(tile)&&revisions.get(tile)!==digest)throw new Error('ENV_SNAPSHOT_CONFLICT');
      }
      const bytes=environmentPacketBytes(packet);
      if(this.bytes+bytes>this.residentLimit||!bundle.hydro&&this.stream.recycling&&!this.stream.recycling.fits(bytes,0))throw new Error('ENV_RESIDENCY_BUDGET');
      const r={key,bundle,cell,packet,bytes,stage:'data',group:null,material:null,meshes:new Map(),resources:[],uploadQueue:[],
        everVisible:false,lastVisible:false};
      this.records.set(key,r);this.bytes+=bytes;try{this.resize(r);}catch(e){this.records.delete(key);this.bytes-=bytes;throw e;}
    }catch(e){this.error=/^ENV_[A-Z_]+$/.test(e.message)?e.message:'ENV_ADMISSION_FAILED';}
  }
  stage(r){
    const own=resource=>{
      this.view.own(resource);r.cell.resources.add(resource);r.resources.push(resource);return resource;
    };
    r.group=new THREE.Group();r.group.name='environment-cartographic-diagnostic';
    r.group.visible=false;
    r.material=own(contourMaterial(this.depthMode));
    for(const {id,firstSegment,segmentCount} of r.packet.categories){
      if(!segmentCount)continue;
      const first=firstSegment*6,end=first+segmentCount*6;
      const geometry=own(new THREE.BufferGeometry());
      geometry.setAttribute('position',new THREE.BufferAttribute(r.packet.positions.subarray(first,end),3));
      geometry.setAttribute('color',new THREE.BufferAttribute(r.packet.colors.subarray(first,end),3));
      const mesh=new THREE.LineSegments(geometry,r.material);
      mesh.name='environment-contours-'+id;mesh.renderOrder=49;
      mesh.visible=this.categoryToggles.get(id).checked;
      r.group.add(mesh);r.meshes.set(id,mesh);r.uploadQueue.push(mesh);
    }
    r.cell.root.add(r.group);r.stage='upload';
  }
  update(deadline,allowGpu){
    let didGpuWork=false;
    for(const [key,r] of this.records){
      if(!this.current(r)){this.remove(key);continue;}
      const visible=r.cell.root.visible;if(visible&&!r.lastVisible&&r.everVisible)this.reused++;
      r.lastVisible=visible;if(visible)r.everVisible=true;
    }
    if(this.enabled&&allowGpu&&!document.hidden&&performance.now()<deadline){
      const r=[...this.records.values()].find(r=>r.stage!=='ready'&&r.cell.root.visible);
      if(r)try{
        didGpuWork=true;
        if(r.stage==='data')this.stage(r);
        else{
          const mesh=r.uploadQueue.shift();
          if(mesh)this.view.warmMesh(mesh);
          if(!r.uploadQueue.length){r.stage='ready';r.group.visible=true;}
        }
      }catch{this.remove(r.key);this.error='ENV_RENDER_FAILED';}
    }
    if(performance.now()>=this.nextReport){this.report();this.nextReport=performance.now()+200;}
    return didGpuWork;
  }
  report(){
    const cells=[...this.records].map(([key,r])=>({key,ready:r.stage==='ready'||r.stage==='data',visible:r.cell.root.visible,
      drawn:!!r.group?.visible&&r.cell.root.visible&&[...r.meshes.values()].some(mesh=>mesh.visible),geometryId:r.group?.uuid||null,
      segmentCount:r.packet.segmentCount,fragmentCount:r.packet.fragmentCount,sourceZoom:r.packet.sourceZoom,classCounts:r.packet.classCounts,
      categories:r.packet.categories,drawnCategories:r.group?.visible&&r.cell.root.visible?
        [...r.meshes].filter(([,mesh])=>mesh.visible).map(([id])=>id):[],
      sourceTiles:r.packet.sourceTiles,missingLayers:r.packet.missingLayers,center:r.packet.center,bytes:r.bytes}));
    const supportedMode=this.stream.config?.hydro||!this.stream.config?.engineering;
    window.__ZERANA_ENVIRONMENT_DEBUG__={schema:'environment-debug-v1',enabled:this.enabled,depthMode:this.depthMode,
      activeCategories:[...this.categoryToggles].filter(([,input])=>input.checked).map(([id])=>id),
      cells,error:this.error,residentBytes:this.bytes,residentLimit:this.residentLimit,
      decodedSnapshots:this.decodedSnapshots,reused:this.reused,evicted:this.evicted,independentNetworkRequests:0,hydroAuthority:'unresolved',terrainModified:false,
      supportedMode};
    const status=!supportedMode?'Diagnostic environnemental indisponible dans le mode routier seul.':
      `${cells.filter(c=>c.visible&&c.ready).length} cellules documentées · ${this.error||'source partagée avec les routes'}`;
    if(this.status.textContent!==status)this.status.textContent=status;
  }
}
