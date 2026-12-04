import { geodeticToEcef } from '../../geo/ecef.js';
import { geodeticRadians } from '../../geo/geodetic.js';
import type { Vec3 } from '../../geo/linear.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { ecefToThreeLocal } from '../../geo/three-frame.js';
import { meters } from '../../geo/units.js';
import { metricAt } from '../roads/footprint.js';
import { ROAD_SURFACE_LIMITS, validateRoadSurface } from '../roads/surface.js';
import type { RoadSurfacePacket } from '../roads/surface.js';
import { ROAD_MATERIAL_MODE } from '../roads/surface-style.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import type { RetainingWall, RetainingWallStation } from './retaining-wall-model.js';

type Point = readonly [number, number];
type Vertex = {readonly u: number; readonly v: number; readonly height: number; readonly wallHeight: number;
  readonly distanceMeters: number};
type Bounds = readonly [number, number, number, number];
type RoadWithDetails = RoadSurfacePacket & {readonly walkableIndices?: Uint16Array; readonly paintCoordinates?: Float32Array};
type WallEdges = {readonly left: Point; readonly right: Point; readonly station: RetainingWallStation;
  readonly distanceMeters: number};

const MAX_WALLS = 64;
const MAX_STATIONS = 192;
const MAX_COLLIDER_INDICES = 8192 * 3;
const CONCRETE: Vec3 = [.46, .445, .419];
const CAP: Vec3 = [.53, .515, .49];
const PARAPET: Vec3 = [.585, .57, .543];
const QUAY_STONE: Vec3 = [.39, .359, .309];
const QUAY_COPING: Vec3 = [.48, .443, .386];

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

function section(stations: readonly RetainingWallStation[], i: number, thickness: number, distanceMeters: number): WallEdges {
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
  return {left: [station.u - u, station.v - v], right: [station.u + u, station.v + v], station,distanceMeters};
}

function interpolate(a: Vertex, b: Vertex, t: number): Vertex {
  return {u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t, height: a.height + (b.height - a.height) * t,
    wallHeight: a.wallHeight + (b.wallHeight - a.wallHeight) * t,
    distanceMeters: a.distanceMeters + (b.distanceMeters - a.distanceMeters) * t};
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

const altitude = ([u, v]: Point, height: number, wallHeight = 1, distanceMeters = 0): Vertex =>
  ({u, v, height, wallHeight, distanceMeters});

function extend(base: Float32Array, values: ArrayLike<number>): Float32Array;
function extend(base: Uint16Array, values: ArrayLike<number>): Uint16Array;
function extend(base: Float32Array | Uint16Array, values: ArrayLike<number>): Float32Array | Uint16Array {
  const output = base instanceof Float32Array ? new Float32Array(base.length + values.length) : new Uint16Array(base.length + values.length);
  output.set(base);
  output.set(values, base.length);
  return output;
}

/** Use the same faces and boundary intersections for both scenery and collision. */
export function buildRetainingWallGeometry(terrain: Pick<TerrainCellPacket, 'id' | 'anchor'>,
  walls: readonly RetainingWall[], maxVertices: number = ROAD_SURFACE_LIMITS.maxVertices,
  maxIndices: number = MAX_COLLIDER_INDICES) {
  if (walls.length > MAX_WALLS) throw new Error('BRIDGE_WALL_MESH_BUDGET');
  const {x, y, level} = terrain.id, n = 2 ** level;
  const bounds: Bounds = [x / n, y / n, (x + 1) / n, (y + 1) / n];
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], uvs: number[] = [], indices: number[] = [];
  const vertices = new Map<string, number>(), paintCoordinates: number[] = [];
  const project = (p: Vertex): Vec3 => {
    const geo = unprojectMercator(p);
    const local = ecefToThreeLocal(geodeticToEcef(geodeticRadians(geo.longitudeRad, geo.latitudeRad, meters(p.height))), terrain.anchor);
    return [Math.fround(local[0]), Math.fround(local[1]), Math.fround(local[2])];
  };
  const triangle = (source: readonly Vertex[], color: Vec3, material: number): void => {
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
        const paint = material ? [vertex.distanceMeters, vertex.wallHeight, material] : [0, 0, 0];
        const key = [...p, ...unit, ...color, ...uv, ...paint].join(',');
        let index = vertices.get(key);
        if (index === undefined) {
          index = positions.length / 3;
          if (index >= maxVertices) throw new Error('BRIDGE_WALL_MESH_BUDGET');
          vertices.set(key, index);
          positions.push(...p); normals.push(...unit); colors.push(...color); uvs.push(...uv);
          paintCoordinates.push(...paint);
        }
        indices.push(index);
      }
      if (indices.length > maxIndices) throw new Error('BRIDGE_WALL_MESH_BUDGET');
    }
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
    const stone = wall.material === 'stone', material = stone ? ROAD_MATERIAL_MODE.stoneWall : 0;
    let distance = 0;
    const sections = stations.map((station, i) => {
      const previous = stations[i - 1];
      if (previous && stone) distance += Math.hypot((station.u - previous.u) * mx, (station.v - previous.v) * my);
      return section(stations, i, wall.thicknessMeters, distance);
    });
    const body = stone ? QUAY_STONE : CONCRETE, cap = stone ? QUAY_COPING : CAP;
    const quad = (a: Vertex, b: Vertex, c: Vertex, d: Vertex, color: Vec3, faceMaterial:number=material): void => {
      triangle([a, b, c], color, faceMaterial);
      triangle([a, c, d], color, faceMaterial);
    };
    const band = (a: WallEdges, b: WallEdges, baseA: number, baseB: number, headA: number, headB: number,
      color: Vec3, foot = 0): void => {
      const p = a.distanceMeters, q = b.distanceMeters;
      for (const side of ['left','right'] as const) {
        const waterA=foot===0?a.station[`${side}WaterlineMeters`]:undefined;
        const waterB=foot===0?b.station[`${side}WaterlineMeters`]:undefined;
        // A single face must not interpolate between separate lock levels.
        const wet=stone&&waterA!==undefined&&waterB!==undefined&&Math.abs(waterB-waterA)<.45;
        const lowA=altitude(a[side],baseA,wet?baseA-waterA:foot,p);
        const highA=altitude(a[side],headA,wet?headA-waterA:1,p);
        const lowB=altitude(b[side],baseB,wet?baseB-waterB:foot,q);
        const highB=altitude(b[side],headB,wet?headB-waterB:1,q);
        const mode=wet?ROAD_MATERIAL_MODE.wetQuay:material;
        if(side==='left')quad(lowA,highA,highB,lowB,color,mode);
        else quad(lowA,lowB,highB,highA,color,mode);
      }
    };
    for (let i = 1; i < sections.length; i++) {
      const a = sections[i - 1]!, b = sections[i]!;
      const {bottomMeters: lowA, topMeters: topA, guardHeightMeters: guardA} = a.station;
      const {bottomMeters: lowB, topMeters: topB, guardHeightMeters: guardB} = b.station;
      band(a, b, lowA, lowB, topA, topB, body);
      if (guardA > 0 || guardB > 0) band(a, b, topA, topB, topA + guardA, topB + guardB, PARAPET, 1);
      quad(altitude(a.left, topA + guardA), altitude(a.right, topA + guardA),
        altitude(b.right, topB + guardB), altitude(b.left, topB + guardB), guardA > 0 || guardB > 0 ? PARAPET : cap);
      quad(altitude(a.left, lowA, 0), altitude(b.left, lowB, 0), altitude(b.right, lowB, 0), altitude(a.right, lowA, 0), body);
    }
    for (const [end, reverse] of [[sections[0]!, false], [sections.at(-1)!, true]] as const) {
      const [left, right] = reverse ? [end.right, end.left] : [end.left, end.right];
      const {bottomMeters, topMeters, guardHeightMeters} = end.station;
      quad(altitude(left, bottomMeters, 0), altitude(right, bottomMeters, 0), altitude(right, topMeters), altitude(left, topMeters), body);
      if (guardHeightMeters > 0) quad(altitude(left, topMeters), altitude(right, topMeters),
        altitude(right, topMeters + guardHeightMeters), altitude(left, topMeters + guardHeightMeters), PARAPET);
    }
  }
  return {positions, normals, colors, uvs, indices, paintCoordinates};
}

