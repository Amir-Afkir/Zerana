import { vector } from '../../geo/linear.js';
import type { Vec3 } from '../../geo/linear.js';
import { MAX_GROUND_ABOVE_ROAD_METERS } from '../roads/approach-contact.js';
import { cross2, intersectConvex, partitionConvex, signedArea } from '../roads/convex.js';
import type { ConvexPolygon, Point2 } from '../roads/convex.js';
import type { TerrainCellPacket } from './terrain-builder.js';

type Triangle = readonly [Vec3, Vec3, Vec3];
type Box = readonly [number, number, number, number];
type Plane = { readonly polygon: ConvexPolygon; readonly height: (p: Point2) => number };
type CutPlane = Plane & {
  readonly maxCoverMeters: number;
  readonly retained: boolean;
  readonly retainingEdges?: readonly (readonly [Point2, Point2])[];
};
interface Removed { readonly polygon: ConvexPolygon; readonly road: Plane; readonly terrain: GroundFace }
interface CutEdge { readonly polygon: readonly [Point2, Point2]; readonly bounds: Box; readonly road: CutPlane }
interface ShoulderVertex {
  readonly polygon: readonly [Point2];
  readonly height: number;
}
interface PanelVertex {
  readonly polygon: readonly [Point2];
  readonly height?: number;
}
interface GroundPanel {
  readonly polygon: ConvexPolygon;
  readonly terrain: GroundFace;
  readonly original?: readonly [number, number, number];
}
interface GroundFace {
  readonly polygon: ConvexPolygon;
  readonly height: Plane['height'];
  readonly normal: (p: Point2) => Vec3;
  readonly uv: (p: Point2) => Point2;
}

export interface TerrainRoadFace {
  /** Travel surface of an open roadway. Bridges over lower terrain leave that terrain in place. */
  readonly points: Triangle;
  /** Maximum excavation depth within a surveyed road footprint. */
  readonly surveyedCutMeters?: number;
  /** Keep the upper terrain at a concrete retaining edge. */
  readonly retained?: true;
  /** Edges of the original triangle where the cut can expose a side wall. */
  readonly retainingEdges?: readonly (readonly [0 | 1 | 2, 0 | 1 | 2])[];
}

/** A terrain edge and its matching toe at the carriageway. */
type TerrainRetainingPanel = readonly [topA: Vec3, topB: Vec3, toeB: Vec3, toeA: Vec3];

const EDGE_TOLERANCE = .00002;
const MIN_AREA = 1e-9;
const MAX_TRIANGLES = 7200;
const MAX_OPERATIONS = 180000;
const BELOW_ROAD_METERS = .003;

const point = (p: Vec3): Point2 => [p[0], p[2]];
const read3 = (a: Float32Array, i: number): Vec3 => [a[3 * i]!, a[3 * i + 1]!, a[3 * i + 2]!];
const rounded = (p: Vec3): Vec3 => [Math.fround(p[0]), Math.fround(p[1]), Math.fround(p[2])];
const add = (a: Point2, b: Point2, t: number): Point2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const edges = (p: ConvexPolygon): [Point2, Point2][] => p.map((v, i) => [v, p[(i + 1) % p.length]!]);

function dryArea(polygon: ConvexPolygon): boolean {
  const perimeter = edges(polygon).reduce((sum, [a, b]) => sum + Math.hypot(a[0] - b[0], a[1] - b[1]), 0);
  return signedArea(polygon) > Math.max(MIN_AREA, perimeter * EDGE_TOLERANCE);
}

function extent(polygon: ConvexPolygon): Box {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of polygon) {
    minX = Math.min(minX, x); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); maxZ = Math.max(maxZ, z);
  }
  return [minX, minZ, maxX, maxZ];
}

function overlaps([ax, az, bx, bz]: Box, [cx, cz, dx, dz]: Box): boolean {
  return ax <= dx + EDGE_TOLERANCE && cx <= bx + EDGE_TOLERANCE &&
    az <= dz + EDGE_TOLERANCE && cz <= bz + EDGE_TOLERANCE;
}

