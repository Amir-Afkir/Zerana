import { metricAt } from '../roads/footprint.js';
import { signedArea } from '../roads/convex.js';
import { inRing } from '../hydro/conditioned-elevation.js';
import { value } from '../roads/exact.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import type { RoadGraph } from '../roads/model.js';

type Point = readonly [number, number];
export type Parcel = readonly (readonly Point[])[];
export const MAX_PARCEL_FENCE_PANELS = 56;
type Bounds = readonly [west:number,north:number,east:number,south:number];

export interface ParcelFrontage {
  readonly a: Point;
  readonly b: Point;
  readonly lot: Parcel;
  readonly inward: number;
  readonly mappedAccess: boolean;
}

export function parcelPerimeter(lot: Parcel, [west,north,east,south]: Bounds) {
  const ring=lot[0]??[],inward=Math.sign(signedArea(ring));
  if(!inward)return [];
  const [mx,mz]=metricAt([(west+east)/2,(north+south)/2]);
  // Whole cadastral parcels can include extensive land behind a residence.
  const area=Math.abs(signedArea(ring))*mx*mz;
  if(area<45||area>2500)return [];
  return ring.flatMap((a,i)=>{
    const b=ring[(i+1)%ring.length]!;
    if(Math.max(a[0],b[0])<west-1/mx||Math.min(a[0],b[0])>east+1/mx||
      Math.max(a[1],b[1])<north-1/mz||Math.min(a[1],b[1])>south+1/mz)return [];
    return [{a,b,lot,inward}];
  });
}

/** Match an inhabited exterior edge to a street or to a separate access lane.
 * The lane must run along the outside, with its centre outside the property.
 * Crossing roads count as access evidence, never as parallel frontage. */
export function parcelFrontages(lots: ReadonlySet<Parcel>, roads: RoadGraph | undefined,
  [west,north,east,south]: Bounds): ParcelFrontage[] {
  if (!roads || !lots.size) return [];
  const [mx,mz]=metricAt([(west+east)/2,(north+south)/2]);
  const project=([u,v]:Point):Point=>[(u-west)*mx,(v-north)*mz];
  const lanes=roads.edges.flatMap(edge=>{
    const {attributes}=edge;
    if(attributes.structure!=='ground'||!['PRIMARY','SECONDARY','TERTIARY','STREET','SERVICE','TRACK','FOOTWAY','PEDESTRIAN'].includes(attributes.category)||
      attributes.pedestrianRole) return [];
    const a:Point=[value(edge.a.u),value(edge.a.v)],b:Point=[value(edge.b.u),value(edge.b.v)];
    if(Math.max(a[0],b[0])<west-14/mx||Math.min(a[0],b[0])>east+14/mx||
      Math.max(a[1],b[1])<north-14/mz||Math.min(a[1],b[1])>south+14/mz)return [];
    const style=resolveRoadSurfaceStyle(attributes);
    if(!style)return [];
    return [{a:project(a),b:project(b),reach:style.widthMeters*.5+4.2}];
  });
  if(!lanes.length)return [];
  const result:ParcelFrontage[]=[];
  const owners=[...lots];
  for(const lot of owners){
    const ring=lot[0];
    if(!ring||ring.length<3)continue;
    const inward=Math.sign(signedArea(ring));
    if(!inward)continue;
    for(let i=0;i<ring.length;i++){
      const a=ring[i]!,b=ring[(i+1)%ring.length]!;
      if(Math.max(a[0],b[0])<west-1/mx||Math.min(a[0],b[0])>east+1/mx||
        Math.max(a[1],b[1])<north-1/mz||Math.min(a[1],b[1])>south+1/mz)continue;
      const [x,z]=project(a),[u,v]=project(b),length=Math.hypot(u-x,v-z);
      if(length<4.8)continue;
      const dx=(u-x)/length,dz=(v-z)/length;
      const outside=(p:Point)=>((p[0]-x)*dz-(p[1]-z)*dx)*inward;
      const along=(p:Point)=>(p[0]-x)*dx+(p[1]-z)*dz;
      let parallel=false,mappedAccess=false;
      for(const lane of lanes){
        const oa=outside(lane.a),ob=outside(lane.b),sa=along(lane.a),sb=along(lane.b);
        const projected=Math.abs(sb-sa),across=Math.abs(ob-oa);
        if(across>projected&&Math.min(oa,ob)<.65&&Math.max(oa,ob)>-.65){
          const station=sa+(sb-sa)*Math.max(0,Math.min(1,-oa/(ob-oa)));
          if(station>=-.5&&station<=length+.5)mappedAccess=true;
        }
        if(projected<across*2||Math.min(oa,ob)>lane.reach||Math.max(oa,ob)<.65)continue;
        const low=Math.max(0,Math.min(sa,sb)),high=Math.min(length,Math.max(sa,sb));
        if(high-low<Math.min(3,length*.4))continue;
        const station=(low+high)*.5,t=(station-sa)/(sb-sa);
        const distance=oa+(ob-oa)*t;
        if(distance<.65||distance>lane.reach)continue;
        const road:Point=[west+(lane.a[0]+(lane.b[0]-lane.a[0])*t)/mx,
          north+(lane.a[1]+(lane.b[1]-lane.a[1])*t)/mz];
        if(parcelContains(road,lot))continue;
        const verge:Point=[a[0]+(b[0]-a[0])*station/length+dz*inward*.6/mx,
          a[1]+(b[1]-a[1])*station/length-dx*inward*.6/mz];
        if(owners.some(other=>other!==lot&&parcelContains(verge,other)))continue;
        parallel=true;
      }
      if(parallel)result.push({a,b,lot,inward,mappedAccess});
    }
  }
  return result;
}

