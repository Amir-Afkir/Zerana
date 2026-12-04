import type { WorldCellId } from '../../geo/cell-scheme.js';
import type { Point2 } from './convex.js';
import type { RoadEdge, RoadGraph } from './model.js';
import type { RoadPoint } from './exact.js';
import { pointKey, value } from './exact.js';
import { metricAt } from './footprint.js';
import { resolveRoadSurfaceStyle } from './surface-style.js';

export const STREET_TRAFFIC_MODELS = ['signal','signal-horizontal','stop','stop-jp'] as const;
export type StreetTrafficModel = typeof STREET_TRAFFIC_MODELS[number];
export interface TrafficPoint {
  readonly point: Point2;
  readonly kind: 'signal'|'stop';
  readonly country?: string;
}
export interface TrafficPlacement {
  readonly id: string;
  readonly model: StreetTrafficModel;
  /** Position of the proposed post and ordered alternatives on the same curb. */
  readonly locations: readonly Point2[];
  readonly bearingRad: number;
}
export const TRAFFIC_FIXTURES = Object.freeze({maxPerTile: 512, maxPerCell: 8, postRadius: .085, postTriangles: 8});
const ROADS = new Map<string,number>([['SERVICE',0],['STREET',1],['TERTIARY',2],['SECONDARY',3],['PRIMARY',4]]);
const LEFT = new Set('AU BD BN BT BW CY FJ GB GY HK ID IE IN JM JP KE LK LS MO MT MU MW MY MZ NA NP NZ PK SG SR SZ TH TL TT TZ UG ZA ZM ZW'.split(' '));
const MAX_REGION_FIXTURES=640;
interface Segment {
  readonly edge: RoadEdge;
  readonly a: Point2;
  readonly b: Point2;
  readonly heading: Point2;
  readonly length: number;
  readonly halfWidth: number;
  readonly rank: number;
}
type Arm = {readonly segment:Segment; readonly direction:Point2; readonly incoming:boolean };
type Junction = {readonly point:Point2; readonly arms:readonly Arm[]};
const dot = (a:Point2,b:Point2) => a[0]*b[0]+a[1]*b[1];
const delta = (a:Point2,b:Point2):Point2 => [a[0]-b[0],a[1]-b[1]];
const distance = (a:Point2,b:Point2) => Math.hypot(...delta(a,b));
const offset = (a:Point2,d:Point2,length:number):Point2 => [a[0]+d[0]*length,a[1]+d[1]*length];
const inverse = ([x,z]:Point2):Point2 => [-x,-z];
const clamp = (n:number,a:number,b:number) => Math.max(a,Math.min(b,n));
function project(segment:Segment,point:Point2) {
  const station=clamp(dot(delta(point,segment.a),segment.heading),0,segment.length);
  return offset(segment.a,segment.heading,station);
}
function roadDistanceSquared(segment:Segment,[x,z]:Point2):number {
  const a=x-segment.a[0], b=z-segment.a[1], [dx,dz]=segment.heading;
  const s=clamp(a*dx+b*dz,0,segment.length);
  return (a-s*dx)**2+(b-s*dz)**2;
}

/** Place mapped traffic controls in a source-region frame before clipping
 * the rendered cells. A mapped point can mark a carriageway or a junction
 * rather than the surveyed centre of a physical pole. */