function weights([a, b, c]: readonly [Point2, Point2, Point2], area: number, p: Point2): Vec3 {
  const x = cross2(b, c, p) / area, y = cross2(c, a, p) / area;
  return [x, y, 1 - x - y];
}

function face(points: Triangle) {
  const xz = [point(points[0]), point(points[1]), point(points[2])] as const;
  const area = cross2(...xz);
  if (Math.abs(area) < MIN_AREA) return null;
  const blend = (p: Point2, a: number, b: number, c: number): number => {
    const [x, y, z] = weights(xz, area, p);
    return x * a + y * b + z * c;
  };
  return {
    polygon: area > 0 ? xz : [xz[0], xz[2], xz[1]],
    height: (p: Point2) => blend(p, points[0][1], points[1][1], points[2][1]),
    blend,
  };
}

function clipByGap(polygon: ConvexPolygon, distance: (point: Point2) => number): ConvexPolygon {
  const result: Point2[] = [];
  for (const [a, b] of edges(polygon)) {
    const da = distance(a), db = distance(b);
    if (da >= 0) result.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) result.push(add(a, b, da / (da - db)));
  }
  return result;
}

function opposingInterval(a: Point2, b: Point2, c: Point2, d: Point2): Point2 | null {
  const dx = b[0] - a[0], dz = b[1] - a[1], square = dx * dx + dz * dz;
  const length = Math.sqrt(square);
  if (length <= EDGE_TOLERANCE || dx * (d[0] - c[0]) + dz * (d[1] - c[1]) >= 0 ||
      Math.abs(cross2(a, b, c)) > length * EDGE_TOLERANCE ||
      Math.abs(cross2(a, b, d)) > length * EDGE_TOLERANCE) return null;
  const parameter = (p: Point2) => ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / square;
  const lo = Math.max(0, parameter(d)), hi = Math.min(1, parameter(c));
  return (hi - lo) * length > EDGE_TOLERANCE ? [lo, hi] : null;
}

/** Remove earth that would cover the open roadway. The exposed contour
 * joins the road and shares its shape between rendering and collision. */
