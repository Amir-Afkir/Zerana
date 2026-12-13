import { HydroSource } from '../hydro/source.mjs';
import { buildReliefPreview, reliefTransfer } from '../hydro/relief-preview.mjs';
import { buildSceneryPreview, buildSkyline, sceneryTransfer } from '../hydro/scenery-preview.mjs';
import { RealRoadSource } from '../roads/real-road-source.mjs';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { COLLISION } from '../../src/physics/terrain-physics.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { syntheticElevation } from '../../src/generation/terrain/synthetic-elevation.ts';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';
import { loadMapboxPatch } from '../providers/mapbox-raster.mjs';
import { IndexedPacketCache } from './indexed-cache.mjs';
import { PreparedTileSource } from './prepared-tile.mjs';
import { packetBytes, validatePacket, transferBuffers } from './packet.mjs';
import { STREAM_LIMITS } from '../../src/streaming/selection.ts';
import { buildingPacketBytes, fitBuildingPacket } from '../../src/generation/buildings/model.ts';

const byteCache = new WeightedLru(16 * 1024 * 1024,128);
const imageryBytes = new WeightedLru(4 * 1024 * 1024,32);
let current = null, disk = null, realRoads = null, hydroSource = null;
let preparedSource;
let imageryToken=null;
let reliefToken=null;
const publishedRelief=new Set();
const publishedScenery=new Map();
const SCENERY_IDLE_MS=72;
const SCENERY_YIELD_MS=20;
const REMEMBERED_SCENERY_SECTORS=48;
const SCENERY_COOLDOWN_JOBS=3;
let sceneryJob=0,sceneryTask=null,sceneryTimer=null;
function prepareColliders(bundle) {
  bundle.collider??=TriangleIndex.prepare(bundle.packet.positions,bundle.packet.indices);
  const road=bundle.roadSurface;
  if(road?.walkableIndices?.length){
    if(road.walkableIndices.length>COLLISION.maxWalkableTrianglesPerCell*3)throw new Error('ROAD_STREET_COLLISION_BUDGET');
    try{bundle.streetCollider=TriangleIndex.prepare(road.positions,road.walkableIndices);}
    catch{throw new Error('ROAD_STREET_COLLIDER_INVALID');}
  }
}
function fitHydroBundle(bundle){
  prepareColliders(bundle);
  if(bundle.landCover){
    let excess=packetBytes(bundle)-STREAM_LIMITS.reservedCellBytes;
    if(excess>0&&bundle.landCover.parkingPaint){
      const {parkingPaint,...landCover}=bundle.landCover;
      bundle.landCover=landCover;
      excess-=parkingPaint.byteLength;
    }
    if(excess>0)bundle.landCover=null;
  }
  if(bundle.dressing&&packetBytes(bundle)>STREAM_LIMITS.reservedCellBytes)bundle.dressing=null;
  if(bundle.buildings){
    const remaining=STREAM_LIMITS.reservedCellBytes-packetBytes(bundle);
    if(remaining<0)bundle.buildings=fitBuildingPacket(bundle.buildings,buildingPacketBytes(bundle.buildings)+remaining);
  }
  return bundle;
}
function reliefPublisher(job,ticket,signal) {
  if(job.source!=='mapbox'||!job.reliefPreview)return;
  if(reliefToken!==job.token){reliefToken=job.token;publishedRelief.clear();publishedScenery.clear();sceneryJob=0;sceneryTask=null;}
  let sentPartial=false;
  return ({source,evidence,attributions,key=source?.id,partial=false})=>{
    if(signal.aborted||!key||publishedRelief.has(key)||(partial&&sentPartial))return;
    try{
      const tiles=buildReliefPreview(source,evidence);
      if(!tiles.length)return;
      self.postMessage({kind:'relief',ticket,tiles,attributions},reliefTransfer(tiles));
      if(partial)sentPartial=true;
      else{
        publishedRelief.add(key);
        if(publishedRelief.size>4)publishedRelief.delete(publishedRelief.values().next().value);
      }
    }catch{/* Distant visual relief is optional. Keep building the playable terrain. */}
  };
}
function scheduleScenery(delay=SCENERY_IDLE_MS){
  if(sceneryTask&&sceneryTimer===null&&!current?.terrain)sceneryTimer=setTimeout(publishScenerySlice,delay);
}
function publishScenerySlice(){
  sceneryTimer=null;
  const task=sceneryTask;
  if(!task||current?.terrain)return;
  let packets=[],completed;
  let done=true;
  try{
    if(task.context===undefined)task.context=hydroSource.sceneryContext(task.job);
    const context=task.context;
    if(context){
      const {source,profile,bridges,sectors,landscape}=context;
      while(task.index<sectors.length){
        const {key,revision,elevation,tile}=sectors[task.index++];
        const previous=publishedScenery.get(key);
        if(previous?.revision===revision&&(!task.resident||task.cycle-previous.cycle<SCENERY_COOLDOWN_JOBS))continue;
        if(task.resident?.has(key)&&(!previous||previous.revision===revision))continue;
        const decoded=tile();
        if(!decoded)continue;
        done=task.index===sectors.length;
        try{
          task.bridgeProfiles??=bridges();
          if(!task.parentRelief.has(elevation.tile))task.parentRelief.set(elevation.tile,buildReliefPreview(source,[elevation]));
          packets=buildSceneryPreview({tiles:[decoded],source,revision,profile,landscape,bridgeProfiles:task.bridgeProfiles,
            relief:task.parentRelief.get(elevation.tile)});
        }catch{/* The base relief stays visible if this sector cannot be built. */}
        completed={key,revision};
        break;
      }
    }
  }catch{/* Borrowed optional data may have been evicted independently. */}
  try{
    if(packets.length||done)self.postMessage({kind:'scenery',ticket:task.ticket,tiles:[],scenery:packets,
      attributions:task.context?.attributions||[],sceneryDone:done},sceneryTransfer(packets));
    if(completed){
      const {key,revision}=completed;
      publishedScenery.delete(key);publishedScenery.set(key,{revision,cycle:task.cycle});
      if(publishedScenery.size>REMEMBERED_SCENERY_SECTORS)publishedScenery.delete(publishedScenery.keys().next().value);
    }
  }catch{/* The playable result was already delivered and owns its own buffers. */}
  if(done)sceneryTask=null;
  else scheduleScenery(SCENERY_YIELD_MS);
}
function failureCode(error,fallback) {
  // Worker errors reach the UI. Forward known codes only, never a URL, token or response body.
  if(error?.name==='AbortError')return 'ABORTED';
  const message=String(error?.message||'');
  const http=/^(PROVIDER_[A-Z_]+) \(HTTP ([1-5]\d{2})\)$/.exec(message);
  if(http){
    switch(http[2]){
      case '401':case '403':return 'PROVIDER_AUTH';
      case '404':return 'PROVIDER_NOT_FOUND';
      case '429':return 'PROVIDER_RATE_LIMIT';
      default:return http[1];
    }
  }
  if(message==='ROAD_TIMEOUT')return 'PROVIDER_TIMEOUT';
  if(/^Missing raster coverage(?:: \d+\/\d+\/\d+| for elevation bounds)$/.test(message))return 'RASTER_COVERAGE_MISSING';
  if(/^(Elevation nodata in (active interpolation|bounds) footprint|Imagery nodata)$/.test(message))return 'PROVIDER_NODATA';
  if(message.length<=80&&/^(ROAD|BRIDGE|HYDRO|WATER|ENV|DRESSING|BUILDING|LAND_COVER|STREAM|PROVIDER|RASTER|ELEVATION|INVALID_STREAM|INVALID_PREPARED)_[A-Z_]+$/.test(message))return message;
  return fallback;
}
self.onmessage = async ({data}) => {
  if(data.kind==='cancel') { if(current?.revision===data.revision) current.controller.abort(); return; }
  if(data.kind!=='build' || current) return;
  const {ticket,job}=data,controller=new AbortController();
  const terrain=job.layer!=='imagery';
  if(terrain){clearTimeout(sceneryTimer);sceneryTimer=null;}
  current={revision:ticket.revision,controller,terrain};let attempts=0,regionMs=0,fallback='STREAM_JOB_ERROR';
  const started=performance.now();
  const onHttpAttempt=()=>{
    if(attempts>=job.httpGrant)throw new Error('STREAM_HTTP_BUDGET');
    attempts++;
  };
  const publishBundle=(bundle,cacheHit,sourceCacheBytes,sceneryPending=false,preparedHit=false)=>{
    fallback='STREAM_PACKET_PREPARATION_ERROR';
    validatePacket(bundle,job);
    if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');
    if(!bundle.collider)throw new Error('INVALID_PREPARED_COLLIDER');
    fallback='STREAM_RESULT_TRANSFER_ERROR';
    self.postMessage({kind:'result',ticket,bundle,attempts,cacheHit,preparedHit,...(sceneryPending?{sceneryPending:true}:{}),
      generationMs:performance.now()-started,regionMs,sourceCacheBytes:sourceCacheBytes+imageryBytes.bytes},transferBuffers(bundle));
  };
  try {
    if(!['synthetic','mapbox'].includes(job.source) || !['flat','waves','district','engineering','engineering-raw'].includes(job.profile) ||
      ![16,32].includes(job.subdivisions)) throw new Error('INVALID_STREAM_JOB');
    if(job.source==='mapbox' && (!Number.isSafeInteger(job.httpGrant) || job.httpGrant<0 || job.httpGrant>256))
      throw new Error('STREAM_HTTP_BUDGET');
    if(job.layer==='source-prefetch'){
      fallback='STREAM_SOURCE_PREFETCH_ERROR';
      hydroSource ||= new HydroSource(byteCache,{regionalBase:import.meta.env?.ZERANA_DEMO_REGIONAL_URL});
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(900)]);
      await hydroSource.warmSources(job,signal,onHttpAttempt);
      if(signal.aborted)throw new DOMException('Cancelled','AbortError');
      self.postMessage({kind:'result',ticket,attempts,sourceCacheBytes:hydroSource.accountedBytes+imageryBytes.bytes});
      return;
    }
    if (job.layer === 'imagery') {
      if (job.source !== 'mapbox' || job.imagery !== true) throw new Error('INVALID_STREAM_JOB');
      if(imageryToken!==job.token){imageryBytes.clear();imageryToken=job.token;}
      fallback='STREAM_IMAGERY_LOAD_ERROR';
      const result = await loadMapboxPatch({cells:[job.id],subdivisions:job.subdivisions,token:job.token,
        allowPreview:job.allowPreview,signal:controller.signal,byteCache:imageryBytes,layers:'imagery',
        onHttpAttempt});
      const texture = result.textures.get(`${job.id.level}/${job.id.x}/${job.id.y}`);
      if (controller.signal.aborted) throw new DOMException('Cancelled','AbortError');
      fallback='STREAM_RESULT_TRANSFER_ERROR';
      self.postMessage({kind:'result',ticket,texture,attributions:result.attributions,evidence:result.evidence,
        attempts,sourceCacheBytes:(hydroSource?.accountedBytes??realRoads?.accountedBytes??byteCache.bytes)+imageryBytes.bytes},[texture.rgba.buffer]);
      return;
    }
    const onRelief=reliefPublisher(job,ticket,controller.signal);
    if (job.hydro === true) {
      fallback='STREAM_HYDRO_BUILD_ERROR';
      hydroSource ||= new HydroSource(byteCache,{regionalBase:import.meta.env?.ZERANA_DEMO_REGIONAL_URL});
      let bundle=await hydroSource.build(job,controller.signal,onHttpAttempt,onRelief,(original,simplify)=>{
        const fitted=fitHydroBundle({...original});
        if(!simplify||packetBytes(fitted)<=STREAM_LIMITS.reservedCellBytes)return fitted;
        return fitHydroBundle({...simplify(),collider:fitted.collider});
      },ms=>{regionMs+=ms;});
      if(job.streetDetails&&!job.visuals&&packetBytes(bundle)>STREAM_LIMITS.reservedCellBytes){
        bundle=await hydroSource.build({...job,streetDetails:false},controller.signal,onHttpAttempt,undefined,fitHydroBundle,ms=>{regionMs+=ms;});
      }
      const skylinePending=job.earlyRelief&&job.probe&&job.completeVisuals&&job.sceneryPreview&&!!onRelief;
      const sceneryPending=job.reliefPreview===true&&job.visuals===true&&job.sceneryPreview!==false&&ticket.revision>0;
      // The main thread can adopt the colliders while this worker prepares
      // the horizon. A failed preview must still release its pool slot.
      publishBundle(bundle,false,hydroSource.accountedBytes,skylinePending||sceneryPending);
      if(skylinePending){
        let scenery=[],attributions=[];
        try{
          // Full sectors use the unpruned mosaic. The gameplay packet may
          // have dropped neighbouring buildings to fit the byte budget.
          const context=hydroSource.sceneryContext(job,{buildingsOnly:true});
          if(context){
            const {source,profile,sectors}=context;
            const tiles=sectors.map(s=>s.tile()).filter(Boolean);
            const relief=buildReliefPreview(source,sectors.map(s=>s.elevation));
            scenery=buildSkyline({tiles,relief,source,profile,revision:bundle.snapshotId,position:job.probe});
            attributions=context.attributions;
          }
        }catch{/* The playable terrain remains usable after a cache miss. */}
        self.postMessage({kind:'scenery',ticket,tiles:[],scenery,attributions,sceneryDone:!sceneryPending},sceneryTransfer(scenery));
      }
      if(sceneryPending)sceneryTask={job,ticket,cycle:++sceneryJob,index:0,parentRelief:new Map(),
        resident:Array.isArray(job.sceneryResident)?new Set(job.sceneryResident):null};
      return;
    }
    if (job.engineering === true && job.source === 'mapbox') {
      fallback='STREAM_ROAD_BUILD_ERROR';
      realRoads ||= new RealRoadSource(byteCache);
      const bundle = await realRoads.build(job,controller.signal,()=>{
        if(attempts>=job.httpGrant)throw new Error('STREAM_HTTP_BUDGET');attempts++;
      });
      prepareColliders(bundle);
      publishBundle(bundle,false,realRoads.accountedBytes);
      return;
    }
    fallback='STREAM_TERRAIN_BUILD_ERROR';
    disk ||= new IndexedPacketCache(job.persistent===true);
    let bundle=await disk.get(job),cacheHit=!!bundle,preparedHit=false;
    if(!bundle&&job.source==='synthetic'){
      if(!preparedSource)try{
        preparedSource=new PreparedTileSource({base:import.meta.env?.ZERANA_DEMO_PREPARED_TILES_URL,
          revision:import.meta.env?.ZERANA_DEMO_PREPARED_TILES_REVISION});
      }catch{preparedSource=new PreparedTileSource();}
      bundle=await preparedSource.load(job,controller.signal);
      preparedHit=!!bundle;
    }
    if(!bundle) {
      if(job.source==='mapbox')fallback='STREAM_RASTER_LOAD_ERROR';
      const result=job.source==='mapbox' ? await loadMapboxPatch({cells:[job.id],subdivisions:job.subdivisions,
        token:job.token,allowPreview:job.allowPreview,signal:controller.signal,byteCache,layers:'terrain',
        onFirstRelief:job.earlyRelief&&onRelief?preview=>onRelief({...preview,partial:true}):undefined,
        onHttpAttempt:()=>{if(attempts>=job.httpGrant)throw new Error('STREAM_HTTP_BUDGET');attempts++;}}) : null;
      if(result)onRelief?.(result);
      fallback='STREAM_TERRAIN_BUILD_ERROR';
      const source=result?.source||syntheticElevation(job.profile);
      const sampler=new TerrainSampler(source,undefined,{allowUnresolvedDatumPreview:job.allowPreview===true});
      const packet=buildTerrainCell(job.id,sampler,job.subdivisions);sampler.clear();
      bundle={packet,texture:null,
        ...(job.probe?{probeHeight:Number(source.heightAt(job.probe))}:{}),
        evidence:result?.evidence||[],attributions:result?.attributions||[],snapshotId:result?.snapshotId||source.id};
      bundle.collider = TriangleIndex.prepare(packet.positions,packet.indices);
      validatePacket(bundle,job);
      if(!controller.signal.aborted) await disk.put(job,bundle);
    }
    publishBundle(bundle,cacheHit,byteCache.bytes,false,preparedHit);
  } catch(error) {
    self.postMessage({kind:'error',ticket,code:failureCode(error,fallback),attempts});
  } finally {current=null;scheduleScenery();}
};
