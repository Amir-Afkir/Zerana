import { resources } from './fieldwork.mjs';

export function cargoState(data){
  const stock={};
  for(const key of Object.keys(resources)){
    const n=data?.stock?.[key];
    if(Number.isInteger(n)&&n>0&&n<=999)stock[key]=n;
  }
  return {stock,searched:data?.searched===true};
}

// Fixed geographic coordinates outlive terrain anchors, floating origins and
// unloading a whole district. Only cars actually used by the player are saved.
export const MAX_SAVED_CARS = 48;
const bounded=(x,min,max)=>Number.isFinite(x)&&x>=min&&x<=max;

export function normalizeFleet(entries){
  const valid=new Map();
  if(!Array.isArray(entries))return [];
  for(const entry of entries.slice(-MAX_SAVED_CARS)){
    if(!entry||typeof entry.id!=='string')continue;
    const match=/^web-mercator\/(\d{1,2})\/(\d{1,9})\/(\d{1,9}):(\d{1,10})$/.exec(entry.id);
    if(!match||+match[1]>24||+match[2]>=2**+match[1]||+match[3]>=2**+match[1]||+match[4]>0xffffffff)continue;
    const {id,body,lon,lat,alt,heading,tilt,roll,fuel,condition}=entry;
    if(!['hatchback','estate','cab'].includes(body)||!bounded(lon,-180,180)||!bounded(lat,-85.05112878,85.05112878)||
      !bounded(alt,-1500,12000)||!bounded(heading,-Math.PI,Math.PI)||!bounded(tilt,-.85,.85)||!bounded(roll,-.85,.85)||
      !bounded(fuel,0,1)||!bounded(condition,0,1))continue;
    valid.set(id,{id,body,lon,lat,alt,heading,tilt,roll,fuel,condition,
      ...(entry.cargo?{cargo:cargoState(entry.cargo)}:{}),
      ...(bounded(entry.battery,0,1)?{battery:entry.battery}:{}),
      ...(bounded(entry.tyres,0,1)?{tyres:entry.tyres}:{}),
      ...(entry.occupied===true?{occupied:true}:{})});
  }
  return [...valid.values()];
}
