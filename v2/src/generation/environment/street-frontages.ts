import type { BuildingFootprint } from '../buildings/model.js';
import { inRing } from '../hydro/conditioned-elevation.js';
import { cross2, signedArea } from '../roads/convex.js';
import type { Point2 } from '../roads/convex.js';
import { metricAt } from '../roads/footprint.js';
import type { DecodedRoadTile } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import type { LandCoverArea } from './land-cover.js';
import type { EnvironmentTile } from './model.js';

type Bounds = readonly [west:number,north:number,east:number,south:number];
export interface StreetGroundArea extends LandCoverArea {
  readonly bounds: Bounds;
  readonly pavementAuthority?: 'surface-tag' | 'mapped-footprint';
  readonly pedestrianPlaza?: true;
}
export function mappedPedestrianPlazas(areas: readonly StreetGroundArea[] = []) {
  return areas.filter(area=>area.pedestrianPlaza).map(area=>area.rings);
}
export type PlazaNeighbour = Pick<BuildingFootprint,'id'|'outer'|'holes'>;

/** Retain adjoining outlines that could obstruct a mapped entrance. */
export function plazaNeighbourFootprints(areas:readonly StreetGroundArea[], adjacent:readonly BuildingFootprint[],
  budget=128*1024, owned:readonly BuildingFootprint[]=[]):{footprints:PlazaNeighbour[];bytes:number}|null {
  const approachReach=9;
  const boxes=areas.filter(area=>area.pedestrianPlaza).map(({bounds:[w,n,e,s]}):Bounds=>{
    const [mx,my]=metricAt([(w+e)/2,(n+s)/2]);
    return [w-approachReach/mx,n-approachReach/my,e+approachReach/mx,s+approachReach/my];
  });
  for(const building of owned)for(const {position:[u,v]} of building.mappedEntrances??[]){
    const [mx,my]=metricAt([u,v]);
    boxes.push([u-4/mx,v-4/my,u+4/mx,v+4/my]);
  }
  return retainNeighbourFootprints(boxes,adjacent,budget);
}

/** Reuse the tiles already loaded for roads and relief. Only homes whose
 * frontage can cross the source-tile boundary need additional obstacles. */
export function residentialApproachNeighbours(tile:{z:number;x:number;y:number},owned:readonly BuildingFootprint[],
  adjacent:readonly BuildingFootprint[],budget:number){
  const scale=2**tile.z, west=tile.x/scale,north=tile.y/scale,east=(tile.x+1)/scale,south=(tile.y+1)/scale;
  const boxes:Bounds[]=[];
  for(const building of owned){
    if(building.kind!=='residential'||building.minHeightMeters!==undefined||building.outer.length<3||
      ![undefined,'unknown','residential'].includes(building.groundFloorUse))continue;
    const [w,n,e,s]=bounds(building.outer),[mx,mz]=metricAt([(w+e)*.5,(n+s)*.5]);
    const box=[w-3.2/mx,n-3.2/mz,e+3.2/mx,s+3.2/mz] as const;
    if(box[0]<west||box[1]<north||box[2]>east||box[3]>south)boxes.push(box);
  }
  return retainNeighbourFootprints(boxes,adjacent,budget);
}

function retainNeighbourFootprints(boxes:readonly Bounds[],adjacent:readonly BuildingFootprint[],budget:number){
  const footprints:PlazaNeighbour[]=[];
  let bytes=0;
  if(boxes.length)for(const {id,outer,holes,minHeightMeters} of adjacent){
    if(minHeightMeters!==undefined)continue;
    const [w,n,e,s]=bounds(outer);
    if(!boxes.some(box=>{
      const shift=Math.round((box[0]+box[2]-w-e)/2);
      return overlaps(box,[w+shift,n,e+shift,s]);
    }))continue;
    bytes+=128+id.length*2+48*(outer.length+holes.reduce((sum,hole)=>sum+hole.length,0));
    if(bytes>budget)return null;
    footprints.push({id,outer,holes});
  }
  return {footprints,bytes};
}
interface Building {
  readonly source: BuildingFootprint;
  readonly rings: readonly (readonly Point2[])[];
  readonly box: Bounds;
  readonly area: number;
}
interface Street {
  readonly a: Point2;
  readonly axis: Point2;
  readonly length: number;
  readonly box: Bounds;
  readonly width: number;
  readonly penalty: number;
}
interface Wall {
  readonly a: Point2;
  readonly tangent: Point2;
  readonly outward: Point2;
  readonly length: number;
}
interface Band {
  readonly ring: readonly Point2[];
  readonly box: Bounds;
  readonly score: number;
  readonly cover: 'PAVERS' | 'CONCRETE';
}

