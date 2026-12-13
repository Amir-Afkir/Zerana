import { rayTriangle } from '../../src/physics/geometry.ts';
import { sampleTerrainGrid } from '../../src/generation/terrain/surface-query.ts';
import { entryFlight } from '../../src/generation/buildings/entry-stairs.ts';
import { frameTransform, transformPoint } from '../../src/geo/floating-origin.ts';
import { districtMapPoint } from '../render/district-paving.mjs';

export { entryCharacter } from '../../src/generation/buildings/entry-stairs.ts';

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
  const flight=entryFlight({floor,grade,setback,character,garage,porch});
  if(!flight)return null;
  const {depth,count,landingDepth,tread,riser,rampStart,rampEnd,rampFloor}=flight;
  if(garage&&!depth&&[left,right].some(x=>Math.abs(floor-ground(x,0))>.095))return null;
  if(garage&&depth>0){
    // Both wheels must meet the driveway, including on cross sloping ground.
    const toe=x=>ground(x,depth);
    const valid=x=>{
      const rise=floor-toe(x);
      return rise>=.015&&rise<=.16*depth&&[0,.25,.5,.75].every(t=>ground(x,t*depth)<=floor-t*rise+.012);
    };
    if(![left,right].every(valid)||Math.abs(toe(left)-toe(right))>.05*width)return null;
    const a=at(left,floor,0),b=at(right,floor,0),c=at(right,toe(right)+.004,depth),d=at(left,toe(left)+.004,depth);
    surfaces.push(a,b,c,a,c,d);
    const bottom=(x,z)=>at(x,ground(x,z)-.045,z);
    sides.push([a,d,bottom(left,depth),bottom(left,0)],[b,bottom(right,0),bottom(right,depth),c]);
    return {...makePlan(depth,0,0),apron:true};
  }
  if(!count)return makePlan(0,0,0);
  const top=(a,b,c,d)=>surfaces.push(a,b,c,a,c,d);
  if(riser<=.025){
    top(at(left,floor,0),at(right,floor,0),at(right,floor,depth),at(left,floor,depth));
  }else{
    // The capsule can touch two nosings at once. Ease the flight beneath the
    // treads so movement follows the steps without catching between them.
    if(rampEnd>.005)top(at(left,floor,0),at(right,floor,0),at(right,floor,rampEnd),at(left,floor,rampEnd));
    top(at(left,floor,rampEnd),at(right,floor,rampEnd),at(right,rampFloor,rampStart),at(left,rampFloor,rampStart));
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
