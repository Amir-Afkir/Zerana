import type { StreetFurnishing } from '../generation/dressing/street-greenery.js';
import type { Vec3 } from '../geo/linear.js';

export const PARCEL_FENCE_TRIANGLES = 8;

export function parcelFenceSolids(furnishings: readonly StreetFurnishing[]): Vec3[] {
  const triangles:Vec3[]=[];
  for(const entry of furnishings){
    if(!entry.parcelBoundary)continue;
    const [x,y,z]=entry.position,sin=Math.sin(entry.bearingRad),cos=Math.cos(entry.bearingRad);
    const width=entry.widthMeters/2,length=entry.lengthMeters/2;
    const bottom:Vec3[]=[[-width,-length],[-width,length],[width,length],[width,-length]].map(([u=0,v=0])=>
      [x+u*cos+v*sin,y-.25,z-u*sin+v*cos]);
    const top=bottom.map(([a,,b]):Vec3=>[a,y+entry.heightMeters,b]);
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      triangles.push(bottom[i]!,bottom[j]!,top[j]!,bottom[i]!,top[j]!,top[i]!);
    }
  }
  return triangles;
}

export function parcelFenceArrival(furnishings:readonly StreetFurnishing[],[x,y,z]:Vec3):readonly Vec3[]|undefined {
  for(const entry of furnishings){
    if(!entry.parcelBoundary)continue;
    const [u,h,v]=entry.position,sin=Math.sin(entry.bearingRad),cos=Math.cos(entry.bearingRad);
    const dx=x-u,dz=z-v;
    const across=dx*cos-dz*sin,along=dx*sin+dz*cos;
    if(Math.abs(y-h)>.7||Math.abs(across)>.39||Math.abs(along)>entry.lengthMeters/2+.34)continue;
    const side=across<0?-1:1,offset=.58;
    return [side,-side].map(sign=>[x+(sign*offset-across)*cos,y,z-(sign*offset-across)*sin]);
  }
  return undefined;
}