export function parcelContains(point: Point, parcel: Parcel): boolean {
  const [outer,...holes]=parcel;
  return !!outer&&inRing(point,outer)&&!holes.some(hole=>inRing(point,hole));
}

/** Split a crossing at every boundary before checking the interior of each
 * span. Endpoints alone miss the opening in a concave lot or an inner court. */
export function parcelContainsSegment(a: Point, b: Point, parcel: Parcel): boolean {
  if(!parcelContains(a,parcel)||!parcelContains(b,parcel))return false;
  return parcelSegmentSpans(a,b,parcel).every(point=>parcelContains(point,parcel));
}

export function parcelIntersectsSegment(a: Point, b: Point, parcel: Parcel): boolean {
  return parcelContains(a,parcel)||parcelContains(b,parcel)||
    parcelSegmentSpans(a,b,parcel).some(point=>parcelContains(point,parcel));
}

function parcelSegmentSpans(a: Point, b: Point, parcel: Parcel): Point[] {
  const dx=b[0]-a[0],dy=b[1]-a[1],stations=[0,1];
  for(const ring of parcel)for(let i=0;i<ring.length;i++){
    const [x,y]=ring[i]!,[w,z]=ring[(i+1)%ring.length]!;
    const ux=w-x,uy=z-y,det=dx*uy-dy*ux;
    if(det===0)continue;
    const px=x-a[0],py=y-a[1],t=(px*uy-py*ux)/det,s=(px*dy-py*dx)/det;
    if(t>0&&t<1&&s>=0&&s<=1)stations.push(t);
  }
  stations.sort((x,y)=>x-y);
  return stations.slice(1).map((t,i)=>{
    const mid=(stations[i]!+t)*.5;
    return [a[0]+mid*dx,a[1]+mid*dy];
  });
}

/** Two overlapping records can describe separate legal lots. In that case
 * there is no unique parcel for the footprint. */
export function parcelForFootprint(outline: readonly Point[], parcels: readonly Parcel[]): Parcel | undefined {
  if(outline.length<3)return undefined;
  let match:Parcel|undefined;
  for(const parcel of parcels){
    if(!outline.every(point=>parcelContains(point,parcel)))continue;
    if(!outline.every((point,i)=>parcelContainsSegment(point,outline[(i+1)%outline.length]!,parcel)))continue;
    // A footprint can completely cover a small excluded land parcel.
    if(parcel.slice(1).some(hole=>hole[0]&&inRing(hole[0],outline)))continue;
    if(match)return undefined;
    match=parcel;
  }
  return match;
}

/** A mapped wall can overhang the legal boundary slightly. Attribute it only
 * when virtually all the footprint has a single owner and no second claim. */
export function residentialParcelForFootprint(outline: readonly Point[], parcels: readonly Parcel[]): Parcel | undefined {
  const exact=parcelForFootprint(outline,parcels);
  if(exact||outline.length<3||!parcels.length)return exact;
  const us=outline.map(p=>p[0]),vs=outline.map(p=>p[1]);
  const west=Math.min(...us),east=Math.max(...us),north=Math.min(...vs),south=Math.max(...vs);
  const nearby=parcels.filter(([ring])=>ring?.length&&Math.max(...ring.map(p=>p[0]))>west&&
    Math.min(...ring.map(p=>p[0]))<east&&Math.max(...ring.map(p=>p[1]))>north&&Math.min(...ring.map(p=>p[1]))<south);
  if(!nearby.length)return undefined;
  const samples:Point[]=[];
  for(let i=0;i<9;i++)for(let j=0;j<9;j++){
    const point:Point=[west+(east-west)*(i+.5)/9,north+(south-north)*(j+.5)/9];
    if(inRing(point,outline))samples.push(point);
  }
  if(samples.length<18)return undefined;
  const owners=nearby.map(lot=>({lot,area:samples.filter(point=>parcelContains(point,lot)).length/samples.length}));
  const match=owners.find(owner=>owner.area>=.92);
  return match&&owners.every(owner=>owner===match||owner.area<=.06)?match.lot:undefined;
}

