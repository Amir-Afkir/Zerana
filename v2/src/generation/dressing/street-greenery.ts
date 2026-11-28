import { DISTRICT_GRID } from '../buildings/synthetic.js';
import { buildingSeed } from '../buildings/model.js';
import type { BuildingPacket, BuildingVertex } from '../buildings/model.js';
import { environmentAt } from '../environment/kernel.js';
import type { EnvironmentCell } from '../environment/kernel.js';
import { LAND_SURFACE_IDS } from '../environment/land-cover.js';
import type { LandCoverTexture } from '../environment/land-cover.js';
import type { SurfaceCover } from '../environment/model.js';
import { fraction, value } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import type { RoadGraph } from '../roads/model.js';
import { ROAD_SIDEWALK_WIDTH_METERS } from '../roads/street-layout.js';
import { DEFAULT_ROAD_WIDTHS, resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import { sampleTerrainPoint } from '../terrain/surface-query.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';

type Point = readonly [number, number, number];
type Surface = { readonly positions: Float32Array; readonly indices: Uint16Array | Uint32Array };
type MapPoint = readonly [u: number, v: number];
type Origin = 'mapped' | 'inferred';
interface DressingItem {
  readonly id: string;
  readonly position: Point;
  readonly bearingRad: number;
  readonly origin?: Origin;
}
export interface StreetTree extends DressingItem {
  readonly heightMeters: number;
  readonly radiusMeters: number;
  readonly leafTint: number;
  readonly variant?: 'street' | 'woodland' | 'scrub';
}
export type StreetLamp = DressingItem;
const FURNITURE_KINDS = ['hedge', 'bench', 'bin', 'bollard', 'bus_shelter'] as const;
type FurnitureKind = typeof FURNITURE_KINDS[number];
export interface StreetFurnishing extends DressingItem {
  readonly kind: FurnitureKind;
  readonly heightMeters: number;
  readonly widthMeters: number;
  readonly lengthMeters: number;
}
export interface StreetDressingFeature {
  readonly id: string;
  readonly kind: 'tree' | 'tree_row' | 'lamp' | FurnitureKind;
  readonly coordinates: readonly MapPoint[];
  readonly heightMeters?: number;
  readonly radiusMeters?: number;
  readonly bearingRad?: number;
}
export interface StreetCoverArea {
  readonly cover: SurfaceCover;
  readonly rings: readonly (readonly MapPoint[])[];
}
export interface StreetDressingOptions {
  readonly environment?: EnvironmentCell;
  readonly landCover?: LandCoverTexture | null;
  readonly features?: readonly StreetDressingFeature[];
  readonly coverAreas?: readonly StreetCoverArea[];
  readonly roadGraph?: RoadGraph;
  readonly exclusions?: readonly Surface[];
}
export interface StreetDressingPacket {
  readonly schema: 'street-dressing-v1';
  readonly cellKey: string;
  readonly terrainSourceId: string;
  readonly trees: readonly StreetTree[];
  readonly lamps: readonly StreetLamp[];
  readonly furnishings: readonly StreetFurnishing[];
}

const LATTICE_STEPS = DISTRICT_GRID.extent / DISTRICT_GRID.step * 2 ** DISTRICT_GRID.sourceLevel;
const SAMPLE_SCALE = 2 ** 48;
const MAX_TREES_PER_CELL = 32;
const MAX_LAMPS_PER_CELL = 24;

function pointSegmentDistanceSquared(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const length = dx * dx + dz * dz;
  const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length)) : 0;
  return (x - ax - t * dx) ** 2 + (z - az - t * dz) ** 2;
}

function touchesRing(x: number, z: number, radius: number, ring: readonly BuildingVertex[]): boolean {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const [ax, , az] = ring[i]!, [bx, , bz] = ring[(i + 1) % ring.length]!;
    if (pointSegmentDistanceSquared(x, z, ax, az, bx, bz) < radius ** 2) return true;
    if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) inside = !inside;
  }
  return inside;
}

