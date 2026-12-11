import { box, clip, fraction, add, value } from './exact.js';
import type { RoadGraph, RoadCategory } from './model.js';
import type { WorldCellId } from '../../geo/cell-scheme.js';
import { resolveRoadSurfaceStyle } from './surface-style.js';

export const STREET_GUIDE = Object.freeze({stride:7,maxSegments:96,foot:1,drive:2});
const streets = new Set<RoadCategory>(['PRIMARY','SECONDARY','TERTIARY','STREET','SERVICE']);
const paths = new Set<RoadCategory>(['PEDESTRIAN','FOOTWAY','TRAIL']);

/** A small, optional guide for local play. Its source is the same ground road
 * graph the cell renders. It is not a map directions service. */
export function buildStreetGuide(graph:RoadGraph,id:WorldCellId): Float64Array {
  const bounds=box(id.level,id.x,id.y),values:number[]=[];
  const west=value(bounds.west),east=value(bounds.east),north=value(bounds.north),south=value(bounds.south);
  const middle=(west+east)/2;
  for(const {a,b,attributes} of graph.edges){
    if(attributes.structure!=='ground'||attributes.access==='restricted')continue;
    const drive=streets.has(attributes.category);
    if(!drive&&!paths.has(attributes.category))continue;
    const au=value(a.u),bu=value(b.u),av=value(a.v),bv=value(b.v);
    if(Math.max(av,bv)<north||Math.min(av,bv)>south)continue;
    const shift=Math.round(middle-(au+bu)/2);
    if(Math.max(au,bu)+shift<west||Math.min(au,bu)+shift>east)continue;
    const delta=fraction(shift);
    const span=clip(shift?{...a,u:add(a.u,delta)}:a,shift?{...b,u:add(b.u,delta)}:b,bounds);
    if(!span)continue;
    const style=resolveRoadSurfaceStyle(attributes);
    if(!style)continue;
    const [start,end]=span;
    values.push(value(start.u),value(start.v),value(end.u),value(end.v),
      STREET_GUIDE.foot|(drive?STREET_GUIDE.drive:0),Number(drive&&attributes.oneway==='forward'),style.widthMeters);
    if(values.length===STREET_GUIDE.stride*STREET_GUIDE.maxSegments)break;
  }
  return new Float64Array(values);
}

export function validStreetGuide(guide:Float64Array,id:WorldCellId): boolean {
  if(!(guide instanceof Float64Array)||guide.length%STREET_GUIDE.stride||
    guide.length>STREET_GUIDE.stride*STREET_GUIDE.maxSegments)return false;
  const n=2**id.level,w=id.x/n,e=(id.x+1)/n,t=id.y/n,s=(id.y+1)/n;
  for(let i=0;i<guide.length;i+=STREET_GUIDE.stride){
    const u=guide[i]!,v=guide[i+1]!,x=guide[i+2]!,y=guide[i+3]!,mode=guide[i+4],oneway=guide[i+5],width=guide[i+6]!;
    if(!(u>=w&&u<=e&&x>=w&&x<=e&&v>=t&&v<=s&&y>=t&&y<=s)||
      (u===x&&v===y)||(mode!==1&&mode!==3)||(oneway!==0&&oneway!==1)||width<1||width>11||!Number.isFinite(width))return false;
  }
  return true;
}