/** A cadastral fence candidate requires oppositely facing sides of two
 * parcels. Accept different vertex subdivisions along the same boundary. */
export function sharedParcelEdges(parcels: readonly Parcel[],
  [west,north,east,south]: Bounds): readonly (readonly [Point,Point])[] {
  const [mx,my]=metricAt([(west+east)/2,(north+south)/2]);
  const cmp=(a:Point,b:Point)=>a[0]-b[0]||a[1]-b[1];
  const edges:{a:Point;b:Point;side:number;owner:number}[]=[];
  for(const [owner,[ring]] of parcels.entries()){
    if(!ring||ring.length<3)continue;
    const side=Math.sign(signedArea(ring));
    if(!side)continue;
    for(let i=0;i<ring.length;i++){
      const start=ring[i]!,end=ring[(i+1)%ring.length]!,order=cmp(start,end);
      if(!order||Math.max(start[0],end[0])<west||Math.min(start[0],end[0])>east||
        Math.max(start[1],end[1])<north||Math.min(start[1],end[1])>south)continue;
      if(edges.length>=1024)return [];
      edges.push(order<0?{a:start,b:end,side,owner}:{a:end,b:start,side:-side,owner});
    }
  }
  edges.sort((a,b)=>cmp(a.a,b.a)||cmp(a.b,b.b));
  const shared=new Map<string,readonly [Point,Point]>();
  const offset=.055;
  for(const [i,edge] of edges.entries()){
    const {a,b}=edge,dx=(b[0]-a[0])*mx,dy=(b[1]-a[1])*my,length=Math.hypot(dx,dy);
    if(length<.7)continue;
    const station=([u,v]:Point)=>((u-a[0])*mx*dx+(v-a[1])*my*dy)/length;
    const distance=([u,v]:Point)=>Math.abs((u-a[0])*mx*dy-(v-a[1])*my*dx)/length;
    for(let j=i+1;j<edges.length;j++){
      const other=edges[j]!;
      if(other.a[0]>b[0]+offset/mx)break;
      if(edge.owner===other.owner||edge.side===other.side||distance(other.a)>offset||distance(other.b)>offset)continue;
      const start=station(other.a),end=station(other.b);
      const low=Math.min(start,end),high=Math.max(start,end);
      if(Math.min(length,high)-Math.max(0,low)<.7)continue;
      const at=(d:number):Point=>[a[0]+(b[0]-a[0])*d/length,a[1]+(b[1]-a[1])*d/length];
      const p=low<=0?a:at(low),q=high>=length?b:at(high);
      const key=[...p,...q].map(value=>Math.round(value*2**38)).join('/');
      shared.set(key,[p,q]);
      if(shared.size>=256)return [...shared.values()];
    }
  }
  return [...shared.values()];
}

/** Metre coordinates along the longest observed edge, shared by every child cell. */
export function parcelFrame(ring: readonly Point[]) {
  if (ring.length<3) return null;
  const origin=ring[0]!, [mx,mz]=metricAt(origin);
  let ax=0, az=0, longest=0;
  for (let i=0;i<ring.length;i++) {
    const a=ring[i]!, b=ring[(i+1)%ring.length]!;
    const dx=(b[0]-a[0])*mx, dz=(b[1]-a[1])*mz, length=Math.hypot(dx,dz);
    if (length>longest) { longest=length; ax=dx/length; az=dz/length; }
  }
  if (longest<.1) return null;
  if (ax<0 || (ax===0 && az<0)) { ax=-ax; az=-az; }
  const project=([u,v]:Point):Point=> {
    const x=(u-origin[0])*mx, z=(v-origin[1])*mz;
    return [x*ax+z*az,-x*az+z*ax];
  };
  const world=(a:number,b:number):Point=>[origin[0]+(a*ax-b*az)/mx,origin[1]+(a*az+b*ax)/mz];
  let a0=Infinity,a1=-Infinity,b0=Infinity,b1=-Infinity;
  for (const p of ring) {
    const [a,b]=project(p);
    a0=Math.min(a0,a); a1=Math.max(a1,a); b0=Math.min(b0,b); b1=Math.max(b1,b);
  }
  return {a0,a1,b0,b1,project,world,bearing:Math.atan2(ax,az)};
}