function touchesSurface(x: number, z: number, radius: number, surface: Surface, triangles?: readonly number[]): boolean {
  const { positions, indices } = surface;
  const r2 = radius * radius;
  const count = triangles?.length ?? indices.length / 3;
  for (let triangle = 0; triangle < count; triangle++) {
    const i = triangles?.[triangle] ?? triangle * 3;
    const a = indices[i]! * 3, b = indices[i + 1]! * 3, c = indices[i + 2]! * 3;
    const ax = positions[a]!, az = positions[a + 2]!, bx = positions[b]!, bz = positions[b + 2]!;
    const cx = positions[c]!, cz = positions[c + 2]!;
    if (x < Math.min(ax, bx, cx) - radius || x > Math.max(ax, bx, cx) + radius ||
        z < Math.min(az, bz, cz) - radius || z > Math.max(az, bz, cz) + radius) continue;
    const ab = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    const bc = (cx - bx) * (z - bz) - (cz - bz) * (x - bx);
    const ca = (ax - cx) * (z - cz) - (az - cz) * (x - cx);
    if ((ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0) ||
        pointSegmentDistanceSquared(x, z, ax, az, bx, bz) < r2 ||
        pointSegmentDistanceSquared(x, z, bx, bz, cx, cz) < r2 ||
        pointSegmentDistanceSquared(x, z, cx, cz, ax, az) < r2) return true;
  }
  return false;
}

/** The shared street lattice reserves the verge independently of cell residency.
 * Building rings and prepared surfaces may veto a candidate in the owning cell. */
export function districtStreetDressing(terrain: TerrainCellPacket, buildings: BuildingPacket,
  exclusions: readonly Surface[] = []): { readonly trees: readonly StreetTree[]; readonly lamps: readonly StreetLamp[] } {
  const trees: StreetTree[] = [], lamps: StreetLamp[] = [];
  if (terrain.id.level < 17 || terrain.sourceId !== buildings.terrainSourceId ||
      terrain.sourceId !== 'synthetic-district-v1') return { trees, lamps };
  const scale = 2 ** terrain.id.level;
  const west = terrain.id.x / scale, east = (terrain.id.x + 1) / scale;
  const north = terrain.id.y / scale, south = (terrain.id.y + 1) / scale;
  const colStart = Math.floor(west * LATTICE_STEPS), colEnd = Math.ceil(east * LATTICE_STEPS);
  const rowStart = Math.max(1, Math.floor(north * LATTICE_STEPS) - 1);
  const rowEnd = Math.min(LATTICE_STEPS - 1, Math.ceil(south * LATTICE_STEPS) + 1);
  const positionAt = (u: number, v: number): Point | null => {
    if (u < west || u >= east || v < north || v >= south) return null;
    return sampleTerrainPoint({
      u: fraction(Math.round(u * SAMPLE_SCALE), SAMPLE_SCALE),
      v: fraction(Math.round(v * SAMPLE_SCALE), SAMPLE_SCALE),
    }, terrain);
  };
  const blocked = ([x, , z]: Point, radius: number): boolean =>
    buildings.buildings.some(b => touchesRing(x, z, radius, b.outer)) ||
    exclusions.some(surface => touchesSurface(x, z, radius, surface));
  for (let row = rowStart; row <= rowEnd; row++) {
    const roadV = row / LATTICE_STEPS;
    const [metresU, metresV] = metricAt([west, roadV]);
    const blockLength = metresU / LATTICE_STEPS;
    if (blockLength < 22) continue;
    const treeSlots = Math.min(4, Math.floor(blockLength / 13));
    const isArterial = row % (DISTRICT_GRID.arterialStep / DISTRICT_GRID.step) === 0;
    const setback = isArterial ? 6.7 : 5.35;
    const halfRoad = (isArterial ? DEFAULT_ROAD_WIDTHS.PRIMARY! : DEFAULT_ROAD_WIDTHS.STREET!) / 2;
    for (let col = colStart; col < colEnd; col++) for (const side of [-1, 1]) {
      const v = roadV + side * setback / metresV;
      const lampU = (col + (side < 0 ? 0.7 : 0.3)) / LATTICE_STEPS;
      const lampV = roadV + side * (halfRoad + 0.54) / metresV;
      const lampGround = positionAt(lampU, lampV);
      if (lampGround && !blocked(lampGround, 0.37)) {
        lamps.push({ id: `street-lamp-v1/${row}/${col}/${side}`, position: lampGround,
          bearingRad: side < 0 ? 0 : Math.PI });
      }
      for (let slot = 0; slot < treeSlots; slot++) {
        const id = `street-tree-v1/${row}/${col}/${side}/${slot}`;
        const seed = buildingSeed(id);
        const distance = 7 + (slot + 0.5) * (blockLength - 14) / treeSlots + ((seed & 255) / 255 - 0.5) * 1.4;
        const u = col / LATTICE_STEPS + distance / metresU;
        const radius = 1.2 + ((seed >>> 8) & 255) / 255 * 0.4;
        const ground = positionAt(u, v);
        // The lantern extends over the curb, away from the verge and foliage.
        // Reserve space at the pole even if the tree belongs to another cell.
        if (!ground || blocked(ground, radius + 0.24) ||
            Math.hypot((u - lampU) * metresU, (v - lampV) * metresV) < radius + 0.37) continue;
        trees.push({ id, position: ground, heightMeters: 4.8 + ((seed >>> 16) & 255) / 255 * 2.2,
          radiusMeters: radius, bearingRad: ((seed >>> 24) / 255) * Math.PI * 2, leafTint: seed % 5 });
      }
    }
  }
  return { trees: trees.slice(0, MAX_TREES_PER_CELL), lamps: lamps.slice(0, MAX_LAMPS_PER_CELL) };
}

