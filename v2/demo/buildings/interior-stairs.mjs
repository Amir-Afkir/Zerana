const WIDTH = 1.10;
const LANDING = 1.05;
const MARGIN = .23;
const MAX_RISER = .18;
const MIN_TREAD = .25;

const rectangle = (x0, z0, x1, z1) => [[x0,z0],[x1,z0],[x1,z1],[x0,z1]];
const runFor = rise => Math.ceil(rise / MAX_RISER) * MIN_TREAD;

function layout(kind, rise) {
  const run = runFor(kind === 'straight' ? rise : rise / 2);
  const end = run + WIDTH;
  const first = [[0,0],[WIDTH,0],[WIDTH,run],[0,run]];
  if (kind === 'straight') return {
    opening: first, bounds: [0,-LANDING,WIDTH,run+LANDING], flights: [first], ends: [0,2],
  };
  if (kind === 'l') return {
    opening: [[0,0],[WIDTH,0],[WIDTH,run],[end,run],[end,end],[0,end]],
    bounds: [0,-LANDING,end+LANDING,end], flights: [first,[[WIDTH,end],[WIDTH,run],[end,run],[end,end]]],
    turn: rectangle(0,run,WIDTH,end), ends: [0,3],
  };
  return {
    opening: [[0,0],[WIDTH,0],[2*WIDTH,0],[2*WIDTH,end],[0,end]],
    bounds: [0,-LANDING,2*WIDTH,end], flights: [first,[[WIDTH,run],[2*WIDTH,run],[2*WIDTH,0],[WIDTH,0]]],
    turn: rectangle(0,run,2*WIDTH,end), ends: [0,1],
  };
}

function inside(x, z, ring) {
  let enclosed = false;
  for (let i=0, j=ring.length-1;i<ring.length;j=i++) {
    const [a,b]=ring[i], [c,d]=ring[j];
    if ((b>z)!==(d>z) && x < a+(c-a)*(z-b)/(d-b)) enclosed = !enclosed;
  }
  return enclosed;
}

function segmentTouchesBox(a, b, bounds) {
  let first = 0, last = 1;
  for (let axis = 0; axis < 2; axis++) {
    const delta = b[axis] - a[axis], low = bounds[axis], high = bounds[axis+2];
    if (Math.abs(delta) < 1e-9) {
      if (a[axis]<low || a[axis]>high) return false;
      continue;
    }
    const t0 = (low-a[axis])/delta, t1 = (high-a[axis])/delta;
    first = Math.max(first,Math.min(t0,t1));
    last = Math.min(last,Math.max(t0,t1));
    if (first > last) return false;
  }
  return true;
}

function overlaps(points, box) {
  const x = points.map(p=>p[0]), z = points.map(p=>p[1]);
  return Math.min(...x)<box[2] && Math.max(...x)>box[0] && Math.min(...z)<box[3] && Math.max(...z)>box[1];
}

function doorClearance(building, entrance, garage=false) {
  const a=building.outer[entrance.edge],b=building.outer[(entrance.edge+1)%building.outer.length];
  if(!a||!b)return null;
  const ex=b[0]-a[0],ez=b[2]-a[2],length=Math.hypot(ex,ez);
  if(length<.1)return null;
  const x=a[0]+ex*entrance.fraction,z=a[2]+ez*entrance.fraction;
  const dx=ex/length,dz=ez/length;
  const winding=Math.sign(building.outer.reduce((sum,[u,,v],i)=>{
    const [p,,q]=building.outer[(i+1)%building.outer.length];
    return sum+(u-x)*(q-z)-(p-x)*(v-z);
  },0));
  const width=garage ? 1.6 : 1.5, depth=garage ? 5 : 1.7, outside=garage ? .20 : 1.7;
  return {
    corners:rectangle(-width,-depth,width,outside).map(([s,t])=>[x+s*dx+t*winding*dz,0,z+s*dz-t*winding*dx]),
    includes(gx,gz,pad=0){
      const outward=winding*((gx-x)*dz-(gz-z)*dx);
      return Math.abs((gx-x)*dx+(gz-z)*dz)<=width+pad&&outward>=-depth-pad&&outward<=outside+pad;
    },
  };
}

export function extraDoorClearances(building) {
  const doors=[building.secondaryEntrance,building.publicExit,...(building.publicEntrances??[])].filter(Boolean).map(entrance=>doorClearance(building,entrance));
  if(building.garageAccess&&!building.garageAccess.decorative)doors.push(doorClearance(building,building.garageAccess,true));
  return doors.filter(Boolean);
}

export function blocksStairClearance({origin,axes:[ux,uz,vx,vz],reserved},points) {
  return overlaps(points.map(([x,,z])=>[(x-origin[0])*ux+(z-origin[2])*uz,
    (x-origin[0])*vx+(z-origin[2])*vz]),reserved);
}

