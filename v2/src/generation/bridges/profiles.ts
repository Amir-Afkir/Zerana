import { geodeticRadians } from '../../geo/geodetic.js';
import type { WorldCellId } from '../../geo/cell-scheme.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { meters } from '../../geo/units.js';
import { HydroConditionedElevationSource, inRing, metricFactors } from '../hydro/conditioned-elevation.js';
import type { Point2, WaterSurfaceProfile } from '../hydro/conditioned-elevation.js';
import { pointKey, value, wrap } from '../roads/exact.js';
import type { RoadPoint } from '../roads/exact.js';
import type { BridgeStructuralStyle, RoadAttributes, RoadEdge, RoadGraph } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import type { TerrainHeightSource } from '../terrain/elevation-source.js';

export interface BridgeStation {
  readonly u: number;
  readonly v: number;
  readonly heightMeters: number;
  readonly distanceMeters: number;
}

export interface BridgeSupport {
  readonly u: number;
  readonly v: number;
  readonly heightMeters: number;
  readonly baseHeightMeters: number;
}

export interface BridgeProfile {
  readonly key: string;
  readonly attributes: RoadAttributes;
  readonly widthMeters: number;
  readonly roadwayWidthMeters?: number;
  readonly sidewalkWidthsMeters?: readonly [negativeSide: number, positiveSide: number];
  readonly parapetSides?: readonly (-1 | 1)[];
  readonly markedRoadway?: false;
  readonly thicknessMeters: number;
  readonly structuralStyle?: BridgeStructuralStyle;
  readonly spanStartMeters?: number;
  readonly spanEndMeters?: number;
  readonly openFraction?: number;
  readonly ramp?: true;
  readonly rampParentKey?: string;
  readonly rampEndParentKey?: string;
  readonly rampGroundStart?: boolean;
  readonly rampGroundEnd?: boolean;
  readonly surveyedCutMeters?: number;
  readonly retainedEarthwork?: true;
  readonly embeddedRoadway?: true;
  readonly coveredClearanceMeters?: number;
  readonly buriedSpan?: readonly [startMeters: number, endMeters: number];
  readonly railOffsetsMeters?: readonly number[];
  readonly masonryVault?: {
    readonly openingsMeters: readonly number[];
    readonly springingDepthMeters: number;
    readonly crownDepthMeters: number;
    readonly foundationDepthMeters: number;
  };
  readonly rampSourceKeys?: readonly string[];
  readonly rampOpenings?: readonly {readonly distanceMeters:number;readonly radiusMeters:number;readonly side:-1|1}[];
  readonly stations: readonly BridgeStation[];
  readonly supports: readonly BridgeSupport[];
}

export const BRIDGE_PROFILE_LIMITS = Object.freeze({maxProfiles:64,maxStationsPerProfile:192,maxSupportsPerProfile:10,
  maxKeyLength:256,maxSpanMeters:450,maxApproachMeters:52,maxRampTaperMeters:64,maxGrade:.16,minUndersideClearanceMeters:2.2});

export const bridgeSidewalkTaperMeters = (length: number): number => Math.min(5, length / 4);

/** Share the stone silhouette between the detailed bridge and the distant scene. */
export function* masonryVaultStrips(profile: BridgeProfile, length: number) {
  const vault=profile.masonryVault;
  if(!vault?.openingsMeters.length)return;
  const {openingsMeters,springingDepthMeters,crownDepthMeters,foundationDepthMeters}=vault;
  const begin=Math.max(0,profile.spanStartMeters??0),end=Math.min(length,profile.spanEndMeters??length);
  const pierCount=openingsMeters.length-1;
  const pierSpace=end-begin-openingsMeters.reduce((total,width)=>total+width,0);
  if(pierSpace<0||pierCount>0&&pierSpace===0)return;
  const pierWidth=pierCount ? pierSpace/pierCount : 0;
  const steps=12;
  const depth=(i:number)=>springingDepthMeters-(springingDepthMeters-crownDepthMeters)*Math.sqrt(1-(2*i/steps-1)**2);
  let start=begin;
  for(const [index,width] of openingsMeters.entries()){
    for(let i=1;i<=steps;i++){
      yield {from:start+width*(i-1)/steps,to:start+width*i/steps,
        fromDepth:depth(i-1),toDepth:depth(i),pier:false};
    }
    start+=width;
    if(index===openingsMeters.length-1)break;
    yield {from:start,to:start+pierWidth,fromDepth:foundationDepthMeters,toDepth:foundationDepthMeters,pier:true};
    start+=pierWidth;
  }
}

const LIMITS=BRIDGE_PROFILE_LIMITS;
const PORT_GAP_METERS=.25;
const SAMPLE_METERS=3;
const MAX_CHAIN_EDGES=64;
const RAIL_DECK_WIDTH_METERS=3.05;
const RAIL_APPROACH_METERS=112;
// Surveyed service tunnels include right-angle junctions. Keep rejecting
// reversals that would make adjacent cross-sections overlap.
const TUNNEL_MIN_ALIGNMENT=-.12;