export const STREET_DRESSING_LIMITS = Object.freeze({
  trees: 96, lamps: 48, furnishings: 96, sourceFeatures: 2048, sourcePathPoints: 4096, packetBytes: 128 * 1024,
});

const TREE_GRID = 2 ** 21;
const LAMP_GRID = 2 ** 20;
const LAMP_ROADS = new Set(['STREET', 'TERTIARY', 'SECONDARY']);
const PARK_PATHS = new Set(['FOOTWAY', 'PEDESTRIAN', 'CYCLEWAY']);
const HARD_GROUND = new Set<number>([LAND_SURFACE_IDS.ASPHALT,LAND_SURFACE_IDS.CONCRETE,LAND_SURFACE_IDS.PAVERS,LAND_SURFACE_IDS.GRAVEL]);
const BLOCKED_USES = new Set(['AGRICULTURE', 'AIRPORT', 'PARKING', 'SPORT']);
const FURNITURE_SIZE: Readonly<Record<FurnitureKind, readonly [number, number, number]>> = {
  hedge: [1.15, .75, 1.25], bench: [.85, .55, 1.55], bin: [.82, .45, .45],
  bollard: [.78, .18, .18], bus_shelter: [2.35, 1.25, 2.8],
};

function packetCellKey(terrain: TerrainCellPacket): string {
  const { level, x, y } = terrain.id;
  return ['web-mercator', level, x, y].join('/');
}

export function streetDressingPacketBytes(packet: StreetDressingPacket): number {
  return 512 + [...packet.trees, ...packet.lamps, ...packet.furnishings]
    .reduce((bytes, item) => bytes + 144 + item.id.length * 2, 0);
}

