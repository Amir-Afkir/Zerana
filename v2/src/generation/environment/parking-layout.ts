import type { WorldCellId } from '../../geo/cell-scheme.js';
import type { BuildingFootprint } from '../buildings/model.js';
import { inRing } from '../hydro/conditioned-elevation.js';
import { cross2, signedArea } from '../roads/convex.js';
import type { Point2 } from '../roads/convex.js';
import { metricAt } from '../roads/footprint.js';
import type { DecodedRoadTile } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import type { EnvironmentTile } from './model.js';

export const PARKING_PAINT = Object.freeze({
  maxRowsPerCell: 6, valuesPerRow: 8, minBays: 3, maxBaysPerRow: 24, bayWidth: 2.5, bayDepth: 4.8,
});
const MAX_ROWS_PER_TILE = 64;
const AISLE_WIDTH = 5.6;
const TURN_CLEARANCE = 2;
const LOT_MARGIN = .55;
const AISLES = new Set(['service:parking_aisle','parking_aisle']);
const PAVED = new Set(['UNKNOWN','ASPHALT','CONCRETE','PAVERS']);
type Box = readonly [west:number,north:number,east:number,south:number];
type Ring = readonly Point2[];
type Segment = { a:Point2; b:Point2; length:number; width:number; box:Box; aisle:boolean };

export interface ParkingRow {
  readonly origin: Point2;
  readonly along: Point2;
  readonly across: Point2;
  readonly length: number;
  readonly bounds: Box;
}

const sub = (a:Point2,b:Point2):Point2 => [a[0]-b[0],a[1]-b[1]];
const dot = (a:Point2,b:Point2) => a[0]*b[0]+a[1]*b[1];

function bounds(ring: Ring, margin=0): Box {
  let w=Infinity,n=Infinity,e=-Infinity,s=-Infinity;
  for(const [x,y] of ring){w=Math.min(w,x); n=Math.min(n,y); e=Math.max(e,x); s=Math.max(s,y);}
  return [w-margin,n-margin,e+margin,s+margin];
}

function overlaps(a: Box,b: Box): boolean {
  return a[0]<=b[2]&&b[0]<=a[2]&&a[1]<=b[3]&&b[1]<=a[3];
}

function segmentsCross(a:Point2,b:Point2,c:Point2,d:Point2): boolean {
  return cross2(a,b,c)*cross2(a,b,d)<0&&cross2(c,d,a)*cross2(c,d,b)<0;
}

function ringCuts(rect:Ring,box:Box,ring:Ring): boolean {
  return ring.some((a,i)=>{
    const b=ring[(i+1)%ring.length]!;
    if((a[0]<box[0]&&b[0]<box[0])||(a[0]>box[2]&&b[0]>box[2])||
      (a[1]<box[1]&&b[1]<box[1])||(a[1]>box[3]&&b[1]>box[3]))return false;
    return inRing(a,rect)||rect.some((c,j)=>segmentsCross(a,b,c,rect[(j+1)%rect.length]!));
  });
}

function clearLane(segment: Segment, a: number,b: number,offset:number,sign:number,
  project:(p:Point2)=>Point2):boolean {
  const [start,end]=[project(segment.a),project(segment.b)];
  const low=Math.min(sign*offset,sign*(offset+PARKING_PAINT.bayDepth));
  const high=Math.max(sign*offset,sign*(offset+PARKING_PAINT.bayDepth));
  const r=segment.width/2+.35;
  const box:Box=[a-r,low-r,b+r,high+r];
  if(!overlaps(bounds([start,end]),box))return true;
  const inside=([x,y]:Point2)=>x>=box[0]&&x<=box[2]&&y>=box[1]&&y<=box[3];
  if(inside(start)||inside(end))return false;
  const ring:Ring=[[box[0],box[1]],[box[2],box[1]],[box[2],box[3]],[box[0],box[3]]];
  return !ring.some((p,i)=>segmentsCross(start,end,p,ring[(i+1)%ring.length]!));
}

