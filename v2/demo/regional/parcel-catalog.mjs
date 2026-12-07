import { regionalMercator } from './contract.mjs';
import semoy from './catalog/semoy-parcels.json';

const INDEX_LEVEL=16;
const SCALE=2**INDEX_LEVEL;
const overlaps=(a,b)=>a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];
const selection=([west,south,east,north])=>[...regionalMercator([west,north]),...regionalMercator([east,south])];
const keys=([w,n,e,s])=>{
  const result=[];
  for(let y=Math.floor(n*SCALE);y<Math.ceil(s*SCALE);y++)
    for(let x=Math.floor(w*SCALE);x<Math.ceil(e*SCALE);x++)result.push(`${x}/${y}`);
  return result;
};
const cellBounds=({level,x,y})=>{const scale=2**level;return [x/scale,y/scale,(x+1)/scale,(y+1)/scale];};

function compile(dataset){
  const bins=new Map();
  for(const item of dataset.parcels){
    // The Semoy extract predates source IDs in the compact catalog format.
    const polygon=typeof item[0]==='string'?item[1]:item;
    const rings=polygon.map(ring=>ring.slice(0,-1).map(regionalMercator));
    const bounds=[Infinity,Infinity,-Infinity,-Infinity];
    for(const [u,v] of rings[0]){
      bounds[0]=Math.min(bounds[0],u);bounds[1]=Math.min(bounds[1],v);
      bounds[2]=Math.max(bounds[2],u);bounds[3]=Math.max(bounds[3],v);
    }
    const parcel={rings,bounds};
    for(const key of keys(bounds)){
      const bin=bins.get(key);
      if(bin)bin.push(parcel);else bins.set(key,[parcel]);
    }
  }
  return {bins,credit:`<a href="${dataset.url}">${dataset.attribution} · ${dataset.edition}</a>`,edition:dataset.edition};
}

const catalogs=[
  {id:'semoy',bounds:selection(semoy.selectionBbox),compiled:compile(semoy)},
  {id:'orleans-centre',bounds:selection([1.9026,47.9048,1.9084,47.9092]),
    load:()=>import('./catalog/orleans-centre-parcels.json')},
  {id:'converse',bounds:selection([-122.4106,37.7709,-122.4052,37.7736]),
    load:()=>import('./catalog/converse-parcels.json')},
];

export async function preloadParcelCatalog(id){
  const box=cellBounds(id);
  await Promise.all(catalogs.flatMap(entry=>{
    if(entry.compiled||!entry.load||!overlaps(entry.bounds,box))return [];
    return [entry.pending??=entry.load().then(({default:dataset})=>{entry.compiled=compile(dataset);})
      .catch(()=>{}).finally(()=>{entry.pending=undefined;})];
  }));
}

export function catalogParcelContext(id, padding=0){
  if(id.level<INDEX_LEVEL)return {parcels:[],attributions:[],revisions:[]};
  const box=cellBounds(id),parcels=[],attributions=[],revisions=[];
  const nearby=[box[0]-padding,box[1]-padding,box[2]+padding,box[3]+padding];
  for(const {id:source,bounds,compiled} of catalogs){
    if(!compiled||!overlaps(bounds,nearby))continue;
    const local=new Set(keys(nearby).flatMap(key=>compiled.bins.get(key)??[]).filter(parcel=>overlaps(parcel.bounds,nearby)));
    if(!local.size)continue;
    for(const parcel of local)parcels.push(parcel.rings);
    attributions.push(compiled.credit);
    revisions.push(`${source}/${compiled.edition}`);
  }
  return {parcels,attributions,revisions};
}
