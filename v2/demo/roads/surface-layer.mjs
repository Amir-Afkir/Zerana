import { WaterLayer } from '../water/layer.mjs';
import { EnvironmentDiagnostics } from '../environment/diagnostics.mjs';
import { RoadSurfaceView } from '../render/road-surface-view.mjs';
import { ROAD_SURFACE_LIMITS, validateRoadSurface, roadSurfaceBytes } from '../../src/generation/roads/surface.ts';
import { packetBytes } from '../streaming/packet.mjs';
import { buildingPacketBytes, validateBuildingPacket } from '../../src/generation/buildings/model.ts';
import { colliderArrays, TriangleIndex } from '../../src/physics/geometry.ts';

/** A secondary layer of the EXISTING stream selection, not another world
 * streamer. Cell selection and the floating origin belong to the terrain stream.
 * The manual diagnostic and this layer share one worker/source cache/quota. */
export class RoadSurfaceLayer {
  constructor(session, stream) {
    this.session=session;this.stream=stream;this.view=session.view;
    this.renderer=new RoadSurfaceView(this.view);this.enabled=false;this.epoch=0;this.serial=0;
    this.records=new Map();this.failures=new Map();this.flight=null;this.pending=null;
    this.bytes=0;this.completed=0;this.reused=0;this.evicted=0;this.lastVisible=new Set();
    this.stageMax={};this.nextReport=0;this.error=null;this.suspended=false;this.sourceCacheBytes=0;this.sourceCacheHits=0;
    this.ui=document.createElement('div');
    this.ui.innerHTML='<label class="consent"><input id="road-auto" type="checkbox" /> Routes et chemins automatiques</label><p id="road-surface-status" class="footnote"></p>';
    session.panel.prepend(this.ui);this.toggle=this.ui.querySelector('input');this.status=this.ui.querySelector('p');
    this.toggle.addEventListener('change',()=>this.setEnabled(this.toggle.checked),{signal:session.events.signal});
    this.environment=new EnvironmentDiagnostics(session,stream);
    this.water=new WaterLayer(session,stream);
    stream.layerPayloadBytes=key=>(this.records.get(key)?.bundled?0:this.records.get(key)?.bytes||0)+this.environment.payloadBytes(key)+this.water.payloadBytes(key);
    this.report();
  }
  setEnabled(enabled) {
    this.enabled=enabled;this.toggle.checked=enabled;
    if(enabled)this.session.httpLimit=256; // One world-wide vector budget, including the diagnostic.
    else this.cancel();
    for(const record of this.records.values()){
      if(record.streetIndex)this.stream.player.physics?.setWalkable(record.bundle.packet,enabled?record.streetIndex:undefined);
      record.handle.mesh.visible=enabled;
    }
    this.report();
  }
  cancel() {
    this.epoch++;this.flight?.controller.abort();this.flight=null;
    if(this.pending?.handle)this.renderer.remove(this.pending.handle);
    this.pending=null;
  }
  release(key) {
    const record=this.records.get(key);if(!record)return;
    if(record.streetIndex)this.stream.player.physics?.setWalkable(record.bundle.packet,undefined);
    this.renderer.remove(record.handle);this.records.delete(key);this.bytes-=record.bytes;this.evicted++;
    if(this.stream.loaded.get(key)===record.bundle&&this.stream.recycling)
      this.stream.recycling.resize(key,packetBytes(record.bundle)+this.stream.layerPayloadBytes(key));
  }
  reset() {
    this.cancel();this.environment.reset();this.water.reset();for(const key of [...this.records.keys()])this.release(key);
    this.failures.clear();this.completed=0;this.reused=0;this.evicted=0;this.lastVisible.clear();
    this.stageMax={};this.error=null;this.suspended=false;this.sourceCacheBytes=0;this.sourceCacheHits=0;this.creditSeen=null;this.nextReport=0;this.report();
  }
  current(job) {return this.stream.loaded.get(job.key)===job.bundle&&this.view.findCell(job.bundle.packet.id)===job.cell;}
  async dispatch(key,bundle,cell) {
    const config=this.session.getConfig();if(!config)return;
    const epoch=this.epoch,controller=new AbortController(),grant=config.source==='mapbox'?this.session.reserve():0;
    const flight={key,bundle,cell,controller,worldEpoch:this.session.worldEpoch};this.flight=flight;
    let accounted=false;
    const account=attempts=>{if(!accounted&&this.session.worldEpoch===flight.worldEpoch)this.session.account(grant,attempts);accounted=true;};
    try {
      const result=await this.session.ensurePool().run({key:`surface:${key}`,revision:++this.serial},
        {mode:'surface',source:config.source,profile:config.profile,token:config.token,terrains:[bundle.packet],httpGrant:grant,
          water:this.water.requested&&config.profile!=='district',visuals:config.visuals,terrainEvidence:bundle.evidence||[]},controller.signal);
      // Accounting belongs to this world, even when a selection is cancelled.
      account(result.attempts);
      if(epoch!==this.epoch||controller.signal.aborted||!this.current(flight))return;
      this.environment.offer(key,bundle,cell,result.environment,result.environmentError,result.summary.decodedSnapshots);
      this.water.offer(key,bundle,cell,result.water,result.waterError,result.waterCacheBytes);
      for(const credit of result.waterAttributions||[])this.session.credit(credit);
      if(result.attribution&&this.creditSeen!==result.attribution){this.session.credit(result.attribution);this.creditSeen=result.attribution;}
      this.sourceCacheBytes=result.summary.cacheBytes;this.sourceCacheHits=result.summary.cacheHits;
      if(result.surfaceError)throw new Error(result.surfaceError);
      const {surface:packet,streetCollider}=result;
      validateRoadSurface(packet,bundle.packet);
      if(Boolean(packet.walkableIndices.length)!==Boolean(streetCollider))throw new Error('ROAD_STREET_COLLIDER_INVALID');
      let buildings=result.buildings;
      try{if(buildings)validateBuildingPacket(buildings,bundle.packet);}catch{buildings=null;}
      const streetBytes=streetCollider?colliderArrays(streetCollider)
        .reduce((n,array)=>n+array.byteLength,0):0;
      this.pending={...flight,packet,buildings,streetCollider,
        bytes:roadSurfaceBytes(packet)+streetBytes+(buildings?buildingPacketBytes(buildings):0),
        stage:streetCollider?'collider':'mesh',handle:null,
        validator:streetCollider?TriangleIndex.adopt(streetCollider,packet.positions,packet.walkableIndices):null};
    } catch(error) {
      account(error.attempts);
      if(epoch!==this.epoch||controller.signal.aborted)return;
      const safe=/^(ROAD|STREAM)_[A-Z_]+$/.test(error.message)?error.message:'ROAD_SURFACE_FAILURE';
      this.failures.set(key,bundle);this.error=safe;
      if(['ROAD_PROVIDER_AUTH','ROAD_HTTP_BUDGET','ROAD_RATE_LIMIT'].includes(safe))this.suspended=true;
    } finally {if(this.flight===flight)this.flight=null;}
    // No unsolicited retry storm: failed cells can be retried via a new world.
  }
  canFit(pending) {
    if(this.bytes+pending.bytes>this.residentLimit){
      const wanted=new Set(this.stream.plan?.wanted.map(i=>i.key)||[]);
      const victim=[...this.records].filter(([key,r])=>!r.bundled&&!wanted.has(key)&&!this.stream.shown.has(key))
        .sort((a,b)=>a[1].used-b[1].used||a[0].localeCompare(b[0]))[0];
      if(victim){this.release(victim[0]);return false;}
      throw new Error('ROAD_SURFACE_RESIDENCY_BUDGET');
    }
    if(this.stream.recycling&&!this.stream.recycling.fits(pending.bytes,0)){
      const before=this.stream.loaded.size;this.stream.trimRecycled(pending.bytes,0);
      if(this.stream.loaded.size===before)throw new Error('ROAD_SURFACE_RESIDENCY_BUDGET');
      return false;
    }
    return true;
  }
  get residentLimit(){return ROAD_SURFACE_LIMITS.residentBytes*(this.stream.config?.wideWindow?3:1);}
  advance(deadline) {
    const p=this.pending,started=performance.now(),stage=p.stage;
    try {
      if(!this.current(p)){this.renderer.remove(p.handle);this.pending=null;return;}
      if(p.failed)throw p.failed;
      if(!this.canFit(p))return;
      if(stage==='collider'){
        let result;
        do{result=p.validator.next();}while(!result.done&&performance.now()<deadline);
        if(result.done){p.streetIndex=result.value;p.validator=null;p.stage='mesh';}
      } else if(stage==='mesh') {p.handle=this.renderer.stage(p.cell,p.packet);p.stage='shader';}
      else if(stage==='shader') {
        p.stage='waiting';
        Promise.resolve(this.renderer.compile(p.handle)).then(()=>{if(this.pending===p)p.stage='upload';})
          .catch(()=>{if(this.pending===p)p.failed=new Error('ROAD_SURFACE_SHADER');});
      } else if(stage==='upload') {this.renderer.warm(p.handle);p.stage='commit';}
      else if(stage==='commit') {
        const physics=this.stream.player.physics;
        if(p.streetIndex&&!physics?.setWalkable(p.bundle.packet,p.streetIndex))
          throw new Error('ROAD_STALE_COLLIDER_CELL');
        try {
          this.renderer.commit(p.handle);
          if(this.stream.recycling)
            this.stream.recycling.resize(p.key,packetBytes(p.bundle)+p.bytes+this.environment.payloadBytes(p.key)+this.water.payloadBytes(p.key));
        } catch(error) {
          if(p.streetIndex)physics.setWalkable(p.bundle.packet,undefined);
          throw error;
        }
        this.records.set(p.key,{...p,used:performance.now()});this.bytes+=p.bytes;
        this.completed++;this.pending=null;
      }
    } catch(error) {
      this.renderer.remove(p.handle);this.pending=null;this.failures.set(p.key,p.bundle);
      this.error=/^ROAD_[A-Z_]+$/.test(error.message)?error.message:'ROAD_SURFACE_ADMISSION';
    } finally {if(stage!=='waiting')this.stageMax[stage]=Math.max(this.stageMax[stage]||0,performance.now()-started);}
  }
  update(deadline,allowGpu=true) {
    let didWork=false;
    // Purge metadata as soon as the owning terrain is evicted/replaced.
    for(const [key,record] of this.records)if(!this.current(record))this.release(key);
    for(const [key,bundle] of this.failures)if(this.stream.loaded.get(key)!==bundle)this.failures.delete(key);
    // Engineered terrain already owns its road geometry. Adopt metadata only;
    // never run a second provider request or evict this physical cohort's layer.
    for(const [key,bundle] of this.stream.loaded){
      if(bundle.hydro&&bundle.environment){const cell=this.view.findCell(bundle.packet.id);if(cell)this.environment.offer(key,bundle,cell,bundle.environment,null,bundle.hydro.decodedSnapshots);}
      if(bundle.roadSurface&&!this.records.has(key)){
        const cell=this.view.findCell(bundle.packet.id),handle=cell?.roadSurface;
        if(handle){
          handle.mesh.visible=this.enabled;
          const bytes=roadSurfaceBytes(bundle.roadSurface);
          this.records.set(key,{key,bundle,cell,handle,bytes,packet:bundle.roadSurface,buildings:bundle.buildings,bundled:true,used:performance.now()});
          this.bytes+=bytes;this.completed++;
        }
      }
    }
    const shown=this.stream.shown||new Set();
    for(const key of shown){const record=this.records.get(key);if(record){if(!this.lastVisible.has(key)&&record.everVisible)this.reused++;record.everVisible=true;record.used=performance.now();}}
    this.lastVisible=new Set(shown);
    const wantedKeys=new Set(this.stream.plan?.wanted.map(i=>i.key)||[]);
    if((this.flight&&(!this.current(this.flight)||!wantedKeys.has(this.flight.key)))||
       (this.pending&&(!this.current(this.pending)||!wantedKeys.has(this.pending.key))))this.cancel();
    if(!this.enabled||!this.stream.active||!this.session.getConfig()||document.hidden){
      if(this.flight||this.pending)this.cancel();
    } else {
      if(this.pending&&(this.pending.stage!=='waiting'||this.pending.failed)&&allowGpu&&performance.now()<deadline){
        this.advance(deadline);
        didWork=true;
      }
      if(!this.suspended&&!this.flight&&!this.pending&&!this.session.active&&performance.now()<deadline&&(!this.session.pool||this.session.pool.available)){
        const wanted=[...(this.stream.plan?.wanted||[])].sort((a,b)=>Number(shown.has(b.key))-Number(shown.has(a.key))||a.priority-b.priority);
        const interest=wanted.find(i=>this.stream.loaded.has(i.key)&&!this.stream.loaded.get(i.key).engineering&&!this.stream.loaded.get(i.key).hydro&&!this.records.has(i.key)&&this.failures.get(i.key)!==this.stream.loaded.get(i.key));
        if(interest){
          const bundle=this.stream.loaded.get(interest.key),cell=this.view.findCell(bundle.packet.id);
          if(cell)void this.dispatch(interest.key,bundle,cell);
        }
      }
    }
    if(performance.now()>=this.nextReport){this.report();this.nextReport=performance.now()+200;}
    return didWork;
  }
  report() {
    const cells=[...this.records].map(([key,r])=>({key,widthAuthority:r.packet.widthAuthority,triangles:r.packet.triangleCount,walkableTriangles:(r.streetIndex??r.bundle.streetIndex)?.triangleCount||0,bytes:r.bytes,
      bridgeKeys:r.packet.bridges?.keys??[],bridgeTriangles:r.packet.bridges?.triangleCount??0,
      buildingShellTriangles:r.packet.buildingShellTriangles??0,
      geometryId:r.handle.geometry.uuid,bundled:r.bundled===true,terrainSourceId:r.bundle.packet.sourceId,visible:r.cell.root.visible&&r.handle.mesh.visible}));
    const collidersAdded=cells.filter(c=>c.walkableTriangles>0).length;
    const surveyed=cells.filter(c=>c.visible&&c.widthAuthority==='survey-with-fallback').length;
    window.__ZERANA_ROAD_SURFACE_DEBUG__={enabled:this.enabled,cells,completed:this.completed,reused:this.reused,
      evicted:this.evicted,residentBytes:this.bytes,residentLimit:this.residentLimit,
      pendingBytes:this.pending?.bytes||0,stage:this.pending?.stage||null,inFlight:!!this.flight,error:this.error,
      failedCells:this.failures.size,suspended:this.suspended,sourceCacheBytes:this.sourceCacheBytes,sourceCacheHits:this.sourceCacheHits,
      httpCharged:this.session.charged,httpLimit:this.session.httpLimit,maxStageMs:this.stageMax,
      widthAuthority:surveyed?'survey-with-fallback':'estimated-horizontal-meters',surveyed,
      surfaceAuthority:this.stream.config?.engineering?'engineered-physical-ground':collidersAdded?'walkable-street-details':'visual-on-terrain',
      collidersAdded};
    const bridges=new Set(cells.filter(c=>c.visible).flatMap(c=>c.bridgeKeys.filter(key=>!key.startsWith('ramp-v1/')))).size;
    this.status.textContent=this.enabled?`${cells.filter(c=>c.visible).length} cellules routières visibles${bridges?` · ${bridges} pont${bridges===1?'':'s'} 3D` : ''} · ${surveyed?surveyed+' cellules avec relevés de voirie':'largeurs estimées'} · ${this.session.charged}/${this.session.httpLimit} requêtes sources routes/eau. ${this.error||''}`:'Surfaces automatiques désactivées. Le diagnostic manuel reste disponible.';
  }
}
