import type { WorldCellId } from '../geo/cell-scheme.js';
import type { EcefPosition, GeodeticPosition } from '../geo/geodetic.js';
import { ecefPosition, geodeticRadians } from '../geo/geodetic.js';
import { ecefToGeodetic, geodeticToEcef } from '../geo/ecef.js';
import { MercatorCellScheme, cellId } from '../geo/mercator-cell-scheme.js';
import { MERCATOR_MAX_LATITUDE_RAD, projectMercator } from '../geo/mercator.js';
import type { Vec3 } from '../geo/linear.js';
import { meters, radians } from '../geo/units.js';
import { cellFootprintVolume, streamCellKey } from './selection.js';
import type { CellInterest, StreamPlan } from './selection.js';

const scheme = new MercatorCellScheme();
const MAX_PREDICTED_WINDOWS = 2;
export interface SlidingWindowPlan extends StreamPlan {
  readonly activeKeys: ReadonlySet<string>;
  readonly prefetchKeys: ReadonlySet<string>;
}
/** A square neighbourhood. Longitude wraps; coverage edges never wrap latitude. */
export function cellWindow(center: WorldCellId, dx = 0, dy = 0, side: 3 | 5 = 3): readonly WorldCellId[] {
  scheme.getStableKey(center);
  if (![dx, dy].every(v => Number.isInteger(v) && Math.abs(v) <= 1)) throw new RangeError('INVALID_WINDOW_SHIFT');
  const n = 2 ** center.level, cells = new Map<string, WorldCellId>();
  if (side!==3&&side!==5||side===5&&n<side) throw new RangeError('INVALID_WINDOW_SIDE');
  const half=(side-1)/2, north=center.y+dy-half;
  const startY=side===5?Math.max(0,Math.min(n-side,north)):north;
  for (let y = startY; y < startY+side; y++) {
    if (y < 0 || y >= n) continue;
    for (let x = center.x + dx - half; x <= center.x + dx + half; x++) {
      const id = cellId(center.level, ((x % n) + n) % n, y);
      cells.set(streamCellKey(id), id);
    }
  }
  return [...cells.values()];
}
/** Trace the next cell boundaries in travel order. A diagonal velocity can
 * enter through just one edge well before it reaches the other edge. */
function* upcomingCenters(position: EcefPosition, start: GeodeticPosition, velocity: Vec3, center: WorldCellId,
  seconds: number, includeFirstBoundary: boolean) {
  const projection = seconds || 1;
  const future = ecefToGeodetic(ecefPosition(meters(position.xMeters+velocity[0]*projection),
    meters(position.yMeters+velocity[1]*projection),meters(position.zMeters+velocity[2]*projection)));
  const a=projectMercator(start.longitudeRad,start.latitudeRad);
  const b=projectMercator(future.longitudeRad,radians(Math.max(-MERCATOR_MAX_LATITUDE_RAD,
    Math.min(MERCATOR_MAX_LATITUDE_RAD,future.latitudeRad))));
  const n=2**center.level, u=a.u*n, v=a.v*n;
  const du=(b.u+Math.round(a.u-b.u)-a.u)*n, dv=(b.v-a.v)*n;
  const dx=Math.sign(du), dy=Math.sign(dv);
  if(!dx&&!dy)return;
  let x=center.x, y=center.y;
  const count=seconds>0?MAX_PREDICTED_WINDOWS:1;
  for(let i=0;i<count;i++){
    const across=dx===0?Infinity:(x+Number(dx>0)-u)/du;
    const down=dy===0?Infinity:(y+Number(dy>0)-v)/dv;
    if(Math.min(across,down)>1&&!(i===0&&includeFirstBoundary))break;
    if(across<=down)x+=dx;
    if(down<=across)y+=dy;
    if(y<0||y>=n)break;
    yield cellId(center.level,(x+n)%n,y);
  }
}
/** A topological window is NOT a metre radius. Priorities use WGS84 footprint
 * chord distances; direction uses ECEF velocity rotated to local East/South.
 * No player scale, mesh vertices or global coordinates are modified. */
