import { BUILDING_LIMITS } from './model.js';
import type { BuildingKind, BuildingUse, GroundFloorUse } from './model.js';
import { ENTRY_RISER_METERS } from './storeys.js';

type EntryCharacter='service'|'public'|'street'|'house';
const TREAD=.27, MIN_TREAD=.22;

export function entryCharacter(building:{kind:BuildingKind;use?:BuildingUse;typology?:string},use:GroundFloorUse,loading:boolean):EntryCharacter {
  if(loading||use==='service'||use==='loading'||building.kind==='industrial')return 'service';
  if(use==='public'||building.kind==='civic')return 'public';
  if(use==='retail'||use==='office'||use==='lobby'||building.typology==='apartment')return 'street';
  return building.kind==='residential' ? 'house' : 'street';
}

/** Size the landing, treads and collision ramp against one ground profile. */
export function entryFlight({floor,grade,setback,character,garage=false,porch=false}:{
  floor:number;grade:(depth:number)=>number;setback:number;character:EntryCharacter;garage?:boolean;porch?:boolean;
}){
  const thresholdRise=floor-grade(0);
  if(thresholdRise<-.13)return null;
  const flush={depth:0,count:0,landingDepth:0,tread:0,riser:0,rampStart:0,rampEnd:0,rampFloor:floor};
  if(garage){
    if(thresholdRise<=.09)return flush;
    // Keep the whole apron within the driveway checked for obstacles.
    // Fit a continuous slope instead of a stair. Reject a buried crest.
    const limit=Math.min(setback,1.5);
    for(const depth of [.75,1,1.25,1.5]){
      if(depth>limit)break;
      const rampFloor=grade(depth),rise=floor-rampFloor;
      if(rise<.025||rise>depth*.16)continue;
      if([.25,.5,.75].some(t=>grade(depth*t)>floor-rise*t+.012))continue;
      return {...flush,depth,rampStart:depth,rampFloor};
    }
    return null;
  }
  const landing=porch ? 1.06 : character==='public' ? .86 : character==='house' ? .66 : character==='service' ? .72 : .53;
  const nominalLanding=Math.min(landing,setback);
  if(nominalLanding<.16)return thresholdRise<=.09 ? flush : null;
  const toe=grade(nominalLanding);
  if(!porch&&Math.max(thresholdRise,floor-toe)<.025)return flush;
  const minLanding=porch ? .79 : .16;
  for(let count=1;count<=BUILDING_LIMITS.maxEntryRisers;count++){
    const depth=Math.min(setback,nominalLanding+(count-1)*TREAD);
    if(depth<minLanding+(count-1)*MIN_TREAD-1e-8)return null;
    const groundY=count===1?toe:grade(depth);
    if(floor-groundY>ENTRY_RISER_METERS*count)continue;
    const tread=count>1 ? Math.min(TREAD,(depth-minLanding)/(count-1)) : 0;
    const riser=Math.max(0,(floor-groundY)/count), landingDepth=depth-(count-1)*tread;
    const rampStart=Math.min(setback,depth+.19), rampFloor=riser<=.025 ? floor : Math.min(floor,grade(rampStart));
    if(floor-rampFloor>rampStart*.97)return null;
    const rampEnd=Math.min(landingDepth,Math.max(0,rampStart-(floor-rampFloor)/.78));
    return {depth,count,landingDepth,tread,riser,rampStart,rampEnd,rampFloor};
  }
  return null;
}
