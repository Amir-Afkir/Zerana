import { admitHydroCohort } from '../hydro/cohort.mjs';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { StreamWorkerPool } from './worker-pool.mjs';
import { validatePacket } from './packet.mjs';
import { streamCellKey } from '../../src/streaming/selection.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { assertReadSetsCompatible } from '../../src/generation/roads/snapshot-readset.ts';
const frame=()=>new Promise(requestAnimationFrame);
const check=signal=>{if(signal.aborted)throw new DOMException('Cancelled','AbortError');};
async function adoptCollider(snapshot,positions,indices,signal){
  const iterator=TriangleIndex.adopt(snapshot,positions,indices);let step;
  do{check(signal);const deadline=performance.now()+3;do{step=iterator.next();}while(!step.done&&performance.now()<deadline);if(!step.done)await frame();}while(!step.done);
  return step.value;
}
/** Provider-independent published terrain uses the same worker as live streaming. */
export async function preparePublishedTerrainPatch(ids,config,signal,persistent){
  if(!ids.length||ids.length>9||config.source!=='synthetic')throw new Error('PREPARED_TERRAIN_PATCH_CONTRACT');
  const pool=new StreamWorkerPool(Math.max(1,Math.min(2,(navigator.hardwareConcurrency||2)-2)));
  const bundles=new Array(ids.length),prepared=new Map();
  let next=0,preparedHits=0;
  const worker=async()=>{
    while(next<ids.length){
      check(signal);
      const i=next++,id=ids[i],job={...config,id,persistent,layer:'terrain'};
      const result=await pool.run({key:streamCellKey(id),revision:-i-1},job,signal);
      const bundle=validatePacket(result.bundle,job);
      bundle.colliderIndex=await adoptCollider(bundle.collider,bundle.packet.positions,bundle.packet.indices,signal);
      prepared.set(bundle.packet,bundle.colliderIndex);
      bundles[i]=bundle;
      if(result.preparedHit)preparedHits++;
    }
  };
  try{
    await Promise.all(Array.from({length:pool.available},worker));
    check(signal);
    return {pool,bundles,prepared,preparedHits};
  }catch(error){pool.dispose();throw error;}
}
/** Prepare the new world's immutable CPU bundle BEFORE replacing the old world.
 * The same worker is handed to streaming, keeping the recipe/DEM/MVT cache hot.
 * The initial calls count against the first activation's shared 256-call quota.
 */
export async function prepareRealPatch(ids,position,config,signal,onProgress,onRelief,{recoverHydro=false,httpUsed=0,httpLimit=256}={}){
  if(!ids.length||ids.length>9||config.source!=='mapbox'||config.allowPreview!==true)throw new Error('ROAD_ENGINEERING_PATCH_CONTRACT');
  const centre=streamCellKey(new MercatorCellScheme().getCellAt(position,config.level));
  ids=[...ids].sort((a,b)=>Number(streamCellKey(b)===centre)-Number(streamCellKey(a)===centre));
  const pool=new StreamWorkerPool(1);
  let used=httpUsed,serial=0;
  async function prepare(settings){
    const bundles=[],prepared=new Map(),walkable=new Map();
    const controller=new AbortController(),passSignal=AbortSignal.any([signal,controller.signal]);
    let sourceCacheBytes=0,probeHeight=null;
    async function fetchCell(i){
      check(passSignal);const grant=Math.min(128,httpLimit-used);
      const job={...settings,id:ids[i],persistent:false,layer:'terrain',httpGrant:grant,
        probe:position,earlyRelief:i===0&&!!onRelief};
      // Probe only the cell containing the spawn: other contexts need not contain it.
      // The containing cell is explicitly sorted first.
      if(i!==0)delete job.probe;
      const result=await pool.run({key:streamCellKey(ids[i]),revision:--serial},job,passSignal,onRelief).catch(error=>{
        const {attempts}=error;
        used+=Number.isSafeInteger(attempts)&&attempts>=0&&attempts<=grant?attempts:grant;
        throw error;
      });
      if(!Number.isSafeInteger(result.attempts)||result.attempts<0||result.attempts>grant)throw new Error('ROAD_ENGINEERING_HTTP_ACCOUNT');
      used+=result.attempts;sourceCacheBytes=result.sourceCacheBytes;
      return validatePacket(result.bundle,job);
    }
    let pending=fetchCell(0);
    try {
      for(let i=0;i<ids.length;i++){
        const b=await pending;
        pending=null;
        if(settings.hydro)admitHydroCohort(b,bundles,settings);
        if(settings.engineering)assertReadSetsCompatible(b.engineering.readSet,bundles.map(v=>v.engineering.readSet));
        if(i===0){if(!Number.isFinite(b.probeHeight))throw new Error('ROAD_ENGINEERING_SPAWN_HEIGHT');probeHeight=b.probeHeight;}
        if(i+1<ids.length){
          // Keep the sole provider worker busy while BVH buffers are adopted.
          // Its request count has already settled before the next reservation.
          pending=fetchCell(i+1);
          pending.catch(()=>{});
        }
        b.colliderIndex=await adoptCollider(b.collider,b.packet.positions,b.packet.indices,passSignal);
        prepared.set(b.packet,b.colliderIndex);
        if(b.streetCollider){
          b.streetIndex=await adoptCollider(b.streetCollider,b.roadSurface.positions,b.roadSurface.walkableIndices,passSignal);
          walkable.set(b.packet,b.streetIndex);
        }
        bundles.push(b);
        onProgress?.(i+1,ids.length,settings.hydro);await frame();
      }
    }catch(error){
      controller.abort();
      await pending?.catch(()=>{});
      throw error;
    }
    check(signal);return {pool,bundles,prepared,walkable,probeHeight,httpActual:used,httpLimit,sourceCacheBytes,config:settings};
  }
  try{
    try{return await prepare(config);}
    catch(error){
      check(signal);
      if(!recoverHydro||!config.hydro||error.message!=='HYDRO_CLEARANCE_LIMIT')throw error;
      // Restart the whole patch in the same worker, reusing its DEM bytes and HTTP quota.
      onProgress?.(0,ids.length,false);
      return await prepare({...config,hydro:false,hydroFallback:error.message});
    }
  }catch(error){pool.dispose();throw error;}
}
