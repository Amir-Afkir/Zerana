import type { WorldCellId } from '../../geo/cell-scheme.js';
import { metricFactors } from '../hydro/conditioned-elevation.js';
import { nearMakkah } from '../landmarks/catalog.js';
import type { HydroFootprint } from '../hydro/conditioned-elevation.js';
import { SPORT_COURTS, sportCourtFrame, sportCourtTileParameters, sportForPitch } from './sport-court.js';
import { value } from '../roads/exact.js';
import type { ExactBox } from '../roads/exact.js';
import type { WaterPrimitive } from '../water/model.js';
import type { EnvironmentCell } from './kernel.js';
import type { SurfaceCover } from './model.js';
import type { StreetGroundArea } from './street-frontages.js';
import { parkingRowsForCell } from './parking-layout.js';
import type { ParkingRow } from './parking-layout.js';

export const LAND_COVER_SIZE = 64;
export const LAND_COVER_VERSION = 'land-cover-materials-v15';
export const LAND_SURFACE_IDS = Object.freeze({
  UNKNOWN:0, GRASS:1, SCRUB:2, WOOD:3, CROPS:4, ROCK:5, SAND:6, ICE:7, WETLAND:8, WATER:9,
  ASPHALT:10, CONCRETE:11, PAVERS:12, GRAVEL:13, DIRT:14, WET_SAND:15,
  VINEYARD:16, ORCHARD:17, BEACH:18, DUNE:19, SNOW:20, FOOTBALL:21, BASKETBALL:22, FIELD_LINE:23, HARDSCAPE:24,
  STONE_BANK:25,
} as const satisfies Record<SurfaceCover | 'WETLAND' | 'WATER' | 'WET_SAND' | 'VINEYARD' | 'ORCHARD' | 'BEACH' | 'DUNE' | 'FOOTBALL' | 'BASKETBALL' | 'FIELD_LINE' | 'HARDSCAPE' | 'STONE_BANK', number>);
const MAX_INTERSECTIONS = 65536;
const MAX_SHORE_CHECKS = 65536;
const MAX_FRONTAGE_INTERSECTIONS = 16384;
const NATURAL_ZONES = new Set(['PARK','SPORT','CEMETERY','PROTECTED','AGRICULTURE']);
const DAMP_SAND_METERS = 2;
const SAND_MOISTURE_REACH_METERS = 4;
const RIVER_MOISTURE_REACH_METERS = 3.4;
const SHORT_BANK_MOISTURE_REACH_METERS = 1.65;
const DAMP_SAND_BIT = 4;
export const LAND_COVER_TEXEL = Object.freeze({surfaceMask:31,moistureShift:5,maxMoisture:3,sampleMask:127,opaque:255});
const COLORS = [
  [115, 120, 80], [136, 150, 91], [106, 121, 79], [78, 101, 65],
  [159, 144, 98], [146, 137, 124], [186, 164, 121], [215, 226, 231],
  [91, 112, 92], [69, 100, 111],
  [101, 101, 97], [177, 172, 159], [171, 156, 138], [162, 152, 131], [142, 114, 86], [161, 139, 104],
  [126,125,69], [144,147,81], [210,190,146], [201,157,101], [232,237,242], [91,134,74], [159,104,82], [220,218,195],
  [140,138,130], [163,155,136],
] as const;

