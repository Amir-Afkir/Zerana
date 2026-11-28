import { HydroSource } from '../hydro/source.mjs';
import { RealRoadSource } from '../roads/real-road-source.mjs';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { COLLISION } from '../../src/physics/terrain-physics.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { syntheticElevation } from '../../src/generation/terrain/synthetic-elevation.ts';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';
import { loadMapboxPatch } from '../providers/mapbox-raster.mjs';
import { IndexedPacketCache } from './indexed-cache.mjs';
import { packetBytes, validatePacket, transferBuffers } from './packet.mjs';
import { STREAM_LIMITS } from '../../src/streaming/selection.ts';
import { buildingPacketBytes, fitBuildingPacket } from '../../src/generation/buildings/model.ts';

const byteCache = new WeightedLru(16 * 1024 * 1024,128);
let current = null, disk = null, realRoads = null, hydroSource = null;
function prepareColliders(bundle) {
  bundle.collider=new TriangleIndex(bundle.packet.positions,bundle.packet.indices).snapshot();
  const road=bundle.roadSurface;
  if(road?.walkableIndices?.length){
    if(road.walkableIndices.length>COLLISION.maxWalkableTrianglesPerCell*3)throw new Error('ROAD_STREET_COLLISION_BUDGET');
    try{bundle.streetCollider=new TriangleIndex(road.positions,road.walkableIndices).snapshot();}
    catch{throw new Error('ROAD_STREET_COLLIDER_INVALID');}
  }
}
async function prepareHydroBundle(job,signal,onHttpAttempt){
  const bundle=await hydroSource.build(job,signal,onHttpAttempt);
  prepareColliders(bundle);
  if(bundle.landCover&&packetBytes(bundle)>STREAM_LIMITS.reservedCellBytes)bundle.landCover=null;
  if(bundle.dressing&&packetBytes(bundle)>STREAM_LIMITS.reservedCellBytes)bundle.dressing=null;
  if(bundle.buildings){
    const remaining=STREAM_LIMITS.reservedCellBytes-packetBytes(bundle);
    if(remaining<0)bundle.buildings=fitBuildingPacket(bundle.buildings,buildingPacketBytes(bundle.buildings)+remaining);
  }
  return bundle;
}
self.onmessage = async ({data}) => {
  if(data.kind==='cancel') { if(current?.revision===data.revision) current.controller.abort(); return; }
  if(data.kind!=='build' || current) return;
  const {ticket,job}=data,controller=new AbortController();
  current={revision:ticket.revision,controller};let attempts=0;
  const started=performance.now();
  try {
    if(!['synthetic','mapbox'].includes(job.source) || !['flat','waves','district','engineering','engineering-raw'].includes(job.profile) ||
      ![16,32].includes(job.subdivisions)) throw new Error('INVALID_STREAM_JOB');
    if(job.source==='mapbox' && (!Number.isSafeInteger(job.httpGrant) || job.httpGrant<0 || job.httpGrant>256))
      throw new Error('STREAM_HTTP_BUDGET');
    if (job.layer === 'imagery') {
      if (job.source !== 'mapbox' || job.imagery !== true) throw new Error('INVALID_STREAM_JOB');
      const result = await loadMapboxPatch({cells:[job.id],subdivisions:job.subdivisions,token:job.token,
        allowPreview:job.allowPreview,signal:controller.signal,byteCache,layers:'imagery',
        onHttpAttempt:()=>{if(attempts>=job.httpGrant)throw new Error('STREAM_HTTP_BUDGET');attempts++;}});
      const texture = result.textures.get(`${job.id.level}/${job.id.x}/${job.id.y}`);
      if (controller.signal.aborted) throw new DOMException('Cancelled','AbortError');
      self.postMessage({kind:'result',ticket,texture,attributions:result.attributions,evidence:result.evidence,
        attempts,sourceCacheBytes:byteCache.bytes},[texture.rgba.buffer]);
      return;
    }
    if (job.hydro === true) {
      hydroSource ||= new HydroSource(byteCache,{regionalBase:import.meta.env.ZERANA_DEMO_REGIONAL_URL});
      const onHttpAttempt=()=>{
        if(attempts>=job.httpGrant)throw new Error('STREAM_HTTP_BUDGET');attempts++;
      };
      let bundle=await prepareHydroBundle(job,controller.signal,onHttpAttempt);
      if(job.streetDetails&&packetBytes(bundle)>STREAM_LIMITS.reservedCellBytes){
        // Simplify dense streets around the bridge before admitting the paired mesh and colliders.
        bundle=await prepareHydroBundle({...job,streetDetails:false},controller.signal,onHttpAttempt);
      }
      validatePacket(bundle,job);
      if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');
      self.postMessage({kind:'result',ticket,bundle,attempts,cacheHit:false,
        generationMs:performance.now()-started,sourceCacheBytes:hydroSource.accountedBytes},transferBuffers(bundle));
      return;
    }
    if (job.engineering === true && job.source === 'mapbox') {
      realRoads ||= new RealRoadSource(byteCache);
      const bundle = await realRoads.build(job,controller.signal,()=>{
        if(attempts>=job.httpGrant)throw new Error('STREAM_HTTP_BUDGET');attempts++;
      });
      prepareColliders(bundle);
      validatePacket(bundle,job);
      if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');
      self.postMessage({kind:'result',ticket,bundle,attempts,cacheHit:false,
        generationMs:performance.now()-started,sourceCacheBytes:realRoads.accountedBytes},transferBuffers(bundle));
      return;
    }
    disk ||= new IndexedPacketCache(job.persistent===true);
    let bundle=await disk.get(job),cacheHit=!!bundle;
    if(!bundle) {
      const result=job.source==='mapbox' ? await loadMapboxPatch({cells:[job.id],subdivisions:job.subdivisions,
        token:job.token,allowPreview:job.allowPreview,signal:controller.signal,byteCache,layers:'terrain',
        onHttpAttempt:()=>{if(attempts>=job.httpGrant)throw new Error('STREAM_HTTP_BUDGET');attempts++;}}) : null;
      const source=result?.source||syntheticElevation(job.profile);
      const sampler=new TerrainSampler(source,undefined,{allowUnresolvedDatumPreview:job.allowPreview===true});
      const packet=buildTerrainCell(job.id,sampler,job.subdivisions);sampler.clear();
      bundle={packet,texture:null,
        evidence:result?.evidence||[],attributions:result?.attributions||[],snapshotId:result?.snapshotId||source.id};
      bundle.collider = new TriangleIndex(packet.positions,packet.indices).snapshot();
      validatePacket(bundle,job);
      if(!controller.signal.aborted) await disk.put(job,bundle);
    }
    if(controller.signal.aborted) throw new DOMException('Cancelled','AbortError');
    validatePacket(bundle,job);
    if (!bundle.collider) throw new Error('INVALID_PREPARED_COLLIDER');
    self.postMessage({kind:'result',ticket,bundle,attempts,cacheHit,
      generationMs:performance.now()-started,sourceCacheBytes:byteCache.bytes},transferBuffers(bundle));
  } catch(error) {
    // Whitelisted diagnostics only: no URL, token or provider response text.
    const message=String(error?.message||'');
    const code=error?.name==='AbortError'?'ABORTED':message.includes('401')||message.includes('403')?'PROVIDER_AUTH':
      message.includes('STREAM_HTTP_BUDGET')?'STREAM_HTTP_BUDGET':message.includes('TIMEOUT')?'PROVIDER_TIMEOUT':
      message.includes('429')?'PROVIDER_RATE_LIMIT':message.includes('nodata')?'PROVIDER_NODATA':
      message.includes('404')?'PROVIDER_NOT_FOUND':/^(ROAD|HYDRO|WATER|ENV|DRESSING|STREAM|INVALID_STREAM)_[A-Z_]+$/.test(message)?message:'STREAM_GENERATION_ERROR';
    self.postMessage({kind:'error',ticket,code,attempts});
  } finally {current=null;}
};
