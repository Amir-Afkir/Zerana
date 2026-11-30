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
    let sourceCacheBytes=0,probeHeight=null;
    for(let i=0;i<ids.length;i++){
      check(signal);const grant=Math.min(128,httpLimit-used);
      const job={...settings,id:ids[i],persistent:false,layer:'terrain',httpGrant:grant,
        probe:position,earlyRelief:i===0&&!!onRelief};
      // Probe only the cell containing the spawn: other contexts need not contain it.
      // The containing cell is explicitly sorted first.
      if(i!==0)delete job.probe;
      const result=await pool.run({key:streamCellKey(ids[i]),revision:--serial},job,signal,onRelief).catch(error=>{
        const {attempts}=error;
        used+=Number.isSafeInteger(attempts)&&attempts>=0&&attempts<=grant?attempts:grant;
        throw error;
      });
      if(!Number.isSafeInteger(result.attempts)||result.attempts<0||result.attempts>grant)throw new Error('ROAD_ENGINEERING_HTTP_ACCOUNT');
      used+=result.attempts;sourceCacheBytes=result.sourceCacheBytes;
      const b=validatePacket(result.bundle,job);
      if(settings.hydro)admitHydroCohort(b,bundles,settings);
      if(settings.engineering)assertReadSetsCompatible(b.engineering.readSet,bundles.map(v=>v.engineering.readSet));
      b.colliderIndex=await adoptCollider(b.collider,b.packet.positions,b.packet.indices,signal);
      prepared.set(b.packet,b.colliderIndex);
      if(b.streetCollider){
        b.streetIndex=await adoptCollider(b.streetCollider,b.roadSurface.positions,b.roadSurface.walkableIndices,signal);
        walkable.set(b.packet,b.streetIndex);
      }
      bundles.push(b);
      if(i===0){if(!Number.isFinite(b.probeHeight))throw new Error('ROAD_ENGINEERING_SPAWN_HEIGHT');probeHeight=b.probeHeight;}
      onProgress?.(i+1,ids.length,settings.hydro);await frame();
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
