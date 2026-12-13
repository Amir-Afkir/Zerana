import { BUILDING_LIMITS, BUILDING_VERSION, buildingFoundationBottom } from '../generation/buildings/model.js';
import type { BuildingPacket, BuildingVertex, GeneratedBuilding } from '../generation/buildings/model.js';
import { splitStoreyStep, upperEdgeRange } from '../generation/buildings/storey-step.js';
import type { TerrainCellPacket } from '../generation/terrain/terrain-builder.js';
import type { Vec3 } from '../geo/linear.js';
import { TriangleIndex } from './geometry.js';
import { PARKED_VEHICLES } from './parking-vehicles.js';
import { TRAFFIC_FIXTURES } from '../generation/roads/traffic-layout.js';
import { MAX_PARCEL_FENCE_PANELS } from '../generation/environment/parcel.js';
import { PARCEL_FENCE_TRIANGLES } from './parcel-fence.js';

export const MAX_STREET_PROP_TRIANGLES=PARKED_VEHICLES.maxPerCell*PARKED_VEHICLES.trianglesPerVehicle+
  TRAFFIC_FIXTURES.maxPerCell*TRAFFIC_FIXTURES.postTriangles+MAX_PARCEL_FENCE_PANELS*PARCEL_FENCE_TRIANGLES;

const CAPSULE_CLEARANCE_METERS = .35;
const CAPSULE_HEIGHT_METERS = 1.8;
const FOUNDATION_OVERLAP_METERS = .02;

export interface BuildingEntry {
  readonly edge: number;
  readonly left: number;
  readonly right: number;
  readonly floor: number;
  readonly top: number;
  readonly solids: readonly Vec3[];
}
type WallPacket = Pick<BuildingPacket,'schema'|'terrainSourceId'|'buildings'>;
type WallEntries = ReadonlyMap<string, BuildingEntry | readonly BuildingEntry[]>;

function ringContact([x, , z]: Vec3, ring: readonly BuildingVertex[], clearance: number): { inside: boolean; near: boolean } {
  let inside = false, near = false;
  for (let i = 0; i < ring.length; i++) {
    const [ax, , az] = ring[i]!;
    const [bx, , bz] = ring[(i+1)%ring.length]!;
    const dx = bx-ax, dz = bz-az, edgeLengthSquared = dx*dx+dz*dz;
    if (edgeLengthSquared === 0) continue;
    const t = Math.max(0, Math.min(1, ((x-ax)*dx+(z-az)*dz)/edgeLengthSquared));
    if (Math.hypot(x-ax-t*dx, z-az-t*dz) < clearance) near = true;
    if ((az>z)!==(bz>z) && x<ax+dx*(z-az)/dz) inside = !inside;
  }
  return {inside, near};
}

export function overlapsFootprint(building: GeneratedBuilding, foot: Vec3, clearance: number): boolean {
  const outside = ringContact(foot, building.outer, clearance);
  if (outside.near) return true;
  const courtyards = building.holes.map(ring => ringContact(foot, ring, clearance));
  return courtyards.some(contact => contact.near) || (outside.inside && !courtyards.some(contact => contact.inside));
}

function wouldEncloseCapsule(building: GeneratedBuilding, foot: Vec3): boolean {
  const bottom = building.minHeightMeters!==undefined ? building.baseY :
    Math.min(building.baseY, ...building.outer.map(v => v[1]),
      ...(building.foundationFloors ?? []).flatMap(ring => ring.filter(y => y !== null)));
  if (foot[1] >= building.baseY+building.height || foot[1]+CAPSULE_HEIGHT_METERS <= bottom) return false;
  return overlapsFootprint(building,foot,CAPSULE_CLEARANCE_METERS);
}

export function buildingWallOmissions(buildings: BuildingPacket['buildings'], entries?: WallEntries,
  avoidFoot?: Vec3, spawnFoot?: Vec3): string[] {
  if ([avoidFoot,spawnFoot].some(foot=>foot&&!foot.every(Number.isFinite))) throw new Error('INVALID_BUILDING_WALLS');
  return buildings.filter(building=>{
    const entry=entries?.get(building.id);
    if(entry&&('edge' in entry||entry.length))return false;
    return (avoidFoot&&wouldEncloseCapsule(building,avoidFoot)) || (spawnFoot&&wouldEncloseCapsule(building,spawnFoot));
  }).map(building=>building.id);
}

