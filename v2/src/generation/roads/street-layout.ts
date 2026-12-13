import { cross2 } from './convex.js';
import type { Point2, ConvexPolygon } from './convex.js';
import type { RoadFootprint } from './footprint.js';
import type { RoadEdge } from './model.js';
import { ROAD_MATERIAL_MODE } from './surface-style.js';
import type { RoadSurfaceStyle } from './surface-style.js';

export const ROAD_SIDEWALK_WIDTH_METERS = 1.65;
export const CURB_HEIGHT_METERS = .12;
const CURB_WIDTH_METERS = .16;
const CROSSING_WIDTH_METERS = 2.8;
const RAMP_LENGTH_METERS = 1.6;
const MAX_LANDING_GAP_METERS = 3.8;

export interface StreetDetailsOptions {
  readonly streetDetails: true;
  readonly crossingPoints?: readonly StreetCrossingPoint[];
  readonly crossings?: readonly StreetCrossingMarking[];
  readonly paintOnly?: boolean;
  /** Polygon surveys precede inferred axis ribbons, including at junctions. */
  readonly surveyed?: readonly RoadFootprint[];
  /** Real residential streets use a fallback when no explicit path is nearby. */
  readonly inferSidewalks?: boolean;
  readonly inferPrimarySidewalks?: boolean;
  readonly denseSidewalks?: boolean;
  /** Bounds a detailed attempt before it has to fall back to painted streets. */
  readonly roadAndColliderBudgetBytes?: number;
  readonly frontageAreas?: readonly ConvexPolygon[];
  readonly settFrontages?: readonly ConvexPolygon[];
  /** Shared platforms stay flush with the road and rail surfaces. */
  readonly levelRoadAreas?: readonly ConvexPolygon[];
}
export interface StreetSegment {
  readonly edge: RoadEdge;
  readonly style: RoadSurfaceStyle;
  readonly a: Point2;
  readonly b: Point2;
}
interface Axis {
  readonly length: number;
  readonly along: Point2;
  readonly across: Point2;
  readonly place: (along: number, across: number) => Point2;
  readonly measure: (point: Point2) => Point2;
}
export interface StreetCrossingTrace { readonly key: string; readonly a: Point2; readonly b: Point2; }
export interface StreetCrossingPoint { readonly u: number; readonly v: number; }
export interface StreetCrossingMarking extends StreetCrossingTrace {
  readonly polygon: ConvexPolygon;
  readonly projection: NonNullable<RoadFootprint['paintProjection']>;
}
interface WalkEnd { readonly points: readonly Point2[]; readonly height: number; }
interface WalkLanding extends WalkEnd {
  readonly key: string;
  readonly center: Point2;
  readonly outward: Point2;
}
interface StreetEnd {
  readonly key: string;
  readonly point: Point2;
  readonly angle: number;
  left?: WalkEnd;
  right?: WalkEnd;
}
type Append = (key: string, polygon: ConvexPolygon, style: RoadSurfaceStyle,
  projection?: RoadFootprint['paintProjection'], heightAt?: RoadFootprint['heightAt']) => void;

function axisAt(a: Point2, b: Point2, metricAt: (p: Point2) => Point2): Axis {
  const [mx, my] = metricAt([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  const x = (b[0] - a[0]) * mx, y = (b[1] - a[1]) * my;
  const length = Math.hypot(x, y), tx = x / length, ty = y / length;
  const along: Point2 = [tx * mx, ty * my], across: Point2 = [-ty * mx, tx * my];
  return {length, along, across,
    place: (s, t) => [a[0] + (s * tx - t * ty) / mx, a[1] + (s * ty + t * tx) / my],
    measure: p => [(p[0] - a[0]) * along[0] + (p[1] - a[1]) * along[1],
      (p[0] - a[0]) * across[0] + (p[1] - a[1]) * across[1]],
  };
}
function box(axis: Axis, a: number, b: number, c: number, d: number): ConvexPolygon {
  return [axis.place(a, c), axis.place(b, c), axis.place(b, d), axis.place(a, d)];
}
const clamp = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));
const PAVEMENT_COLOR: RoadSurfaceStyle['color'] = [.285, .273, .25];
const CURB_COLOR: RoadSurfaceStyle['color'] = [.43, .408, .369];

