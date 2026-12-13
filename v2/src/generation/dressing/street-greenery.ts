import { CURB_TYPES, MAX_CURB_BAYS } from './curb-bays.js';
import type { CurbBay } from './curb-bays.js';
import { DISTRICT_GRID, syntheticDistrictGardens } from '../buildings/synthetic.js';
import { buildingSeed } from '../buildings/model.js';
import { haramPavingAt, makkahClockBaseAt, PASTEUR_FOUNTAIN_SITE, siteLocal } from '../landmarks/catalog.js';
import type { BuildingFootprint, BuildingPacket, BuildingVertex } from '../buildings/model.js';
import { MAX_PARCEL_FENCE_PANELS, parcelContains, parcelFrame, parcelFrontages, parcelIntersectsSegment, parcelPerimeter, residentialParcelForFootprint, sharedParcelEdges } from '../environment/parcel.js';
import type { Parcel } from '../environment/parcel.js';
import { ecefToGeodetic } from '../../geo/ecef.js';
import { projectMercator } from '../../geo/mercator.js';
import { threeLocalToEcef } from '../../geo/three-frame.js';
import { sportCourtFrame, sportForPitch } from '../environment/sport-court.js';
import { environmentAt } from '../environment/kernel.js';
import type { EnvironmentCell } from '../environment/kernel.js';
import { LAND_COVER_TEXEL, LAND_SURFACE_IDS } from '../environment/land-cover.js';
import type { LandCoverTexture } from '../environment/land-cover.js';
import type { EnvironmentAttributes, SurfaceCover } from '../environment/model.js';
import { fraction, value } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import type { RoadGraph } from '../roads/model.js';
import { ROAD_SIDEWALK_WIDTH_METERS } from '../roads/street-layout.js';
import { DEFAULT_ROAD_WIDTHS, resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import { sampleTerrainGrid, sampleTerrainPoint } from '../terrain/surface-query.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import { STREET_TRAFFIC_MODELS, TRAFFIC_FIXTURES } from '../roads/traffic-layout.js';
import type { StreetTrafficModel, TrafficPlacement } from '../roads/traffic-layout.js';
import { SIDEWALK_SCENES, sidewalkKinds, sidewalkScene, stairLanding } from './sidewalk-scenes.js';
import { inManhattan } from './manhattan.js';

type Point = readonly [number, number, number];
type Surface = { readonly positions: Float32Array; readonly indices: Uint16Array | Uint32Array;
  readonly walkableIndices?: Uint16Array };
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
  readonly variant?: 'street' | 'woodland' | 'scrub' | 'orchard' | 'conifer';
}
export interface ForestFern extends DressingItem {
  readonly heightMeters: number;
  readonly radiusMeters: number;
}
export interface StreetLamp extends DressingItem { readonly variant?: 'manhattan'; }
export interface StreetTrafficFixture extends DressingItem { readonly model: StreetTrafficModel; }
export const MANHATTAN_FIXTURES = ['ny-hydrant','ny-rack','ny-newspaper','ny-grate','ny-wayfinding'] as const;
const FURNITURE_KINDS = ['hedge', 'bench', 'bin', 'bollard', 'bus_shelter', 'bus_stop', 'memorial', 'fence', 'wood_fence', 'garden_fence', 'stump', 'boulder', 'vine', 'soccer_goal', 'basket', 'swing', ...MANHATTAN_FIXTURES, ...sidewalkKinds] as const;
type FurnitureKind = typeof FURNITURE_KINDS[number];
export interface StreetFurnishing extends DressingItem {
  readonly label?: string;
  readonly kind: FurnitureKind;
  readonly heightMeters: number;
  readonly widthMeters: number;
  readonly lengthMeters: number;
  readonly parcelBoundary?: true;
}
export interface StreetDressingFeature {
  readonly label?: string;
  readonly id: string;
  readonly kind: 'tree' | 'tree_row' | 'lamp' | FurnitureKind;
  readonly coordinates: readonly MapPoint[];
  readonly heightMeters?: number;
  readonly radiusMeters?: number;
  readonly bearingRad?: number;
  readonly variant?: NonNullable<StreetTree['variant']>;
  readonly surveyed?: boolean;
  readonly parcelBoundary?: true;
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
  readonly parcels?: readonly Parcel[];
  readonly parcelFootprints?: readonly BuildingFootprint[];
  readonly fenceNeighbours?: readonly Pick<BuildingFootprint,'id'|'outer'|'holes'>[];
  readonly parcelRoadGraph?: RoadGraph;
  readonly roadGraph?: RoadGraph;
  readonly exclusions?: readonly Surface[];
  readonly vegetationObserved?: (u:number,v:number) => boolean;
  readonly observedSurfaceAt?: (u:number,v:number) => number;
  readonly traffic?: readonly TrafficPlacement[];
  readonly trafficRoads?: Surface;
  readonly curbBays?: readonly CurbBay[];
  readonly streetStairs?: {heads:readonly MapPoint[],curbs:readonly (readonly MapPoint[])[]};
  readonly sidewalkAt?: (p:MapPoint)=>boolean;
  readonly surveyEdge?: (p:MapPoint,dir:MapPoint)=>number|undefined;
}
export interface StreetDressingPacket {
  readonly schema: 'street-dressing-v1';
  readonly cellKey: string;
  readonly terrainSourceId: string;
  readonly trees: readonly StreetTree[];
  readonly ferns?: readonly ForestFern[];
  readonly lamps: readonly StreetLamp[];
  readonly furnishings: readonly StreetFurnishing[];
  readonly traffic?: readonly StreetTrafficFixture[];
  readonly curbBays?: readonly CurbBay[];
}

const LATTICE_STEPS = DISTRICT_GRID.extent / DISTRICT_GRID.step * 2 ** DISTRICT_GRID.sourceLevel;
const SAMPLE_SCALE = 2 ** 48;
const MAX_TREES_PER_CELL = 32;
const MAX_LAMPS_PER_CELL = 24;
const MAX_DISTRICT_FERNS = 24;

function pointSegmentDistanceSquared(x: number, z: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const length = dx * dx + dz * dz;
  const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length)) : 0;
  return (x - ax - t * dx) ** 2 + (z - az - t * dz) ** 2;
}

function segmentDistanceSquared(ax:number,az:number,bx:number,bz:number,cx:number,cz:number,dx:number,dz:number):number {
  const abx=bx-ax, abz=bz-az, cdx=dx-cx, cdz=dz-cz;
  const cross=abx*cdz-abz*cdx;
  if(cross!==0){
    const ox=cx-ax, oz=cz-az;
    const t=(ox*cdz-oz*cdx)/cross, u=(ox*abz-oz*abx)/cross;
    if(t>=0&&t<=1&&u>=0&&u<=1)return 0;
  }
  return Math.min(pointSegmentDistanceSquared(ax,az,cx,cz,dx,dz),pointSegmentDistanceSquared(bx,bz,cx,cz,dx,dz),
    pointSegmentDistanceSquared(cx,cz,ax,az,bx,bz),pointSegmentDistanceSquared(dx,dz,ax,az,bx,bz));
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

function groundTrafficTriangles({indices,walkableIndices}: Surface): number[] | undefined {
  if (!walkableIndices?.length) return undefined;
  const ground: number[] = [];
  let walk = 0;
  for (let i=0;i<indices.length;i+=3) {
    if (indices[i]===walkableIndices[walk] && indices[i+1]===walkableIndices[walk+1] &&
        indices[i+2]===walkableIndices[walk+2]) walk+=3;
    else ground.push(i);
  }
  return ground;
}

/** The shared street lattice reserves the verge independently of cell residency.
 * Building rings and prepared surfaces may veto a candidate in the owning cell. */
export function districtStreetDressing(terrain: TerrainCellPacket, buildings: BuildingPacket,
  exclusions: readonly Surface[] = []): { readonly trees: readonly StreetTree[]; readonly lamps: readonly StreetLamp[];
    readonly ferns: readonly ForestFern[] } {
  const trees: StreetTree[] = [], lamps: StreetLamp[] = [], ferns: ForestFern[] = [];
  if (terrain.id.level < 17 || terrain.sourceId !== buildings.terrainSourceId ||
      terrain.sourceId !== 'synthetic-district-v1') return { trees, lamps, ferns };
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
  // The poles stand on the sidewalk. Their bases stay clear of carriageways.
  const obstacles = exclusions.map(surface=>({surface,triangles:groundTrafficTriangles(surface)}));
  const blocked = ([x, , z]: Point, radius: number): boolean =>
    buildings.buildings.some(b => touchesRing(x, z, radius, b.outer)) ||
    obstacles.some(({surface,triangles}) => touchesSurface(x, z, radius, surface,triangles));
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
  for(const {key,outer,seed,southSide} of syntheticDistrictGardens(terrain.id)) {
    if(trees.length>=MAX_TREES_PER_CELL) break;
    const [a,,c]=outer;
    const u=(a![0]+c![0])*.5;
    const v=a![1]+(c![1]-a![1])*(southSide?.45:.55);
    const [mx,mz]=metricAt([u,v]);
    const ground=positionAt(u,v);
    const scale=Math.min(1,(c![0]-a![0])*mx/6);
    const radiusMeters=(2.05+(seed>>>8)%13*.08)*scale;
    if(!ground || scale<.65 || blocked(ground,radiusMeters+.25)) continue;
    const bearingRad=random(buildingSeed(`garden-bearing/${key}`))*Math.PI*2;
    trees.push({id:`${key}/garden-tree`,position:ground,heightMeters:6.5+(seed>>>14)%13*.32,
      radiusMeters,bearingRad,leafTint:seed%5,variant:'woodland'});
    for(let i=0;i<5&&ferns.length<MAX_DISTRICT_FERNS;i++) {
      const angle=bearingRad+i*2.39;
      const radius=.83+i*.33;
      const position=positionAt(u+Math.cos(angle)*radius/mx,v+Math.sin(angle)*radius/mz);
      if(position && !blocked(position,.57))ferns.push({id:`${key}/garden-fern/${i}`,position,
        bearingRad:angle%(2*Math.PI),heightMeters:.34+(seed>>>i)%25*.018,radiusMeters:.48+(seed>>>i)%22*.018});
    }
  }
  // The footprint generator reserves a strip between both rows of back yards.
  // Choose stands in block coordinates, then clip their individual stems to the cell.
  const isArterial=(axis:number)=>axis%(DISTRICT_GRID.arterialStep/DISTRICT_GRID.step)===0;
  const houseSetback=(axis:number)=>isArterial(axis)?10:7;
  for(let row=Math.floor(north*LATTICE_STEPS);row<rowEnd;row++){
    const [metersU,metersV]=metricAt([west,(row+.5)/LATTICE_STEPS]);
    const width=metersU/LATTICE_STEPS,depth=metersV/LATTICE_STEPS;
    const maxHouseDepth=Math.min(depth*.23,14);
    const front=houseSetback(row)+maxHouseDepth+2;
    const back=depth-houseSetback(row+1)-maxHouseDepth-2;
    if(back-front<6 || width<27) continue;
    const cols=Math.min(5,Math.max(1,Math.floor((width-18)/6.7)));
    const rows=Math.min(3,Math.max(1,Math.floor((back-front)/5.5)));
    for(let col=colStart;col<colEnd;col++){
      const block=buildingSeed(`district-grove-v1/${col}/${row}`);
      const orchard=(block>>>9)%5===0;
      const open=block%7===0;
      const centerU=col/LATTICE_STEPS,centerV=row/LATTICE_STEPS;
      const density=orchard?.72:open?.31:.85;
      for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
        const id=`district-grove-v1/${col}/${row}/${i}/${j}`;
        const seed=buildingSeed(id);
        if(random(seed)>density || trees.length>=MAX_TREES_PER_CELL) continue;
        const variation=(part:string)=>random(buildingSeed(`${id}/${part}`));
        const spreadX=orchard?.17:.38,spreadZ=orchard?.13:.35;
        const x=9+(i+.5+(variation('east')-.5)*spreadX)*(width-18)/cols;
        const z=front+(j+.5+(variation('south')-.5)*spreadZ)*(back-front)/rows;
        const ground=positionAt(centerU+x/metersU,centerV+z/metersV);
        const age=variation('age');
        const heightMeters=orchard?3.5+age*2.7:5.7+age*11.4;
        const radiusMeters=heightMeters*(orchard?.43:.23+variation('crown')*.10);
        if(!ground || blocked(ground,radiusMeters+.25)) continue;
        const variant=orchard?'orchard':(block>>>15)%6===1 && seed%4!==0?'conifer':'woodland';
        const bearingRad=variation('bearing')*Math.PI*2;
        trees.push({id,position:ground,heightMeters,radiusMeters,bearingRad,leafTint:seed%5,variant});
        for(let fern=0;fern<3&&ferns.length<MAX_DISTRICT_FERNS;fern++){
          const angle=bearingRad+fern*2.4,reach=Math.min(2.4,radiusMeters)*(.62+fern*.16);
          const position=positionAt(centerU+(x+Math.sin(angle)*reach)/metersU,centerV+(z+Math.cos(angle)*reach)/metersV);
          if(position&&!blocked(position,.63))ferns.push({id:`${id}/fern/${fern}`,position,
            bearingRad:(angle%(2*Math.PI)),heightMeters:.34+variation(`fern-height/${fern}`)*.35,
            radiusMeters:.41+variation(`fern-spread/${fern}`)*.31});
        }
      }
    }
  }
  return { trees: trees.slice(0, MAX_TREES_PER_CELL), lamps: lamps.slice(0, MAX_LAMPS_PER_CELL), ferns };
}

