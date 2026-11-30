import { metricAt } from '../roads/footprint.js';

type Point = readonly [number, number];

/** Metre coordinates along the longest observed edge, shared by every child cell. */
export function parcelFrame(ring: readonly Point[]) {
  if (ring.length<3) return null;
  const origin=ring[0]!, [mx,mz]=metricAt(origin);
  let ax=0, az=0, longest=0;
  for (let i=0;i<ring.length;i++) {
    const a=ring[i]!, b=ring[(i+1)%ring.length]!;
    const dx=(b[0]-a[0])*mx, dz=(b[1]-a[1])*mz, length=Math.hypot(dx,dz);
    if (length>longest) { longest=length; ax=dx/length; az=dz/length; }
  }
  if (longest<.1) return null;
  if (ax<0 || (ax===0 && az<0)) { ax=-ax; az=-az; }
  const project=([u,v]:Point):Point=> {
    const x=(u-origin[0])*mx, z=(v-origin[1])*mz;
    return [x*ax+z*az,-x*az+z*ax];
  };
  const world=(a:number,b:number):Point=>[origin[0]+(a*ax-b*az)/mx,origin[1]+(a*az+b*ax)/mz];
  let a0=Infinity,a1=-Infinity,b0=Infinity,b1=-Infinity;
  for (const p of ring) {
    const [a,b]=project(p);
    a0=Math.min(a0,a); a1=Math.max(a1,a); b0=Math.min(b0,b); b1=Math.max(b1,b);
  }
  return {a0,a1,b0,b1,project,world,bearing:Math.atan2(ax,az)};
}