function pavement(widthMeters: number, priority: number, curb = false): RoadSurfaceStyle {
  return {widthMeters, widthProvenance: 'estimated', material: 'paved-path', materialProvenance: 'estimated',
    color: curb ? CURB_COLOR : PAVEMENT_COLOR, priority, paintMode: curb ? ROAD_MATERIAL_MODE.curb : 8};
}

function rampStations(axis: Axis, offset: number, crossings: readonly StreetCrossingTrace[]): readonly number[] {
  const stations: number[] = [];
  for (const crossing of crossings) {
    const [sa, ta] = axis.measure(crossing.a), [sb, tb] = axis.measure(crossing.b);
    const transverse = tb - ta;
    if (Math.abs(transverse) < .3 || offset < Math.min(ta, tb) - 2 || offset > Math.max(ta, tb) + 2) continue;
    const station = sa + (sb - sa) * clamp((offset - ta) / transverse, 0, 1);
    if (station >= -4 && station <= axis.length + 4) stations.push(station);
  }
  return stations;
}

function sidewalk(key: string, axis: Axis, low: number, high: number, priority: number,
  crossings: readonly StreetCrossingTrace[], append: Append, overlaps: (a: Point2, b: Point2) => boolean,
  from = 0, to = axis.length, end?: (at: number, points: readonly Point2[], height: number) => void,
  crossingEnds: readonly number[] = []): void {
  const middle = (low + high) / 2, crossingsAt = [...rampStations(axis, middle, crossings),...crossingEnds];
  const stationEdges = new Set([from, to]);
  const flat = CROSSING_WIDTH_METERS / 2, fade = flat + RAMP_LENGTH_METERS;
  for (const crossing of crossingsAt) for (const edge of [-fade, -flat, flat, fade]) {
    const station = crossing + edge;
    if (station > from && station < to) stationEdges.add(station);
  }
  const breaks = [...stationEdges].sort((a, b) => a - b);
  const top = pavement(high - low, priority), curb = pavement(high - low, priority, true);
  const pavingProjection = {origin: axis.place(0, low + CURB_WIDTH_METERS), along: axis.along, across: axis.across};
  const boundaries = [low, low + CURB_WIDTH_METERS, high - CURB_WIDTH_METERS, high];
  const rise = (s: number): number => crossingsAt.reduce((height, at) =>
    Math.min(height, CURB_HEIGHT_METERS * clamp((Math.abs(s - at) - flat) / RAMP_LENGTH_METERS, 0, 1)), CURB_HEIGHT_METERS);
  if(end)for (const station of [from, to])end(station, boundaries.map(t => axis.place(station, t)), rise(station));
  for (let i = 1; i < breaks.length; i++) {
    const a = breaks[i - 1]!, b = breaks[i]!;
    const ha = rise(a), hb = rise(b);
    if (!overlaps(axis.place(a, middle), axis.place(b, middle))) continue;
    for (let strip = 0; strip < 3; strip++) {
      const c = boundaries[strip]!, d = boundaries[strip + 1]!;
      const heightAt = ha === 0 && hb === 0 ? undefined : (point: Point2): number => {
        const [s, t] = axis.measure(point);
        const elevation = ha + (hb - ha) * clamp((s - a) / (b - a), 0, 1);
        const factor = strip === 0 ? (t - c) / (d - c) : strip === 2 ? (d - t) / (d - c) : 1;
        return elevation * clamp(factor, 0, 1);
      };
      append(`walk/${key}/${i}/${strip}`, box(axis, a, b, c, d), strip === 1 ? top : curb,
        pavingProjection, heightAt);
    }
  }
}

