import { updateWaterMaterial, waterGeometry, waterMaterial } from '../render/water-surface-view.mjs';
import * as THREE from 'three';
import { WATER_LIMITS as L } from '../../src/generation/water/model.ts';
import { waterPacketBytes,validateWaterPacket,assertWaterReadSets } from '../../src/generation/water/surface.ts';
import { packetBytes } from '../streaming/packet.mjs';
import { elevationReads } from './readset.mjs';

const waterAppearance=packet=>({moving:packet.flowAxis.some(component=>component!==0),bank:packet.shoreInfluence.some(value=>value>0)});

/** Surface and GPU ownership follow the existing terrain root. */
export class WaterLayer {
  constructor(session,stream){
    this.session=session;this.stream=stream;this.view=session.view;this.records=new Map();this.bytes=0;this.error=null;this.reused=0;this.evicted=0;this.nextReport=0;this.maxStageMs={};this.cacheBytes=0;this.groundRevision='';
    this.failures=new Map();
    this.requested=new URLSearchParams(location.search).get('water')!=='0';this.enabled=this.requested;
    const panel=document.createElement('section');panel.className='water-panel';
    panel.innerHTML='<h2>Surfaces d’eau</h2><label class="consent"><input id="water-visible" type="checkbox" /> Afficher l’eau</label><p class="footnote">Chargement automatique · niveaux estimés · reflets locaux adaptatifs.</p><p id="water-status" class="footnote" role="status"></p>';
    session.panel.append(panel);this.status=panel.querySelector('#water-status');this.toggle=panel.querySelector('input');this.toggle.checked=this.enabled;this.toggle.disabled=!this.requested;
    this.toggle.addEventListener('change',()=>{this.enabled=this.toggle.checked;for(const r of this.records.values())if(r.mesh)r.mesh.visible=this.enabled&&r.stage==='ready';this.report();},{signal:session.events.signal});this.report();
  }
  current(r){return this.stream.loaded.get(r.key)===r.bundle&&this.view.findCell(r.bundle.packet.id)===r.cell;}
  get residentLimit(){return L.residentBytes*(this.stream.config?.wideWindow?2:1);}
  payloadBytes(key){const r=this.records.get(key);return r?.bundled?0:r?.bytes||0;}
  resize(r){if(this.stream.recycling&&this.stream.loaded.get(r.key)===r.bundle)this.stream.recycling.resize(r.key,packetBytes(r.bundle)+this.stream.layerPayloadBytes(r.key));}
  remove(key){
    const r=this.records.get(key);if(!r)return;r.mesh?.removeFromParent();
    for(const resource of [r.geometry,r.material])if(resource){if(r.cell.resources.has(resource)&&this.view.resources.has(resource))resource.dispose();r.cell.resources.delete(resource);this.view.resources.delete(resource);}
    this.records.delete(key);this.bytes-=r.bytes;this.evicted++;this.resize(r);
  }
  reset(){for(const key of [...this.records.keys()])this.remove(key);this.failures.clear();this.error=null;this.reused=0;this.evicted=0;this.cacheBytes=0;this.maxStageMs={};this.groundRevision='';this.report();}
  fail(key,bundle,error){this.failures.set(key,bundle);this.error=error;}
  offer(key,bundle,cell,packet,error,cacheBytes){
    if(Number.isFinite(cacheBytes))this.cacheBytes=cacheBytes;
    if(error){this.fail(key,bundle,error);return;}if(!packet||this.records.has(key))return;
    try{
      validateWaterPacket(packet,bundle.packet);
      assertWaterReadSets(packet.readSet,[...this.records.values()].filter(r=>this.current(r)).map(r=>r.packet.readSet));
      assertWaterReadSets(packet.readSet,[...this.stream.loaded.values()].map(b=>elevationReads(b.evidence)));
      const bytes=waterPacketBytes(packet);
      if(this.bytes+bytes>this.residentLimit||this.stream.recycling&&!this.stream.recycling.fits(bytes,0))throw new Error('WATER_RESIDENCY_BUDGET');
      const r={key,bundle,cell,packet,bytes,appearance:waterAppearance(packet),stage:packet.triangleCount?'data':'ready',mesh:null,geometry:null,material:null,everVisible:false,lastVisible:false};
      this.records.set(key,r);this.bytes+=bytes;try{this.resize(r);}catch(e){this.remove(key);throw e;}
    }catch(e){this.fail(key,bundle,/^WATER_[A-Z_]+$/.test(e.message)?e.message:'WATER_ADMISSION_FAILED');}
  }
  update(deadline,allowGpu){
    const time=performance.now()/1000;
    for(const [key,bundle] of this.failures)if(this.stream.loaded.get(key)!==bundle)this.failures.delete(key);
    // Already admitted as an indivisible physical cohort. Only adopt ownership
    // metadata: no late water build, HTTP, GPU upload or terrain replacement.
    for(const [key,bundle] of this.stream.loaded){
      if((!bundle.hydro&&!this.stream.config?.staticPatch)||!bundle.water||this.records.has(key))continue;
      const cell=this.view.findCell(bundle.packet.id);if(!cell)continue;
      const handle=cell.waterSurface;
      if(bundle.water.triangleCount&&!handle)continue;
      if(handle)handle.mesh.visible=this.enabled;
      const bytes=waterPacketBytes(bundle.water);
      this.records.set(key,{key,bundle,cell,packet:bundle.water,bytes,appearance:waterAppearance(bundle.water),bundled:true,stage:'ready',mesh:handle?.mesh||null,
        geometry:handle?.geometry||null,material:handle?.material||null,everVisible:false,lastVisible:false});
      this.bytes+=bytes;
    }
    // Later terrain may come from a different provider revision after cache
    // eviction. Recheck on terrain membership changes, not on every frame.
    const revision=`${this.stream.epoch}/${this.stream.installed}/${this.stream.evicted}`;
    if(revision!==this.groundRevision){
      this.groundRevision=revision;
      // The hydro cohort already checked compatibility at terrain admission.
      // Only water layered onto other terrain can have an independent revision.
      const independent=[...this.records.values()].filter(r=>!r.bundle.hydro);
      if(independent.length){
        const reads=[...this.stream.loaded.values()].map(b=>elevationReads(b.evidence));
        for(const r of independent)try{assertWaterReadSets(r.packet.readSet,reads);}
        catch{this.remove(r.key);this.fail(r.key,r.bundle,'WATER_SOURCE_REVISION_CONFLICT');}
      }
    }
    for(const [key,r] of this.records){
      if(!this.current(r)){this.remove(key);continue;}
      const visible=r.cell.root.visible;if(visible&&!r.lastVisible&&r.everVisible)this.reused++;r.lastVisible=visible;if(visible)r.everVisible=true;
      if(r.material)updateWaterMaterial(r.material,r.cell,time,this.view.atmosphereLighting);
    }
    let didWork=false;
    if(this.enabled&&allowGpu&&this.stream.active&&!document.hidden&&performance.now()<deadline){
      const r=[...this.records.values()].find(r=>r.stage!=='ready'&&r.stage!=='waiting');
      if(r){const started=performance.now(),stage=r.stage;didWork=true;try{
        if(r.stage==='data'){
          r.geometry=waterGeometry(r.packet);
          r.material=waterMaterial(r.cell,null,this.view);for(const resource of [r.geometry,r.material]){this.view.own(resource);r.cell.resources.add(resource);}
          r.mesh=new THREE.Mesh(r.geometry,r.material);r.mesh.name='water-surface-preview';r.mesh.visible=false;r.mesh.renderOrder=3;r.cell.root.add(r.mesh);r.stage='shader';
        }else if(r.stage==='shader'){
          r.stage='waiting';Promise.resolve(this.view.renderer.compileAsync(r.mesh,this.view.camera,this.view.scene)).then(()=>{if(this.records.get(r.key)===r)r.stage='upload';}).catch(()=>{if(this.records.get(r.key)===r){this.remove(r.key);this.fail(r.key,r.bundle,'WATER_SHADER_FAILED');}});
        }else if(r.stage==='upload'){this.view.warmMesh(r.mesh);r.stage='commit';}
        else{if(!this.current(r))throw new Error('WATER_STALE_CELL');r.stage='ready';r.mesh.visible=this.enabled;}
      }catch{this.remove(r.key);this.fail(r.key,r.bundle,'WATER_RENDER_FAILED');}finally{this.maxStageMs[stage]=Math.max(this.maxStageMs[stage]||0,performance.now()-started);}}
    }
    if(performance.now()>=this.nextReport){this.report();this.nextReport=performance.now()+200;}return didWork;
  }
  report(){
    const cells=[...this.records].map(([key,r])=>({key,ready:r.stage==='ready',visible:r.cell.root.visible,drawn:r.cell.root.visible&&!!r.mesh?.visible,geometryId:r.geometry?.uuid||null,triangleCount:r.packet.triangleCount,areaSquareMeters:r.packet.areaSquareMeters,
      regionKey:r.packet.regionKey,enclosedLevels:r.packet.enclosedLevels,readSet:r.packet.readSet,minLevelMeters:r.packet.minLevelMeters,maxLevelMeters:r.packet.maxLevelMeters,deferredWaterways:r.packet.deferredWaterways,bytes:r.bytes,
      mappedRippleAxis:r.appearance.moving,mappedBankShade:r.appearance.bank}));
    const supportedMode=this.stream.config?.hydro||!this.stream.config?.engineering;
    window.__ZERANA_WATER_DEBUG__={enabled:this.enabled,requested:this.requested,cells,error:this.error,residentBytes:this.bytes,residentLimit:this.residentLimit,cacheBytes:this.cacheBytes,reused:this.reused,evicted:this.evicted,maxStageMs:this.maxStageMs,
      reflection:this.view.waterReflections?.report(),
      heightAuthority:'estimated-not-hydraulically-qualified',terrainModified:this.stream.config?.hydro===true,collidersAdded:0,swimming:false,renderLiftMeters:this.stream.config?.hydro?0:.03,supportedMode};
    this.status.textContent=!this.requested?'Eau désactivée pour cette session (water=0).':!supportedMode?'Eau désactivée dans le mode routier seul.':`${cells.filter(c=>c.visible&&c.ready&&c.triangleCount).length} cellules d’eau visibles · niveaux estimés · ${this.error||'streaming et recyclage actifs'}`;
  }
}