interface Node {
  readonly key: string;
  readonly point: RoadPoint;
  readonly edges: RoadEdge[];
}
interface Trace {
  readonly key: string;
  readonly attributes: RoadAttributes;
  readonly width: number;
  readonly points: readonly Point2[];
  readonly ends: readonly [RoadPoint, RoadPoint];
}
interface Sample {
  readonly point: Point2;
  readonly distance: number;
  readonly water: number | null;
  readonly ground: number;
  readonly underpass: number;
}
interface LowerPath { readonly a:Point2; readonly b:Point2; readonly width:number; readonly clearance:number; }
interface Underpass { readonly point:Point2; readonly radius:number; readonly floor:number; readonly shoulderClearance:number; }

const xy=(p:RoadPoint):Point2=>[value(wrap(p.u)),value(p.v)];
const near=(p:Point2,u:number):Point2=>[p[0]+Math.round(u-p[0]),p[1]];
const mix=(a:Point2,b:Point2,t:number):Point2=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
const delta=(a:Point2,b:Point2):Point2=>{
  const m=metricFactors((a[1]+b[1])/2);
  return [(near(b,a[0])[0]-a[0])*m[0],(b[1]-a[1])*m[1]];
};
const distance=(a:Point2,b:Point2):number=>Math.hypot(...delta(a,b));
const cosine=(a:Point2,b:Point2):number=>(a[0]*b[0]+a[1]*b[1])/(Math.hypot(...a)*Math.hypot(...b)||1);
const cross=(a:Point2,b:Point2):number=>a[0]*b[1]-a[1]*b[0];
const length=(points:readonly Point2[]):number=>points.reduce((sum,p,i)=>i?sum+distance(points[i-1]!,p):sum,0);
const stratum=(a:RoadAttributes):string=>`${a.layer??'unlayered'}/${a.category}/${a.oneway}/${a.sourceClass}`;
const bridgeNodeKey=(edge:RoadEdge,p:RoadPoint):string=>`${stratum(edge.attributes)}:${pointKey(p)}`;
const other=(edge:RoadEdge,p:RoadPoint):RoadPoint=>pointKey(edge.a)===pointKey(p)?edge.b:edge.a;
const footway=(a:RoadAttributes):boolean=>['FOOTWAY','CYCLEWAY','PEDESTRIAN','TRAIL'].includes(a.category);
const rail=(a:RoadAttributes):boolean=>a.category==='RAILWAY';
const bridgeWidth=(a:RoadAttributes):number|undefined=>rail(a)?RAIL_DECK_WIDTH_METERS:resolveRoadSurfaceStyle({...a,structure:'ground',layer:0})?.widthMeters;
const sameUse=(a:RoadAttributes,b:RoadAttributes):boolean=>a.category===b.category||(footway(a)&&footway(b));

function sourceBoundaries(point:RoadPoint,level:number):readonly {axis:0|1;key:string}[] {
  const n=2n**BigInt(level),u=wrap(point.u),v=point.v;
  const result:{axis:0|1;key:string}[]=[];
  if(u.n*n%u.d===0n)result.push({axis:0,key:`u/${u.n*n/u.d}`});
  if(v.n*n%v.d===0n)result.push({axis:1,key:`v/${v.n*n/v.d}`});
  return result;
}

/** Adjacent vector source cores can round a clipped axis by one source unit.
 * Reconcile paired ports only where both directions enter opposite tiles. */
function joinSourcePorts(nodes:ReadonlyMap<string,Node>,level:number):ReadonlyMap<string,Node> {
  const lanes=new Map<string,{axis:0|1;ports:Node[]}>();
  for(const node of nodes.values())if(node.edges.length===1)for(const {axis,key} of sourceBoundaries(node.point,level)){
    const name=`${stratum(node.edges[0]!.attributes)}/${key}`;
    const row=lanes.get(name)??{axis,ports:[]};row.ports.push(node);lanes.set(name,row);
  }
  const matches=new Map<string,Set<Node>>();
  for(const {axis,ports} of lanes.values()){
    const across=axis===0?1:0;
    ports.sort((a,b)=>xy(a.point)[across]-xy(b.point)[across]||a.key.localeCompare(b.key));
    for(let i=0;i<ports.length;i++){
      const a=ports[i]!,p=xy(a.point),intoA=delta(p,xy(other(a.edges[0]!,a.point)));
      for(let j=i+1;j<ports.length;j++){
        const b=ports[j]!,q=xy(b.point);
        if((q[across]-p[across])*metricFactors((p[1]+q[1])/2)[across]>PORT_GAP_METERS)break;
        const intoB=delta(q,xy(other(b.edges[0]!,b.point)));
        if(distance(p,q)>PORT_GAP_METERS||intoA[axis]*intoB[axis]>=0||cosine(intoA,intoB)>-.9)continue;
        const outgoing=matches.get(a.key)??new Set<Node>();outgoing.add(b);matches.set(a.key,outgoing);
        const incoming=matches.get(b.key)??new Set<Node>();incoming.add(a);matches.set(b.key,incoming);
      }
    }
  }
  const partners=new Map<string,Node>();
  for(const [key,options] of matches){
    const partner=[...options][0]!;
    if(options.size===1&&matches.get(partner.key)?.size===1)partners.set(key,partner);
  }
  return partners;
}