export function validateStreetDressingPacket(packet: StreetDressingPacket, terrain: TerrainCellPacket): void {
  const fail = (): never => { throw new Error('DRESSING_PACKET_CONTRACT'); };
  if (!packet || packet.schema !== 'street-dressing-v1' || packet.cellKey !== packetCellKey(terrain)
    || packet.terrainSourceId !== terrain.sourceId) fail();
  const ids = new Set<string>();
  const range = (number: number, min: number, max: number) => Number.isFinite(number) && number >= min && number <= max;
  const items = (entries: readonly DressingItem[], maximum: number) => {
    if (!Array.isArray(entries) || entries.length > maximum) fail();
    for (const entry of entries) {
      if (!entry || typeof entry.id !== 'string' || entry.id.length === 0 || entry.id.length > 160 || ids.has(entry.id)
        || !['mapped', 'inferred'].includes(entry.origin ?? '') || !range(entry.bearingRad, -Math.PI, Math.PI * 2)
        || !Array.isArray(entry.position) || entry.position.length !== 3
        || !entry.position.every((number, axis) => range(number, terrain.bounds.min[axis]! - .01, terrain.bounds.max[axis]! + .01))) fail();
      ids.add(entry.id);
    }
  };
  items(packet.trees, STREET_DRESSING_LIMITS.trees);
  items(packet.lamps, STREET_DRESSING_LIMITS.lamps);
  items(packet.furnishings, STREET_DRESSING_LIMITS.furnishings);
  for (const tree of packet.trees) if (!range(tree.heightMeters, .8, 45) || !range(tree.radiusMeters, .3, 9)
    || !Number.isInteger(tree.leafTint) || !range(tree.leafTint, 0, 4)
    || !['street', 'woodland', 'scrub'].includes(tree.variant ?? '')) fail();
  for (const item of packet.furnishings) if (!FURNITURE_KINDS.includes(item.kind)
    || !range(item.heightMeters, .15, 4) || !range(item.widthMeters, .08, 4) || !range(item.lengthMeters, .08, 4)) fail();
  if (streetDressingPacketBytes(packet) > STREET_DRESSING_LIMITS.packetBytes) fail();
}

/** Bin prepared road, water and pedestrian triangles once before placing instances. */
function surfaceExclusion(terrain: TerrainCellPacket, surface: Surface): (point: Point, radius: number) => boolean {
  const width = 8;
  const { positions, indices } = surface, { min, max } = terrain.bounds;
  const bin = (coordinate: number, axis: 0 | 2) => Math.max(0, Math.min(width - 1,
    Math.floor((coordinate - min[axis]) / Math.max(1, max[axis] - min[axis]) * width)));
  const buckets: number[][] = Array.from({ length: width * width }, () => []);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]! * 3, b = indices[i + 1]! * 3, c = indices[i + 2]! * 3;
    const xs = [positions[a]!, positions[b]!, positions[c]!];
    const zs = [positions[a + 2]!, positions[b + 2]!, positions[c + 2]!];
    for (let z = bin(Math.min(...zs), 2), end = bin(Math.max(...zs), 2); z <= end; z++) {
      for (let x = bin(Math.min(...xs), 0), stop = bin(Math.max(...xs), 0); x <= stop; x++) {
        buckets[z * width + x]!.push(i);
      }
    }
  }
  return ([x, , z], radius) => {
    for (let row = bin(z - radius, 2), end = bin(z + radius, 2); row <= end; row++) {
      for (let col = bin(x - radius, 0), stop = bin(x + radius, 0); col <= stop; col++) {
        if (touchesSurface(x, z, radius, surface, buckets[row * width + col])) return true;
      }
    }
    return false;
  };
}