export const STREET_DRESSING_LIMITS = Object.freeze({
  trees: 96, ferns: 72, lamps: 48, furnishings: 96, sourceFeatures: 2048, sourcePathPoints: 4096, packetBytes: 128 * 1024,
});

const TREE_GRID = 2 ** 21;
const WOODLAND_STAND_GRID = TREE_GRID / 4;
const LAMP_GRID = 2 ** 20;
const LAMP_ROADS = new Set(['STREET', 'TERTIARY', 'SECONDARY']);
const PARK_PATHS = new Set(['FOOTWAY', 'PEDESTRIAN', 'CYCLEWAY']);
const HARD_GROUND = new Set<number>([LAND_SURFACE_IDS.ASPHALT,LAND_SURFACE_IDS.CONCRETE,LAND_SURFACE_IDS.PAVERS,
  LAND_SURFACE_IDS.GRAVEL,LAND_SURFACE_IDS.HARDSCAPE,LAND_SURFACE_IDS.STONE_BANK]);
const BLOCKED_USES = new Set(['AGRICULTURE', 'AIRPORT', 'PARKING', 'SPORT']);
const FURNITURE_SIZE: Readonly<Record<FurnitureKind, readonly [number, number, number]>> = {
  fence:[1.05,.1,1.7], wood_fence:[1.14,.1,1.7], garden_fence:[1.12,.25,1.7], stump:[.42,.64,.66], boulder:[.55,1.35,1.1],
  bus_stop:[2.55,.40,.18], memorial:[1.9,1.15,1.15], vine:[1.25,.72,2.8],
  soccer_goal:[2.05,3.9,1.1], basket:[3.75,1.45,1.15], swing:[2.3,2.1,1.6],
  hedge: [1.15, .75, 1.25], bench: [.85, .55, 1.55], bin: [.82, .45, .45],
  bollard: [.78, .18, .18], bus_shelter: [2.35, 1.25, 2.8],
  'ny-hydrant':[.823,.43,.42], 'ny-rack':[1.00,.77,.13], 'ny-newspaper':[1,.57,.65],
  ...SIDEWALK_SCENES,
  'ny-grate':[.043,.82,1.10], 'ny-wayfinding':[2.78,.65,.53],
};

function packetCellKey(terrain: TerrainCellPacket): string {
  const { level, x, y } = terrain.id;
  return ['web-mercator', level, x, y].join('/');
}

export function streetDressingPacketBytes(packet: StreetDressingPacket): number {
  return 512 + (packet.curbBays?.length??0)*96 + [...packet.trees, ...packet.lamps, ...packet.furnishings, ...(packet.ferns ?? []), ...(packet.traffic??[])]
    .reduce((bytes, item) => bytes + 144 + item.id.length * 2 + ((item as StreetFurnishing).label?.length ?? 0)*2, 0);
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
        || !entry.position.every((number, axis) => range(number, terrain.bounds.min[axis]! - .01,
          terrain.bounds.max[axis]! + .01))) fail();
      ids.add(entry.id);
    }
  };
  if(packet.curbBays!==undefined){
    const bays=packet.curbBays;
    if(!Array.isArray(bays)||bays.length>MAX_CURB_BAYS||new Set(bays.map(b=>b?.seed)).size!==bays.length||
      bays.some(b=>!b||!CURB_TYPES.includes(b.body)||!Number.isInteger(b.seed)||!range(b.seed,0,0xffffffff)||
        !range(b.u,0,1)||!range(b.v,0,1)||!range(b.heading,-3.3,3.3)))fail();
  }
  items(packet.trees, STREET_DRESSING_LIMITS.trees);
  items(packet.ferns ?? [], STREET_DRESSING_LIMITS.ferns);
  for (const plant of packet.ferns ?? []) if (!range(plant.heightMeters,.18,1) || !range(plant.radiusMeters,.2,1.3)) fail();
  items(packet.lamps, STREET_DRESSING_LIMITS.lamps);
  items(packet.furnishings, STREET_DRESSING_LIMITS.furnishings);
  items(packet.traffic??[],TRAFFIC_FIXTURES.maxPerCell);
  for(const entry of packet.traffic??[])if(entry.origin!=='mapped'||!STREET_TRAFFIC_MODELS.includes(entry.model))fail();
  for (const tree of packet.trees) if (!range(tree.heightMeters, .8, 45) || !range(tree.radiusMeters, .3, 9)
    || !Number.isInteger(tree.leafTint) || !range(tree.leafTint, 0, 4)
    || !['street', 'woodland', 'scrub', 'orchard','conifer'].includes(tree.variant ?? '')) fail();
  for (const item of packet.furnishings) if ((item.label!==undefined && (typeof item.label!=='string' || item.label.length>96)) || !FURNITURE_KINDS.includes(item.kind)
    || !range(item.heightMeters,item.kind==='ny-grate'?.02:.15,4) || !range(item.widthMeters, .08, item.kind==='soccer_goal'?7.32:4)
    || !range(item.lengthMeters, .08, 4) || (item.parcelBoundary!==undefined&&
      (item.parcelBoundary!==true||!['fence','wood_fence','garden_fence'].includes(item.kind)))) fail();
  if(packet.furnishings.filter(item=>item.parcelBoundary).length>MAX_PARCEL_FENCE_PANELS)fail();
  if(packet.lamps.some(lamp=>lamp.variant!==undefined&&lamp.variant!=='manhattan'))fail();
  if (streetDressingPacketBytes(packet) > STREET_DRESSING_LIMITS.packetBytes) fail();
}

