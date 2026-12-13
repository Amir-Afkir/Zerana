import { probeWaterView } from '../../src/generation/hydro/view-probe.ts';
import { HYDRO_VERSION } from '../../src/generation/hydro/conditioned-elevation.ts';
import { admitHydroCohort } from '../hydro/cohort.mjs';
import { hydroSourceHorizon, hydroSourceRegion } from '../hydro/region-address.mjs';
import { assertReadSetsCompatible } from '../../src/generation/roads/snapshot-readset.ts';
import { ROAD_SURFACE_LIMITS,roadSurfaceBytes } from '../../src/generation/roads/surface.ts';
import './stream.css';
import { CellAdmission } from './cell-admission.mjs';
import { CellScheduler } from '../../src/streaming/scheduler.ts';
import { cellWindow, selectSlidingWindow } from '../../src/streaming/sliding-window.ts';
import { RecyclingIndex } from '../../src/streaming/recycling.ts';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { WGS84 } from '../../src/geo/wgs84.ts';
import { terrainPatchCells } from '../../src/world/terrain-patch.ts';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';
import { selectStreamCells, streamCellKey, STREAM_LIMITS, DEFAULT_STREAM } from '../../src/streaming/selection.ts';
import { measureTerrainSeams } from '../../src/debug/seam-metrics.ts';
import { planRasterTiles } from '../../src/providers/raster/request-plan.ts';
import { planMapboxElevationTiles } from '../providers/mapbox-raster.mjs';
import { StreamWorkerPool } from './worker-pool.mjs';
import { packetBytes, validatePacket } from './packet.mjs';
import { clearPersistentPackets } from './indexed-cache.mjs';
import { COLLISION } from '../../src/physics/terrain-physics.ts';

const HTTP_LIMIT=256;
const scheme=new MercatorCellScheme();
const CARDINALS=[[-1,0],[1,0],[0,-1],[0,1]];
const payloadSizes=new WeakMap();
function residentBytes(bundle){
  const imageBytes=bundle.texture?.rgba.byteLength||0;
  let payload=payloadSizes.get(bundle);
  if(payload===undefined){
    // Only the optional satellite texture changes after receipt.
    payload=packetBytes(bundle)-imageBytes;
    payloadSizes.set(bundle,payload);
  }
  return payload+imageBytes;
}
function streamNotice(code){
  switch(code){
    case 'STREAM_HTTP_BUDGET': return 'Budget Mapbox atteint. Tu peux autoriser le chargement de la suite du trajet depuis ta position.';
    case 'PROVIDER_AUTH': case 'ROAD_PROVIDER_AUTH': return 'Mapbox a refusé le chargement. Le terrain chargé reste accessible.';
    case 'PROVIDER_RATE_LIMIT': case 'ROAD_RATE_LIMIT': return 'Mapbox limite temporairement les chargements. Le terrain chargé reste accessible.';
    default: return code?'Une cellule reste indisponible. Le terrain chargé reste accessible.':'';
  }
}
/** Owns one immutable source configuration; no fake player or world position.
 * All scene/physics commits happen at the beginning of a render frame. */