type Point = readonly [u: number, v: number];
type Polygon = readonly (readonly Point[])[];
export interface LandCoverTexture {
  readonly cellKey: string;
  readonly size: typeof LAND_COVER_SIZE;
  /** RGB ground colour. Alpha 255 inherits materialIds; otherwise bits 0–4
   * select the visible ground and bits 5–6 give its near-shore moisture. */
  readonly rgba: Uint8Array;
  /** Semantic cover used for exclusion, placement and water occupancy. */
  readonly materialIds: Uint8Array;
  readonly sportCourts?: { readonly mask: Uint8Array; readonly layouts: Float32Array };
  readonly parkingPaint?: Float32Array;
}
export interface LandCoverArea {
  readonly cover: SurfaceCover | 'STONE_BANK';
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

const softBankGround = (material: number): boolean => material===LAND_SURFACE_IDS.GRASS || material===LAND_SURFACE_IDS.SCRUB || material===LAND_SURFACE_IDS.WOOD ||
  material===LAND_SURFACE_IDS.GRAVEL || material===LAND_SURFACE_IDS.DIRT || material===LAND_SURFACE_IDS.WETLAND ||
  material===LAND_SURFACE_IDS.STONE_BANK;
const sandGround = (material: number): boolean => material===LAND_SURFACE_IDS.SAND || material===LAND_SURFACE_IDS.BEACH;
const softBankReach = (kind: HydroFootprint['kind']): number => kind==='FLOWING_WATER' ? RIVER_MOISTURE_REACH_METERS :
  kind==='CLOSED_STANDING_WATER'||kind==='COMPACT_STANDING_WATER' ? SHORT_BANK_MOISTURE_REACH_METERS : 0;

/** Evaluate moisture and coastal sand from the shared bank geometry, including
 * just outside the cell. Skip source-ownership edges along the water. */
function shoreMoisture(classes: Uint8Array, id: WorldCellId, water: readonly HydroFootprint[]): Uint8Array | undefined {
  const hasSand=classes.some(sandGround),hasSoftBank=classes.some(softBankGround);
  const hasUnclassified=classes.includes(LAND_SURFACE_IDS.UNKNOWN);
  if(!hasSand&&!hasSoftBank&&!hasUnclassified)return undefined;
  const size=LAND_COVER_SIZE, scale=2**id.level, center=(id.x+.5)/scale;
  const moisture=new Uint8Array(size*size);
  const metric=metricFactors((id.y+.5)/scale);
  const mx=metric[0]/(scale*size),my=metric[1]/(scale*size);
  let checks=0;
  for (const {rings,core,kind} of water) {
    const coast=kind==='COASTAL_OPEN_WATER';
    const river=kind==='FLOWING_WATER';
    const bank=hasSoftBank?softBankReach(kind):river&&hasUnclassified?SHORT_BANK_MOISTURE_REACH_METERS:0;
    const sandReach=hasSand?(coast?12:SAND_MOISTURE_REACH_METERS):0;
    const reach=Math.max(bank,sandReach);
    if(!reach)continue;
    const marginX=reach/mx,marginY=reach/my,reachSquared=reach*reach;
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
        if (++checks>MAX_SHORE_CHECKS) return moisture;
        const at=(size-1-row)*size+col;
        const material=classes[at]!;
        const sand=sandGround(material);
        // A measured river can damp the low bare fringe even where the
        // land-cover survey has a gap. Leave its semantic class unknown.
        const uncertain=river&&material===LAND_SURFACE_IDS.UNKNOWN;
        if (!sand && !(bank&&(uncertain||softBankGround(material)))) continue;
        const x=(col+.5-ax)*mx,y=(row+.5-ay)*my;
        const t=Math.min(1,Math.max(0,(x*dx+y*dy)/lengthSquared));
        const d2=(x-t*dx)**2+(y-t*dy)**2;
        if(d2>=reachSquared)continue;
        if(coast)classes[at]=LAND_SURFACE_IDS.BEACH;
        const dampReach=sand?SAND_MOISTURE_REACH_METERS:uncertain?SHORT_BANK_MOISTURE_REACH_METERS:bank;
        if(d2>=dampReach**2)continue;
        const damp=sand&&d2<DAMP_SAND_METERS**2 ? DAMP_SAND_BIT : 0;
        const strength=Math.round(LAND_COVER_TEXEL.maxMoisture*(1-Math.sqrt(d2)/dampReach));
        moisture[at]=Math.max(moisture[at]!,damp|strength);
      }
    }
  }
  return moisture;
}

/** Rasterise physical cover on the existing terrain UVs. The source core
 * owns each texel. Regional covers and explicit material tags overlay broad
 * cover classes. Estimates only fill gaps, preserving mapped green and water. */
