import { EIFFEL_FIRST_DECK, EIFFEL_FOOTING, LANDMARKS, MAKKAH_CLOCK_TOWERS, MAKKAH_HARAM, nearMakkah, siteLocal } from '../landmarks/catalog.js';
import { geodeticToEcef } from '../../geo/ecef.js';
import { geodeticRadians } from '../../geo/geodetic.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { ecefToThreeLocal } from '../../geo/three-frame.js';
import { meters } from '../../geo/units.js';
import { inManhattan } from '../dressing/manhattan.js';
import { fraction, pointKey, value } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import type { RoadCategory, RoadGraph } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import { inRing } from '../hydro/conditioned-elevation.js';
import type { HydroFootprint } from '../hydro/conditioned-elevation.js';
import type { TerrainHeightSource } from '../terrain/elevation-source.js';
import { sampleTerrainPoint, terrainSegmentParameters } from '../terrain/surface-query.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import type { PlazaNeighbour } from '../environment/street-frontages.js';
import { LAND_SURFACE_IDS } from '../environment/land-cover.js';
import { entranceWall } from './mapped-entrances.js';
import { buildingAccessPaths, isDriveway } from './access-paths.js';
import type { AccessPath } from './access-paths.js';
import { balconyClearance, canPlanBalconies } from './balcony-frontage.js';
import { BUILDING_LIMITS as L, BUILDING_PACKET_HEADER_BYTES, BUILDING_VERSION, HIGH_RISE_MIN_HEIGHT_METERS,
  buildingBytes, buildingSeed, profiledRoofStyles } from './model.js';
import type { BuildingFootprint, BuildingNeighborhood, BuildingPacket, BuildingPoint, BuildingProfile, BuildingRoofMaterial,
  BuildingTypology, BuildingUse, BuildingVertex, BuildingWallMaterial, GeneratedBuilding, GroundFloorUse, PublicEntranceObservation, RoofStyle, StationEntrance,
  StorefrontLocale } from './model.js';
import { canFitRoofPlanes, compactRoofAxis, fitSurveyRoof, pitchedRoofFrame, roofDownhill, surveyedStoreyStep, surveyRoofHeightAt } from './roof.js';
import { fitSurveyChurch } from './church-roof.js';
import { fitSurveyStoreyFromWings, fitSurveyWings } from './roof-wings.js';
import { entryCharacter, entryFlight } from './entry-stairs.js';
import { planPublicEntrances } from './public-entrances.js';
import { parcelContains, parcelContainsSegment, parcelIntersectsSegment, residentialParcelForFootprint } from '../environment/parcel.js';
import { ENTRY_RISER_METERS, facadeLevels, FINISHED_FLOOR_OFFSET, minimumFacadeHeight, PUBLIC_USES } from './storeys.js';

export { syntheticBuildingFootprints } from './synthetic.js';
export { buildingPacketBytes, validateBuildingPacket } from './model.js';

const storefrontLanguage:Readonly<Record<string,StorefrontLocale>> = {
  FR:'fr', 'CA-QC':'fr', GB:'en', US:'en', IE:'en', AU:'en', NZ:'en',
  ES:'es', AR:'es', CL:'es', MX:'es', CO:'es', PE:'es', UY:'es',
  MA:'ar', DZ:'ar', TN:'ar', SA:'ar', EG:'ar', AE:'ar',
  JP:'ja', PT:'pt', BR:'pt',
};

type PedestrianArea = readonly (readonly BuildingPoint[])[];
type PedestrianAreaQuery = (point:BuildingPoint)=>boolean;
type WallSample = (fraction:number,depth:number)=>BuildingPoint;

interface BuildingContext {
  readonly pedestrianAreas?: readonly PedestrianArea[];
  readonly pedestrianPlanting?: readonly PedestrianArea[];
  readonly mappedPlazas?: readonly PedestrianArea[];
  readonly plazaNeighbours?: readonly PlazaNeighbour[];
  readonly approachNeighbours?: readonly PlazaNeighbour[];
  readonly allowMappedEntrances?: boolean;
  readonly roadGraph?: RoadGraph;
  readonly accessRoadGraph?: RoadGraph;
  readonly parcels?: readonly PedestrianArea[];
  readonly observedSurfaceAt?: (u:number,v:number)=>number;
  readonly accessBarriers?: readonly (readonly BuildingPoint[])[];
  /** Scene sectors use the same housing planner without interactive cell limits. */
  readonly housePreview?: boolean;
  readonly waterFootprints?: readonly HydroFootprint[];
  /** Finished hall level in the same datum as the terrain source. */
  readonly stationFloorMeters?: number;
}
interface RoadLine {
  readonly a: BuildingPoint;
  readonly b: BuildingPoint;
  readonly vehicleRoute: boolean;
  readonly halfWidth: number;
  readonly frontage: boolean;
  readonly street: boolean;
  readonly service: boolean;
  readonly shopLane: boolean;
  readonly walkway: boolean;
  readonly crossing: string | undefined;
  readonly approachEnds: readonly BuildingPoint[];
  readonly drivewayEnds: readonly BuildingPoint[];
  readonly accessPath: (end:BuildingPoint, mode:'vehicle'|'foot')=>AccessPath|undefined;
}
interface Bounds {
  readonly west: number;
  readonly east: number;
  readonly north: number;
  readonly south: number;
}

// Finished floor, 2.40 m of headroom and the minimum ceiling slab.
const MIN_OCCUPIED_EAVE_METERS = 2.46;

const palette = {
  loire: { walls:[0xe2d5bd,0xe9dcc8,0xd5c0a4,0xd9c6ac], roofs:[0x535663,0x60606a,0x9a6051], trim:0xefe5d5 },
  maghreb: { walls:[0xf0e7d4,0xf1eadf,0xe2cead,0xe6c8ac], roofs:[0xd5c2ac,0xcfb081,0xba977f], trim:0xe5ece7 },
  japanese: { walls:[0xe3decb,0xd3cbc0,0xc4c7be,0xb7987a], roofs:[0x484e58,0x62686a,0x545e66], trim:0x5c5146 },
  alpine: { walls:[0xceaa84,0xe6dac8,0xdcc7a9], roofs:[0x626775,0x89675b,0x605e65], trim:0x876b53 },
  masonry: { walls: [0xc6ac86, 0xd3bf9f, 0xb3a193, 0xc79a7d, 0xe2cfac], roofs: [0x434651, 0x67645d, 0x925b4d], trim: 0xefe3cf },
  coastal: { walls: [0xe9d9bd, 0xd6bea3, 0xe2bea7, 0xf1e0c6, 0xc48f76], roofs: [0xab745a, 0xa99177, 0xb08672], trim: 0xf3e6d0 },
  temperate: { walls: [0xb28e77, 0xd4c6aa, 0xaba89a, 0xd8ae87, 0xc29576], roofs: [0x655556, 0x74747b, 0x895749], trim: 0xe5dfce },
  modern: { walls: [0xb0a9a0, 0xb7bcb8, 0xcccbc3, 0x8e9a9e], roofs: [0x70706c, 0x797c7b, 0x626669], trim: 0xcac9c0 },
  makkah: { walls: [0xd9c9ae,0xb6a18b,0xe7dac4,0xc6ad8d,0xaaa697], roofs: [0xada28f,0xcdbfa6,0x918576], trim: 0xe9d8bd },
} as const;
const wallsByMaterial: Readonly<Partial<Record<BuildingWallMaterial, readonly number[]>>> = {
  brick: [0x9e6653, 0xbc8367, 0xa87c6b, 0xc29679], concrete: [0xb8b4a7, 0xaaa9a1, 0xc8c3b8],
  wood: [0x816650, 0xab825d, 0x796b5c], metal: [0xaba9a1, 0x8d999a, 0xb3b8b1], glass: [0x849799, 0x71858d, 0x8d969c],
};
const californiaShopBrick = [0xd8bc8e,0xc0a480,0xaf7860,0xc6ad8d] as const;
const roofsByMaterial: Readonly<Partial<Record<BuildingRoofMaterial, readonly number[]>>> = {
  tile: [0x985e4b, 0x825443, 0xad7056], slate: [0x4d5058, 0x555363, 0x565b61],
  metal: [0x707981, 0x7a8388, 0x687578], concrete: [0x85837a, 0x787b75],
};
const neighborhoodWallColors = {
  compact:[0xd6c6b5,0xc3aa98,0xb49682,0xd7d0bc,0xc5c0b3],
  residential:[0xe6dcc4,0xded2ba,0xe2ddd1,0xd4c7b5,0xd8d1b3],
  industrial:[0xb6b8af,0x89979b,0xa18b82,0x9ca5a3,0xc5c4ba],
  commercial:[0xd3c5b4,0xadada5,0x8b9b9c,0xc0ad9e,0xd4d3c7],
} as const;
const wrap = (value: number): number => ((value % 1) + 1) % 1;
const unwrap = (value: number, near: number): number => value + Math.round(near - value);

function mixColor(a: number,b: number,t: number): number {
  const channel=(shift: number)=>Math.round(((a>>>shift)&255)*(1-t)+((b>>>shift)&255)*t);
  return (channel(16)<<16)|(channel(8)<<8)|channel(0);
}

function blockColor(owner: BuildingPoint, neighborhood: BuildingNeighborhood, seed: number, base: number): number {
  const n=2**18, u=wrap(owner[0])*n,v=owner[1]*n, x=Math.floor(u),y=Math.floor(v);
  const curve=(a: number)=>a*a*(3-2*a);
  const east=curve(u-x),south=curve(v-y),colors=neighborhoodWallColors[neighborhood];
  const at=(i: number,j: number)=>colors[buildingSeed(`${neighborhood}/${i%n}/${j}`)%colors.length]!;
  const tone=mixColor(mixColor(at(x,y),at(x+1,y),east),mixColor(at(x,y+1),at(x+1,y+1),east),south);
  return mixColor(base,mixColor(tone,colors[seed%colors.length]!,.18),neighborhood==='industrial'?.7:.55);
}
const vehicleRoutes = new Set<RoadCategory>(['MOTORWAY','TRUNK','PRIMARY','SECONDARY','TERTIARY','STREET','SERVICE','TRACK']);
const UV_DENOMINATOR = 2 ** 49;
const FOUNDATION_GAP_METERS = .08;
const FOUNDATION_SAMPLE_SPACING_METERS = 2.5;
const MAX_FOUNDATION_SAMPLES_PER_EDGE = 80;
const RESIDENTIAL_CLEARANCE_METERS = 3.2;
const terrainPoint = ([u, v]: BuildingPoint) => ({
  u: fraction(Math.round(u*UV_DENOMINATOR), UV_DENOMINATOR),
  v: fraction(Math.round(v*UV_DENOMINATOR), UV_DENOMINATOR),
});

function bounds(points: readonly BuildingPoint[], near?: number): Bounds {
  let west=Infinity, east=-Infinity, north=Infinity, south=-Infinity;
  for (const [u,v] of points) {
    const x=near===undefined ? u : unwrap(u,near);
    west=Math.min(west,x); east=Math.max(east,x); north=Math.min(north,v); south=Math.max(south,v);
  }
  return {west,east,north,south};
}

function centre(b: Bounds): BuildingPoint {
  return [(b.west + b.east) / 2, (b.north + b.south) / 2];
}

function overlaps(a: Bounds,b: Bounds): boolean {
  return a.west <= b.east && b.west <= a.east && a.north <= b.south && b.north <= a.south;
}

export function pedestrianAreaQuery(areas:readonly PedestrianArea[], near:number, scope?:Bounds):PedestrianAreaQuery|undefined {
  const polygons:{outer:readonly BuildingPoint[]; holes:readonly (readonly BuildingPoint[])[]; shift:number; box:Bounds}[]=[];
  for(const [outer,...holes] of areas){
    if(!outer?.length)continue;
    const shift=Math.round(near-outer[0]![0]);
    const raw=bounds(outer);
    const box={west:raw.west+shift,east:raw.east+shift,north:raw.north,south:raw.south};
    if(scope&&!overlaps(box,scope))continue;
    polygons.push({outer,holes,shift,box});
  }
  if(!polygons.length)return undefined;
  return ([u,v])=>polygons.some(({outer,holes,shift,box})=>{
    if(u<box.west||u>box.east||v<box.north||v>box.south)return false;
    const point:BuildingPoint=[u-shift,v];
    return inRing(point,outer)&&!holes.some(hole=>inRing(point,hole));
  });
}

export function pedestrianFrontageScore(contains:PedestrianAreaQuery|undefined,
  sample:WallSample, clearCentre=false):number|undefined {
  if(!contains)return undefined;
  for(const depth of [.8,3,7]){
    const middle=contains(sample(.5,depth));
    if(clearCentre&&!middle)continue;
    const hits=Number(middle)+Number(contains(sample(.2,depth)))+Number(contains(sample(.8,depth)));
    if(hits>=2)return depth-3+(3-hits);
  }
  return undefined;
}

export function plazaFrontageBuilding({kind,typology,groundFloorUse}:Pick<GeneratedBuilding,'kind'|'typology'|'groundFloorUse'>):boolean {
  // Mixed-use footprints can contain dwellings above an actual shop.
  return groundFloorUse==='retail'||PUBLIC_USES.has(groundFloorUse??'unknown')&&
    kind!=='residential'&&!['house','terraced','apartment'].includes(typology??'unknown');
}

