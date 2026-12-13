import { contained } from './footprint-clearance.mjs';
// A walk-out foundation can leave usable space below the entrance floor.
// Never carve terrain or infer a basement beneath a flat plot.
import { chooseStairs } from './interior-stairs.mjs';
import { PROP } from './shelter-layout.mjs';

export const CELLAR_DROP=2.46;

function belowSlab(ring,terrain){
  const {positions:p,indices}=terrain;
  if(!p?.length||!indices?.length)return false;
  const xs=ring.map(q=>q[0]),zs=ring.map(q=>q[2]);
  const a=Math.min(...xs)-.12,b=Math.min(...zs)-.12,c=Math.max(...xs)+.12,d=Math.max(...zs)+.12;
  const y=ring[0][1]-.12;
  // The resident terrain grid is convex. Require all corners to be in
  // the same cell and every overlapping triangle to clear the slab.
  let seen=0;
  for(let i=0;i<indices.length;i+=3){
    const j=indices[i]*3,k=indices[i+1]*3,l=indices[i+2]*3;
    if(Math.max(p[j],p[k],p[l])<a||Math.min(p[j],p[k],p[l])>c||
       Math.max(p[j+2],p[k+2],p[l+2])<b||Math.min(p[j+2],p[k+2],p[l+2])>d)continue;
    if(!(Math.max(p[j+1],p[k+1],p[l+1])<=y))return false;
    for(let n=0;n<4;n++){
      if(seen&(1<<n))continue;
      const [x,,z]=ring[n];
      const side=(s,t)=>(p[t]-p[s])*(z-p[s+2])-(p[t+2]-p[s+2])*(x-p[s]);
      const r=side(j,k),s=side(k,l),t=side(l,j);
      if(Math.abs(r+s+t)>1e-8&&(Math.min(r,s,t)>=-1e-6||Math.max(r,s,t)<=1e-6))seen|=1<<n;
    }
  }
  return seen===15;
}

export function hillsideCellar(b,at,width,floor,shelter,terrain,budget){
  if(!terrain||!shelter?.camp||budget<110||b.minHeightMeters!==undefined||b.storeyStep||b.holes.length||
    b.outer.length>24||b.garageAccess||b.publicEntrances?.length||b.stationEntrances?.length||
    !b.outer.some(p=>p[1]<floor-CELLAR_DROP-.12))return;
  const point=(x,y,z)=>at(width/2+x,y,-z);
  const height=floor-CELLAR_DROP;
  const [x,,z]=point(0,0,0),[u,,v]=point(1,0,0),[s,,t]=point(0,0,1);
  const outline=b.outer.map(([a,,c])=>[(a-x)*(u-x)+(c-z)*(v-z),(a-x)*(s-x)+(c-z)*(t-z)]);
  const square=([a,y,c],r)=>[[a-r,y,c-r],[a+r,y,c-r],[a+r,y,c+r],[a-r,y,c+r]];
  const keep=[square(shelter.camp,1.58),...shelter.items.map(i=>{
    const [w,,d]=PROP[i.kind].size;
    return square(i.position,Math.hypot(w,d)*.5+.11);
  })];
  const w=3.2,d=3.35;
  let probes=0;
  for(const cz of [5,8,11,14,17,20,23])for(const cx of [0,-3.5,3.5,-7,7]){
    if(!contained([cx-w-.24,cz-d-.24,cx+w+.24,cz+d+.24],outline))continue;
    const ring=[[-w,-d],[w,-d],[w,d],[-w,d]].map(([a,b])=>point(cx+a,height,cz+b));
    if(++probes>12)return;
    if(!belowSlab(ring,terrain))continue;
    const stair=chooseStairs(b,at,width,[height,floor],[ring],keep);
    if(stair?.kind==='straight')return {stair,height,ring};
  }
}
