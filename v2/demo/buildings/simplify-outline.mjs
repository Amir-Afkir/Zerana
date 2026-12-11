import { BUILDING_LIMITS } from '../../src/generation/buildings/model.ts';
import { pointInRing } from '../../src/generation/environment/kernel.ts';
import { fraction } from '../../src/generation/roads/exact.ts';

const PREFERRED_OUTER_POINTS = 64;

export function signedArea(ring) {
  return ring.reduce((sum,[x,y],i)=>{
    const [u,v]=ring[(i+1)%ring.length];
    return sum+x*v-u*y;
  },0);
}

const squaredDistance=(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2;
const order=(a,b)=>a[0]-b[0]||a[1]-b[1];

function simplifyRing(ring,tolerance) {
  const start=ring.reduce((first,p,i)=>order(p,ring[first])<0?i:first,0);
  const path=[...ring.slice(start),...ring.slice(0,start),ring[start]];
  const opposite=path.reduce((best,p,i)=>squaredDistance(path[0],p)>squaredDistance(path[0],path[best])?i:best,0);
  // Preserve the geographic bounds used to choose the owning render cell.
  const extreme=(axis,sign)=>path.reduce((best,p,i)=>(p[axis]-path[best][axis])*sign>0?i:best,0);
  const keep=new Set([0,opposite,extreme(0,1),extreme(1,-1),extreme(1,1)]);
  const fixed=[...keep,path.length-1].sort((a,b)=>a-b);
  const ranges=fixed.slice(1).map((right,i)=>[fixed[i],right]);
  while (ranges.length) {
    const [low,high]=ranges.pop();
    const [ax,ay]=path[low],[bx,by]=path[high];
    const dx=bx-ax,dy=by-ay,length=dx*dx+dy*dy;
    let max=tolerance*tolerance, split=-1;
    for (let i=low+1;i<high;i++) {
      const x=path[i][0]-ax,y=path[i][1]-ay;
      const t=length?Math.max(0,Math.min(1,(x*dx+y*dy)/length)):0;
      const distance=(x-dx*t)**2+(y-dy*t)**2;
      if (distance>max) { max=distance;split=i; }
    }
    if (split>=0) {
      keep.add(split);
      ranges.push([low,split],[split,high]);
    }
  }
  // Preserve tiny holes if collapsing one would erase it entirely.
  return keep.size>=3?path.filter((_,i)=>keep.has(i)):ring;
}

function intersects(a,b,c,d) {
  const cross=(p,q,r)=>(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
  const overlap=axis=>Math.max(Math.min(a[axis],b[axis]),Math.min(c[axis],d[axis]))<=
    Math.min(Math.max(a[axis],b[axis]),Math.max(c[axis],d[axis]));
  if (!overlap(0)||!overlap(1)) return false;
  return Math.sign(cross(a,b,c))*Math.sign(cross(a,b,d))<=0&&Math.sign(cross(c,d,a))*Math.sign(cross(c,d,b))<=0;
}

function correctTopology(rings) {
  const [outer,...holes]=rings;
  if (signedArea(outer)<=0||holes.some(ring=>signedArea(ring)>=0)) return false;
  // Polygon intersections can add fractional tile coordinates. A common fixed
  // scale preserves their fine detail for the exact point-in-ring predicate.
  const exact=([x,y])=>({u:fraction(Math.round(x*1e6)),v:fraction(Math.round(y*1e6))});
  const outline=outer.map(exact);
  const courts=holes.map(ring=>ring.map(exact));
  if(courts.some((court,i)=>pointInRing(court[0],outline)!=='inside'||
    courts.some((other,j)=>i!==j&&pointInRing(court[0],other)!=='outside'))) return false;
  const edges=rings.flatMap((ring,which)=>ring.map((a,i)=>({a,b:ring[(i+1)%ring.length],which,i,length:ring.length})));
  return edges.every(({a,b,which,i,length},index)=>edges.slice(index+1).every(edge=>
    which===edge.which&&(edge.i===i+1||edge.i-i===length-1)||!intersects(a,b,edge.a,edge.b)));
}

/** Fit source outlines to the packet without changing winding or closing a court.
 * Tolerances are metres in the source tile, independent of latitude and extent. */
export function simplifyOutline(rings,metresPerUnit,cleanMetres=0) {
  const fits=(paths,outerLimit)=>paths[0].length<=outerLimit&&
    paths.reduce((sum,path)=>sum+path.length,0)<=BUILDING_LIMITS.maxFootprintPoints;
  if (fits(rings,PREFERRED_OUTER_POINTS)) {
    if(!cleanMetres)return rings;
    const simpler=rings.map(ring=>simplifyRing(ring,cleanMetres/metresPerUnit));
    return correctTopology(simpler)?simpler:rings;
  }
  for (const metres of [.18,.28,.40,.55,.72]) {
    const simpler=rings.map(ring=>simplifyRing(ring,metres/metresPerUnit));
    if (fits(simpler,PREFERRED_OUTER_POINTS)&&correctTopology(simpler)) return simpler;
  }
  // Preserve a sound source outline if it fits the existing total point budget.
  return fits(rings,BUILDING_LIMITS.maxOuterPoints)&&correctTopology(rings)?rings:null;
}

/** Uniform directions retain representative points of a full parent even when
 * its envelope is a detailed plan that never becomes a renderable shell. */
const directions=[[1,0],[2,1],[1,1],[1,2],[0,1],[-1,2],[-1,1],[-2,1],
  [-1,0],[-2,-1],[-1,-1],[-1,-2],[0,-1],[1,-2],[1,-1],[2,-1]];
export function gradeOutline(ring) {
  return [...new Set(directions.map(([x,y])=>ring.reduce((best,p)=>{
    const delta=(p[0]-best[0])*x+(p[1]-best[1])*y;
    return delta>0||delta===0&&order(p,best)<0?p:best;
  })))];
}