function branchedTunnelTraces(nodes:ReadonlyMap<string,Node>,partners:ReadonlyMap<string,Node>,keyPrefix:string,
  hasPortal:(node:Node)=>boolean):Trace[] {
  const visited=new Set<string>(),result:Trace[]=[];
  const next=(node:Node,edge:RoadEdge)=>nodes.get(bridgeNodeKey(edge,other(edge,node.point)))!;
  for(const junction of nodes.values()){
    if(junction.edges.length<3||visited.has(junction.key))continue;
    const component=[junction],portals:Node[]=[];
    visited.add(junction.key);
    for(let i=0;i<component.length;i++){
      const node=component[i]!,partner=partners.get(node.key);
      if(node.edges.length===1&&!partner&&hasPortal(node))portals.push(node);
      for(const adjacent of [...node.edges.map(edge=>next(node,edge)),...(partner?[partner]:[])]){
        if(visited.has(adjacent.key))continue;
        visited.add(adjacent.key);component.push(adjacent);
      }
    }
    if(portals.length!==2||component.length>MAX_CHAIN_EDGES)continue;
    portals.sort((a,b)=>a.key.localeCompare(b.key));
    const [start,end]=portals as [Node,Node];
    const attributes=start.edges[0]!.attributes,width=bridgeWidth(attributes);
    if(width===undefined)continue;
    const key=`${keyPrefix}/${stratum(attributes)}/${pointKey(start.point)}/${pointKey(end.point)}`;
    if(key.length>LIMITS.maxKeyLength)continue;
    type Candidate={node:Node; edge:string; cost:number; points:Point2[]};
    const queue:Candidate[]=[{node:start,edge:'',cost:0,points:[xy(start.point)]}];
    const settled=new Set<string>();
    while(queue.length){
      queue.sort((a,b)=>b.cost-a.cost||b.node.key.localeCompare(a.node.key)||b.edge.localeCompare(a.edge));
      const current=queue.pop()!;
      const state=`${current.node.key}/${current.edge}`;
      if(settled.has(state))continue;
      settled.add(state);
      if(current.node===end){
        result.push({key,attributes,width,points:current.points,ends:[start.point,end.point]});
        break;
      }
      const previous=current.points.at(-2),point=current.points.at(-1)!;
      for(const edge of current.node.edges){
        if(edge.key===current.edge)continue;
        const reached=next(current.node,edge),partner=partners.get(reached.key);
        let target=near(xy(reached.point),point[0]);
        if(partner)target=mix(target,near(xy(partner.point),target[0]),.5);
        const run=distance(point,target),alignment=previous?cosine(delta(previous,point),delta(point,target)):1;
        if(run<.03||alignment<TUNNEL_MIN_ALIGNMENT)continue;
        queue.push({node:partner??reached,edge:edge.key,cost:current.cost+run+(1-alignment)*width,
          points:[...current.points,target]});
      }
    }
  }
  return result;
}

function traces(edges:readonly RoadEdge[],level:number,keyPrefix='bridge-v1',hasTunnelPortal?:(node:Node)=>boolean):Trace[] {
  const nodes=new Map<string,Node>();
  for(const edge of edges)for(const point of [edge.a,edge.b]){
    const key=bridgeNodeKey(edge,point),node=nodes.get(key)??{key,point,edges:[]};
    node.edges.push(edge);nodes.set(key,node);
  }
  const partners=joinSourcePorts(nodes,level),used=new Set<string>(),result:Trace[]=[];
  for(const start of [...nodes.values()].sort((a,b)=>a.key.localeCompare(b.key))){
    if(start.edges.length!==1||partners.has(start.key)||used.has(start.edges[0]!.key))continue;
    const width=bridgeWidth(start.edges[0]!.attributes);
    if(width===undefined)continue;
    const points:Point2[]=[xy(start.point)];
    let node=start,edge=start.edges[0]!,complete=false;
    const styles=new Set<BridgeStructuralStyle>();
    for(let step=0;step<MAX_CHAIN_EDGES;step++){
      if(used.has(edge.key))break;
      used.add(edge.key);
      if(edge.attributes.bridgeStyle)styles.add(edge.attributes.bridgeStyle);
      const end=other(edge,node.point), next=nodes.get(bridgeNodeKey(edge,end))!,partner=partners.get(next.key);
      let p=near(xy(end),points.at(-1)![0]);
      if(partner)p=mix(p,near(xy(partner.point),p[0]),.5);
      const previous=points.at(-1)!, before=points.at(-2);
      if(distance(previous,p)<.03||(before&&cosine(delta(before,previous),delta(previous,p))<(hasTunnelPortal?TUNNEL_MIN_ALIGNMENT:.25)))break;
      points.push(p);
      if(next.edges.length===1&&!partner){ node=next;complete=true;break; }
      const choices=partner?.edges??next.edges.filter(candidate=>candidate.key!==edge.key);
      if(choices.length!==1)break;
      node=partner??next;edge=choices[0]!;
    }
    const {bridgeStyle: _hint,...base}=start.edges[0]!.attributes,bridgeStyle=styles.size===1?[...styles][0]:undefined;
    const attributes=bridgeStyle?{...base,bridgeStyle}:base;
    const key=`${keyPrefix}/${stratum(attributes)}/${pointKey(start.point)}/${pointKey(node.point)}`;
    if(complete&&key.length<=LIMITS.maxKeyLength)result.push({key,attributes,width,points,ends:[start.point,node.point]});
  }
  return hasTunnelPortal ? [...result,...branchedTunnelTraces(nodes,partners,keyPrefix,hasTunnelPortal)] : result;
}