export function selectSlidingWindow(position: EcefPosition, velocity: Vec3, level: number, side: 3 | 5 = 3,
  lookaheadSeconds = 0, includeFirstBoundary = false, options?: { readonly prioritizeUpcomingSupport: boolean }): SlidingWindowPlan {
  if (!Number.isInteger(level) || level < 15 || level > 21) throw new RangeError('INVALID_WINDOW_LEVEL');
  if (!Number.isFinite(lookaheadSeconds) || lookaheadSeconds<0 || lookaheadSeconds>8)
    throw new RangeError('INVALID_WINDOW_LOOKAHEAD');
  if (velocity.length !== 3 || !velocity.every(Number.isFinite) || Math.hypot(...velocity) > 100)
    throw new RangeError('INVALID_STREAM_VELOCITY');
  const p = ecefToGeodetic(position), center = scheme.getCellAt(p, level);
  const base = geodeticToEcef(geodeticRadians(p.longitudeRad, p.latitudeRad, meters(0)));
  const sinLon = Math.sin(p.longitudeRad), cosLon = Math.cos(p.longitudeRad);
  const sinLat = Math.sin(p.latitudeRad), cosLat = Math.cos(p.latitudeRad);
  const east = -sinLon * velocity[0] + cosLon * velocity[1];
  const south = sinLat * cosLon * velocity[0] + sinLat * sinLon * velocity[1] - cosLat * velocity[2];
  // Ignore near-rest jitter. The legacy immediate strip uses eight sectors.
  const moving = Math.hypot(east, south) >= .25, ratio = Math.SQRT2 - 1;
  const dx = moving && Math.abs(east) >= Math.abs(south) * ratio ? Math.sign(east) : 0;
  const dy = moving && Math.abs(south) >= Math.abs(east) * ratio ? Math.sign(south) : 0;
  const active = cellWindow(center,0,0,side), activeKeys = new Set(active.map(streamCellKey));
  const inner = side===5?new Set(cellWindow(center).map(streamCellKey)):activeKeys;
  const extra=new Map<string,{id:WorldCellId;priority:number}>();
  const upcomingSupport = new Set<string>();
  const prefetch=(cells:readonly WorldCellId[],priority:number)=>{
    for(const id of cells){
      const key=streamCellKey(id);
      if(!activeKeys.has(key)&&!extra.has(key))extra.set(key,{id,priority});
    }
  };
  if(moving&&side===5&&(lookaheadSeconds>0||includeFirstBoundary)){
    let priority=4;
    for(const predicted of upcomingCenters(position,p,velocity,center,lookaheadSeconds,includeFirstBoundary)) {
      prefetch(cellWindow(predicted,0,0,side),priority++);
      if(options?.prioritizeUpcomingSupport)
        for(const id of cellWindow(predicted))upcomingSupport.add(streamCellKey(id));
    }
  }else if(moving)prefetch(cellWindow(center,dx,dy,side),4);
  if(moving&&side===3&&lookaheadSeconds>0){
    const n=2**level;
    for(const fraction of [.33,.67,1]){
      const seconds=lookaheadSeconds*fraction;
      const predicted=scheme.getCellAt(ecefToGeodetic(ecefPosition(
        meters(position.xMeters+velocity[0]*seconds),meters(position.yMeters+velocity[1]*seconds),
        meters(position.zMeters+velocity[2]*seconds))),level);
      const deltaX=((predicted.x-center.x+n/2)%n+n)%n-n/2;
      const x=(center.x+Math.max(-2,Math.min(2,deltaX))+n)%n;
      const y=center.y+Math.max(-2,Math.min(2,predicted.y-center.y));
      prefetch(cellWindow(cellId(level,x,y),0,0,side),5);
    }
  }
  const prefetchKeys = new Set(extra.keys()), centerKey = streamCellKey(center);
  const wanted: CellInterest[] = [...active,...[...extra.values()].map(({id})=>id)].map(id => {
    const key = streamCellKey(id), visible = activeKeys.has(key), volume = cellFootprintVolume(id);
    const distanceMeters = Math.max(0, Math.hypot(base.xMeters - volume.center.xMeters,
      base.yMeters - volume.center.yMeters, base.zMeters - volume.center.zMeters) - volume.radiusMeters);
    // Keep current support first, then prepare the approaching core before
    // filling the outside of either visual window.
    const priority = key === centerKey ? 0 : inner.has(key) ? 1 :
      upcomingSupport.has(key) ? 1.5 : visible ? 2 : extra.get(key)!.priority;
    return { id, key, visible, physics: visible, priority, distanceMeters };
  });
  wanted.sort((a, b) => a.priority - b.priority || a.distanceMeters - b.distanceMeters || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { wanted, activeKeys, prefetchKeys, retained: new Set(wanted.map(i => i.key)), centerKey, candidates: wanted.length };
}
