import type { BuildingFootprint, BuildingUse } from '../buildings/model.js';
import type { HydroFootprint } from '../hydro/conditioned-elevation.js';
import { inRing } from '../hydro/conditioned-elevation.js';
import { signedArea } from '../roads/convex.js';
import type { Point2 } from '../roads/convex.js';
import { value } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import type { RoadGraph } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';

export interface UrbanGroundArea {
  readonly cover: 'PAVERS' | 'CONCRETE';
  readonly rings: readonly (readonly Point2[])[];
}

interface Access {
  readonly a: Point2;
  readonly b: Point2;
  readonly pavedFootway: boolean;
  readonly footway: boolean;
  readonly halfWidth: number;
}

const PUBLIC_USES = new Set<BuildingUse>(['civic', 'cultural', 'education', 'healthcare', 'religious', 'transport', 'recreation']);
const MAX_SITES = 192;
const MAX_ENTRANCE_GAP_METERS = 24;
const MAX_BASIN_CONTEXT_METERS = 42;

const clamp = (value: number, minimum: number, maximum: number): number => Math.max(minimum, Math.min(maximum, value));
const difference = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point2, b: Point2): number => a[0] * b[0] + a[1] * b[1];
const offset = (point: Point2, step: Point2, distance: number): Point2 => [point[0] + step[0] * distance, point[1] + step[1] * distance];
const isPublic = (building: BuildingFootprint): boolean => PUBLIC_USES.has(building.use ?? building.kind) || building.groundFloorUse === 'public';

function centre(ring: readonly Point2[]): Point2 {
  const sum = ring.reduce((total: Point2, point) => [total[0] + point[0], total[1] + point[1]], [0, 0]);
  return [sum[0] / ring.length, sum[1] / ring.length];
}

function plane(origin: Point2) {
  const [east, south] = metricAt(origin);
  const toLocal = ([u, v]: Point2): Point2 => [(u + Math.round(origin[0] - u) - origin[0]) * east, (v - origin[1]) * south];
  const toMercator = ([x, y]: Point2): Point2 => [origin[0] + x / east, origin[1] + y / south];
  return { toLocal, toMercator };
}

function project(point: Point2, a: Point2, b: Point2): Point2 {
  const delta = difference(b, a);
  return offset(a, delta, clamp(dot(difference(point, a), delta) / (dot(delta, delta) || 1), 0, 1));
}

function publicAccess(graph: RoadGraph): Access[] {
  const result: Access[] = [];
  for (const edge of graph.edges) {
    const { attributes } = edge;
    if (attributes.structure !== 'ground' || attributes.access === 'restricted' || attributes.surface === 'unpaved' ||
        attributes.pedestrianRole === 'crossing') continue;
    const style = resolveRoadSurfaceStyle(attributes);
    if (!style || style.material === 'earth') continue;
    const footway = style.material === 'paved-path';
    if (!footway && !['STREET', 'SERVICE', 'TERTIARY', 'SECONDARY', 'PRIMARY'].includes(attributes.category)) continue;
    result.push({ a: [value(edge.a.u), value(edge.a.v)], b: [value(edge.b.u), value(edge.b.v)],
      pavedFootway: footway && attributes.surface === 'paved', footway, halfWidth: style.widthMeters / 2 });
  }
  return result;
}

function localAccess(access: readonly Access[], toLocal: (point: Point2) => Point2, radius: number): Access[] {
  const result: Access[] = [];
  for (const item of access) {
    const a = toLocal(item.a), b = toLocal(item.b);
    if (a.some((coord, axis) => Math.min(coord, b[axis]!) > radius || Math.max(coord, b[axis]!) < -radius)) continue;
    result.push({ ...item, a, b });
  }
  return result;
}

function corridor(start: Point2, end: Point2, startHalfWidth: number, endHalfWidth: number): Point2[] {
  const [x, y] = difference(end, start), length = Math.hypot(x, y);
  const lateral: Point2 = [-y / length, x / length];
  return [offset(start,lateral,-startHalfWidth), offset(end,lateral,-endHalfWidth),
    offset(end,lateral,endHalfWidth), offset(start,lateral,startHalfWidth)];
}