function approachPath(trace:Trace,fromStart:boolean,ground:ReadonlyMap<string,readonly RoadEdge[]>,limit:number,
  untilRendered=false):Point2[]|null {
  const point=fromStart?trace.points[0]!:trace.points.at(-1)!;
  const inward=fromStart?trace.points[1]!:trace.points.at(-2)!;
  let position=trace.ends[fromStart?0:1],previous:Point2=inward,cur:Point2=point,length=0;
  const result:Point2[]=[],visited=new Set<string>();
  const approachMatches=(edge:RoadEdge)=>sameUse(edge.attributes,trace.attributes)&&
    (edge.attributes.layer===null||edge.attributes.layer===0||edge.attributes.layer===trace.attributes.layer);
  const rendered=(edge:RoadEdge)=>rail(edge.attributes)||resolveRoadSurfaceStyle(edge.attributes)!==null;
  const renderedAt=(p:RoadPoint)=>ground.get(pointKey(p))?.some(edge=>approachMatches(edge)&&rendered(edge));
  while(length<limit&&result.length<MAX_CHAIN_EDGES){
    if(untilRendered&&renderedAt(position))return result;
    const candidates=(ground.get(pointKey(position))??[]).filter(edge=>!visited.has(edge.key)&&approachMatches(edge));
    if(!candidates.length)break;
    const dir=delta(previous,cur);
    const [best]=candidates.map(edge=>{const endpoint=other(edge,position),p=near(xy(endpoint),cur[0]);
      return {edge,endpoint,p,alignment:cosine(dir,delta(cur,p))};}).sort((a,b)=>b.alignment-a.alignment||a.edge.key.localeCompare(b.edge.key));
    if(!best||best.alignment<.5)break;
    const run=distance(cur,best.p);
    if(run<.03)break;
    if(limit-length<run){
      return rendered(best.edge)?[...result,mix(cur,best.p,(limit-length)/run)]:null;
    }
    const p=best.p;
    result.push(p);visited.add(best.edge.key);
    length+=run;position=best.endpoint;previous=cur;cur=p;
  }
  return renderedAt(position)?result:null;
}

function waterAt(profile:WaterSurfaceProfile):(p:Point2)=>number|null {
  const footprints=profile.footprints.filter(f=>f.kind!=='UNRESOLVED').map(f=>{
    const bounds=f.rings[0]!.reduce<[number,number,number,number]>(([w,n,e,s],[u,v])=>[Math.min(w,u),Math.min(n,v),Math.max(e,u),Math.max(s,v)],
      [Infinity,Infinity,-Infinity,-Infinity]);
    return {f,bounds};
  });
  return ([u,v])=>{
    let h:number|null=null;
    for(const {f,bounds:[west,north,east,south]} of footprints){
      const x=u+Math.round((f.core[0]+f.core[2])/2-u),p:Point2=[x,v];
      if(x<west||x>east||v<north||v>south||x<f.core[0]||x>=f.core[2]||v<f.core[1]||v>=f.core[3])continue;
      if(inRing(p,f.rings[0]!)&&!f.rings.slice(1).some(ring=>inRing(p,ring)))h=Math.max(h??-Infinity,f.level??profile.levelAt(x,v));
    }
    return h;
  };
}

function pointHeight(point:Point2,source:TerrainHeightSource):number {
  const {longitudeRad,latitudeRad}=unprojectMercator({u:point[0],v:point[1]});
  return source.heightAt(geodeticRadians(longitudeRad,latitudeRad,meters(0)));
}

const UNDERPASS_APPROACH_METERS=18;
const MAX_UNDERPASS_SPAN_METERS=145;
const MAX_UNDERPASS_GRADE=.125;
const MAX_UNDERPASSES_PER_SOURCE_TILE=8;
const MAX_ESTIMATED_UNDERPASS_CLEARANCE_METERS=3.65;
const MIN_UNDERPASS_CLEARANCE_METERS=2.45;
const UNDERPASS_SAMPLE_METERS=4.5;
const THROUGH_ROAD_CATEGORIES=new Set(['PRIMARY','SECONDARY','TERTIARY','MOTORWAY','TRUNK','STREET','SERVICE']);