function appendWalkStrip(key:string,sections:readonly WalkEnd[],append:Append):void {
  const triangle=(id:string,points:readonly [Point2,Point2,Point2],height:readonly [number,number,number],curb:boolean)=>{
    const [p,q,r]=points,determinant=cross2(p,q,r);
    if(Math.abs(determinant)<1e-18)return;
    const heightAt=height.some(h=>h>0)?(point:Point2):number=>{
      const wq=cross2(p,point,r)/determinant,wr=cross2(p,q,point)/determinant;
      return clamp(height[0]*(1-wq-wr)+height[1]*wq+height[2]*wr,0,CURB_HEIGHT_METERS);
    }:undefined;
    append(id,points,pavement(ROAD_SIDEWALK_WIDTH_METERS,1.2,curb),undefined,heightAt);
  };
  for(let j=1;j<sections.length;j++){
    const left=sections[j-1]!,right=sections[j]!;
    const a=[0,left.height,left.height,0],b=[0,right.height,right.height,0];
    for(let i=0;i<3;i++){
      const id=`${key}/${j-1}/${i}`;
      triangle(`${id}/0`,[left.points[i]!,left.points[i+1]!,right.points[i]!],[a[i]!,a[i+1]!,b[i]!],i!==1);
      triangle(`${id}/1`,[left.points[i+1]!,right.points[i+1]!,right.points[i]!],[a[i+1]!,b[i+1]!,b[i]!],i!==1);
    }
  }
}

function connectSidewalks(before: StreetEnd, after: StreetEnd, metricAt: (p: Point2) => Point2, append: Append): void {
  const a = before.right, b = after.left;
  if (!a || !b) return;
  const key = `walk/joint/${before.key}/${after.key}`;
  const [x, y] = before.point, [mx, my] = metricAt(before.point);
  const relative = (p: Point2): Point2 => [(p[0] - x) * mx, (p[1] - y) * my];
  const [ax, ay] = relative(a.points[0]!), [bx, by] = relative(b.points[0]!);
  const start = Math.atan2(ay, ax), turn = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
  const count = Math.ceil(Math.abs(turn) / (Math.PI / 10));
  if (count === 0 || Math.abs(turn) < .01) return;
  const sections = Array.from({length: count + 1}, (_, i) => {
    const progress = i / count, angle = start + turn * progress;
    const points: readonly Point2[] = i === 0 ? a.points : i === count ? b.points : a.points.map((p, j) => {
      const r1 = Math.hypot(...relative(p)), r2 = Math.hypot(...relative(b.points[j]!));
      const radius = r1 + (r2 - r1) * progress;
      return [x + radius * Math.cos(angle) / mx, y + radius * Math.sin(angle) / my];
    });
    return {points,height:a.height+(b.height-a.height)*progress};
  });
  appendWalkStrip(key,sections,append);
}

function walkLanding(key:string,axis:Axis,direction:number,points:readonly Point2[],height:number):WalkLanding {
  return {key,points,height,center:[(points[0]![0]+points[3]![0])*.5,(points[0]![1]+points[3]![1])*.5],
    outward:[axis.along[0]*direction,axis.along[1]*direction]};
}

function connectLandings(mapped:readonly WalkLanding[], inferred:readonly WalkLanding[],
  metricAt:(p:Point2)=>Point2,append:Append):void {
  const candidates=mapped.flatMap(from=>{
    const [mx,my]=metricAt(from.center);
    return inferred.flatMap(to=>{
      const dx=to.center[0]-from.center[0],dy=to.center[1]-from.center[1];
      const gap=Math.hypot(dx*mx,dy*my);
      // The short approach must leave each endpoint in the forward half-plane.
      // Requiring both ends to face the join keeps parallel paths separate.
      if(gap<.15||gap>MAX_LANDING_GAP_METERS||
        dx*from.outward[0]+dy*from.outward[1]<gap*.3||
        -(dx*to.outward[0]+dy*to.outward[1])<gap*.3)return [];
      const order=(end:WalkEnd)=>cross2(from.center,to.center,end.points[0]!)<
        cross2(from.center,to.center,end.points[3]!)?end:{...end,points:[...end.points].reverse()};
      const a=order(from),b=order(to);
      const perimeter=[a.points[0]!,a.points[3]!,b.points[3]!,b.points[0]!];
      const turns=perimeter.map((p,i)=>cross2(p,perimeter[(i+1)%4]!,perimeter[(i+2)%4]!));
      if(!turns.every(t=>t>0)&&!turns.every(t=>t<0))return [];
      return [{from,to,gap,sections:[a,b]}];
    });
  }).sort((a,b)=>a.gap-b.gap||a.from.key.localeCompare(b.from.key)||a.to.key.localeCompare(b.to.key));
  const used=new Set<string>();
  for(const {from,to,sections} of candidates){
    if(used.has(from.key)||used.has(to.key))continue;
    appendWalkStrip(`walk/landing/${from.key}/${to.key}`,sections,append);
    used.add(from.key);
    used.add(to.key);
  }
}

