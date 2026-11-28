import { geodeticToEcef } from '../../geo/ecef.js';
import { geodeticRadians } from '../../geo/geodetic.js';
import type { Vec3 } from '../../geo/linear.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { ecefToThreeLocal } from '../../geo/three-frame.js';
import { meters } from '../../geo/units.js';
import { metricAt } from '../roads/footprint.js';
import { ROAD_SURFACE_LIMITS, validateRoadSurface } from '../roads/surface.js';
import type { RoadSurfacePacket } from '../roads/surface.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import type { RetainingWall, RetainingWallStation } from './retaining-wall-model.js';

type Point = readonly [number, number];
type Vertex = {readonly u: number; readonly v: number; readonly height: number};
type Bounds = readonly [number, number, number, number];
type RoadWithDetails = RoadSurfacePacket & {readonly walkableIndices?: Uint16Array; readonly paintCoordinates?: Float32Array};
type WallEdges = {readonly left: Point; readonly right: Point; readonly station: RetainingWallStation};

const MAX_WALLS = 64;
const MAX_STATIONS = 192;
const MAX_COLLIDER_INDICES = 8192 * 3;
const CONCRETE: Vec3 = [.46, .445, .419];
const CAP: Vec3 = [.53, .515, .49];
const PARAPET: Vec3 = [.585, .57, .543];

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

function section(stations: readonly RetainingWallStation[], i: number, thickness: number): WallEdges {
  const station = stations[i]!, p = stations[Math.max(0, i - 1)]!, q = stations[Math.min(stations.length - 1, i + 1)]!;
  const [mx, my] = metricAt([station.u, station.v]);
  const normal = (a: RetainingWallStation, b: RetainingWallStation): Point => {
    const x = (b.u - a.u) * mx, z = (b.v - a.v) * my;
    const length = Math.hypot(x, z);
    return length > 0 ? [-z / length, x / length] : [0, 0];
  };
  const before = normal(p, station), after = normal(station, q);
  const x = before[0] + after[0], z = before[1] + after[1], length = Math.hypot(x, z);
  const [nx, nz] = length > .05 ? [x / length, z / length] : after;
  const divisor = nx * after[0] + nz * after[1];
  const half = thickness / 2 / (i === 0 || i === stations.length - 1 ? 1 : Math.max(.7, divisor));
  const u = nx * half / mx, v = nz * half / my;
  return {left: [station.u - u, station.v - v], right: [station.u + u, station.v + v], station};
}

function interpolate(a: Vertex, b: Vertex, t: number): Vertex {
  return {u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t, height: a.height + (b.height - a.height) * t};
}

function clip(triangle: readonly Vertex[], [west, north, east, south]: Bounds): readonly Vertex[] {
  if (triangle.every(p => p.u < west) || triangle.every(p => p.u >= east) || triangle.every(p => p.v < north) ||
    triangle.every(p => south === 1 ? p.v > south : p.v >= south)) return [];
  let polygon: readonly Vertex[] = triangle;
  for (const [axis, edge, sign] of [['u', west, 1], ['v', north, 1], ['u', east, -1], ['v', south, -1]] as const) {
    if (polygon.every(p => (p[axis] - edge) * sign >= 0)) continue;
    const kept: Vertex[] = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
      const da = (a[axis] - edge) * sign, db = (b[axis] - edge) * sign;
      if (da >= 0) kept.push(a);
      if (da * db < 0) kept.push({...interpolate(a, b, da / (da - db)), [axis]: edge});
    }
    if (kept.length < 3) return [];
    polygon = kept;
  }
  return polygon;
}

function cross(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const x = b[0] - a[0], y = b[1] - a[1], z = b[2] - a[2];
  const u = c[0] - a[0], v = c[1] - a[1], w = c[2] - a[2];
  return [y * w - z * v, z * u - x * w, x * v - y * u];
}

const altitude = ([u, v]: Point, height: number): Vertex => ({u, v, height});

