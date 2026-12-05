import { metricAt } from '../roads/footprint.js';
import { BUILDING_LIMITS } from './model.js';
import type { BuildingFootprint, BuildingPoint, MappedEntrancePoint } from './model.js';

const MATCH_METERS=1.25, AMBIGUITY_METERS=.35, CORNER_CLEARANCE=.45;
const MAX_SOURCE_ENTRANCES=8;
const BUCKET_METERS=24;

export function entranceWall(point:BuildingPoint, outer:readonly BuildingPoint[], metric:BuildingPoint) {
  let best:{edge:number;fraction:number;distance:number}|undefined;
  for(let edge=0;edge<outer.length;edge++){
    const [u,v]=outer[edge]!,[nextU,nextV]=outer[(edge+1)%outer.length]!;
    const dx=(nextU-u)*metric[0],dy=(nextV-v)*metric[1];
    const length=Math.hypot(dx,dy);
    if(length<1.6)continue;
    const x=(point[0]-u)*metric[0],y=(point[1]-v)*metric[1];
    const fraction=(x*dx+y*dy)/(length*length);
    if(fraction*length<CORNER_CLEARANCE||(1-fraction)*length<CORNER_CLEARANCE)continue;
    const distance=Math.hypot(x-dx*fraction,y-dy*fraction);
    if(distance<=MATCH_METERS&&(!best||distance<best.distance))best={edge,fraction,distance};
  }
  return best;
}

/** Match only a point close to an exterior wall with an unambiguous owner. */
export function attachMappedEntrances(buildings:readonly BuildingFootprint[], points:readonly MappedEntrancePoint[],
  centre:BuildingPoint):{buildings:readonly BuildingFootprint[];bytes:number} {
  if(!points.length||!buildings.length)return {buildings,bytes:0};
  const metric=metricAt(centre);
  const shift=(u:number)=>u+Math.round(centre[0]-u);
  const x=(u:number)=>(shift(u)-centre[0])*metric[0],y=(v:number)=>(v-centre[1])*metric[1];
  const bucket=(metres:number)=>Math.floor(metres/BUCKET_METERS);
  const partitions=new Map<string,{building:BuildingFootprint; wall:readonly BuildingPoint[]}[]>();
  const maxSpan=BUILDING_LIMITS.maxFootprintSpanMeters*1.04;
  // The latitude factor varies slightly within a source tile.
  const padding=MATCH_METERS*1.04;
  for(const building of buildings){
    if(building.minHeightMeters!==undefined)continue;
    const xs=building.outer.map(([u])=>x(u)),ys=building.outer.map(([,v])=>y(v));
    const west=Math.min(...xs),east=Math.max(...xs),north=Math.min(...ys),south=Math.max(...ys);
    if(east-west>maxSpan||south-north>maxSpan)continue;
    const entry={building,wall:building.outer.map(([u,v]):BuildingPoint=>[shift(u),v])};
    for(let row=bucket(north-padding);row<=bucket(south+padding);row++){
      for(let col=bucket(west-padding);col<=bucket(east+padding);col++){
        const key=`${col}/${row}`, list=partitions.get(key);
        if(list)list.push(entry);
        else partitions.set(key,[entry]);
      }
    }
  }
  const assignments=new Map<string,MappedEntrancePoint[]>();
  for(const point of points){
    const [u,v]=point.position,p:BuildingPoint=[shift(u),v];
    let owner:BuildingFootprint|undefined,best=Infinity,second=Infinity;
    for(const {building,wall} of partitions.get(`${bucket(x(u))}/${bucket(y(v))}`)??[]){
      const match=entranceWall(p,wall,metric);
      if(!match)continue;
      if(match.distance<best){second=best;best=match.distance;owner=building;}
      else second=Math.min(second,match.distance);
    }
    if(!owner||second-best<AMBIGUITY_METERS)continue;
    const group=assignments.get(owner.id);
    if(group)group.push(point);
    else assignments.set(owner.id,[point]);
  }
  let bytes=0;
  const result=buildings.map(building=>{
    const group=assignments.get(building.id);
    if(!group)return building;
    group.sort((a,b)=>Number(b.kind==='main')-Number(a.kind==='main')||a.id.localeCompare(b.id));
    const mappedEntrances=group.slice(0,MAX_SOURCE_ENTRANCES);
    bytes+=32+mappedEntrances.length*96;
    return {...building,mappedEntrances};
  });
  return {buildings:result,bytes};
}
