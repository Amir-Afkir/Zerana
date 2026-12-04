import { rayTriangle } from '../../src/physics/geometry.ts';
import { sampleTerrainGrid } from '../../src/generation/terrain/surface-query.ts';
import { BUILDING_LIMITS } from '../../src/generation/buildings/model.ts';
import { districtMapPoint } from '../render/district-paving.mjs';

const RISER = .18; // Leave clearance below the player's 22 cm step limit.
const TREAD = .27;
const MIN_TREAD = .22;
const MAX_RISERS = BUILDING_LIMITS.maxEntryRisers;

export function entranceGround(terrain, street) {
  if (!terrain.id) return (_point, fallback)=>fallback;
  const {x,y,level}=terrain.id;
  const scale=2**level, n=terrain.subdivisions;
  return (point, fallback) => {
    const [u,v]=districtMapPoint(terrain,point);
    const col=(u*scale-x)*n, row=(v*scale-y)*n;
    // The frontage of a building can extend beyond its owning cell.
    if(col<0||col>n||row<0||row>n)return fallback;
    const height=sampleTerrainGrid(col,row,terrain)[1];
    if(!street)return height;
    const [px,,pz]=point, top=height+.24;
    const nearby=street.query({min:[px-.001,height,pz-.001],max:[px+.001,top,pz+.001]});
    let walking=height;
    for (const triangle of nearby) {
      const hit=rayTriangle([px,top,pz],[0,-1,0],triangle);
      if(hit!==null)walking=Math.max(walking,top-hit);
    }
    return walking;
  };
}

export function entryCharacter(building, use, loading) {
  if(loading || building.kind==='industrial')return 'service';
  if(building.kind==='civic')return 'public';
  if(use==='retail'||use==='office'||use==='lobby'||building.typology==='apartment')return 'street';
  return building.kind==='residential' ? 'house' : 'street';
}

export function planEntryApproach({at, width, floor, ground, setback, margin, character, loading}) {
  const surfaces=[], treads=[], sides=[], risers=[];
  const makePlan=(depth, count)=>({surfaces,treads,sides,risers,depth,count});
  const grade=z=>ground(width*.5,z);
  if (loading) {
    const rise=floor-grade(0);
    if(rise<=.09)return makePlan(0,0);
    const depth=Math.max(.45,rise*2.35);
    const end=grade(depth)-.015;
    const a=at(0,floor,0),b=at(width,floor,0),c=at(width,end,depth),d=at(0,end,depth);
    surfaces.push(a,b,c,a,c,d);
    treads.push(...surfaces);
    return makePlan(depth,0);
  }

  const landing=character==='public' ? .86 : character==='house' ? .66 : .53;
  // Fit the flight inside the available frontage. A doorway at street level
  // can sit directly against the pavement when there is no room for a slab.
  const nominalLanding=Math.min(landing,setback);
  if(nominalLanding<.16)return floor-grade(0)<=.09 ? makePlan(0,0) : null;
  const toe=grade(nominalLanding+.05);
  if(Math.max(floor-grade(0),floor-toe)<.025)return makePlan(0,0);
  let count=1, depth=nominalLanding, groundY=toe;
  for (;count<=MAX_RISERS;count++) {
    const steps=(count-1)*TREAD;
    depth=Math.min(setback,nominalLanding+steps);
    if (depth < .16+(count-1)*MIN_TREAD-1e-8) return null;
    groundY=grade(depth+.05);
    if(floor-groundY<=RISER*count)break;
  }
  if(count>MAX_RISERS)return null;

  const tread=count>1 ? Math.min(TREAD,(depth-.16)/(count-1)) : 0;
  const extra=Math.min(character==='public' ? .24 : character==='house' ? .14 : .07,margin);
  const left=-extra,right=width+extra;
  const riser=Math.max(0,(floor-groundY)/count);
  const landingFront=depth-(count-1)*tread;
  // As with interior stairs, let the capsule ride over the step nosings.
  // The eased portion ends at the landing and stays inside the frontage.
  const start=Math.min(setback,depth+.19);
  const low=Math.min(floor,grade(start));
  if(floor-low>start*.97)return null;
  const end=Math.min(landingFront,Math.max(0,start-(floor-low)/.78));
  const top=(a,b,c,d)=>surfaces.push(a,b,c,a,c,d);
  if(end>.005)top(at(left,floor,0),at(right,floor,0),at(right,floor,end),at(left,floor,end));
  if(start-end>.005)top(at(left,floor,end),at(right,floor,end),at(right,low,start),at(left,low,start));
  let back=0;
  for (let step=0;step<count;step++) {
    const front=depth-(count-1-step)*tread, y=floor-step*riser;
    const a=at(left,y,back), b=at(right,y,back), c=at(right,y,front), d=at(left,y,front);
    const bottom=(x,z)=>at(x,Math.min(y-.025,ground(x,z)-.06),z);
    const e=bottom(left,front), f=bottom(right,front);
    treads.push(a,b,c,a,c,d);
    sides.push([a,d,e,bottom(left,back)],[b,bottom(right,back),f,c]);
    // Only the lowest riser reaches the ground. Higher faces stop at the
    // tread below, so there is no hidden wall behind the next step.
    const lower=step+1<count ? [at(left,y-riser,front),at(right,y-riser,front)] : [e,f];
    risers.push([d,c,lower[1],lower[0]]);
    back=front;
  }
  return makePlan(depth,count);
}