const MAX_FRONTAGES = 512;
const MAX_PARKING_LOTS = 48;
const MAX_AISLE_SAMPLES = 4096;
const MAX_SPAN_METERS = 192;
const BIN_METERS = 28;
const GROUND_STREETS = new Set(['PRIMARY','SECONDARY','TERTIARY','STREET','PEDESTRIAN','FOOTWAY','SERVICE']);
const PUBLIC_FRONTS = new Set(['civic','cultural','education','healthcare','religious']);
const PARKING_AISLES = new Set(['service:parking_aisle','parking_aisle']);
const min = Math.min, max = Math.max;
const sub = (a: Point2,b: Point2): Point2 => [a[0]-b[0],a[1]-b[1]];
const dot = (a: Point2,b: Point2) => a[0]*b[0]+a[1]*b[1];
const along = (a: Point2,b: Point2,t: number): Point2 => [a[0]+b[0]*t,a[1]+b[1]*t];

function bounds(ring: readonly Point2[]): Bounds {
  let w=Infinity,n=Infinity,e=-Infinity,s=-Infinity;
  for(const [x,y] of ring){w=min(w,x);n=min(n,y);e=max(e,x);s=max(s,y);}
  return [w,n,e,s];
}

function overlaps(a: Bounds,b: Bounds): boolean {
  return a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];
}

function spatialBins<T extends {box:Bounds}>(items: readonly T[], span: Point2) {
  const width=Math.ceil(span[0]/BIN_METERS),height=Math.ceil(span[1]/BIN_METERS);
  const bins: T[][]=Array.from({length:width*height},()=>[]);
  const wrap=(box: Bounds, visit:(bin:T[])=>void)=>{
    const [west,north,east,south]=box;
    for(let y=max(0,Math.floor(north/BIN_METERS));y<=min(height-1,Math.floor(south/BIN_METERS));y++){
      for(let x=max(0,Math.floor(west/BIN_METERS));x<=min(width-1,Math.floor(east/BIN_METERS));x++)visit(bins[y*width+x]!);
    }
  };
  for(const item of items)wrap(item.box,bin=>bin.push(item));
  return (box: Bounds) => {
    const result=new Set<T>();
    wrap(box,bin=>{for(const item of bin)result.add(item);});
    return result;
  };
}

function crosses(a: Point2,b: Point2,c: Point2,d: Point2): boolean {
  return cross2(a,b,c)*cross2(a,b,d)<0&&cross2(c,d,a)*cross2(c,d,b)<0;
}

function obstructed(band: Band, owner: Building, neighbours: ReadonlySet<Building>): boolean {
  for(const building of neighbours){
    if(building===owner||!overlaps(band.box,building.box))continue;
    const [outer,...holes]=building.rings;
    if(band.ring.some(p=>inRing(p,outer!)&&!holes.some(hole=>inRing(p,hole))))return true;
    for(let i=0;i<outer!.length;i++){
      const a=outer![i]!,b=outer![(i+1)%outer!.length]!;
      if(inRing(a,band.ring))return true;
      for(let j=0;j<band.ring.length;j++)if(crosses(a,b,band.ring[j]!,band.ring[(j+1)%band.ring.length]!))return true;
    }
  }
  return false;
}

function streetBand({a,tangent,outward,length}: Wall,street: Street,reach: number,cover: Band['cover']): Band|null {
  const {axis}=street;
  const roadSpan=dot(axis,tangent);
  if(Math.abs(roadSpan)<.84*street.length)return null;
  const projected=dot(sub(street.a,a),tangent);
  const from=max(.16,min(projected,projected+roadSpan)),to=min(length-.16,max(projected,projected+roadSpan));
  if(to-from<min(3.2,length*.42))return null;
  const distance=(alongWall: number)=>dot(sub(along(street.a,axis,(alongWall-projected)/roadSpan),a),outward);
  const left=distance(from)-street.width*.5,right=distance(to)-street.width*.5;
  if(min(left,right)<.55||max(left,right)>reach)return null;
  const start=along(a,tangent,from),end=along(a,tangent,to);
  const ring=[along(start,outward,.04),along(end,outward,.04),along(end,outward,right+.24),along(start,outward,left+.24)];
  return {ring,box:bounds(ring),cover,score:(left+right)*.5+street.penalty-min(20,to-from)*.10};
}