/** Layout is estimated from a ground-level circulation aisle and the mapped
 * lot. The same row origin survives cell boundaries and terrain rebases. */
export function inferParkingRows(tile:Pick<DecodedRoadTile,'z'|'x'|'y'|'extent'|'features'>,
  layers:EnvironmentTile['layers'],footprints:readonly BuildingFootprint[]):ParkingRow[] {
  const {z,x,y,extent}=tile,n=2**z;
  if(z<15||!extent)return [];
  const layer=layers.find(l=>l.name==='landuse');
  const lots=layer?.features.filter(({attributes:a})=>a.use==='PARKING'&&PAVED.has(a.cover)&&
    ['','parking','surface'].includes(a.sourceType));
  if(!layer||!lots?.length)return [];
  const [mx,my]=metricAt([(x+.5)/n,(y+.5)/n]), w=mx/n,h=my/n;
  const local=([a,b]:Point2,scale:number):Point2=>[a*w/scale,b*h/scale];
  const world=([a,b]:Point2):Point2=>[(x+a/w)/n,(y+b/h)/n];
  const segments:Segment[]=[];
  for(const {attributes:a,lines} of tile.features){
    if(a.structure!=='ground'||a.layer!==null&&a.layer!==0)continue;
    const style=resolveRoadSurfaceStyle(a);
    if(!style)continue;
    const aisle=AISLES.has(a.sourceType)&&style.material==='asphalt';
    const width=aisle?Math.max(AISLE_WIDTH,style.widthMeters):style.widthMeters;
    for(const line of lines)for(let i=1;i<line.length;i++){
      let a=local(line[i-1]!,extent),b=local(line[i]!,extent);
      if(a[0]>b[0]||a[0]===b[0]&&a[1]>b[1])[a,b]=[b,a];
      const length=Math.hypot(...sub(b,a));
      if(length>.05)segments.push({a,b,length,aisle,width,box:bounds([a,b],width/2+.35)});
    }
  }
  const pitch=PARKING_PAINT.bayWidth,depth=PARKING_PAINT.bayDepth;
  const aisles=segments.filter(s=>s.aisle&&s.length>=PARKING_PAINT.minBays*pitch+2*TURN_CLEARANCE)
    .sort((a,b)=>b.length-a.length||a.a[0]-b.a[0]||a.a[1]-b.a[1]||a.b[0]-b.b[0]||a.b[1]-b.b[1]);
  if(!aisles.length)return [];
  const buildings=footprints.filter(b=>b.minHeightMeters===undefined).map(b=>{
    const ring=b.outer.map(([u,v]):Point2=>[(u*n-x)*w,(v*n-y)*h]);
    return {ring,box:bounds(ring)};
  });
  const result:ParkingRow[]=[], accepted:{ring:Ring;box:Box}[]=[];
  for(const lot of lots){
    const polygons:Point2[][][]=[];
    for(const path of lot.paths){
      const ring=path.map(p=>local(p,layer.extent));
      if(signedArea(ring)>0)polygons.push([ring]);else polygons.at(-1)?.push(ring);
    }
    for(const [outer,...holes] of polygons){
      if(!outer||outer.length+holes.reduce((sum,hole)=>sum+hole.length,0)>192)continue;
      const lotBox=bounds(outer), lotRoads=segments.filter(s=>overlaps(s.box,lotBox));
      const lotBuildings=buildings.filter(building=>overlaps(building.box,lotBox));
      for(const aisle of aisles){
        if(!overlaps(aisle.box,lotBox))continue;
        const direction=sub(aisle.b,aisle.a), ux=direction[0]/aisle.length,uy=direction[1]/aisle.length;
        const tangent:Point2=[ux,uy],normal:Point2=[-uy,ux];
        const at=(s:number,t:number):Point2=>[aisle.a[0]+s*ux-t*uy,aisle.a[1]+s*uy+t*ux];
        const project=(p:Point2):Point2=>{const d=sub(p,aisle.a);return [dot(d,tangent),dot(d,normal)];};
        // A road running beside the lot gives no evidence of an internal aisle.
        let low=Infinity,high=-Infinity;
        for(const p of outer){const s=project(p)[0];low=Math.min(low,s);high=Math.max(high,s);}
        const first=Math.max(0,Math.floor((low-TURN_CLEARANCE)/pitch));
        const end=Math.min(Math.floor((aisle.length-2*TURN_CLEARANCE)/pitch),Math.ceil((high-TURN_CLEARANCE)/pitch));
        for(const sign of [-1,1]){
          const off=aisle.width/2+.22;
          const rect=(a:number,b:number,margin:number):Ring=>[at(a-margin,sign*(off-margin)),at(b+margin,sign*(off-margin)),
            at(b+margin,sign*(off+depth+margin)),at(a-margin,sign*(off+depth+margin))];
          let start=-1;
          for(let index=first;index<=end;index++){
            const a=TURN_CLEARANCE+index*pitch, b=a+pitch;
            const boundary=rect(a,b,LOT_MARGIN), box=bounds(boundary);
            const valid=index<end&&box[0]>=0&&box[1]>=0&&box[2]<=w&&box[3]<=h&&
              [at(a,0),at(b,0),...boundary].every(p=>inRing(p,outer)&&!holes.some(hole=>inRing(p,hole)))&&
              !ringCuts(boundary,box,outer)&&!holes.some(hole=>ringCuts(boundary,box,hole))&&
              !lotBuildings.some(item=>overlaps(item.box,box)&&(boundary.some(p=>inRing(p,item.ring))||ringCuts(boundary,box,item.ring)))&&
              !accepted.some(item=>overlaps(item.box,box)&&(boundary.some(p=>inRing(p,item.ring))||ringCuts(boundary,box,item.ring)))&&
              !lotRoads.some(segment=>segment!==aisle&&overlaps(segment.box,box)&&!clearLane(segment,a,b,off,sign,project));
            if(valid&&start<0)start=index;
            if(start<0||valid&&index-start+1<PARKING_PAINT.maxBaysPerRow)continue;
            const stop=valid?index+1:index;
            if(stop-start>=PARKING_PAINT.minBays){
              const from=TURN_CLEARANCE+start*pitch,to=TURN_CLEARANCE+stop*pitch, ring=rect(from,to,0);
              const corners=ring.map(world);
              result.push({origin:corners[0]!,along:[ux*mx,uy*my],across:[-sign*uy*mx,sign*ux*my],
                length:to-from,bounds:bounds(corners)});
              accepted.push({ring,box:bounds(ring)});
              if(result.length>=MAX_ROWS_PER_TILE)return result;
            }
            start=-1;
          }
        }
      }
    }
  }
  return result;
}

export function parkingRowsForCell(rows:readonly ParkingRow[],id:WorldCellId):Float32Array|undefined {
  if(!rows.length)return undefined;
  const n=2**id.level, west=id.x/n,north=id.y/n,south=(id.y+1)/n,center=(id.x+.5)/n;
  const data:number[]=[];
  for(const row of rows){
    const [w,b,e,s]=row.bounds,shift=Math.round(center-(w+e)/2);
    if(e+shift<west||w+shift>(id.x+1)/n||s<north||b>south)continue;
    const delta:Point2=[west-shift-row.origin[0],south-row.origin[1]], {along,across}=row;
    data.push(dot(delta,along),along[0]/n,-along[1]/n,row.length,
      dot(delta,across),across[0]/n,-across[1]/n,PARKING_PAINT.bayDepth);
    if(data.length===PARKING_PAINT.maxRowsPerCell*PARKING_PAINT.valuesPerRow)break;
  }
  return data.length?Float32Array.from(data):undefined;
}