/** Explicit crossing traces win over their point duplicates. These polygons
 * describe paint, so they never claim a strip of terrain by themselves. */
export function streetCrossingMarkings(segments: readonly StreetSegment[], crossingPoints: readonly StreetCrossingPoint[],
  near: (p: Point2) => Point2, overlaps: (a: Point2, b: Point2) => boolean,
  metricAt: (p: Point2) => Point2, observed: readonly StreetCrossingTrace[] = []): readonly StreetCrossingMarking[] {
  const asphalt = segments.filter(s => s.style.material === 'asphalt' && s.edge.attributes.structure === 'ground');
  const surveys = observed.map(({key,a,b}) => ({key,a:near(a),b:near(b)})).filter(({a,b}) => overlaps(a,b));
  const surveyedAxes = surveys.map(({a,b}) => axisAt(a,b,metricAt));
  const mappedCrossings = segments.filter(s => s.edge.attributes.pedestrianRole === 'crossing').flatMap(s => {
    if (surveyedAxes.some(axis => [s.a,s.b].every(point => {
      const [along,across] = axis.measure(point);
      return along >= -.8 && along <= axis.length + .8 && Math.abs(across) <= .8;
    }))) return [];
    const {length} = axisAt(s.a, s.b, metricAt);
    return length >= .2 && length <= 35 ? [{key: s.edge.key, a: s.a, b: s.b}] : [];
  });
  const traces = [...surveys,...mappedCrossings];
  const crossings: StreetCrossingTrace[] = [...traces];
  const carriageways = asphalt.map(s => ({segment: s, axis: axisAt(s.a, s.b, metricAt)}));
  const pointKeys = new Set<string>();
  for (const point of crossingPoints) {
    if (!Number.isFinite(point.u) || !Number.isFinite(point.v) || point.u < 0 || point.u > 1 || point.v < 0 || point.v > 1) continue;
    const p = near([point.u, point.v]);
    if (!overlaps(p, p)) continue;
    const key = `point/${p[0]}/${p[1]}`;
    if (pointKeys.has(key)) continue;
    pointKeys.add(key);
    if (traces.some(c => {
      const axis = axisAt(c.a, c.b, metricAt), [along, across] = axis.measure(p);
      return along >= -1.5 && along <= axis.length + 1.5 && Math.abs(across) < 1.5;
    })) continue;
    let closest: {axis: Axis; station: number; width: number} | undefined, distance = Infinity;
    for (const {segment, axis} of carriageways) {
      const [station, across] = axis.measure(p), clamped = clamp(station, 0, axis.length);
      const d = Math.hypot(station - clamped, across), width = segment.style.widthMeters;
      if (d > Math.min(width / 2 + 1, 4) || d >= distance) continue;
      closest = {axis, station: clamped, width};
      distance = d;
    }
    if (!closest) continue;
    const {axis, station, width} = closest;
    const a = axis.place(station, -width / 2), b = axis.place(station, width / 2);
    crossings.push({key, a, b});
  }
  return crossings.map(({key, a, b}) => {
    const axis = axisAt(a, b, metricAt), half = CROSSING_WIDTH_METERS / 2;
    return {key, a, b, polygon: box(axis, 0, axis.length, -half, half),
      projection: {origin: a, along: axis.along, across: [axis.across[0] / half, axis.across[1] / half] as Point2}};
  }).sort((a, b) => a.key.localeCompare(b.key));
}

interface Span { readonly from: number; readonly to: number; }

