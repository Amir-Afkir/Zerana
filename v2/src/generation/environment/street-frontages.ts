import type { BuildingFootprint } from '../buildings/model.js';
import { inRing } from '../hydro/conditioned-elevation.js';
import { cross2, intersectConvex, signedArea } from '../roads/convex.js';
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
  readonly streetFrontage?: true;
  readonly stoneSetts?: true;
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

/** A fence panel may straddle a render cell or the underlying source tile. */
export function fenceNeighbourFootprints({z,x,y}:{z:number;x:number;y:number}, adjacent:readonly BuildingFootprint[],budget:number){
  if(!adjacent.length||budget<=0)return null;
  const scale=2**z,w=x/scale,n=y/scale,e=(x+1)/scale,s=(y+1)/scale;
  const [mx,mz]=metricAt([(w+e)*.5,(n+s)*.5]),u=3/mx,v=3/mz;
  return retainNeighbourFootprints([[w-u,n-v,w+u,s+v],[e-u,n-v,e+u,s+v],
    [w-u,n-v,e+u,n+v],[w-u,s-v,e+u,s+v]],adjacent,budget);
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
  readonly parkingAisle: boolean;
  readonly stoneSetts: boolean;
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
  readonly cover: 'PAVERS' | 'CONCRETE';
  readonly stoneSetts?: boolean;
}
interface StreetBand extends Band {
  readonly side: -1 | 1;
  readonly from: number;
  readonly to: number;
}
interface FrontageEnd {
  readonly wall: Point2;
  readonly verge: Point2;
  readonly cost: number;
  readonly stoneSetts: boolean;
}

const MAX_FRONTAGES = 512;
const MAX_FRONTAGE_GAP = 1.8;
const MAX_CORNER_GAP = 6;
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