/** The visible solid wall also supplies the street collision triangles. */
export function appendRetainingWalls<P extends RoadWithDetails>(road: P, terrain: TerrainCellPacket,
  walls: readonly RetainingWall[]): P & {readonly walkableIndices: Uint16Array} {
  const walkable = road.walkableIndices ?? new Uint16Array(0), baseVertex = road.positions.length / 3;
  const {positions, normals, colors, uvs, indices, paintCoordinates} = buildRetainingWallGeometry(terrain, walls,
    ROAD_SURFACE_LIMITS.maxVertices - baseVertex,
    Math.min(ROAD_SURFACE_LIMITS.maxTriangles * 3 - road.indices.length, MAX_COLLIDER_INDICES - walkable.length));
  if (!indices.length) return {...road, walkableIndices: walkable};
  const wallIndices = indices.map(index => index + baseVertex);
  const next = {...road, positions: extend(road.positions, positions), normals: extend(road.normals, normals),
    colors: extend(road.colors, colors), uvs: extend(road.uvs, uvs), indices: extend(road.indices, wallIndices),
    walkableIndices: extend(walkable, wallIndices), triangleCount: road.triangleCount + wallIndices.length / 3,
    ...(road.paintCoordinates ? {paintCoordinates: extend(road.paintCoordinates, paintCoordinates)} : {})};
  const bytes = next.positions.byteLength + next.normals.byteLength + next.colors.byteLength + next.uvs.byteLength +
    next.indices.byteLength + next.walkableIndices.byteLength + (next.paintCoordinates?.byteLength ?? 0) +
    road.sourceTiles.reduce((sum, key) => sum + 48 + key.length * 2, 0) + 1024;
  if (bytes > ROAD_SURFACE_LIMITS.maxBytes) throw new Error('BRIDGE_WALL_MESH_BUDGET');
  validateRoadSurface(next, terrain);
  return next;
}
