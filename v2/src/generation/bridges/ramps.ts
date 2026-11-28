import { geodeticRadians } from '../../geo/geodetic.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { meters } from '../../geo/units.js';
import { HydroConditionedElevationSource, metricFactors } from '../hydro/conditioned-elevation.js';
import { pointKey, value, wrap } from '../roads/exact.js';
import type { RoadPoint } from '../roads/exact.js';
import type { RoadEdge, RoadGraph } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import { ROAD_SIDEWALK_WIDTH_METERS } from '../roads/street-layout.js';
import type { TerrainHeightSource } from '../terrain/elevation-source.js';
import { BRIDGE_PROFILE_LIMITS, bridgeSidewalkTaperMeters } from './profiles.js';
import type { BridgeProfile, BridgeStation } from './profiles.js';

type Point = readonly [number,number];
type Opening = NonNullable<BridgeProfile['rampOpenings']>[number];
interface Junction { readonly key:string; readonly point:Point; readonly links:Link[]; }
interface Link { readonly edge:RoadEdge; readonly a:Junction; readonly b:Junction; readonly length:number; }
interface Anchor { readonly profile:BridgeProfile; readonly station:BridgeStation; readonly tangent:Point; }

const LIFT_EPSILON = .025;
const MAX_TAPER_METERS = BRIDGE_PROFILE_LIMITS.maxRampTaperMeters;
const MAX_GRADE = .148;
const MIN_FORK_ANGLE = .2;
const MAX_NETWORK_STEPS = 4096;
const MERGE_RUN_METERS = 20;
const SIDE_BY_SIDE_METERS = 26;
const MAX_CUT_RAMP_METERS = 320;
const SOURCE_PORT_GAP_METERS = .25;
const MAX_GROUND_JUNCTION_GAP_METERS = .3;
const GROUND_JUNCTION_MIN_SINE = .45;
const MAX_OPENING_SWEEP_METERS = 32;
const OPENING_SWEEP_STEP_METERS = .4;
const OPENING_EDGE_CLEARANCE_METERS = .32;
const LOWER_ROAD_CATEGORIES = new Set(['PRIMARY','TRUNK','MOTORWAY']);
const MOTOR_ROAD_CATEGORIES = new Set(['MOTORWAY','TRUNK','PRIMARY','SECONDARY','TERTIARY','STREET','SERVICE','TRACK']);

const coordinate = ([u,v]:Point): string => `${u-Math.floor(u)},${v}`;
const along = (a:Point,b:Point): Point => {
  const [mx,my]=metricFactors((a[1]+b[1])/2);
  return [(b[0]-a[0]+Math.round(a[0]-b[0]))*mx,(b[1]-a[1])*my];
};
const stationPoint = (s:BridgeStation): Point => [s.u,s.v];
const next = (link:Link,node:Junction): Junction => link.a===node?link.b:link.a;
const isLink = (edge:RoadEdge):boolean=>edge.attributes.sourceType.endsWith('_link')||edge.attributes.sourceClass.endsWith('_link');
const nodeCoordinate = (p:RoadPoint):string=>coordinate([value(wrap(p.u)),value(p.v)]);
const travels = (link:Link,node:Junction,forward:boolean):boolean=>link.edge.attributes.oneway!=='forward'||(link.a===node)===forward;

function heightAt(source:TerrainHeightSource,[u,v]:Point):number {
  const {longitudeRad,latitudeRad}=unprojectMercator({u,v});
  return source.heightAt(geodeticRadians(longitudeRad,latitudeRad,meters(0)));
}

function buildNetwork(graph:RoadGraph):Map<string,Junction> {
  const nodes=new Map<string,Junction>();
  const at=(p:RoadPoint):Junction=>{
    const point:Point=[value(wrap(p.u)),value(p.v)],location=coordinate(point);
    const current=nodes.get(location);
    if(current)return current;
    const node:Junction={key:pointKey(p),point,links:[]};nodes.set(location,node);return node;
  };
  for(const edge of graph.edges){
    const a=edge.attributes;
    if(a.structure!=='ground'||!isLink(edge)||!resolveRoadSurfaceStyle(a))continue;
    const from=at(edge.a),to=at(edge.b),length=Math.hypot(...along(from.point,to.point));
    if(length<.03||length>BRIDGE_PROFILE_LIMITS.maxSpanMeters)continue;
    const segment={edge,a:from,b:to,length};
    from.links.push(segment);to.links.push(segment);
  }
  return nodes;
}