function localGround(point: BuildingPoint, terrain: TerrainCellPacket, elevation?: TerrainHeightSource, useSource=false): BuildingVertex {
  const n=2 ** terrain.id.level;
  const u=Math.max(terrain.id.x/n,Math.min((terrain.id.x+1)/n,point[0]));
  const v=Math.max(terrain.id.y/n,Math.min((terrain.id.y+1)/n,point[1]));
  const inside=u===point[0] && v===point[1];
  if ((!inside||useSource) && elevation) {
    const p=unprojectMercator({u:point[0],v:point[1]});
    const geodetic=geodeticRadians(p.longitudeRad,p.latitudeRad,meters(0));
    try {
      const height=elevation.heightAt(geodetic);
      return ecefToThreeLocal(geodeticToEcef(geodeticRadians(p.longitudeRad,p.latitudeRad,height)),terrain.anchor);
    } catch (error) {
      if (!(error instanceof RangeError) || !error.message.startsWith('Missing raster coverage')) throw error;
    }
  }
  // The raw preview can only sample the resident cell. Extend its edge
  // height to the rest of the footprint until a regional sampler is supplied.
  const ground=sampleTerrainPoint(terrainPoint([u,v]),terrain);
  if (inside) return ground;
  const p=unprojectMercator({u:point[0],v:point[1]});
  const reference=geodeticRadians(p.longitudeRad,p.latitudeRad,terrain.anchor.geodetic.ellipsoidHeightMeters);
  const [x,,z]=ecefToThreeLocal(geodeticToEcef(reference),terrain.anchor);
  return [x,ground[1],z];
}

/** Use the same sampled parent perimeter for the pieces of a stacked building. */
export function buildingGradeSampler(sample: (point: BuildingPoint) => number) {
  const grades=new Map<readonly BuildingPoint[],number>();
  return (footprint: BuildingFootprint, fallback: number): number => {
    const outline=footprint.gradeOutline;
    if (!outline?.length) return fallback;
    if (!grades.has(outline)) {
      try { grades.set(outline,Math.max(...outline.map(sample))); }
      catch { grades.set(outline,NaN); }
    }
    const grade=grades.get(outline)!;
    return Number.isFinite(grade) ? grade : fallback;
  };
}