function obstructed(band: Band, owner: Building | null, neighbours: ReadonlySet<Building>): boolean {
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

function streetBand({a,tangent,outward,length}: Wall,street: Street,reach: number,cover: Band['cover']): StreetBand|null {
  const {axis,stoneSetts}=street;
  const roadSpan=dot(axis,tangent);
  if(Math.abs(roadSpan)<(stoneSetts?.72:.84)*street.length)return null;
  const projected=dot(sub(street.a,a),tangent);
  const endClearance=stoneSetts?.025:.16;
  const from=max(endClearance,min(projected,projected+roadSpan)),to=min(length-endClearance,max(projected,projected+roadSpan));
  if(to-from<min(stoneSetts?.85:3.2,length*.42,Math.abs(roadSpan)*.75))return null;
  const distance=(alongWall: number)=>dot(sub(along(street.a,axis,(alongWall-projected)/roadSpan),a),outward);
  const left=distance(from)-street.width*.5,right=distance(to)-street.width*.5;
  if(min(left,right)<(stoneSetts?.25-street.width*.5:.55)||max(left,right)>reach)return null;
  const start=along(a,tangent,from),end=along(a,tangent,to);
  const near=stoneSetts?-.025:.04;
  const nearStart=along(start,outward,near),nearEnd=along(end,outward,near);
  // Where the road already overlaps a wall, finish the other end of the band
  // instead of rejecting the whole frontage. The road surface owns the overlap.
  const roadStart=along(start,outward,max(.045,left+.24)),roadEnd=along(end,outward,max(.045,right+.24));
  const ring=roadSpan>0?[nearStart,nearEnd,roadEnd,roadStart]:[nearEnd,nearStart,roadStart,roadEnd];
  const station=(point: Point2)=>dot(sub(point,street.a),axis)/street.length;
  return {ring,box:bounds(ring),cover,stoneSetts,side:cross2(street.a,along(street.a,axis,1),start)>0?1:-1,
    from:station(ring[3]!),to:station(ring[2]!)};
}

/** Match street-facing spans on both sides of each surface road. Adjacent
 * façades on the same side close short gaps; the source core owns the result. */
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
      if(length>=1)streets.push({a,axis,length,width:style.widthMeters,box:bounds([a,b]),penalty,
        parkingAisle:PARKING_AISLES.has(attributes.sourceType),stoneSetts:attributes.pedestrianFinish==='stone-setts'});
    }
  }
  if(!streets.length)return [];
  const ground:Building[]=footprints.filter(b=>b.minHeightMeters===undefined&&b.outer.length>=3).map(source=>{
    const rings=[source.outer,...source.holes].map(ring=>ring.map(local));
    return {source,rings,box:bounds(rings[0]!),area:Math.abs(signedArea(rings[0]!))};
  });
  const roadNear=spatialBins(streets,span),buildingNear=spatialBins(ground,span);
  const result:StreetGroundArea[]=[];
  const core: readonly Point2[]=[[0,0],[span[0],0],span,[0,span[1]]];
  const coreBounds:Bounds=[0,0,span[0],span[1]];
  const accepted=new Map<Street,{left:StreetBand[];right:StreetBand[]}>();
  const emit=(band:Band)=>{
    if(result.length>=MAX_FRONTAGES||!overlaps(band.box,coreBounds))return;
    const clipped=band.box[0]>=0&&band.box[1]>=0&&band.box[2]<=span[0]&&band.box[3]<=span[1]
      ? band.ring : intersectConvex(band.ring,core);
    if(clipped.length<3)return;
    const ring=clipped.map(([u,v])=>world([min(span[0],max(0,u)),min(span[1],max(0,v))]));
    result.push({cover:band.cover,rings:[ring],bounds:bounds(ring),streetFrontage:true,
      ...(band.stoneSetts ? {stoneSetts:true as const} : {})});
  };
  // Identified paving should not lose its frontage to inferred bands elsewhere
  // in the source tile when the raster budget is reached.
  const measured=streets.some(street=>street.stoneSetts) ?
    new Set(ground.filter(({box:[w,n,e,s]})=>{
      const box:Bounds=[w-9,n-9,e+9,s+9];
      return [...roadNear(box)].some(street=>street.stoneSetts&&overlaps(street.box,box));
    })) : undefined;
  const forms=ground.sort((a,b)=>Number(!!measured?.has(b))-Number(!!measured?.has(a))||a.source.id.localeCompare(b.source.id));
  for(const building of forms){
    const {source,rings,area,box:[west,north,east,south]}=building;
    const work=source.neighborhood==='industrial'||source.neighborhood==='commercial';
    if(!(work||source.neighborhood==='compact'||source.groundFloorUse==='retail'||PUBLIC_FRONTS.has(source.use??source.kind))||
      area<32||max(east-west,south-north)>MAX_SPAN_METERS)continue;
    const reach=work ? 16 : 9;
    const cover:Band['cover']=source.neighborhood==='industrial'||source.regionCode==='US-CA'?'CONCRETE':'PAVERS';
    const margin=reach+12,roads=roadNear([west-margin,north-margin,east+margin,south+margin]);
    const ring=rings[0]!,winding=Math.sign(signedArea(ring));
    if(!winding)continue;
    const corners=ring.map(()=>({incoming:undefined as FrontageEnd|undefined,outgoing:undefined as FrontageEnd|undefined}));
    for(let i=0;i<ring.length;i++){
      const next=(i+1)%ring.length,a=ring[i]!,b=ring[next]!;
      const edge=sub(b,a),length=Math.hypot(...edge);
      if(length<1.1)continue;
      const tangent:Point2=[edge[0]/length,edge[1]/length];
      const wall:Wall={a,tangent,outward:[winding*tangent[1],-winding*tangent[0]],length};
      const query:Bounds=[min(a[0],b[0])-margin,min(a[1],b[1])-margin,max(a[0],b[0])+margin,max(a[1],b[1])+margin];
      const candidates=[...roads].filter(road=>overlaps(query,road.box)).sort((a,b)=>a.penalty-b.penalty);
      for(const road of candidates){
        if(length<3.6&&!road.stoneSetts)continue;
        const band=streetBand(wall,road,reach,cover);
        if(!band||!overlaps(band.box,[-MAX_FRONTAGE_GAP,-MAX_FRONTAGE_GAP,span[0]+MAX_FRONTAGE_GAP,span[1]+MAX_FRONTAGE_GAP])||
          obstructed(band,building,buildingNear(band.box)))continue;
        const sides=accepted.get(road)??{left:[],right:[]};
        const side=band.side===1?sides.left:sides.right;
        side.push(band);
        accepted.set(road,sides);
        emit(band);
        if(result.length>=MAX_FRONTAGES)return result;
        if(road.parkingAisle)continue;
        for(const [wall,verge] of [[band.ring[0]!,band.ring[3]!],[band.ring[1]!,band.ring[2]!]] as const){
          const station=dot(sub(wall,a),tangent),incoming=station>length*.5;
          const distance=incoming?length-station:station;
          if(distance>.65)continue;
          const corner=corners[incoming?next:i]!,key=incoming?'incoming':'outgoing';
          const cost=Math.hypot(...sub(verge,wall))+road.penalty*.25+distance;
          if(!corner[key]||cost<corner[key]!.cost)corner[key]={wall,verge,cost,stoneSetts:road.stoneSetts};
        }
      }
    }
    // Both adjoining walls must already reach the corner. Close only the
    // small exterior wedge between their established paved frontages.
    for(let i=0;i<ring.length;i++){
      const {incoming,outgoing}=corners[i]!,corner=ring[i]!;
      if(!incoming||!outgoing||Math.hypot(...sub(incoming.verge,outgoing.verge))>MAX_CORNER_GAP||
        winding*cross2(ring[(i+ring.length-1)%ring.length]!,corner,ring[(i+1)%ring.length]!)<=0)continue;
      const edge=[incoming.wall,incoming.verge,outgoing.verge,outgoing.wall];
      if(edge.slice(1).some((end,j)=>winding*cross2(corner,edge[j]!,end)<-.001))continue;
      const joins=edge.slice(1).map((end,j)=>{
        const ring=[corner,edge[j]!,end];
        return {ring,box:bounds(ring),cover,stoneSetts:incoming.stoneSetts&&outgoing.stoneSetts};
      }).filter(join=>Math.abs(signedArea(join.ring))>.002);
      if(joins.length&&joins.every(join=>!obstructed(join,building,buildingNear(join.box)))){
        for(const join of joins)emit(join);
      }
    }
  }
  for(const {left,right} of accepted.values())for(const side of [left,right]){
    let previous:StreetBand|undefined;
    for(const next of side.sort((a,b)=>a.from-b.from||b.to-a.to)){
      if(previous&&next.from>previous.to&&next.from-previous.to<=MAX_FRONTAGE_GAP&&next.cover===previous.cover){
        const [dx,dy]=sub(next.ring[0]!,previous.ring[1]!);
        if(Math.hypot(dx,dy)<=MAX_FRONTAGE_GAP){
          const ring=[previous.ring[1]!,next.ring[0]!,next.ring[3]!,previous.ring[2]!];
          const join={ring,box:bounds(ring),cover:next.cover,stoneSetts:next.stoneSetts===true};
          if(!obstructed(join,null,buildingNear(join.box)))emit(join);
        }
      }
      if(!previous||next.to>previous.to)previous=next;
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