function isThroughTunnel({attributes:a}:RoadEdge):boolean {
  return a.structure==='tunnel'&&(a.layer??0)>=-1&&(a.layer??0)<=0&&
    THROUGH_ROAD_CATEGORIES.has(a.category)&&
    (a.category!=='SERVICE'||a.layer===-1&&!/parking|driveway|emergency/.test(a.sourceType));
}

function underpassStations(stations:readonly Sample[],start:number,end:number,clearance?:number):BridgeStation[]|null {
  const first=stations[0],last=stations.at(-1);
  if(!first||!last||stations.some(s=>s.water!==null)||last.distance<=end)return null;
  const grades=stations.map(({distance,ground})=>{
    const slope=first.ground+(last.ground-first.ground)*distance/last.distance;
    // Inside the structure the DEM can follow the deck above the road.
    const blend=Math.max(0,Math.min(1,Math.max(start-distance,distance-end)/8));
    const fade=blend*blend*(3-2*blend);
    const height=Math.min(ground,slope+fade*Math.max(0,ground-slope));
    const depth=ground-height;
    if(clearance===undefined||depth<1.5)return height;
    const inside=Math.max(0,Math.min(1,Math.min(distance-start,end-distance)/6));
    return height-Math.max(0,Math.min(.9,clearance+.23-depth))*inside*inside*(3-2*inside);
  });
  for(let i=1;i<grades.length;i++)
    grades[i]=Math.min(grades[i]!,grades[i-1]!+MAX_UNDERPASS_GRADE*(stations[i]!.distance-stations[i-1]!.distance));
  for(let i=grades.length-2;i>=0;i--)
    grades[i]=Math.min(grades[i]!,grades[i+1]!+MAX_UNDERPASS_GRADE*(stations[i+1]!.distance-stations[i]!.distance));
  if(first.ground-grades[0]!>.06||last.ground-grades.at(-1)!>.06||
    stations.some((s,i)=>s.ground-grades[i]!>9))return null;
  return stations.map(({point:[u,v],distance},i)=>({u,v,distanceMeters:distance,heightMeters:grades[i]!}));
}

/** Reuse the already loaded road graph and DEM. A complete mapped motor-road
 * tunnel needs two reachable, dry portals in the same vector context. */
export function buildMappedUnderpasses(graph:RoadGraph,terrain:TerrainHeightSource,water:WaterSurfaceProfile,
  owner:WorldCellId,observations?:{
    excludes:(points:readonly Point2[])=>boolean;
    clearanceAt:(points:readonly Point2[])=>number|undefined;
  }):readonly BridgeProfile[] {
  if(terrain.verticalReference!==water.verticalReference)return [];
  const tunnels=graph.edges.filter(isThroughTunnel),level=Number(graph.sourceTiles[0]?.split('/')[0]);
  if(!tunnels.length||!Number.isInteger(level)||level<0||level>24)return [];
  const ground=new Map<string,RoadEdge[]>();
  for(const edge of graph.edges)if(edge.attributes.structure==='ground'&&THROUGH_ROAD_CATEGORIES.has(edge.attributes.category)&&
    resolveRoadSurfaceStyle(edge.attributes)){
    for(const point of [edge.a,edge.b]){
      const key=pointKey(point),list=ground.get(key)??[];list.push(edge);ground.set(key,list);
    }
  }
  const levelAt=waterAt(water),kept:BridgeProfile[]=[],ownership=new Map<string,number>(),n=2**level;
  const hasPortal=(node:Node)=>ground.get(pointKey(node.point))?.some(edge=>sameUse(edge.attributes,node.edges[0]!.attributes))??false;
  for(const trace of traces(tunnels,level,'ramp-v1/underpass',hasPortal)){
    if(!intersectsOwner(trace,owner)||observations?.excludes(trace.points))continue;
    const spanLength=length(trace.points);
    if(spanLength<8||spanLength>MAX_UNDERPASS_SPAN_METERS||
      !trace.ends.every(end=>ground.get(pointKey(end))?.some(edge=>sameUse(edge.attributes,trace.attributes))))continue;
    const mid=trace.points[Math.floor(trace.points.length/2)]!;
    const tile=`${Math.floor((mid[0]-Math.floor(mid[0]))*n)}/${Math.floor(mid[1]*n)}`;
    const used=ownership.get(tile)??0;
    if(used>=MAX_UNDERPASSES_PER_SOURCE_TILE)continue;
    try {
      const left=approachPath(trace,true,ground,UNDERPASS_APPROACH_METERS);
      const right=approachPath(trace,false,ground,UNDERPASS_APPROACH_METERS);
      if(!left?.length||!right?.length)continue;
      const spanStartMeters=length([trace.points[0]!,...left]),spanEndMeters=spanStartMeters+spanLength;
      const clearance=observations?.clearanceAt(trace.points);
      const samplesList=samples([...left.reverse(),...trace.points,...right],trace.width,terrain,levelAt,[],
        undefined,UNDERPASS_SAMPLE_METERS);
      const stations=underpassStations(samplesList,spanStartMeters,spanEndMeters,clearance);
      if(!stations)continue;
      const cover=samplesList.flatMap((s,i)=>s.distance>spanStartMeters+2&&s.distance<spanEndMeters-2
        ? [s.ground-stations[i]!.heightMeters] : []);
      const headroom=clearance??(cover.length>=2?Math.min(MAX_ESTIMATED_UNDERPASS_CLEARANCE_METERS,Math.min(...cover)-.23):0);
      kept.push({key:trace.key,attributes:trace.attributes,widthMeters:trace.width,thicknessMeters:.15,
        ramp:true,rampGroundStart:true,rampGroundEnd:true,surveyedCutMeters:9,embeddedRoadway:true,spanStartMeters,spanEndMeters,
        ...(headroom>=MIN_UNDERPASS_CLEARANCE_METERS?{coveredClearanceMeters:headroom}:{}),stations,supports:[]});
      ownership.set(tile,used+1);
    }catch(error){
      if(!(error instanceof RangeError)&&!(error instanceof Error&&
        /^(?:Missing raster coverage: |Elevation nodata|RASTER_SAMPLE_UNAVAILABLE|HYDRO_CONTEXT_INCOMPLETE)/.test(error.message)))throw error;
    }
  }
  return kept;
}