function locate(building, at, width, footprint, template, kind, keep=[]) {
  const door = at(width/2,0,0), along = at(width/2+1,0,0), inward = at(width/2,0,-1);
  const u = [along[0]-door[0],along[2]-door[2]], v = [inward[0]-door[0],inward[2]-door[2]];
  const entries = [rectangle(-width/2-.34,-.1,width/2+.34,1.5).map(([x,z])=>at(x+width/2,0,-z))];
  for(const clearance of extraDoorClearances(building))entries.push(clearance.corners);
  const parts=[...template.flights,...(template.turn ? [template.turn] : [])].map(points=>{
    const xs=points.map(p=>p[0]), zs=points.map(p=>p[1]);
    return [Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs)];
  });
  let best, closest = Infinity;
  for (const [ux,uz,vx,vz] of [[...u,...v],[...v,-u[0],-u[1]],[-u[0],-u[1],-v[0],-v[1]],[-v[0],-v[1],...u]]) {
    const local = ([x,,z]) => [(x-door[0])*ux+(z-door[2])*uz,(x-door[0])*vx+(z-door[2])*vz];
    const rings = footprint.map(ring=>ring.map(local));
    const entryZones = entries.map(points=>points.map(local));
    const exclusions=keep.map(points=>points.map(local));
    const xs=rings[0].map(p=>p[0]), zs=rings[0].map(p=>p[1]);
    const [a,b,c,d]=template.bounds;
    const x0=Math.min(...xs)-a+MARGIN, x1=Math.max(...xs)-c-MARGIN;
    const z0=Math.min(...zs)-b+MARGIN, z1=Math.max(...zs)-d-MARGIN;
    if (x1<x0 || z1<z0) continue;
    const segments = rings.flatMap(ring=>ring.map((point,i)=>[point,ring[(i+1)%ring.length]]));
    const subdivisions = (lo,hi) => Math.max(1,Math.min(17,Math.ceil((hi-lo)/.42)));
    const nx=subdivisions(x0,x1), nz=subdivisions(z0,z1);
    for (let i=0;i<=nx;i++) for (let j=0;j<=nz;j++) {
      const x=x0+(x1-x0)*i/nx, z=z0+(z1-z0)*j/nz;
      const score=Math.hypot(x+WIDTH/2,z-LANDING/2);
      if (score>=closest) continue;
      const reserved=[x+a,z+b,x+c,z+d];
      if(exclusions.some(points=>overlaps(points,reserved)))continue;
      if (entryZones.some(points=>parts.some(([a,b,c,d])=>overlaps(points,[x+a,z+b,x+c,z+d])))) continue;
      const clearance=MARGIN-.0001;
      const test=[reserved[0]-clearance,reserved[1]-clearance,reserved[2]+clearance,reserved[3]+clearance];
      if (!inside((test[0]+test[2])/2,(test[1]+test[3])/2,rings[0]) ||
          rings.slice(1).some(ring=>inside((test[0]+test[2])/2,(test[1]+test[3])/2,ring)) ||
          segments.some(([from,to])=>segmentTouchesBox(from,to,test))) continue;
      const point = ([s,t],y) => [door[0]+(x+s)*ux+(z+t)*vx,y,door[2]+(x+s)*uz+(z+t)*vz];
      const footprintClearance={origin:door,axes:[ux,uz,vx,vz],reserved};
      best={kind,...template,point,clearance:footprintClearance,blocks:points=>blocksStairClearance(footprintClearance,points)};
      closest=score;
    }
  }
  return best;
}

/** Use a shared U-shaped opening for stacked flights, with separate departure and arrival lanes. */
export function chooseStairs(building, at, width, elevations, footprint=[building.outer,...building.holes], keep=[]) {
  if (elevations.length<2) return null;
  const rise=elevations[1]-elevations[0];
  if (elevations.length>2) {
    const maxRise=Math.max(...elevations.slice(1).map((height,i)=>height-elevations[i]));
    const stacked=locate(building,at,width,footprint,layout('u',maxRise),'u',keep);
    if (stacked) return {...stacked,elevations};
  }
  for (const kind of ['straight','l','u']) {
    const stairs=locate(building,at,width,footprint,layout(kind,rise),kind,keep);
    if (stairs) return {...stairs,elevations:elevations.slice(0,2)};
  }
  return null;
}

function facingUp(a,b,c) {
  return (b[2]-a[2])*(c[0]-a[0]) < (b[0]-a[0])*(c[2]-a[2]) ? [a,c,b] : [a,b,c];
}

const quad = (target,a,b,c,d) => target.push(a,b,c,a,c,d);
const top = (target,a,b,c,d) => target.push(...facingUp(a,b,c),...facingUp(a,c,d));
const mix = ([x,z],[a,b],t) => [x+(a-x)*t,z+(b-z)*t];