/** Adjacent vector source cores may put the same clipped axis one source
 * unit apart. Only pair unique same-stratum ports with compatible travel. */
function joinCutPorts(nodes:Map<string,Junction>,level:number):void {
  const scale=2**level,candidates=new Map<string,{axis:0|1;ports:Junction[]}>();
  for(const node of nodes.values()){
    if(node.links.length!==1)continue;
    const {attributes:a}=node.links[0]!.edge;
    for(const axis of [0,1] as const){
      const index=node.point[axis]*scale;
      if(!Number.isInteger(index))continue;
      const key=`${axis}/${index}/${a.sourceClass}/${a.sourceType}/${a.layer}/${a.oneway}`;
      const group=candidates.get(key)??{axis,ports:[]};group.ports.push(node);candidates.set(key,group);
    }
  }
  const matches=new Map<Junction,Set<Junction>>();
  const addMatch=(a:Junction,b:Junction):void=>{
    const partners=matches.get(a)??new Set<Junction>();partners.add(b);matches.set(a,partners);
  };
  for(const {axis,ports} of candidates.values()){
    const across=axis===0?1:0;
    ports.sort((a,b)=>a.point[across]-b.point[across]||a.key.localeCompare(b.key));
    for(let i=0;i<ports.length;i++){
      const a=ports[i]!,left=a.links[0]!,da=along(a.point,next(left,a).point);
      for(let j=i+1;j<ports.length;j++){
        const b=ports[j]!;
        if(Math.hypot(...along(a.point,b.point))>SOURCE_PORT_GAP_METERS)break;
        const right=b.links[0]!,db=along(b.point,next(right,b).point);
        if(left.edge.evidence[0]===right.edge.evidence[0]||da[axis]*db[axis]>=0||
          da[0]*db[0]+da[1]*db[1]>-.9*Math.hypot(...da)*Math.hypot(...db)||
          left.edge.attributes.oneway==='forward'&&(left.a===a)===(right.a===b))continue;
        addMatch(a,b);addMatch(b,a);
      }
    }
  }
  const alias=new Map<Junction,Junction>();
  for(const [a,partners] of matches){
    const b=[...partners][0]!;
    if(partners.size===1&&matches.get(b)?.size===1&&a.key.localeCompare(b.key)<0)alias.set(b,a);
  }
  for(const [node,target] of alias){
    const link=node.links[0]!,other=next(link,node);
    const a=link.a===node?target:other,b=link.b===node?target:other;
    const joined={...link,a,b,length:Math.hypot(...along(a.point,b.point))};
    other.links[other.links.indexOf(link)]=joined;
    target.links.push(joined);
    nodes.set(coordinate(node.point),target);
  }
}

function makeOpening(anchor:Anchor,toward:Junction,from:Junction,width:number,cut=false):Opening|null {
  return openingAt(anchor,along(from.point,toward.point),width,cut ? .025 : MIN_FORK_ANGLE);
}

function openingAt(anchor:Anchor,[rx,ry]:Point,width:number,minSine:number):Opening|null {
  const [px,py]=anchor.tangent;
  const turn=(px*ry-py*rx)/(Math.hypot(px,py)*Math.hypot(rx,ry));
  if(!Number.isFinite(turn)||Math.abs(turn)<minSine)return null;
  const radiusMeters=Math.min(13,(width/2+anchor.profile.widthMeters/2*Math.sqrt(Math.max(0,1-turn*turn)))/Math.abs(turn)+1.2);
  return {distanceMeters:anchor.station.distanceMeters,radiusMeters,side:turn>0?1:-1};
}