/** A bounded, double-sided outer/courtyard shell. The building render mesh
 * can add visual detail without changing the movement surface. */
export function buildBuildingWallIndex(terrain: Pick<TerrainCellPacket,'sourceId'>, packet: WallPacket, avoidFoot?: Vec3,
  spawnFoot?: Vec3, entries?: WallEntries,
  gardenWalls: readonly Vec3[] = [], soffits?: ReadonlyMap<string, readonly Vec3[]>, streetProps:readonly Vec3[] = []): TriangleIndex | null {
  const buffers=buildBuildingWallBuffers(terrain,packet,buildingWallOmissions(packet.buildings,entries,avoidFoot,spawnFoot),
    entries,gardenWalls,soffits,streetProps);
  return buffers ? new TriangleIndex(buffers.positions,buffers.indices) : null;
}

export function buildBuildingWallBuffers(terrain: Pick<TerrainCellPacket,'sourceId'>, packet: WallPacket, omit: readonly string[],
  entries?: WallEntries, gardenWalls: readonly Vec3[] = [], soffits?: ReadonlyMap<string, readonly Vec3[]>,
  streetProps: readonly Vec3[] = []): {positions:Float32Array; indices:Uint16Array|Uint32Array}|null {
  if (packet.schema!==BUILDING_VERSION || packet.terrainSourceId!==terrain.sourceId ||
      packet.buildings.length>BUILDING_LIMITS.maxBuildingsPerCell ||
      gardenWalls.length%3 || gardenWalls.length>3*packet.buildings.length*BUILDING_LIMITS.maxGardenWallTrianglesPerBuilding ||
      gardenWalls.some(point=>point.length!==3||!point.every(Number.isFinite)) ||
      streetProps.length%3 || streetProps.length>3*MAX_STREET_PROP_TRIANGLES ||
      streetProps.some(point=>point.length!==3||!point.every(Number.isFinite)))
    throw new Error('INVALID_BUILDING_WALLS');
  const positions: number[] = [], indices: number[] = [];
  const omissions=new Set(omit);
  let points = 0;
  for (const building of packet.buildings) {
    const top = Math.fround(building.baseY+building.height);
    const step=building.storeyStep;
    const lowerTop=step ? Math.fround(building.baseY+step.height) : top;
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
    const supplied = entries?.get(building.id);
    const openings = supplied ? ('edge' in supplied ? [supplied] : [...supplied]) : [];
    const limits=building.stationEntrances?.length??(building.publicEntrances
      ? Math.min(building.publicEntrances.length,BUILDING_LIMITS.maxPublicPortalsPerBuilding)
      : BUILDING_LIMITS.maxPortalsPerBuilding);
    if (openings.length>limits || openings.some(entry=>!Number.isInteger(entry.edge) || entry.edge < 0 || entry.edge >= building.outer.length ||
        ![entry.left, entry.right, entry.floor, entry.top].every(Number.isFinite) || entry.left < 0 ||
        entry.left >= entry.right || entry.right > 1 || entry.floor >= entry.top || entry.top > lowerTop + .0001 ||
        entry.solids.length % 3 || entry.solids.length > 3 * (2*BUILDING_LIMITS.maxFootprintPoints + 12 +
          4*BUILDING_LIMITS.maxEntryRisers + BUILDING_LIMITS.maxStairCollisionTrianglesPerCell) ||
        entry.solids.some(point => !point.every(Number.isFinite)))) throw new Error('INVALID_BUILDING_ENTRY');
    openings.sort((a,b)=>a.edge-b.edge||a.left-b.left);
    if(openings.some((entry,i)=>openings.slice(0,i).some(other=>other.edge===entry.edge&&
      other.right>entry.left&&other.floor<entry.top&&entry.floor<other.top)))
      throw new Error('INVALID_BUILDING_ENTRY');
    // An enterable building retains an exit even when a saved player is inside.
    if (!openings.length && omissions.has(building.id)) continue;
    const soffit=soffits?.get(building.id);
    if (soffit) {
      // Earcut needs at most N + 2H - 2 planar triangles for N vertices and H holes.
      const maxTriangles=rings.reduce((sum,ring)=>sum+ring.length,0)+2*building.holes.length-2;
      if (building.minHeightMeters===undefined||soffit.length%3||soffit.length>3*maxTriangles||
        soffit.some(p=>p.length!==3||p[1]!==building.baseY||!p.every(Number.isFinite))) throw new Error('INVALID_BUILDING_SOFFIT');
      for (const point of soffit) {
        indices.push(positions.length/3);
        positions.push(...point);
      }
    }
    for (const [ringIndex, ring] of rings.entries()) for (let i=0; i<ring.length; i++) {
      const [ax, ay, az] = ring[i]!;
      const [bx, by, bz] = ring[(i+1)%ring.length]!;
      if (Math.fround(ax)===Math.fround(bx) && Math.fround(az)===Math.fround(bz)) continue;
      const bottomA = buildingFoundationBottom(building, ringIndex, i, ay, FOUNDATION_OVERLAP_METERS);
      const bottomB = buildingFoundationBottom(building, ringIndex, i, by, FOUNDATION_OVERLAP_METERS);
      const bottom = (t: number) => bottomA + (bottomB - bottomA) * t;
      const panel = (from: number, to: number, lowA: number, lowB: number, high: number) => {
        if (to <= from || high <= Math.min(lowA, lowB)) return;
        const x1=ax+(bx-ax)*from, x2=ax+(bx-ax)*to;
        const z1=az+(bz-az)*from, z2=az+(bz-az)*to;
        const offset=positions.length/3;
        positions.push(x1,Math.min(lowA,high),z1, x1,high,z1, x2,Math.min(lowB,high),z2, x2,high,z2);
        indices.push(offset,offset+2,offset+1,offset+1,offset+2,offset+3);
      };
      const entriesOnEdge=ringIndex===0 ? openings.filter(entry=>entry.edge===i) : [];
      const stations=[...new Set([0,...entriesOnEdge.flatMap(({left,right})=>[left,right]),1])].sort((a,b)=>a-b);
      for(let index=0;index<stations.length-1;index++){
        const from=stations[index]!,to=stations[index+1]!;
        let lowA=bottom(from),lowB=bottom(to);
        const cutouts=entriesOnEdge.filter(entry=>entry.left<=from&&entry.right>=to).sort((a,b)=>a.floor-b.floor);
        for(const cutout of cutouts){
          panel(from,to,lowA,lowB,cutout.floor);
          lowA=lowB=cutout.top;
        }
        panel(from,to,lowA,lowB,lowerTop);
      }
      const upper=step&&ringIndex===0?upperEdgeRange(step,i,ring.length):null;
      if(upper)panel(upper[0],upper[1],lowerTop,lowerTop,top);
    }
    if(step){
      const {upper:{ring,edges}}=splitStoreyStep(building.outer,step);
      for(const [i,edge] of edges.entries()){
        if(edge!==-1)continue;
        const [a,,b]=ring[i]!,[c,,d]=ring[(i+1)%ring.length]!;
        const offset=positions.length/3;
        positions.push(a,lowerTop,b,a,top,b,c,lowerTop,d,c,top,d);
        indices.push(offset,offset+2,offset+1,offset+1,offset+2,offset+3);
      }
    }
    for (const entry of openings) for(const point of entry.solids) {
      indices.push(positions.length/3);
      positions.push(...point);
    }
  }
  for (const point of gardenWalls) {
    indices.push(positions.length/3);
    positions.push(...point);
  }
  for (const point of streetProps) {
    indices.push(positions.length/3);
    positions.push(...point);
  }
  if (!indices.length) return null;
  return {positions:new Float32Array(positions),
    indices:positions.length/3>65536?new Uint32Array(indices):new Uint16Array(indices)};
}
