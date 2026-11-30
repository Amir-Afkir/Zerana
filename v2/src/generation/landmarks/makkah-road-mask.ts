import type { WorldCellId } from '../../geo/cell-scheme.js';
import type { ConvexPolygon, Point2 } from '../roads/convex.js';
import { MAKKAH_CLOCK_SITE, MAKKAH_CLOCK_TOWERS, MAKKAH_HARAM, MAKKAH_HARAM_SITE, siteMercator } from './catalog.js';
import type { Landmark } from './catalog.js';

function rectangle(west: number, north: number, east: number, south: number): ConvexPolygon {
  return [[west, north], [east, north], [east, south], [west, south]];
}

/** Split the concave site perimeter into convex bands between its vertex rows.
 * Within one band no polygon edge starts, ends or crosses another edge. */
function siteBands(ring: readonly Point2[]): readonly ConvexPolygon[] {
  const rows = [...new Set(ring.map(point => point[1]))].sort((a,b) => a-b);
  const edges = ring.map((a,i) => {
    const b = ring[(i+1)%ring.length]!;
    return a[1] < b[1] ? [a,b] as const : [b,a] as const;
  });
  const xAt = ([a,b]: readonly [Point2,Point2], z: number): number =>
    z === a[1] ? a[0] : z === b[1] ? b[0] : a[0]+(b[0]-a[0])*(z-a[1])/(b[1]-a[1]);
  const pieces: ConvexPolygon[] = [];
  for (let i=0; i+1<rows.length; i++) {
    const north=rows[i]!, south=rows[i+1]!, middle=(north+south)/2;
    const active=edges.filter(([a,b])=>a[1]<=north&&b[1]>=south).sort((a,b)=>xAt(a,middle)-xAt(b,middle));
    for (let j=0; j+1<active.length; j+=2) {
      const left=active[j]!, right=active[j+1]!;
      const nw=xAt(left,north), ne=xAt(right,north), sw=xAt(left,south), se=xAt(right,south);
      const piece: Point2[] = [[nw,north]];
      if (ne!==nw) piece.push([ne,north]);
      piece.push([se,south]);
      if (sw!==se) piece.push([sw,south]);
      pieces.push(piece);
    }
  }
  return pieces;
}

function toMercator(site: Landmark, outline: ConvexPolygon) {
  const polygon=outline.map(([x,z]): Point2=>{
    const {u,v}=siteMercator(site,x,z);
    return [u,v];
  });
  const us=polygon.map(p=>p[0]), vs=polygon.map(p=>p[1]);
  return {polygon,west:Math.min(...us),north:Math.min(...vs),east:Math.max(...us),south:Math.max(...vs)};
}

const reservedPaving = [
  ...siteBands(MAKKAH_HARAM.outline).map(polygon=>toMercator(MAKKAH_HARAM_SITE,polygon)),
  toMercator(MAKKAH_HARAM_SITE,rectangle(...MAKKAH_HARAM.apron)),
  ...MAKKAH_CLOCK_TOWERS.map(({x,z,width,depth})=>toMercator(MAKKAH_CLOCK_SITE,
    rectangle(x-width/2,z-depth/2,x+width/2,z+depth/2))),
];

/** The authored ground and tower bases own their draped footprint. The caller
 * subtracts these pieces from the render and raised walkable triangles together. */
export function makkahRoadMask({x,y,level}: WorldCellId): readonly ConvexPolygon[] {
  const n=2**level, west=x/n, north=y/n, east=(x+1)/n, south=(y+1)/n;
  return reservedPaving.filter(piece=>piece.east>west&&piece.west<east&&piece.south>north&&piece.north<south)
    .map(piece=>piece.polygon);
}