function lowerCrossings(trace:Trace,roads:readonly LowerPath[],terrain:TerrainHeightSource,wet:boolean,cut:boolean):Underpass[] {
  if((trace.attributes.layer??0)<0)return [];
  const result:Underpass[]=[],start=trace.points[0]!,end=trace.points.at(-1)!;
  const raw=terrain instanceof HydroConditionedElevationSource?terrain.raw:terrain;
  for(let i=1;i<trace.points.length;i++){
    const a=trace.points[i-1]!,b=trace.points[i]!,axis=delta(a,b);
    for(const road of roads){
      const p=near(road.a,a[0]),q=near(road.b,p[0]);
      if(Math.min(p[0],q[0])>Math.max(a[0],b[0])||Math.max(p[0],q[0])<Math.min(a[0],b[0])||
        Math.min(p[1],q[1])>Math.max(a[1],b[1])||Math.max(p[1],q[1])<Math.min(a[1],b[1]))continue;
      const lower=delta(p,q),offset=delta(a,p),det=cross(axis,lower);
      const angle=Math.abs(det)/(Math.hypot(...axis)*Math.hypot(...lower));
      if(angle<.3)continue;
      const t=cross(offset,lower)/det,alongLower=cross(offset,axis)/det;
      if(t<0||t>1||alongLower<0||alongLower>1)continue;
      const point=mix(a,b,t);
      if(distance(start,point)<3||distance(end,point)<3)continue;
      const clearance=wet?2.15:road.clearance;
      const floor=Math.max(pointHeight(point,terrain),pointHeight(point,raw))+clearance;
      const width=road.width+(wet?0:trace.width*Math.abs(cosine(axis,lower)));
      // The shoulder of a reconstructed trench rises alongside the lower
      // pavement. Only the road floor determines clearance through the cut.
      result.push({point,radius:width/(2*angle)+SAMPLE_METERS,floor,shoulderClearance:cut?0:clearance});
    }
  }
  return result;
}

function samples(points:readonly Point2[],width:number,terrain:TerrainHeightSource,water:(p:Point2)=>number|null,
  crossings:readonly Underpass[],dryTerrain?:TerrainHeightSource,stepMeters=SAMPLE_METERS):Sample[] {
  const result:Sample[]=[];
  const append=(p:Point2,d:number,tangent:Point2)=>{
    const [mx,my]=metricFactors(p[1]),l=Math.hypot(...tangent),side=width/(2*l);
    const [u,v]=p;
    const w=[water(p),water([u-tangent[1]*side/mx,v+tangent[0]*side/my]),water([u+tangent[1]*side/mx,v-tangent[0]*side/my])];
    const h=Math.max(...w.map(value=>value??-Infinity)),wet=Number.isFinite(h);
    const ground=pointHeight(p,wet?terrain:dryTerrain??terrain);
    let underpass=-Infinity;
    for(const crossing of crossings)if(distance(p,crossing.point)<=crossing.radius)underpass=Math.max(underpass,crossing.floor,
      crossing.shoulderClearance?ground+crossing.shoulderClearance:-Infinity);
    result.push({point:p,distance:d,water:wet?h:null,ground,underpass});
  };
  let d=0;
  for(let i=1;i<points.length;i++){
    const a=points[i-1]!,b=points[i]!,tangent=delta(a,b),length=Math.hypot(...tangent),count=Math.ceil(length/stepMeters);
    if(length<.03||d+length>LIMITS.maxSpanMeters||result.length+count>=LIMITS.maxStationsPerProfile)return [];
    for(let j=0;j<count;j++)append(mix(a,b,j/count),d+length*j/count,tangent);
    if(i===points.length-1)append(b,d+length,tangent);
    d+=length;
  }
  return result;
}