/** Observed surface streets and ground-level façades support a bounded strip.
 * The owner source tile supplies both ends in the detailed and distant views. */
export function inferStreetFrontages(footprints: readonly BuildingFootprint[],
  tile: Pick<DecodedRoadTile,'z'|'x'|'y'|'extent'|'features'>): StreetGroundArea[] {
  const {z,x,y,extent}=tile,n=2**z;
  if(z<15||!extent||!footprints.length)return [];
  const [mx,my]=metricAt([(x+.5)/n,(y+.5)/n]);
  const span:Point2=[mx/n,my/n];
  const local=([u,v]:Point2):Point2=>[(u*n-x)*span[0],(v*n-y)*span[1]];
  const world=([a,b]:Point2):Point2=>[(x+a/span[0])/n,(y+b/span[1])/n];
  const roadPoint=([a,b]:Point2):Point2=>[a*span[0]/extent,b*span[1]/extent];
  const streets:Street[]=[];
  for(const {attributes,lines} of tile.features){
    if(attributes.structure!=='ground'||attributes.layer!==null&&attributes.layer!==0||
      attributes.access==='restricted'||attributes.surface==='unpaved'||
      attributes.sourceClass.endsWith('_link')||attributes.pedestrianRole==='crossing'||!GROUND_STREETS.has(attributes.category))continue;
    const pedestrian=attributes.category==='FOOTWAY'||attributes.category==='PEDESTRIAN';
    if(attributes.category==='FOOTWAY'&&attributes.pedestrianRole!=='sidewalk'&&attributes.surface!=='paved')continue;
    if(attributes.category==='SERVICE'&&!['service','service:parking_aisle','parking_aisle'].includes(attributes.sourceType))continue;
    const style=resolveRoadSurfaceStyle(attributes);
    if(!style||style.material==='earth')continue;
    const penalty=pedestrian ? 0 : attributes.category==='SERVICE' ? 2 : 1;
    for(const line of lines)for(let i=1;i<line.length;i++){
      const a=roadPoint(line[i-1]!),b=roadPoint(line[i]!);
      const axis=sub(b,a),length=Math.hypot(...axis);
      if(length>=1)streets.push({a,axis,length,width:style.widthMeters,box:bounds([a,b]),penalty});
    }
  }
  if(!streets.length)return [];
  const ground:Building[]=footprints.filter(b=>b.minHeightMeters===undefined&&b.outer.length>=3).map(source=>{
    const rings=[source.outer,...source.holes].map(ring=>ring.map(local));
    return {source,rings,box:bounds(rings[0]!),area:Math.abs(signedArea(rings[0]!))};
  });
  const roadNear=spatialBins(streets,span),buildingNear=spatialBins(ground,span);
  const result:StreetGroundArea[]=[];
  const forms=ground.sort((a,b)=>a.source.id.localeCompare(b.source.id));
  for(const building of forms){
    const {source,rings,area,box:[west,north,east,south]}=building;
    const work=source.neighborhood==='industrial'||source.neighborhood==='commercial';
    if(!(work||source.neighborhood==='compact'||source.groundFloorUse==='retail'||PUBLIC_FRONTS.has(source.use??source.kind))||
      area<32||max(east-west,south-north)>MAX_SPAN_METERS)continue;
    const reach=work ? 16 : 9;
    const cover=source.neighborhood==='industrial'?'CONCRETE':'PAVERS';
    const margin=reach+12,roads=roadNear([west-margin,north-margin,east+margin,south+margin]);
    const ring=rings[0]!,winding=Math.sign(signedArea(ring));
    if(!winding)continue;
    let best:Band|null=null;
    for(let i=0;i<ring.length;i++){
      if(source.entryEdge!==undefined&&source.entryEdge!==i)continue;
      const a=ring[i]!,b=ring[(i+1)%ring.length]!;
      const edge=sub(b,a),length=Math.hypot(...edge);
      if(length<3.6)continue;
      const tangent:Point2=[edge[0]/length,edge[1]/length];
      const wall:Wall={a,tangent,outward:[winding*tangent[1],-winding*tangent[0]],length};
      const query:Bounds=[min(a[0],b[0])-margin,min(a[1],b[1])-margin,max(a[0],b[0])+margin,max(a[1],b[1])+margin];
      for(const road of roads){
        if(!overlaps(query,road.box))continue;
        const band=streetBand(wall,road,reach,cover);
        if(!band||best&&band.score>=best.score||band.box[0]<0||band.box[1]<0||band.box[2]>span[0]||band.box[3]>span[1])continue;
        if(!obstructed(band,building,buildingNear(band.box)))best=band;
      }
    }
    if(best){
      const ring=best.ring.map(world);
      result.push({cover:best.cover,rings:[ring],bounds:bounds(ring)});
      if(result.length>=MAX_FRONTAGES)break;
    }
  }
  return result;
}

