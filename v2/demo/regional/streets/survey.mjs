import { WeightedLru } from '../../../src/streaming/weighted-lru.ts';
import { files, revision } from './manhattan/index.mjs';

export const STREET_SURVEY_CREDIT='NYC Open Data · OTI Planimetrics (Roadbed & Sidewalk), DCP Borough Boundaries';
export const STREET_SURVEY_VERSION=revision+'-mesh5-sidewalks';
const cache=new WeightedLru(8*1024*1024,8);
const pending=new Map();
export const streetSurveyBytes=()=>cache.bytes;
export function streetPackKey({level,x,y}){
  const n=2**(level-14);
  const key=Math.floor(x/n)+'-'+Math.floor(y/n);
  return Object.hasOwn(files,key)?key:undefined;
}

// Read only ring offsets and bounds up front. Point arrays for the remainder
// of the district stay in the packed buffer until a cell intersects them.
export function decodeStreetPack(buffer,key){
  const dv=new DataView(buffer);
  let pos=0;
  const u32=()=>{pos+=4;return dv.getUint32(pos-4,true);};
  const u16=()=>{pos+=2;return dv.getUint16(pos-2,true);};
  if(buffer.byteLength>2097152||u32()!==0x3150535a||u32()+'-'+u32()!==key)throw Error('STREET_PACK_HEADER');
  const count=u32(), entries=[];
  if(!count||count>12000)throw Error('STREET_PACK_COUNT');
  const world=2**31;
  for(let i=0;i<count;i++){
    const kind=u16(),size=u16(),rings=[];
    if(kind>2||!size||size>1024)throw Error('STREET_PACK_RING');
    let west=1,east=0,north=1,south=0;
    for(let r=0;r<size;r++){
      const n=u32();
      if(n<3||n>65536)throw Error('STREET_PACK_POINTS');
      rings.push([pos,n]);
      for(let j=0;j<n;j++){
        const x=u32()/world,y=u32()/world;
        if(x>1||y>1)throw Error('STREET_PACK_BOUNDS');
        west=Math.min(west,x);north=Math.min(north,y);east=Math.max(east,x);south=Math.max(south,y);
      }
    }
    entries.push({kind,rings,west,north,east,south});
  }
  if(pos!==buffer.byteLength)throw Error('STREET_PACK_SIZE');
  return {
    bytes:buffer.byteLength+entries.length*288,
    query({level,x,y},margin=0){
      const n=2**level, result=[];
      for(const row of entries){
        if(row.east<x/n-margin||row.south<y/n-margin||row.west>(x+1)/n+margin||row.north>(y+1)/n+margin)continue;
        const rings=row.rings.map(([at,count])=>Array.from({length:count},(_,i)=>
          [dv.getUint32(at+i*8,true)/world,dv.getUint32(at+i*8+4,true)/world]));
        result.push({kind:row.kind,rings,west:row.west,north:row.north,east:row.east,south:row.south});
      }
      return result;
    },
  };
}

export function cachedStreetSurvey(id){
  const key=streetPackKey(id);
  return key&&cache.peek(key);
}

export function loadStreetSurvey(id){
  const key=streetPackKey(id);
  if(!key)return;
  const hit=cache.get(key);
  if(hit)return hit;
  if(!pending.has(key)){
    const request=fetch(files[key],{signal:AbortSignal.timeout(4500)}).then(async response=>{
      if(!response.ok)return;
      const pack=decodeStreetPack(await response.arrayBuffer(),key);
      cache.set(key,pack,pack.bytes);
      return pack;
    }).catch(()=>undefined).finally(()=>pending.delete(key));
    pending.set(key,request);
  }
  return pending.get(key);
}
