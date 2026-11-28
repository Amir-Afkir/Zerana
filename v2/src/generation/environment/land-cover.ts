import type { WorldCellId } from '../../geo/cell-scheme.js';
import { metricFactors } from '../hydro/conditioned-elevation.js';
import type { HydroFootprint } from '../hydro/conditioned-elevation.js';
import { value } from '../roads/exact.js';
import type { EnvironmentCell } from './kernel.js';
import type { SurfaceCover } from './model.js';

export const LAND_COVER_SIZE = 64;
export const LAND_COVER_VERSION = 'land-cover-materials-v2';
export const LAND_SURFACE_IDS = Object.freeze({
  UNKNOWN:0, GRASS:1, SCRUB:2, WOOD:3, CROPS:4, ROCK:5, SAND:6, ICE:7, WETLAND:8, WATER:9,
  ASPHALT:10, CONCRETE:11, PAVERS:12, GRAVEL:13, DIRT:14, WET_SAND:15,
} as const satisfies Record<SurfaceCover | 'WETLAND' | 'WATER' | 'WET_SAND', number>);
const MAX_INTERSECTIONS = 65536;
const MAX_SHORE_CHECKS = 65536;
const DAMP_SAND_METERS = 2;
const COLORS = [
  [115, 120, 80], [136, 150, 91], [106, 121, 79], [78, 101, 65],
  [159, 144, 98], [146, 137, 124], [186, 164, 121], [215, 226, 231],
  [91, 112, 92], [69, 100, 111],
  [101, 101, 97], [177, 172, 159], [171, 156, 138], [162, 152, 131], [142, 114, 86], [161, 139, 104],
] as const;

type Point = readonly [u: number, v: number];
type Polygon = readonly (readonly Point[])[];
export interface LandCoverTexture {
  readonly cellKey: string;
  readonly size: typeof LAND_COVER_SIZE;
  readonly rgba: Uint8Array;
  readonly materialIds: Uint8Array;
}
export interface LandCoverArea {
  readonly cover: SurfaceCover;
  readonly rings: Polygon;
}

function rasterIndex(coordinate: number): number {
  return Math.max(0,Math.min(LAND_COVER_SIZE,Math.ceil(coordinate-.5)));
}

function outerArea({rings}: LandCoverArea): number {
  const ring=rings[0], origin=ring?.[0];
  if (!ring||!origin) return 0;
  return Math.abs(ring.reduce((area,[x,y],i)=>{
    const [u,v]=ring[(i+1)%ring.length]!;
    return area+(x-origin[0])*(v-origin[1])-(u-origin[0])*(y-origin[1]);
  },0));
}

/** Evaluate the bank from the shared source geometry, including just outside
 * the cell. A water polygon's ownership edge must not darken dry sand. */
function markDampSand(classes: Uint8Array, id: WorldCellId, water: readonly HydroFootprint[]): void {
  const size=LAND_COVER_SIZE, scale=2**id.level, center=(id.x+.5)/scale;
  const metric=metricFactors((id.y+.5)/scale);
  const mx=metric[0]/(scale*size),my=metric[1]/(scale*size);
  const marginX=DAMP_SAND_METERS/mx,marginY=DAMP_SAND_METERS/my;
  let checks=0;
  for (const {rings,core} of water) {
    const shift=Math.round(center-(core[0]+core[2])/2);
    if ((core[0]+shift)*scale>id.x+1+marginX/size||(core[2]+shift)*scale<id.x-marginX/size||
      core[1]*scale>id.y+1+marginY/size||core[3]*scale<id.y-marginY/size) continue;
    for (const ring of rings) for (let i=0;i<ring.length;i++) {
      const [u,v]=ring[i]!,[uu,vv]=ring[(i+1)%ring.length]!;
      if ((u===uu&&(u===core[0]||u===core[2]))||(v===vv&&(v===core[1]||v===core[3]))) continue;
      const ax=((u+shift)*scale-id.x)*size,ay=(v*scale-id.y)*size;
      const bx=((uu+shift)*scale-id.x)*size,by=(vv*scale-id.y)*size;
      const x0=rasterIndex(Math.min(ax,bx)-marginX),x1=rasterIndex(Math.max(ax,bx)+marginX);
      const y0=rasterIndex(Math.min(ay,by)-marginY),y1=rasterIndex(Math.max(ay,by)+marginY);
      const dx=(bx-ax)*mx,dy=(by-ay)*my,lengthSquared=dx*dx+dy*dy;
      if (lengthSquared===0) continue;
      for (let row=y0;row<y1;row++) for (let col=x0;col<x1;col++) {
        if (++checks>MAX_SHORE_CHECKS) return;
        const at=(size-1-row)*size+col;
        if (classes[at]!==LAND_SURFACE_IDS.SAND) continue;
        const x=(col+.5-ax)*mx,y=(row+.5-ay)*my;
        const t=Math.min(1,Math.max(0,(x*dx+y*dy)/lengthSquared));
        if ((x-t*dx)**2+(y-t*dy)**2<DAMP_SAND_METERS**2) classes[at]=LAND_SURFACE_IDS.WET_SAND;
      }
    }
  }
}

/** Rasterise physical cover on the existing terrain UVs. The source core
 * owns each texel. Regional covers and explicit material tags overlay broad
 * cover classes. Estimates only fill gaps, preserving mapped green and water. */