/** An ambiguous parking polygon gains a surface only from a ground-level
 * parking aisle inside it. Explicit surfaces are resolved by land cover. */
export function inferParkingSurfaces(tile: Pick<DecodedRoadTile,'z'|'x'|'y'|'extent'|'features'>,
  layers: EnvironmentTile['layers']): StreetGroundArea[] {
  const {z,x,y,extent}=tile,n=2**z;
  if(z<15||!extent)return [];
  const land=layers.find(layer=>layer.name==='landuse');
  if(!land)return [];
  const lots=land.features.filter(({attributes:a})=>a.use==='PARKING'&&a.cover==='UNKNOWN'&&
    (a.sourceType===''||a.sourceType==='parking'));
  if(!lots.length)return [];
  const [mx,my]=metricAt([(x+.5)/n,(y+.5)/n]);
  const span:Point2=[mx/n,my/n];
  const point=([a,b]:Point2,extent:number):Point2=>[a*span[0]/extent,b*span[1]/extent];
  const world=([a,b]:Point2):Point2=>[(x+a/span[0])/n,(y+b/span[1])/n];
  const samples:{p:Point2;box:Bounds;weight:number}[]=[];
  for(const {attributes:a,lines} of tile.features){
    if(a.structure!=='ground'||a.layer!==null&&a.layer!==0||a.surface==='unpaved'||!PARKING_AISLES.has(a.sourceType))continue;
    for(const line of lines)for(let i=1;i<line.length;i++){
      const start=point(line[i-1]!,extent),end=point(line[i]!,extent),axis=sub(end,start);
      const length=Math.hypot(...axis),count=Math.ceil(length/3);
      if(samples.length+count>MAX_AISLE_SAMPLES)return [];
      for(let j=0;j<count;j++){
        const p=along(start,axis,(j+.5)/count);
        samples.push({p,box:[p[0],p[1],p[0],p[1]],weight:length/count});
      }
    }
  }
  if(!samples.length)return [];
  const aisleNear=spatialBins(samples,span);
  const result:StreetGroundArea[]=[];
  for(const {paths} of lots){
    const polygons:Point2[][][]=[];
    for(const path of paths){
      const ring=path.map(p=>point(p,land.extent));
      if(signedArea(ring)>0)polygons.push([ring]);
      else polygons.at(-1)?.push(ring);
    }
    for(const [outer,...holes] of polygons){
      if(!outer||outer.length+holes.reduce((sum,hole)=>sum+hole.length,0)>192)continue;
      const box=bounds(outer);
      let linkedMetres=0;
      for(const {p,weight} of aisleNear(box)){
        if(inRing(p,outer)&&!holes.some(hole=>inRing(p,hole)))linkedMetres+=weight;
        if(linkedMetres>=6)break;
      }
      if(linkedMetres<6)continue;
      const rings=[outer,...holes].map(ring=>ring.map(world));
      result.push({cover:'ASPHALT',rings,bounds:bounds(rings[0]!)});
      if(result.length>=MAX_PARKING_LOTS)return result;
    }
  }
  return result;
}