/** Project a convex frontage onto a line parallel to the street. */
function frontageSpan(area: ConvexPolygon, axis: Axis, offset: number): Span | null {
  const points=area.map(axis.measure);
  let first=Infinity,last=-Infinity;
  for(let i=0;i<points.length;i++){
    const [a,c]=points[i]!,[b,d]=points[(i+1)%points.length]!;
    if(c===d||offset<Math.min(c,d)||offset>Math.max(c,d))continue;
    const station=a+(b-a)*(offset-c)/(d-c);
    first=Math.min(first,station);
    last=Math.max(last,station);
  }
  const from=Math.max(0,first),to=Math.min(axis.length,last);
  return to>from+.2?{from,to}:null;
}

function emitUnmappedWalks(supported: readonly Span[], mapped: readonly Span[],
  emit: (from: number, to: number) => void): void {
  const merged: {from:number;to:number}[]=[];
  for(const span of [...supported].sort((a,b)=>a.from-b.from)){
    const previous=merged.at(-1);
    if(previous&&span.from<=previous.to)previous.to=Math.max(previous.to,span.to);
    else merged.push({...span});
  }
  for(const {from,to} of merged){
    let start=from;
    for(const span of mapped){
      if(span.to<=start)continue;
      if(span.from>=to)break;
      if(span.from>start+.2)emit(start,span.from);
      start=Math.max(start,span.to);
    }
    if(to>start+.2)emit(start,to);
  }
}

/** Mapped sidewalks win over the inferred walks beside a carriageway.
 * Crossings lower the curb independently of paint clipping. */