export function cutTerrainForRoads(terrain: TerrainCellPacket, contacts: readonly TerrainRoadFace[],
  water?: { readonly positions: Float32Array; readonly indices: Uint16Array | Uint32Array },
  preserveGrade?: (point: Point2) => boolean): TerrainCellPacket {
  if (!contacts.length || terrain.positions.length / 3 >= 65536) return terrain;
  // The narrow shoulder segments benefit from finer bins than the terrain grid.
  const n = terrain.subdivisions * 2;
  const spanX = Math.max(1e-9, terrain.bounds.max[0] - terrain.bounds.min[0]);
  const spanZ = Math.max(1e-9, terrain.bounds.max[2] - terrain.bounds.min[2]);
  const cell = (v: number, axis: 0 | 2) => Math.max(0, Math.min(n - 1, Math.floor(
    (v - terrain.bounds.min[axis]) / (axis === 0 ? spanX : spanZ) * n)));
  const bins = ([minX, minZ, maxX, maxZ]: Box): Box => [
    cell(minX - EDGE_TOLERANCE, 0), cell(minZ - EDGE_TOLERANCE, 2),
    cell(maxX + EDGE_TOLERANCE, 0), cell(maxZ + EDGE_TOLERANCE, 2),
  ];
  const index = <T extends { readonly polygon: ConvexPolygon }>(grid: Map<number, T[]>, entry: T, bounds = extent(entry.polygon)): void => {
    const [x0, z0, x1, z1] = bins(bounds);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const k = z * n + x;
      const row = grid.get(k);
      if (row) row.push(entry);
      else grid.set(k, [entry]);
    }
  };
  const empty: ReadonlySet<never> = new Set();
  const nearby = <T>(grid: Map<number, T[]>, bounds: Box): ReadonlySet<T> => {
    if (!grid.size) return empty;
    let result: Set<T> | undefined;
    const [x0, z0, x1, z1] = bins(bounds);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const entries = grid.get(z * n + x);
      if (!entries) continue;
      result ??= new Set();
      for (const entry of entries) result.add(entry);
    }
    return result ?? empty;
  };

  const roads = new Map<number, CutPlane[]>();
  const orderedContacts = contacts.some(contact => contact.retained)
    ? [...contacts.filter(contact => contact.retained), ...contacts.filter(contact => !contact.retained)] : contacts;
  for (const contact of orderedContacts) {
    const plane = face(contact.points);
    const depth=contact.surveyedCutMeters;
    if (plane) index(roads, {...plane,retained:contact.retained===true,
      ...(contact.retainingEdges ? {retainingEdges:contact.retainingEdges.map(([a,b])=>[point(contact.points[a]),point(contact.points[b])] as const)} : {}),
      maxCoverMeters:depth===undefined||!Number.isFinite(depth)
      ? MAX_GROUND_ABOVE_ROAD_METERS : Math.max(MAX_GROUND_ABOVE_ROAD_METERS,Math.min(12,depth))});
  }
  if (!roads.size) return terrain;
  const wet = new Map<number, { polygon: ConvexPolygon }[]>();
  for (let i = 0; water && i < water.indices.length; i += 3) {
    const plane = face([read3(water.positions, water.indices[i]!), read3(water.positions, water.indices[i + 1]!),
      read3(water.positions, water.indices[i + 2]!)]);
    if (!plane) continue;
    const bounds = extent(plane.polygon);
    if (nearby(roads, bounds).size) index(wet, plane, bounds);
  }

  const existingWallStart = terrain.wallStart ?? terrain.indices.length;
  const existingRetainingStart = terrain.retainingStart ?? terrain.indices.length;
  const positions = Array.from(terrain.positions), normals = Array.from(terrain.normals), uvs = Array.from(terrain.uvs);
  const ground: number[] = [];
  const min = [...terrain.bounds.min], max = [...terrain.bounds.max];
  const vertices = new Map<string, number>();
  const removedEdges = new Map<number, CutEdge[]>();
  const removedPieces: Removed[] = [];
  const panels: TerrainRetainingPanel[] = [];
  const surroundings: GroundPanel[] = [];
  let operations = 0, overBudget = false;

  const vertexKey = ([x, y, z]: Vec3, [u, v]: Point2) => `${x},${y},${z},${Math.fround(u)},${Math.fround(v)}`;
  const emit = (xyz: Triangle, tex: readonly [Point2, Point2, Point2], normalAt: GroundFace['normal']): void => {
    const a = rounded(xyz[0]), b = rounded(xyz[1]), c = rounded(xyz[2]);
    const up = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (Math.abs(up) < MIN_AREA) return;
    if ((ground.length + terrain.indices.length - existingWallStart) / 3 >= MAX_TRIANGLES ||
        positions.length / 3 + 3 >= 65536) {
      overBudget = true;
      return;
    }
    const points = [a, b, c];
    for (const i of up > 0 ? [0, 1, 2] : [0, 2, 1]) {
      const p = points[i]!;
      const uv = tex[i]!, key = vertexKey(p, uv);
      let id = vertices.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        positions.push(...p); normals.push(...normalAt(point(p))); uvs.push(...uv);
        vertices.set(key, id);
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis]!, p[axis]!);
          max[axis] = Math.max(max[axis]!, p[axis]!);
        }
      }
      ground.push(id);
    }
  };
  const xyzAt = (p: Point2, height: Plane['height']): Vec3 => [p[0], height(p), p[1]];
  const emitPanel = (p: ConvexPolygon, t: GroundFace, height = t.height): void => {
    for (let i = 1; i + 1 < p.length; i++) {
      const a = p[0]!, b = p[i + 1]!, c = p[i]!;
      emit([xyzAt(a, height), xyzAt(b, height), xyzAt(c, height)], [t.uv(a), t.uv(b), t.uv(c)], t.normal);
    }
  };

  for (let i = 0; i < existingWallStart; i += 3) {
    if (overBudget || operations > MAX_OPERATIONS) return terrain;
    const a = terrain.indices[i]!, b = terrain.indices[i + 1]!, c = terrain.indices[i + 2]!;
    const base = face([read3(terrain.positions, a), read3(terrain.positions, b), read3(terrain.positions, c)]);
    if (!base) {
      ground.push(a, b, c);
      continue;
    }
    const bounds = extent(base.polygon);
    const candidates = nearby(roads, bounds);
    const normal = (p: Point2): Vec3 => {
      const x = base.blend(p, terrain.normals[3 * a]!, terrain.normals[3 * b]!, terrain.normals[3 * c]!);
      const y = base.blend(p, terrain.normals[3 * a + 1]!, terrain.normals[3 * b + 1]!, terrain.normals[3 * c + 1]!);
      const z = base.blend(p, terrain.normals[3 * a + 2]!, terrain.normals[3 * b + 2]!, terrain.normals[3 * c + 2]!);
      const size = Math.hypot(x, y, z);
      return size > 1e-12 ? [x / size, y / size, z / size] : [0, 1, 0];
    };
    const uv = (p: Point2): Point2 => [
      base.blend(p, terrain.uvs[2 * a]!, terrain.uvs[2 * b]!, terrain.uvs[2 * c]!),
      base.blend(p, terrain.uvs[2 * a + 1]!, terrain.uvs[2 * b + 1]!, terrain.uvs[2 * c + 1]!),
    ];
    const t: GroundFace = { ...base, normal, uv };
    let left = [t.polygon];
    const initial = removedPieces.length;
    const protectedFaces = wet.size ? nearby(wet, bounds) : empty;
    for (const road of candidates) {
      if (++operations > MAX_OPERATIONS) return terrain;
      const overlap = clipByGap(intersectConvex(t.polygon, road.polygon),
        p => t.height(p) - road.height(p) + BELOW_ROAD_METERS);
      const cut = road.retained ? overlap : clipByGap(overlap, p => road.maxCoverMeters - t.height(p) + road.height(p));
      if (signedArea(cut) <= MIN_AREA) continue;
      let apertures = [cut];
      for (const waterFace of protectedFaces) {
        operations += apertures.length;
        apertures = apertures.flatMap(p => partitionConvex(p, waterFace.polygon).outside)
          .filter(dryArea);
        if (operations > MAX_OPERATIONS || apertures.length > 96) return terrain;
      }
      for (const aperture of apertures) {
        const keep: ConvexPolygon[] = [];
        for (const polygon of left) {
          if (++operations > MAX_OPERATIONS) return terrain;
          const { inside, outside } = partitionConvex(polygon, aperture);
          if (signedArea(inside) <= MIN_AREA) {
            keep.push(polygon);
            continue;
          }
          const entry = { polygon: inside, road, terrain: t };
          for (const edge of edges(inside)) {
            const bounds = extent(edge);
            index(removedEdges, {polygon:edge, bounds, road}, bounds);
          }
          removedPieces.push(entry);
          keep.push(...outside);
        }
        left = keep;
        if (left.length > 96) return terrain;
        if (!left.length) break;
      }
      if (!left.length) break;
    }
    for (const polygon of left) {
      surroundings.push(initial === removedPieces.length
        ? { polygon, terrain: t, original: [a, b, c] }
        : { polygon, terrain: t });
    }
  }
  if (!removedPieces.length) return terrain;
  for (let i = 0; i < terrain.positions.length / 3; i++) {
    const p = read3(terrain.positions, i), uv: Point2 = [terrain.uvs[2 * i]!, terrain.uvs[2 * i + 1]!];
    vertices.set(vertexKey(p, uv), i);
  }

  // Record both ends of each exposed road edge. They belong to both terrain
  // panels sharing this point, including panels that needed no local cut.
  const shoulder = new Map<number, ShoulderVertex[]>();
  const samples = new Map<string, ShoulderVertex>();
  const addShoulder = (p: Point2, height: number): void => {
    const key = p.map(v => Math.round(v / EDGE_TOLERANCE)).join(',');
    const previous = samples.get(key);
    if (!previous || height < previous.height) samples.set(key, { polygon: [previous?.polygon[0] ?? p], height });
  };
  for (const { polygon, terrain: t } of surroundings) {
    for (const [a, b] of edges(polygon)) {
      const intervals: { range: Point2; road: CutPlane }[] = [];
      const edgeBounds = extent([a,b]);
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (const {polygon:[c,d],bounds,road} of nearby(removedEdges, edgeBounds)) {
        if (!overlaps(edgeBounds, bounds)) continue;
        if (++operations > MAX_OPERATIONS) return terrain;
        const range = opposingInterval(a, b, c, d);
        if (range) intervals.push({ range, road });
      }
      intervals.sort((l, r) => l.range[0] - r.range[0] || Number(r.road.retained) - Number(l.road.retained) || l.range[1] - r.range[1]);
      let covered = 0;
      for (const { range, road } of intervals) {
        const from = Math.max(range[0], covered), to = range[1];
        if ((to - from) * length <= EDGE_TOLERANCE) continue;
        covered = to;
        const p = add(a, b, from), q = add(a, b, to);
        if (road.retained) {
          const onSide = !road.retainingEdges || road.retainingEdges.some(([a,b]) => {
            const length = Math.hypot(b[0]-a[0], b[1]-a[1]);
            return length>EDGE_TOLERANCE && Math.abs(cross2(a,b,p))<length*EDGE_TOLERANCE &&
              Math.abs(cross2(a,b,q))<length*EDGE_TOLERANCE;
          });
          if (onSide) {
            if (!preserveGrade?.(add(p, q, .5))) {
              const topA = t.height(p), topB = t.height(q), toeA = road.height(p), toeB = road.height(q);
              if (Math.max(topA - toeA, topB - toeB) > .05)
                panels.push([[p[0],topA,p[1]], [q[0],topB,q[1]],
                  [q[0],Math.min(toeB,topB)-.035,q[1]], [p[0],Math.min(toeA,topA)-.035,p[1]]]);
            }
            continue;
          }
          // Transverse joins lead onto other floors and paths and need the normal terrain shoulder.
        }
        for (const p0 of [p, q]) {
          if (preserveGrade?.(p0)) continue;
          const height = road.height(p0);
          if (t.height(p0) - height > .00001) addShoulder(p0, height);
        }
      }
    }
  }
  for (const sample of samples.values()) index(shoulder, sample);
  const panelVertices = new Map<number, PanelVertex[]>();
  const movedKnots = new Map<number, PanelVertex[]>();
  const corners = new Map<string, PanelVertex>();
  const cornerKey = ([x, z]: Point2) => `${Math.fround(x)},${Math.fround(z)}`;
  if (samples.size) for (const {polygon} of surroundings) for (const p of polygon) {
    const key = cornerKey(p);
    if (corners.has(key)) continue;
    let height: number | undefined;
    for (const {polygon:[q],height:y} of nearby(shoulder, [p[0], p[1], p[0], p[1]])) {
      // A corner can fall within the edge tolerance in both directions.
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 2 * EDGE_TOLERANCE) continue;
      height = Math.min(height ?? y, y);
    }
    const knot: PanelVertex = {polygon:[p], ...(height === undefined ? {} : {height})};
    corners.set(key, knot);
    index(panelVertices, knot);
    if (height !== undefined) index(movedKnots, knot);
  }
  for (const sample of samples.values()) {
    index(panelVertices, sample);
    index(movedKnots, sample);
  }
  for (const { polygon, terrain: t, original } of surroundings) {
    if (!movedKnots.size || !nearby(movedKnots, extent(polygon)).size) {
      if (original) ground.push(...original);
      else emitPanel(polygon, t);
      continue;
    }
    const boundary: { point: Point2; height: number }[] = [];
    const appendBoundary = (point: Point2, height: number): void => {
      const previous = boundary.at(-1);
      if (previous && Math.hypot(point[0] - previous.point[0], point[1] - previous.point[1]) <= EDGE_TOLERANCE) {
        previous.height = Math.min(previous.height, height);
      } else boundary.push({point,height});
    };
    let affected = false;
    for (const [a, b] of edges(polygon)) {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const edgeBounds = extent([a,b]);
      const alongEdge = (p: Point2): number | null => {
        if (!overlaps(edgeBounds, [p[0],p[1],p[0],p[1]]) ||
            Math.abs(cross2(a, b, p)) > length * EDGE_TOLERANCE) return null;
        const along = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / length;
        return along < -EDGE_TOLERANCE || along > length + EDGE_TOLERANCE ? null : Math.max(0, along);
      };
      const startHeight = Math.min(t.height(a), corners.get(cornerKey(a))?.height ?? Infinity);
      const joinsShoulder = startHeight < t.height(a) ||
        (corners.get(cornerKey(b))?.height ?? Infinity) < t.height(b) ||
        (length > EDGE_TOLERANCE && [...nearby(movedKnots, edgeBounds)].some(({polygon:[p]}) => alongEdge(p) !== null));
      if (!joinsShoulder) {
        appendBoundary(a,startHeight);
        continue;
      }
      const cuts = [{ along: 0, height: startHeight }];
      if (length > EDGE_TOLERANCE) for (const {polygon:[p],height} of nearby(panelVertices, edgeBounds)) {
        const along = alongEdge(p);
        if (along === null) continue;
        if (++operations > MAX_OPERATIONS) return terrain;
        if (along >= length - EDGE_TOLERANCE) continue;
        cuts.push({along, height:height ?? t.height(add(a, b, along / length))});
      }
      // Both sides of a changed edge use the same retained and lowered knots.
      affected = true;
      cuts.sort((a, b) => a.along - b.along);
      let previous = -Infinity;
      for (const sample of cuts) {
        if (sample.along - previous <= EDGE_TOLERANCE) {
          const last = boundary[boundary.length - 1]!;
          last.height = Math.min(last.height, sample.height);
          continue;
        }
        previous = sample.along;
        const p = add(a, b, length > 0 ? sample.along / length : 0);
        appendBoundary(p,Math.min(t.height(p), sample.height));
      }
    }
    if (!affected) {
      if (original) ground.push(...original);
      else emitPanel(polygon, t);
      continue;
    }
    const first = boundary[0], last = boundary.at(-1);
    if (first && last && first !== last &&
        Math.hypot(first.point[0] - last.point[0], first.point[1] - last.point[1]) <= EDGE_TOLERANCE) {
      first.height = Math.min(first.height,last.height);
      boundary.pop();
    }
    // Peel convex ears instead of fanning from a boundary vertex. Inserted
    // points can be collinear and must still participate in both shared edges.
    for (let area = signedArea(boundary.map(v=>v.point)); boundary.length >= 3;) {
      const n = boundary.length;
      const corner = boundary.findIndex(({ point: b }, i) => {
        const a = boundary[(i + n - 1) % n]!.point, c = boundary[(i + 1) % n]!.point;
        const ear = cross2(a, b, c) / 2;
        const tolerance = Math.max(MIN_AREA, EDGE_TOLERANCE * Math.hypot(c[0] - a[0], c[1] - a[1]) / 2);
        return ear > tolerance && (n === 3 || area - ear > tolerance);
      });
      if (corner < 0) {
        const panel = boundary.map(v => v.point);
        if (signedArea(panel) > MIN_AREA) {
          const middle: Point2 = [
            boundary.reduce((n, v) => n + v.point[0], 0) / boundary.length,
            boundary.reduce((n, v) => n + v.point[1], 0) / boundary.length,
          ];
          for (let i = 0; i < boundary.length; i++) {
            const a = boundary[i]!, b = boundary[(i + 1) % boundary.length]!;
            if (cross2(middle, a.point, b.point) <= MIN_AREA) continue;
            emit([xyzAt(middle, t.height), [b.point[0],b.height,b.point[1]], [a.point[0],a.height,a.point[1]]],
              [t.uv(middle),t.uv(b.point),t.uv(a.point)], t.normal);
          }
        }
        break;
      }
      const a = boundary[(corner + n - 1) % n]!, b = boundary[corner]!, c = boundary[(corner + 1) % n]!;
      const xyz = ({ point: p, height }: typeof a): Vec3 => [p[0], height, p[1]];
      emit([xyz(a), xyz(c), xyz(b)], [t.uv(a.point), t.uv(c.point), t.uv(b.point)], t.normal);
      area -= cross2(a.point, b.point, c.point) / 2;
      boundary.splice(corner, 1);
    }
  }
  // A cut can fill a narrow cell. Keep its ground collider below the road.
  if (!ground.length) for (const entry of removedPieces) {
    emitPanel(entry.polygon, entry.terrain, p => entry.road.height(p) - .04);
  }
  const retaining: number[] = [];
  const appendFace = (corners: readonly Vec3[], normal: Vec3): void => {
    const ids = corners.map(corner => {
      const p = rounded(corner), uv: Point2 = [0,0];
      const key = `${vertexKey(p, uv)},${normal.map(n => Math.round(n*2048)).join(',')}`;
      let id = vertices.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        positions.push(...p); normals.push(...normal); uvs.push(...uv);
        vertices.set(key, id);
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis]!, p[axis]!);
          max[axis] = Math.max(max[axis]!, p[axis]!);
        }
      }
      return id;
    });
    const [a,b,c,d] = ids as [number,number,number,number];
    retaining.push(a,b,c,a,c,d);
  };
  for (const [a,b,c,d] of panels) {
    const length = Math.hypot(b[0]-a[0], b[2]-a[2]);
    const normal = vector((b[2]-a[2])/length,0,(a[0]-b[0])/length);
    const crest = (p: Vec3): Vec3 => [p[0], p[1]+.045, p[2]];
    const lip = (p: Vec3): Vec3 => [p[0]+normal[0]*.15, p[1]-.02, p[2]+normal[2]*.15];
    const topA = crest(a), topB = crest(b);
    appendFace([topA,topB,c,d], normal);
    appendFace([topA,topB,lip(topB),lip(topA)], vector(0,1,0));
  }
  const retainingStart = ground.length + existingRetainingStart - existingWallStart;
  if (overBudget || ground.length + terrain.indices.length - existingWallStart + retaining.length > MAX_TRIANGLES*3 ||
      positions.length / 3 >= 65536) return terrain;
  const indices = new Uint16Array(ground.length + terrain.indices.length - existingWallStart + retaining.length);
  indices.set(ground); indices.set(terrain.indices.subarray(existingWallStart), ground.length);
  indices.set(retaining, ground.length + terrain.indices.length - existingWallStart);
  return {
    ...terrain, indices, wallStart: ground.length,
    ...(retainingStart < indices.length ? {retainingStart} : {}),
    positions: new Float32Array(positions), normals: new Float32Array(normals), uvs: new Float32Array(uvs),
    bounds: { min: vector(min[0]!, min[1]!, min[2]!), max: vector(max[0]!, max[1]!, max[2]!) },
  };
}
