import { rayTriangle } from '../../src/physics/geometry.ts';
import { sampleTerrainGrid } from '../../src/generation/terrain/surface-query.ts';
import { BUILDING_LIMITS } from '../../src/generation/buildings/model.ts';
import { ENTRY_RISER_METERS } from '../../src/generation/buildings/storeys.ts';
import { frameTransform, transformPoint } from '../../src/geo/floating-origin.ts';
import { districtMapPoint } from '../render/district-paving.mjs';

const TREAD = .27;
const MIN_TREAD = .22;
const MAX_RISERS = BUILDING_LIMITS.maxEntryRisers;

function approachHeight(point,height,street) {
  if(!street)return height;
  const [x,,z]=point,top=height+.24;
  const nearby=street.query({min:[x-.001,height,z-.001],max:[x+.001,top,z+.001]});
  let walking=height;
  for(const triangle of nearby){
    const hit=rayTriangle([x,top,z],[0,-1,0],triangle);
    if(hit!==null)walking=Math.max(walking,top-hit);
  }
  return walking;
}

export function entranceGround(terrain, street, findNeighbour) {
  if (!terrain.id) return (_point, fallback)=>fallback;
  const {x,y,level}=terrain.id;
  const scale=2**level, n=terrain.subdivisions;
  const neighbours=new Map();
  return (point, fallback) => {
    const [u,v]=districtMapPoint(terrain,point);
    const col=(u*scale-x)*n, row=(v*scale-y)*n;
    if(col>=0&&col<=n&&row>=0&&row<=n)return approachHeight(point,sampleTerrainGrid(col,row,terrain)[1],street);
    // The building can belong to a different cell than the foot of its steps.
    const cx=Math.floor(u*scale),cy=Math.floor(v*scale);
    if(!findNeighbour||cy<0||cy>=scale)return fallback;
    const key=`${cx}/${cy}`;
    if(!neighbours.has(key)){
      const neighbour=findNeighbour({scheme:'web-mercator',level,x:(cx+scale)%scale,y:cy});
      neighbours.set(key,neighbour&&{...neighbour,to:frameTransform(terrain.anchor,neighbour.packet.anchor),
        from:frameTransform(neighbour.packet.anchor,terrain.anchor)});
    }
    const neighbour=neighbours.get(key);
    if(!neighbour)return fallback;
    const {packet}=neighbour, grid=packet.subdivisions;
    const ground=sampleTerrainGrid((u*scale-cx)*grid,(v*scale-cy)*grid,packet);
    const local=transformPoint(point,neighbour.to);
    const walking=approachHeight(local,ground[1],neighbour.street);
    return transformPoint([local[0],walking,local[2]],neighbour.from)[1];
  };
}

export function entryCharacter(building, use, loading) {
  if(loading||use==='service'||use==='loading'||building.kind==='industrial')return 'service';
  if(use==='public'||building.kind==='civic')return 'public';
  if(use==='retail'||use==='office'||use==='lobby'||building.typology==='apartment')return 'street';
  return building.kind==='residential' ? 'house' : 'street';
}

export function planEntryCover({building,use,character,head,ceiling,setback,margin}) {
  const room=ceiling-head;
  if(room<.245||margin<.10)return null;
  const porch=character==='house'&&building.typology!=='terraced'&&setback>=1.14&&room>=.33&&margin>=.13&&
    ['gable','hip','half-hip','mansard','shed','gambrel','saltbox'].includes(building.roofStyle);
  const canopy=character==='public'&&['healthcare','transport','recreation'].includes(building.use)||
    character==='street'&&['office','lobby','retail'].includes(use);
  const depth=porch ? 1.04 : Math.min(.82,setback);
  if((!porch&&!canopy)||depth<.42)return null;
  const eave=head+.13;
  return {kind:porch ? 'porch' : 'canopy',depth,extra:Math.min(porch ? .32 : .26,margin),
    eave,ridge:porch ? Math.min(eave+.27,ceiling-.065) : eave+.045};
}

export function planEntryApproach({at, width, floor, ground, setback, margin, character, garage, porch}) {
  const surfaces=[], treads=[], sides=[], risers=[];
  const extra=Math.min(porch||character==='public' ? .24 : character==='house' ? .14 : .07,margin);
  const left=-extra,right=width+extra;
  const makePlan=(depth,count,landingDepth)=>({surfaces,treads,sides,risers,depth,count,landingDepth,left,right});
  const grade=z=>ground(width*.5,z);
  const thresholdRise=floor-grade(0);
  if(garage)return thresholdRise<=.09 ? makePlan(0,0,0) : null;
  const landing=porch ? 1.06 : character==='public' ? .86 :
    character==='house' ? .66 : character==='service' ? .72 : .53;
  // Fit the flight inside the available frontage. A doorway at street level
  // can sit directly against the pavement when there is no room for a slab.
  const nominalLanding=Math.min(landing,setback);
  if(nominalLanding<.16)return thresholdRise<=.09 ? makePlan(0,0,0) : null;
  const toe=grade(nominalLanding);
  if(!porch&&Math.max(thresholdRise,floor-toe)<.025)return makePlan(0,0,0);
  const minLanding=porch ? .79 : .16;
  let count=1,depth=nominalLanding,groundY=toe;
  for (;count<=MAX_RISERS;count++) {
    depth=Math.min(setback,nominalLanding+(count-1)*TREAD);
    if (depth < minLanding+(count-1)*MIN_TREAD-1e-8) return null;
    if(count>1)groundY=grade(depth);
    if(floor-groundY<=ENTRY_RISER_METERS*count)break;
  }
  if(count>MAX_RISERS)return null;

  const tread=count>1 ? Math.min(TREAD,(depth-minLanding)/(count-1)) : 0;
  const riser=Math.max(0,(floor-groundY)/count);
  const landingDepth=depth-(count-1)*tread;
  const top=(a,b,c,d)=>surfaces.push(a,b,c,a,c,d);
  if(riser<=.025){
    top(at(left,floor,0),at(right,floor,0),at(right,floor,depth),at(left,floor,depth));
  }else{
    // The capsule can touch two nosings at once. Ease the flight beneath the
    // treads so movement follows the steps without catching between them.
    const start=Math.min(setback,depth+.19);
    const low=Math.min(floor,grade(start));
    if(floor-low>start*.97)return null;
    const end=Math.min(landingDepth,Math.max(0,start-(floor-low)/.78));
    if(end>.005)top(at(left,floor,0),at(right,floor,0),at(right,floor,end),at(left,floor,end));
    top(at(left,floor,end),at(right,floor,end),at(right,low,start),at(left,low,start));
  }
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
  return makePlan(depth,count,landingDepth);
}