/** The approach can cover the ground extension of its own road. Preserve
 * ordinary mapped junctions along that extension as well as slip roads. */
function groundRoadOpenings(profiles:readonly BridgeProfile[],graph:RoadGraph,
  terrain:TerrainHeightSource):readonly BridgeProfile[] {
  const arms=new Map<string,{edge:RoadEdge;direction:Point;width:number}[]>();
  for(const edge of graph.edges){
    const a=edge.attributes;
    if(a.structure!=='ground'||!MOTOR_ROAD_CATEGORIES.has(a.category)||isLink(edge))continue;
    const style=resolveRoadSurfaceStyle(a);
    if(!style)continue;
    const aPoint:Point=[value(wrap(edge.a.u)),value(edge.a.v)],bPoint:Point=[value(wrap(edge.b.u)),value(edge.b.v)];
    const direction=along(aPoint,bPoint),length=Math.hypot(...direction);
    if(length<.03)continue;
    for(const [point,vector] of [[aPoint,direction],[bPoint,[-direction[0],-direction[1]] as Point]] as const){
      const key=coordinate(point),list=arms.get(key)??[];
      list.push({edge,direction:vector,width:style.widthMeters});
      arms.set(key,list);
    }
  }
  return profiles.map(profile=>{
    if(profile.ramp||!MOTOR_ROAD_CATEGORIES.has(profile.attributes.category)||
        profile.spanStartMeters===undefined||profile.spanEndMeters===undefined)return profile;
    const openings:Opening[]=[];
    for(const [i,station] of profile.stations.entries()){
      if(station.distanceMeters>=profile.spanStartMeters&&station.distanceMeters<=profile.spanEndMeters)continue;
      const groundArms=arms.get(coordinate(stationPoint(station)));
      if(!groundArms||groundArms.length<2)continue;
      const tangent=along(stationPoint(profile.stations[Math.max(0,i-1)]!),stationPoint(profile.stations[Math.min(i+1,profile.stations.length-1)]!));
      const longitudinal=groundArms.some(({edge,direction})=>
        edge.attributes.category===profile.attributes.category&&edge.attributes.sourceClass===profile.attributes.sourceClass&&
        Math.abs(tangent[0]*direction[0]+tangent[1]*direction[1])>.9*Math.hypot(...tangent)*Math.hypot(...direction));
      if(!longitudinal||Math.abs(station.heightMeters-heightAt(terrain,stationPoint(station)))>MAX_GROUND_JUNCTION_GAP_METERS)continue;
      for(const {direction,width} of groundArms){
        const opening=openingAt({profile,station,tangent},direction,width,GROUND_JUNCTION_MIN_SINE);
        if(!opening)continue;
        const existing=openings.findIndex(o=>o.distanceMeters===opening.distanceMeters&&o.side===opening.side);
        if(existing<0)openings.push(opening);
        else if(opening.radiusMeters>openings[existing]!.radiusMeters)openings[existing]=opening;
      }
    }
    return openings.length?{...profile,rampOpenings:[...(profile.rampOpenings??[]),...openings]}:profile;
  });
}

/** The nominal opening is centred on the network node. An oblique exit
 * can still cross the outside guard farther along the parent approach. */