export class StreamSession {
  constructor(view,player,onChanged,onNotice,onRelief,onHydroClearance) {
    this.view=view;this.player=player;this.onChanged=onChanged;this.active=false;this.disposed=false;
    this.onNotice=onNotice;this.lastNotice='';this.onRelief=onRelief;this.onHydroClearance=onHydroClearance;
    this.layerPayloadBytes=()=>0;this.loaded=new Map();this.controllers=new Map();this.epoch=0;this.mapRevision=0;this.error=null;
    this.imageSerial=1000000;this.imageFailures=new Set();
    this.events=new AbortController();
    this.continueButton=document.getElementById('continue-mapbox');
    this.continueButton?.addEventListener('click',()=>this.continueMapbox(),{signal:this.events.signal});
    this.panel=document.createElement('section');this.panel.className='stream-panel';
    this.panel.innerHTML=`<h2>Monde continu</h2>
      <label>Fenêtre de chargement<select id="stream-radius"><option value="window" selected>Par cellules + préchargement</option><option value="normal">120 m visibles / 200 m retenus</option><option value="small">20 m / 35 m — test rapproché</option></select></label>
      <label class="stream-check"><input type="checkbox" id="stream-cache" checked /> Cache local synthétique (16 Mio max.)</label>
      <label class="stream-check" id="stream-network-option" hidden><input type="checkbox" id="stream-network-consent" /> J’autorise jusqu’à 256 requêtes Mapbox supplémentaires.</label>
      <div class="stream-actions"><button id="stream-toggle" type="button" disabled>Activer le streaming</button><button id="stream-clear" type="button">Vider le cache</button></div>
      <p class="footnote">16 ou 32 subdivisions. Les requêtes Mapbox sont autorisées par lots de 256. Les tuiles restent en mémoire pendant l’exploration.</p>
      <p id="stream-status" role="status">Désactivé : la scène reste un patch statique.</p><dl id="stream-metrics"></dl>`;
    this.player.panel.after(this.panel);this.$=id=>this.panel.querySelector(`#${id}`);
    this.$('stream-toggle').addEventListener('click',()=>this.active?this.stop():this.start(),{signal:this.events.signal});
    this.$('stream-clear').addEventListener('click',async()=>{this.stop();this.cache?.clear();
      const ok=await clearPersistentPackets();if(!this.disposed)this.message(ok?'Cache synthétique vidé.':'Cache occupé ou indisponible ; la scène est conservée.');},{signal:this.events.signal});
    this.$('stream-network-consent').addEventListener('change',()=>{if(this.active&&this.config.source==='mapbox'&&!this.$('stream-network-consent').checked)this.stop('STREAM_CONSENT_REVOKED');},{signal:this.events.signal});
    this.view.onBeforeFrame=dt=>this.update(dt);
    this.player.beforeRespawn=()=>{
      if(!this.sliding||!this.pinned?.size)return;
      this.latestPartialWindow=null;
      if(this.windowSide===5){
        const visible=this.visibleWindow(this.player.origin);
        if(!this.present(visible,new Set([...this.pinned,...visible])))this.present(this.spawnShown,this.pinned);
        this.nextSelection=0;
        return;
      }
      const visible=this.windowSide===3?this.spawnShown:this.visibleWindow(this.player.origin);
      if(!this.present(visible,this.pinned))this.present(this.spawnShown,this.pinned);
      this.nextSelection=0;
    };
  }
  message(text){const status=this.$('stream-status');if(status.textContent!==text)status.textContent=text;}
  get requestLimit(){return this.httpLimit??HTTP_LIMIT;}
  canContinueMapbox(errors){
    return this.active&&this.config?.source==='mapbox'&&!this.player.loading&&!this.disposed&&
      this.httpCharged>=this.requestLimit&&errors.includes('STREAM_HTTP_BUDGET');
  }
  continueMapbox(){
    if(!this.canContinueMapbox(this.scheduler?.snapshot().errors??[]))return false;
    this.httpLimit=this.requestLimit+HTTP_LIMIT;
    this.scheduler.retryFailures('STREAM_HTTP_BUDGET');
    if(this.imageryError==='STREAM_HTTP_BUDGET'){
      this.imageryError=null;this.imageFailures.delete(this.imageBudgetKey);this.imageBudgetKey=null;
    }
    this.report();
    return true;
  }
  buttons(){
    const toggle=this.$('stream-toggle'), label=this.active?'Arrêter le streaming':'Activer le streaming';
    const disabled=!!(!this.config||this.config.staticPatch||!this.player.player||this.player.loading);
    if(toggle.disabled!==disabled)toggle.disabled=disabled;
    if(toggle.textContent!==label)toggle.textContent=label;
    const radius=this.$('stream-radius'), cache=this.$('stream-cache');
    if(radius.disabled!==this.active)radius.disabled=this.active;
    if(cache.disabled!==this.active)cache.disabled=this.active;
  }
  install(packets,textures,config,bootstrap=null,visibleKeys=null) {
    this.stop();this.disposeImageryPool();this.mapRevision++;this.imageFlight=null;this.imageReady=null;
    this.imageFailures.clear();this.imageryError=null;this.imageBudgetKey=null;this.imageryInstalled=0;
    this.httpLimit=bootstrap?.httpLimit??HTTP_LIMIT;
    this.httpCharged=this.httpActual=bootstrap?.httpActual||0;this.sourceCacheBytes=bootstrap?.sourceCacheBytes||0;
    this.sliding=false;this.recycling=null;this.plan=null;this.config=Object.freeze({...config,imagery:config.source==='mapbox'&&config.imagery===true});this.loaded.clear();
    this.presentationBlock=null;
    for(const packet of packets)this.loaded.set(streamCellKey(packet.id),{packet,
      texture:this.config.imagery?textures?.get(`${packet.id.level}/${packet.id.x}/${packet.id.y}`)||null:null,evidence:[],attributions:[]});
    if(bootstrap){
      if(bootstrap.pool)this.seedPool=bootstrap;
      for(const bundle of bootstrap.bundles)this.loaded.set(streamCellKey(bundle.packet.id),bundle);
    }
    for(const bundle of this.loaded.values()){
      if(!this.config.imagery){bundle.texture=null;this.view.clearTexture(bundle.packet.id);}
    }
    // The small original spawn patch is pinned for safe respawn, with a fixed cap.
    this.windowSide=config.windowSide??3;
    this.shown=visibleKeys??new Set(this.loaded.keys());this.seen=new Set(this.shown);
    this.spawnShown=this.shown;
    this.pinned=new Set(this.loaded.keys());this.supported=this.pinned;
    this.view.setVisibleCells([...this.shown].map(key=>this.loaded.get(key).packet.id));
    this.$('stream-network-option').hidden=config.source!=='mapbox';this.$('stream-network-consent').checked=false;this.error=null;this.buttons();this.report();
    if(config.staticPatch)this.message('Scène d’essai hors ligne. Déplacement limité à la zone chargée.');
  }
  /** Affects only the optional imagery decoration of resident cells. */
  setImageryEnabled(enabled){
    if(!this.config||this.disposed)return false;
    const requested=this.config.source==='mapbox'&&enabled===true;
    if(this.config.imagery===requested)return requested;
    this.config=Object.freeze({...this.config,imagery:requested});
    this.imageFailures.clear();this.imageryError=null;this.imageBudgetKey=null;
    if(!requested){
      this.imageFlight?.controller.abort();this.imageReady=null;
      if(!this.imageFlight||this.imageFlight.pool!==this.imagePool)this.disposeImageryPool();
      for(const [key,bundle] of this.loaded)if(bundle.texture){
        this.view.clearTexture(bundle.packet.id);bundle.texture=null;
        this.recycling?.resize(key,residentBytes(bundle)+this.layerPayloadBytes(key));
      }
    }
    this.metricsDirty=true;this.report();return requested;
  }
  disposeImageryPool(){this.imagePool?.dispose();this.imagePool=null;}
  discardGround(){
    this.stop();this.disposeImageryPool();this.mapRevision++;this.imageFlight=null;this.config=null;this.loaded.clear();this.shown?.clear();this.pinned?.clear();this.supported?.clear();this.seen?.clear();
    this.recycling=null;this.plan=null;this.metricsDirty=false;this.buttons();this.report();
  }
  start() {
    if(!this.config||this.config.staticPatch||!this.player.player||this.player.loading||this.disposed)return;
    if(this.config.source==='mapbox'&&!this.$('stream-network-consent').checked){this.message('Autorise explicitement le budget Mapbox avant de lancer le streaming.');return;}
    if(![16,32].includes(this.config.subdivisions)){this.message('Streaming limité à 16/32 subdivisions. Régénère la scène en 32.');return;}
    const radii=this.$('stream-radius').value==='small'?{physicsRadiusMeters:4,visibleRadiusMeters:20,retentionRadiusMeters:35}:{};
    const sliding=this.$('stream-radius').value==='window';
    const settings={...DEFAULT_STREAM,...radii,level:this.config.level},velocity=[0,0,0];
    let recycling,plan;
    // Prepare and validate before changing the stopped session's presentation mode.
    // A rejected mode/capacity must not break the hidden spawn or active colliders.
    try{
      const position=this.player.player.state.ecefPosition;
      plan=sliding?selectSlidingWindow(position,velocity,this.config.level,this.windowSide===5?5:3):selectStreamCells(position,velocity,settings);
      this.checkCapacity(plan);
      recycling=new RecyclingIndex(STREAM_LIMITS.maxCells,(sliding&&!this.config.wideWindow?32:64)*1048576);
      for(const [key,bundle] of this.loaded)recycling.insert(key,residentBytes(bundle)+this.layerPayloadBytes(key));
      const triangleCapacity=this.config.wideWindow?STREAM_LIMITS.maxCells*COLLISION.maxStreamCellTriangles:COLLISION.maxTriangles;
      this.player.physics.setCapacity(STREAM_LIMITS.maxCells,triangleCapacity);
    }catch(error){this.message(`${error.message} — choisis un niveau moins fin ou un rayon réduit.`);return;}
    this.sliding=sliding;this.settings=settings;this.velocity=velocity;this.recycling=recycling;
    if(!this.sliding){this.shown=new Set(this.loaded.keys());this.view.setVisibleCells([...this.loaded.values()].map(b=>b.packet.id));this.player.physics.setActiveCells(null);}
    else this.player.physics.setActiveCells([...this.supported].map(k=>this.loaded.get(k).packet.id));
    this.reused=0;this.windowSwitches=0;this.maxSwitchMs=0;
    this.waiting=sliding&&[...plan.activeKeys].some(key=>!this.loaded.has(key));this.plan=null;
    this.latestPartialWindow=null;
    this.epoch++;this.active=true;this.error=null;this.nextSelection=0;this.lastReport=0;this.now=0;
    this.scheduler=new CellScheduler();this.cache=new WeightedLru(STREAM_LIMITS.cacheBytes,STREAM_LIMITS.cacheEntries);
    const seed=this.seedPool;this.seedPool=null;
    this.pool=seed?.pool||new StreamWorkerPool(this.config.source==='mapbox'?1:Math.max(1,Math.min(2,(navigator.hardwareConcurrency||2)-2)));
    const seededHydro=seed?.bundles.at(-1)?.hydro;
    this.warmHydroRegion=seededHydro?.region??null;
    this.sourceHorizon=[];this.sourcePrefetchSerial=0;
    this.sourceReady=new Set((seed?.bundles??[]).flatMap(bundle=>bundle.hydro?[bundle.hydro.region]:[]));
    this.sourceRetry=new Map();
    this.sourceStats={started:0,completed:0,interrupted:0,failed:0,requests:0,ms:0};
    this.arrivalStats={cells:0,baseReady:0,detailReady:0};this.workerRegionMs=0;
    this.forecastVehicle=null;
    this.admission=null;this.imageFlight?.controller.abort();
    if(!this.imageFlight||this.imageFlight.pool!==this.imagePool)this.disposeImageryPool();
    this.maxStageMs={};this.maxCellWorkMs=0;this.currentCellWorkMs=0;
    this.workerBuildMs=0;this.admissionWorkMs=0;
    this.diskHits=0;this.workerCompleted=0;this.evicted=0;
    this.preparedHits=seed?.preparedHits??0;
    this.installed=0;this.peakCells=this.loaded.size;this.peakQueuedBytes=0;this.maxCommitMs=0;
    this.persistent=this.$('stream-cache').checked&&this.config.source==='synthetic';
    for(const [key,bundle] of this.loaded)this.scheduler.seed({key,id:bundle.packet.id,priority:0,distanceMeters:0,visible:true,physics:true});
    this.message(this.config.source==='mapbox'?`Chargement Mapbox actif. ${this.requestLimit} requêtes autorisées.`:this.sliding?'Préparation des cellules voisines.':'Streaming métrique synthétique actif.');
    this.buttons();this.report();
  }
  select(position){
    if(!this.sliding)return selectStreamCells(position,this.velocity,this.settings);
    if(this.predictiveWideWindow){
      const speed=this.player.driving?.forecastSpeed(6);
      const heading=this.player.player.state.headingRad;
      const onRoute=this.player.active&&!this.preparingView?.();
      const priority={prioritizeUpcomingSupport:onRoute};
      const approach=this.config.hydro&&(speed??0)>=0&&this.approachHeading
        ? this.approachHeading(ecefToGeodetic(position),heading) : undefined;
      if(speed==null&&approach===undefined)
        return selectSlidingWindow(position,this.velocity,this.config.level,5,6,onRoute,priority);
      // Prime the next boundary on entry. With throttle, include the distance
      // covered during acceleration while the centre stays on the actual car.
      const travelSpeed=speed??0,moving=Math.abs(travelSpeed)>=.25;
      const direction=this.headingVelocity(moving?travelSpeed:Math.sign(travelSpeed)||1,speed==null?approach:heading);
      const plan=selectSlidingWindow(position,direction,this.config.level,5,moving?6:0,true,priority);
      return {...plan,primeApproach:approach!==undefined};
    }
    let direction=this.velocity;
    if(this.config.completeVisuals&&Math.hypot(...direction)<.25)direction=this.headingVelocity(1);
    // At road speed the next row may enter view well before generation and
    // GPU upload finish. Extend only the speculative corridor, never support.
    const lookahead=this.player.driving?.active&&Math.hypot(...direction)>7 ? 6 : 0;
    return selectSlidingWindow(position,direction,this.config.level,this.windowSide===5?5:3,lookahead);
  }
  headingVelocity(speed,heading=this.player.player.state.headingRad){
    const {frame}=this.player.player;
    const [ex,ey,ez,nx,ny,nz]=frame.ecefToEnu;
    const east=Math.sin(heading)*speed,north=Math.cos(heading)*speed;
    return [east*ex+north*nx,east*ey+north*ny,east*ez+north*nz];
  }
  visibleWindow(position){
    return new Set(terrainPatchCells(ecefToGeodetic(position),this.config.level,this.windowSide,true).map(streamCellKey));
  }
  setWindowSide(side){
    if(!this.config||this.config.profile==='district'||(![1,2,3].includes(side)&&(side!==5||!this.config.wideWindow)))return;
    this.windowSide=side;
    this.config=Object.freeze({...this.config,windowSide:side});
    this.nextSelection=0;
    this.metricsDirty=true;
    if(this.active&&this.sliding&&this.player.player)this.followPlayerWindow();
  }
  followPlayerWindow(){
    if(!this.active||!this.sliding||!this.player.player)return;
    if(this.windowSide>=3)return;
    // Keep the capsule supported on both sides of a seam, while advancing the
    // displayed window in the same frame as the player's interpolated pose.
    const position=(this.player.active?this.player.lastPose?.footEcef:null)??this.player.player.state.ecefPosition;
    this.present(this.visibleWindow(position),this.supported);
  }
  protectedKeys(){return new Set([...(this.plan?.wanted||[]).map(i=>i.key),...this.shown,...this.supported,...this.pinned]);}
  get predictiveWideWindow(){
    return this.sliding&&this.windowSide===5&&this.config?.source==='mapbox'&&this.config.completeVisuals;
  }
  /** Commit the visible cells and their collision support together. */
  present(keys,support=keys,verified=false){
    if(keys===this.shown&&support===this.supported)return true;
    if([...support].some(key=>!this.loaded.has(key))||
      [...keys].some(key=>verified?!this.loaded.has(key):!support.has(key)))return false;
    const sameView=keys.size===this.shown.size&&[...keys].every(k=>this.shown.has(k));
    const sameSupport=support.size===this.supported.size&&[...support].every(k=>this.supported.has(k));
    if(sameView&&sameSupport){this.shown=keys;this.supported=support;return true;}
    if(!verified&&this.config?.completeVisuals&&!sameView){
      for(const key of keys){
        if(this.shown.has(key))continue;
        const reason=this.visualReadiness(key,this.loaded.get(key));
        if(reason){this.presentationBlock={key,reason};return false;}
      }
    }
    const start=performance.now(),ids=set=>[...set].map(k=>this.loaded.get(k).packet.id);
    if(!sameSupport)this.player.physics.setActiveCells(ids(support));
    try{if(!sameView)this.view.setVisibleCells(ids(keys));}catch(error){if(!sameSupport)this.player.physics.setActiveCells(ids(this.supported));throw error;}
    this.supported=support;
    if(!sameView){
      for(const key of keys)if(!this.shown.has(key)&&this.seen.has(key))this.reused++;
      this.shown=keys;for(const key of keys)this.seen.add(key);
      this.windowSwitches++;
    }
    this.recycling?.touch(support);this.metricsDirty=true;
    if(!this.player.active)this.player.report();
    this.maxSwitchMs=Math.max(this.maxSwitchMs,performance.now()-start);return true;
  }
  presentAvailableWindow(){
    const {activeKeys,centerKey}=this.plan;
    const center=this.loaded.get(centerKey);
    if(!center)return;
    // Keep a fully rendered window until its replacement is ready while the
    // player still has a full ring of support around the new centre.
    if(this.shown.size===25&&cellWindow(center.packet.id).every(id=>this.supported.has(streamCellKey(id)))&&
      !this.scheduler.terminalFailure(activeKeys))return;
    const previous=this.latestPartialWindow;
    if(previous?.keys===activeKeys&&previous.installed===this.installed&&previous.resident===this.loaded.size)return;
    this.latestPartialWindow={keys:activeKeys,installed:this.installed,resident:this.loaded.size};
    const available=new Set([...activeKeys].filter(key=>this.loaded.has(key)));
    available.delete(centerKey);
    // A cell can extend the playable patch only across a shared edge.
    const connected=new Set([centerKey]);
    for(const key of connected){
      for(const id of scheme.getNeighbors(this.loaded.get(key).packet.id)){
        const neighbor=streamCellKey(id);
        if(available.delete(neighbor))connected.add(neighbor);
      }
    }
    this.present(connected);
  }
  nearbyDetailKeys(){
    const plan=this.plan;
    if(!plan||!this.sliding||this.windowSide!==5||!this.config.completeVisuals)
      return plan?.activeKeys;
    if(this.innerWindow?.plan!==plan.activeKeys){
      const center=plan.wanted.find(cell=>cell.key===plan.centerKey)?.id;
      this.innerWindow={plan:plan.activeKeys,keys:center ? new Set(cellWindow(center).map(streamCellKey)) : plan.activeKeys};
    }
    return this.innerWindow.keys;
  }
  playableWindow(){
    if(this.predictiveWideWindow)return this.nearbyDetailKeys();
    return this.shown.size===25 ? this.plan?.activeKeys : this.nearbyDetailKeys();
  }
  /** Nearest edge of the presented, fully detailed ground, in metres. */
  visibleGroundRange(position){
    if(!this.predictiveWideWindow||!this.shown.size||!position)return Infinity;
    if(this.shown===this.plan?.activeKeys&&this.supported.size===this.shown.size)return Infinity;
    const geo=ecefToGeodetic(position);
    const {id,fractionX,fractionY}=scheme.locate(geo,this.config.level);
    if(!this.shown.has(streamCellKey(id))||!this.supported.has(streamCellKey(id)))return Infinity;
    const size=2**id.level;
    const metresPerCell=2*Math.PI*WGS84.semiMajorMeters*Math.cos(geo.latitudeRad)/size;
    let range=Infinity;
    for(const [dx,dy] of CARDINALS){
      let cells=0;
      while(cells<this.windowSide){
        const x=(id.x+dx*(cells+1)+size)%size,y=id.y+dy*(cells+1);
        const key=`${id.scheme}/${id.level}/${x}/${y}`;
        if(!this.shown.has(key)||!this.supported.has(key))break;
        cells++;
      }
      const offset=dx<0?fractionX:dx>0?1-fractionX:dy<0?fractionY:1-fractionY;
      range=Math.min(range,(cells+offset)*metresPerCell);
    }
    return range;
  }
  presentPredictiveWindow(){
    const {activeKeys}=this.plan, inner=this.nearbyDetailKeys();
    const support=new Set();
    let sceneryReady=0;
    for(const key of activeKeys){
      const bundle=this.loaded.get(key);
      const reason=bundle?this.visualReadiness(key,bundle):'nearby-terrain';
      if(!reason)support.add(key);
      if(!reason||bundle&&!this.visualReadiness(key,bundle,false))sceneryReady++;
      if(reason&&inner.has(key)&&!this.presentationBlock)this.presentationBlock={key,reason};
    }
    if(this.presentationBlock){
      // One incomplete neighbour must not hold back the colliders that have
      // already finished inside the window the player can see.
      this.extendPresentedSupport(support);
      return false;
    }
    if(sceneryReady===activeKeys.size)return this.present(activeKeys,support,true);
    if(this.shown.size<25||this.scheduler.terminalFailure(activeKeys))this.present(inner,inner);
    else if([...inner].every(key=>this.shown.has(key))){
      // Reuse the current 25-cell view during the handover. Enable colliders
      // as they finish, and keep the player on the terrain already on screen.
      this.extendPresentedSupport(support);
    }
    return false;
  }
  extendPresentedSupport(ready){
    if(!this.shown.size||!this.supported.size)return;
    let support;
    for(const key of ready){
      if(!this.shown.has(key)||this.supported.has(key))continue;
      support??=new Set(this.supported);
      support.add(key);
    }
    if(support)this.present(this.shown,support,true);
  }
  /** Free an outgoing detail cell without removing any of the player's next
   * ring of support. The distant scene can represent it after the swap. */
  releaseOuterCell(key){
    const nearby=this.nearbyDetailKeys();
    if(!this.sliding||this.windowSide!==5||!this.config.completeVisuals||
      !this.shown.has(key)||nearby?.has(key)||!this.shown.has(this.plan?.centerKey))return false;
    const retain=set=>new Set([...set].filter(candidate=>candidate!==key));
    if(this.predictiveWideWindow)return this.present(this.shown,retain(this.supported),true);
    return this.present(retain(this.shown),retain(this.supported));
  }
  trimRecycled(reservedBytes=0,reservedCells=0){
    const key=this.recycling.victim(this.protectedKeys(),reservedBytes,reservedCells);
    if(!key||!this.scheduler.evictRetained(key))return false;
    this.evict([key]);return true;
  }
  checkCapacity(plan){if(new Set([...plan.wanted.map(i=>i.key),...this.pinned]).size>STREAM_LIMITS.maxCells)throw new Error('STREAM_RESIDENCY_BUDGET');}
  stop(reason=null) {
    this.epoch++;this.active=false;
    this.admission?.cancel();this.admission=null;
    this.sourcePrefetchFlight?.controller.abort();this.sourcePrefetchFlight=null;
    this.imageFlight?.controller.abort();this.imageReady=null;
    for(const controller of this.controllers.values())controller.abort();this.controllers.clear();
    this.pool?.dispose();this.seedPool?.pool.dispose();this.seedPool=null;this.scheduler?.dispose();this.cache?.clear();
    this.error=reason;
    if(reason)this.message(`Streaming arrêté : ${reason}. Terrain déjà chargé conservé.`);
    else this.message('Streaming arrêté. Terrain déjà chargé conservé.');
    this.buttons();this.report();
  }
  evict(keys){
    if(!keys.length)return;
    const remove=new Set(keys.filter(key=>!this.pinned.has(key)&&this.loaded.has(key)));
    if(!remove.size)return;
    const remaining=[...this.loaded].filter(([key])=>!remove.has(key)).map(([,value])=>value.packet);
    // No fall-through frame: collision and visual residency change synchronously.
    this.player.physics.syncPackets(remaining);
    for(const key of remove){
      if(this.imageFlight?.key===key)this.imageFlight.controller.abort();
      this.imageFailures?.delete(key);
      const value=this.loaded.get(key);this.view.removeCell(value.packet.id);this.loaded.delete(key);
      value.texture=null;
      this.cache.set(key,value,residentBytes(value));this.recycling?.delete(key);this.seen?.delete(key);this.shown?.delete(key);this.evicted++;}
    this.metricsDirty=true;
  }
  dispatch(job) {
    const {ticket,interest}=job,epoch=this.epoch,revision=this.mapRevision;
    const cached=this.cache.take(ticket.key);
    if(cached){this.scheduler.complete(ticket,cached,residentBytes(cached));return;}
    let grant=0;
    if(this.config.source==='mapbox') {
      const dem=planMapboxElevationTiles([interest.id],Math.min(interest.id.level,15),this.config.subdivisions);
      grant=Math.min((this.config.engineering||this.config.hydro)?128:2*(dem.length+1),this.requestLimit-this.httpCharged);
      // A resident source region can still generate cells with a zero grant.
      // The worker checks the grant before each actual HTTP attempt.
      this.httpCharged+=grant; // Reserve worst case BEFORE starting network work.
    }
    const controller=new AbortController();this.controllers.set(ticket.revision,controller);
    const input={...this.config,id:interest.id,persistent:this.persistent,httpGrant:grant,layer:'terrain'};
    if(input.hydro)this.warmHydroRegion=hydroSourceRegion(interest.id).key;
    if(input.sceneryPreview)input.sceneryResident=this.sceneryResident?.();
    const account=attempts=>{
      // On crash/termination, retain the whole reservation: never reset a hidden quota.
      if(revision===this.mapRevision&&Number.isInteger(attempts)&&attempts>=0&&attempts<=grant){this.httpCharged-=grant-attempts;this.httpActual+=attempts;}
    };
    this.pool.run(ticket,input,controller.signal,preview=>{
      if(epoch===this.epoch&&revision===this.mapRevision&&!this.disposed)this.onRelief?.(preview);
    }).then(result=>{
      account(result.attempts);if(epoch!==this.epoch||this.disposed)return;
      this.workerCompleted++;if(result.cacheHit)this.diskHits++;
      if(result.preparedHit)this.preparedHits++;
      this.workerBuildMs+=result.generationMs??0;
      this.workerRegionMs+=result.regionMs??0;
      this.sourceCacheBytes=result.sourceCacheBytes;
      validatePacket(result.bundle,input);
      const region=result.bundle.hydro?.region;
      if(this.sourceHorizon?.some(candidate=>candidate.key===region))this.sourceReady.add(region);
      const bytes=residentBytes(result.bundle);
      if(!this.scheduler.complete(ticket,result.bundle,bytes)&&input.source==='mapbox')this.cache.set(ticket.key,result.bundle,bytes);
      this.peakQueuedBytes=Math.max(this.peakQueuedBytes,this.scheduler.queuedBytes);
    }).catch(error=>{
      account(error.attempts);if(epoch!==this.epoch||this.disposed)return;
      const code=error.message, retryable=code==='ROAD_NETWORK_OR_CORS'||code==='ROAD_TEMPORARILY_UNAVAILABLE'||
        (code==='STREAM_HTTP_BUDGET'&&this.httpCharged<this.requestLimit)||
        !code.startsWith('ROAD_')&&!code.startsWith('HYDRO_')&&!['ABORTED','PROVIDER_AUTH','PROVIDER_NOT_FOUND','PROVIDER_RATE_LIMIT','PROVIDER_RETRY_LATER','PROVIDER_TEMPORARILY_UNAVAILABLE','STREAM_HTTP_BUDGET'].includes(code);
      this.scheduler.fail(ticket,code,this.now,retryable);
      if(input.hydro&&code==='HYDRO_CLEARANCE_LIMIT'&&this.plan?.activeKeys.has(ticket.key))this.onHydroClearance?.(this.httpCharged,this.requestLimit);
      if(['PROVIDER_AUTH','ROAD_PROVIDER_AUTH'].includes(code))this.stop(code);
    }).finally(()=>{if(epoch===this.epoch)this.controllers.delete(ticket.revision);});
  }
  nextTerrainJob(){
    const {plan,config,scheduler,warmHydroRegion,player}=this;
    const preparing=config.hydro&&config.completeVisuals&&this.sliding&&this.preparingView?.();
    const priming=plan.primeApproach&&this.shown.size<25;
    const eligible=preparing?candidate=>plan.activeKeys.has(candidate.key):undefined;
    if((preparing||priming)&&this.windowSide===5&&this.shown.size<9){
      const inner=this.playableWindow();
      const first=scheduler.next(this.now,undefined,candidate=>inner.has(candidate.key));
      if(first)return first;
    }
    // Let the first bridge band build while the core's uploads finish.
    if(priming){
      const first=scheduler.next(this.now,undefined,candidate=>candidate.priority===4);
      if(first)return first;
    }
    if(!config.hydro||!config.completeVisuals||!this.sliding||!this.waiting||!warmHydroRegion)
      return scheduler.next(this.now,undefined,eligible);
    // The full view appears atomically. Finish the active cells using the
    // worker's current relief recipe before moving to the next source sector.
    // A moving player still needs higher-priority collision support first.
    return scheduler.next(this.now,(candidate,nearest)=>plan.activeKeys.has(candidate.key)&&
      (!player.active||candidate.priority===nearest.priority)&&hydroSourceRegion(candidate.id).key===warmHydroRegion,eligible);
  }
  refreshSourceHorizon(next){
    if(!this.predictiveWideWindow||!this.config.hydro){this.sourceHorizon=[];return;}
    if(this.plan&&next.activeKeys!==this.plan.activeKeys&&this.shown.size===25){
      for(const key of next.activeKeys){
        if(this.plan.activeKeys.has(key))continue;
        this.arrivalStats.cells++;
        const bundle=this.loaded.get(key);
        if(bundle&&!this.visualReadiness(key,bundle,false))this.arrivalStats.baseReady++;
        if(bundle&&!this.visualReadiness(key,bundle))this.arrivalStats.detailReady++;
      }
    }
    const center=next.wanted.find(cell=>cell.key===next.centerKey).id;
    const forecast=next.wanted.filter(cell=>next.prefetchKeys.has(cell.key)).map(cell=>cell.id);
    this.sourceHorizon=hydroSourceHorizon(center,forecast);
    const keys=new Set(this.sourceHorizon.map(region=>region.key));
    for(const key of this.sourceReady)if(!keys.has(key))this.sourceReady.delete(key);
    for(const key of this.sourceRetry.keys())if(!keys.has(key))this.sourceRetry.delete(key);
  }
  prefetchSources(){
    const pending=this.sourcePrefetchFlight;
    if(pending){
      if(this.scheduler.hasQueuedWork||!this.sourceHorizon.some(region=>region.key===pending.key))pending.controller.abort();
      return;
    }
    // A scenery slice can still be running when the pool has no terrain
    // ticket. Wait so a source cancellation cannot terminate that warm worker.
    if(!this.sourceHorizon?.length||this.shown.size!==25||this.waiting||this.scheduler.hasQueuedWork||
      !this.pool.available||this.pool.sceneryPending)return;
    // Keep an allowance for the next playable source region in the shared quota.
    const grant=Math.min(16,this.requestLimit-this.httpCharged-16);
    if(grant<1)return;
    const region=this.sourceHorizon.find(({key})=>{
      const retry=this.sourceRetry.get(key);
      return !this.sourceReady.has(key)&&(!retry||retry.at<=this.now&&retry.failures<3);
    });
    if(!region)return;
    const {epoch,mapRevision}=this,controller=new AbortController(),started=performance.now();
    const flight={key:region.key,controller};this.sourcePrefetchFlight=flight;
    const ticket={key:region.key,revision:--this.sourcePrefetchSerial};
    this.httpCharged+=grant;this.sourceStats.started++;
    const account=attempts=>{
      if(mapRevision!==this.mapRevision||!Number.isInteger(attempts)||attempts<0||attempts>grant)return;
      this.httpCharged-=grant-attempts;this.httpActual+=attempts;
      if(epoch===this.epoch)this.sourceStats.requests+=attempts;
    };
    this.pool.run(ticket,{...this.config,id:region.id,httpGrant:grant,layer:'source-prefetch'},controller.signal).then(result=>{
      account(result.attempts);
      if(epoch!==this.epoch)return;
      this.sourceStats.completed++;
      this.sourceCacheBytes=result.sourceCacheBytes;
      if(this.sourceHorizon.some(candidate=>candidate.key===region.key))this.sourceReady.add(region.key);
    },error=>{
      account(error.attempts);
      if(epoch!==this.epoch)return;
      const interrupted=controller.signal.aborted;
      this.sourceStats[interrupted?'interrupted':'failed']++;
      if(this.sourceHorizon.some(candidate=>candidate.key===region.key)){
        const failures=(this.sourceRetry.get(region.key)?.failures??0)+Number(!interrupted);
        this.sourceRetry.set(region.key,{at:this.now+2000,failures});
      }
    }).finally(()=>{
      if(this.sourcePrefetchFlight!==flight)return;
      this.sourceStats.ms+=performance.now()-started;
      this.sourcePrefetchFlight=null;
    });
  }
  measureStage(stage,ms){
    if(stage==='imagery'||stage.endsWith('upload'))this.didGpuWork=true;
    if(stage!=='imagery')this.admissionWorkMs+=ms;
    this.maxStageMs[stage]=Math.max(this.maxStageMs[stage]||0,ms);
    this.maxCommitMs=Math.max(this.maxCommitMs,ms);this.currentCellWorkMs+=ms;
  }
  /** One optional, low-priority image job at a time with terrain's HTTP quota. */
  updateImagery(){
    if(!this.config?.imagery)return;
    if(this.active&&this.waiting&&!this.scheduler.terminalFailure(this.plan.activeKeys))return;
    if(this.imageReady){
      const result=this.imageReady;this.imageReady=null;
      const bundle=this.loaded.get(result.key);
      if(bundle!==result.bundle||bundle.texture)return;
      const next={...bundle,texture:result.texture};
      try{
        validatePacket(next,{...this.config,id:bundle.packet.id});
        const extra=result.texture.rgba.byteLength,bytes=residentBytes(bundle)+extra;
        if(this.recycling&&!this.recycling.fits(extra,0)){
          if(this.active&&this.trimRecycled(extra,0)){this.imageReady=result;return;}
          throw new Error('STREAM_IMAGERY_RESIDENCY_BUDGET');
        }
        const start=performance.now();this.view.applyTexture(bundle.packet.id,result.texture);
        this.recycling?.resize(result.key,bytes+this.layerPayloadBytes(result.key));bundle.texture=result.texture;
        this.imageryInstalled++;this.metricsDirty=true;this.pendingAttributions=result.attributions;
        this.measureStage('imagery',performance.now()-start);
      }catch(error){
        this.view.clearTexture(bundle.packet.id);this.imageFailures.add(result.key);
        this.imageryError=error.message==='STREAM_IMAGERY_RESIDENCY_BUDGET'?error.message:'STREAM_IMAGERY_ERROR';
      }
      if(!this.active)this.report();
      return;
    }
    if(this.imageFlight||this.imageryError==='PROVIDER_AUTH'||this.imageryError==='STREAM_HTTP_BUDGET')return;
    if(this.active&&(this.pool.available<1||this.scheduler.hasQueuedWork||
      this.scheduler.queuedBytes+this.scheduler.reservedBytes+STREAM_LIMITS.reservedImageryBytes>STREAM_LIMITS.maxQueuedBytes))return;
    const wanted=this.active?this.plan.wanted:[...this.shown].map(key=>({key,id:this.loaded.get(key)?.packet.id,priority:0}));
    const interest=[...wanted].sort((a,b)=>a.priority-b.priority)
      .find(i=>this.shown.has(i.key)&&this.loaded.has(i.key)&&!this.loaded.get(i.key).texture&&!this.imageFailures.has(i.key));
    if(!interest)return;
    const bundle=this.loaded.get(interest.key),revision=this.mapRevision;
    const tiles=planRasterTiles([interest.id],Math.min(interest.id.level,18),256,256,1);
    const grant=Math.min(2*(tiles.length+1),this.requestLimit-this.httpCharged);
    if(grant<=0){this.imageryError='STREAM_HTTP_BUDGET';this.report();return;}
    const pool=this.active?this.pool:(this.imagePool??=new StreamWorkerPool(1));
    this.httpCharged+=grant;
    const controller=new AbortController(),ticket={key:`imagery:${interest.key}`,revision:++this.imageSerial};
    const flight={key:interest.key,controller,pool};this.imageFlight=flight;
    const account=attempts=>{if(Number.isSafeInteger(attempts)&&attempts>=0&&attempts<=grant){this.httpCharged-=grant-attempts;this.httpActual+=attempts;}};
    pool.run(ticket,{...this.config,id:interest.id,subdivisions:bundle.packet.subdivisions===16?16:32,
      layer:'imagery',persistent:false,httpGrant:grant},controller.signal).then(result=>{
      if(revision!==this.mapRevision||this.disposed)return;
      account(result.attempts);
      if(pool===this.pool)this.sourceCacheBytes=result.sourceCacheBytes;
      if(this.config?.imagery&&!controller.signal.aborted&&this.loaded.get(interest.key)===bundle)
        this.imageReady={key:interest.key,bundle,texture:result.texture,attributions:result.attributions};
    }).catch(error=>{
      if(revision!==this.mapRevision||this.disposed)return;
      account(error.attempts);
      if(this.config?.imagery&&!controller.signal.aborted&&error.message!=='ABORTED'){
        this.imageFailures.add(interest.key);this.imageryError=error.message;
        if(error.message==='STREAM_HTTP_BUDGET')this.imageBudgetKey=interest.key;
      }
    }).finally(()=>{
      if(this.imageFlight!==flight)return;
      this.imageFlight=null;
      if(pool===this.imagePool&&(!this.config?.imagery||this.active))this.disposeImageryPool();
      this.report();
    });
  }
  update(dt) {
    this.buttons();this.didGpuWork=false;
    if(this.disposed||document.hidden||this.player.loading)return;
    if(!this.active||!this.player.player){
      if(this.config?.imagery){this.maxStageMs??={};this.maxCommitMs??=0;this.currentCellWorkMs=0;this.updateImagery();}
      return;
    }
    this.now+=Math.min(Math.max(dt,0),.1)*1000;
    const frameStart=performance.now();
    try {
      const state=this.player.player.state;
      // Exponential velocity filter; one authoritative player's ECEF velocity.
      const factor=1-Math.exp(-Math.min(dt,.1)/.25);
      this.velocity=this.velocity.map((v,i)=>v+(state.velocityEcefMetersPerSecond[i]-v)*factor);
      const vehicle=this.predictiveWideWindow?this.player.driving?.active??null:null;
      if(this.now>=this.nextSelection||vehicle!==(this.forecastVehicle??null)){
        this.forecastVehicle=vehicle;
        const next=this.select(state.ecefPosition);
        if(this.sliding&&this.plan?.centerKey===next.centerKey&&this.plan.activeKeys.size===next.activeKeys.size){
          next.activeKeys=this.plan.activeKeys;
        }
        this.refreshSourceHorizon(next);
        this.plan=next;this.checkCapacity(this.plan);this.nextSelection=this.now+100;
        // In window mode, residency is bounded by LRU/count/bytes, not distance.
        const plan=this.sliding?{...this.plan,retained:new Set([...this.plan.retained,...this.loaded.keys()])}:this.plan;
        const actions=this.scheduler.reconcile(plan,this.pinned);
        // Finishing an obsolete provider job keeps its data and request count.
        // Killing it can charge the entire reservation and discard the warm worker cache.
        if(this.config.source!=='mapbox')for(const ticket of actions.cancel)this.controllers.get(ticket.revision)?.abort();
        this.evict(actions.evict);
      }
      // Batch cheap preparation within the frame budget. Wait for compilation
      // and limit uploads to one stage per frame. Collision commits stay atomic.
      if(this.admission&&!this.scheduler.isReady(this.admission.ready.ticket)){
        this.admission.cancel();this.admission=null;
      }
      const deadline=frameStart+STREAM_LIMITS.uploadBudgetMs;
      if(performance.now()<deadline){
        const ready=this.admission?.ready||this.scheduler.ready();
        if(ready){
          if(this.sliding)this.trimRecycled(ready.bytes,1);
          if(!this.sliding&&this.loaded.size>=STREAM_LIMITS.maxCells){
            const keep=new Set(this.plan.wanted.map(i=>i.key));
            const candidate=[...this.loaded.keys()].find(k=>!keep.has(k)&&!this.pinned.has(k));
            if(candidate&&this.scheduler.evictRetained(candidate))this.evict([candidate]);
          }
          if(this.loaded.size<STREAM_LIMITS.maxCells&&this.recycling.fits(ready.bytes)){
            try{
              if(!this.admission){
                if(ready.value.hydro)admitHydroCohort(ready.value,[...this.loaded.values()],this.config);
                if(ready.value.engineering){
                  assertReadSetsCompatible(ready.value.engineering.readSet,[...this.loaded.values()].map(b=>b.engineering?.readSet||[]));
                  const revisions=new Map([...this.loaded.values()].flatMap(b=>(b.engineering?.regions||[]).map(r=>[r.regionKey,r.sourceRevision])));
                  if(ready.value.engineering.regions.some(r=>revisions.has(r.regionKey)&&revisions.get(r.regionKey)!==r.sourceRevision))throw new Error('ROAD_ENGINEERING_SOURCE_REVISION_CONFLICT');
                  const resident=[...this.loaded.values()].reduce((n,b)=>n+(b.roadSurface?roadSurfaceBytes(b.roadSurface):0),0);
                  if(!ready.value.hydro&&resident+roadSurfaceBytes(ready.value.roadSurface)>ROAD_SURFACE_LIMITS.residentBytes){
                    const protect=this.protectedKeys(),victim=[...this.loaded.keys()].find(k=>!protect.has(k));
                    if(victim&&this.scheduler.evictRetained(victim)){this.evict([victim]);return;}
                    throw new Error('ROAD_SURFACE_RESIDENCY_BUDGET');
                  }
                }
                this.currentCellWorkMs=0;
                this.admission=new CellAdmission(ready,this.view,(stage,ms)=>this.measureStage(stage,ms));
              }
              const complete=this.admission.advance(deadline);
              if(complete&&performance.now()<deadline){
                const started=performance.now(),bundle=ready.value;
                const existing=[...this.loaded.values()].map(v=>v.packet),next=[...existing,bundle.packet];
                const neighbors=scheme.getNeighbors(bundle.packet.id).map(id=>this.loaded.get(streamCellKey(id))?.packet).filter(Boolean);
                const seams=measureTerrainSeams([bundle.packet,...neighbors],this.player.player.frame,{allowSourceSnapshots:true});
                if(seams.mismatchedKeys||seams.maxGapMeters>.001||seams.maxNormalDelta>.001)throw new Error('STREAM_SEAM_MISMATCH');
                if(bundle.hydro)admitHydroCohort(bundle,[...this.loaded.values()],this.config);
                const walkable=bundle.streetIndex?new Map([[bundle.packet,bundle.streetIndex]]):undefined;
                this.player.physics.syncPackets(next,new Map([[bundle.packet,bundle.colliderIndex]]),walkable);
                this.loaded.set(ready.ticket.key,bundle);this.recycling.insert(ready.ticket.key,ready.bytes);
                this.scheduler.installed(ready.ticket);this.installed++;
                this.admission.finish();this.admission=null;
                if(!this.sliding){this.shown.add(ready.ticket.key);this.view.setVisibleCells([...this.loaded.values()].map(v=>v.packet.id));}
                this.metricsDirty=true;if(bundle.attributions?.length)this.pendingAttributions=bundle.attributions;
                this.peakCells=Math.max(this.peakCells,this.loaded.size);
                this.measureStage('commit',performance.now()-started);
                this.maxCellWorkMs=Math.max(this.maxCellWorkMs,this.currentCellWorkMs);
              }
            }catch(error){
              this.admission?.cancel();this.admission=null;
              this.scheduler.fail(ready.ticket,error.message,this.now,false);this.error=error.message;
            }
          }
        }
      }
      if(this.sliding){
        const displayPosition=(this.player.active?this.player.lastPose?.footEcef:null)??state.ecefPosition;
        const visible=this.windowSide>=3?this.plan.activeKeys:this.visibleWindow(displayPosition);
        this.presentationBlock=null;
        this.waiting=!(this.predictiveWideWindow?this.presentPredictiveWindow():this.present(visible,this.plan.activeKeys));
        if(this.waiting&&this.windowSide===5&&!this.predictiveWideWindow){
          if(!this.config.completeVisuals)this.presentAvailableWindow();
          else {
            const inner=this.nearbyDetailKeys();
            if(this.shown.size<25||[...inner].some(key=>!this.shown.has(key)))this.present(inner,inner);
          }
        }
        this.trimRecycled();
      }
      // Generation may not outrun the small byte-bounded CPU-ready/upload queue.
      for(let i=0;i<2&&this.pool.available>0&&this.active;i++){
        const imageReservation=(this.imageFlight||this.imageReady)?STREAM_LIMITS.reservedImageryBytes:0;
        if(this.scheduler.queuedBytes+this.scheduler.reservedBytes+imageReservation+STREAM_LIMITS.reservedCellBytes>STREAM_LIMITS.maxQueuedBytes)break;
        if(this.config.source==='mapbox'&&this.imageFlight&&this.httpCharged>=this.requestLimit)break;
        const job=this.nextTerrainJob();if(!job)break;this.dispatch(job);
      }
      if(this.active){
        this.prefetchSources();
        // Finish images for retained cells so they are usable on the return
        // trip. Terrain still gets first choice of every free worker slot.
        if(!this.admission&&!this.didGpuWork&&performance.now()<deadline)this.updateImagery();
      }
      if(this.now-this.lastReport>200){this.report();this.lastReport=this.now;}
    }catch(error){this.stop(error.message);}
  }
  report(){
    if(!this.loaded)return;
    if(this.metricsDirty){
      const values=this.sliding?[...this.shown].map(k=>this.loaded.get(k)):[...this.loaded.values()];
      this.onChanged(values.map(v=>v.packet),this.pendingAttributions);this.pendingAttributions=null;this.metricsDirty=false;
    }
    const summary={active:this.active,source:this.config?.source,epoch:this.epoch,settings:this.settings,
      mode:this.sliding?`sliding-${this.windowSide}x${this.windowSide}`:'metric-radius',shownKeys:[...(this.shown||[])],
      activeKeys:[...(this.plan?.activeKeys||[])],prefetchKeys:[...(this.plan?.prefetchKeys||[])],
      recycledKeys:[...this.loaded.keys()].filter(k=>!this.shown?.has(k)&&!this.plan?.wanted.some(i=>i.key===k)&&!this.pinned?.has(k)),
      reused:this.reused||0,windowSwitches:this.windowSwitches||0,waitingForWindow:this.waiting||false,
      presentationBlock:this.presentationBlock,
      maxSwitchMs:this.maxSwitchMs||0,residentPayloadBytes:this.recycling?.bytes||0,maxResidentPayloadBytes:this.recycling?.maxBytes||32*1048576,maxRecycled:12,
      trackedResidentKeys:this.seen?.size||0,bvhBuildCount:this.player.physics?.bvhBuildCount||0,
      mainThreadBvhBuildCount:this.player.physics?.mainThreadBvhBuildCount||0,
      preparedBvhAdoptions:this.player.physics?.preparedBvhAdoptions||0,
      admissionStage:this.admission?.stage||null,maxStageMs:this.maxStageMs||{},maxCellWorkMs:this.maxCellWorkMs||0,
      workerBuildMs:this.workerBuildMs||0,admissionWorkMs:this.admissionWorkMs||0,
      workerRegionMs:this.workerRegionMs||0,arrival:{...this.arrivalStats},
      sourcePrefetch:{...this.sourceStats,regions:this.sourceHorizon?.map(region=>region.key)??[],
        ready:[...(this.sourceReady??[])],pending:this.sourcePrefetchFlight?.key??null},
      imageryEnabled:this.config?.imagery===true,imageryInstalled:this.imageryInstalled||0,
      imageryCells:[...this.loaded.values()].filter(bundle=>bundle.texture).length,imageryError:this.imageryError||null,
      imageryPending:!!(this.imageFlight||this.imageReady),
      imageryReservationBytes:(this.imageFlight||this.imageReady)?STREAM_LIMITS.reservedImageryBytes:0,
      error:this.error,installed:this.installed||0,evicted:this.evicted||0,workerCompleted:this.workerCompleted||0,
      workers:this.pool?{created:this.pool.created,terminated:this.pool.terminated,available:this.pool.available}:null,
      renderedKeys:[...this.loaded.keys()],pinnedKeys:[...(this.pinned||[])],centerKey:this.plan?.centerKey,
      cells:this.loaded.size,peakCells:this.peakCells||this.loaded.size,maxCells:STREAM_LIMITS.maxCells,
      loadedBytes:[...this.loaded.values()].reduce((n,v)=>n+residentBytes(v),0),
      cacheBytes:this.cache?.bytes||0,cacheEntries:this.cache?.size||0,cacheHits:this.cache?.hits||0,diskHits:this.diskHits||0,preparedHits:this.preparedHits||0,
      sourceCacheBytes:this.sourceCacheBytes||0,httpCharged:this.httpCharged||0,httpActual:this.httpActual||0,httpLimit:this.requestLimit,
      maxCommitMs:this.maxCommitMs||0,peakQueuedBytes:this.peakQueuedBytes||0,
      scheduler:this.scheduler?.snapshot()||null};
    window.__ZERANA_STREAM_DEBUG__=summary;
    const hydroCells=[...this.loaded].filter(([,b])=>b.hydro).map(([key,b])=>({key,visible:this.shown?.has(key)||false,
      revision:b.hydro.revision,region:b.hydro.region,readSet:b.hydro.readSet,kinds:b.hydro.kinds,
      maxLoweringMeters:b.hydro.maxLoweringMeters,modifiedSamples:b.hydro.modifiedSamples,
      maxWaterAboveRawTerrainMeters:b.hydro.maxWaterAboveRawTerrainMeters,levelAuthority:b.hydro.levelAuthority,
      waterTriangles:b.water.triangleCount,waterLevelMin:b.water.minLevelMeters,waterLevelMax:b.water.maxLevelMeters,
      certificate:b.hydro.certificate,deferredStructures:b.hydro.deferredStructures,
      shoreWalls:b.hydro.shoreWalls,shoreContactGapMeters:b.hydro.shoreContactGapMeters,
      terrainSourceId:b.packet.sourceId,waterTerrainSourceId:b.water.terrainSourceId,
      colliderPrepared:!!b.collider,waterGeometryId:this.view.findCell(b.packet.id)?.waterSurface?.geometry.uuid||null}));
    const maxima=hydroCells.map(c=>c.certificate.maxTerrainAboveWaterMeters).filter(v=>v!==null);
    // Test/debug only: explicit calls inspect actual camera and player poses.
    // No new retained raw data, simulation behaviour or per-frame triangle work.
    window.__ZERANA_HYDRO_VIEW_PROBE__=()=>{
      const player=window.__ZERANA_PLAYER_DEBUG__;
      const surfaces=[...this.loaded].filter(([k,b])=>b.hydro&&this.shown?.has(k)).map(([,b])=>({anchor:b.packet.anchor,water:b.water}));
      return player?.available?{active:this.config?.hydro===true,
        foot:probeWaterView(player.state.ecefPosition,surfaces),eye:probeWaterView(player.cameraEcef,surfaces)}:null;
    };
    window.__ZERANA_HYDRO_DEBUG__={active:this.config?.hydro===true,version:HYDRO_VERSION,cells:hydroCells,
      maxTerrainAboveWaterMeters:maxima.length?Math.max(...maxima):null,
      maxWaterAboveRawTerrainMeters:hydroCells.some(c=>c.maxWaterAboveRawTerrainMeters!==null)?Math.max(...hydroCells.map(c=>c.maxWaterAboveRawTerrainMeters).filter(v=>v!==null)):null,
      maxWaterAboveConditionedTerrainMeters:hydroCells.some(c=>c.certificate.maxWaterAboveTerrainMeters!==null)?Math.max(...hydroCells.map(c=>c.certificate.maxWaterAboveTerrainMeters).filter(v=>v!==null)):null,
      toleranceMeters:.00001,depthAuthority:'preview-artificial-hydro-clearance',
      verticalReference:this.config?.hydro?'UNRESOLVED_DATUM_PREVIEW':null,
      modifiedSamples:hydroCells.reduce((n,c)=>n+c.modifiedSamples,0),
      error:this.error,httpActual:summary.httpActual,httpLimit:summary.httpLimit,
      sameTerrainAndCollider:true,waterCollider:false,renderLiftMeters:0};
    let hydroPanel=this.panel.querySelector('#hydro-status');
    if(this.config?.hydro&&!hydroPanel){hydroPanel=document.createElement('pre');hydroPanel.id='hydro-status';hydroPanel.className='footnote';hydroPanel.style.whiteSpace='pre-wrap';this.panel.append(hydroPanel);}
    if(hydroPanel){
      const visible=hydroCells.filter(c=>c.visible);
      hydroPanel.dataset.quaySegments=String(visible.reduce((sum,c)=>sum+c.shoreWalls,0));
      hydroPanel.dataset.shoreContactGapMeters=String(Math.max(0,...visible.map(c=>c.shoreContactGapMeters)));
      hydroPanel.dataset.shoreProjectionMeters=String(Math.max(0,...visible.map(c=>c.certificate.maxBankContactWidthMeters??0)));
    }
    if(hydroPanel){hydroPanel.hidden=!this.config?.hydro;const h=window.__ZERANA_HYDRO_DEBUG__;hydroPanel.textContent=`HYDRO · PREVIEW / DATUM NON RÉSOLU\nRégions : ${[...new Set(hydroCells.map(c=>c.region))].join(', ')}\nTypes : ${[...new Set(hydroCells.flatMap(c=>c.kinds))].join(', ')}\nClearance artificielle : 0,25 / 0,50 m\nRaccord extérieur : 4 m + 6 m de transition\nConflit max terrain/eau : ${h.maxTerrainAboveWaterMeters===null?'aucune eau':h.maxTerrainAboveWaterMeters.toFixed(6)+' m'}\nEau au-dessus du DEM brut (max) : ${h.maxWaterAboveRawTerrainMeters===null?'aucune eau':h.maxWaterAboveRawTerrainMeters.toFixed(3)+' m'}\nColonne eau/sol aménagé (max) : ${h.maxWaterAboveConditionedTerrainMeters===null?'aucune eau':h.maxWaterAboveConditionedTerrainMeters.toFixed(3)+' m'}\nÉchantillons abaissés : ${h.modifiedSamples}\nVersions : ${hydroCells.map(c=>c.revision.slice(0,12)).filter((v,i,a)=>a.indexOf(v)===i).join(', ')}\nReadsets complets : __ZERANA_HYDRO_DEBUG__\nStructures différées : ${Math.max(0,...hydroCells.map(c=>c.deferredStructures))}\nTerrain rendu et collider : même maillage`;}
    const engineered=[...this.loaded].filter(([,b])=>b.engineering);
    window.__ZERANA_REAL_ENGINEERING_DEBUG__={active:this.config?.engineering===true,
      version:'real-ground-engineering-v1',authority:'estimated-game-earthwork',qualifiedForDriving:false,boundaryMode:'fixed-raw-collar',
      cells:engineered.map(([key,b])=>({key,sourceId:b.packet.sourceId,visible:this.shown?.has(key)||false,
        maxDeltaMeters:b.engineering.maxDeltaMeters,modifiedSamples:b.engineering.modifiedSamples,
        triangleCount:b.roadSurface.triangleCount,readSet:b.engineering.readSet,regions:b.engineering.regions})),
      maxDeltaMeters:Math.max(0,...engineered.map(([,b])=>b.engineering.maxDeltaMeters)),
      modifiedSamples:engineered.reduce((n,[,b])=>n+b.engineering.modifiedSamples,0),
      mainThreadBvhBuildCount:summary.mainThreadBvhBuildCount,preparedBvhAdoptions:summary.preparedBvhAdoptions,
      error:summary.error,httpActual:summary.httpActual,httpLimit:summary.httpLimit};
    const rows=[['Visibles / recyclées',`${summary.shownKeys.length} / ${summary.recycledKeys.length}`],['Réactivées sans génération',summary.reused],['Cellules résidentes',`${summary.cells} / ${summary.maxCells}`],['Nouvelles / libérées',`${summary.installed} / ${summary.evicted}`],
      ['Cache mémoire',`${(summary.cacheBytes/1048576).toFixed(2)} Mio`],['Cache disque : hits',summary.diskHits],
      ['Requêtes Mapbox',`${summary.httpActual} / ${summary.httpLimit}`],['Étape d’intégration max.',`${summary.maxCommitMs.toFixed(1)} ms`],
      ['Génération cumulée',`${Math.round(summary.workerBuildMs)} ms`],['Intégration cumulée',`${Math.round(summary.admissionWorkMs)} ms`]];
    if(document.getElementById('diagnostics')?.open||!this.$('stream-metrics').firstChild){
      this.$('stream-metrics').replaceChildren(...rows.flatMap(([key,value])=>{const a=document.createElement('dt'),b=document.createElement('dd');a.textContent=key;b.textContent=String(value);return[a,b];}));
    }
    const blocked=this.active?this.waiting&&this.plan?.activeKeys&&this.scheduler.terminalFailure(this.plan.activeKeys):this.error;
    const canContinue=this.canContinueMapbox(summary.scheduler?.errors??[]);
    if(this.continueButton)this.continueButton.hidden=!canContinue;
    const notice=blocked==='STREAM_HTTP_BUDGET'&&!canContinue?'Le chargement des nouvelles cellules est bloqué par le budget Mapbox.':streamNotice(blocked);
    if(notice!==this.lastNotice){this.lastNotice=notice;this.onNotice?.(notice);}
    if(this.active&&this.sliding&&!summary.scheduler?.errors.length){
      if(!this.waiting)this.message(`Fenêtre ${this.windowSide}×${this.windowSide} prête. Les cellules quittées restent en recyclage.`);
      else if(this.windowSide===5)this.message(`${this.shown.size}/25 cellules affichées. Chargement des cellules voisines en cours.`);
      else this.message('Préparation de la fenêtre suivante.');
    }
    if(this.active&&summary.scheduler?.errors.length)this.message(`Chargements en erreur : ${summary.scheduler.errors.join(', ')}. Le sol valide est conservé.`);
  }
  dispose(){this.stop();this.disposed=true;this.disposeImageryPool();this.imageFlight=null;this.loaded.clear();this.seen?.clear();this.events.abort();this.view.onBeforeFrame=null;this.player.beforeRespawn=null;this.panel.remove();window.__ZERANA_STREAM_DEBUG__={disposed:true};window.__ZERANA_REAL_ENGINEERING_DEBUG__={disposed:true};window.__ZERANA_HYDRO_DEBUG__={disposed:true};delete window.__ZERANA_HYDRO_VIEW_PROBE__;}
}
