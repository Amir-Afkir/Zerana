import { geodeticToEcef } from '../../geo/ecef.js';
import { geodeticRadians } from '../../geo/geodetic.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { ecefToThreeLocal } from '../../geo/three-frame.js';
import { meters } from '../../geo/units.js';
import { fraction, value } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import type { RoadCategory, RoadGraph } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import { inRing } from '../hydro/conditioned-elevation.js';
import type { HydroFootprint } from '../hydro/conditioned-elevation.js';
import type { TerrainHeightSource } from '../terrain/elevation-source.js';
import { sampleTerrainPoint } from '../terrain/surface-query.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import { BUILDING_LIMITS as L, BUILDING_VERSION, buildingPacketBytes, buildingSeed } from './model.js';
import type { BuildingFootprint, BuildingPacket, BuildingPoint, BuildingProfile, BuildingRoofMaterial,
  BuildingTypology, BuildingUse, BuildingVertex, BuildingWallMaterial, GeneratedBuilding, GroundFloorUse, RoofStyle } from './model.js';
import { pitchedRoofFrame } from './roof.js';

export { syntheticBuildingFootprints } from './synthetic.js';
export { buildingPacketBytes, validateBuildingPacket } from './model.js';

interface BuildingContext {
  readonly roadGraph?: RoadGraph;
  readonly waterFootprints?: readonly HydroFootprint[];
}
interface RoadLine {
  readonly a: BuildingPoint;
  readonly b: BuildingPoint;
  readonly vehicleRoute: boolean;
}
interface Bounds {
  readonly west: number;
  readonly east: number;
  readonly north: number;
  readonly south: number;
}

const palette = {
  masonry: { walls: [0xc6ac86, 0xd3bf9f, 0xb3a193, 0xc79a7d, 0xe2cfac], roofs: [0x434651, 0x67645d, 0x925b4d], trim: 0xefe3cf },
  coastal: { walls: [0xe9d9bd, 0xd6bea3, 0xe2bea7, 0xf1e0c6, 0xc48f76], roofs: [0xab745a, 0xa99177, 0xb08672], trim: 0xf3e6d0 },
  temperate: { walls: [0xb28e77, 0xd4c6aa, 0xaba89a, 0xd8ae87, 0xc29576], roofs: [0x655556, 0x74747b, 0x895749], trim: 0xe5dfce },
  modern: { walls: [0xb0a9a0, 0xb7bcb8, 0xcccbc3, 0x8e9a9e], roofs: [0x70706c, 0x797c7b, 0x626669], trim: 0xcac9c0 },
} as const;
const wallsByMaterial: Readonly<Partial<Record<BuildingWallMaterial, readonly number[]>>> = {
  brick: [0x9e6653, 0xbc8367, 0xa87c6b, 0xc29679], concrete: [0xb8b4a7, 0xaaa9a1, 0xc8c3b8],
  wood: [0x816650, 0xab825d, 0x796b5c], metal: [0xaba9a1, 0x8d999a, 0xb3b8b1], glass: [0x849799, 0x71858d, 0x8d969c],
};
const roofsByMaterial: Readonly<Partial<Record<BuildingRoofMaterial, readonly number[]>>> = {
  tile: [0x985e4b, 0x825443, 0xad7056], slate: [0x4d5058, 0x555363, 0x565b61],
  metal: [0x707981, 0x7a8388, 0x687578], concrete: [0x85837a, 0x787b75],
};
const wrap = (value: number): number => ((value % 1) + 1) % 1;
const unwrap = (value: number, near: number): number => value + Math.round(near - value);
const vehicleRoutes = new Set<RoadCategory>(['MOTORWAY','TRUNK','PRIMARY','SECONDARY','TERTIARY','STREET','SERVICE','TRACK']);

function bounds(points: readonly BuildingPoint[]): Bounds {
  let west=Infinity, east=-Infinity, north=Infinity, south=-Infinity;
  for (const [u,v] of points) {
    west=Math.min(west,u); east=Math.max(east,u); north=Math.min(north,v); south=Math.max(south,v);
  }
  return {west,east,north,south};
}

function centre(b: Bounds): BuildingPoint {
  return [(b.west + b.east) / 2, (b.north + b.south) / 2];
}