function sweptOpening(anchor:Anchor,opening:Opening,stations:readonly BridgeStation[],
  fromEnd:boolean,width:number):Opening {
  const {profile,station}=anchor;
  const goal=stationPoint(station),last=profile.stations.at(-1)!.distanceMeters;
  const rampLength=stations.at(-1)!.distanceMeters;
  const ramp=stations.filter(s=>(fromEnd ? rampLength-s.distanceMeters : s.distanceMeters)<=MAX_OPENING_SWEEP_METERS)
    .map(s=>({p:along(goal,stationPoint(s)),height:s.heightMeters}));
  if(ramp.length<2)return opening;
  const half=(profile.roadwayWidthMeters??profile.widthMeters)/2;
  const style=resolveRoadSurfaceStyle({...profile.attributes,structure:'ground',layer:0});
  const sidewalk=profile.roadwayWidthMeters!==undefined ? Math.max(0,profile.widthMeters/2-half)
    : style?.material==='asphalt'&&!['MOTORWAY','TRUNK'].includes(profile.attributes.category) ? ROAD_SIDEWALK_WIDTH_METERS : 0;
  const guardWidth=Math.min(.26,profile.widthMeters/7);
  const flattened=profile.stations.map(s=>({p:along(goal,stationPoint(s)),height:s.heightMeters,distance:s.distanceMeters}));
  const touches=(distance:number):boolean=>{
    const i=flattened.findIndex(s=>s.distance>=distance);
    if(i<1)return false;
    const a=flattened[i-1]!,b=flattened[i]!,t=(distance-a.distance)/(b.distance-a.distance);
    const dx=b.p[0]-a.p[0],dy=b.p[1]-a.p[1],length=Math.hypot(dx,dy);
    if(length<.03)return false;
    const taper=bridgeSidewalkTaperMeters(last);
    const offset=opening.side*(half+sidewalk*Math.min(1,Math.min(distance,last-distance)/taper)-guardWidth/2);
    const u=a.p[0]+dx*t-dy/length*offset,v=a.p[1]+dy*t+dx/length*offset;
    const height=a.height+(b.height-a.height)*t;
    for(let j=1;j<ramp.length;j++){
      const first=ramp[j-1]!,second=ramp[j]!,rx=second.p[0]-first.p[0],ry=second.p[1]-first.p[1];
      const square=rx*rx+ry*ry;
      if(square<1e-6)continue;
      const f=Math.max(0,Math.min(1,((u-first.p[0])*rx+(v-first.p[1])*ry)/square));
      if(Math.hypot(u-first.p[0]-rx*f,v-first.p[1]-ry*f)>width/2+guardWidth/2+OPENING_EDGE_CLEARANCE_METERS)continue;
      if(Math.abs(height-(first.height+(second.height-first.height)*f))<=MAX_GROUND_JUNCTION_GAP_METERS)return true;
    }
    return false;
  };
  const min=Math.max(0,station.distanceMeters-MAX_OPENING_SWEEP_METERS);
  const max=Math.min(last,station.distanceMeters+MAX_OPENING_SWEEP_METERS);
  let begin=opening.distanceMeters-opening.radiusMeters,end=opening.distanceMeters+opening.radiusMeters;
  for(let p=begin-OPENING_SWEEP_STEP_METERS;p>min&&touches(p);p-=OPENING_SWEEP_STEP_METERS)begin=p;
  for(let p=end+OPENING_SWEEP_STEP_METERS;p<max&&touches(p);p+=OPENING_SWEEP_STEP_METERS)end=p;
  if(begin===opening.distanceMeters-opening.radiusMeters&&end===opening.distanceMeters+opening.radiusMeters)return opening;
  return {...opening,distanceMeters:(begin+end)/2,radiusMeters:(end-begin)/2};
}

interface RouteStep {readonly node:Junction;readonly link:Link;readonly distance:number;readonly previous?:RouteStep;}

