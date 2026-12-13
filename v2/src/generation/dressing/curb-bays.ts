import { buildingSeed } from '../buildings/model.js';
import { signedArea } from '../roads/convex.js';
import type { Point2 } from '../roads/convex.js';
import { value } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import type { RoadGraph } from '../roads/model.js';
import type { StreetCrossingTrace } from '../roads/street-layout.js';
import type { WorldCellId } from '../../geo/cell-scheme.js';

export const CURB_TYPES = ['hatchback','estate','cab','delivery','ambulance','bus','wreck'] as const;
export type CurbType = typeof CURB_TYPES[number];
export const MAX_CURB_BAYS = 6;
export interface CurbBay {
  readonly seed: number;
  readonly body: CurbType;
  /** Local fractions, measured from the NW corner, azimuth clockwise from north. */
  readonly u: number;
  readonly v: number;
  readonly heading: number;
}
type CurbSurvey = {
  readonly edges: readonly (readonly Point2[])[];
  readonly depth: (p:Point2,normal:Point2)=>number|undefined;
  readonly sidewalk: (p:Point2)=>boolean;
};

function separation(a:Point2,b:Point2,p:Point2):number {
  const x=b[0]-a[0],y=b[1]-a[1],dx=p[0]-a[0],dy=p[1]-a[1];
  const t=Math.max(0,Math.min(1,(dx*x+dy*y)/(x*x+y*y||1)));
  return Math.hypot(dx-x*t,dy-y*t);
}

// The street graph supplies access & direction. The curb, not its estimated
// distance to the centreline, owns placement and stable longitudinal phase.
export function curbBays(id:WorldCellId, survey:CurbSurvey, graph:RoadGraph,
  crossings:readonly StreetCrossingTrace[], localTaxis:boolean):CurbBay[] {
  const n=2**id.level, origin:Point2=[id.x/n,id.y/n];
  const [mx,my]=metricAt(origin), width=mx/n,height=my/n;
  const local=([u,v]:Point2):Point2=>[(u-origin[0])*mx,(v-origin[1])*my];
  const geo=([x,y]:Point2):Point2=>[origin[0]+x/mx,origin[1]+y/my];
  const traces=crossings.map(({a,b})=>[local(a),local(b)] as const);
  const links=[];
  for(const {a,b,attributes:attr} of graph.edges){
    if(attr.structure!=='ground'||attr.access==='restricted'||attr.sourceClass.endsWith('_link')||
      !['PRIMARY','SECONDARY','TERTIARY','STREET'].includes(attr.category))continue;
    const start=local([value(a.u),value(a.v)]),end=local([value(b.u),value(b.v)]);
    if(Math.min(start[0],end[0])>width+18||Math.max(start[0],end[0])< -18||
      Math.min(start[1],end[1])>height+18||Math.max(start[1],end[1])< -18)continue;
    const dx=end[0]-start[0],dy=end[1]-start[1],len=Math.hypot(dx,dy);
    if(len>0)links.push({start,end,tx:dx/len,ty:dy/len,attr});
  }
  if(!links.length)return [];
  const candidates:CurbBay[]=[];
  for(const ring of survey.edges){
    const sign=Math.sign(signedArea(ring));
    for(let i=0;i<ring.length;i++){
      const anchor=ring[i]!,a=local(anchor),b=local(ring[(i+1)%ring.length]!);
      const dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);
      if(len<10||Math.min(a[0],b[0])>width+2||Math.max(a[0],b[0])< -2||
        Math.min(a[1],b[1])>height+2||Math.max(a[1],b[1])< -2)continue;
      const tx=dx/len,ty=dy/len,normal:Point2=[-ty*sign,tx*sign];
      const key='curb/'+Math.round(anchor[0]*2**31)+'/'+Math.round(anchor[1]*2**31);
      const pitch=7.6, slots=Math.floor((len-2)/pitch);
      const start=(len-(slots-1)*pitch)/2;
      for(let j=0;j<slots;j++){
        // Mix adjacent bay indices before selecting models. Sequential FNV
        // hashes alone produced long rows of identical yellow cabs.
        const hash=buildingSeed(key+'/'+j);
        const seed=Math.imul(hash^(hash>>>16),0x9e3779b1)>>>0;
        const s=start+j*pitch+((seed&255)/255-.5)*.8;
        if((seed>>>12)%100>=57)continue;
        const roll=(seed>>>22)%100;
        const body:CurbType=roll<4&&len>24?'bus':roll<6?'ambulance':roll<19?'delivery':
          roll<29?'wreck':localTaxis&&roll<45?'cab':roll<68?'estate':'hatchback';
        const heavy=['delivery','ambulance','bus'].includes(body);
        const half=body==='bus'?5.4:heavy?3.5:2.55;
        if(Math.min(s,len-s)<half+1.25)continue;
        const at=(d:number,q:number):Point2=>[a[0]+d*tx+q*normal[0],a[1]+d*ty+q*normal[1]];
        const p=at(s,heavy?1.56:1.28);
        if(p[0]<0||p[0]>=width||p[1]<0||p[1]>=height)continue;
        const tests=[at(s-half,.12),at(s,.12),at(s+half,.12)];
        if(tests.some(t=>!survey.sidewalk(geo([t[0]-.66*normal[0],t[1]-.66*normal[1]]))||
          (survey.depth(geo(t),normal)??0)<(heavy?9.8:7.3)))continue;
        if(traces.some(([c,d])=>separation(c,d,p)<half+2.7))continue;
        let closest,dist=14;
        for(const link of links){
          if(Math.abs(tx*link.tx+ty*link.ty)<.94)continue;
          const gap=separation(link.start,link.end,p);
          if(gap<dist){dist=gap;closest=link;}
        }
        if(!closest||dist<(heavy?2.45:2.05))continue;
        const {attr}=closest;
        const direction=attr.oneway==='forward'?Math.sign(tx*closest.tx+ty*closest.ty):-sign;
        const curbSide=direction===-sign?'right':'left';
        if(attr.bikeLane==='both'||attr.bikeLane===curbSide)continue;
        candidates.push({seed,body,u:p[0]/width,v:p[1]/height,
          heading:Math.atan2(tx*direction,-ty*direction)+(body==='wreck' ? .085 : 0)});
      }
    }
  }
  return candidates.sort((a,b)=>a.seed-b.seed).slice(0,MAX_CURB_BAYS);
}