function overlaps(a: Bounds,b: Bounds): boolean {
  return a.west <= b.east && b.west <= a.east && a.north <= b.south && b.north <= a.south;
}

function localGround(point: BuildingPoint, terrain: TerrainCellPacket, elevation?: TerrainHeightSource): BuildingVertex {
  const n=2 ** terrain.id.level;
  const u=Math.max(terrain.id.x/n,Math.min((terrain.id.x+1)/n,point[0]));
  const v=Math.max(terrain.id.y/n,Math.min((terrain.id.y+1)/n,point[1]));
  const inside=u===point[0] && v===point[1];
  if (!inside && elevation) {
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
  const d=2 ** 49;
  const ground=sampleTerrainPoint({u:fraction(Math.round(u*d),d),v:fraction(Math.round(v*d),d)},terrain);
  if (inside) return ground;
  const p=unprojectMercator({u:point[0],v:point[1]});
  const reference=geodeticRadians(p.longitudeRad,p.latitudeRad,terrain.anchor.geodetic.ellipsoidHeightMeters);
  const [x,,z]=ecefToThreeLocal(geodeticToEcef(reference),terrain.anchor);
  return [x,ground[1],z];
}

function distanceToLine(p: BuildingPoint, line: RoadLine, m: BuildingPoint): number {
  const x=(p[0]-line.a[0])*m[0], y=(p[1]-line.a[1])*m[1];
  const dx=(line.b[0]-line.a[0])*m[0], dy=(line.b[1]-line.a[1])*m[1];
  const t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy || 1)));
  return Math.hypot(x-t*dx,y-t*dy);
}