function findCutRoutes(anchors:ReadonlyMap<Junction,Anchor>,nodes:ReadonlyMap<string,Junction>,graph:RoadGraph,
  cutBridges:ReadonlySet<string>,dryLink:(link:Link)=>boolean):{links:Set<Link>;starts:Set<Junction>;merges:Set<Junction>} {
  const links=new Set<Link>(),starts=new Set<Junction>(),merges=new Set<Junction>();
  if(!cutBridges.size)return {links,starts,merges};
  const lower=new Map<Junction,RoadEdge[]>();
  for(const edge of graph.edges){
    const a=edge.attributes;
    if(a.structure!=='ground'||!LOWER_ROAD_CATEGORIES.has(a.category)||isLink(edge)||!resolveRoadSurfaceStyle(a))continue;
    for(const end of [edge.a,edge.b]){
      const node=nodes.get(nodeCoordinate(end));
      if(!node||anchors.has(node))continue;
      const roads=lower.get(node)??[];roads.push(edge);lower.set(node,roads);
    }
  }
  const connects=(step:RouteStep,forward:boolean):boolean=>(lower.get(step.node)??[]).some(edge=>
    edge.attributes.category===step.link.edge.attributes.category&&(edge.attributes.oneway!=='forward'||
      nodes.get(nodeCoordinate(forward?edge.a:edge.b))===step.node));
  let operations=0;
  for(const [origin,anchor] of anchors){
    if(!cutBridges.has(anchor.profile.key))continue;
    for(const link of origin.links){
      const end=next(link,origin),width=resolveRoadSurfaceStyle(link.edge.attributes)!.widthMeters;
      if(!makeOpening(anchor,end,origin,width,true)||!dryLink(link)||link.length>MAX_CUT_RAMP_METERS)continue;
      for(const forward of link.edge.attributes.oneway==='forward'?[link.a===origin]:[true,false]){
        const queue:RouteStep[]=[{node:end,link,distance:link.length}];
        const shortest=new Map<Junction,number>([[origin,0],[end,link.length]]);
        while(queue.length){
          if(++operations>MAX_NETWORK_STEPS)return {links,starts,merges};
          queue.sort((a,b)=>b.distance-a.distance||b.node.key.localeCompare(a.node.key));
          const step=queue.pop()!;
          if(anchors.has(step.node)||step.distance!==shortest.get(step.node))continue;
          if(connects(step,forward)){
            starts.add(origin);merges.add(step.node);
            for(let route:RouteStep|undefined=step;route;route=route.previous)links.add(route.link);
            break;
          }
          for(const outgoing of step.node.links){
            const node=next(outgoing,step.node),distance=step.distance+outgoing.length;
            if(outgoing===step.link||!travels(outgoing,step.node,forward)||distance>MAX_CUT_RAMP_METERS||
              distance>=(shortest.get(node)??Infinity)||!dryLink(outgoing))continue;
            shortest.set(node,distance);queue.push({node,link:outgoing,distance,previous:step});
          }
        }
      }
    }
  }
  return {links,starts,merges};
}

function alongsideHeight(anchor:Anchor,point:Point,width:number):number {
  const stations=anchor.profile.stations,run=anchor.station.distanceMeters;
  let best=anchor.profile.widthMeters/2+width/2, result=-Infinity;
  for(let i=1;i<stations.length;i++){
    const a=stations[i-1]!,b=stations[i]!;
    if(b.distanceMeters<run-SIDE_BY_SIDE_METERS||a.distanceMeters>run+SIDE_BY_SIDE_METERS)continue;
    const [x,y]=along(stationPoint(a),point),[dx,dy]=along(stationPoint(a),stationPoint(b));
    const square=dx*dx+dy*dy;
    if(square<.001)continue;
    const t=Math.max(0,Math.min(1,(x*dx+y*dy)/square)),separation=Math.hypot(x-t*dx,y-t*dy);
    if(separation<best){best=separation;result=a.heightMeters+t*(b.heightMeters-a.heightMeters);}
  }
  return result;
}

/** Extend an accepted upper approach into the mapped link roads attached to it.
 * A shared height envelope gives converging ramps one elevation at their fork. */