function entryApproach(building: BuildingFootprint, access: readonly Access[]): UrbanGroundArea | null {
  const isPublicSite = isPublic(building);
  const gap = isPublicSite ? MAX_ENTRANCE_GAP_METERS : 10;
  const { toLocal, toMercator } = plane(building.outer[0]!);
  const outer = building.outer.map(toLocal);
  const radius = Math.max(...outer.map(point => Math.hypot(...point))) + gap + 6;
  const roads = localAccess(access, toLocal, radius);
  const winding = Math.sign(signedArea(outer));
  let best: { score: number; wall: number; road: Access; start: Point2; end: Point2 } | null = null;

  for (let i = 0; i < outer.length; i++) {
    if (building.entryEdge !== undefined && building.entryEdge !== i) continue;
    const a = outer[i]!, b = outer[(i + 1) % outer.length]!;
    const [dx, dy] = difference(b, a), wall = Math.hypot(dx, dy);
    if (wall < 2.5 || winding === 0) continue;
    const start: Point2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const outside: Point2 = [winding * dy / wall, -winding * dx / wall];
    for (const road of roads) {
      const point = project(start, road.a, road.b);
      const delta = difference(point, start), distance = Math.hypot(...delta);
      if (distance > gap || distance < 1 || dot(delta, outside) < distance * .64) continue;
      // The walk joins the near shoulder of a car road. On a footway the
      // separately rendered path overlaps the join and keeps its own surface.
      const margin = road.footway ? 0 : road.halfWidth;
      if (distance - margin < .8) continue;
      const end = offset(start, delta, (distance - margin) / distance);
      if (inRing(offset(start,delta,.55), outer)) continue;
      const score = distance - Math.min(wall, 20) * .12 + (road.footway ? 0 : 3);
      if (best === null || score < best.score) best = { score, wall, road, start, end };
    }
  }
  if (!best) return null;
  const startWidth = clamp(best.wall * .22, 1.4, isPublicSite ? 3.8 : 2.6);
  const endWidth = best.road.footway ? Math.max(1.15,best.road.halfWidth) : 1.5;
  return { cover: isPublicSite ? 'PAVERS' : 'CONCRETE',
    rings: [corridor(best.start,best.end,startWidth,endWidth).map(toMercator)] };
}

function basinForecourt(basin: HydroFootprint, buildings: readonly BuildingFootprint[], access: readonly Access[]): UrbanGroundArea[] {
  const ring = basin.rings[0];
  if (!ring?.length || basin.kind !== 'COMPACT_STANDING_WATER') return [];
  const near = ring[0]![0];
  const origin = centre(ring.map(([u,v]) => [u + Math.round(near - u),v]));
  const { toLocal, toMercator } = plane(origin);
  if (ring.some(point => Math.hypot(...toLocal(point)) > 6)) return [];
  const localOrigin: Point2 = [0,0];

  let connection: { point: Point2; distance: number } | null = null;
  for (const road of localAccess(access, toLocal, 22)) {
    if (!road.pavedFootway) continue;
    const point = project(localOrigin,road.a,road.b), distance = Math.hypot(...point);
    if (distance <= 22 && (!connection || distance < connection.distance)) connection = { point, distance };
  }
  // A compact pool or pond only warrants a pavement with an urban frontage,
  // a public building near by and a paved pedestrian link.
  if (!connection) return [];
  let frontage: { point: Point2; distance: number; width: number } | null = null;
  let publicSite = false;
  for (const building of buildings) {
    const outer = building.outer.map(toLocal);
    if (inRing(localOrigin,outer)) return [];
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i]!, b = outer[(i + 1) % outer.length]!;
      const projected = project(localOrigin,a,b), distance = Math.hypot(...projected);
      if (distance <= MAX_BASIN_CONTEXT_METERS && isPublic(building)) publicSite = true;
      const width = Math.hypot(...difference(b,a));
      if (width >= 5 && distance >= 3 && distance <= 15 && (!frontage || distance < frontage.distance)) {
        frontage = { point: projected, distance, width };
      }
    }
  }
  if (!frontage || !publicSite) return [];
  const far = offset(localOrigin,frontage.point,-3.5 / frontage.distance);
  const wallWidth = clamp(frontage.width * .43, 3.8, 8);
  const court = corridor(frontage.point,far,wallWidth,Math.min(10,wallWidth + 2.5));
  const areas: UrbanGroundArea[] = [{ cover: 'PAVERS', rings: [court.map(toMercator)] }];
  if (connection.distance > 3 && !inRing(connection.point,court)) {
    areas.push({ cover: 'PAVERS', rings: [corridor(localOrigin,connection.point,1.9,1.15).map(toMercator)] });
  }
  return areas;
}

/** Estimated surface footprints in Mercator space. Each recipe uses stable
 * source geometry; terrain cell clipping and mapped-material precedence live
 * in the land-cover raster. The result never moves a terrain vertex. */
export function inferUrbanGround(buildings: readonly BuildingFootprint[], graph: RoadGraph,
  waterFootprints: readonly HydroFootprint[] = []): readonly UrbanGroundArea[] {
  const forms = buildings.filter(building => building.outer.length >= 3)
    .sort((a,b) => a.id.localeCompare(b.id) || a.sourceKey.localeCompare(b.sourceKey));
  const civic = forms.filter(isPublic);
  const access = publicAccess(graph);
  if (!forms.length || !access.length) return [];
  const result: UrbanGroundArea[] = [];
  if (civic.length) for (const basin of waterFootprints) {
    if (result.length >= MAX_SITES) break;
    result.push(...basinForecourt(basin,forms,access).slice(0, MAX_SITES - result.length));
  }
  const shops = forms.filter(building => !isPublic(building) && (building.groundFloorUse === 'retail' || building.use === 'commercial'));
  for (const building of [...civic,...shops]) {
    if (result.length >= MAX_SITES) break;
    const area = entryApproach(building,access);
    if (area) result.push(area);
  }
  return result;
}
