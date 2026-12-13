import { projectMercator } from '../../geo/mercator.js';
import { degrees, toRadians } from '../../geo/units.js';

const point = (lon: number, lat: number) => projectMercator(toRadians(degrees(lon)), toRadians(degrees(lat)));
// Lower Manhattan and Midtown. The waterfront remains governed by the
// mapped water and park polygons, and the style stops south of Central Park.
const boundary = [
  [-74.020,40.698], [-73.997,40.700], [-73.974,40.728], [-73.960,40.757],
  [-73.9696,40.7657], [-73.9828,40.7694], [-74.006,40.758], [-74.022,40.726],
].map(([lon,lat]) => point(lon!,lat!));
const bounds = [
  Math.min(...boundary.map(p=>p.u)),Math.min(...boundary.map(p=>p.v)),
  Math.max(...boundary.map(p=>p.u)),Math.max(...boundary.map(p=>p.v)),
] as const;

export function inManhattan(u: number, v: number): boolean {
  if (u<bounds[0] || u>bounds[2] || v<bounds[1] || v>bounds[3]) return false;
  let inside=false;
  for(let i=0,j=boundary.length-1;i<boundary.length;j=i++){
    const a=boundary[j]!, b=boundary[i]!;
    if((a.v>v)!==(b.v>v) && u<a.u+(b.u-a.u)*(v-a.v)/(b.v-a.v))inside=!inside;
  }
  return inside;
}

export const MANHATTAN_STREET_REVISION = 'manhattan-street-v4';