export function attachBridgeRamps(inputProfiles:readonly BridgeProfile[],graph:RoadGraph,terrain:TerrainHeightSource,
  cutBridges:ReadonlySet<string>=new Set()):readonly BridgeProfile[] {
  if(!inputProfiles.length)return inputProfiles;
  const profiles=groundRoadOpenings(inputProfiles,graph,terrain);
  const nodes=buildNetwork(graph),anchors=new Map<Junction,Anchor>(),ambiguous=new Set<Junction>();
  const level=Number(graph.sourceTiles[0]?.split('/')[0]);
  if(cutBridges.size&&Number.isInteger(level)&&level>=0&&level<=24)joinCutPorts(nodes,level);
  for(const profile of profiles){
    if(['FOOTWAY','CYCLEWAY','PEDESTRIAN','TRAIL','RAILWAY'].includes(profile.attributes.category))continue;
    for(const [i,station] of profile.stations.entries()){
      const node=nodes.get(coordinate(stationPoint(station)));
      if(!node?.links.length)continue;
      if(anchors.has(node)){ambiguous.add(node);continue;}
      const tangent=along(stationPoint(profile.stations[Math.max(0,i-1)]!),stationPoint(profile.stations[Math.min(i+1,profile.stations.length-1)]!));
      anchors.set(node,{profile,station,tangent});
    }
  }
  for(const node of ambiguous)anchors.delete(node);
  const raw=new Map<Junction,number>();
  const ground=(node:Junction):number=>{
    const cached=raw.get(node);
    if(cached!==undefined)return cached;
    const elevation=heightAt(terrain,node.point);raw.set(node,elevation);return elevation;
  };
  const raised=new Map<Junction,number>(),links=new Set<Link>();
  const dry=new Map<Link,boolean>();
  const dryLink=(link:Link):boolean=>{
    if(!(terrain instanceof HydroConditionedElevationSource))return true;
    const previous=dry.get(link);
    if(previous!==undefined)return previous;
    const [u,v]=link.a.point,du=link.b.point[0]-u,dv=link.b.point[1]-v;
    const clear=[0,.25,.5,.75,1].every(t=>{
      const {longitudeRad,latitudeRad}=unprojectMercator({u:u+(du+Math.round(-du))*t,v:v+dv*t});
      const {waterHeightMeters,distanceToShoreMeters}=terrain.sample(geodeticRadians(longitudeRad,latitudeRad,meters(0)));
      return waterHeightMeters===null||distanceToShoreMeters===null||distanceToShoreMeters<0;
    });
    dry.set(link,clear);return clear;
  };
  const cut=findCutRoutes(anchors,nodes,graph,cutBridges,dryLink);
  let steps=0;
  const raise=(origin:Junction,elevation:number,anchor?:Anchor,complete=false):boolean=>{
    const queue=[{node:origin,run:0}], shortest=new Map<Junction,number>([[origin,0]]);
    for(let visit=0;visit<queue.length;visit++){
      if(++steps>MAX_NETWORK_STEPS)return false;
      const {node,run}=queue[visit]!;
      if(run!==shortest.get(node)||cut.merges.has(node)||node!==origin&&anchors.has(node))continue;
      const height=elevation-run*MAX_GRADE;
      const lifted=height-ground(node)>LIFT_EPSILON;
      if(!lifted&&!complete)continue;
      if(lifted)raised.set(node,Math.max(raised.get(node)??-Infinity,height));
      for(const link of node.links){
        const end=next(link,node),distance=run+link.length;
        if(complete&&!cut.links.has(link))continue;
        if(node===origin&&anchor&&!makeOpening(anchor,end,node,resolveRoadSurfaceStyle(link.edge.attributes)!.widthMeters,complete))continue;
        if(!dryLink(link))continue;
        links.add(link);
        if(distance>MAX_TAPER_METERS||distance>=(shortest.get(end)??Infinity))continue;
        shortest.set(end,distance);queue.push({node:end,run:distance});
      }
    }
    return true;
  };
  for(const [origin,anchor] of anchors)if(!raise(origin,anchor.station.heightMeters,anchor))return profiles;
  for(const origin of cut.starts){
    const anchor=anchors.get(origin)!;
    if(!raise(origin,anchor.station.heightMeters,anchor,true))return profiles;
  }
  for(const link of cut.links)links.add(link);
  if(!links.size)return profiles;

  const height=(node:Junction):number=>anchors.get(node)?.station.heightMeters??raised.get(node)??ground(node);
  // A shallow fork can still occupy the parent carriageway after the first
  // source segment. Carry its grade out to the edge of the shared pavement.
  const approachHeights=new Map<Junction,number>();
  for(const [origin,anchor] of anchors){
    if(!raised.has(origin))continue;
    const [dx,dy]=anchor.tangent;
    const shortest=new Map<Junction,number>([[origin,0]]);
    const queue=[{node:origin,run:0}];
    for(let i=0;i<queue.length;i++){
      if(++steps>MAX_NETWORK_STEPS)return profiles;
      const {node,run}=queue[i]!;
      for(const edge of node.links){
        const end=next(edge,node),distance=run+edge.length;
        if(distance>SIDE_BY_SIDE_METERS||distance>=(shortest.get(end)??Infinity)||anchors.has(end)||!dryLink(edge))continue;
        const [x,y]=along(node.point,end.point),width=resolveRoadSurfaceStyle(edge.edge.attributes)!.widthMeters;
        if(node===origin&&(Math.abs(x*dx+y*dy)<.84*edge.length*Math.hypot(dx,dy)||!makeOpening(anchor,end,node,width)))continue;
        const yUpper=alongsideHeight(anchor,end.point,width);
        if(!Number.isFinite(yUpper))continue;
        shortest.set(end,distance);queue.push({node:end,run:distance});
        const grade=Math.min(yUpper,anchor.station.heightMeters+MAX_GRADE*distance);
        if(grade>height(end)+.08)approachHeights.set(end,Math.max(approachHeights.get(end)??-Infinity,grade));
      }
    }
  }
  for(const [node,elevation] of approachHeights)if(!raise(node,elevation))return profiles;

  // At a mapped Y, close arms may already share pavement several metres
  // before their centre lines meet. Match the merge grade on both arms.
  const mergeHeights=new Map<Junction,number>();
  for(const [node,base] of raised){
    if(node.links.length<3||anchors.has(node))continue;
    for(const arm of node.links){
      const end=next(arm,node);
      if(arm.length>MERGE_RUN_METERS||anchors.has(end)||!dryLink(arm))continue;
      const [x,y]=along(node.point,end.point);
      for(const sibling of node.links){
        if(sibling===arm||!links.has(sibling))continue;
        const other=next(sibling,node),[sx,sy]=along(node.point,other.point);
        const projection=(x*sx+y*sy)/sibling.length;
        if(projection<arm.length*.75||projection>sibling.length)continue;
        const separation=Math.abs(x*sy-y*sx)/sibling.length;
        const width=(resolveRoadSurfaceStyle(arm.edge.attributes)!.widthMeters+resolveRoadSurfaceStyle(sibling.edge.attributes)!.widthMeters)/2;
        if(separation>width+.8)continue;
        const grade=Math.max(base-projection*MAX_GRADE,height(other)-(sibling.length-projection)*MAX_GRADE);
        if(grade>height(end)+.1)mergeHeights.set(end,Math.max(mergeHeights.get(end)??-Infinity,grade));
      }
    }
  }
  for(const [node,heightMeters] of mergeHeights)if(!raise(node,heightMeters))return profiles;

  const openings=new Map<string,Opening[]>(),visited=new Set<Link>(),ramps:BridgeProfile[]=[];
  const active=(node:Junction):Link[]=>node.links.filter(link=>links.has(link));
  const high=(node:Junction):boolean=>height(node)-ground(node)>LIFT_EPSILON;
  const terminates=(node:Junction):boolean=>anchors.has(node)||cut.merges.has(node)||active(node).length!==2;
  const recordOpening=(node:Junction,other:Junction,width:number,stations:readonly BridgeStation[],fromEnd:boolean):void=>{
    const anchor=anchors.get(node),complete=cut.starts.has(node),entry=anchor&&makeOpening(anchor,other,node,width,complete);
    if(!anchor||!entry||!complete&&!high(node))return;
    const list=openings.get(anchor.profile.key)??[];
    list.push(sweptOpening(anchor,entry,stations,fromEnd,width));openings.set(anchor.profile.key,list);
  };
  // Start at mapped joins ahead of unanchored ends so the shared deck edge is the ramp entrance.
  const starts=[...new Set([...links].flatMap(link=>[link.a,link.b]))].filter(terminates)
    .sort((a,b)=>Number(anchors.has(b))-Number(anchors.has(a))||a.key.localeCompare(b.key));
  for(const start of starts)for(const firstLink of active(start)){
    if(visited.has(firstLink)||profiles.length+ramps.length>=BRIDGE_PROFILE_LIMITS.maxProfiles)continue;
    const chain=[start],edges:Link[]=[];
    let from=start,link:Link|undefined=firstLink;
    while(link&&!visited.has(link)){
      visited.add(link);edges.push(link);
      const to=next(link,from);chain.push(to);
      if(terminates(to))break;
      const incoming:Link=link;
      link=active(to).find(candidate=>candidate!==incoming);from=to;
    }
    const end=chain.at(-1)!,width=resolveRoadSurfaceStyle(firstLink.edge.attributes)!.widthMeters;
    const key=`ramp-v1/${start.key}/${chain[1]!.key}/${end.key}`;
    const complete=edges.every(edge=>cut.links.has(edge));
    if(start===end||key.length>BRIDGE_PROFILE_LIMITS.maxKeyLength||!complete&&!chain.some(high))continue;
    const stations:BridgeStation[]=[];
    let distance=0,nearU=start.point[0];
    for(const [i,edge] of edges.entries()){
      const a=chain[i]!,b=chain[i+1]!,aHeight=height(a),bHeight=height(b);
      const ua=a.point[0]+Math.round(nearU-a.point[0]),ub=b.point[0]+Math.round(ua-b.point[0]);
      const count=Math.ceil(edge.length/2.5);
      if(stations.length+count>=BRIDGE_PROFILE_LIMITS.maxStationsPerProfile)break;
      let previous=aHeight;
      for(let j=0;j<count;j++){
        const t=j/count,u=ua+(ub-ua)*t,v=a.point[1]+(b.point[1]-a.point[1])*t;
        const remaining=(1-t)*edge.length,step=MAX_GRADE*edge.length/count;
        let deck=j===0?aHeight:Math.max(heightAt(terrain,[u,v]),aHeight-MAX_GRADE*edge.length*t,bHeight-MAX_GRADE*remaining);
        if(j>0&&complete&&Math.abs(aHeight-bHeight)<=MAX_GRADE*edge.length){
          deck=Math.max(previous-step,bHeight-MAX_GRADE*remaining,Math.min(deck,previous+step,bHeight+MAX_GRADE*remaining));
        }
        stations.push({u,v,heightMeters:deck,distanceMeters:distance+edge.length*t});
        previous=deck;
      }
      distance+=edge.length;nearU=ub;
    }
    if(distance>BRIDGE_PROFILE_LIMITS.maxSpanMeters||distance<.1||distance+1e-6<edges.reduce((sum,e)=>sum+e.length,0))continue;
    stations.push({u:nearU,v:end.point[1],heightMeters:height(end),distanceMeters:distance});
    const startParent=high(start)||complete&&cut.starts.has(start)?anchors.get(start)?.profile.key:undefined;
    const endParent=high(end)||complete&&cut.starts.has(end)?anchors.get(end)?.profile.key:undefined;
    const groundEnd=(node:Junction,parent:string|undefined):boolean=>!parent&&!high(node)&&
      (!complete||cut.merges.has(node)||active(node).length===1);
    recordOpening(start,chain[1]!,width,stations,false);recordOpening(end,chain.at(-2)!,width,stations,true);
    ramps.push({key,attributes:firstLink.edge.attributes,widthMeters:width,roadwayWidthMeters:width,thicknessMeters:.26,
      structuralStyle:'beam',stations,supports:[],ramp:true,rampGroundStart:groundEnd(start,startParent),rampGroundEnd:groundEnd(end,endParent),
      ...(startParent?{rampParentKey:startParent}:{}),...(endParent?{rampEndParentKey:endParent}:{}),
      rampSourceKeys:edges.map(({edge})=>edge.key)});
  }
  return [...profiles.map(profile=>{
    const joins=openings.get(profile.key);
    return joins?{...profile,rampOpenings:[...(profile.rampOpenings??[]),...joins]
      .sort((a,b)=>a.distanceMeters-b.distanceMeters||a.side-b.side)}:profile;
  }),...ramps];
}