export function appendStreetDetails(segments: readonly StreetSegment[], options: StreetDetailsOptions,
  near: (p: Point2) => Point2, overlaps: (a: Point2, b: Point2) => boolean,
  metricAt: (p: Point2) => Point2, append: Append): void {
  const mappedSidewalks = segments.filter(s => s.edge.attributes.pedestrianRole === 'sidewalk');
  const crossings = options.crossings ?? streetCrossingMarkings(segments, options.crossingPoints ?? [], near, overlaps, metricAt);
  const crossingEnds=segments.filter(({edge:{attributes}})=>attributes.pedestrianRole==='crossing'&&
    attributes.structure==='ground'&&attributes.access!=='restricted'&&attributes.surface!=='unpaved')
    .flatMap(({a,b})=>[a,b]);
  const mappedLandings:WalkLanding[]=[], inferredLandings:WalkLanding[]=[];
  for (const segment of mappedSidewalks) {
    const axis = axisAt(segment.a, segment.b, metricAt), half = segment.style.widthMeters / 2;
    const publicWalk=segment.edge.attributes.structure==='ground'&&segment.edge.attributes.access!=='restricted'&&
      segment.style.material==='paved-path';
    // In a dense block a mapped walking line can run along the shopfront.
    // Keep that paving level and let the carriageway supply the curb.
    if(options.denseSidewalks&&publicWalk){
      append(`walk/${segment.edge.key}/level`,box(axis,0,axis.length,-half,half),pavement(half*2,1.15));
      continue;
    }
    const ends = publicWalk&&crossingEnds.length ? [0,axis.length].filter(end=>crossingEnds.some(point=>{
      const [station,offset]=axis.measure(point);
      return Math.hypot(station-end,offset)<=.3;
    })) : [];
    sidewalk(segment.edge.key,axis,-half,half,1.45,crossings,append,overlaps,0,axis.length,(at,points,height)=>{
      if(ends.includes(at))mappedLandings.push(walkLanding(`${segment.edge.key}/${at}`,axis,at===0?-1:1,points,height));
    },ends);
  }
  if (options.inferSidewalks === false) return;
  const frontages=(options.frontageAreas??[]).flatMap(area=>{
    const ring=area.map(near),xs=ring.map(p=>p[0]),ys=ring.map(p=>p[1]);
    return overlaps([Math.min(...xs),Math.min(...ys)],[Math.max(...xs),Math.max(...ys)])?[ring]:[];
  });
  const levelRoads=(options.levelRoadAreas??[]).map(area=>area.map(near));
  const carriageways = segments
    .filter(s => s.style.material === 'asphalt' && s.edge.attributes.structure === 'ground')
    .map(segment => ({segment, axis: axisAt(segment.a, segment.b, metricAt)}));
  const junctions = new Map<string, Map<string, StreetEnd>>();
  for (const {segment, axis} of carriageways) {
    const attr = segment.edge.attributes;
    const fullWalk = attr.category === 'STREET' && attr.sourceType === 'residential' ||
      options.inferPrimarySidewalks && attr.category === 'PRIMARY' ||
      options.denseSidewalks && attr.access!=='restricted' && !attr.sourceClass.endsWith('_link') &&
        ['PRIMARY','SECONDARY','TERTIARY','STREET'].includes(attr.category);
    const eligibleFrontage = frontages.length && attr.access!=='restricted' && !attr.sourceClass.endsWith('_link') &&
      (['PRIMARY','SECONDARY','TERTIARY','STREET'].includes(attr.category)||attr.category==='SERVICE'&&attr.sourceType==='service');
    if(!fullWalk&&!eligibleFrontage)continue;
    const half = segment.style.widthMeters / 2;
    for (const sign of [-1, 1]) {
      const center = (half + ROAD_SIDEWALK_WIDTH_METERS / 2) * sign;
      const mappedSpans = mappedSidewalks.flatMap(path => {
        const attr=path.edge.attributes;
        if(options.denseSidewalks&&attr.structure==='ground'&&attr.access!=='restricted'&&
           path.style.material==='paved-path')return [];
        const [a, c] = axis.measure(path.a), [b, d] = axis.measure(path.b);
        if (Math.abs(b - a) <= Math.abs(d - c) || Math.min(c, d) > center + 1.8 || Math.max(c, d) < center - 1.8) return [];
        const from = Math.max(0, Math.min(a, b) - .35), to = Math.min(axis.length, Math.max(a, b) + .35);
        return to > from ? [{from, to}] : [];
      });
      for (const area of levelRoads) {
        const span=frontageSpan(area,axis,center);
        if(span)mappedSpans.push(span);
      }
      mappedSpans.sort((a,b)=>a.from-b.from);
      const inner = half * sign, outer = (half + ROAD_SIDEWALK_WIDTH_METERS) * sign;
      const low = Math.min(inner, outer), high = Math.max(inner, outer), key = `${segment.edge.key}/${sign}`;
      const collectEnd = (at: number, points: readonly Point2[], height: number): void => {
        if(at!==0&&at!==axis.length)return;
        const direction = at === 0 ? 1 : -1, point = at === 0 ? segment.a : segment.b;
        if (!overlaps(point, point)) return;
        const node = point.join(','), ends = junctions.get(node) ?? new Map<string, StreetEnd>();
        const entry = ends.get(segment.edge.key) ?? {key: `${node}/${segment.edge.key}`, point,
          angle: Math.atan2(axis.along[1] * direction, axis.along[0] * direction)};
        entry[sign === direction ? 'right' : 'left'] = {height, points: sign === 1 ? points : [...points].reverse()};
        ends.set(segment.edge.key, entry);
        junctions.set(node, ends);
      };
      const supported=fullWalk?[{from:0,to:axis.length}]:frontages.flatMap(area=>{
        // Check the walk's outside edge so a narrow setback cannot put the
        // new paving inside the building that supplied the evidence.
        const span=frontageSpan(area,axis,outer);
        const curb=frontageSpan(area,axis,inner);
        if(!span||!curb)return [];
        const from=Math.max(span.from,curb.from),to=Math.min(span.to,curb.to);
        return to>from+.2?[{from,to}]:[];
      });
      emitUnmappedWalks(supported,mappedSpans,(from,to)=>
        sidewalk(`${key}/${from}`,axis,low,high,1.25,crossings,append,overlaps,from,to,(at,points,height)=>{
          collectEnd(at,points,height);
          if(eligibleFrontage&&mappedLandings.length)inferredLandings.push(walkLanding(
            `${key}/${at}`,axis,at===from?-1:1,points,height));
        }));
    }
  }
  for (const ends of junctions.values()) {
    const sorted = [...ends.values()].sort((a, b) => a.angle - b.angle || a.key.localeCompare(b.key));
    if (sorted.length < 2) continue;
    for (let i = 0; i < sorted.length; i++) connectSidewalks(sorted[i]!, sorted[(i + 1) % sorted.length]!, metricAt, append);
  }
  connectLandings(mappedLandings,inferredLandings,metricAt,append);
}