export function buildLandCover(cell: EnvironmentCell, id: WorldCellId,
  regional: readonly LandCoverArea[] = [], inferred: readonly LandCoverArea[] = [],
  water: readonly HydroFootprint[] = []): LandCoverTexture | null {
  const size=LAND_COVER_SIZE, scale=2**id.level, priorities=new Uint8Array(size*size);
  const classes=new Uint8Array(size*size);
  const x=(u:number):number=>(u*scale-id.x)*size;
  const y=(v:number):number=>(v*scale-id.y)*size;
  let intersectionCount=0, painted=false;

  const raster=(rings:Polygon, color:number, priority:number, mask:readonly [number,number,number,number]):boolean=>{
    const [west,north,east,south]=mask;
    if (north>=south||west>=east) return true;
    const rows:number[][]=Array.from({length:south-north},()=>[]);
    for(const ring of rings)for(let i=0;i<ring.length;i++){
      const [ax,ay]=ring[i]!,[bx,by]=ring[(i+1)%ring.length]!;
      if(ay===by)continue;
      const start=Math.max(north,rasterIndex(Math.min(ay,by)));
      const end=Math.min(south,rasterIndex(Math.max(ay,by)));
      for(let row=start;row<end;row++){
        if(++intersectionCount>MAX_INTERSECTIONS)return false;
        rows[row-north]!.push(ax+(row+.5-ay)*(bx-ax)/(by-ay));
      }
    }
    for(let row=north;row<south;row++){
      const intersections=rows[row-north]!.sort((a,b)=>a-b);
      for(let i=0;i+1<intersections.length;i+=2){
        const start=Math.max(west,rasterIndex(intersections[i]!));
        const end=Math.min(east,rasterIndex(intersections[i+1]!));
        for(let col=start;col<end;col++){
          // DataTexture UV row zero is south, Mercator row zero is north.
          const at=(size-1-row)*size+col;
          if(priorities[at]!>=priority)continue;
          priorities[at]=priority;
          classes[at]=color;
          painted ||= color!==LAND_SURFACE_IDS.UNKNOWN;
        }
      }
    }
    return true;
  };
  const hardscape=(color:number):boolean=>color>=LAND_SURFACE_IDS.ASPHALT&&color<=LAND_SURFACE_IDS.GRAVEL;
  const protectHoles=(rings:Polygon,mask:readonly [number,number,number,number]):boolean=>
    rings.slice(1).every(hole=>raster([hole],LAND_SURFACE_IDS.UNKNOWN,24,mask));

  for(const {shape,mask} of cell.fragments){
    if(shape.geometry!=='polygon')continue;
    const attributes=shape.attributes;
    const surface=LAND_SURFACE_IDS[attributes.cover];
    const surfaceLot=attributes.use==='PARKING'&&attributes.sourceType==='surface';
    const color=attributes.water==='WATER_AREA'?LAND_SURFACE_IDS.WATER:attributes.wetland?LAND_SURFACE_IDS.WETLAND:
      surface||(surfaceLot?LAND_SURFACE_IDS.ASPHALT:LAND_SURFACE_IDS.UNKNOWN);
    if(!color)continue;
    const priority=attributes.water==='WATER_AREA'?127:attributes.wetland?116:
      attributes.coverAuthority==='surface-tag'?64+color:surface?32+color:color+1;
    const bounds=[rasterIndex(x(value(mask.west))),rasterIndex(y(value(mask.north))),
      rasterIndex(x(value(mask.east))),rasterIndex(y(value(mask.south)))] as const;
    for(const polygon of shape.polygons){
      const rings=polygon.map(ring=>ring.map(point=>[x(value(point.u)),y(value(point.v))] as const));
      if(!raster(rings,color,priority,bounds))return null;
      if(surface&&hardscape(color)&&!protectHoles(rings,bounds))return null;
    }
  }
  const center=(id.x+.5)/scale;
  const cover=(area:LandCoverArea,priority:number):boolean=>{
    const color=LAND_SURFACE_IDS[area.cover];
    if(!color)return true;
    const rings=area.rings.map(ring=>ring.map(([u,v])=>[x(u+Math.round(center-u)),y(v)] as const));
    const mask=[0,0,size,size] as const;
    return raster(rings,color,priority,mask)&&(priority<32||!hardscape(color)||protectHoles(rings,mask));
  };
  // At the same authority, a garden or small court can interrupt a wider plaza.
  const detailed=regional.map(area=>({area,size:outerArea(area)})).sort((a,b)=>a.size-b.size);
  for(const {area} of detailed)if(!cover(area,88))return null;
  for(const area of inferred)if(!cover(area,1+LAND_SURFACE_IDS[area.cover]))break;
  if(!painted)return null;
  if(water.length&&classes.includes(LAND_SURFACE_IDS.SAND))markDampSand(classes,id,water);
  const rgba=new Uint8Array(size*size*4);
  for(let i=0;i<classes.length;i++){
    const [r,g,b]=COLORS[classes[i]!]!,offset=i*4;
    rgba[offset]=r;
    rgba[offset+1]=g;
    rgba[offset+2]=b;
    rgba[offset+3]=255;
  }
  return {cellKey:cell.cellKey,size,rgba,materialIds:classes};
}