function solve(samplesList:readonly Sample[],thickness:number,maxGrade:number):readonly number[]|null {
  const a=samplesList[0],b=samplesList.at(-1);
  if(!a||!b||b.distance<4||a.water!==null||b.water!==null)return null;
  const floors=samplesList.map(s=>Math.max(s.underpass+thickness,
    s.water!==null?s.water+thickness+LIMITS.minUndersideClearanceMeters:s.ground));
  const heights=samplesList.map((s,i)=>Math.max(floors[i]!,a.ground+(b.ground-a.ground)*s.distance/b.distance));
  for(let i=1;i<heights.length;i++)heights[i]=Math.max(heights[i]!,heights[i-1]!-maxGrade*(samplesList[i]!.distance-samplesList[i-1]!.distance));
  for(let i=heights.length-2;i>=0;i--)heights[i]=Math.max(heights[i]!,heights[i+1]!-maxGrade*(samplesList[i+1]!.distance-samplesList[i]!.distance));
  if(heights[0]!>a.ground+1e-6||heights.at(-1)!>b.ground+1e-6)return null;
  for(let i=1;i<heights.length-1;i++){
    const before=samplesList[i]!.distance-samplesList[i-1]!.distance,after=samplesList[i+1]!.distance-samplesList[i]!.distance;
    const previous=heights[i-1]!,next=heights[i+1]!;
    const rounded=(heights[i]!+(previous*after+next*before)/(before+after))*.5;
    const low=Math.max(floors[i]!,previous-maxGrade*before,next-maxGrade*after);
    const high=Math.min(previous+maxGrade*before,next+maxGrade*after);
    heights[i]=Math.max(low,Math.min(high,rounded));
  }
  return heights;
}

function parallelPath(path:Trace,road:Trace):boolean {
  if(path.attributes.layer!==road.attributes.layer)return false;
  const a=path.points[0]!, b=path.points.at(-1)!, c=road.points[0]!, d=road.points.at(-1)!;
  const paired=distance(a,c)+distance(b,d)<=distance(a,d)+distance(b,c)?[c,d] as const:[d,c] as const;
  return distance(a,paired[0])<=14&&distance(b,paired[1])<=14&&cosine(delta(a,b),delta(paired[0],paired[1]))>.96&&
    distance(a,b)>.78*distance(c,d)&&distance(a,b)<1.22*distance(c,d);
}

function intersectsOwner(trace:Trace,owner:WorldCellId):boolean {
  const n=2**owner.level,u=(owner.x+.5)/n,v=(owner.y+.5)/n,metric=metricFactors(v);
  const approach=rail(trace.attributes)?RAIL_APPROACH_METERS:LIMITS.maxApproachMeters;
  const ramp=rail(trace.attributes)||footway(trace.attributes)?0:LIMITS.maxRampTaperMeters;
  const margin=approach+ramp+24,dx=.5/n+margin/metric[0],dy=.5/n+margin/metric[1];
  const points=trace.points.map(p=>near(p,u));
  return ([[0,u,dx],[1,v,dy]] as const).every(([axis,mid,radius])=>{
    const lo=mid-radius,hi=mid+radius;
    return points.some(point=>point[axis]>=lo)&&points.some(point=>point[axis]<=hi);
  });
}

function crossesValley(stations:readonly Sample[],start:number,end:number):boolean {
  const a=stations[0],b=stations.at(-1);
  if(!a||!b||end-start<24)return false;
  return stations.some(s=>s.distance>start+8&&s.distance<end-8&&
    a.ground+(b.ground-a.ground)*s.distance/b.distance-s.ground>=3.5);
}