export function buildStairs(stairs) {
  const steps=[], treads=[], rails=[], ramps=[], barriers=[];
  const routes=[];
  const {point, flights, opening, ends, elevations, turn}=stairs;
  function guard(a,b,low,high) {
    const height=1.02, first=point(a,low), last=point(b,high);
    const [dx,dz]=[last[0]-first[0],last[2]-first[2]], length=Math.hypot(dx,dz);
    if (length<.01) return;
    quad(barriers,point(a,low),point(b,high),point(b,high+height),point(a,low+height));
    const across=[-dz/length,dx/length];
    const beam = (p,q,y,z,half) => {
      const corner=(r,h,side)=>[r[0]+across[0]*half*side,h,r[2]+across[1]*half*side];
      quad(rails,corner(p,y,-1),corner(q,z,-1),corner(q,z+.055,-1),corner(p,y+.055,-1));
      quad(rails,corner(p,y,1),corner(p,y+.055,1),corner(q,z+.055,1),corner(q,z,1));
      top(rails,corner(p,y+.055,-1),corner(q,z+.055,-1),corner(q,z+.055,1),corner(p,y+.055,1));
    };
    beam(first,last,low+height-.055,high+height-.055,.035);
    const posts = Math.ceil(length/.49);
    for (let i=0;i<=posts;i++) {
      const t=i/posts, y=low+(high-low)*t;
      const [x,,z]=point(mix(a,b,t),y);
      const centre=[x,y,z];
      const side=[dx/length*.023,dz/length*.023];
      const left=[x-side[0],y,z-side[1]], right=[x+side[0],y,z+side[1]];
      quad(rails,left,right,[right[0],y+height,right[2]],[left[0],y+height,left[2]]);
      quad(rails,[centre[0]-across[0]*.023,y,centre[2]-across[1]*.023],
        [centre[0]+across[0]*.023,y,centre[2]+across[1]*.023],
        [centre[0]+across[0]*.023,y+height,centre[2]+across[1]*.023],
        [centre[0]-across[0]*.023,y+height,centre[2]-across[1]*.023]);
    }
  }
  for (let level=1;level<elevations.length;level++) {
    const low=elevations[level-1], high=elevations[level], rise=(high-low)/flights.length;
    const route=[];
    for (const [i,[a,b,c,d]] of flights.entries()) {
      const base=low+i*rise, end=base+rise;
      const start=mix(a,b,.5), finish=mix(d,c,.5);
      const run=Math.hypot(finish[0]-start[0],finish[1]-start[1]);
      const extend=(p,q,meters)=>mix(p,q,-meters/run);
      if(i===0) route.push(point(extend(start,finish,.48),base));
      else route.push(point(extend(start,finish,WIDTH*.5),base));
      route.push(point(start,base),point(finish,end));
      if(i===flights.length-1) route.push(point(extend(finish,start,.48),end));
      else route.push(point(extend(finish,start,WIDTH*.5),end));
      top(ramps,point(a,base),point(b,base),point(c,end),point(d,end));
      guard(a,d,base,end);
      guard(b,c,base,end);
      const count=Math.ceil(rise/MAX_RISER);
      for (let step=0;step<count;step++) {
        const from=step/count, to=(step+1)/count;
        const left=mix(a,d,from), right=mix(b,c,from), y=base+rise*to;
        const nextLeft=mix(a,d,to), nextRight=mix(b,c,to);
        const first=steps.length;
        top(steps,point(left,y),point(right,y),point(nextRight,y),point(nextLeft,y));
        treads.push(...steps.slice(first));
        quad(steps,point(left,base+rise*from),point(right,base+rise*from),point(right,y),point(left,y));
        const bottom=base+rise*from-.10;
        quad(steps,point(left,bottom),point(left,y),point(nextLeft,y),point(nextLeft,y-.10));
        quad(steps,point(right,bottom),point(nextRight,y-.10),point(nextRight,y),point(right,y));
        quad(steps,point(left,bottom),point(nextLeft,y-.10),point(nextRight,y-.10),point(right,bottom));
      }
    }
    routes.push(route);
    if (turn) {
      const [a,b,c,d]=turn, y=low+rise;
      top(steps,...turn.map(p=>point(p,y)));
      top(ramps,...turn.map(p=>point(p,y)));
      guard(c,d,y,y);
      guard(d,a,y,y);
      if (stairs.kind==='u') guard(b,c,y,y);
    }
    for (const [i,a] of opening.entries()) {
      if (i===ends[1] || i===ends[0] && level<elevations.length-1) continue;
      guard(a,opening[(i+1)%opening.length],high,high);
    }
  }
  return {steps,treads,rails,ramps,barriers,routes};
}