/** Bin prepared road, water and pedestrian triangles once before placing instances. */
function surfaceExclusion(terrain: TerrainCellPacket, surface: Surface,
  active?:readonly number[]): (point: Point, radius: number) => boolean {
  const count=active?.length??surface.indices.length/3;
  const width = count>=512 ? 16 : 8;
  const { positions, indices } = surface, { min, max } = terrain.bounds;
  const binScaleX=width/Math.max(1,max[0]-min[0]),binScaleZ=width/Math.max(1,max[2]-min[2]);
  const binX=(x:number)=>Math.max(0,Math.min(width-1,Math.floor((x-min[0])*binScaleX)));
  const binZ=(z:number)=>Math.max(0,Math.min(width-1,Math.floor((z-min[2])*binScaleZ)));
  const buckets: (number[]|undefined)[] = new Array(width * width);
  for (let k=0;k<count;k++) {
    const i=active?.[k]??k*3;
    const a = indices[i]! * 3, b = indices[i + 1]! * 3, c = indices[i + 2]! * 3;
    const ax=positions[a]!,bx=positions[b]!,cx=positions[c]!;
    const az=positions[a+2]!,bz=positions[b+2]!,cz=positions[c+2]!;
    const left=binX(Math.min(ax,bx,cx)),right=binX(Math.max(ax,bx,cx));
    const top=binZ(Math.min(az,bz,cz)),bottom=binZ(Math.max(az,bz,cz));
    for(let z=top;z<=bottom;z++){
      for(let x=left;x<=right;x++){
        (buckets[z*width+x]??=[]).push(i);
      }
    }
  }
  return ([x, , z], radius) => {
    const left=binX(x-radius),right=binX(x+radius);
    for(let row=binZ(z-radius),end=binZ(z+radius);row<=end;row++){
      for(let col=left;col<=right;col++){
        const bucket=buckets[row*width+col];
        if(bucket&&touchesSurface(x,z,radius,surface,bucket))return true;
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
function woodlandStand([u, v]: MapPoint): number {
  const x = u * WOODLAND_STAND_GRID, y = v * WOODLAND_STAND_GRID;
  const col = Math.floor(x), row = Math.floor(y);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const tx = smooth(x - col), ty = smooth(y - row);
  const sample = (dx: number, dy: number) => {
    const column = (col + dx + WOODLAND_STAND_GRID) % WOODLAND_STAND_GRID;
    return random(buildingSeed(`woodland-stand/${column}/${row + dy}`));
  };
  return (sample(0, 0) * (1 - tx) + sample(1, 0) * tx) * (1 - ty) +
    (sample(0, 1) * (1 - tx) + sample(1, 1) * tx) * ty;
}

export function treePlotCandidates(west:number,north:number,east:number,south:number):
  { point:MapPoint; id:string; priority:number }[] {
  const candidates: { point:MapPoint; id:string; priority:number }[] = [];
  for (let row=Math.floor(north*TREE_GRID);row<Math.ceil(south*TREE_GRID);row++) {
    for (let col=Math.floor(west*TREE_GRID);col<Math.ceil(east*TREE_GRID);col++) {
      const id=`tree/${row}/${col}`;
      const u=(col+.2+.6*random(buildingSeed(id+'/u')))/TREE_GRID;
      const v=(row+.2+.6*random(buildingSeed(id+'/v')))/TREE_GRID;
      if (u>=west&&u<east&&v>=north&&v<south) candidates.push({point:[u,v],id,priority:random(buildingSeed(id+'/density'))});
    }
  }
  return candidates;
}

export function woodlandTreeAt(point:MapPoint,id:string,priority:number):boolean {
  if (priority<.08&&buildingSeed(id)%4===0) return false;
  return priority<Math.max(.12,Math.min(.96,(woodlandStand(point)-.12)*1.9));
}

export function woodlandSpecies(attributes:readonly EnvironmentAttributes[],id:string):'conifer'|'woodland' {
  return attributes.some(a=>a.leafType==='needleleaved'||a.leafType==='mixed'&&buildingSeed(id)%2===0||
    ['coniferous','needleleaved','needleleaf'].includes(a.sourceType))?'conifer':'woodland';
}

export function streetTreeShape(id:string,variant:NonNullable<StreetTree['variant']>,depth:number,source?:StreetDressingFeature) {
  const seed=buildingSeed(id),variation=random(buildingSeed(id+'/size'));
  let height=variant==='scrub'?.9+variation*1.6:variant==='orchard'?2.8+variation*1.3:4.8+variation*3.2;
  if (variant==='woodland'||variant==='conifer') {
    const age=random(buildingSeed(id+'/age'));
    height=age<.24?3.8+variation*4.5:age>.8?19+variation*8:9+variation*9;
    height*=.66+.34*depth;
  }
  const {heightMeters:measuredHeight,radiusMeters:measuredRadius}=source??{};
  const heightMeters=Math.min(45,Math.max(.8,measuredHeight!==undefined&&Number.isFinite(measuredHeight)?measuredHeight:height));
  const radius=heightMeters*(variant==='scrub'?.55:variant==='orchard'?.48:variant==='woodland'?.36:.26);
  const radiusMeters=Math.min(9,Math.max(.3,measuredRadius!==undefined&&Number.isFinite(measuredRadius)?measuredRadius:radius));
  return {heightMeters,radiusMeters,leafTint:seed%5,bearingRad:random(seed)*2*Math.PI,variant};
}

const exact = ([u, v]: MapPoint) => ({
  u: fraction(Math.round(u * SAMPLE_SCALE), SAMPLE_SCALE),
  v: fraction(Math.round(v * SAMPLE_SCALE), SAMPLE_SCALE),
});

/** The shore adapter preserves the original grid for seam checks. Its ground
 * faces can use additional bank vertices, so sample the drawn triangle by UV. */
function groundQuery(terrain: TerrainCellPacket): (point: MapPoint) => Point | undefined {
  const { positions, uvs, indices, wallStart, subdivisions, id } = terrain;
  const scale = 2 ** id.level, n = subdivisions;
  if (wallStart === undefined) return ([u,v]) => sampleTerrainGrid((u*scale-id.x)*n,(v*scale-id.y)*n,terrain);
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

export function buildingOccupies([x,,z]: Point, radius: number, building: Pick<BuildingPacket['buildings'][number], 'outer' | 'holes'>): boolean {
  return touchesRing(x,z,radius,building.outer)
    && !building.holes?.some(hole => touchesRing(x,z,0,hole) && !hole.some((p,i) => {
      const q=hole[(i+1)%hole.length]!;
      return pointSegmentDistanceSquared(x,z,p[0],p[2],q[0],q[2]) <= radius ** 2;
    }));
}

function groundPlantSeed(column:number,row:number):number {
  let seed=Math.imul(column,0x1f123bb5)^Math.imul(row,0x5f356495);
  seed=Math.imul(seed^(seed>>>16),0x7feb352d);
  return Math.imul(seed^(seed>>>15),0x846ca68b)>>>0;
}

export function supportsGroundPlants(material:number|undefined):boolean {
  return material===LAND_SURFACE_IDS.GRASS || material===LAND_SURFACE_IDS.SCRUB ||
    material===LAND_SURFACE_IDS.WOOD || material===LAND_SURFACE_IDS.ORCHARD || material===LAND_SURFACE_IDS.WETLAND;
}

const wetMeadow=(material:number|undefined):boolean=>material===LAND_SURFACE_IDS.GRASS ||
  material===LAND_SURFACE_IDS.SCRUB || material===LAND_SURFACE_IDS.WETLAND;

function dampVerge(cover:LandCoverTexture,index:number):boolean {
  const {size,materialIds}=cover;
  const x=index%size;
  const neighbours=[x>0?materialIds[index-1]:undefined,x+1<size?materialIds[index+1]:undefined,
    materialIds[index-size],materialIds[index+size]];
  return neighbours.some(wetMeadow)&&!neighbours.some(material=>material!==undefined&&HARD_GROUND.has(material));
}

interface GroundPlantHabitat {
  readonly species: 0|1|2;
  readonly density: number;
  readonly wet?: {readonly always: boolean; readonly herbs: boolean; readonly density: number};
}
const dryHabitats:readonly GroundPlantHabitat[]=[
  {species:0,density:1},{species:1,density:1.24},{species:2,density:.72},
];
const dampMeadows=dryHabitats.map(habitat=>({...habitat,wet:{always:false,herbs:false,density:1}}));
const marsh:GroundPlantHabitat={...dryHabitats[2]!,wet:{always:true,herbs:false,density:1}};
const verge:GroundPlantHabitat={...marsh,wet:{...marsh.wet!,density:.77}};
const woodedBank:GroundPlantHabitat={...dryHabitats[2]!,wet:{always:false,herbs:true,density:1}};
const saturatedWoodedBank:GroundPlantHabitat={...woodedBank,wet:{...woodedBank.wet!,always:true}};

function groundPlantHabitat(cover:LandCoverTexture,index:number,naturalBank:boolean):GroundPlantHabitat|undefined {
  const material=cover.materialIds[index];
  if(material===LAND_SURFACE_IDS.WETLAND)return marsh;
  const sample=cover.rgba?.[index*4+3]??LAND_COVER_TEXEL.opaque;
  const damp=sample===LAND_COVER_TEXEL.opaque?0:(sample>>LAND_COVER_TEXEL.moistureShift)&LAND_COVER_TEXEL.maxMoisture;
  if(material===LAND_SURFACE_IDS.UNKNOWN&&damp>=2&&dampVerge(cover,index))return verge;
  if(!supportsGroundPlants(material))return undefined;
  const species=material===LAND_SURFACE_IDS.GRASS?0:material===LAND_SURFACE_IDS.SCRUB?1:2;
  if(damp>=2){
    if(species<2)return dampMeadows[species];
    if(naturalBank&&material===LAND_SURFACE_IDS.WOOD)return damp===3?saturatedWoodedBank:woodedBank;
  }
  return dryHabitats[species];
}

/** A fine shared lattice yields packed XYZ and species/variation for local plants.
 * Hard surfaces are tested against the actual meshes as well as the cover map. */
export function groundPlantPlots(terrain: TerrainCellPacket, cover: LandCoverTexture | null | undefined,
  buildings: BuildingPacket | null | undefined, surfaces: readonly Surface[], clearApproach: (point: Point,radius:number) => boolean): Float32Array {
  const synthetic=terrain.sourceId==='synthetic-district-v1';
  if (terrain.id.level<19 || (!synthetic && cover?.cellKey!==packetCellKey(terrain))) return new Float32Array();
  const resolution=2**Math.max(26,terrain.id.level), scale=2**terrain.id.level;
  const plotsPerSide=resolution/scale;
  const west=terrain.id.x*plotsPerSide,north=terrain.id.y*plotsPerSide;
  const naturalBank=terrain.shoreMaterial==='earth';
  if (cover && !cover.materialIds.some(supportsGroundPlants)) return new Float32Array();
  // An integer number of plots per texel keeps every jittered point inside
  // its texel, so its habitat can be resolved before computing any seed.
  const plotsPerTexel=cover?plotsPerSide/cover.size:0;
  const habitats=cover&&Number.isInteger(plotsPerTexel)
    ? Array.from(cover.materialIds,(_,index)=>groundPlantHabitat(cover,index,naturalBank)) : undefined;
  const base=groundQuery(terrain);
  const blocked=surfaces.filter(surface=>surface.indices.length).map(surface=>surfaceExclusion(terrain,surface));
  const footprints=buildings?.buildings.map(building=>{
    const east=building.outer.map(point=>point[0]), south=building.outer.map(point=>point[2]);
    return {building,left:Math.min(...east),right:Math.max(...east),near:Math.min(...south),far:Math.max(...south)};
  })??[];
  const placement: number[]=[];
  for(let row=north;row<north+plotsPerSide;row++){
    const texelRow=habitats&&cover ? (cover.size-1-Math.floor((row-north)/plotsPerTexel))*cover.size : 0;
    for(let column=west;column<west+plotsPerSide;column++){
      let habitat=habitats ? habitats[texelRow+Math.floor((column-west)/plotsPerTexel)] : dryHabitats[0];
      if(!habitat)continue;
      const seed=groundPlantSeed(column,row);
      let u: number|undefined,v: number|undefined;
      if(cover&&!habitats){
        u=(column+.08+.84*(seed&255)/255)/resolution;
        v=(row+.08+.84*((seed>>>8)&255)/255)/resolution;
        const x=Math.floor((u*scale-terrain.id.x)*cover.size),y=Math.floor((v*scale-terrain.id.y)*cover.size);
        habitat=groundPlantHabitat(cover,(cover.size-1-y)*cover.size+x,naturalBank);
        if(!habitat)continue;
      }
      const chance=((seed>>>16)&255)/255;
      const {wet,density}=habitat;
      // The dry noise cannot exceed .63 and a wet stand cannot exceed .58.
      // Round the bounds up so the existing acceptance test remains decisive.
      if(chance>(wet?Math.max(.631*density,.581):.631*density))continue;
      let species:number=habitat.species,wetStand=0;
      if(wet){
        // Connected stands grow between shorter patches on a fixed world grid.
        const clump=.5+.28*Math.sin(column*.078+row*.123)+.22*Math.sin(column*.183-row*.095);
        if(wet.always||clump>.37){
          species=wet.herbs&&clump<.73?4:3;
          wetStand=Math.max(.08,.06+.52*clump)*wet.density;
        }
      }
      // Alternate connected dense clumps and short ground. Vary individual shoots inside those clumps.
      const stand=species>=3?wetStand:.30+.18*Math.sin(column*.295+row*.135)+.15*Math.sin(column*.435-row*.325);
      if(chance>stand*(species>=3?1:density))continue;
      u??=(column+.08+.84*(seed&255)/255)/resolution;
      v??=(row+.08+.84*((seed>>>8)&255)/255)/resolution;
      const root=base([u,v]);
      const radius=species===3 ? .34 : species===4 ? .23 : .17;
      if (!root || !clearApproach(root,radius) || footprints.some(({building,left,right,near,far})=>
          (building.minHeightMeters===undefined||building.baseY-root[1]<=1.3)&&
          root[0]>=left-radius-.02&&root[0]<=right+radius+.02&&root[2]>=near-radius-.02&&root[2]<=far+radius+.02&&
          buildingOccupies(root,radius+.02,building)) || blocked.some(excludes=>excludes(root,radius))) continue;
      placement.push(root[0],root[1]-.014,root[2],species+(seed>>>24)/256);
    }
  }
  return new Float32Array(placement);
}

/** A source coordinate belongs to exactly one terrain cell, independently of load order. */
export function realStreetDressing(terrain: TerrainCellPacket, buildings: BuildingPacket | null,
  options: StreetDressingOptions = {}): StreetDressingPacket {
  const trees: StreetTree[] = [], lamps: StreetLamp[] = [], furnishings: StreetFurnishing[] = [];
  const ferns: ForestFern[] = [], traffic: StreetTrafficFixture[] = [];
  const packet: StreetDressingPacket = { schema: 'street-dressing-v1', cellKey: packetCellKey(terrain),
    terrainSourceId: terrain.sourceId, trees, lamps, furnishings, ferns, traffic, ...(options.curbBays?.length?{curbBays:options.curbBays}:{}) };
  if (terrain.id.level < 16) return packet;
  const n = 2 ** terrain.id.level;
  const west = terrain.id.x / n, east = (terrain.id.x + 1) / n;
  const north = terrain.id.y / n, south = (terrain.id.y + 1) / n;
  const center = (west + east) / 2;
  const manhattan = inManhattan(center,(north+south)/2);
  const near = (u: number, ref = center): number => u + Math.round(ref - u);
  const owned = ([u, v]: MapPoint): boolean => u >= west && u < east && v >= north && (v < south || v === 1 && south === 1);
  const environment = options.environment?.cellKey === packet.cellKey ? options.environment : undefined;
  const material = options.landCover?.cellKey === packet.cellKey ? options.landCover : undefined;
  const materialAt = ([u,v]: MapPoint) => {
    if (!material || !owned([u,v])) return undefined;
    const col=Math.floor((u*n-terrain.id.x)*material.size);
    const row=Math.min(material.size-1,Math.floor((v*n-terrain.id.y)*material.size));
    return material.materialIds[(material.size-1-row)*material.size+col];
  };
  const paved = (p: MapPoint) => HARD_GROUND.has(materialAt(p) ?? 0);
  const areaFeatures = environment?.fragments.filter(({ shape }) => shape.geometry === 'polygon'
    && (shape.attributes.cover !== 'UNKNOWN' || shape.attributes.water !== 'UNKNOWN'
      || shape.attributes.wetland || shape.attributes.use !== 'UNKNOWN'));
  // Most placement tests only need to exclude water. Narrow the set once
  // before performing exact polygon tests, including holes and tile boundaries.
  const water = areaFeatures?.filter(({shape}) => shape.attributes.water === 'WATER_AREA');
  const waterCell = environment && water?.length ? {...environment, fragments:water} : undefined;
  const inWater = (point: MapPoint) => waterCell && environmentAt(waterCell, exact(point)).length > 0;
  // Decorative candidates can be numerous. Convert tile coordinates once instead of
  // multiplying rational numbers for every leaf and every edge of the same wood.
  const areas = (areaFeatures ?? []).map(({shape,mask}) => ({
    west:value(mask.west), east:value(mask.east), north:value(mask.north), south:value(mask.south),
    key:shape.key, attrs:shape.attributes, polygons:shape.polygons.map(poly=>poly.map(ring=>ring.map(p=>[value(p.u),value(p.v)] as MapPoint))),
  }));
  const coverAt = (p:MapPoint) => areas.filter(a=>p[0]>=a.west && p[0]<a.east && p[1]>=a.north && p[1]<a.south
    && a.polygons.some(poly=>poly[0] && pointInMapRing(p,poly[0]) && poly.slice(1).every(h=>!pointInMapRing(p,h)))).map(a=>a.attrs);
  const exclusions = options.exclusions?.map(surface => surfaceExclusion(terrain, surface)) ?? [];
  const sampleGround = groundQuery(terrain);
  const envelopes = buildings?.terrainSourceId === terrain.sourceId ? buildings.buildings : [];
  const blocked = (point: Point, radius: number): boolean =>
    envelopes.some(building => buildingOccupies(point,radius,building)) || exclusions.some(exclude => exclude(point,radius));
  const fountain=PASTEUR_FOUNTAIN_SITE;
  const nearFountain=fountain.u>=west-8/fountain.mx&&fountain.u<=east+8/fountain.mx&&
    fountain.v>=north-8/fountain.mz&&fountain.v<=south+8/fountain.mz;
  const fountainRock = (point: MapPoint):boolean => {
    if(!nearFountain)return false;
    const [x,z]=siteLocal(fountain,...point);
    return Math.abs(x)<4.8&&z>-2.9&&z<3.35;
  };
  const acceptsDressing = (point: MapPoint):boolean => owned(point)&&!haramPavingAt(...point)&&
    !makkahClockBaseAt(...point)&&!fountainRock(point);
  const position = (point: MapPoint, radius: number, checked = false): Point | undefined => {
    if (!acceptsDressing(point) || !checked && inWater(point)) return undefined;
    const ground = sampleGround(point);
    return ground && !blocked(ground, radius) ? ground : undefined;
  };
  const ids = new Set<string>();
  const scalar = (candidate: number | undefined, fallback: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number.isFinite(candidate) ? candidate! : fallback));
  const yaw = (bearing: number) => Math.atan2(Math.sin(bearing), Math.cos(bearing));
  const inReach = (a: Point, b: Point, metres: number) => Math.hypot(a[0] - b[0], a[2] - b[2]) < metres;
  const [cellMx,cellMz]=metricAt([center,(north+south)/2]);
  const metricBounds=(points:readonly MapPoint[])=>{
    let w=Infinity,n=Infinity,e=-Infinity,s=-Infinity;
    for(const [u,v] of points){
      const x=near(u);
      w=Math.min(w,x); n=Math.min(n,v); e=Math.max(e,x); s=Math.max(s,v);
    }
    return [w,n,e,s] as const;
  };
  const outlineInMap=(outline:readonly BuildingVertex[])=>outline.map(point=>{
    const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(point,terrain.anchor));
    const {u,v}=projectMercator(longitudeRad,latitudeRad);
    return [near(u),v] as const;
  });
  const observedPaving=(point:MapPoint)=>HARD_GROUND.has(options.observedSurfaceAt?.(...point)??0);
  const panelFootprints=()=>{
    const padU=2.5/cellMx,padV=2.5/cellMz;
    const seen=new Set(envelopes.map(building=>building.id));
    const masks:{box:readonly [number,number,number,number];rings:Parcel}[]=[];
    const align=(ring:readonly MapPoint[])=>ring.map(([u,v])=>[near(u),v] as const);
    const add=(outer:readonly MapPoint[], holes:()=>readonly (readonly MapPoint[])[], raw=false)=>{
      if(outer.length<3)return;
      const box=metricBounds(outer),[w,n,e,s]=box;
      if(e>=west-padU&&w<=east+padU&&s>=north-padV&&n<=south+padV)masks.push({box,rings:[raw?align(outer):outer,...holes()]});
    };
    for(const building of envelopes)if(building.minHeightMeters===undefined)
      add(outlineInMap(building.outer),()=>building.holes.map(outlineInMap));
    const addFootprint=({id,outer,holes}:Pick<BuildingFootprint,'id'|'outer'|'holes'>)=>{
      if(seen.has(id))return;
      seen.add(id);
      add(outer,()=>holes.map(align),true);
    };
    for(const footprint of options.parcelFootprints??[]){
      if(footprint.minHeightMeters===undefined)addFootprint(footprint);
    }
    for(const footprint of options.fenceNeighbours??[])addFootprint(footprint);
    return masks;
  };
  const doorApproaches=()=>envelopes.flatMap(building=>{
    const {outer}=building;
    const entry=building.entryBlocked?[]:[[building.entryEdge,building.entryFraction??.5] as const];
    const extra=[building.garageAccess,building.secondaryEntrance,building.publicExit,...(building.publicEntrances??[]),...(building.stationEntrances??[])]
      .flatMap(door=>door?[[door.edge,door.fraction] as const]:[]);
    if(!entry.length&&!extra.length)return [];
    const winding=Math.sign(outer.reduce((sum,[x,,z],i)=>{
      const [u,,v]=outer[(i+1)%outer.length]!;
      return sum+x*v-z*u;
    },0));
    return [...entry,...extra].flatMap(([edge,f])=>{
      const a=outer[edge],b=outer[(edge+1)%outer.length];
      if(!a||!b)return [];
      const dx=b[0]-a[0],dz=b[2]-a[2],length=Math.hypot(dx,dz);
      if(length<.1)return [];
      const x=a[0]+dx*f,z=a[2]+dz*f;
      return [[x,z,x+5*dz*winding/length,z-5*dx*winding/length] as const];
    });
  });
  let buildingMasks:ReturnType<typeof panelFootprints>|undefined, approaches:ReturnType<typeof doorApproaches>|undefined;
  const fenceGround=(point:MapPoint,length:number,width:number,angle:number,inferred:boolean):Point|undefined=>{
    if(!acceptsDressing(point)||inWater(point))return undefined;
    const ground=sampleGround(point);
    if(!ground)return undefined;
    const hx=Math.sin(angle)*length*.5,hz=Math.cos(angle)*length*.5, radius=width*.5+.075;
    const [x,y,z]=ground;
    const ax=x-hx,az=z-hz,bx=x+hx,bz=z+hz;
    approaches??=doorApproaches();
    if(approaches.some(([c,d,e,f])=>segmentDistanceSquared(ax,az,bx,bz,c,d,e,f)<(radius+1.15)**2))return undefined;
    const ux=hx/cellMx,vz=hz/cellMz;
    const normalU=Math.cos(angle)*radius/cellMx,normalV=-Math.sin(angle)*radius/cellMz;
    const a:MapPoint=[point[0]-ux,point[1]-vz], b:MapPoint=[point[0]+ux,point[1]+vz];
    const corners:MapPoint[]=[[a[0]+normalU,a[1]+normalV],[b[0]+normalU,b[1]+normalV],
      [b[0]-normalU,b[1]-normalV],[a[0]-normalU,a[1]-normalV]];
    const [w,n,e,s]=metricBounds(corners);
    buildingMasks??=panelFootprints();
    if(buildingMasks.some(({box:[left,top,right,bottom],rings})=>right>=w&&left<=e&&bottom>=n&&top<=s&&
      (parcelIntersectsSegment(a,b,rings)||corners.some((p,i)=>parcelIntersectsSegment(p,corners[(i+1)%4]!,rings)))))return undefined;
    // Test the narrow span of the panel, including both ends. Overlapping
    // probes also catch a path that crosses between the midpoint and a post.
    const steps=Math.ceil(length/.42), reach=Math.hypot(radius,length/(2*steps));
    for(let i=0;i<=steps;i++){
      const t=i/steps;
      const sample:MapPoint=[a[0]+2*ux*t,a[1]+2*vz*t];
      if(inferred&&(paved(sample)||observedPaving(sample))||
        exclusions.some(exclude=>exclude([ax+2*hx*t,y,az+2*hz*t],reach)))return undefined;
    }
    return ground;
  };
  const covers = options.coverAreas?.map(({ cover, rings }) => ({ cover,
    rings: rings.map(ring => ring.map(([u, v]) => [near(u), v] as const)),
  })) ?? [];
  const regionalAt = (p: MapPoint) => covers.filter(({rings}) => rings[0] && pointInMapRing(p, rings[0]) &&
    rings.slice(1).every(hole => !pointInMapRing(p, hole))).map(area => area.cover);
  const woodland = covers.filter(area => area.cover === 'WOOD');
  const woodlandEdges: [number,number,number,number][]=[];
  const addWoodlandEdge = (ring: readonly MapPoint[], sourceGrid?: number) => {
    for(let i=0;i<ring.length && woodlandEdges.length<1024;i++){
      const [a,b]=ring[i]!, [c,d]=ring[(i+1)%ring.length]!;
      if(Math.max(a,c)<west-8/cellMx || Math.min(a,c)>east+8/cellMx ||
        Math.max(b,d)<north-8/cellMz || Math.min(b,d)>south+8/cellMz)continue;
      // Map tiles may split a continuous forest. Regional polygons keep their surveyed edges.
      if(sourceGrid && (a===c && Number.isInteger(a*sourceGrid) || b===d && Number.isInteger(b*sourceGrid)))continue;
      woodlandEdges.push([(a-west)*cellMx,(b-north)*cellMz,(c-west)*cellMx,(d-north)*cellMz]);
    }
  };
  for (const area of woodland) for (const ring of area.rings) addWoodlandEdge(ring);
  const sourceGrid = environment && 2 ** environment.sourceZoom;
  for (const area of areas) if (area.attrs.cover === 'WOOD') {
    for (const poly of area.polygons) for (const ring of poly) addWoodlandEdge(ring, sourceGrid);
  }
  const woodlandDepth = (point:MapPoint):number => {
    const x=(point[0]-west)*cellMx,z=(point[1]-north)*cellMz;
    const squared=woodlandEdges.reduce((distance,[a,b,c,d]) =>
      Math.min(distance,pointSegmentDistanceSquared(x,z,a,b,c,d)),64);
    return Math.sqrt(squared)/8;
  };
  const inWoodland = (point: MapPoint): boolean => {
    if (!acceptsDressing(point)) return false;
    const surface = materialAt(point);
    if (surface !== undefined && surface !== LAND_SURFACE_IDS.WOOD) return false;
    const attrs = coverAt(point);
    if (attrs.some(a => a.water !== 'UNKNOWN' || a.wetland || BLOCKED_USES.has(a.use))) return false;
    const regional = regionalAt(point);
    return regional.length ? regional.every(cover => cover === 'WOOD') : attrs.some(a => a.cover === 'WOOD');
  };
  const tree = (id: string, point: MapPoint, variant: NonNullable<StreetTree['variant']>, origin: Origin,
    source?: StreetDressingFeature, separation = origin === 'mapped' ? 1 : 4): void => {
    if (trees.length >= STREET_DRESSING_LIMITS.trees || ids.has(id) ||
      origin==='inferred'&&(paved(point)||options.vegetationObserved?.(...point))) return;
    const shape=streetTreeShape(id,variant,variant==='woodland'||variant==='conifer'?woodlandDepth(point):1,source);
    const {radiusMeters}=shape;
    const surface=materialAt(point);
    const surveyedDry=source?.surveyed&&surface!==undefined&&surface!==LAND_SURFACE_IDS.UNKNOWN&&surface!==LAND_SURFACE_IDS.WATER;
    const ground = position(point, origin === 'mapped' ? Math.min(.55, radiusMeters) : Math.max(.55, radiusMeters * .65), origin === 'inferred'||surveyedDry);
    if (!ground || trees.some(t => inReach(ground, t.position, separation))
      || lamps.some(lamp => inReach(ground, lamp.position, 1.7))
      || furnishings.some(item => inReach(ground,item.position,1.5))) return;
    trees.push({id,position:ground,...shape,origin});
    ids.add(id);
  };
  const lamp = (id: string, point: MapPoint, bearingRad: number, origin: Origin, footing?: Point): void => {
    if (lamps.length >= STREET_DRESSING_LIMITS.lamps || ids.has(id)) return;
    const ground = footing ?? position(point, .23);
    if (!ground || lamps.some(l => inReach(ground, l.position, origin === 'mapped' ? .8 : 10))
      || trees.some(t => inReach(ground, t.position, 1.7))) return;
    lamps.push({ id, position: ground, bearingRad, origin, ...(manhattan ? {variant:'manhattan' as const} : {}) });
    ids.add(id);
  };
  let fencePanels=0;
  const furnish = (id: string, point: MapPoint, kind: FurnitureKind, bearingRad: number,
    source?: StreetDressingFeature, length?: number, courtScale?: number): void => {
    if (furnishings.length >= STREET_DRESSING_LIMITS.furnishings || ids.has(id)) return;
    const parcelBoundary=source?.parcelBoundary&&(kind==='fence'||kind==='wood_fence');
    if(parcelBoundary&&fencePanels>=MAX_PARCEL_FENCE_PANELS)return;
    const estimatedHedge=kind==='hedge'&&source?.surveyed;
    if (estimatedHedge&&paved(point)) return;
    const [baseHeight,baseWidth,baseRun]=FURNITURE_SIZE[kind];
    const size=kind==='boulder'||kind==='stump' ? .65+random(buildingSeed(id+'/form'))*.7 : 1;
    const height=courtScale===undefined?baseHeight*size:Math.max(1.6,2.44*Math.sqrt(courtScale));
    const width=courtScale===undefined?baseWidth*size:Math.max(2.5,7.32*courtScale);
    const run=baseRun*size;
    const heightMeters = scalar(source?.heightMeters, height, .15, 4);
    const widthMeters = scalar(source?.radiusMeters === undefined ? undefined : source.radiusMeters * 2, width, .08, kind==='soccer_goal'?7.32:4);
    const lengthMeters = scalar(length, run, .08, 4);
    const radius=Math.hypot(widthMeters,lengthMeters)/2;
    const fence=kind==='fence'||kind==='wood_fence'||kind==='garden_fence';
    let ground=fence ? fenceGround(point,lengthMeters,widthMeters,bearingRad,false) :
      position(point,radius,kind==='vine' && materialAt(point)===LAND_SURFACE_IDS.VINEYARD);
    // Surveyed public fixtures often stand on a paved platform or square.
    if (!ground && source && (kind==='bus_stop'||kind==='memorial') && acceptsDressing(point)
      && !inWater(point)) {
      const surface=sampleGround(point);
      if (surface && !envelopes.some(b=>touchesRing(surface[0],surface[2],radius,b.outer))) ground=surface;
    }
    if (!ground || (!source && (furnishings.some(item=>inReach(ground,item.position,2))
      || trees.some(tree=>inReach(ground,tree.position,1.5)) || lamps.some(item=>inReach(ground,item.position,1.5))))) return;
    if (estimatedHedge&&furnishings.some(item=>item.kind==='hedge'&&item.origin==='mapped'&&inReach(ground,item.position,1.1))) return;
    furnishings.push({ id, position: ground, kind, bearingRad, widthMeters, heightMeters, lengthMeters, ...(source?.label ? {label:source.label.slice(0,96)} : {}), origin: source&&!estimatedHedge?'mapped':'inferred',
      ...(parcelBoundary?{parcelBoundary:true as const}:{}) });
    if(parcelBoundary)fencePanels++;
    ids.add(id);
  };

  // Transit labels may sit on a road centreline. Pick the nearest kerb in metres
  // before checking cell ownership, so the same stop survives a boundary crossing.
  function busPosition(p:MapPoint):MapPoint {
    if(p[0]<west-7/cellMx || p[0]>east+7/cellMx || p[1]<north-7/cellMz || p[1]>south+7/cellMz)return p;
    let nearest=Infinity, result=p;
    for(const edge of options.roadGraph?.edges??[]){
      if(edge.attributes.structure!=='ground')continue;
      const style=resolveRoadSurfaceStyle(edge.attributes);
      if(!style || style.material!=='asphalt')continue;
      const ax=(near(value(edge.a.u))-p[0])*cellMx,az=(value(edge.a.v)-p[1])*cellMz;
      const bx=(near(value(edge.b.u))-p[0])*cellMx,bz=(value(edge.b.v)-p[1])*cellMz;
      const dx=bx-ax,dz=bz-az,len=Math.hypot(dx,dz);
      if(len<.1)continue;
      const t=Math.max(0,Math.min(1,-(ax*dx+az*dz)/(len*len)));
      const x=ax+t*dx,z=az+t*dz,dist=Math.hypot(x,z),margin=style.widthMeters*.5+.45;
      if(dist>=margin || dist>=nearest)continue;
      nearest=dist;
      const side=x*dz-z*dx<0 ? -1 : 1;
      result=[p[0]+(x-dz/len*margin*side)/cellMx,p[1]+(z+dx/len*margin*side)/cellMz];
    }
    return result;
  }

  const crownSize = (feature:StreetDressingFeature):number=>(feature.heightMeters??0)*(feature.radiusMeters??0);
  for (const feature of [...(options.features ?? [])].slice(0, STREET_DRESSING_LIMITS.sourceFeatures)
    .sort((a,b)=>Number(!!a.surveyed)-Number(!!b.surveyed)||
      (a.surveyed&&b.surveyed ? crownSize(b)-crownSize(a) : 0)||a.id.localeCompare(b.id))) {
    if (!feature.id || feature.id.length > 112 || !feature.coordinates.length
      || feature.coordinates.length > STREET_DRESSING_LIMITS.sourcePathPoints
      || feature.coordinates.some(point => point.length !== 2 || !point.every(Number.isFinite))) continue;
    const bearing = yaw(scalar(feature.bearingRad, 0, -2 * Math.PI, 2 * Math.PI));
    const sourceId = ['mapped', feature.kind, feature.id].join('/');
    const boundary=feature.kind==='hedge'||feature.kind==='fence'||feature.kind==='wood_fence';
    if (feature.kind !== 'tree_row' && !boundary) {
      const first = feature.coordinates[0]!;
      const point: MapPoint = [near(first[0]), first[1]];
      if (feature.kind === 'tree') tree(sourceId, point, feature.variant??'street', 'mapped', feature,feature.surveyed?1.8:1);
      else if (feature.kind === 'lamp') lamp(sourceId, point, bearing, 'mapped');
      else if (FURNITURE_KINDS.includes(feature.kind)) furnish(sourceId, feature.kind==='bus_stop'?busPosition(point):point, feature.kind, bearing, feature);
      continue;
    }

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
      const count = Math.ceil(metres / (boundary ? feature.kind==='hedge'?1.45:2.2 : 8));
      const angle = Math.atan2(dx * mx, dz * mz);
      for (let j = Math.floor(begin * count), stop = Math.min(count - 1, Math.floor(finish * count)); j <= stop; j++) {
        if (boundary ? furnishings.length >= STREET_DRESSING_LIMITS.furnishings : trees.length >= STREET_DRESSING_LIMITS.trees) break;
        const t = (j + .5) / count;
        const point: MapPoint = [a[0] + dx * t, a[1] + dz * t];
        const id = [sourceId, i, j].join('/');
        if (boundary) furnish(id, point, feature.kind as FurnitureKind, angle, feature, metres / count + .04);
        else tree(id, point, 'street', 'mapped', feature);
      }
    }
  }

  // Use the source polygon rather than the cut cell outline to keep rows and goals aligned.
  for (const area of areas) {
    const type=area.attrs.sourceType;
    const sport=sportForPitch(area.attrs.sourceClass,type);
    if (!['vineyard','orchard','playground'].includes(type) && sport!=='football' && sport!=='basketball') continue;
    for (const [index,rings] of area.polygons.entries()) {
      const outer=rings[0];
      if (!outer) continue;
      const court=sport? sportCourtFrame(outer,sport) : null;
      const frame=court?.frame??parcelFrame(outer);
      if (!frame) continue;
      const key='parcel/'+buildingSeed(area.key)+'/'+index;
      const inside=(p:MapPoint)=> owned(p) && p[0]>=area.west && p[0]<area.east && p[1]>=area.north && p[1]<area.south
        && pointInMapRing(p,outer) && !rings.slice(1).some(h=>pointInMapRing(p,h));
      const midA=(frame.a0+frame.a1)/2, midB=(frame.b0+frame.b1)/2;
      if (type==='vineyard' || type==='orchard') {
        const vine=type==='vineyard', along=vine?3.15:6.4, across=vine?3.25:6.4;
        const corners=([[west,north],[west,south],[east,north],[east,south]] as MapPoint[]).map(frame.project);
        const startA=Math.floor((Math.max(frame.a0,Math.min(...corners.map(p=>p[0])))-frame.a0)/along);
        const startB=Math.floor((Math.max(frame.b0,Math.min(...corners.map(p=>p[1])))-frame.b0)/across);
        const endA=Math.ceil((Math.min(frame.a1,Math.max(...corners.map(p=>p[0])))-frame.a0)/along);
        const endB=Math.ceil((Math.min(frame.b1,Math.max(...corners.map(p=>p[1])))-frame.b0)/across);
        let attempts=0;
        for (let row=startB;row<endB && attempts<768;row++) for (let col=startA;col<endA && attempts<768;col++) {
          attempts++;
          const a=frame.a0+(col+.5)*along,b=frame.b0+(row+.5)*across,p=frame.world(a,b);
          if (!inside(p) || materialAt(p)!==(vine?LAND_SURFACE_IDS.VINEYARD:LAND_SURFACE_IDS.ORCHARD)) continue;
          const id=key+'/'+row+'/'+col;
          if (vine) {
            if ([frame.world(a-1.4,b),frame.world(a+1.4,b)].every(q=>pointInMapRing(q,outer)&&!rings.slice(1).some(h=>pointInMapRing(q,h))))
              furnish(id,p,'vine',frame.bearing);
          } else tree(id,p,'orchard','inferred');
        }
      } else if (type==='playground') {
        const p=frame.world(midA,midB);
        if (inside(p)) furnish(key+'/swing',p,'swing',frame.bearing);
      } else if (court) {
        const football=sport==='football', kind=football?'soccer_goal':'basket';
        const depth=football ? Math.max(1.1,1.9*court.scale) : FURNITURE_SIZE.basket[2];
        const frontOffset=football ? .45*depth : .4*depth - 1.575*court.scale;
        for (const [end,side] of [-1,1].entries()) {
          const baseline = court.centreA + side*court.layout.length*.5*court.scale;
          const id=key+'/'+end, bearing=yaw(frame.bearing+end*Math.PI);
          for(const shift of [0,.45,.85]){
            const spot=frame.world(baseline+side*(frontOffset-shift),court.centreB);
            if(inside(spot))furnish(id,spot,kind,bearing,undefined,depth,football?court.scale:undefined);
            if(ids.has(id))break;
          }
        }
      }
    }
  }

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
      if(street&&!manhattan)lamp(['lamp',buildingSeed(edge.key),canonicalSlot].join('/'),point,bearing,'inferred');
      else if(parkPath&&environment && environmentAt(environment,exact(point)).some(a=>a.use==='PARK')){
        const kind=canonicalSlot%3?'bench':'bin';
        furnish([kind,buildingSeed(edge.key),canonicalSlot].join('/'),point,kind,bearing);
      }
    }
  }

  if (areaFeatures?.length || covers.length || options.parcels?.length) {
    const houses = envelopes.filter(b => b.kind === 'residential' && b.floors <= 2
      && b.typology !== 'garage' && b.typology !== 'shed' && b.groundFloorUse!=='retail');
    const parcels=options.parcels??[];
    const houseParcels=new Map(parcels.length?houses.map(house=>
      [house,residentialParcelForFootprint(outlineInMap(house.outer),parcels)] as const):[]);
    if(parcels.length){
      const inhabited=new Set([...houseParcels.values()].filter((lot):lot is Parcel=>lot!==undefined));
      const padU=60/cellMx,padV=60/cellMz;
      for(const footprint of options.parcelFootprints??[]){
        if(footprint.kind!=='residential'||footprint.minHeightMeters!==undefined||footprint.groundFloorUse==='retail'||
          ![undefined,'house','terraced','unknown'].includes(footprint.typology)||(footprint.heightMeters??0)>11||
          !footprint.outer.some(([u,v])=>near(u)>=west-padU&&near(u)<=east+padU&&v>=north-padV&&v<=south+padV))continue;
        const parcel=residentialParcelForFootprint(footprint.outer.map(([u,v])=>[near(u),v]),parcels);
        if(parcel)inhabited.add(parcel);
      }
      const mappedBoundaries=furnishings.filter(item=>item.kind==='hedge'||item.kind==='fence'||item.kind==='wood_fence');
      const bounds=[west,north,east,south] as const;
      const roads=options.parcelRoadGraph??options.roadGraph;
      const frontages=parcelFrontages(inhabited,roads,bounds);
      const shared=sharedParcelEdges(parcels,bounds);
      const perimeters=roads?.edges.length?[...inhabited].flatMap(lot=>parcelPerimeter(lot,bounds)):[];
      const candidates=[
        ...frontages.map(edge=>({...edge,front:true})),
        ...shared.map(([a,b])=>({a,b,inward:0,mappedAccess:false,lot:undefined,front:false})),
        ...perimeters.filter(edge=>!frontages.some(front=>front.a===edge.a&&front.b===edge.b))
          .map(edge=>({...edge,mappedAccess:false,front:false})),
      ];
      const nearEdge=(point:MapPoint,a:MapPoint,b:MapPoint,margin:number)=>
        pointSegmentDistanceSquared(0,0,(a[0]-point[0])*cellMx,(a[1]-point[1])*cellMz,
          (b[0]-point[0])*cellMx,(b[1]-point[1])*cellMz)<margin**2;
      for(const {a,b,inward,mappedAccess,lot,front} of candidates){
        if(fencePanels>=MAX_PARCEL_FENCE_PANELS||furnishings.length>=STREET_DRESSING_LIMITS.furnishings)break;
        const [mx,mz]=metricAt([(a[0]+b[0])/2,(a[1]+b[1])/2]);
        const dx=(b[0]-a[0])*mx,dz=(b[1]-a[1])*mz,length=Math.hypot(dx,dz);
        if(length<.7)continue;
        const count=Math.ceil(length/(lot?2.45:2.1)),spacing=length/count,angle=Math.atan2(dx,dz);
        const key=buildingSeed([...(lot?[inward]:[]),...a,...b].map(value=>Math.round(value*2**38)).join('/'));
        const at=(t:number,inset=0):MapPoint=>[a[0]+(dx*t-dz*inset*inward/length)/mx,
          a[1]+(dz*t+dx*inset*inward/length)/mz];
        // A surface continuing from the boundary into the plot marks an untagged driveway.
        const probes=Math.min(count,128);
        let observedAccess=false;
        if(front&&options.observedSurfaceAt&&!mappedAccess)for(let i=0;i<probes;i++){
          const t=(i+.5)/probes;
          if(observedPaving(at(t,.2))&&observedPaving(at(t,1.6))){
            observedAccess=true;
            break;
          }
        }
        const inset=front ? .24 : lot ? .06 : 0;
        const [ax,az]=at(0,inset),[bx,bz]=at(1,inset);
        const [start,end]=parameterRange(ax,bx,west,east),[low,high]=parameterRange(az,bz,north,south);
        const from=Math.max(start,low),to=Math.min(end,high);
        const first=Math.max(0,Math.floor(from*count));
        const stop=Math.min(count-1,Math.floor(to*count));
        for(let i=first;i<=stop&&fencePanels<MAX_PARCEL_FENCE_PANELS&&furnishings.length<STREET_DRESSING_LIMITS.furnishings;i++){
          const t=(i+.5)/count;
          const point=at(t,inset);
          const radius=spacing*.51+.22;
          if(!owned(point))continue;
          if(front&&!mappedAccess&&!observedAccess&&Math.abs(t-.5)*length<1.9+spacing*.5)continue;
          const perimeterEdge=lot||perimeters.some(edge=>nearEdge(point,edge.a,edge.b,.08));
          if(perimeterEdge){
            if(lot&&!front&&shared.some(([a,b])=>nearEdge(point,a,b,.09)))continue;
            if(!lot&&frontages.some(front=>nearEdge(point,front.a,front.b,.08)))continue;
            if(lot&&!parcelContains(point,lot))continue;
            const attrs=coverAt(point);
            if(attrs.some(attr=>!['RESIDENTIAL','UNKNOWN'].includes(attr.use)||attr.wetland||attr.water!=='UNKNOWN'))continue;
          }else{
            const sides=[-1,1].map(sign=>{
              const side:MapPoint=[point[0]+sign*dz*.53/(mx*length),point[1]-sign*dx*.53/(mz*length)];
              const attrs=coverAt(side);
              const privateUse=attrs.some(attr=>attr.use==='RESIDENTIAL')||
                parcels.some(parcel=>inhabited.has(parcel)&&parcelContains(side,parcel));
              const dry=!paved(side)&&attrs.every(attr=>['RESIDENTIAL','UNKNOWN'].includes(attr.use)&&
                !attr.wetland&&attr.water==='UNKNOWN');
              const plantable=[LAND_SURFACE_IDS.GRASS,LAND_SURFACE_IDS.SCRUB].some(id=>id===materialAt(side));
              return {privateUse,compatible:dry&&(privateUse||plantable)};
            });
            if(!sides.every(side=>side.compatible)||!sides.some(side=>side.privateUse))continue;
          }
          const id=`parcel-fence/${key}/${i}`;
          if(ids.has(id))continue;
          const lengthMeters=spacing+.022,widthMeters=front ? .25 : .10;
          const ground=fenceGround(point,lengthMeters,widthMeters,angle,true);
          if(!ground||mappedBoundaries.some(boundary=>inReach(ground,boundary.position,radius+boundary.lengthMeters*.5)))continue;
          // A panel belongs to its midpoint, but its ends may straddle the
          // cell boundary. Sample only the portion of the terrain we own.
          const ends=[i/count,(i+1)/count].map(t=>sampleGround(at(Math.max(from,Math.min(to,t)),inset)));
          if(ends.some(end=>end&&Math.abs(ground[1]-end[1])>.28))continue;
          const kind=front?'garden_fence':key%3===0?'fence':'wood_fence';
          furnishings.push({id,position:ground,bearingRad:angle,kind,origin:'inferred',
            widthMeters,heightMeters:1.10,lengthMeters,parcelBoundary:true});
          ids.add(id);
          fencePanels++;
        }
      }
    }
    const candidates=treePlotCandidates(west,north,east,south);
    for (const { point, id, priority } of candidates.sort((a, b) => a.priority - b.priority)) {
      if (trees.length >= STREET_DRESSING_LIMITS.trees) break;
      const attrs = coverAt(point);
      if (attrs.some(a => a.water !== 'UNKNOWN' || a.wetland || a.cover === 'CROPS' || BLOCKED_USES.has(a.use))) continue;
      const regional = regionalAt(point);
      const types = regional.length ? regional : attrs.map(a => a.cover);
      const residential=attrs.some(a=>a.use==='RESIDENTIAL');
      const publicPark=attrs.some(a=>a.use==='PARK');
      if(types.includes('ROCK') && materialAt(point)===LAND_SURFACE_IDS.ROCK && priority<.17){
        furnish(id+'/rock',point,'boulder',priority*31);
      } else if (types.includes('WOOD') && priority<.08 && buildingSeed(id)%4===0) {
        furnish(id+'/stump',point,'stump',priority*65);
      } else if (types.includes('WOOD')) {
        // The density field spans cells, leaving light gaps between stands within the mapped wood.
        if (woodlandTreeAt(point,id,priority)) tree(id,point,woodlandSpecies(attrs,id),'inferred');
      } else if (types.includes('SCRUB') && priority < .54) tree(id, point, 'scrub', 'inferred');
      else if ((publicPark || types.includes('GRASS')&&(!residential||!parcels.length)) && priority < .19) {
        tree(id, point, 'street', 'inferred');
      } else if (houses.length && priority < .46 && residential
        && attrs.every(a => a.use === 'RESIDENTIAL' || a.use === 'UNKNOWN')
        && types.every(cover => cover === 'GRASS' || cover === 'UNKNOWN') && !paved(point)) {
        const ground = sampleGround(point);
        const candidateParcels=parcels.filter(parcel=>parcelContains(point,parcel));
        if (ground && candidateParcels.length<=1 && houses.some(house=>
          houseParcels.get(house)===candidateParcels[0]&&touchesRing(ground[0],ground[2],12,house.outer))) {
          tree(id, point, priority < .17 ? 'street' : 'scrub', 'inferred');
        }
      }
    }
  }
  // Groups are geographic. Check each shrub and fern against the owning cell, paths and holes.
  if (woodland.length || areaFeatures?.some(f => f.shape.attributes.cover === 'WOOD')) {
    for (let row=Math.floor(north*TREE_GRID);row<Math.ceil(south*TREE_GRID);row++) {
      for (let col=Math.floor(west*TREE_GRID);col<Math.ceil(east*TREE_GRID);col++) {
        const centre:MapPoint=[(col+.5)/TREE_GRID,(row+.5)/TREE_GRID];
        const depth=woodlandDepth(centre),stand=woodlandStand(centre);
        const cluster = `understory/${row}/${col}`;
        const brushChance=.28+.24*(1-depth)+.21*stand;
        if (trees.length < STREET_DRESSING_LIMITS.trees && random(buildingSeed(cluster + '/chance')) < brushChance) {
          const u = .28 + .44 * random(buildingSeed(cluster + '/u'));
          const v = .28 + .44 * random(buildingSeed(cluster + '/v'));
          const turn = random(buildingSeed(cluster + '/angle')) * 2 * Math.PI;
          for (let i = 0; i < 3; i++) {
            const phase = turn + i * 2 * Math.PI / 3;
            const point: MapPoint = [(col + u + Math.cos(phase) * .12) / TREE_GRID,
              (row + v + Math.sin(phase) * .12) / TREE_GRID];
            if (inWoodland(point)) tree(`${cluster}/${i}`, point, 'scrub', 'inferred', undefined, 1.2);
          }
        }
        const group='fern/'+row+'/'+col;
        const fernChance=.46+.23*depth+.18*stand;
        if (ferns.length>=STREET_DRESSING_LIMITS.ferns || random(buildingSeed(group+'/chance'))>fernChance) continue;
        const u=.26+.48*random(buildingSeed(group+'/u')), v=.26+.48*random(buildingSeed(group+'/v'));
        for (let i=0;i<4 && ferns.length<STREET_DRESSING_LIMITS.ferns;i++) {
          const id=group+'/'+i, phase=random(buildingSeed(id+'/angle'))*2*Math.PI;
          const reach=Math.sqrt(i/3)*.225;
          const point:MapPoint=[(col+u+Math.sin(phase)*reach)/TREE_GRID,(row+v+Math.cos(phase)*reach)/TREE_GRID];
          if (!inWoodland(point)) continue;
          const size=.51+.61*random(buildingSeed(id+'/size'));
          const ground=sampleGround(point);
          if (!ground || blocked(ground,size*.52) || trees.some(t=>inReach(ground,t.position,.46))) continue;
          ferns.push({id,origin:'inferred',position:ground,bearingRad:phase,radiusMeters:size*.52,heightMeters:size*.44});
        }
      }
    }
  }
  const nearbyControls=options.traffic?.filter(({locations})=>locations[0]&&owned([near(locations[0][0]),locations[0][1]]));
  if(nearbyControls?.length&&options.trafficRoads){
    const surface=options.trafficRoads;
    const carriageway=surfaceExclusion(terrain,surface,groundTrafficTriangles(surface));
    const other=exclusions.filter((_,i)=>options.exclusions?.[i]!==surface);
    for(const control of nearbyControls){
      for (const [u,v] of control.locations) {
        const point:MapPoint=[near(u),v];
        if(!acceptsDressing(point)||inWater(point))continue;
        const ground=sampleGround(point);
        if(!ground||carriageway(ground,.17)||other.some(exclude=>exclude(ground,.21))||
          envelopes.some(b=>buildingOccupies(ground,.46,b))||
          traffic.some(item=>inReach(ground,item.position,1.35))||
          lamps.some(item=>inReach(ground,item.position,.42))||
          trees.some(item=>inReach(ground,item.position,.48))||
          furnishings.some(item=>inReach(ground,item.position,Math.min(.85,item.widthMeters*.5+.20))))continue;
        traffic.push({id:control.id,model:control.model,position:ground,bearingRad:control.bearingRad,origin:'mapped'});
        break;
      }
      if(traffic.length>=TRAFFIC_FIXTURES.maxPerCell)break;
    }
  }
  if((manhattan||options.sidewalkAt) && options.trafficRoads){
    const road=options.trafficRoads;
    const waterSurfaces=(options.exclusions??[]).slice(1);
    const trafficOnly=surfaceExclusion(terrain,road,groundTrafficTriangles(road));
    const waterOnly=waterSurfaces.map(surface=>surfaceExclusion(terrain,surface));
    const dimensions=FURNITURE_SIZE;
    const points = [];
    const scenes:StreetFurnishing[] = [];
    const maxStreetObjects=16;
    const reach=options.surveyEdge?22:8;
    const scale=2**21;
    approaches??=doorApproaches();
    for (const edge of options.roadGraph?.edges??[]) {
      if(!['PRIMARY','SECONDARY','TERTIARY','STREET'].includes(edge.attributes.category)||
         edge.attributes.structure!=='ground'||edge.attributes.access==='restricted'||edge.attributes.sourceClass.endsWith('_link'))continue;
      const style=resolveRoadSurfaceStyle(edge.attributes);
      if(!style||style.material!=='asphalt')continue;
      const ax=near(value(edge.a.u)), az=value(edge.a.v), bx=near(value(edge.b.u),ax), bz=value(edge.b.v);
      const dx=(bx-ax)*cellMx, dz=(bz-az)*cellMz, length=Math.hypot(dx,dz);
      if(length<6 || Math.min(ax,bx)>east+reach/cellMx||Math.max(ax,bx)<west-reach/cellMx||
         Math.min(az,bz)>south+reach/cellMz||Math.max(az,bz)<north-reach/cellMz)continue;
      const horizontal=Math.abs(dx)>Math.abs(dz);
      const a=horizontal?ax:az,b=horizontal?bx:bz;
      const [low, high] = horizontal ? [west-reach/cellMx, east+reach/cellMx] : [north-reach/cellMz, south+reach/cellMz];
      const stop=Math.floor(Math.min(high,Math.max(a,b))*scale-.5);
      for(let slot=Math.ceil(Math.max(low,Math.min(a,b))*scale-.5);slot<=stop;slot++){
        const t=((slot+.5)/scale-a)/(b-a);
        if(t*length<3.6||(1-t)*length<3.6)continue;
        const x=ax+(bx-ax)*t,z=az+(bz-az)*t;
        const seed=buildingSeed(edge.key+'/'+slot);
        if(options.sidewalkAt&&options.surveyEdge){
          for(const direction of [-1,1]){
            const roll=buildingSeed('scene/'+edge.key+'/'+slot+'/'+direction);
            if((roll>>>11)%100>=68)continue;
            const ox=-dz/length*direction, oz=dx/length*direction;
            const pavement=options.surveyEdge([x,z],[ox,oz]);
            if(pavement===undefined||pavement>reach-1)continue;
            const at=(d:number,s:number):MapPoint=>[x+((pavement+d)*ox+oz*s)/cellMx,z+((pavement+d)*oz-ox*s)/cellMz];
            const map=at(.96,0);
            if(!acceptsDressing(map)||!options.sidewalkAt(map)||inWater(map))continue;
            const point=sampleGround(map);
            if(!point)continue;
            let nearest,best=13**2;
            for(const b of envelopes){
              if(b.minHeightMeters!==undefined)continue;
              for(let i=0;i<b.outer.length;i++){
                const a=b.outer[i]!,c=b.outer[(i+1)%b.outer.length]!;
                const gap=pointSegmentDistanceSquared(point[0],point[2],a[0],a[2],c[0],c[2]);
                if(gap<best){nearest=b;best=gap;}
              }
            }
            const kind=sidewalkScene(roll,nearest);
            const [heightMeters,widthMeters,lengthMeters]=dimensions[kind];
            const half=widthMeters*.5+.15,depth=lengthMeters*.5;
            // Keep a continuous pedestrian path behind the layout and keep
            // every corner in this cell, even at a junction or a curb cut.
            const fits=[-half,0,half].every(s=>[.94-depth,.98+depth,2.36+depth].every(d=>{
              const p=at(d,s);
              return owned(p)&&options.sidewalkAt!(p);
            }));
            if(!fits)continue;
            scenes.push({id:'sidewalk/'+roll+'/'+slot,kind,position:point,bearingRad:yaw(Math.atan2(ox,oz)),
              widthMeters,heightMeters,lengthMeters,origin:'inferred' as const});
          }
        }
        if(!manhattan)continue;
        const side=seed%2===0 ? -1 : 1;
        const ox=-dz/length*side, oz=dx/length*side;
        const edgeMeters=options.surveyEdge?.([x,z],[ox,oz]);
        if(edgeMeters!==undefined&&edgeMeters>reach-1)continue;
        const distance=(edgeMeters??style.widthMeters*.5)+.80;
        const map:MapPoint=[x+ox*distance/cellMx,z+oz*distance/cellMz];
        if(!acceptsDressing(map)||inWater(map))continue;
        const centerPoint=sampleGround(map);
        if(!centerPoint)continue;
        points.push({id:'nyc/'+seed+'/'+slot,map,center:centerPoint,seed,bearing:yaw(Math.atan2(-ox,-oz))});
      }
    }
    if(options.streetStairs&&options.sidewalkAt){
      const {heads,curbs}=options.streetStairs;
      for(const head of heads.slice(0,8)){
        if(!acceptsDressing(head))continue;
        const fit=stairLanding(head,curbs,cellMx,cellMz,p=>owned(p)&&options.sidewalkAt!(p)&&!inWater(p));
        if(!fit)continue;
        const position=sampleGround(fit.map);
        if(!position)continue;
        const kind='street-subway';
        const [heightMeters,widthMeters,lengthMeters]=dimensions[kind];
        const id='stairs/'+Math.round(head[0]*2**31)+'/'+Math.round(head[1]*2**31);
        scenes.push({id,position,bearingRad:fit.bearingRad,kind,heightMeters,widthMeters,lengthMeters,origin:'mapped'});
      }
    }
    const reserved=scenes.filter(scene=>scene.origin==='mapped');
    points.sort((a,b)=>a.seed-b.seed);
    let furnished=0;
    for(const {id,map,center,seed,bearing} of points){
      if(furnished>=maxStreetObjects)break;
      if(reserved.some(s=>inReach(center,s.position,2.8)))continue;
      const kind=MANHATTAN_FIXTURES[seed%MANHATTAN_FIXTURES.length]!;
      const [heightMeters,widthMeters,lengthMeters]=dimensions[kind];
      const radius=kind==='ny-wayfinding'?.22:Math.min(.62,Math.hypot(widthMeters,lengthMeters)*.5);
      if(trafficOnly(center,radius)||waterOnly.some(exclude=>exclude(center,radius))||
          envelopes.some(building=>buildingOccupies(center,radius+.12,building))||
          approaches.some(([ax,az,bx,bz])=>pointSegmentDistanceSquared(center[0],center[2],ax,az,bx,bz)<(radius+.85)**2)||
          trees.some(item=>inReach(center,item.position,1.45))||
          traffic.some(item=>inReach(center,item.position,1.45))||
          lamps.some(item=>inReach(center,item.position,1.6))||
          furnishings.some(item=>inReach(center,item.position,1.45))||ids.has(id))continue;
      if(furnished%3===0&&lamps.length<16){
        const before=lamps.length;
        lamp(id,map,bearing,'inferred',center);
        if(lamps.length!==before){furnished++;continue;}
      }
      if(furnishings.length>=STREET_DRESSING_LIMITS.furnishings)break;
      furnishings.push({id,kind,position:center,bearingRad:bearing,widthMeters,heightMeters,lengthMeters,origin:'inferred'});
      ids.add(id);
      furnished++;
    }
    let count=0;
    for(const scene of scenes.sort((a,b)=>a.origin!==b.origin?(a.origin==='mapped'?-1:1):a.id<b.id?-1:a.id>b.id?1:0)){
      if(count>=8||furnishings.length>=STREET_DRESSING_LIMITS.furnishings)break;
      const {id,position:p,widthMeters,lengthMeters}=scene;
      const radius=Math.hypot(widthMeters,lengthMeters)/2;
      if(ids.has(id)||trafficOnly(p,lengthMeters/2)||waterOnly.some(exclude=>exclude(p,radius))||
        envelopes.some(b=>buildingOccupies(p,radius+.18,b))||
        approaches.some(([ax,az,bx,bz])=>pointSegmentDistanceSquared(p[0],p[2],ax,az,bx,bz)<(radius+1)**2)||
        trees.some(t=>inReach(p,t.position,radius+1.15))||traffic.some(t=>inReach(p,t.position,radius+1))||
        lamps.some(t=>inReach(p,t.position,radius+.69))||
        furnishings.some(f=>inReach(p,f.position,radius+Math.hypot(f.widthMeters,f.lengthMeters)*.5+.55)))continue;
      furnishings.push(scene);
      ids.add(id);
      count++;
    }
  }

  validateStreetDressingPacket(packet, terrain);
  return packet;
}