/** Resolve one shared altitude profile before any WorldCell clips the deck. */
export function buildBridgeProfiles(graph:RoadGraph,terrain:TerrainHeightSource,water:WaterSurfaceProfile,
  owner?:WorldCellId,cutBridges?:ReadonlySet<string>):readonly BridgeProfile[] {
  if(terrain.verticalReference!==water.verticalReference)return [];
  const edges=graph.edges.filter(edge=>edge.attributes.structure==='bridge'&&edge.attributes.pedestrianRole!=='crossing');
  const level=Number(graph.sourceTiles[0]?.split('/')[0]);
  if(!edges.length||!Number.isInteger(level)||level<0||level>24)return [];
  const candidates=traces(edges,level).sort((a,b)=>Number(footway(a.attributes))-Number(footway(b.attributes))||a.key.localeCompare(b.key));
  const ground=new Map<string,RoadEdge[]>(), lower:LowerPath[]=[];
  for(const edge of graph.edges)if(edge.attributes.structure==='ground'){
    for(const point of [edge.a,edge.b]){
      const key=pointKey(point),list=ground.get(key)??[];list.push(edge);ground.set(key,list);
    }
    const style=resolveRoadSurfaceStyle(edge.attributes),railway=rail(edge.attributes)&&(edge.attributes.layer??0)===0;
    if(style||railway){
      const clearance=railway?5.4:footway(edge.attributes)?2.15:4.8;
      lower.push({a:xy(edge.a),b:xy(edge.b),width:style?.widthMeters??RAIL_DECK_WIDTH_METERS,clearance});
    }
  }
  const levelAt=waterAt(water), result:BridgeProfile[]=[],mappedRoads:Trace[]=[];
  for(const trace of candidates){
    if(result.length>=LIMITS.maxProfiles)break;
    if(owner&&!intersectsOwner(trace,owner))continue;
    const isPath=footway(trace.attributes),isRail=rail(trace.attributes);
    if(isPath&&mappedRoads.some(road=>parallelPath(trace,road)))continue;
    if(!trace.ends.every(end=>ground.get(pointKey(end))?.some(edge=>sameUse(edge.attributes,trace.attributes))))continue;
    const paths=isPath?[]:candidates.filter(path=>footway(path.attributes)&&parallelPath(path,trace));
    const sidewalks=!isRail&&(paths.length||(!isPath&&['PRIMARY','SECONDARY','TERTIARY','STREET','SERVICE'].includes(trace.attributes.category)))?3.2:0;
    const width=trace.width+sidewalks,thickness=isPath?.45:isRail?.76:.7;
    try{
      const cover=trace.points.map(p=>near(p,trace.points[0]![0]));
      // This context bound keeps the same complete trace available in either
      // source region that owns the bridge tessellation.
      const usableContext=Math.min(...metricFactors(cover[0]![1]))/2**level-2*LIMITS.maxApproachMeters;
      const spanLength=length(cover);
      if(spanLength>Math.max(80,usableContext))continue;
      const wetSpan=samples(cover,width,terrain,levelAt,[]).some(s=>s.water!==null);
      const cut=!wetSpan&&cutBridges?.has(trace.key)===true;
      const crossings=lowerCrossings(trace,lower,terrain,wetSpan,cut);
      // The rendered quays restore the raw height near surfaced ways. Use
      // that bank for short pedestrian connections instead of the river bed.
      const restoredBank=wetSpan&&isPath&&trace.attributes.category!=='TRAIL'&&trace.attributes.surface!=='unpaved'&&
        terrain instanceof HydroConditionedElevationSource?terrain.raw:undefined;
      const declaredStyle=trace.attributes.bridgeStyle;
      const structuralStyle=declaredStyle??(spanLength>=150?'viaduct':'beam');
      const maxGrade=isRail?.075:LIMITS.maxGrade;
      let stations:Sample[]=[],height:readonly number[]|null=null;
      let spanStartMeters=0,spanEndMeters=0;
      const margins=isRail?[12,24,36,52,64,80,96,RAIL_APPROACH_METERS,0]:cut?[36,LIMITS.maxApproachMeters]:[0,12,24,36,LIMITS.maxApproachMeters];
      for(const margin of margins){
        const left=approachPath(trace,true,ground,margin||LIMITS.maxApproachMeters,margin===0);
        const right=approachPath(trace,false,ground,margin||LIMITS.maxApproachMeters,margin===0);
        if(!left||!right)continue;
        spanStartMeters=length([cover[0]!,...left]);spanEndMeters=spanStartMeters+spanLength;
        stations=samples([...left.reverse(),...cover,...right],width,terrain,levelAt,crossings,restoredBank);
        if(!wetSpan&&!crossings.length&&!crossesValley(stations,spanStartMeters,spanEndMeters))continue;
        height=solve(stations,thickness,maxGrade);
        if(height)break;
      }
      if(!height)continue;
      const supports:BridgeSupport[]=[];
      const wet=stations.filter(s=>s.water!==null);
      const start=wet[0]?.distance??spanStartMeters,end=wet.at(-1)?.distance??spanEndMeters;
      const gap=Math.max(structuralStyle==='viaduct'?31:21,(end-start)/LIMITS.maxSupportsPerProfile);
      let next=start+gap*.5;
      const sections=stations.map((s,i)=>{
        const [u,v]=s.point,heightMeters=height[i]!;
        if(!Number.isFinite(s.underpass)&&s.distance>=next&&s.distance<end-5&&
          heightMeters-thickness-s.ground>1.5&&supports.length<LIMITS.maxSupportsPerProfile&&(!wetSpan||levelAt(s.point)!==null)){
          supports.push({u,v,heightMeters,baseHeightMeters:s.ground});next=s.distance+gap;
        }
        return {u,v,heightMeters,distanceMeters:s.distance};
      });
      result.push({key:trace.key,attributes:trace.attributes,widthMeters:width,roadwayWidthMeters:trace.width,thicknessMeters:thickness,
        structuralStyle,spanStartMeters,spanEndMeters,stations:sections,supports});
      if(!isPath&&!isRail)mappedRoads.push(trace);
    }catch(error){
      if(error instanceof RangeError||(error instanceof Error&&/^(?:HYDRO_CONTEXT_INCOMPLETE|RASTER_SAMPLE_UNAVAILABLE)$/.test(error.message)))continue;
      throw error;
    }
  }
  return result;
}