export function buildLandCover(cell: EnvironmentCell, id: WorldCellId,
  regional: readonly LandCoverArea[] = [], inferred: readonly LandCoverArea[] = [],
  water: readonly HydroFootprint[] = [],
  effectiveWater?: readonly Pick<WaterPrimitive, 'polygon' | 'bounds'>[],
  survey?: (u: number, v: number) => number,
  streetGround: readonly StreetGroundArea[] = [], parkingRows:readonly ParkingRow[] = [],
  urbanGround = false): LandCoverTexture | null {
  const size=LAND_COVER_SIZE, scale=2**id.level, priorities=new Uint8Array(size*size);
  const classes=new Uint8Array(size*size);
  const courts: { rings:Polygon; bounds:readonly [number,number,number,number]; priority:number; layout:readonly number[] }[]=[];
  const x=(u:number):number=>(u*scale-id.x)*size;
  const y=(v:number):number=>(v*scale-id.y)*size;
  const uvBounds=(bounds:ExactBox):readonly [number,number,number,number]=>[
    rasterIndex(x(value(bounds.west))),rasterIndex(y(value(bounds.north))),
    rasterIndex(x(value(bounds.east))),rasterIndex(y(value(bounds.south))),
  ];
  const center=(id.x+.5)/scale;
  const localFrontages=streetGround.filter(({bounds:[w,n,e,s]})=>{
    const shift=Math.round(center-(w+e)/2);
    return x(w+shift)<size&&x(e+shift)>0&&y(n)<size&&y(s)>0;
  });
  const reserves: {rings:Polygon; mask:readonly [number,number,number,number]; water:boolean}[]=[];
  let intersectionCount=0, frontageIntersections=0, painted=false;

  const raster=(rings:Polygon, color:number, priority:number, mask:readonly [number,number,number,number],
    output=classes, ranks=priorities, excluded?:Uint8Array, exclusionLevel=1):boolean=>{
    const [west,north,east,south]=mask;
    if (north>=south||west>=east) return true;
    const rows:number[][]=Array.from({length:south-north},()=>[]);
    for(const ring of rings)for(let i=0;i<ring.length;i++){
      const [ax,ay]=ring[i]!,[bx,by]=ring[(i+1)%ring.length]!;
      if(ay===by)continue;
      const start=Math.max(north,rasterIndex(Math.min(ay,by)));
      const end=Math.min(south,rasterIndex(Math.max(ay,by)));
      for(let row=start;row<end;row++){
        if(ranks!==priorities||excluded){if(++frontageIntersections>MAX_FRONTAGE_INTERSECTIONS)return false;}
        else if(++intersectionCount>MAX_INTERSECTIONS)return false;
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
          if(ranks[at]!>=priority||(excluded&&excluded[at]!>=exclusionLevel))continue;
          ranks[at]=priority;
          output[at]=color;
          painted ||= output===classes&&color!==LAND_SURFACE_IDS.UNKNOWN;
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
    if((localFrontages.length||urbanGround)&&(NATURAL_ZONES.has(attributes.use)||attributes.wetland||attributes.water==='WATER_AREA')){
      const bounds=uvBounds(mask);
      for(const polygon of shape.polygons)reserves.push({
        rings:polygon.map(ring=>ring.map(point=>[x(value(point.u)),y(value(point.v))] as const)),
        mask:bounds,water:attributes.wetland||attributes.water==='WATER_AREA'});
    }
    if(effectiveWater && attributes.water==='WATER_AREA')continue;
    const sport=sportForPitch(attributes.sourceClass,attributes.sourceType);
    let surface:number=LAND_SURFACE_IDS[attributes.cover];
    if (attributes.coverAuthority!=='surface-tag') {
      const type=attributes.sourceType;
      if (attributes.cover==='CROPS' && type==='vineyard') surface=LAND_SURFACE_IDS.VINEYARD;
      if (attributes.cover==='CROPS' && type==='orchard') surface=LAND_SURFACE_IDS.ORCHARD;
      if (attributes.cover==='SAND' && type==='beach') surface=LAND_SURFACE_IDS.BEACH;
      if (attributes.cover==='SAND' && (type==='dune'||type==='sand_dunes')) surface=LAND_SURFACE_IDS.DUNE;
      if (attributes.cover==='ICE' && type==='snow') surface=LAND_SURFACE_IDS.SNOW;
      if (sport==='football') surface=LAND_SURFACE_IDS.FOOTBALL;
      if (sport==='basketball') surface=LAND_SURFACE_IDS.BASKETBALL;
      if (sport==='tennis'||sport==='volleyball') surface=LAND_SURFACE_IDS.CONCRETE;
    }
    const surfaceLot=attributes.use==='PARKING'&&attributes.sourceType==='surface';
    const color=attributes.water==='WATER_AREA'?LAND_SURFACE_IDS.WATER:attributes.wetland?LAND_SURFACE_IDS.WETLAND:
      surface||(surfaceLot?LAND_SURFACE_IDS.ASPHALT:LAND_SURFACE_IDS.UNKNOWN);
    if(!color)continue;
    const priority=attributes.water==='WATER_AREA'?127:attributes.wetland?116:
      attributes.coverAuthority==='surface-tag'?64+color:surface?32+color:color+1;
    const bounds=uvBounds(mask);
    for(const polygon of shape.polygons){
      const rings=polygon.map(ring=>ring.map(point=>[x(value(point.u)),y(value(point.v))] as const));
      if(!raster(rings,color,priority,bounds))return null;
      if (sport && polygon[0] && courts.length < SPORT_COURTS.maxPerCell) {
        const court=sportCourtFrame(polygon[0].map(p=>[value(p.u),value(p.v)] as const),sport);
        if (court) courts.push({rings,bounds,priority,layout:sportCourtTileParameters(court,id)});
      }
      if(surface&&hardscape(color)&&!protectHoles(rings,bounds))return null;
    }
  }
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
  if(survey)for(let row=0;row<size;row++)for(let col=0;col<size;col++){
    const at=(size-1-row)*size+col;
    // Fine-grained classification refines broad zones. Tagged and surveyed
    // polygons, their cutouts, and mapped water keep their existing priority.
    if(priorities[at]!>=64 || priorities[at]===24 ||
      classes[at]===LAND_SURFACE_IDS.FOOTBALL || classes[at]===LAND_SURFACE_IDS.BASKETBALL) continue;
    const color=survey((id.x+(col+.5)/size)/scale,(id.y+(row+.5)/size)/scale);
    if(Number.isInteger(color)&&color>0&&color<COLORS.length){
      classes[at]=color;
      priorities[at]=62;
      painted=true;
    }
  }
  for(const area of inferred)if(!cover(area,1+LAND_SURFACE_IDS[area.cover]))break;
  const moisture=water.length ? shoreMoisture(classes,id,water) : undefined;
  if (urbanGround) {
    // Unknown ground and inferred stone paving in this district read as
    // concrete. Protect natural reserves and mapped surface tags.
    const reserved=new Uint8Array(size*size), ranks=new Uint8Array(size*size);
    for (const {rings,mask} of reserves) raster(rings,1,1,mask,reserved,ranks);
    for(let i=0;i<classes.length;i++){
      if(!reserved[i]&&!moisture?.[i]&&(classes[i]===0&&priorities[i]===0||
          classes[i]===LAND_SURFACE_IDS.PAVERS&&priorities[i]!<21)){
        classes[i]=LAND_SURFACE_IDS.CONCRETE;
        priorities[i]=2;
        painted=true;
      }
    }
  }
  const waterMasks=(effectiveWater??[]).flatMap(({polygon,bounds})=>{
    const mask=uvBounds(bounds);
    return mask[0]>=mask[2]||mask[1]>=mask[3] ? [] :
      [{rings:[polygon.map(point=>[x(value(point.u)),y(value(point.v))] as const)],mask,water:true}];
  });
  if(localFrontages.length){
    const full=[0,0,size,size] as const, exclusion=new Uint8Array(size*size), ranks=new Uint8Array(size*size);
    for(const mask of waterMasks)reserves.push(mask);
    if(reserves.every(({rings,mask,water})=>raster(rings,water?2:1,water?2:1,mask,exclusion,ranks))){
      // Respect the mapped reserve and keep one raster sample clear along the
      // certified bank. Existing surveyed quays keep their higher authority.
      for(let i=0;i<ranks.length;i++){
        if(moisture?.[i])exclusion[i]=2;
        if(ranks[i]!==2)continue;
        if(i%size>0)exclusion[i-1]=2;
        if(i%size+1<size)exclusion[i+1]=2;
        if(i>=size)exclusion[i-size]=2;
        if(i+size<ranks.length)exclusion[i+size]=2;
      }
      for(const area of localFrontages){
        const rings=area.rings.map(ring=>ring.map(([u,v])=>[x(u+Math.round(center-u)),y(v)] as const));
        const color=LAND_SURFACE_IDS[area.cover];
        // A mapped cutout blocks estimates, but a separate mapped path can cross it.
        const tagged=area.pavementAuthority==='surface-tag';
        const exclusionLevel=tagged?2:1;
        if(area.pavementAuthority){
          const holes=rings.slice(1);
          if(!holes.every(hole=>raster([hole],LAND_SURFACE_IDS.UNKNOWN,21,full,classes,priorities,exclusion,exclusionLevel)))break;
        }
        const priority=tagged?23:area.pavementAuthority?22:area.cover==='ASPHALT'?1:2;
        if(!raster(rings,color,priority,full,classes,priorities,exclusion,exclusionLevel))break;
      }
    }
  }
  // The certified mesh owns the visible waterline. Preserve the land colour
  // beneath the coarser wet classifier, which can straddle the actual bank.
  const substrate=waterMasks.length ? classes.slice() : classes;
  for(const {rings,mask} of waterMasks){
    if(!raster(rings,LAND_SURFACE_IDS.WATER,127,mask))return null;
  }
  if(!painted&&!moisture?.some(Boolean))return null;
  const rgba=new Uint8Array(size*size*4);
  const bareGround=nearMakkah(center,(id.y+.5)/scale,4500)?[155,136,118]:COLORS[0];
  const dampSand=COLORS[LAND_SURFACE_IDS.WET_SAND];
  const dampBank=[.74,.81,.76] as const;
  for(let i=0;i<classes.length;i++){
    const surface=substrate[i]!, wet=moisture?.[i]??0, level=wet&(DAMP_SAND_BIT-1);
    if((wet&DAMP_SAND_BIT)!==0&&classes[i]!==LAND_SURFACE_IDS.WATER)classes[i]=LAND_SURFACE_IDS.WET_SAND;
    const color=surface===0?bareGround:COLORS[surface]!,offset=i*4;
    for(let channel=0;channel<3;channel++){
      const tone=color[channel]!;
      const dampTone=sandGround(surface)?dampSand[channel]!:tone*dampBank[channel]!;
      rgba[offset+channel]=tone+Math.round((dampTone-tone)*level/LAND_COVER_TEXEL.maxMoisture);
    }
    rgba[offset+3]=level||surface!==classes[i]
      ? surface|(level<<LAND_COVER_TEXEL.moistureShift) : LAND_COVER_TEXEL.opaque;
  }
  const parkingPaint=parkingRowsForCell(parkingRows,id);
  const paintOnPaving=parkingPaint&&classes.some(s=>s===LAND_SURFACE_IDS.ASPHALT||s===LAND_SURFACE_IDS.CONCRETE||s===LAND_SURFACE_IDS.PAVERS);
  const texture:LandCoverTexture={cellKey:cell.cellKey,size,rgba,materialIds:classes,...(paintOnPaving?{parkingPaint}:{})};
  if (courts.length) {
    priorities.fill(0);
    const mask=new Uint8Array(size*size);
    for (const [index,court] of courts.entries()) raster(court.rings,index+1,court.priority,court.bounds,mask);
    for (let i=0; i<mask.length; i++) {
      if (classes[i]===LAND_SURFACE_IDS.WATER || classes[i]===LAND_SURFACE_IDS.WETLAND) mask[i]=0;
    }
    if (mask.some(Boolean)) return {...texture,
      sportCourts:{mask,layouts:Float32Array.from(courts.flatMap(court=>court.layout))}};
  }
  return texture;
}