function crosses(a: BuildingPoint,b: BuildingPoint,c: BuildingPoint,d: BuildingPoint): boolean {
  const turn=(a:BuildingPoint,b:BuildingPoint,c:BuildingPoint): number =>
    (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const ca=turn(a,b,c),da=turn(a,b,d),ac=turn(c,d,a),bc=turn(c,d,b);
  return (ca<=0&&da>=0||ca>=0&&da<=0)&&(ac<=0&&bc>=0||ac>=0&&bc<=0)&&overlaps(bounds([a,b]),bounds([c,d]));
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

function roadContext(graph: RoadGraph | undefined, terrain: TerrainCellPacket): readonly RoadLine[] {
  if (!graph) return [];
  const n=2 ** terrain.id.level, x=terrain.id.x/n, y=terrain.id.y/n, midpoint=x+.5/n;
  const m=metricAt([midpoint,y+.5/n]), dx=110/m[0], dy=110/m[1];
  const box={west:x-dx,east:x+1/n+dx,north:y-dy,south:y+1/n+dy};
  const roads: RoadLine[]=[];
  for (const edge of graph.edges) {
    const style=resolveRoadSurfaceStyle(edge.attributes);
    if (!style) continue;
    const a: BuildingPoint=[unwrap(value(edge.a.u),midpoint),value(edge.a.v)];
    const b: BuildingPoint=[unwrap(value(edge.b.u),a[0]),value(edge.b.v)];
    if (overlaps(box,bounds([a,b]))) roads.push({a,b,vehicleRoute:vehicleRoutes.has(edge.attributes.category)});
  }
  return roads;
}

function skin(footprint: BuildingFootprint, owner: BuildingPoint, seed: number): BuildingProfile {
  if (footprint.kind==='industrial'||footprint.typology==='office'||footprint.typology==='garage') return 'modern';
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
  return Math.max(1,Math.min(domestic ? 3 : 30,Math.round(footprint.heightMeters / 3.2)));
}

function roof(footprint: BuildingFootprint, local: readonly (readonly BuildingVertex[])[],
  footprintSpan: number, profile: BuildingProfile, seed: number, height: number,
): { roofStyle: RoofStyle; height: number; roofHeight: number; roofAuthority: NonNullable<GeneratedBuilding['roofAuthority']> } {
  const frame = pitchedRoofFrame(local[0]!,footprint.roofOrientation,footprint.roofDirectionDegrees);
  const supportsRidges = frame && local.length === 1 && height >= 3.5;
  const fallback = profile === 'modern' || !supportsRidges ? 'flat'
    : profile === 'coastal' ? (seed % 5 ? 'terrace' : 'hip') : (seed % 4 ? 'gable' : 'hip');
  const requested = footprint.roofHint ?? fallback;
  const requiresFrame = requested === 'gable' || requested === 'hip' || requested === 'pyramid' || requested === 'mansard';
  const unsupported = requiresFrame && !supportsRidges;
  const eaveHeight = footprint.heightMeters !== null && footprint.heightReference === 'eave';
  const span = frame?.span ?? footprintSpan;
  const naturalRise = requested === 'terrace' ? 0.39 : Math.min(requested === 'mansard' ? 4 : 2.9,span * .25,height * .27);
  const roofHeight = requested === 'flat' ? 0 : Math.min(requested === 'terrace' ? 1.2 : 30,eaveHeight ? 350 - height : height - 1.8,
    Math.max(0,footprint.roofHeightMeters ?? naturalRise));
  const wallHeight = eaveHeight ? height : Math.max(1.8,height - roofHeight);
  if (requested !== 'flat' && (roofHeight < .12 || unsupported)) {
    return { roofStyle: 'flat', height: wallHeight + roofHeight, roofHeight: 0,
      roofAuthority: footprint.roofHint ? 'simplified' : 'estimated' };
  }
  return { roofStyle: requested, height: wallHeight, roofHeight, roofAuthority: footprint.roofHint ? 'tagged' : 'estimated' };
}

function chooseEntry(outer: readonly BuildingPoint[], roads: readonly RoadLine[], m: BuildingPoint): number {
  let best=Infinity, selected=0;
  let bestMidpoint: BuildingPoint = [Infinity,Infinity];
  for (let i=0;i<outer.length;i++) {
    const a=outer[i]!,b=outer[(i+1)%outer.length]!;
    const length=Math.hypot((a[0]-b[0])*m[0],(a[1]-b[1])*m[1]);
    if (length<2) continue;
    const midpoint: BuildingPoint=[(a[0]+b[0])/2,(a[1]+b[1])/2];
    const distance=roads.reduce((best,line)=>Math.min(best,distanceToLine(midpoint,line,m)),60);
    const score=distance-Math.min(20,length)*.12;
    const tieBreak=midpoint[1]<bestMidpoint[1] || (midpoint[1]===bestMidpoint[1]&&midpoint[0]<bestMidpoint[0]);
    if (score<best-.001 || (Math.abs(score-best)<=.001&&tieBreak)) {
      best=score; selected=i; bestMidpoint=midpoint;
    }
  }
  return selected;
}

function makeBuilding(
  footprint: BuildingFootprint, rings: readonly (readonly BuildingPoint[])[],
  terrain: TerrainCellPacket, elevation: TerrainHeightSource | undefined,
  owner: BuildingPoint, m: BuildingPoint, roads: readonly RoadLine[],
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
  const seed=buildingSeed(`${BUILDING_VERSION}/${footprint.id}`);
  const profile=skin(footprint,owner,seed), colors=palette[profile];
  const floors=floorCount(footprint,seed);
  const heightAuthority=footprint.heightMeters!==null?'mapped':footprint.levels!==null&&!footprint.sourceKey.startsWith('zerana-synthetic-district/')?'levels':'estimated';
  const height=footprint.heightMeters??(footprint.kind==='industrial'?Math.max(5,floors*3.3):floors*3.05+.5);
  // BD TOPO measures its eave height from the lowest foot of a sloped building.
  const localHeight=footprint.heightReference==='eave'&&footprint.heightMeters!==null?Math.max(1.8,height-(high-low)):height;
  const plan=bounds(rings[0]!);
  const shortSpan=Math.min((plan.east-plan.west)*m[0],(plan.south-plan.north)*m[1]);
  const buildingRoof=roof(footprint,local,shortSpan,profile,seed,localHeight);
  const use=footprint.use??footprint.kind;
  const typology=footprint.typology??(use==='residential'?(floors>=3?'apartment':'house'):'unknown');
  const wallMaterial=footprint.wallMaterial??(profile==='masonry'?'stone':profile==='modern'?'concrete':'plaster');
  const roofMaterial=footprint.roofMaterial??(buildingRoof.roofStyle==='flat'||buildingRoof.roofStyle==='terrace'?'gravel':
    buildingRoof.roofStyle==='mansard'?'slate':'tile');
  const wallColors=footprint.wallMaterial ? wallsByMaterial[wallMaterial]??colors.walls : colors.walls;
  const roofColors=footprint.roofMaterial || buildingRoof.roofStyle==='mansard' ? roofsByMaterial[roofMaterial]??colors.roofs : colors.roofs;
  return {
    id:footprint.id, sourceKey:footprint.sourceKey, outer:local[0]!, holes:local.slice(1),
    baseY:high+.03, ...buildingRoof, floors,
    kind:footprint.kind, use, typology, groundFloorUse:groundUse(footprint,use,typology), roofMaterial, wallMaterial, profile, heightAuthority,
    ...(footprint.roofOrientation===undefined?{}:{roofOrientation:footprint.roofOrientation}),
    ...(footprint.roofDirectionDegrees===undefined?{}:{roofDirectionDegrees:footprint.roofDirectionDegrees}),
    wallColor:wallColors[seed%wallColors.length]!, roofColor:roofColors[(seed>>>8)%roofColors.length]!, trimColor:colors.trim,
    entryEdge:footprint.entryEdge??chooseEntry(rings[0]!,roads,m),
  };
}

/** Own exactly one building per geographic centre. A neighbouring cell never
 * regenerates half a facade. This stage consumes normalized, bounded inputs. */
export function buildBuildingPacket(
  terrain: TerrainCellPacket, footprints: readonly BuildingFootprint[], elevation?: TerrainHeightSource,
  context: BuildingContext = {},
): BuildingPacket {
  const n=2 ** terrain.id.level, centreU=(terrain.id.x+.5)/n, buildings: GeneratedBuilding[]=[];
  const roads=roadContext(context.roadGraph,terrain), seen=new Set<string>();
  const candidates: {footprint: BuildingFootprint; outer: readonly BuildingPoint[]; box: Bounds; owner: BuildingPoint}[]=[];
  for (const footprint of footprints) {
    if (footprint.outer.length<3||footprint.outer.length>L.maxOuterPoints) continue;
    const outer=footprint.outer.map(([u,v]): BuildingPoint=>[unwrap(u,centreU),v]);
    const box=bounds(outer), owner=centre(box);
    const x=Math.floor(wrap(owner[0])*n), y=Math.floor(owner[1]*n);
    if (x===terrain.id.x&&y===terrain.id.y) candidates.push({footprint,outer,box,owner});
  }
  candidates.sort((a,b)=>a.footprint.id.localeCompare(b.footprint.id)||a.footprint.sourceKey.localeCompare(b.footprint.sourceKey));
  let points=0;
  for (const {footprint,outer,box,owner} of candidates) {
    if (buildings.length>=L.maxBuildingsPerCell) break;
    if (seen.has(footprint.id)) continue;
    seen.add(footprint.id);
    const m=metricAt(owner), width=(box.east-box.west)*m[0], depth=(box.south-box.north)*m[1];
    if (Math.min(width,depth)<L.minFootprintSpanMeters||Math.max(width,depth)>L.maxFootprintSpanMeters) continue;
    const rings=[outer,...footprint.holes.map(r=>r.map(([u,v]): BuildingPoint=>[unwrap(u,centreU),v]))];
    const total=rings.reduce((sum,r)=>sum+r.length,0);
    if (total>L.maxFootprintPoints||points+total>L.maxCellPoints) continue;
    if (context.waterFootprints && wet(outer,box,context.waterFootprints)) continue;
    // Only a vehicle axis can veto a footprint. Paving widths are estimated,
    // and pedestrian paths can connect directly to an entrance.
    if (roads.some(line=>line.vehicleRoute&&(inRing(line.a,outer)||inRing(line.b,outer)||outer.some((a,i)=>
      crosses(a,outer[(i+1)%outer.length]!,line.a,line.b))))) continue;
    const result=makeBuilding(footprint,rings,terrain,elevation,owner,m,roads);
    if (!result) continue;
    buildings.push(result); points+=total;
    if (buildingPacketBytes({schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings})>L.maxCellBytes) {
      buildings.pop();
      break;
    }
  }
  return {schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings};
}
