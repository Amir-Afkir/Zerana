import { pointKey, value } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import type { RoadEdge, RoadGraph } from '../roads/model.js';
import type { BuildingPoint } from './model.js';

export type AccessMode = 'foot' | 'vehicle';
export interface AccessPath {
  readonly points: readonly BuildingPoint[];
  readonly length: number;
  readonly width: number;
}

const localStreets = new Set(['PRIMARY','SECONDARY','TERTIARY','STREET']);
const walkingLinks = new Set(['FOOTWAY','PEDESTRIAN','TRAIL','STEPS','SERVICE','TRACK']);
const maxDistance = 110;
const maxNodes = 80;
const worldPoint = (p:RoadEdge['a']): BuildingPoint => [value(p.u),value(p.v)];
const nodeKey = (edge:RoadEdge, p:RoadEdge['a']) => `${edge.attributes.layer??0}:${pointKey(p)}`;
export const isDriveway = ({attributes:a}:RoadEdge) => a.category==='SERVICE' &&
  (a.sourceType==='driveway'||a.sourceType==='service:driveway'||a.sourceClass==='driveway');

function accessLink({attributes:a}:RoadEdge, mode:AccessMode) {
  const publicStreet=localStreets.has(a.category)&&!a.sourceClass.endsWith('_link');
  if(a.structure!=='ground'||a.access==='restricted')return 0;
  if(publicStreet||mode==='foot'&&a.pedestrianRole==='sidewalk')return 2;
  if(mode==='foot')return walkingLinks.has(a.category)?1:0;
  return a.category==='SERVICE'&&!['parking_aisle','service:parking_aisle','alley'].includes(a.sourceType)||
    a.category==='TRACK' ? 1 : 0;
}

const indexes=new WeakMap<RoadGraph,(edge:RoadEdge, at:RoadEdge['a'], mode:AccessMode)=>AccessPath|undefined>();

/** Search mapped ground links while leaving access rights unknown. A route
 * starts on the candidate branch and ends at a street of the same level. */
export function buildingAccessPaths(graph: RoadGraph) {
  const hit=indexes.get(graph);
  if(hit)return hit;
  const adjacency=new Map<string,{edge:RoadEdge; next:RoadEdge['a']}[]>();
  for(const edge of graph.edges){
    if(!accessLink(edge,'foot')&&!accessLink(edge,'vehicle'))continue;
    for(const [a,b] of [[edge.a,edge.b],[edge.b,edge.a]] as const){
      const id=nodeKey(edge,a);
      const links=adjacency.get(id)??[];
      links.push({edge,next:b});adjacency.set(id,links);
    }
  }
  const routes=new Map<string,AccessPath|null>();
  function resolve(edge:RoadEdge, at:RoadEdge['a'], mode:AccessMode):AccessPath|undefined {
    const start=nodeKey(edge,at), cacheKey=`${mode}/${edge.key}/${start}`;
    const cached=routes.get(cacheKey);
    if(cached!==undefined)return cached??undefined;
    const p=worldPoint(at), m=metricAt(p);
    const dist=(a:BuildingPoint,b:BuildingPoint)=>{
      const dx=b[0]-a[0];
      return Math.hypot((dx-Math.round(dx))*m[0],(b[1]-a[1])*m[1]);
    };
    const width=(edge:RoadEdge)=>resolveRoadSurfaceStyle(edge.attributes)?.widthMeters??0;
    const first=nodeKey(edge,edge.a)===start?edge.b:edge.a;
    const q=worldPoint(first), to=nodeKey(edge,first);
    const pending=[{node:to,points:[p,q],length:dist(p,q),width:width(edge)}];
    const best=new Map([[start,0],[to,pending[0]!.length]]);
    let result:AccessPath|undefined;
    for(let i=0;i<maxNodes&&pending.length;i++){
      pending.sort((a,b)=>a.length-b.length||b.width-a.width||a.node.localeCompare(b.node));
      const path=pending.shift()!;
      if(path.length>maxDistance)break;
      if(path.length>best.get(path.node)!)continue;
      const links=adjacency.get(path.node)??[];
      if(links.some(link=>accessLink(link.edge,mode)===2)){result=path;break;}
      for(const {edge,next} of links){
        if(accessLink(edge,mode)!==1)continue;
        const node=nodeKey(edge,next), point=worldPoint(next);
        const length=path.length+dist(path.points.at(-1)!,point);
        if(length>=maxDistance||length>=(best.get(node)??Infinity))continue;
        const clearWidth=Math.min(path.width,width(edge));
        if(mode==='vehicle'&&clearWidth<2.35)continue;
        best.set(node,length);
        pending.push({node,points:[...path.points,point],length,width:clearWidth});
      }
    }
    routes.set(cacheKey,result??null);
    return result;
  }
  indexes.set(graph,resolve);
  return resolve;
}