export function placeTrafficControls(graph:RoadGraph, id:WorldCellId, points:readonly TrafficPoint[]): TrafficPlacement[] {
  if(!points.length)return [];
  const scale=2**id.level, west=id.x/scale, north=id.y/scale;
  const [mx,mz]=metricAt([(id.x+.5)/scale,(id.y+.5)/scale]);
  const width=mx/scale, depth=mz/scale;
  const local=([u,v]:Point2):Point2=>[(u+Math.round(west-u)-west)*mx,(v-north)*mz];
  const world=([x,z]:Point2):Point2=>[west+x/mx,north+z/mz];
  const roadPoint=(p:RoadPoint):Point2=>local([value(p.u),value(p.v)]);
  const near=([x,z]:Point2,margin:number)=>x>=-margin&&x<=width+margin&&z>=-margin&&z<=depth+margin;
  const sources=points.map(source=>({source,p:local(source.point)})).filter(({p})=>near(p,21))
    .sort((a,b)=>a.p[0]-b.p[0]||a.p[1]-b.p[1]||a.source.kind.localeCompare(b.source.kind));
  if(!sources.length)return [];
  const joins=new Map<string,{point:Point2;arms:Arm[]}>();
  const bins=new Map<number,Segment[]>(), size=32, columns=Math.ceil(width/size)+4, lines=Math.ceil(depth/size)+4;
  const column=(x:number)=>clamp(Math.floor(x/size)+2,0,columns-1);
  const line=(z:number)=>clamp(Math.floor(z/size)+2,0,lines-1);
  const roadsNear=([x,z]:Point2)=>bins.get(line(z)*columns+column(x))??[];
  for(const edge of graph.edges){
    const rank=ROADS.get(edge.attributes.category),style=resolveRoadSurfaceStyle(edge.attributes);
    if(rank===undefined||style?.material!=='asphalt'||edge.attributes.structure!=='ground')continue;
    const a=roadPoint(edge.a),b=roadPoint(edge.b);
    if(Math.max(a[0],b[0])< -24||Math.min(a[0],b[0])>width+24||
      Math.max(a[1],b[1])< -24||Math.min(a[1],b[1])>depth+24)continue;
    const d=delta(b,a), length=Math.hypot(...d);
    if(length<.35)continue;
    const row={a,b,length,heading:[d[0]/length,d[1]/length] as Point2,halfWidth:style.widthMeters*.5,rank,edge};
    const pad=row.halfWidth+2;
    for(let z=line(Math.min(a[1],b[1])-pad), last=line(Math.max(a[1],b[1])+pad);z<=last;z++){
      for(let x=column(Math.min(a[0],b[0])-pad), end=column(Math.max(a[0],b[0])+pad);x<=end;x++){
        const k=z*columns+x, entries=bins.get(k);
        if(entries)entries.push(row);
        else bins.set(k,[row]);
      }
    }
    // At-grade road features often omit layer. Group their exact endpoints
    // for dressing only. The source graph keeps its cautious topology.
    for(const [startsHere,point] of [[true,a],[false,b]] as const) {
      if(!near(point,26))continue;
      const key=pointKey(startsHere?edge.a:edge.b);
      const previous=joins.get(key), arms=previous?.arms??[];
      const direction=startsHere ? row.heading : inverse(row.heading);
      const incoming=!startsHere || edge.attributes.oneway!=='forward';
      const duplicate=arms.findIndex(arm=>dot(arm.direction,direction)>.979);
      if(duplicate<0)arms.push({segment:row,direction,incoming});
      else if(incoming&&!arms[duplicate]!.incoming)arms[duplicate]={segment:row,direction,incoming};
      if(!previous)joins.set(key,{point,arms});
    }
  }
  const junctions=[...joins.values()].filter(node=>node.arms.length>=3);
  const output:TrafficPlacement[]=[], placed:{point:Point2;model:StreetTrafficModel}[]=[];
  const usedJunctions=new Set<Junction>();
  const usedPoints=new Set<string>();
  function offer(source:TrafficPoint,point:Point2,approach:Point2,row:Segment,back:number,token:string) {
    if(output.length>=MAX_REGION_FIXTURES)return;
    const drivingSide=LEFT.has(source.country??'') ? -1 : 1;
    const roadside:Point2=[approach[1]*drivingSide,-approach[0]*drivingSide];
    const model:StreetTrafficModel=source.kind==='stop' ? source.country==='JP' ? 'stop-jp' : 'stop'
      : source.country==='JP' ? 'signal-horizontal' : 'signal';
    const choices:Point2[]=[];
    for(const along of [0,.75,1.65]){
      for(const clearance of [.34,.59,.87]){
        const p=offset(offset(point,approach,back+along),roadside,row.halfWidth+clearance);
        if(!near(p,0)||roadsNear(p).some(other=>roadDistanceSquared(other,p)<(other.halfWidth+.21)**2))continue;
        choices.push(p);
      }
    }
    const first=choices[0];
    if(!first||placed.some(p=>distance(first,p.point)<(p.model===model ? 3.2 : 1.15)))return;
    placed.push({point:first,model});
    const [u,v]=world(point), basis=`${Math.round((u-Math.floor(u))*2**34)}/${Math.round(v*2**34)}`;
    output.push({id:`control/${model}/${basis}/${token}`,model,locations:choices.map(world),
      bearingRad:Math.atan2(approach[0],approach[1])});
  }
  for(const {source,p} of sources) {
    if(output.length>=MAX_REGION_FIXTURES)break;
    const key=`${source.kind}/${Math.round(p[0]*4)}/${Math.round(p[1]*4)}`;
    if(usedPoints.has(key))continue;
    usedPoints.add(key);
    const junction=junctions.find(node=>distance(p,node.point)<2.15);
    if(junction&&source.kind==='signal'){
      if(usedJunctions.has(junction))continue;
      usedJunctions.add(junction);
      for(const [i,arm] of junction.arms.entries()){
        if(!arm.incoming)continue;
        const opposing=junction.arms.filter(other=>Math.abs(dot(arm.direction,other.direction))<.85);
        const setback=Math.max(2.6,...opposing.map(other=>other.segment.halfWidth+1.25));
        if(arm.segment.length+.6>=setback)offer(source,junction.point,arm.direction,arm.segment,setback,String(i));
      }
      continue;
    }
    let best:Segment|undefined, nearest=Infinity;
    for(const row of roadsNear(p)){
      if(source.kind==='stop'&&row.rank>=3&&junction)continue;
      const d=roadDistanceSquared(row,p);
      if(d<nearest&&d<=(row.halfWidth+1.8)**2){best=row;nearest=d;}
    }
    if(!best)continue;
    const center=project(best,p);
    if(junction&&source.kind==='stop'){
      const incoming=junction.arms.filter(arm=>arm.incoming).sort((a,b)=>a.segment.rank-b.segment.rank);
      const first=incoming[0], second=incoming[1];
      if(!first||second?.segment.rank===first.segment.rank)continue;
      offer(source,junction.point,first.direction,first.segment,Math.min(first.segment.length,4),'minor');
    }else if(source.kind==='stop'){
      // On an approach, orient the panel away from the mapped junction.
      const direction=best.heading;
      let approach=0, closest=22;
      for (const node of junctions) {
        const ray=delta(node.point,center), along=dot(ray,direction), d=Math.hypot(...ray);
        if(d>=closest||d-Math.abs(along)>.22||
          !node.arms.some(arm=>Math.abs(dot(arm.direction,direction))>.92))continue;
        approach=Math.sign(along);
        closest=d;
      }
      const towardEnd=best.edge.attributes.oneway==='forward'||approach>0;
      if(best.edge.attributes.oneway!=='forward'&&!approach)continue;
      offer(source,center,towardEnd ? inverse(best.heading) : best.heading,best,.30,'approach');
    }else{
      offer(source,center,inverse(best.heading),best,1.15,'a');
      if(best.edge.attributes.oneway!=='forward')offer(source,center,best.heading,best,1.15,'b');
    }
  }
  return output;
}
