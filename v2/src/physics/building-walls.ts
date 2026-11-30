import { BUILDING_LIMITS, BUILDING_VERSION, buildingFoundationBottom } from '../generation/buildings/model.js';
import type { BuildingPacket, BuildingVertex, GeneratedBuilding } from '../generation/buildings/model.js';
import type { TerrainCellPacket } from '../generation/terrain/terrain-builder.js';
import type { Vec3 } from '../geo/linear.js';
import { TriangleIndex } from './geometry.js';

const CAPSULE_CLEARANCE_METERS = .35;
const CAPSULE_HEIGHT_METERS = 1.8;
const FOUNDATION_OVERLAP_METERS = .02;

function ringContact([x, , z]: Vec3, ring: readonly BuildingVertex[]): { inside: boolean; near: boolean } {
  let inside = false, near = false;
  for (let i = 0; i < ring.length; i++) {
    const [ax, , az] = ring[i]!;
    const [bx, , bz] = ring[(i+1)%ring.length]!;
    const dx = bx-ax, dz = bz-az, edgeLengthSquared = dx*dx+dz*dz;
    if (edgeLengthSquared === 0) continue;
    const t = Math.max(0, Math.min(1, ((x-ax)*dx+(z-az)*dz)/edgeLengthSquared));
    if (Math.hypot(x-ax-t*dx, z-az-t*dz) < CAPSULE_CLEARANCE_METERS) near = true;
    if ((az>z)!==(bz>z) && x<ax+dx*(z-az)/dz) inside = !inside;
  }
  return {inside, near};
}

function wouldEncloseCapsule(building: GeneratedBuilding, foot: Vec3): boolean {
  const bottom = Math.min(building.baseY, ...building.outer.map(v => v[1]),
    ...(building.foundationFloors ?? []).flatMap(ring => ring.filter(y => y !== null)));
  if (foot[1] >= building.baseY+building.height || foot[1]+CAPSULE_HEIGHT_METERS <= bottom) return false;
  const outside = ringContact(foot, building.outer);
  if (outside.near) return true;
  const courtyards = building.holes.map(ring => ringContact(foot, ring));
  return courtyards.some(contact => contact.near) || (outside.inside && !courtyards.some(contact => contact.inside));
}

/** A bounded, double-sided outer/courtyard shell. The building render mesh
 * can add visual detail without changing the movement surface. */
export function buildBuildingWallIndex(terrain: TerrainCellPacket, packet: BuildingPacket, avoidFoot?: Vec3, spawnFoot?: Vec3): TriangleIndex | null {
  if (packet.schema!==BUILDING_VERSION || packet.terrainSourceId!==terrain.sourceId ||
      packet.buildings.length>BUILDING_LIMITS.maxBuildingsPerCell || [avoidFoot,spawnFoot].some(foot => foot && !foot.every(Number.isFinite)))
    throw new Error('INVALID_BUILDING_WALLS');
  const positions: number[] = [], indices: number[] = [];
  let points = 0;
  for (const building of packet.buildings) {
    const top = Math.fround(building.baseY+building.height);
    if (!Number.isFinite(building.baseY) || !Number.isFinite(top) || top<=Math.fround(building.baseY) ||
        building.holes.length>BUILDING_LIMITS.maxFootprintPoints/3)
      throw new Error('INVALID_BUILDING_WALLS');
    const rings = [building.outer, ...building.holes];
    // Counts are validated before any geometrical walk or allocation.
    for (const ring of rings) {
      points += ring.length;
      if (ring.length<3 || points>BUILDING_LIMITS.maxCellPoints ||
          ring.some(point => point.length!==3 || !point.every(Number.isFinite))) throw new Error('INVALID_BUILDING_WALLS');
    }
    if ((avoidFoot && wouldEncloseCapsule(building, avoidFoot)) || (spawnFoot && wouldEncloseCapsule(building, spawnFoot))) continue;
    for (const [ringIndex, ring] of rings.entries()) for (let i=0; i<ring.length; i++) {
      const [ax, ay, az] = ring[i]!;
      const [bx, by, bz] = ring[(i+1)%ring.length]!;
      if (Math.fround(ax)===Math.fround(bx) && Math.fround(az)===Math.fround(bz)) continue;
      const offset = positions.length/3;
      const bottomA = buildingFoundationBottom(building, ringIndex, i, ay, FOUNDATION_OVERLAP_METERS);
      const bottomB = buildingFoundationBottom(building, ringIndex, i, by, FOUNDATION_OVERLAP_METERS);
      positions.push(ax,bottomA,az, ax,top,az, bx,bottomB,bz, bx,top,bz);
      indices.push(offset,offset+2,offset+1,offset+1,offset+2,offset+3);
    }
  }
  if (!indices.length) return null;
  return new TriangleIndex(new Float32Array(positions), new Uint16Array(indices));
}