function foundationFloors(rings: readonly (readonly BuildingPoint[])[], local: readonly (readonly BuildingVertex[])[],
  terrain: TerrainCellPacket, elevation: TerrainHeightSource | undefined): (number | null)[][] {
  const size = 2 ** terrain.id.level;
  const ranges = [[terrain.id.x/size,(terrain.id.x+1)/size],[terrain.id.y/size,(terrain.id.y+1)/size]] as const;
  return rings.map((ring, index) => ring.map((a, edge) => {
    const next = (edge+1)%ring.length, b = ring[next]!;
    const start = local[index]![edge]!, end = local[index]![next]!;
    const distance = Math.hypot(end[0]-start[0], end[2]-start[2]);
    const pointAt = (t: number): BuildingPoint => [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
    let first = 0, last = 1;
    for (const axis of [0,1] as const) {
      const [min,max] = ranges[axis], delta = b[axis]-a[axis];
      if (delta === 0) {
        if (a[axis]<min || a[axis]>max) last = -1;
        continue;
      }
      const near = (min-a[axis])/delta, far = (max-a[axis])/delta;
      first = Math.max(first,Math.min(near,far));
      last = Math.min(last,Math.max(near,far));
    }
    // The resident grid (including clamped samples without an elevation
    // source) cannot fall below its minimum vertex height.
    if ((first===0&&last===1 || !elevation) &&
        Math.max(start[1],end[1])-terrain.bounds.min[1]<=FOUNDATION_GAP_METERS) return null;
    // Exact crossings of the local triangle edges catch dips even between
    // the regular samples used for ground outside the resident cell.
    const parameters = first<last ? terrainSegmentParameters(terrainPoint(pointAt(first)),terrainPoint(pointAt(last)),terrain)
      .map(t=>first+(last-first)*value(t)) : [];
    const intervals = Math.min(MAX_FOUNDATION_SAMPLES_PER_EDGE, Math.max(2, Math.ceil(distance/FOUNDATION_SAMPLE_SPACING_METERS)));
    for (let i=1;i<intervals;i++) {
      const t = i/intervals;
      if (t<first || t>last) parameters.push(t);
    }
    let bottom = Math.min(start[1],end[1]), depression = false;
    for (const t of parameters) {
      if (t<=0 || t>=1) continue;
      const y = localGround(pointAt(t),terrain,elevation)[1];
      bottom = Math.min(bottom,y);
      if (y < start[1]+(end[1]-start[1])*t-FOUNDATION_GAP_METERS) depression = true;
    }
    return depression ? bottom : null;
  }));
}

function crosses(a: BuildingPoint,b: BuildingPoint,c: BuildingPoint,d: BuildingPoint): boolean {
  const turn=(a:BuildingPoint,b:BuildingPoint,c:BuildingPoint): number =>
    (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const ca=turn(a,b,c),da=turn(a,b,d),ac=turn(c,d,a),bc=turn(c,d,b);
  return (ca<=0&&da>=0||ca>=0&&da<=0)&&(ac<=0&&bc>=0||ac>=0&&bc<=0)&&overlaps(bounds([a,b]),bounds([c,d]));
}

function containsBuildingPoint(point: BuildingPoint, outer: readonly BuildingPoint[], holes: BuildingFootprint['holes']): boolean {
  return inRing(point,outer) && !holes.some(hole=>inRing(point,hole));
}

function meetsLandmark(outer: readonly BuildingPoint[], holes: BuildingFootprint['holes'], box: Bounds,
  perimeter: readonly BuildingPoint[], siteBounds: Bounds): boolean {
  return overlaps(box,siteBounds) && (perimeter.some(point=>containsBuildingPoint(point,outer,holes)) ||
    [outer,...holes].some(ring=>ring.some((a,i)=>inRing(a,perimeter)||
      perimeter.some((c,j)=>crosses(a,ring[(i+1)%ring.length]!,c,perimeter[(j+1)%perimeter.length]!)))));
}

function meetsRectangle(outer: readonly BuildingPoint[], holes: BuildingFootprint['holes'], box: Bounds,
  west: number,north: number,east: number,south: number):boolean {
  return meetsLandmark(outer,holes,box,[[west,north],[east,north],[east,south],[west,south]],{west,north,east,south});
}

const haramBounds=bounds(MAKKAH_HARAM.outline);

function landmarkConflict(footprint: BuildingFootprint, outer: readonly BuildingPoint[], holes: BuildingFootprint['holes'],
  box: Bounds, owner: BuildingPoint): boolean {
  for (const site of LANDMARKS) {
    if (Math.abs(owner[0]-site.u)>.000012 || Math.abs(owner[1]-site.v)>.000012) continue;
    if(site.form==='haram'||site.form==='clock-complex'){
      const localOuter=outer.map(([u,v])=>siteLocal(site,u,v));
      const localHoles=holes.map(ring=>ring.map(([u,v])=>siteLocal(site,u,v)));
      const localBox=bounds(localOuter);
      if(site.form==='haram'){
        if(meetsLandmark(localOuter,localHoles,localBox,MAKKAH_HARAM.outline,haramBounds)||
          meetsRectangle(localOuter,localHoles,localBox,...MAKKAH_HARAM.apron))return true;
      }else if(MAKKAH_CLOCK_TOWERS.some(({x,z,width,depth})=>meetsRectangle(localOuter,localHoles,localBox,
        x-width/2,z-depth/2,x+width/2,z+depth/2)))return true;
      continue;
    }
    const [mx,mz]=metricAt(owner);
    const span=Math.max((box.east-box.west)*mx,(box.south-box.north)*mz);
    if (site.form==='tower') {
      const localOuter=outer.map(([u,v])=>siteLocal(site,u,v));
      const localHoles=holes.map(ring=>ring.map(([u,v])=>siteLocal(site,u,v)));
      const localBox=bounds(localOuter);
      // A single large shell around the centre is the mapped tower outline.
      if (span>64 && containsBuildingPoint([0,0],localOuter,localHoles)) return true;
      const {offset,halfSpan}=EIFFEL_FOOTING;
      for (const x of [-offset,offset]) for (const z of [-offset,offset]) {
        if (meetsRectangle(localOuter,localHoles,localBox,x-halfSpan,z-halfSpan,x+halfSpan,z+halfSpan)) return true;
      }
      // The forecourt stays open to ground-level features under the first deck.
      const height=footprint.heightMeters ?? (footprint.levels ?? 0)*3.05;
      const deck=EIFFEL_FIRST_DECK.halfSpan;
      if (height>=EIFFEL_FIRST_DECK.height && meetsRectangle(localOuter,localHoles,localBox,-deck,-deck,deck,deck)) return true;
    } else {
      const [x,z]=siteLocal(site,...owner), w=site.width/2, d=site.depth/2;
      if (site.form==='pyramid' ? Math.abs(x)<w*.92 && Math.abs(z)<d*.92 && span>24 : (x/w)**2+(z/d)**2<1.02 && span>35) return true;
    }
  }
  return false;
}

/** The same surveyed landmark owns its footprint in the close and distant views. */
export function previewBuildingAllowed(footprint: BuildingFootprint, outer: readonly BuildingPoint[],
  holes: BuildingFootprint['holes'], waterFootprints: readonly HydroFootprint[] = []): boolean {
  const box = bounds(outer);
  return !landmarkConflict(footprint, outer, holes, box, centre(box)) &&
    (footprint.minHeightMeters!==undefined || !wet(outer, box, waterFootprints));
}

function wet(outer: readonly BuildingPoint[], box: Bounds, footprints: readonly HydroFootprint[]): boolean {
  const cx=centre(box)[0];
  for (const footprint of footprints) {
    const shift=Math.round(cx-(footprint.core[0]+footprint.core[2])/2);
    const core={west:footprint.core[0]+shift,north:footprint.core[1],east:footprint.core[2]+shift,south:footprint.core[3]};
    if (!overlaps(box,core) || !footprint.rings[0]) continue;
    const rings=footprint.rings.map(r=>r.map(([u,v]): BuildingPoint=>[u+shift,v]));
    const shore=rings[0]!;
    if (!overlaps(box,bounds(shore))) continue;
    if (outer.some(p=>inRing(p,shore)&&!rings.slice(1).some(r=>inRing(p,r)))) return true;
    if (shore.some(p=>inRing(p,outer))) return true;
    for (let i=0;i<outer.length;i++) for (const ring of rings) {
      for (let j=0;j<ring.length;j++) {
        if (crosses(outer[i]!,outer[(i+1)%outer.length]!,ring[j]!,ring[(j+1)%ring.length]!)) return true;
      }
    }
  }
  return false;
}

function roadContext(graph: RoadGraph | undefined, terrain: TerrainCellPacket, routesGraph=graph): readonly RoadLine[] {
  if (!graph) return [];
  const n=2 ** terrain.id.level, x=terrain.id.x/n, y=terrain.id.y/n, midpoint=x+.5/n;
  const m=metricAt([midpoint,y+.5/n]), dx=110/m[0], dy=110/m[1];
  const box={west:x-dx,east:x+1/n+dx,north:y-dy,south:y+1/n+dy};
  const roads: RoadLine[]=[];
  let resolvePath:ReturnType<typeof buildingAccessPaths>|undefined;
  const crossings=new Map<string,readonly [string,string]>(), crossNodes=new Map<string,string[]>();
  for(const {key,a,b,attributes} of graph.edges){
    if(attributes.structure!=='ground'||attributes.access==='restricted'||
      attributes.pedestrianRole!=='crossing'&&attributes.sourceType!=='crossing')continue;
    const ends=[`${attributes.layer??0}:${pointKey(a)}`,`${attributes.layer??0}:${pointKey(b)}`] as const;
    crossings.set(key,ends);
    for(const node of ends){
      const links=crossNodes.get(node);
      if(links)links.push(key);
      else crossNodes.set(node,[key]);
    }
  }
  const pathEnds=new Map<string,Set<string>>();
  for (const node of graph.nodes) {
    if (node.edges.length!==1 || node.sourceBoundary) continue;
    const key=node.edges[0]!;
    const ends=pathEnds.get(key) ?? new Set<string>();
    ends.add(pointKey(node.point)); pathEnds.set(key,ends);
  }
  const crossIds=new Map<string,string>(), visitedCrossNodes=new Set<string>();
  for(const key of crossings.keys()){
    if(crossIds.has(key))continue;
    const pending=[key];
    while(pending.length){
      const current=pending.pop()!;
      if(crossIds.has(current))continue;
      crossIds.set(current,key);
      for(const node of crossings.get(current)!)if(!visitedCrossNodes.has(node)){
        visitedCrossNodes.add(node);
        pending.push(...crossNodes.get(node)!);
      }
    }
  }
  for (const edge of graph.edges) {
    const style=resolveRoadSurfaceStyle(edge.attributes);
    if (!style) continue;
    const a: BuildingPoint=[unwrap(value(edge.a.u),midpoint),value(edge.a.v)];
    const b: BuildingPoint=[unwrap(value(edge.b.u),a[0]),value(edge.b.v)];
    if (!overlaps(box,bounds([a,b]))) continue;
    const {category,access,structure,pedestrianRole,sourceClass,sourceType,surface}=edge.attributes;
    const frontage=structure==='ground' && access!=='restricted' && !sourceClass.endsWith('_link') &&
      !['MOTORWAY','TRUNK','RAILWAY','CONSTRUCTION','UNKNOWN'].includes(category);
    const street=['PRIMARY','SECONDARY','TERTIARY','STREET','PEDESTRIAN'].includes(category) || pedestrianRole==='sidewalk';
    const approachEnds: BuildingPoint[]=[];
    const ends=pathEnds.get(edge.key);
    const drivewayEnds: BuildingPoint[]=[];
    if (frontage && ends && ['FOOTWAY','PEDESTRIAN','STEPS','TRAIL'].includes(category) && !pedestrianRole) {
      if (ends.has(pointKey(edge.a))) approachEnds.push(a);
      if (ends.has(pointKey(edge.b))) approachEnds.push(b);
    }
    if(frontage&&ends&&isDriveway(edge)){
      if(ends.has(pointKey(edge.a)))drivewayEnds.push(a);
      if(ends.has(pointKey(edge.b)))drivewayEnds.push(b);
    }
    roads.push({a,b,vehicleRoute:vehicleRoutes.has(category),halfWidth:style.widthMeters*.5,
      frontage,street,service:category==='SERVICE'||category==='TRACK',approachEnds,
      shopLane:category==='SERVICE'&&sourceType==='service'&&surface!=='unpaved',
      walkway:category==='FOOTWAY'&&!pedestrianRole,crossing:crossIds.get(edge.key),
      drivewayEnds,accessPath:(end,mode)=>{
        resolvePath??=buildingAccessPaths(routesGraph??graph);
        return resolvePath(edge,end===a?edge.a:edge.b,mode);
      }});
  }
  return roads;
}

function skin(footprint: BuildingFootprint, owner: BuildingPoint, seed: number): BuildingProfile {
  if(nearMakkah(...owner,1450)&&footprint.kind!=='industrial')return 'makkah';
  if (footprint.kind==='industrial'||footprint.typology==='office'||footprint.typology==='garage'||footprint.venue==='hospital') return 'modern';
  const country=footprint.countryCode ?? footprint.regionCode?.split('-')[0];
  if (country==='JP') return 'japanese';
  if (country==='MA' || country==='DZ' || country==='TN') return 'maghreb';
  if (footprint.regionCode==='FR-CVL') return 'loire';
  if ((footprint.regionCode==='FR-ARA' || country==='CH') && owner[0]>.515 && owner[0]<.531
      && owner[1]>.353 && owner[1]<.365) return 'alpine';
  const latitude=Math.abs(unprojectMercator({u:owner[0],v:owner[1]}).latitudeRad) * 180 / Math.PI;
  if (latitude<40) return 'coastal';
  if (latitude>=53) return 'temperate';
  return footprint.kind==='commercial'&&seed%6===0 ? 'modern' : 'masonry';
}

function groundUse(footprint: BuildingFootprint, use: BuildingUse, typology: BuildingTypology): GroundFloorUse {
  if (footprint.groundFloorUse !== undefined) return footprint.groundFloorUse;
  if (use === 'residential') return 'residential';
  if (typology === 'garage' || use === 'utility') return 'service';
  if (use === 'industrial' || use === 'agricultural') return 'loading';
  if (use === 'commercial') {
    if (typology === 'office') return 'office';
    if (typology === 'hotel') return 'lobby';
    return typology === 'shop' || footprint.use === undefined ? 'retail' : 'lobby';
  }
  return use === 'unknown' || use === 'mixed' ? 'unknown' : 'public';
}

function floorCount(footprint: BuildingFootprint, seed: number): number {
  if (footprint.levels !== null) return footprint.levels;
  // A tall shed, hall or church usually has one open volume.
  if (['warehouse','farm-building','recreation-hall','place-of-worship','garage','shed'].includes(footprint.typology??'')) return 1;
  const domestic = footprint.typology === 'house' || footprint.typology === 'terraced';
  if (footprint.heightMeters === null) return domestic ? 1 + seed % 2 : 1 + seed % 3;
  const envelope=footprint.heightMeters-(footprint.minHeightMeters??0);
  return Math.max(1,Math.min(domestic ? 3 : L.maxStoreys,Math.round(envelope / 3.2)));
}

function slenderShaft(outline: readonly BuildingVertex[], shortSpan: number, height: number) {
  if (shortSpan>12 || height<36) return false;
  const x=outline.map(p=>p[0]), z=outline.map(p=>p[2]);
  const span=Math.max(Math.max(...x)-Math.min(...x),Math.max(...z)-Math.min(...z));
  return span<=12 && height>=8*span;
}

function roof(footprint: BuildingFootprint, local: readonly (readonly BuildingVertex[])[],
  footprintSpan: number, profile: BuildingProfile, seed: number, height: number,
): { roofStyle: RoofStyle; height: number; roofHeight: number; roofDirectionDegrees?: number;
     roofAuthority: NonNullable<GeneratedBuilding['roofAuthority']> } {
  const outer=local[0]!;
  const frame = pitchedRoofFrame(outer,footprint.roofOrientation,footprint.roofDirectionDegrees);
  const taggedProfile=profiledRoofStyles.some(style=>style===footprint.roofHint);
  const industrial=footprint.use==='industrial'&&['warehouse','workshop'].includes(footprint.typology??'') &&
    height>=4.2&&height<=11&&local.length===1&&footprint.heightMeters!==null&&
    (footprint.levels===null||footprint.levels<=2);
  const fitted = !frame && !footprint.roofSurveyed &&
    (local.length===1&&footprint.kind==='residential'&&height<=11||taggedProfile||industrial)
    ? compactRoofAxis(outer,footprint.roofOrientation,footprint.roofDirectionDegrees) : null;
  const supportsRidges = (frame||fitted) && local.length === 1 && height >= 3.5;
  // Use a single shallow pitch on low, deep work volumes with a clear axis.
  const workshopPitch=industrial && (frame?.span??fitted?.span??0)>=7.5 &&
    (frame?.ridgeLength??footprintSpan)>=9 && !footprint.surveyedRoofHeights;
  const fallback = profile==='maghreb'||profile==='makkah'&&height<30 ? 'terrace' : profile === 'modern' || profile==='makkah' || !supportsRidges ? 'flat'
    : profile==='japanese' ? (seed%3===0?'gable':'hip')
    : profile === 'coastal' ? (seed % 5 ? 'terrace' : 'hip') : (seed % 4 ? 'gable' : 'hip');
  const lift=footprint.minHeightMeters;
  const requested = footprint.roofHint ?? (lift===undefined&&height<HIGH_RISE_MIN_HEIGHT_METERS
    ? workshopPitch ? 'shed' : fallback : 'flat');
  const requiresFrame = requested === 'gable' || requested === 'hip' || requested === 'pyramid' || requested === 'mansard';
  const surveyedPitch=footprint.roofSurveyed && footprint.roofDirectionDegrees!==undefined && (requested==='gable'||requested==='hip');
  const fittedPitch=requested==='gable'||requested==='hip' ? fitted : null;
  const profiled=profiledRoofStyles.some(style=>style===requested);
  const roofEdge=frame?.points;
  const direction=footprint.roofDirectionDegrees??fitted?.direction??(roofEdge
    ? (Math.atan2(roofEdge[1][2]-roofEdge[0][2],roofEdge[1][0]-roofEdge[0][0])*180/Math.PI+360)%180
    : undefined);
  const unsupported = requiresFrame && !(frame && supportsRidges || fittedPitch && supportsRidges || surveyedPitch) ||
    profiled && direction===undefined && requested!=='shed';
  const eaveHeight = footprint.heightMeters !== null && footprint.heightReference === 'eave';
  const span = frame?.span ?? fitted?.span ?? footprintSpan;
  const naturalRise = requested === 'terrace' ? .39 : workshopPitch&&requested==='shed'&&!footprint.roofHint
    ? Math.min(1.35,span*.065,height*.17)
    : Math.min(requested === 'mansard' ? 4 : 2.9,span * .25,height * .27);
  const designPitch = footprint.roofPitchDegrees;
  let taggedRise: number | undefined;
  if(footprint.roofHeightMeters===undefined&&designPitch!==undefined&&designPitch>=1&&designPitch<=85&&
    ['gable','hip','half-hip','shed','pyramid','butterfly'].includes(requested)){
    const [dx,dz]=roofDownhill(direction??180);
    const bounds=outer.map(([x,,z])=>x*dx+z*dz);
    const width=Math.max(...bounds)-Math.min(...bounds);
    const run=requested==='shed' ? width : (requested==='pyramid' ? Math.min(width,frame?.ridgeLength??span) : width)*.5;
    taggedRise=Math.tan(designPitch*Math.PI/180)*run;
  }
  // An inferred rise may use the remaining height after known storeys fit.
  // A measured eave, roof rise or surveyed section keeps its own geometry.
  const minimumThickness=lift===undefined?1.8:L.minElevatedThicknessMeters;
  const minimumWall = !footprint.roofSurveyed && footprint.roofHeightMeters === undefined && footprint.levels !== null
    ? Math.min(height,minimumFacadeHeight(footprint.levels)) : minimumThickness;
  const roofHeight = requested === 'flat' ? 0 : Math.min(requested === 'terrace' ? 1.2 : 30,
    eaveHeight ? L.maxBuildingHeightMeters-(lift??0)-height : height-minimumWall,
    Math.max(0,footprint.roofHeightMeters ?? taggedRise ?? naturalRise));
  const wallHeight = eaveHeight ? height : Math.max(minimumThickness,height - roofHeight);
  if (requested !== 'flat' && (roofHeight < .12 || unsupported)) {
    return { roofStyle: 'flat', height: wallHeight + roofHeight, roofHeight: 0,
      roofAuthority: footprint.roofHint ? 'simplified' : 'estimated' };
  }
  return { roofStyle: requested, height: wallHeight, roofHeight,
    ...(profiled ? {roofDirectionDegrees:direction??180} : fittedPitch ? {roofDirectionDegrees:fittedPitch.direction} : {}),
    roofAuthority: footprint.roofSurveyed ? 'surveyed' : footprint.roofHint||taggedRise!==undefined ? 'tagged' : 'estimated' };
}

/** Give inferred roofs a silhouette of their own while retaining the eaves
 * from which interior floor levels and saved checkpoints are derived. */
function districtRoof(footprint: BuildingFootprint, local: readonly (readonly BuildingVertex[])[],
  profile: BuildingProfile, seed: number, floors: number, baseline: ReturnType<typeof roof>,
): ReturnType<typeof roof> & { roofDirectionDegrees?: number } {
  if (!footprint.sourceKey.startsWith('zerana-synthetic-district/') || footprint.roofHint ||
      !['masonry','loire','temperate','alpine'].includes(profile) || local.length!==1)
    return baseline;
  const domestic=footprint.kind==='residential';
  const turnedGable=domestic && floors<=3 && (seed>>>10)%5<2;
  const direction=turnedGable ? 90 : undefined;
  const frame=pitchedRoofFrame(local[0]!,footprint.roofOrientation,direction);
  if (!frame || frame.span<3.2 || frame.ridgeLength<4.2) return baseline;
  const mansard=floors>=3 && frame.span>=5.2 && (seed>>>14)%4===0;
  const type: RoofStyle=mansard ? 'mansard' : turnedGable || domestic && seed%5<3 ? 'gable' : 'hip';
  const pitch=mansard ? .31 : domestic ? .24+((seed>>>19)%17)*.011 : .17+((seed>>>19)%13)*.009;
  return {...baseline,roofStyle:type,roofHeight:Math.max(.92,Math.min(mansard?3.5:3.2,frame.span*pitch)),
    ...(direction===undefined ? {} : {roofDirectionDegrees:direction})};
}

interface NearbyBuilding { readonly id:string; readonly footprint:BuildingFootprint; readonly outer:readonly BuildingPoint[];
  readonly holes:BuildingFootprint['holes']; readonly box:Bounds }
const FORECOURT_SURFACES=new Set<number>([LAND_SURFACE_IDS.HARDSCAPE,LAND_SURFACE_IDS.GRAVEL,LAND_SURFACE_IDS.ASPHALT,
  LAND_SURFACE_IDS.PAVERS,LAND_SURFACE_IDS.CONCRETE]);
interface HouseApproach {
  readonly floor:number;
  readonly ground:(point:BuildingPoint)=>number;
  readonly clear:(a:BuildingPoint,b:BuildingPoint, parcelGap?:boolean)=>boolean;
  readonly reachesRoad:(a:BuildingPoint,b:BuildingPoint,halfWidth:number)=>boolean;
  readonly onForecourt?: (point:BuildingPoint)=>boolean;
  readonly lowerVolume:boolean;
  readonly cadastralParcel:boolean;
}
const houseTypology = (style:Pick<GeneratedBuilding,'kind'|'groundFloorUse'|'typology'>) =>
  style.kind==='residential'&&style.groundFloorUse!=='retail'&&
  ['house','terraced'].includes(style.typology??'')||style.typology==='garage';

function houseApproach(footprint:BuildingFootprint,origin:BuildingPoint,rings:readonly (readonly BuildingPoint[])[],
  scope:Bounds,context:BuildingContext,floor:number,ground:HouseApproach['ground']):HouseApproach {
  const align=(ring:readonly BuildingPoint[])=>ring.map(([u,v]):BuildingPoint=>[unwrap(u,origin[0]),v]);
  const contains=(point:BuildingPoint,[outer,...holes]:readonly (readonly BuildingPoint[])[])=>
    !!outer&&inRing(point,outer)&&!holes.some(hole=>inRing(point,hole));
  const candidates=(context.parcels??[]).flatMap(ring=>{
    const aligned=ring.map(align);
    const box=bounds(aligned[0]??[]);
    return overlaps(scope,box)?[{rings:aligned,box}]:[];
  });
  const parcel=residentialParcelForFootprint(rings[0]!,candidates.map(candidate=>candidate.rings));
  const otherLots=candidates.filter(candidate=>candidate.rings!==parcel&&
    (parcel||!rings[0]!.some(point=>parcelContains(point,candidate.rings))));
  const nearby=(context.accessBarriers??[]).flatMap(path=>{
    const aligned=align(path);
    return overlaps(scope,bounds(aligned))?aligned.slice(1).map((b,i)=>[aligned[i]!,b] as const):[];
  });
  const water=(context.waterFootprints??[]).flatMap(footprint=>{
    const rings=footprint.rings.map(align);
    return rings[0]&&overlaps(scope,bounds(rings[0]))?[rings]:[];
  });
  const roof=footprint.surveyedRoofHeights?.heights;
  const lowerVolume=!!roof&&footprint.outer.length>4&&
    roof.filter(height=>height>=21&&height<=42).length>=6&&roof.filter(height=>height>=52).length>=6;
  const clear=(a:BuildingPoint,b:BuildingPoint,parcelGap=false)=>
    !nearby.some(([c,d])=>crosses(a,b,c,d))&&!water.some(rings=>
      contains(a,rings)||contains(b,rings)||rings[0]?.some((c,i)=>crosses(a,b,c,rings[0]![(i+1)%rings[0]!.length]!)))&&
    (!parcelGap||!parcel||parcelContainsSegment(a,b,parcel));
  const [mx,mz]=metricAt(origin);
  const reachesRoad=(a:BuildingPoint,b:BuildingPoint,halfWidth:number):boolean=>{
    if(!clear(a,b))return false;
    const length=Math.hypot((b[0]-a[0])*mx,(b[1]-a[1])*mz);
    const t=Math.max(0,1-(halfWidth+.35)/Math.max(.01,length));
    const verge:BuildingPoint=[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
    const span=bounds([a,b]);
    // The last metres can enter the cadastral strip carrying the lane.
    // An intervening lot cannot serve as an inferred shortcut to a road.
    return otherLots.every(other=>!overlaps(span,other.box)||
      !parcelIntersectsSegment(a,parcelContains(b,other.rings)?verge:b,other.rings));
  };
  const observed=context.observedSurfaceAt;
  const onForecourt=parcel&&observed? (point:BuildingPoint)=>
    parcelContains(point,parcel)&&FORECOURT_SURFACES.has(observed(...point)):undefined;
  return {floor,ground,lowerVolume,cadastralParcel:parcel!==undefined,clear,reachesRoad,
    ...(onForecourt?{onForecourt}:{})};
}
interface PlazaAccess {
  readonly apron?: PedestrianAreaQuery;
  readonly planting?: PedestrianAreaQuery;
  readonly surveyed?: PedestrianAreaQuery;
  readonly mapped?: PedestrianAreaQuery;
}

function chooseEntry(outer: readonly BuildingPoint[], roads: readonly RoadLine[], m: BuildingPoint,
  neighbours:readonly NearbyBuilding[], groundFloor:GroundFloorUse, plazas:PlazaAccess,
  footprint:BuildingFootprint, garageEligible:boolean, partyWallHeight?: (neighbours:readonly NearbyBuilding[])=>number,
  clearApproach?: (sample:WallSample,length:number,fraction:number)=>boolean,
  slopeApproach?: { readonly floor:number; readonly ground:(point:BuildingPoint)=>number;
    readonly character:ReturnType<typeof entryCharacter>; readonly obstructed?:(point:BuildingPoint)=>boolean },
  balconies = false, house?:HouseApproach) {
  const origin = outer[0]!;
  const winding = Math.sign(outer.reduce((sum,a,i) => {
    const b = outer[(i + 1) % outer.length]!;
    return sum + (a[0]-origin[0])*(b[1]-origin[1]) - (a[1]-origin[1])*(b[0]-origin[0]);
  }, 0));
  let best = Infinity, entryEdge = 0, entryFraction: number | undefined;
  let bestMidpoint: BuildingPoint = [Infinity,Infinity];
  let surveyedFrontage=false;
  let plazaEntry:{edge:number; score:number; midpoint:BuildingPoint}|undefined;
  let shopApron:{edge:number;fraction:number;width:number}|undefined;
  const plantedFronts=new Set<number>();
  const {apron,planting}=plazas;
  const better=(score:number,mid:BuildingPoint,current:number,at:BuildingPoint)=>
    score<current-.001 || Math.abs(score-current)<=.001 && (mid[1]<at[1] || mid[1]===at[1] && mid[0]<at[0]);
  const streetEdges:number[]=[];
  const partyWallEdges:number[]=[];
  const partyWallHeights: [number,number][]=[];
  const balconyFrontages: [number,number,boolean][]=[];
  const balconyRings=balconies ? [outer,...neighbours.map(neighbour=>neighbour.outer)] : undefined;
  const garageCandidates:{edge:number; fraction:number; length:number; cost:number; meters?:number; observed?:boolean; usable?:boolean}[]=[];
  const retailFrontages:{edge:number;score:number;length:number;usable:boolean}[]=[];
  const approachWalls:{edge:number;score:number;length:number;access:number|undefined;sample:WallSample}[]=[];
  const cornerFrontages=new Set<number>();
  const shopLaneFrontages=new Set<number>();
  const serviceEntries:{edge:number;fraction:number;point:BuildingPoint;cost:number}[]=[];
  const crossingEntries:{edge:number;fraction:number;crossing:BuildingPoint;crossingId:string;cost:number}[]=[];
  const mappedEntries:{edge:number;fraction:number;id:string;main:boolean;point:BuildingPoint}[]=[];
  const markers=clearApproach||house ? (footprint.mappedEntrances??[]).flatMap(marker=>{
    const point:BuildingPoint=[unwrap(marker.position[0],origin[0]),marker.position[1]];
    const match=entranceWall(point,outer,m);
    return match?[{...marker,...match}]:[];
  }) : [];
  const footpathByEdge=new Map<number,{distance:number;fraction:number}>();
  const inferPublic=groundFloor==='public'&&footprint.kind==='civic'&&
    !footprint.publicEntrances?.length&&!footprint.stationEntrances?.length;
  const publicPaths: {candidate:PublicEntranceObservation;gap:number}[]=[];
  const frontageEdges=new Set<number>();
  let blockedGarage=false;
  const loading=groundFloor==='loading'||groundFloor==='service';
  for (let i=0;i<outer.length;i++) {
    const a=outer[i]!, b=outer[(i+1)%outer.length]!;
    const dx=(b[0]-a[0])*m[0], dz=(b[1]-a[1])*m[1], length=Math.hypot(dx,dz);
    if (length<1.35) continue;
    const mid: BuildingPoint=[(a[0]+b[0])/2,(a[1]+b[1])/2];
    const tx=dx/length, tz=dz/length, nx=winding*tz, nz=-winding*tx;
    const sample=(fraction:number,depth:number):BuildingPoint=>[
      a[0]+(b[0]-a[0])*fraction+nx*depth/m[0],a[1]+(b[1]-a[1])*fraction+nz*depth/m[1]];
    const occupies=(n:NearbyBuilding,point:BuildingPoint)=>
      point[0]>=n.box.west&&point[0]<=n.box.east&&point[1]>=n.box.north&&point[1]<=n.box.south&&
      inRing(point,n.outer)&&!n.holes.some(hole=>inRing(point,hole));
    const blocked=(point:BuildingPoint)=>neighbours.some(n=>occupies(n,point));
    const stations=[.2,.5,.8].map(f=>sample(f,.27));
    if(stations.filter(blocked).length>=2){
      partyWallEdges.push(i);
      const height=partyWallHeight?.(neighbours.filter(n=>stations.some(p=>occupies(n,p))));
      if (height!==undefined&&Number.isFinite(height)&&height>0) partyWallHeights.push([i,height]);
      continue;
    }
    // A broad paved apron is stronger evidence of a public storefront than
    // a narrow walkway between a side wall and a planted part of a square.
    if(groundFloor==='retail'&&apron&&clearApproach&&length>=4.5){
      const onApron=(f:number)=>[1.3,3,5].every(d=>{
        const point=sample(f,d);
        return apron(point)&&!blocked(point)&&!inRing(point,outer);
      });
      if(planting&&(planting(sample(.5,3))||planting(sample(.5,5))))plantedFronts.add(i);
      if(onApron(.5)){
        const width=length*(1+Number(onApron(.2))+Number(onApron(.8)))/3;
        if(width>=3.5&&(!shopApron||width>shopApron.width)){
          const fraction=[.5,.34,.66].find(f=>onApron(f)&&clearApproach(sample,length,f));
          if(fraction!==undefined)shopApron={edge:i,fraction,width};
        }
      }
    }
    // A house can face an apron reached by turning off a side lane. A narrow
    // strip along a wall is weaker evidence than an open court outside it.
    const forecourt=house?.onForecourt;
    const bays=forecourt&&length>=4.5 ? [.16,.33,.5,.67,.84].flatMap(f=>{
      const depth=[1.15,2.7,4.35].every(d=>{
        const point=sample(f,d);
        return forecourt(point)&&!inRing(point,outer)&&!blocked(point);
      });
      return depth?[sample(f,2.7)]:[];
    }) : [];
    const apronWidth=bays.length*length/5;
    // Keep an approach clear on both sides of the leaf and check that a car can fit inside.
    const offerGarage=(fraction:number,cost:number,meters?:number,observed=false)=>{
      if(length<2.8||Math.min(fraction,1-fraction)*length<1.38)return;
      const usable=meters!==undefined&&[-1.18,0,1.18].every(offset=>{
        const f=fraction+offset/length;
        return [-.3,-1.7,-3.3,-5].every(depth=>{
          const point=sample(f,depth);
          return inRing(point,outer)&&!footprint.holes.some(hole=>inRing(point,hole));
        })&&![.27,.8,1.5].some(depth=>blocked(sample(f,depth)))&&
          (!house||!!entryFlight({floor:house.floor,grade:depth=>house.ground(sample(f,depth)),
            setback:Math.min(1.5,meters),character:'service',garage:true}));
      });
      if(!usable&&!observed){blockedGarage=true;return;}
      garageCandidates.push({edge:i,fraction,length,cost,...(meters===undefined?{}:{meters}),observed,usable});
    };
    let distance=65, access: number | undefined, alongStreet=false, plazaDistance:number|undefined, publicRoad=Infinity, serviceRoad=Infinity;
    let visibleRoad=0, visibleShopLane=0;
    // Require the forecourt in front of several bays. Touching the end of a
    // wall around a corner gives little evidence about its principal facade.
    if (!loading&&(plazas.surveyed||clearApproach)) {
      const surveyed=pedestrianFrontageScore(plazas.surveyed,sample);
      if(surveyed!==undefined){distance=surveyed;surveyedFrontage=true;alongStreet=true;}
      else if(clearApproach&&length>=3){
        const mapped=pedestrianFrontageScore(plazas.mapped,sample,true);
        if(mapped!==undefined&&clearApproach(sample,length,.5)){
          plazaDistance=mapped+1;
          alongStreet=true;
        }
      }
    }
    for(const {edge,fraction,id,kind} of markers){
      if(edge!==i)continue;
      if(kind==='garage'){if(garageEligible)offerGarage(fraction,-100,undefined,true);continue;}
      if(Math.min(fraction,1-fraction)*length<.64||
        (clearApproach&&!clearApproach(sample,length,fraction)))continue;
      mappedEntries.push({edge,fraction,id,main:kind==='main',point:sample(fraction,0)});
    }
    const validPath=(from:BuildingPoint, path:AccessPath, vehicle:boolean)=>{
      if(!house)return false;
      const points=[from,...path.points.map(([u,v]):BuildingPoint=>[unwrap(u,origin[0]),v])];
      const offsets=vehicle?[-1.14,0,1.14]:[-.28,0,.28];
      let previous:BuildingPoint|undefined;
      for(let j=1;j<points.length;j++){
        const a=points[j-1]!,b=points[j]!;
        const dx=(b[0]-a[0])*m[0],dz=(b[1]-a[1])*m[1],dist=Math.hypot(dx,dz);
        if(dist<.08)continue;
        const direction:BuildingPoint=[dx/dist,dz/dist];
        if(vehicle&&previous&&previous[0]*direction[0]+previous[1]*direction[1]<-.1)return false;
        previous=direction;
        const steps=Math.ceil(dist/(vehicle?1.6:2.5));
        for(const offset of offsets){
          const at=(t:number):BuildingPoint=>[a[0]+(b[0]-a[0])*t+direction[1]*offset/m[0],
            a[1]+(b[1]-a[1])*t-direction[0]*offset/m[1]];
          let grade=vehicle?house.ground(at(0)):0;
          if(!house.clear(at(0),at(1),j===1))return false;
          for(let step=1;step<=steps;step++){
            const end=at(step/steps);
            if(blocked(end)||inRing(end,outer)&&!footprint.holes.some(hole=>inRing(end,hole)))return false;
            if(vehicle){
              const next=house.ground(end);
              if(Math.abs(next-grade)>.17*dist/steps+.055)return false;
              grade=next;
            }
          }
        }
      }
      return true;
    };
    for (const road of roads) {
      if (!road.frontage) continue;
      const ax=(road.a[0]-mid[0])*m[0], az=(road.a[1]-mid[1])*m[1];
      const rx=(road.b[0]-road.a[0])*m[0], rz=(road.b[1]-road.a[1])*m[1], span=Math.hypot(rx,rz);
      if (!span) continue;
      const t=Math.max(0,Math.min(1,-(ax*rx+az*rz)/(span*span)));
      const x=ax+t*rx, z=az+t*rz, outward=x*nx+z*nz, lateral=Math.abs(x*tx+z*tz);
      const setback=Math.hypot(x,z);
      const alignment=Math.abs(rx*tx+rz*tz)/span;
      if(house&&forecourt&&apronWidth>=3.1&&road.service&&setback<=15){
        const joins=bays.some(point=>{
          const dx=(point[0]-road.a[0])*m[0],dz=(point[1]-road.a[1])*m[1];
          const t=Math.max(0,Math.min(1,(dx*rx+dz*rz)/(span*span)));
          const target:BuildingPoint=[road.a[0]+t*rx/m[0],road.a[1]+t*rz/m[1]];
          const gap=Math.hypot(dx-t*rx,dz-t*rz);
          if(gap>9||!house.reachesRoad(point,target,road.halfWidth))return false;
          // A majority of the approach must run over the same observed court.
          return [.25,.5,.75].filter(t=>forecourt([point[0]+(target[0]-point[0])*t,
            point[1]+(target[1]-point[1])*t])).length>=2;
        });
        if(joins)distance=Math.min(distance,-4-apronWidth);
      }
      if(groundFloor==='retail'&&road.crossing&&clearApproach&&length>=3.1&&setback<=15&&alignment<.88){
        for(const crossing of [road.a,road.b]){
          const dx=(crossing[0]-a[0])*m[0],dz=(crossing[1]-a[1])*m[1],gap=dx*nx+dz*nz,along=dx*tx+dz*tz;
          const station=Math.max(1.34,Math.min(length-1.34,along)),fraction=station/length;
          const lateral=Math.abs(station-along);
          if(gap<1||gap>13||lateral>3.1||!clearApproach(sample,length,fraction))continue;
          if([2,4,7].some(d=>d<gap&&blocked(sample(fraction,d))))continue;
          crossingEntries.push({edge:i,fraction,crossing,crossingId:road.crossing,cost:gap+lateral*.85});
        }
      }
      const streetView=road.vehicleRoute&&road.street&&length>=1.8&&setback<=26&&alignment>.32;
      const laneView=road.shopLane&&length>=4&&setback<=8&&alignment>=.88;
      if(groundFloor==='retail'&&(streetView||laneView)){
        const sampled=laneView?visibleShopLane:visibleRoad;
        const along=ax*tx+az*tz, run=rx*tx+rz*tz;
        for(const [index,fraction] of [.22,.5,.78].entries()){
          const bit=1<<index;
          if(sampled&bit)continue;
          const t=((fraction-.5)*length-along)/run;
          if(t<0||t>1)continue;
          const distance=(ax+t*rx)*nx+(az+t*rz)*nz;
          if(distance<1.6||distance>(laneView?7:22))continue;
          if([1,Math.min(5,distance*.36),Math.min(11,distance*.72)].every(d=>{
            const point=sample(fraction,d);
            return !blocked(point)&&!inRing(point,outer);
          })){
            if(laneView)visibleShopLane|=bit;
            else visibleRoad|=bit;
          }
        }
      }
      if (outward>.1 && setback<=60 && lateral<=outward+length*.35) {
        const score=setback + lateral*.5 + (1-alignment)*3 +
          (road.service && !loading ? house?.cadastralParcel ? 2 : 12 : road.street || road.service ? 0 : 4);
        const facadePoint=sample(.5,.32);
        const roadPoint:BuildingPoint=[mid[0]+x/m[0],mid[1]+z/m[1]];
        const visible=!house||!blocked(sample(.5,Math.min(outward*.5,4)))&&
          house.reachesRoad(facadePoint,roadPoint,road.halfWidth);
        if (visible&&score<distance) { distance=score; access=undefined; }
        if(visible&&road.street)frontageEdges.add(i);
        if (road.street && alignment>.77 && setback<=20 && lateral<length*.35) alongStreet=true;
        if(groundFloor==='retail'&&road.vehicleRoute&&road.street&&alignment>=.56&&setback<=22&&lateral<=length*.48)
          publicRoad=Math.min(publicRoad,setback+3.5*(1-alignment)+lateral*.35-Math.min(length,18)*.24);
        if(groundFloor==='retail'&&road.service&&setback<=8&&alignment>=.6&&lateral<=length*.35)
          serviceRoad=Math.min(serviceRoad,setback+2*(1-alignment));
      }
      if(groundFloor==='retail'&&clearApproach&&road.walkway&&alignment<.82&&length>=2.6){
        // A short branch can approach a service door even when its end is
        // also connected to another footpath in the source graph.
        for(const [end,other] of [[road.a,road.b],[road.b,road.a]] as const){
          const ex=(end[0]-a[0])*m[0],ez=(end[1]-a[1])*m[1],gap=ex*nx+ez*nz;
          if(gap<-.2||gap>3||(other[0]-end[0])*m[0]*nx+(other[1]-end[1])*m[1]*nz<.65)continue;
          const along=ex*tx+ez*tz,station=Math.max(1.05,Math.min(length-1.05,along)),fraction=station/length;
          if(Math.abs(station-along)>.75||!clearApproach(sample,length,fraction))continue;
          serviceEntries.push({edge:i,fraction,point:sample(fraction,0),cost:gap+Math.abs(station-along)});
        }
      }
      if((garageEligible||groundFloor==='retail'&&clearApproach)&&alignment<.74)for(const end of road.drivewayEnds){
        const ex=(end[0]-a[0])*m[0],ez=(end[1]-a[1])*m[1],gap=ex*nx+ez*nz;
        const other=end===road.a?road.b:road.a;
        if(gap<-.25||gap>4||(other[0]-end[0])*m[0]*nx+(other[1]-end[1])*m[1]*nz<=0)continue;
        const fraction=(ex*tx+ez*tz)/length;
        if(garageEligible){
          const path=road.accessPath(end,'vehicle');
          const target=sample(fraction,.16);
          if(path&&path.width>=2.35&&validPath(target,path,true)){
            const low=surveyRoofHeightAt(footprint, sample(fraction,-1));
            const score=Math.abs(gap)+path.length*.06-(low&&low<4.2&&house?.lowerVolume?1:0);
            offerGarage(fraction,score,path.length);
          }else if(gap<=3&&fraction>.12&&fraction<.88)blockedGarage=true;
        }
        if(groundFloor==='retail'&&clearApproach&&Math.min(fraction,1-fraction)*length>=.95&&clearApproach(sample,length,fraction))
          serviceEntries.push({edge:i,fraction,point:sample(fraction,0),cost:Math.abs(gap)-5});
      }
      if (!road.approachEnds.length || alignment>.91) continue;
      for (const end of road.approachEnds) {
        const ex=(end[0]-a[0])*m[0], ez=(end[1]-a[1])*m[1];
        const fraction=(ex*tx+ez*tz)/length, gap=ex*nx+ez*nz;
        const other=end===road.a?road.b:road.a;
        if (fraction<.04 || fraction>.96 || gap<-.4 || gap>3 ||
            (other[0]-end[0])*m[0]*nx+(other[1]-end[1])*m[1]*nz<=0) continue;
        const path=house?road.accessPath(end,'foot'):undefined;
        const connected=path&&validPath(sample(fraction,.16),path,false);
        const cost=Math.abs(gap)-(connected?12:7)+.1*Math.abs(fraction-.5);
        if ((!house||connected)&&cost<distance) { distance=cost; access=fraction; }
        if(connected){
          const prior=footpathByEdge.get(i);
          if(!prior||path.length<prior.distance)footpathByEdge.set(i,{distance:path.length,fraction});
        }
        if(inferPublic&&gap>=0&&Math.min(fraction,1-fraction)*length>=1&&
          [.2,Math.max(.2,gap/2),Math.max(.2,gap)].every(depth=>{
            const point=sample(fraction,depth);
            return !blocked(point)&&!inRing(point,outer);
          })){
          const id=`path-${Math.round(wrap(end[0])*2**32)}-${Math.round(end[1]*2**32)}`;
          publicPaths.push({gap,candidate:{id,position:sample(fraction,0),width:1.35,authority:'estimated'}});
        }
        if(groundFloor==='retail'&&clearApproach&&Math.min(fraction,1-fraction)*length>=.95&&
          clearApproach(sample,length,fraction))serviceEntries.push({edge:i,fraction,point:sample(fraction,0),cost});
      }
    }
    if(visibleRoad===3||visibleRoad>=5)cornerFrontages.add(i);
    if(visibleShopLane===3||visibleShopLane>=5)shopLaneFrontages.add(i);
    if(Number.isFinite(publicRoad)){
      retailFrontages.push({edge:i,score:publicRoad,length,usable:length>=2.6&&(!clearApproach||clearApproach(sample,length,.5))});
    }else if(Number.isFinite(serviceRoad)&&length>=2.6&&clearApproach&&clearApproach(sample,length,.5)){
      serviceEntries.push({edge:i,fraction:.5,point:sample(.5,0),cost:serviceRoad});
    }
    if (alongStreet) streetEdges.push(i);
    if(balconyRings&&length>=4.5){
      const depth=blocked(sample(.5,.04)) ? 0 : Math.min(RESIDENTIAL_CLEARANCE_METERS,
        balconyClearance(a,b,winding,m,balconyRings));
      balconyFrontages.push([i,depth,alongStreet]);
    }
    const spanPreference=Math.min(20,length)*.12;
    const score=distance-spanPreference;
    if(slopeApproach&&length>=1.8)
      approachWalls.push({edge:i,score,length,access,sample});
    if(better(score,mid,best,bestMidpoint)){
      best=score; entryEdge=i; entryFraction=access; bestMidpoint=mid;
    }
    if(plazaDistance!==undefined&&plazaDistance<distance){
      const score=plazaDistance-spanPreference;
      if(!plazaEntry||better(score,mid,plazaEntry.score,plazaEntry.midpoint))
        plazaEntry={edge:i,score,midpoint:mid};
    }
  }
  if(!surveyedFrontage&&plazaEntry&&better(plazaEntry.score,plazaEntry.midpoint,best,bestMidpoint)){
    entryEdge=plazaEntry.edge;
    entryFraction=.5;
  }
  if(footpathByEdge.size&&footprint.entryEdge===undefined){
    const [edge,path]=[...footpathByEdge].sort((a,b)=>a[1].distance-b[1].distance||a[0]-b[0])[0]!;
    entryEdge=edge;entryFraction=path.fraction;
  }
  retailFrontages.sort((a,b)=>a.score-b.score||b.length-a.length||a.edge-b.edge);
  const retailFront=retailFrontages.find(frontage=>frontage.usable);
  if(retailFront){
    entryEdge=retailFront.edge;
    entryFraction=.5;
  }
  const apronEntry=shopApron&&(!retailFront||plantedFronts.has(retailFront.edge)) ? shopApron : undefined;
  if(apronEntry){entryEdge=apronEntry.edge;entryFraction=apronEntry.fraction;}
  mappedEntries.sort((a,b)=>Number(b.main)-Number(a.main)||Number(b.edge===entryEdge)-Number(a.edge===entryEdge)||
    Number(streetEdges.includes(b.edge))-Number(streetEdges.includes(a.edge))||a.id.localeCompare(b.id));
  const primary=footprint.entryEdge===undefined ? mappedEntries.find(candidate=>
    candidate.main||!retailFront&&!apronEntry||candidate.edge===entryEdge) : undefined;
  if(primary){entryEdge=primary.edge;entryFraction=primary.fraction;}
  if(footprint.entryEdge!==undefined){entryEdge=footprint.entryEdge;entryFraction=undefined;}
  const separation=(a:BuildingPoint,b:BuildingPoint)=>Math.hypot((a[0]-b[0])*m[0],(a[1]-b[1])*m[1]);
  const edgeLength=(edge:number)=>separation(outer[edge]!,outer[(edge+1)%outer.length]!);
  const turnDistance=(edge:number,from:number)=>{
    const difference=Math.abs(edge-from);
    return Math.min(difference,outer.length-difference);
  };
  let publicCrossing=false, publicExitCandidate:typeof crossingEntries[number]|undefined;
  if(retailFront&&footprint.entryEdge===undefined&&crossingEntries.length){
    const from=entryEdge;
    const candidates=crossingEntries.filter(item=>turnDistance(item.edge,retailFront.edge)<=5&&cornerFrontages.has(item.edge))
      .sort((a,b)=>a.cost-b.cost||a.edge-b.edge||a.fraction-b.fraction);
    const pairs=candidates.flatMap(first=>{
      const second=candidates.find(item=>first.edge!==item.edge&&first.crossingId!==item.crossingId&&separation(first.crossing,item.crossing)>=8&&
        turnDistance(first.edge,item.edge)<=5);
      return second?[{first,second,score:first.cost+second.cost}]:[];
    }).sort((a,b)=>a.score-b.score);
    const pair=pairs[0];
    if(pair){
      const [front,exit]=turnDistance(pair.first.edge,from)<=turnDistance(pair.second.edge,from)?
        [pair.first,pair.second]:[pair.second,pair.first];
      if(!primary){entryEdge=front.edge;entryFraction=front.fraction;publicCrossing=true;}
      if((!primary||front.edge===entryEdge)&&exit.edge!==entryEdge)publicExitCandidate=exit;
    }
  }
  const setbackAt=(edge:number,fraction:number):number=>{
    const [a,b]=[outer[edge]!,outer[(edge+1)%outer.length]!];
    const entry:BuildingPoint=[a[0]+(b[0]-a[0])*fraction,a[1]+(b[1]-a[1])*fraction];
    const dx=(b[0]-a[0])*m[0], dz=(b[1]-a[1])*m[1], length=Math.hypot(dx,dz)||1;
    const nx=winding*dz/length, nz=-winding*dx/length;
    let setback=2;
    for (const road of roads) {
      if (!road.vehicleRoute) continue;
      const ax=(road.a[0]-entry[0])*m[0], az=(road.a[1]-entry[1])*m[1];
      const rx=(road.b[0]-road.a[0])*m[0], rz=(road.b[1]-road.a[1])*m[1];
      const span=Math.hypot(rx,rz);
      if(!span)continue;
      const tx=rx/span,tz=rz/span;
      const across=ax*tz-az*tx, outward=nz*tx-nx*tz;
      if(Math.abs(outward)<.15 || across*outward>=0)continue;
      const axis=-across/outward;
      const curb=axis-(road.halfWidth+.24)/Math.abs(outward);
      // Narrow mapped streets sometimes carry a default width that reaches the
      // facade. Use the measured gap to the street axis in that case.
      const depth=curb>=.22 ? curb : axis*.52;
      const along=-ax*tx-az*tz+depth*(nx*tx+nz*tz);
      if(along>=-.25&&along<=span+.25)setback=Math.min(setback,depth);
    }
    for (const depth of [.35,.65,.95,1.3,1.65,2]) {
      if (depth>=setback) break;
      const point:BuildingPoint=[entry[0]+nx*depth/m[0],entry[1]+nz*depth/m[1]];
      const blocked=(ring:readonly BuildingPoint[])=>inRing(point,ring);
      if (blocked(outer)||neighbours.some(n=>blocked(n.outer)&&!n.holes.some(blocked))) {
        setback=depth-.14;
        break;
      }
    }
    return Math.max(0,setback);
  };
  let entryBlocked=false;
  if(slopeApproach&&(groundFloor!=='retail'||apronEntry)&&!primary&&!publicCrossing&&
    footprint.entryEdge===undefined&&!footprint.mappedEntrances?.length){
    const {floor,ground,character,obstructed}=slopeApproach;
    const current=approachWalls.find(wall=>wall.edge===entryEdge);
    const exteriorClear=(point:BuildingPoint)=>!inRing(point,outer)&&!obstructed?.(point)&&
      !neighbours.some(({outer,holes})=>inRing(point,outer)&&!holes.some(hole=>inRing(point,hole)));
    const fits=(wall:typeof approachWalls[number], fraction:number)=>{
      const {sample,length,edge}=wall;
      if(groundFloor==='retail'&&clearApproach&&!clearApproach(sample,length,fraction))return false;
      const half=.43/length, stations=[fraction-half,fraction,fraction+half];
      if(Math.min(fraction,1-fraction)*length<.78)return false;
      if(!stations.every(f=>inRing(sample(f,-.76),outer)&&!footprint.holes.some(hole=>inRing(sample(f,-.76),hole))&&
        [.26,.8,1.3].every(depth=>exteriorClear(sample(f,depth)))&&
        (!house||house.clear(sample(f,.015),sample(f,1.3)))))return false;
      const grade=(depth:number)=>ground(sample(fraction,depth));
      if(floor-grade(0)>ENTRY_RISER_METERS*L.maxEntryRisers+.04)return false;
      const setback=setbackAt(edge,fraction);
      return !!entryFlight({floor,grade,setback,character});
    };
    const stationsFor=(wall:typeof approachWalls[number])=>{
      const margin=Math.min(.48,1.14/wall.length);
      return [margin,.5,1-margin];
    };
    const nominal=current&&(entryFraction===undefined ? stationsFor(current) : [entryFraction]);
    if(!current||!nominal||!nominal.every(f=>fits(current,f))){
      const ranked=approachWalls.sort((a,b)=>Number(b.edge===entryEdge)-Number(a.edge===entryEdge)||
        a.score-b.score||b.length-a.length||a.edge-b.edge);
      entryBlocked=true;
      for(const wall of ranked.slice(0,8)){
        const [left,,right]=stationsFor(wall);
        const offer=[wall.edge===entryEdge?entryFraction:wall.access,.5,left,right].find(f=>f!==undefined&&fits(wall,f));
        if(offer===undefined)continue;
        entryEdge=wall.edge;entryFraction=offer;entryBlocked=false;
        break;
      }
    }
  }
  const setback=setbackAt(entryEdge,entryFraction??.5);
  const [start,end]=[outer[entryEdge]!,outer[(entryEdge+1)%outer.length]!],f=entryFraction??.5;
  const originOfApproach:BuildingPoint=primary?.point??[start[0]+(end[0]-start[0])*f,start[1]+(end[1]-start[1])*f];
  const distinct=(candidate:{edge:number;point:BuildingPoint})=>candidate.edge!==entryEdge&&Math.hypot(
    (candidate.point[0]-originOfApproach[0])*m[0],(candidate.point[1]-originOfApproach[1])*m[1])>=2.8;
  const extraMarker=mappedEntries.find(candidate=>candidate.edge!==publicExitCandidate?.edge&&distinct(candidate));
  // An open lane can carry the windows around a public shop corner.
  const shopLaneSides=retailFront ? [...shopLaneFrontages].filter(edge=>
    turnDistance(edge,retailFront.edge)===1&&edge!==entryEdge) : [];
  const spareService=groundFloor==='retail'&&retailFront&&footprint.entryEdge===undefined ? serviceEntries
    .filter(candidate=>candidate.edge!==publicExitCandidate?.edge&&distinct(candidate)&&!shopLaneSides.includes(candidate.edge)&&
      !retailFrontages.some(frontage=>frontage.edge===candidate.edge&&
      frontage.score<=retailFront.score+3)).sort((a,b)=>a.cost-b.cost||a.edge-b.edge)[0] : undefined;
  const gardenPath=house&&footpathByEdge.size>1?[...footpathByEdge].find(([edge,path])=>
    distinct({edge,point:[outer[edge]![0]+(outer[(edge+1)%outer.length]![0]-outer[edge]![0])*path.fraction,
      outer[edge]![1]+(outer[(edge+1)%outer.length]![1]-outer[edge]![1])*path.fraction]})):undefined;
  const secondary=extraMarker ? {...extraMarker,service:!!retailFront&&
    !retailFrontages.some(frontage=>frontage.edge===extraMarker.edge&&frontage.score<=retailFront.score+4)} :
    spareService ? {...spareService,id:'service',service:true} :
    gardenPath ? {edge:gardenPath[0],fraction:gardenPath[1].fraction,id:'service',service:false} : undefined;
  // Storefront glazing can follow a corner or a documented public approach.
  const sides=groundFloor==='retail' ? streetEdges.filter(i=>Math.abs(i-entryEdge)===1 ||
    Math.abs(i-entryEdge)===outer.length-1) : [];
  for(const edge of shopLaneSides)if(!sides.includes(edge))sides.push(edge);
  if(retailFront)for(const frontage of retailFrontages){
    if(frontage.edge!==entryEdge&&frontage.edge!==secondary?.edge&&frontage.score<=retailFront.score+4&&!sides.includes(frontage.edge))
      sides.push(frontage.edge);
  }
  if(groundFloor==='retail'&&retailFront&&(retailFront.edge===entryEdge||publicCrossing)){
    const horizontal=(edge:number)=>{
      const a=outer[edge]!,b=outer[(edge+1)%outer.length]!;
      const dx=(b[0]-a[0])*m[0],dz=(b[1]-a[1])*m[1];
      return {dx,dz,length:Math.hypot(dx,dz)};
    };
    const front=horizontal(retailFront.edge);
    for(const direction of [-1,1]){
      let carried=0;
      for(let offset=1;offset<=Math.min(5,outer.length-1);offset++){
        const edge=(retailFront.edge+direction*offset+outer.length)%outer.length;
        if(edge===secondary?.edge||partyWallEdges.includes(edge))break;
        const segment=horizontal(edge);
        if(segment.length<1.35)continue;
        carried+=segment.length;
        if(carried>13||front.dx*segment.dx+front.dz*segment.dz<-.15*front.length*segment.length)break;
        if(sides.includes(edge)||edge===entryEdge)continue;
        if(!cornerFrontages.has(edge))break;
        sides.push(edge);
      }
    }
  }
  if(publicExitCandidate&&!sides.includes(publicExitCandidate.edge)&&edgeLength(publicExitCandidate.edge)>=3.1)sides.push(publicExitCandidate.edge);
  if(groundFloor==='retail'&&secondary&&!secondary.service&&streetEdges.includes(secondary.edge)&&!sides.includes(secondary.edge))
    sides.push(secondary.edge);
  if(secondary?.service&&sides.includes(secondary.edge))sides.splice(sides.indexOf(secondary.edge),1);
  const availableGarages=garageCandidates.filter(candidate=>candidate.observed||candidate.edge!==entryEdge||
    candidate.length>=4.2&&Math.abs(candidate.fraction-(entryFraction??.5))*candidate.length>=2.2)
    .sort((a,b)=>a.cost-b.cost||a.edge-b.edge||a.fraction-b.fraction);
  const candidate=availableGarages[0];
  const ambiguous=candidate&&!candidate.observed&&availableGarages.slice(1).some(other=>
    other.cost-candidate.cost<1.6&&(other.edge!==candidate.edge||Math.abs(other.fraction-candidate.fraction)*other.length>1.8));
  const garage=ambiguous?undefined:candidate;
  const connectedGarage=garage?.usable?garage:garage?.observed?availableGarages.find(other=>
    other.usable&&other.edge===garage.edge&&Math.abs(other.fraction-garage.fraction)*garage.length<.28):undefined;
  const footpath=footpathByEdge.get(entryEdge);
  const houseAccess:GeneratedBuilding['houseAccess']=house?{
    entry:entryBlocked?'blocked':primary||footprint.entryEdge!==undefined?'observed':
      footpath?'footpath':frontageEdges.has(entryEdge)?'frontage':'generated',
    garage:garage?.observed?'observed':garage?'driveway':ambiguous?'ambiguous':blockedGarage?'blocked':
      house.lowerVolume?'volume-only':'undetermined',
    ...(house.cadastralParcel?{parcel:'observed' as const}:{}),
    ...(footpath?{footpathMeters:footpath.distance}:{}),
    ...(connectedGarage?.meters?{drivewayMeters:connectedGarage.meters}:{}),
  }:undefined;
  const inferredPublicEntrances=publicPaths.sort((a,b)=>a.gap-b.gap||a.candidate.id.localeCompare(b.candidate.id))
    .slice(0,L.maxPublicEntrances).map(path=>path.candidate);
  return {entryEdge,inferredPublicEntrances,...(entryFraction === undefined ? {} : {entryFraction}),...(entryBlocked?{entryBlocked:true as const}:{}),
    ...(publicCrossing?{publicCrossing:true as const}:{}),
    ...(publicExitCandidate?{publicExit:{edge:publicExitCandidate.edge,fraction:publicExitCandidate.fraction,
      setback:setbackAt(publicExitCandidate.edge,publicExitCandidate.fraction)}}:{}),
    ...(setback<2 ? {entrySetback:setback} : {}),...(sides.length ? {shopFrontEdges:sides} : {}),
    ...(secondary ? {secondaryEntrance:{id:secondary.id,edge:secondary.edge,fraction:secondary.fraction,service:secondary.service,
      setback:setbackAt(secondary.edge,secondary.fraction)}} : {}),
    ...(partyWallEdges.length ? {partyWallEdges} : {}),...(partyWallHeights.length ? {partyWallHeights} : {}),
    ...(balconyFrontages.length ? {balconyFrontages} : {}),
    ...(garage ? {garageAccess:{edge:garage.edge,fraction:garage.fraction,...(connectedGarage?{}:{decorative:true as const})}} : {}),
    ...(houseAccess?{houseAccess}:{})};
}

function makeBuilding(
  footprint: BuildingFootprint, rings: readonly (readonly BuildingPoint[])[],
  terrain: TerrainCellPacket, elevation: TerrainHeightSource | undefined,
  owner: BuildingPoint, m: BuildingPoint, roads: readonly RoadLine[], neighbours:readonly NearbyBuilding[], plazas:PlazaAccess,
  gradeFor: ReturnType<typeof buildingGradeSampler>, measuredNeighbourTop: (neighbour:NearbyBuilding)=>number,
  plazaObstructed?: (point:BuildingPoint)=>boolean,
  approachObstructed?: (point:BuildingPoint)=>boolean,
  context:BuildingContext={},
): GeneratedBuilding | null {
  const local: BuildingVertex[][] = [];
  let high=-Infinity, low=Infinity;
  for (const ring of rings) {
    const vertices: BuildingVertex[]=[];
    for (const point of ring) {
      const p=localGround(point,terrain,elevation);
      high=Math.max(high,p[1]); low=Math.min(low,p[1]); vertices.push(p);
    }
    local.push(vertices);
  }
  if (high-low>L.maxFoundationDropMeters) return null;
  const lift=footprint.minHeightMeters;
  const reference=gradeFor(footprint,high);
  let grade=lift===undefined?high:reference;
  const {stationFloorMeters}=context;
  let stationFloor: number|undefined;
  if(footprint.stationEntrances?.length&&lift===undefined&&stationFloorMeters!==undefined){
    const {longitudeRad,latitudeRad}=unprojectMercator({u:owner[0],v:owner[1]});
    stationFloor=ecefToThreeLocal(geodeticToEcef(geodeticRadians(longitudeRad,latitudeRad,
      meters(stationFloorMeters))),terrain.anchor)[1];
    grade=stationFloor-.03-FINISHED_FLOOR_OFFSET;
    for (const ring of local) {
      for (let i=0;i<ring.length;i++) {
        const [x,y,z]=ring[i]!;
        ring[i]=[x,Math.min(y,grade),z];
      }
    }
  }
  if (Math.max(grade-low,high-grade)>L.maxFoundationDropMeters) return null;
  let floorsByEdge=lift===undefined?foundationFloors(rings,local,terrain,elevation):[];
  if(stationFloor!==undefined)floorsByEdge=floorsByEdge.map(ring=>ring.map(y=>y===null?null:Math.min(y,grade)));
  const hasDepression=floorsByEdge.some(ring=>ring.some(y=>y!==null));
  if (floorsByEdge.some(ring=>ring.some(y=>y!==null&&grade-y>L.maxFoundationDropMeters))) return null;
  const plan=bounds(rings[0]!);
  const shortSpan=Math.min((plan.east-plan.west)*m[0],(plan.south-plan.north)*m[1]);
  const style=buildingVisualStyle(footprint,owner,local,high,low,shortSpan,reference);
  const baseY=grade+.03+(lift??0);
  const partialPartyWall=houseTypology(style)||style.floors>1 ?
    (blocked:readonly NearbyBuilding[])=>{
      const height=Math.max(...blocked.map(measuredNeighbourTop))-baseY+.35;
      return height<style.height ? height : Infinity;
    } : undefined;
  const reachable=(point:BuildingPoint)=>{
    const rise=baseY+FINISHED_FLOOR_OFFSET-localGround(point,terrain,elevation)[1];
    return rise>=-ENTRY_RISER_METERS&&rise<=ENTRY_RISER_METERS*L.maxEntryRisers;
  };
  const clearApproach=plazaObstructed&&lift===undefined&&plazaFrontageBuilding(style) ? (sample:WallSample,length:number,fraction:number)=>{
    // Cover the sill width and potential displacement within the door's bay.
    const side=Math.min(fraction-.04,.96-fraction,1.6/length), [outer,...holes]=rings;
    return [-1.3,-.4,.4,1.3].every(depth=>[fraction-side,fraction,fraction+side].every(f=>{
      const point=sample(f,depth);
      const inside=inRing(point,outer!)&&!holes.some(hole=>inRing(point,hole));
      return inside===(depth<0)&&!plazaObstructed(point);
    }))&&reachable(sample(fraction,0))&&reachable(sample(fraction,.8));
  } : undefined;
  // Generic low residential footprints still need a clear approach when the
  // cadastral map distinguishes neighbouring properties and their access lanes.
  const unclassifiedHome=style.kind==='residential'&&style.typology==='unknown'&&
    (style.groundFloorUse==='unknown'||style.groundFloorUse==='residential')&&
    style.floors<=2&&shortSpan>=4.5&&!!context.parcels?.length;
  const house=lift===undefined&&!footprint.stationEntrances?.length&&(houseTypology(style)||unclassifiedHome)
    ? houseApproach(footprint,owner,rings,{west:plan.west-110/m[0],east:plan.east+110/m[0],
        north:plan.north-110/m[1],south:plan.south+110/m[1]},context,baseY+FINISHED_FLOOR_OFFSET,
      point=>localGround(point,terrain,elevation)[1]) : undefined;
  const slopeApproach=lift===undefined&&(style.groundFloorUse==='retail'&&plazas.apron!==undefined ||
    (high-low>.65||house!==undefined)&&style.kind==='residential'&&
    (style.groundFloorUse==='residential'||style.groundFloorUse==='unknown'))
    ? {floor:baseY+FINISHED_FLOOR_OFFSET,character:entryCharacter(style,style.groundFloorUse,false),
      ground:(point:BuildingPoint)=>localGround(point,terrain,elevation)[1],
      ...(approachObstructed?{obstructed:approachObstructed}:{})} : undefined;
  const balconyCandidate=lift===undefined&&!footprint.stationEntrances?.length&&
    canPlanBalconies({...style,sourceKey:footprint.sourceKey});
  const access=chooseEntry(rings[0]!,roads,m,neighbours,lift===undefined?style.groundFloorUse:'unknown',plazas,footprint,
    house!==undefined&&houseTypology(style)&&style.height>=MIN_OCCUPIED_EAVE_METERS,
    partialPartyWall,clearApproach,slopeApproach,balconyCandidate,house);
  const {entrySetback,secondaryEntrance,inferredPublicEntrances,...facadeAccess}=access;
  const publicEntrances=lift===undefined&&style.kind==='civic'&&style.groundFloorUse==='public'&&!footprint.stationEntrances?.length
    ? planPublicEntrances(footprint,rings[0]!,local[0]!,m,access.partyWallEdges,inferredPublicEntrances) : [];
  const publicPrimary=publicEntrances.find(entrance=>entrance.primary);
  const stationEntrances: StationEntrance[] = [];
  for (const {id,position,width,forecourt,connected} of footprint.stationEntrances?.slice(0,L.maxStationEntrances)??[]) {
    const match=entranceWall(position,rings[0]!,m);
    if (!match) continue;
    const {edge,fraction}=match;
    const [x,,z]=local[0]![edge]!, [nextX,,nextZ]=local[0]![(edge+1)%local[0]!.length]!;
    const length=Math.hypot(nextX-x,nextZ-z);
    const fittedWidth=Math.min(width,2*(Math.min(fraction,1-fraction)*length-.16));
    if(fittedWidth<1.2||stationEntrances.some(entry=>entry.id===id||entry.edge===edge&&
      Math.abs(entry.fraction-fraction)*length<(entry.width+fittedWidth)/2+.12)) continue;
    stationEntrances.push({id,edge,fraction,width:fittedWidth,forecourt,...(connected?{connected}:{})});
  }
  return {
    id:footprint.id, sourceKey:footprint.sourceKey, outer:local[0]!, holes:local.slice(1), baseY,
    ...(footprint.savedDoorAliases?.length?{savedDoorAliases:footprint.savedDoorAliases}:{}),
    ...style,
    ...(lift===undefined?{}:{minHeightMeters:lift}),
    ...(footprint.parentFeatureId===undefined?{}:{parentFeatureId:footprint.parentFeatureId}),
    ...(hasDepression ? {foundationFloors:floorsByEdge} : {}),
    ...facadeAccess,
    ...(publicPrimary ? {publicEntrances,entryEdge:publicPrimary.edge,entryFraction:publicPrimary.fraction} : {
      ...(entrySetback===undefined?{}:{entrySetback}),...(secondaryEntrance?{secondaryEntrance}:{}),
    }),
    ...(stationEntrances.length ? {stationEntrances}:{}),
  };
}

/** Preserve massing, palette and height authority when changing mesh detail. */
export function buildingVisualStyle(footprint: BuildingFootprint, owner: BuildingPoint,
  local: readonly (readonly BuildingVertex[])[], high: number, low: number, shortSpan: number, reference=high) {
  const seed=buildingSeed(`${BUILDING_VERSION}/${footprint.id}`);
  const profile=skin(footprint,owner,seed), colors=palette[profile];
  const lift=footprint.minHeightMeters??0;
  const use=footprint.use??footprint.kind;
  const groundFloorUse=groundUse(footprint,use,footprint.typology??'unknown');
  // An unpartitioned low shop can have tall display windows and a parapet
  // within the measured envelope. Keep explicit storeys and facade finishes.
  const lowCaliforniaShop=lift===0&&groundFloorUse==='retail'&&footprint.regionCode==='US-CA'&&footprint.levels===null&&
    footprint.heightMeters!==null&&footprint.heightMeters>=3.3&&footprint.heightMeters<=5.8&&
    !footprint.roofSurveyed&&!footprint.surveyedRoofHeights;
  const californiaShopMasonry=lowCaliforniaShop&&!footprint.wallMaterial&&!footprint.wallStructure;
  const windowlessShaft=lift>=HIGH_RISE_MIN_HEIGHT_METERS&&footprint.levels===null&&footprint.heightMeters!==null&&
    slenderShaft(local[0]!,shortSpan,footprint.heightMeters-lift);
  const floors=windowlessShaft||lowCaliforniaShop?1:floorCount(footprint,seed);
  const heightAuthority=footprint.heightMeters!==null?'mapped':footprint.levels!==null&&!footprint.sourceKey.startsWith('zerana-synthetic-district/')?'levels':'estimated';
  // Keep the existing threshold on a ground volume. Only its tagged top
  // shares the higher overlying volume's datum.
  const sharedTop=lift===0&&footprint.heightMeters!==null&&footprint.heightReference!=='eave'&&!footprint.roofSurveyed&&
    Math.abs(reference-high)<=L.maxFoundationDropMeters ? reference-high : 0;
  const envelope=(footprint.heightMeters??(footprint.kind==='industrial'?Math.max(5,floors*3.3):floors*3.05+.5))-lift;
  const height=Math.max(lift ? L.minElevatedThicknessMeters : 1.8,Math.min(L.maxBuildingHeightMeters-lift,envelope+sharedTop));
  // BD TOPO measures its eave height from the lowest foot of a sloped building.
  const localHeight=footprint.heightReference==='eave'&&footprint.heightMeters!==null&&!footprint.roofProfile
    ? Math.max(1.8,height-(high-low)):height;
  const manhattan=inManhattan(...owner);
  const denseBlock=manhattan&&lift===0&&footprint.typology!=='house'&&
    footprint.typology!=='place-of-worship'&&footprint.typology!=='farm-building';
  const originalRoof=roof(footprint,local,shortSpan,denseBlock?'modern':profile,seed,localHeight);
  // Keep the ground floor usable where a measured pitch leaves room under the ridge.
  const roofLift=originalRoof.roofAuthority==='surveyed'&&originalRoof.height+originalRoof.roofHeight>=MIN_OCCUPIED_EAVE_METERS+.12
    ? Math.max(0,MIN_OCCUPIED_EAVE_METERS-originalRoof.height) : 0;
  const baselineRoof=roofLift ? {...originalRoof,height:MIN_OCCUPIED_EAVE_METERS,roofHeight:originalRoof.roofHeight-roofLift} : originalRoof;
  const districtShape=districtRoof(footprint,local,profile,seed,floors,baselineRoof);
  const typology=footprint.typology??(use==='residential'?(floors>=3?'apartment':'house'):'unknown');
  const canFitPlanes=footprint.surveyedRoofHeights&&canFitRoofPlanes(footprint);
  const canFit=canFitPlanes&&!footprint.roofHint;
  const church=canFit ? fitSurveyChurch(footprint,local[0]!) : null;
  const levels=canFit&&!church&&high-low<=1.6 ? facadeLevels({floors},districtShape.height,groundFloorUse) : null;
  const storeyStep=levels&&levels.rows>1 ? surveyedStoreyStep(footprint,local[0]!,levels.first,districtShape.height) : null;
  const minimumWingEave=levels?.rows===1 ? Math.min(districtShape.height,MIN_OCCUPIED_EAVE_METERS) : districtShape.height;
  const wings=canFit&&!church&&!storeyStep ? fitSurveyWings(footprint,local[0]!,districtShape.height,minimumWingEave) : null;
  const fittedStep=wings&&levels?.rows===1 ? fitSurveyStoreyFromWings(footprint,local[0]!,wings) : null;
  const fittedWings=church??fittedStep??wings;
  const planarFit=!fittedWings&&canFitPlanes ? fitSurveyRoof(footprint,local[0]!,districtShape.height,profile,storeyStep) : null;
  const fitted=fittedWings??planarFit;
  const buildingRoof=fitted||storeyStep ? {...districtShape,...fitted,...(storeyStep?{storeyStep,roofFitted:true as const}:{})} : districtShape;
  const section=buildingRoof.roofStyle==='gable'&&buildingRoof.roofAuthority==='surveyed'?footprint.roofSection:undefined;
  const roofSection=planarFit?.roofSection??(section&&roofLift
    ? [section[0],Math.max(0,section[1]*originalRoof.roofHeight-roofLift)/buildingRoof.roofHeight] as const : section);
  const limewash=districtShape!==baselineRoof && profile==='masonry' && footprint.kind==='residential' && (seed>>>6)%5<2;
  const {wallStructure,constructionYear}=footprint;
  const neighborhood=windowlessShaft?undefined:footprint.neighborhood;
  const traditional=constructionYear===undefined||constructionYear<1948;
  let regionalFinish:BuildingWallMaterial|undefined;
  if(wallStructure){
    // The survey describes the main walls. Most residential blockwork or brick
    // is rendered, while older stone and timber can remain visible.
    if(wallStructure==='stone')regionalFinish=traditional&&(seed>>>6)%4!==0?'stone':'plaster';
    else if(wallStructure==='brick')regionalFinish=traditional&&(seed>>>6)%3===0?'brick':'plaster';
    else if(wallStructure==='concrete')regionalFinish=use==='residential'?'plaster':'concrete';
    else regionalFinish=wallStructure;
  }
  const cityMasonry = denseBlock&&profile!=='modern' ? (floors<=9 ? 'brick' : 'stone') : undefined;
  const contextualFinish=cityMasonry??(californiaShopMasonry?'brick':neighborhood==='industrial'&&(use==='unknown'||use==='industrial')
    ? (seed%4===0?'concrete':'metal') : neighborhood==='residential'&&profile==='masonry'&&traditional ? 'plaster' : undefined);
  const wallMaterial=footprint.wallMaterial??regionalFinish??contextualFinish??(windowlessShaft?'metal':church||profile==='masonry'&&!limewash?'stone':
    profile==='modern'?'concrete':profile==='alpine'&&seed%2===0?'wood':'plaster');
  const workRoof=neighborhood==='industrial'&&contextualFinish==='metal'&&['flat','shed','gable'].includes(buildingRoof.roofStyle);
  const roofMaterial=footprint.roofMaterial??(workRoof?'metal':buildingRoof.roofStyle==='flat'||buildingRoof.roofStyle==='terrace'?'gravel':
    church&&profile==='loire'||buildingRoof.roofStyle==='mansard'||profile==='loire'&&seed%3!==0||
    districtShape!==baselineRoof&&(seed>>>11)%5===0?'slate':
      profile==='japanese'&&seed%3===0?'metal':'tile');
  const wallColors=wallMaterial==='brick'&&manhattan?[0xa1705a,0x985e48,0xb48468,0x8e6556,0xb0977e]:
    californiaShopMasonry?californiaShopBrick:
    footprint.wallMaterial||regionalFinish||contextualFinish||windowlessShaft||church ? wallsByMaterial[wallMaterial]??colors.walls :
    limewash ? palette.loire.walls : colors.walls;
  const roofColors=footprint.roofMaterial || workRoof || buildingRoof!==baselineRoof || buildingRoof.roofStyle==='mansard'
    ? roofsByMaterial[roofMaterial]??colors.roofs : colors.roofs;
  const wallColor=wallColors[seed%wallColors.length]!;
  const storefront=lift===0&&groundFloorUse==='retail';
  const country=footprint.countryCode??footprint.regionCode?.split('-')[0]??'';
  const storefrontLocale=storefrontLanguage[footprint.regionCode??'']??storefrontLanguage[country]??(manhattan?'en':'symbol');
  return {
    ...buildingRoof, floors:fittedStep?2:floors,...(windowlessShaft?{windowlessShaft:true as const}:{}),
    kind:footprint.kind, use, typology, groundFloorUse, roofMaterial, wallMaterial, profile, heightAuthority,
    ...(neighborhood===undefined?{}:{neighborhood}),
    wallMaterialAuthority:footprint.wallMaterial ? 'tagged' : 'estimated',
    roofMaterialAuthority:footprint.roofMaterial ? 'tagged' : 'estimated',
    ...(constructionYear===undefined?{}:{constructionYear}),
    ...(footprint.roofOrientation===undefined?{}:{roofOrientation:footprint.roofOrientation}),
    ...(footprint.roofDirectionDegrees===undefined?{}:{roofDirectionDegrees:footprint.roofDirectionDegrees}),
    ...(roofSection?{roofSection}:{}),
    ...(buildingRoof.roofStyle==='barrel'&&buildingRoof.roofAuthority==='surveyed'&&footprint.roofProfile
      ? {roofProfile:footprint.roofProfile}:{}),
    wallColor:neighborhood&&!manhattan&&!footprint.wallMaterial&&!wallStructure ? blockColor(owner,neighborhood,seed,wallColor) : wallColor,
    roofColor:roofColors[(seed>>>8)%roofColors.length]!, trimColor:colors.trim,
    ...(footprint.venue ? {venue:footprint.venue} : {}),
    ...(storefront ? {storefrontLocale,...(footprint.storefrontCategory ? {storefrontCategory:footprint.storefrontCategory} : {})} : {}),
  } as const;
}

/** Own exactly one building per geographic centre. A neighbouring cell never
 * regenerates half a facade. This stage consumes normalized, bounded inputs. */
export function buildBuildingPacket(
  terrain: TerrainCellPacket, footprints: readonly BuildingFootprint[], elevation?: TerrainHeightSource,
  context: BuildingContext = {},
): BuildingPacket {
  const n=2 ** terrain.id.level, centreU=(terrain.id.x+.5)/n, buildings: GeneratedBuilding[]=[];
  const north=terrain.id.y/n, south=(terrain.id.y+1)/n;
  const [mx,mz]=metricAt([centreU,Math.abs(north-.5)>Math.abs(south-.5) ? north : south]);
  // An owned footprint extends at most half its allowed span past its centre.
  // Include its approach clearance, even when the neighbour is owned elsewhere.
  const reach=L.maxFootprintSpanMeters/2+RESIDENTIAL_CLEARANCE_METERS+.01;
  const nearby={west:terrain.id.x/n-reach/mx,east:(terrain.id.x+1)/n+reach/mx,north:north-reach/mz,south:south+reach/mz};
  const plazaReach=reach+7;
  const plazaScope={west:terrain.id.x/n-plazaReach/mx,east:(terrain.id.x+1)/n+plazaReach/mx,
    north:north-plazaReach/mz,south:south+plazaReach/mz};
  const surveyed=pedestrianAreaQuery(context.pedestrianAreas??[],centreU,plazaScope);
  const mapped=pedestrianAreaQuery(context.mappedPlazas??[],centreU,plazaScope);
  const planting=surveyed&&pedestrianAreaQuery(context.pedestrianPlanting??[],centreU,plazaScope);
  const plazas:PlazaAccess={...(surveyed?{surveyed,apron:(point:BuildingPoint)=>surveyed(point)&&!planting?.(point)}:{}),
    ...(planting?{planting}:{}),
    ...(mapped?{mapped}:{})};
  const roads=roadContext(context.roadGraph,terrain,context.accessRoadGraph), seen=new Set<string>();
  const hasCrossings=roads.some(road=>road.crossing);
  const useCrossings=(footprint:BuildingFootprint)=>hasCrossings&&footprint.minHeightMeters===undefined&&
    (footprint.groundFloorUse==='retail'||footprint.typology==='shop');
  const gradeFor=buildingGradeSampler(([u,v])=>localGround([unwrap(u,centreU),v],terrain,elevation,true)[1]);
  const neighbourTops=new Map<NearbyBuilding,number>();
  const measuredNeighbourTop=(neighbour:NearbyBuilding):number=>{
    const {footprint,outer}=neighbour;
    if (footprint.heightMeters===null) return Infinity;
    if (!neighbourTops.has(neighbour)) {
      try {
        const ground=Math.max(...outer.map(p=>localGround(p,terrain,elevation,true)[1]));
        const grade=Math.max(ground,gradeFor(footprint,ground));
        const roof=footprint.heightReference==='eave' ? footprint.roofHeightMeters??3 : 0;
        neighbourTops.set(neighbour,grade+footprint.heightMeters+roof+.03);
      } catch { neighbourTops.set(neighbour,Infinity); }
    }
    return neighbourTops.get(neighbour)!;
  };
  const neighbours:NearbyBuilding[]=[];
  const candidates: {footprint: BuildingFootprint; outer: readonly BuildingPoint[]; holes: BuildingFootprint['holes'];
    box: Bounds; owner: BuildingPoint; metric: BuildingPoint; total: number}[]=[];
  for (const footprint of footprints) {
    if (footprint.outer.length<3||footprint.outer.length>L.maxOuterPoints) continue;
    const lift=footprint.minHeightMeters;
    if (lift!==undefined && (!Number.isFinite(lift)||lift<=0||footprint.heightMeters===null||
      !Number.isFinite(footprint.heightMeters)||footprint.heightMeters-lift<L.minElevatedThicknessMeters||
      footprint.heightMeters>L.maxBuildingHeightMeters)) continue;
    const box=bounds(footprint.outer,centreU);
    if (!overlaps(box,nearby)) continue;
    const owner=centre(box);
    const metric=metricAt(owner), width=(box.east-box.west)*metric[0], depth=(box.south-box.north)*metric[1];
    const total=footprint.holes.reduce((points,hole)=>points+hole.length,footprint.outer.length);
    // A footprint outside the geometry limits cannot supply a party wall.
    // A larger outline may enclose valid parts whose walls are still exposed.
    if (total>L.maxFootprintPoints||Math.min(width,depth)<L.minFootprintSpanMeters||
      Math.max(width,depth)>L.maxFootprintSpanMeters) continue;
    const x=Math.floor(wrap(owner[0])*n), y=Math.floor(owner[1]*n);
    const owned=x===terrain.id.x&&y===terrain.id.y;
    if (!owned&&lift!==undefined) continue;
    const outer=footprint.outer.map(([u,v]): BuildingPoint=>[unwrap(u,centreU),v]);
    const holes=footprint.holes.map(r=>r.map(([u,v]):BuildingPoint=>[unwrap(u,centreU),v]));
    if (!footprint.sourceKey.startsWith('zerana-synthetic') && landmarkConflict(footprint,outer,holes,box,owner)) continue;
    if (footprint.minHeightMeters===undefined) neighbours.push({id:footprint.id,footprint,outer,box,holes});
    if (owned&&(!context.housePreview||lift===undefined&&(footprint.kind==='residential'||
      footprint.typology==='garage'))) candidates.push({footprint,outer,holes,box,owner,metric,total});
  }
  const plazaObstacles:{id:string; box:Bounds; outer:readonly BuildingPoint[]; holes:BuildingFootprint['holes']}[]=[];
  const approachObstacles=(context.approachNeighbours??[]).flatMap(({id,outer,holes})=>{
    const box=bounds(outer,centreU);
    if(!overlaps(box,nearby))return [];
    const align=(ring:readonly BuildingPoint[]):BuildingPoint[]=>ring.map(([u,v])=>[unwrap(u,centreU),v]);
    return [{id,box,outer:align(outer),holes:holes.map(align)}];
  });
  if(mapped||surveyed||candidates.some(({footprint})=>useCrossings(footprint)||context.allowMappedEntrances!==false&&footprint.mappedEntrances?.length)){
    plazaObstacles.push(...neighbours);
    for(const {id,outer,holes} of context.plazaNeighbours??[]){
      const box=bounds(outer,centreU);
      if(!overlaps(box,plazaScope))continue;
      const align=(ring:readonly BuildingPoint[]):BuildingPoint[]=>ring.map(([u,v])=>[unwrap(u,centreU),v]);
      plazaObstacles.push({id,box,outer:align(outer),holes:holes.map(align)});
    }
  }
  candidates.sort((a,b)=>Number(a.footprint.minHeightMeters!==undefined)-Number(b.footprint.minHeightMeters!==undefined)||
    a.footprint.id.localeCompare(b.footprint.id)||a.footprint.sourceKey.localeCompare(b.footprint.sourceKey));
  let points=0, bytes=BUILDING_PACKET_HEADER_BYTES;
  const maxBuildings=context.housePreview?160:L.maxBuildingsPerCell;
  const maxPoints=context.housePreview?1600:L.maxCellPoints;
  const maxBytes=context.housePreview?320*1024:L.maxCellBytes;
  for (const {footprint,outer,holes,box,owner,metric:m,total} of candidates) {
    if (buildings.length>=maxBuildings) break;
    if (seen.has(footprint.id)) continue;
    seen.add(footprint.id);
    const rings=[outer,...holes];
    if (points+total>maxPoints) continue;
    const raised=footprint.minHeightMeters!==undefined;
    if (!raised && context.waterFootprints && wet(outer,box,context.waterFootprints)) continue;
    // Only a vehicle axis can veto a footprint. Paving widths are estimated,
    // and pedestrian paths can connect directly to an entrance.
    if (!raised && roads.some(line=>line.vehicleRoute&&(inRing(line.a,outer)||inRing(line.b,outer)||outer.some((a,i)=>
      crosses(a,outer[(i+1)%outer.length]!,line.a,line.b))))) continue;
    const crossingApproach=useCrossings(footprint);
    const clearance=crossingApproach ? 13 : footprint.kind==='residential' ? RESIDENTIAL_CLEARANCE_METERS : .3;
    const touch={west:box.west-clearance/m[0],east:box.east+clearance/m[0],north:box.north-clearance/m[1],south:box.south+clearance/m[1]};
    const adjacent=raised ? [] : neighbours.filter(n=>n.id!==footprint.id && overlaps(n.box,touch));
    const useMarkers=context.allowMappedEntrances!==false&&!!footprint.mappedEntrances?.length;
    const plazaObstructed=mapped||surveyed||useMarkers||crossingApproach ? (point:BuildingPoint)=>plazaObstacles.some(({id,box,outer,holes})=>
      id!==footprint.id&&box.west<=point[0]&&point[0]<=box.east&&box.north<=point[1]&&point[1]<=box.south&&
      inRing(point,outer)&&!holes.some(hole=>inRing(point,hole))) : undefined;
    const borderObstacles=!raised&&footprint.kind==='residential'
      ? approachObstacles.filter(n=>n.id!==footprint.id&&overlaps(n.box,touch)) : [];
    const approachObstructed=borderObstacles.length ? (point:BuildingPoint)=>borderObstacles.some(({outer,holes})=>
      inRing(point,outer)&&!holes.some(hole=>inRing(point,hole))) : undefined;
    const input=useMarkers ? footprint : footprint.mappedEntrances ? {...footprint,mappedEntrances:[]} : footprint;
    const result=makeBuilding(input,rings,terrain,elevation,owner,m,roads,adjacent,plazas,gradeFor,measuredNeighbourTop,
      plazaObstructed,approachObstructed,context);
    if (!result) continue;
    const size=buildingBytes(result);
    if (bytes+size>maxBytes) break;
    buildings.push(result);
    points+=total;
    bytes+=size;
  }
  return {schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings};
}