function extend(base: Float32Array, values: ArrayLike<number>): Float32Array;
function extend(base: Uint16Array, values: ArrayLike<number>): Uint16Array;
function extend(base: Float32Array | Uint16Array, values: ArrayLike<number>): Float32Array | Uint16Array {
  const output = base instanceof Float32Array ? new Float32Array(base.length + values.length) : new Uint16Array(base.length + values.length);
  output.set(base);
  output.set(values, base.length);
  return output;
}

/** Append a continuous solid wall to the same packet used by rendering and
 * street collisions. Triangulate before clipping so both cells cut the same
 * faces and no cell boundary is mistaken for a physical end of the wall. */
export function appendRetainingWalls<P extends RoadWithDetails>(road: P, terrain: TerrainCellPacket,
  walls: readonly RetainingWall[]): P & {readonly walkableIndices: Uint16Array} {
  if (walls.length > MAX_WALLS) throw new Error('BRIDGE_WALL_MESH_BUDGET');
  const {x, y, level} = terrain.id, n = 2 ** level;
  const bounds: Bounds = [x / n, y / n, (x + 1) / n, (y + 1) / n];
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], uvs: number[] = [], indices: number[] = [];
  const vertices = new Map<string, number>(), baseVertex = road.positions.length / 3;
  const walkable = road.walkableIndices ?? new Uint16Array(0);
  const project = (p: Vertex): Vec3 => {
    const geo = unprojectMercator(p);
    const local = ecefToThreeLocal(geodeticToEcef(geodeticRadians(geo.longitudeRad, geo.latitudeRad, meters(p.height))), terrain.anchor);
    return [Math.fround(local[0]), Math.fround(local[1]), Math.fround(local[2])];
  };
  const triangle = (source: readonly Vertex[], color: Vec3): void => {
    const polygon = clip(source, bounds);
    if (polygon.length < 3) return;
    const points = polygon.map(project);
    for (let i = 1; i + 1 < points.length; i++) {
      const normal = cross(points[0]!, points[i]!, points[i + 1]!);
      const magnitude = Math.hypot(...normal);
      if (magnitude <= 1e-9) continue;
      const unit = normal.map(value => Math.fround(value / magnitude));
      for (const j of [0, i, i + 1]) {
        const p = points[j]!, vertex = polygon[j]!;
        const uv = [clamp01(vertex.u * n - x), clamp01(1 - (vertex.v * n - y))];
        const key = [...p, ...unit, ...color, ...uv].join(',');
        let index = vertices.get(key);
        if (index === undefined) {
          index = baseVertex + positions.length / 3;
          if (index >= ROAD_SURFACE_LIMITS.maxVertices) throw new Error('BRIDGE_WALL_MESH_BUDGET');
          vertices.set(key, index);
          positions.push(...p); normals.push(...unit); colors.push(...color); uvs.push(...uv);
        }
        indices.push(index);
      }
      if (road.indices.length + indices.length > ROAD_SURFACE_LIMITS.maxTriangles * 3 ||
        walkable.length + indices.length > MAX_COLLIDER_INDICES) throw new Error('BRIDGE_WALL_MESH_BUDGET');
    }
  };
  const quad = (a: Vertex, b: Vertex, c: Vertex, d: Vertex, color: Vec3): void => {
    triangle([a, b, c], color);
    triangle([a, c, d], color);
  };
  for (const wall of [...walls].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) {
    if (wall.stations.length > MAX_STATIONS) throw new Error('BRIDGE_WALL_MESH_BUDGET');
    if (wall.stations.length < 2 || !Number.isFinite(wall.thicknessMeters) || wall.thicknessMeters <= 0 ||
      wall.stations.some(s => ![s.u, s.v, s.bottomMeters, s.topMeters, s.guardHeightMeters].every(Number.isFinite) ||
        s.bottomMeters > s.topMeters || s.guardHeightMeters < 0 || s.v < 0 || s.v > 1)) throw new Error('BRIDGE_WALL_MODEL');
    let near = (x + .5) / n;
    const stations = wall.stations.map(s => {
      const u = s.u + Math.round(near - s.u);
      near = u;
      return {...s, u};
    });
    const outer = stations.reduce((a, b) => Math.abs(a.v - .5) >= Math.abs(b.v - .5) ? a : b);
    const [mx, my] = metricAt([outer.u, outer.v]);
    // The limited mitre is narrower than one wall thickness on either side.
    const dx = wall.thicknessMeters / mx, dy = wall.thicknessMeters / my;
    if (stations.every(s => s.u < bounds[0] - dx) || stations.every(s => s.u > bounds[2] + dx) ||
      stations.every(s => s.v < bounds[1] - dy) || stations.every(s => s.v > bounds[3] + dy)) continue;
    const sections = stations.map((_, i) => section(stations, i, wall.thicknessMeters));
    const band = (a: WallEdges, b: WallEdges, baseA: number, baseB: number, headA: number, headB: number, color: Vec3): void => {
      quad(altitude(a.left, baseA), altitude(a.left, headA), altitude(b.left, headB), altitude(b.left, baseB), color);
      quad(altitude(a.right, baseA), altitude(b.right, baseB), altitude(b.right, headB), altitude(a.right, headA), color);
    };
    for (let i = 1; i < sections.length; i++) {
      const a = sections[i - 1]!, b = sections[i]!;
      const {bottomMeters: lowA, topMeters: topA, guardHeightMeters: guardA} = a.station;
      const {bottomMeters: lowB, topMeters: topB, guardHeightMeters: guardB} = b.station;
      band(a, b, lowA, lowB, topA, topB, CONCRETE);
      if (guardA > 0 || guardB > 0) band(a, b, topA, topB, topA + guardA, topB + guardB, PARAPET);
      quad(altitude(a.left, topA + guardA), altitude(a.right, topA + guardA),
        altitude(b.right, topB + guardB), altitude(b.left, topB + guardB), guardA > 0 || guardB > 0 ? PARAPET : CAP);
      quad(altitude(a.left, lowA), altitude(b.left, lowB), altitude(b.right, lowB), altitude(a.right, lowA), CONCRETE);
    }
    for (const [end, reverse] of [[sections[0]!, false], [sections.at(-1)!, true]] as const) {
      const [left, right] = reverse ? [end.right, end.left] : [end.left, end.right];
      const {bottomMeters, topMeters, guardHeightMeters} = end.station;
      quad(altitude(left, bottomMeters), altitude(right, bottomMeters), altitude(right, topMeters), altitude(left, topMeters), CONCRETE);
      if (guardHeightMeters > 0) quad(altitude(left, topMeters), altitude(right, topMeters),
        altitude(right, topMeters + guardHeightMeters), altitude(left, topMeters + guardHeightMeters), PARAPET);
    }
  }
  if (!indices.length) return {...road, walkableIndices: walkable};
  const next = {...road, positions: extend(road.positions, positions), normals: extend(road.normals, normals),
    colors: extend(road.colors, colors), uvs: extend(road.uvs, uvs), indices: extend(road.indices, indices),
    walkableIndices: extend(walkable, indices), triangleCount: road.triangleCount + indices.length / 3,
    ...(road.paintCoordinates ? {paintCoordinates: extend(road.paintCoordinates, new Float32Array(positions.length))} : {})};
  const bytes = next.positions.byteLength + next.normals.byteLength + next.colors.byteLength + next.uvs.byteLength +
    next.indices.byteLength + next.walkableIndices.byteLength + (next.paintCoordinates?.byteLength ?? 0) +
    road.sourceTiles.reduce((sum, key) => sum + 48 + key.length * 2, 0) + 1024;
  if (bytes > ROAD_SURFACE_LIMITS.maxBytes) throw new Error('BRIDGE_WALL_MESH_BUDGET');
  validateRoadSurface(next, terrain);
  return next;
}