function pointInMapRing([u, v]: MapPoint, ring: readonly MapPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i]!, [bx, by] = ring[j]!;
    if ((ay > v) !== (by > v) && u < ax + (bx - ax) * (v - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

function parameterRange(a: number, b: number, min: number, max: number): readonly [number, number] {
  if (a === b) return a < min || a > max ? [1, 0] : [0, 1];
  const first = (min - a) / (b - a), last = (max - a) / (b - a);
  return [Math.max(0, Math.min(first, last)), Math.min(1, Math.max(first, last))];
}

const random = (seed: number) => seed / 2 ** 32;
const exact = ([u, v]: MapPoint) => ({
  u: fraction(Math.round(u * SAMPLE_SCALE), SAMPLE_SCALE),
  v: fraction(Math.round(v * SAMPLE_SCALE), SAMPLE_SCALE),
});

/** The shore adapter preserves the original grid for seam checks. Its ground
 * faces can use additional bank vertices, so sample the drawn triangle by UV. */
function groundQuery(terrain: TerrainCellPacket): (point: MapPoint) => Point | undefined {
  if (terrain.wallStart === undefined) return point => sampleTerrainPoint(exact(point), terrain);
  const { positions, uvs, indices, wallStart, subdivisions, id } = terrain;
  const scale = 2 ** id.level, n = subdivisions;
  const bin = (x: number) => Math.max(0, Math.min(n - 1, Math.floor(x * n)));
  const buckets: number[][] = Array.from({ length: n * n }, () => []);
  for (let i = 0; i < wallStart; i += 3) {
    const a = indices[i]! * 2, b = indices[i + 1]! * 2, c = indices[i + 2]! * 2;
    const us = [uvs[a]!, uvs[b]!, uvs[c]!], vs = [uvs[a + 1]!, uvs[b + 1]!, uvs[c + 1]!];
    for (let y = bin(Math.min(...vs)), max = bin(Math.max(...vs)); y <= max; y++) {
      for (let x = bin(Math.min(...us)), end = bin(Math.max(...us)); x <= end; x++) buckets[y * n + x]!.push(i);
    }
  }
  return ([worldU, worldV]) => {
    const u = worldU * scale - id.x, v = 1 - (worldV * scale - id.y);
    let ground: Point | undefined;
    for (const i of buckets[bin(v) * n + bin(u)]!) {
      const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
      const ax = uvs[a * 2]!, ay = uvs[a * 2 + 1]!;
      const abx = uvs[b * 2]! - ax, aby = uvs[b * 2 + 1]! - ay;
      const acx = uvs[c * 2]! - ax, acy = uvs[c * 2 + 1]! - ay;
      const determinant = abx * acy - aby * acx;
      if (Math.abs(determinant) < 1e-12) continue;
      const wb = ((u - ax) * acy - (v - ay) * acx) / determinant;
      const wc = (abx * (v - ay) - aby * (u - ax)) / determinant;
      const wa = 1 - wb - wc;
      if (Math.min(wa, wb, wc) < -1e-6) continue;
      const at = (axis: number) => positions[a * 3 + axis]! * wa + positions[b * 3 + axis]! * wb + positions[c * 3 + axis]! * wc;
      const y = at(1);
      if (!ground || y > ground[1]) ground = [at(0), y, at(2)];
    }
    return ground;
  };
}

/** A source coordinate belongs to exactly one terrain cell, independently of load order. */
export function realStreetDressing(terrain: TerrainCellPacket, buildings: BuildingPacket | null,
  options: StreetDressingOptions = {}): StreetDressingPacket {
  const trees: StreetTree[] = [], lamps: StreetLamp[] = [], furnishings: StreetFurnishing[] = [];
  const packet: StreetDressingPacket = { schema: 'street-dressing-v1', cellKey: packetCellKey(terrain),
    terrainSourceId: terrain.sourceId, trees, lamps, furnishings };
  if (terrain.id.level < 16) return packet;
  const n = 2 ** terrain.id.level;
  const west = terrain.id.x / n, east = (terrain.id.x + 1) / n;
  const north = terrain.id.y / n, south = (terrain.id.y + 1) / n;
  const center = (west + east) / 2;
  const near = (u: number, ref = center): number => u + Math.round(ref - u);
  const owned = ([u, v]: MapPoint): boolean => u >= west && u < east && v >= north && (v < south || v === 1 && south === 1);
  const environment = options.environment?.cellKey === packet.cellKey ? options.environment : undefined;
  const material = options.landCover?.cellKey === packet.cellKey ? options.landCover : undefined;
  const paved = ([u,v]: MapPoint): boolean => {
    if (!material || !owned([u,v])) return false;
    const col=Math.floor((u*n-terrain.id.x)*material.size);
    const row=Math.min(material.size-1,Math.floor((v*n-terrain.id.y)*material.size));
    return HARD_GROUND.has(material.materialIds[(material.size-1-row)*material.size+col]!);
  };
  const areaFeatures = environment?.fragments.filter(({ shape }) => shape.geometry === 'polygon'
    && (shape.attributes.cover !== 'UNKNOWN' || shape.attributes.water !== 'UNKNOWN'
      || shape.attributes.wetland || shape.attributes.use !== 'UNKNOWN'));
  const land = environment && { ...environment, fragments: areaFeatures! };
  const classifications = (point: MapPoint) => land ? environmentAt(land, exact(point)) : [];
  const exclusions = options.exclusions?.map(surface => surfaceExclusion(terrain, surface)) ?? [];
  const sampleGround = groundQuery(terrain);
  const envelopes = buildings?.terrainSourceId === terrain.sourceId ? buildings.buildings : [];
  const blocked = ([x, , z]: Point, radius: number): boolean =>
    envelopes.some(b => touchesRing(x, z, radius, b.outer)
      && !b.holes?.some(hole => touchesRing(x, z, 0, hole) && !hole.some((p, i) => {
        const q = hole[(i + 1) % hole.length]!;
        return pointSegmentDistanceSquared(x, z, p[0], p[2], q[0], q[2]) <= radius ** 2;
      })))
    || exclusions.some(exclude => exclude([x, 0, z], radius));
  const position = (point: MapPoint, radius: number): Point | undefined => {
    if (!owned(point) || classifications(point).some(a => a.water === 'WATER_AREA')) return undefined;
    const ground = sampleGround(point);
    return ground && !blocked(ground, radius) ? ground : undefined;
  };
  const ids = new Set<string>();
  const scalar = (candidate: number | undefined, fallback: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number.isFinite(candidate) ? candidate! : fallback));
  const yaw = (bearing: number) => Math.atan2(Math.sin(bearing), Math.cos(bearing));
  const inReach = (a: Point, b: Point, metres: number) => Math.hypot(a[0] - b[0], a[2] - b[2]) < metres;
  const tree = (id: string, point: MapPoint, variant: NonNullable<StreetTree['variant']>, origin: Origin,
    source?: StreetDressingFeature): void => {
    if (trees.length >= STREET_DRESSING_LIMITS.trees || ids.has(id) || origin==='inferred'&&paved(point)) return;
    const seed = buildingSeed(id), variation = random(buildingSeed(id + '/size'));
    const height = variant === 'scrub' ? .9 + variation * 1.6 : variant === 'woodland' ? 8 + variation * 8 : 4.8 + variation * 3.2;
    const heightMeters = scalar(source?.heightMeters, height, .8, 45);
    const radiusMeters = scalar(source?.radiusMeters, heightMeters * (variant === 'scrub' ? .55 : .26), .3, 9);
    const ground = position(point, origin === 'mapped' ? Math.min(.55, radiusMeters) : Math.max(.55, radiusMeters * .65));
    if (!ground || trees.some(t => inReach(ground, t.position, origin === 'mapped' ? 1 : 4))
      || lamps.some(lamp => inReach(ground, lamp.position, 1.7))
      || furnishings.some(item => inReach(ground,item.position,1.5))) return;
    trees.push({ id, position: ground, heightMeters, radiusMeters, bearingRad: random(seed) * 2 * Math.PI,
      leafTint: seed % 5, variant, origin });
    ids.add(id);
  };
  const lamp = (id: string, point: MapPoint, bearingRad: number, origin: Origin): void => {
    if (lamps.length >= STREET_DRESSING_LIMITS.lamps || ids.has(id)) return;
    const ground = position(point, .23);
    if (!ground || lamps.some(l => inReach(ground, l.position, origin === 'mapped' ? .8 : 10))
      || trees.some(t => inReach(ground, t.position, 1.7))) return;
    lamps.push({ id, position: ground, bearingRad, origin });
    ids.add(id);
  };
  const furnish = (id: string, point: MapPoint, kind: FurnitureKind, bearingRad: number,
    source?: StreetDressingFeature, length?: number): void => {
    if (furnishings.length >= STREET_DRESSING_LIMITS.furnishings || ids.has(id)) return;
    const [height, width, run] = FURNITURE_SIZE[kind];
    const heightMeters = scalar(source?.heightMeters, height, .15, 4);
    const widthMeters = scalar(source?.radiusMeters === undefined ? undefined : source.radiusMeters * 2, width, .08, 4);
    const lengthMeters = scalar(length, run, .08, 4);
    const ground = position(point, Math.hypot(widthMeters, lengthMeters) / 2);
    if (!ground || (!source && (furnishings.some(item=>inReach(ground,item.position,2))
      || trees.some(tree=>inReach(ground,tree.position,1.5)) || lamps.some(item=>inReach(ground,item.position,1.5))))) return;
    furnishings.push({ id, position: ground, kind, bearingRad, widthMeters, heightMeters, lengthMeters, origin: source?'mapped':'inferred' });
    ids.add(id);
  };

  for (const feature of [...(options.features ?? [])].slice(0, STREET_DRESSING_LIMITS.sourceFeatures)
    .sort((a, b) => a.id.localeCompare(b.id))) {
    if (!feature.id || feature.id.length > 112 || !feature.coordinates.length
      || feature.coordinates.length > STREET_DRESSING_LIMITS.sourcePathPoints
      || feature.coordinates.some(point => point.length !== 2 || !point.every(Number.isFinite))) continue;
    const bearing = yaw(scalar(feature.bearingRad, 0, -2 * Math.PI, 2 * Math.PI));
    const sourceId = ['mapped', feature.kind, feature.id].join('/');
    if (feature.kind !== 'tree_row' && feature.kind !== 'hedge') {
      const first = feature.coordinates[0]!;
      const point: MapPoint = [near(first[0]), first[1]];
      if (feature.kind === 'tree') tree(sourceId, point, 'street', 'mapped', feature);
      else if (feature.kind === 'lamp') lamp(sourceId, point, bearing, 'mapped');
      else if (FURNITURE_KINDS.includes(feature.kind)) furnish(sourceId, point, feature.kind, bearing, feature);
      continue;
    }
    const isHedge = feature.kind === 'hedge';
    for (let i = 1; i < feature.coordinates.length; i++) {
      const pa = feature.coordinates[i - 1]!, pb = feature.coordinates[i]!;
      const a: MapPoint = [near(pa[0]), pa[1]], b: MapPoint = [near(pb[0], a[0]), pb[1]];
      const [start, end] = parameterRange(a[0], b[0], west, east);
      const [low, high] = parameterRange(a[1], b[1], north, south);
      const begin = Math.max(start, low), finish = Math.min(end, high);
      if (begin > finish) continue;
      const [mx, mz] = metricAt([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
      const dx = b[0] - a[0], dz = b[1] - a[1];
      const metres = Math.hypot(dx * mx, dz * mz);
      if (metres < .08) continue;
      const count = Math.ceil(metres / (isHedge ? 1.45 : 8));
      const angle = Math.atan2(dx * mx, dz * mz);
      for (let j = Math.floor(begin * count), stop = Math.min(count - 1, Math.floor(finish * count)); j <= stop; j++) {
        if (isHedge ? furnishings.length >= STREET_DRESSING_LIMITS.furnishings : trees.length >= STREET_DRESSING_LIMITS.trees) break;
        const t = (j + .5) / count;
        const point: MapPoint = [a[0] + dx * t, a[1] + dz * t];
        const id = [sourceId, i, j].join('/');
        if (isHedge) furnish(id, point, 'hedge', angle, feature, metres / count + .04);
        else tree(id, point, 'street', 'mapped', feature);
      }
    }
  }

  const [cellMx, cellMz] = metricAt([center, (north + south) / 2]);
  for (const edge of options.roadGraph?.edges ?? []) {
    if (edge.attributes.structure !== 'ground' || edge.attributes.access === 'restricted') continue;
    const street=LAMP_ROADS.has(edge.attributes.category)&&lamps.length<STREET_DRESSING_LIMITS.lamps;
    const parkPath=PARK_PATHS.has(edge.attributes.category)&&!['sidewalk','crossing'].includes(edge.attributes.sourceType)
      && furnishings.length<STREET_DRESSING_LIMITS.furnishings;
    if(!street&&!parkPath)continue;
    const style = resolveRoadSurfaceStyle(edge.attributes);
    if (!style || (street&&style.material!=='asphalt')) continue;
    const ax = near(value(edge.a.u)), az = value(edge.a.v), bx = near(value(edge.b.u), ax), bz = value(edge.b.v);
    const width = style.widthMeters / 2 + (street?ROAD_SIDEWALK_WIDTH_METERS+.55:1.4);
    const padU = (width + .1) / cellMx, padV = (width + .1) / cellMz;
    if (Math.max(ax, bx) < west - padU || Math.min(ax, bx) > east + padU
      || Math.max(az, bz) < north - padV || Math.min(az, bz) > south + padV) continue;
    const [mx, mz] = metricAt([(ax + bx) / 2, (az + bz) / 2]);
    const dx = (bx - ax) * mx, dz = (bz - az) * mz, length = Math.hypot(dx, dz);
    if (length < 1) continue;
    const dominant = Math.abs(dx) >= Math.abs(dz);
    const start = dominant ? ax : az, end = dominant ? bx : bz;
    const axisMin = dominant ? west - padU : north - padV, axisMax = dominant ? east + padU : south + padV;
    const sign = end >= start ? 1 : -1;
    const grid=street?LAMP_GRID:LAMP_GRID/2;
    for (let slot = Math.ceil(Math.max(axisMin, Math.min(start, end)) * grid - .5),
      stop = Math.floor(Math.min(axisMax, Math.max(start, end)) * grid - .5); slot <= stop; slot++) {
      const t = ((slot + .5) / grid - start) / (end - start);
      if (t < 0 || t >= 1) continue;
      const canonicalSlot = dominant ? (slot + grid) % grid : slot;
      const side = sign * (slot % 2 ? 1 : -1);
      const ox = -dz / length * width * side, oz = dx / length * width * side;
      const point:MapPoint=[ax + (bx - ax) * t + ox / mx, az + (bz - az) * t + oz / mz];
      if(!owned(point))continue;
      const bearing=Math.atan2(-ox,-oz);
      if(street)lamp(['lamp',buildingSeed(edge.key),canonicalSlot].join('/'),point,bearing,'inferred');
      else if(classifications(point).some(a=>a.use==='PARK')){
        const kind=canonicalSlot%3?'bench':'bin';
        furnish([kind,buildingSeed(edge.key),canonicalSlot].join('/'),point,kind,bearing);
      }
    }
  }

  const covers = options.coverAreas?.map(({ cover, rings }) => ({ cover,
    rings: rings.map(ring => ring.map(([u, v]) => [near(u), v] as const)),
  })) ?? [];
  if (land?.fragments.length || covers.length) {
    const candidates: { point: MapPoint; id: string; priority: number }[] = [];
    for (let row = Math.floor(north * TREE_GRID); row < Math.ceil(south * TREE_GRID); row++) {
      for (let col = Math.floor(west * TREE_GRID); col < Math.ceil(east * TREE_GRID); col++) {
        const id = ['tree', row, col].join('/');
        const u = (col + .2 + .6 * random(buildingSeed(id + '/u'))) / TREE_GRID;
        const v = (row + .2 + .6 * random(buildingSeed(id + '/v'))) / TREE_GRID;
        if (owned([u, v])) candidates.push({ point: [u, v], id, priority: random(buildingSeed(id + '/density')) });
      }
    }
    for (const { point, id, priority } of candidates.sort((a, b) => a.priority - b.priority)) {
      if (trees.length >= STREET_DRESSING_LIMITS.trees) break;
      const attrs = classifications(point);
      if (attrs.some(a => a.water !== 'UNKNOWN' || a.wetland || a.cover === 'CROPS' || BLOCKED_USES.has(a.use))) continue;
      const regional = covers.filter(area => area.rings[0] && pointInMapRing(point, area.rings[0])
        && !area.rings.slice(1).some(ring => pointInMapRing(point, ring))).map(area => area.cover);
      const types = regional.length ? regional : attrs.map(a => a.cover);
      if (types.includes('WOOD') && priority < .94) tree(id, point, 'woodland', 'inferred');
      else if (types.includes('SCRUB') && priority < .54) tree(id, point, 'scrub', 'inferred');
      else if ((types.includes('GRASS') || attrs.some(a => a.use === 'PARK')) && priority < .19) {
        tree(id, point, 'street', 'inferred');
      }
    }
  }
  validateStreetDressingPacket(packet, terrain);
  return packet;
}
