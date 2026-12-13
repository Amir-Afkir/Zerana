import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import { validStoreyStepHeight } from './storeys.js';
import { splitStoreyStep } from './storey-step.js';

export type BuildingPoint = readonly [u: number, v: number];
export type BuildingVertex = readonly [x: number, groundY: number, z: number];
export type BuildingKind = 'residential' | 'commercial' | 'industrial' | 'civic';
const buildingProfiles = ['masonry', 'coastal', 'temperate', 'modern', 'loire', 'maghreb', 'japanese', 'alpine', 'makkah'] as const;
export type BuildingProfile = typeof buildingProfiles[number];
const buildingNeighborhoods = ['compact','residential','industrial','commercial'] as const;
export type BuildingNeighborhood = typeof buildingNeighborhoods[number];
export const neighborhoodBaySpacing = (neighborhood?: BuildingNeighborhood): number =>
  neighborhood==='compact' ? .88 : neighborhood==='residential' ? 1.12 : neighborhood==='industrial' ? 1.25 : 1;
export type BuildingUse = 'residential' | 'commercial' | 'industrial' | 'religious' | 'education' |
  'healthcare' | 'civic' | 'transport' | 'recreation' | 'agricultural' | 'cultural' | 'utility' | 'mixed' | 'unknown';
export type BuildingTypology = 'house' | 'terraced' | 'apartment' | 'shop' | 'office' | 'hotel' | 'warehouse' |
  'workshop' | 'institutional' | 'place-of-worship' | 'station' | 'recreation-hall' | 'farm-building' | 'garage' | 'shed' | 'unknown';
export type GroundFloorUse = 'residential' | 'retail' | 'office' | 'lobby' | 'loading' | 'public' | 'service' | 'unknown';
export const storefrontCategories = ['general','dining','cafe','bakery','grocer','apparel','books','flowers','salon'] as const;
export type StorefrontCategory = typeof storefrontCategories[number];
export const storefrontLocales = ['symbol','fr','en','es','ar','ja','pt'] as const;
export type StorefrontLocale = typeof storefrontLocales[number];
export type BuildingWallMaterial = 'stone' | 'plaster' | 'brick' | 'concrete' | 'wood' | 'metal' | 'glass';
export type BuildingRoofMaterial = 'tile' | 'slate' | 'metal' | 'concrete' | 'gravel';
export const profiledRoofStyles = ['shed','half-hip','gambrel','saltbox','butterfly','sawtooth','barrel'] as const;
export const roofStyles = ['gable','hip','flat','terrace','pyramid','mansard',...profiledRoofStyles] as const;
export type RoofStyle = typeof roofStyles[number];
export type RoofOrientation = 'along' | 'across';

export const BUILDING_VERSION = 'procedural-buildings-v1';
export const HIGH_RISE_MIN_HEIGHT_METERS = 42;
export const BUILDING_LIMITS = Object.freeze({
  maxOuterPoints: 96, maxFootprintPoints: 96, maxCellPoints: 384, maxBuildingsPerCell: 48,
  maxBuildingHeightMeters: 1024, maxStoreys: 480, minElevatedThicknessMeters: .12,
  // 8 movable items + 5 stations per dwelling. Additional partitions and
  // furnishings share a second pool, independent of the order of entry.
  interiorPropsPerBuilding: 13, extraInteriorPropsPerCell: 256,
  maxStairCollisionTrianglesPerCell: 3072,
  maxEntryRisers: 5,
  maxPortalsPerBuilding: 3,
  maxPublicEntrances: 8,
  maxPublicPortalsPerBuilding: 4,
  maxStationEntrances: 11,
  maxGardenWallTrianglesPerBuilding: 54,
  maxCellBytes: 80 * 1024, minFootprintSpanMeters: .4, maxFootprintSpanMeters: 192, maxFoundationDropMeters: 24,
});

export const BUILDING_USE_COLORS: Readonly<Record<BuildingUse, number>> = Object.freeze({
  residential: 0xf5deb2, commercial: 0x0072bf, industrial: 0x808080, religious: 0x9400d4,
  education: 0x2e8c57, healthcare: 0xcc0000, civic: 0x000080, transport: 0xff8c00,
  recreation: 0x00bfbf, agricultural: 0x8a4512, cultural: 0xffbfcc, utility: 0x666666,
  mixed: 0x9878a2, unknown: 0x999999,
});

export interface BuildingSemantics {
  readonly venue?: 'town-hall' | 'hospital';
  readonly typology?: BuildingTypology;
  readonly use?: BuildingUse;
  readonly groundFloorUse?: GroundFloorUse;
  readonly storefrontCategory?: StorefrontCategory;
  readonly wallMaterial?: BuildingWallMaterial;
  readonly roofMaterial?: BuildingRoofMaterial;
  readonly constructionYear?: number;
}

interface RoofAxis {
  readonly roofOrientation?: RoofOrientation;
  readonly roofDirectionDegrees?: number;
  /** Across-slope ridge location and far eave height, as fractions of span and rise. */
  readonly roofSection?: readonly [ridge: number, farEave: number];
  /** Surveyed height fractions at evenly spaced stations across an arched roof. */
  readonly roofProfile?: readonly number[];
}

export interface RoofHeightGrid {
  readonly columns: number;
  readonly rows: number;
  /** Decimetres, in rows from north to south. */
  readonly heights: Uint8Array;
}

export interface SurveyRoofHeightGrid extends RoofHeightGrid {
  readonly bounds: readonly [west: number, north: number, east: number, south: number];
}

export type WallStation = readonly [edge:number, fraction:number];

/** The lower outline follows the source perimeter from start to end. */
export interface BuildingStoreyStep {
  readonly start: WallStation;
  readonly end: WallStation;
  readonly height: number;
  /** One interior corner, normalized within the outline's x/z bounds. */
  readonly corner?: BuildingPoint;
  /** Surveyed coverage over the lower eave. An ordinary podium is flat. */
  readonly lowerRoof?: BuildingRoofWing & { readonly wings?: BuildingRoofWings };
}

export interface BuildingRoofTower {
  /** Position in the same normalized roof frame as the nave. */
  readonly center: BuildingPoint;
  readonly width: number;
  /** Heights above the rendered ground-floor datum. */
  readonly eave: number;
  readonly peak: number;
}

export interface BuildingRoofWing {
  readonly style: 'flat'|'gable'|'hip'|'shed';
  readonly direction: number;
  /** Eave offset above the shared facade height. */
  readonly eave: number;
  readonly rise: number;
}

export interface BuildingRoofWings {
  readonly start: WallStation;
  readonly end: WallStation;
  readonly wings: readonly [BuildingRoofWing,BuildingRoofWing];
}

export interface MappedEntrancePoint {
  readonly id: string;
  readonly kind: 'main' | 'yes' | 'home' | 'garage';
  readonly position: BuildingPoint;
}

export interface SecondaryEntrance {
  readonly id: string;
  readonly edge: number;
  readonly fraction: number;
  readonly setback: number;
  readonly service: boolean;
}

export interface StationEntranceObservation {
  readonly id: string;
  readonly position: BuildingPoint;
  readonly width: number;
  readonly forecourt: boolean;
  readonly connected?: true;
}

export interface StationEntrance extends Omit<StationEntranceObservation, 'position'> {
  readonly edge: number;
  readonly fraction: number;
}

export interface PublicEntranceObservation {
  readonly id: string;
  readonly position: BuildingPoint;
  readonly width: number;
  readonly authority: 'observed' | 'estimated';
  readonly primary?: true;
}

export interface PublicEntrance extends Omit<PublicEntranceObservation, 'position'> {
  readonly edge: number;
  readonly fraction: number;
}

export function validPublicEntrance(entry: Omit<PublicEntranceObservation, 'position'>): boolean {
  return !!entry&&typeof entry.id==='string'&&/^[a-z0-9-]{1,28}$/.test(entry.id)&&
    Number.isFinite(entry.width)&&entry.width>=.93&&entry.width<=3&&
    (entry.authority==='observed'||entry.authority==='estimated')&&
    (entry.primary===undefined||entry.primary===true);
}

export interface BuildingFootprint extends BuildingSemantics, RoofAxis {
  readonly id: string;
  readonly savedDoorAliases?: readonly string[];
  readonly featureId?: string;
  readonly parentFeatureId?: string;
  /** Source height to the underside. The tagged height still measures the top from grade. */
  readonly minHeightMeters?: number;
  /** Representative perimeter points of a complete source parent. */
  readonly gradeOutline?: readonly BuildingPoint[];
  readonly countryCode?: string;
  readonly regionCode?: string;
  readonly neighborhood?: BuildingNeighborhood;
  /** Structural material from cadastral evidence. Cladding is chosen separately. */
  readonly wallStructure?: BuildingWallMaterial;
  readonly sourceKey: string;
  readonly outer: readonly BuildingPoint[];
  readonly holes: readonly (readonly BuildingPoint[])[];
  readonly kind: BuildingKind;
  readonly heightMeters: number | null;
  readonly heightReference?: 'total' | 'eave';
  readonly levels: number | null;
  readonly roofHint?: RoofStyle;
  readonly roofHeightMeters?: number;
  readonly roofPitchDegrees?: number;
  readonly roofSurveyed?: true;
  readonly surveyedRoofHeights?: SurveyRoofHeightGrid;
  readonly church?: true;
  readonly entryEdge?: number;
  readonly mappedEntrances?: readonly MappedEntrancePoint[];
  readonly publicEntrances?: readonly PublicEntranceObservation[];
  readonly stationEntrances?: readonly StationEntranceObservation[];
}

export interface GeneratedBuilding extends BuildingSemantics, RoofAxis {
  readonly id: string;
  readonly savedDoorAliases?: readonly string[];
  readonly parentFeatureId?: string;
  readonly minHeightMeters?: number;
  readonly sourceKey: string;
  readonly outer: readonly BuildingVertex[];
  readonly holes: readonly (readonly BuildingVertex[])[];
  /** Lower support elevations on edges with a depression inside the span. */
  readonly foundationFloors?: readonly (readonly (number | null)[])[];
  readonly baseY: number;
  readonly height: number;
  readonly roofHeight: number;
  readonly floors: number;
  readonly windowlessShaft?: true;
  readonly kind: BuildingKind;
  readonly profile: BuildingProfile;
  readonly neighborhood?: BuildingNeighborhood;
  readonly roofStyle: RoofStyle;
  readonly roofFitted?: true;
  readonly storeyStep?: BuildingStoreyStep;
  readonly roofTower?: BuildingRoofTower;
  readonly roofWings?: BuildingRoofWings;
  readonly roofAuthority?: 'tagged' | 'estimated' | 'surveyed' | 'simplified';
  readonly wallColor: number;
  readonly roofColor: number;
  readonly trimColor: number;
  readonly entryEdge: number;
  readonly entryBlocked?: true;
  readonly entryFraction?: number;
  /** Estimated clear depth at the front entrance, in metres. */
  readonly entrySetback?: number;
  readonly secondaryEntrance?: SecondaryEntrance;
  readonly publicEntrances?: readonly PublicEntrance[];
  readonly stationEntrances?: readonly StationEntrance[];
  readonly publicCrossing?: true;
  readonly publicExit?: Readonly<{edge:number;fraction:number;setback:number}>;
  readonly shopFrontEdges?: readonly number[];
  readonly partyWallEdges?: readonly number[];
  /** Exposed wall, clear space to nearby volumes in metres, and evidence of public frontage. */
  readonly balconyFrontages?: readonly (readonly [edge: number, depth: number, publicFront: boolean])[];
  /** Height of a mapped neighbour on a partially exposed party wall, relative to baseY. */
  readonly partyWallHeights?: readonly (readonly [edge: number, height: number])[];
  readonly garageAccess?: { readonly edge: number; readonly fraction: number; readonly decorative?: true };
  readonly houseAccess?: {
    readonly entry: 'observed' | 'footpath' | 'frontage' | 'generated' | 'blocked';
    readonly garage: 'observed' | 'driveway' | 'blocked' | 'ambiguous' | 'volume-only' | 'undetermined';
    readonly footpathMeters?: number;
    readonly drivewayMeters?: number;
    readonly parcel?: 'observed';
  };
  readonly wallMaterialAuthority?: 'tagged' | 'estimated';
  readonly roofMaterialAuthority?: 'tagged' | 'estimated';
  readonly storefrontLocale?: StorefrontLocale;
  readonly heightAuthority: 'mapped' | 'levels' | 'estimated';
}

export interface BuildingPacket {
  readonly schema: typeof BUILDING_VERSION;
  readonly terrainSourceId: string;
  readonly buildings: readonly GeneratedBuilding[];
}

export function isHighRise(building: Pick<GeneratedBuilding, 'height' | 'minHeightMeters' | 'floors' | 'windowlessShaft'>): boolean {
  return building.floors>=3 && !building.windowlessShaft && building.height+(building.minHeightMeters??0)>=HIGH_RISE_MIN_HEIGHT_METERS;
}

/** Stable scope-local choices rather than per-frame or arrival-order randomness. */
export function buildingSeed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export function buildingBytes(b: GeneratedBuilding): number {
  return 512 + (b.constructionYear===undefined?0:8) + (b.entrySetback===undefined?0:8) + (b.entryBlocked?8:0) +
    ((b.shopFrontEdges?.length ?? 0) + (b.partyWallEdges?.length ?? 0)) * 8 +
    (b.storefrontCategory===undefined?0:24) + (b.storefrontLocale===undefined?0:16) +
    (b.partyWallHeights?.length??0)*24 + (b.windowlessShaft?4:0) +
    (b.balconyFrontages?.length??0)*24 +
    (b.parentFeatureId?.length ?? 0) * 2 + (b.minHeightMeters===undefined?0:8) +
    (b.garageAccess ? 32 : 0) + (b.secondaryEntrance ? 64 : 0) + (b.roofSection ? 32 : 0) + (b.id.length + b.sourceKey.length) * 2
    + (b.roofFitted ? 16 : 0) + (b.storeyStep ? 96+(b.storeyStep.corner ? 32 : 0)+
      (b.storeyStep.lowerRoof ? 64+(b.storeyStep.lowerRoof.wings ? 160 : 0) : 0) : 0)
    + (b.roofTower ? 96 : 0) + (b.roofWings ? 160 : 0)
    + (b.publicExit?64:0) + (b.publicCrossing?8:0) + (b.roofProfile ? 32+b.roofProfile.length*8 : 0)
    + ((b.stationEntrances?.length??0)+(b.publicEntrances?.length??0))*96
    + (b.houseAccess?80:0)
    + (b.savedDoorAliases??[]).reduce((bytes, key) => bytes + 32 + key.length * 2, 0)
    + (b.foundationFloors ?? []).reduce((bytes, ring) => bytes + 32 + ring.length * 16, 0)
    + 48 * (b.outer.length + b.holes.reduce((count, ring) => count + ring.length, 0));
}

export function buildingFoundationBottom(building: GeneratedBuilding, ring: number, edge: number,
  ground: number, overlap: number): number {
  if (building.minHeightMeters !== undefined) return building.baseY;
  const floor = building.foundationFloors?.[ring]?.[edge] ?? ground;
  return Math.min(building.baseY, Math.min(ground, floor) - overlap);
}

export const BUILDING_PACKET_HEADER_BYTES = 256;

function validStoreyStep(b: GeneratedBuilding): boolean {
  const step=b.storeyStep;
  if(step===undefined)return true;
  const valid=b.roofFitted===true && b.minHeightMeters===undefined && !b.holes.length && b.floors>=2 && !!step &&
    validStoreyStepHeight(step.height,b.height) &&
    (step.corner===undefined||Array.isArray(step.corner)&&step.corner.length===2&&
      step.corner.every(value=>Number.isFinite(value)&&value>0&&value<1)) &&
    validRoofCut(step,b.outer.length);
  if(!valid)return false;
  const lower=step.lowerRoof;
  return lower===undefined||!step.corner&&validWingProfile(lower)&&step.height+lower.eave+lower.rise<b.height&&
    (lower.wings===undefined||validWingPair(lower.wings,splitStoreyStep(b.outer,step).lower.ring.length,lower.rise));
}

function validRoofTower(b:GeneratedBuilding):boolean {
  const tower=b.roofTower;
  if(tower===undefined)return true;
  return !!tower && b.roofFitted===true && b.roofStyle==='gable' && b.roofAuthority==='surveyed' &&
    b.typology==='place-of-worship' && b.roofDirectionDegrees!==undefined && !b.storeyStep &&
    Array.isArray(tower.center) && tower.center.length===2 && tower.center.every(p=>Number.isFinite(p)&&p>0&&p<1) &&
    Number.isFinite(tower.width) && tower.width>=3 && tower.width<=10 &&
    Number.isFinite(tower.eave) && tower.eave>=b.height && Number.isFinite(tower.peak) &&
    tower.peak>=tower.eave+2 && tower.peak<=BUILDING_LIMITS.maxBuildingHeightMeters;
}

function validRoofWings(b:GeneratedBuilding):boolean {
  const roof=b.roofWings;
  if(roof===undefined)return true;
  return !!roof && b.roofFitted===true && b.roofAuthority==='surveyed' && !b.holes.length && !b.storeyStep && !b.roofTower &&
    validWingPair(roof,b.outer.length,b.roofHeight);
}
function validRoofCut(cut:Pick<BuildingStoreyStep,'start'|'end'>,edges:number):boolean {
  return !!cut&&[cut.start,cut.end].every(station=>Array.isArray(station)&&station.length===2&&Number.isInteger(station[0])&&
    station[0]>=0&&station[0]<edges&&station[1]>=0&&station[1]<1)&&cut.start[0]!==cut.end[0];
}
function validWingPair(roof:BuildingRoofWings,edges:number,rise:number):boolean {
  return validRoofCut(roof,edges)&&Array.isArray(roof.wings)&&roof.wings.length===2&&
    roof.wings.every(validWingProfile)&&Math.abs(rise-Math.max(...roof.wings.map(wing=>wing.eave+wing.rise)))<1e-8;
}
function validWingProfile(wing:BuildingRoofWing):boolean {
  return !!wing&&['flat','gable','hip','shed'].includes(wing.style)&&
    Number.isFinite(wing.eave)&&wing.eave>=0&&
    Number.isFinite(wing.direction)&&wing.direction>=0&&wing.direction<360&&
    Number.isFinite(wing.rise)&&(wing.style==='flat'?wing.rise===0:wing.rise>=.12);
}
export function buildingPacketBytes(packet: BuildingPacket): number {
  return packet.buildings.reduce((bytes, b) => bytes + buildingBytes(b), BUILDING_PACKET_HEADER_BYTES);
}

export function fitBuildingPacket(packet: BuildingPacket, budgetBytes: number): BuildingPacket | null {
  let bytes = BUILDING_PACKET_HEADER_BYTES;
  const buildings = packet.buildings.filter(building => {
    const size = buildingBytes(building);
    if (bytes + size > budgetBytes) return false;
    bytes += size;
    return true;
  });
  return buildings.length ? { ...packet, buildings } : null;
}

export function validateBuildingPacket(packet: BuildingPacket, terrain: TerrainCellPacket): void {
  const fail = (): never => { throw new Error('BUILDING_PACKET_CONTRACT'); };
  if (!packet || packet.schema!==BUILDING_VERSION || packet.terrainSourceId!==terrain.sourceId ||
    !Array.isArray(packet.buildings) || packet.buildings.length>BUILDING_LIMITS.maxBuildingsPerCell) fail();
  const ids=new Set<string>();
  const min=terrain.bounds.min, max=terrain.bounds.max, radius=BUILDING_LIMITS.maxFootprintSpanMeters;
  let cellPoints=0;
  for (const b of packet.buildings) {
    const lifted=b?.minHeightMeters!==undefined;
    const offset=b?.minHeightMeters??0;
    if (!b||typeof b.id!=='string'||!b.id||b.id.length>256||ids.has(b.id)||typeof b.sourceKey!=='string'||
      !b.sourceKey||b.sourceKey.length>320||!Array.isArray(b.outer)||!Array.isArray(b.holes)||
      (b.houseAccess!==undefined&&(!b.houseAccess||
        !['observed','footpath','frontage','generated','blocked'].includes(b.houseAccess.entry)||
        !['observed','driveway','blocked','ambiguous','volume-only','undetermined'].includes(b.houseAccess.garage)||
        (b.houseAccess.parcel!==undefined&&b.houseAccess.parcel!=='observed')||
        [b.houseAccess.footpathMeters,b.houseAccess.drivewayMeters].some(n=>
          n!==undefined&&(!Number.isFinite(n)||n<=0||n>120))))||
      (b.savedDoorAliases!==undefined&&(!Array.isArray(b.savedDoorAliases)||b.savedDoorAliases.length>23||
        b.savedDoorAliases.some(key=>typeof key!=='string'||!key||key.length>384||/[\u0000-\u001f\u007f]/.test(key))))||
      b.outer.length<3||b.outer.length>BUILDING_LIMITS.maxOuterPoints||
      !Number.isInteger(b.entryEdge)||b.entryEdge<0||b.entryEdge>=b.outer.length||
      (b.entryFraction!==undefined&&(!Number.isFinite(b.entryFraction)||b.entryFraction<0||b.entryFraction>1))||
      (b.entryBlocked!==undefined&&(b.entryBlocked!==true||lifted||b.kind!=='residential'))||
      (b.entrySetback!==undefined&&(!Number.isFinite(b.entrySetback)||b.entrySetback<0||b.entrySetback>2))||
      (b.publicEntrances!==undefined&&(lifted||b.kind!=='civic'||b.groundFloorUse!=='public'||
        !Array.isArray(b.publicEntrances)||!b.publicEntrances.length||b.publicEntrances.length>BUILDING_LIMITS.maxPublicEntrances||
        new Set(b.publicEntrances.map(entry=>entry?.id)).size!==b.publicEntrances.length||
        b.publicEntrances.filter(entry=>entry?.primary).length!==1||
        !b.publicEntrances.some(entry=>entry?.primary&&entry.edge===b.entryEdge&&entry.fraction===b.entryFraction)||
        b.publicEntrances.some(entry=>!entry||!validPublicEntrance(entry)||
          !Number.isInteger(entry.edge)||entry.edge<0||entry.edge>=b.outer.length||
          !Number.isFinite(entry.fraction)||entry.fraction<=0||entry.fraction>=1||
          b.partyWallEdges?.includes(entry.edge))))||
      (b.secondaryEntrance!==undefined&&(!b.secondaryEntrance||lifted||
        typeof b.secondaryEntrance.id!=='string'||!/^(?:\d{1,20}|service)$/.test(b.secondaryEntrance.id)||
        typeof b.secondaryEntrance.service!=='boolean'||b.secondaryEntrance.edge===b.entryEdge||
        !Number.isInteger(b.secondaryEntrance.edge)||b.secondaryEntrance.edge<0||b.secondaryEntrance.edge>=b.outer.length||
        b.partyWallEdges?.includes(b.secondaryEntrance.edge)||!Number.isFinite(b.secondaryEntrance.fraction)||
        b.secondaryEntrance.fraction<=0||b.secondaryEntrance.fraction>=1||!Number.isFinite(b.secondaryEntrance.setback)||
        b.secondaryEntrance.setback<0||b.secondaryEntrance.setback>2))||
      (b.publicCrossing!==undefined&&(b.publicCrossing!==true||!b.publicExit))||
      (b.stationEntrances!==undefined&&(lifted||b.typology!=='station'||!Array.isArray(b.stationEntrances)||
        !b.stationEntrances.length||b.stationEntrances.length>BUILDING_LIMITS.maxStationEntrances||
        new Set(b.stationEntrances.map(entry=>entry?.id)).size!==b.stationEntrances.length||
        b.stationEntrances.some(entry=>!entry||typeof entry.id!=='string'||!/^[a-z0-9-]{1,28}$/.test(entry.id)||
          !Number.isInteger(entry.edge)||entry.edge<0||entry.edge>=b.outer.length||
          !Number.isFinite(entry.fraction)||entry.fraction<=0||entry.fraction>=1||
          !Number.isFinite(entry.width)||entry.width<1.2||entry.width>4||typeof entry.forecourt!=='boolean'||
          (entry.connected!==undefined&&entry.connected!==true))))||
      (b.publicExit!==undefined&&(!b.publicExit||lifted||b.groundFloorUse!=='retail'||b.garageAccess!==undefined||
        !Number.isInteger(b.publicExit.edge)||b.publicExit.edge<0||b.publicExit.edge>=b.outer.length||
        b.publicExit.edge===b.entryEdge||b.publicExit.edge===b.secondaryEntrance?.edge||b.partyWallEdges?.includes(b.publicExit.edge)||
        !Number.isFinite(b.publicExit.fraction)||b.publicExit.fraction<=0||b.publicExit.fraction>=1||
        !Number.isFinite(b.publicExit.setback)||b.publicExit.setback<0||b.publicExit.setback>2))||
      (b.shopFrontEdges!==undefined && (!Array.isArray(b.shopFrontEdges)||b.shopFrontEdges.length>=b.outer.length||
        b.groundFloorUse!=='retail'||new Set(b.shopFrontEdges).size!==b.shopFrontEdges.length||
        b.shopFrontEdges.some((edge:number)=>!Number.isInteger(edge)||edge<0||edge>=b.outer.length||edge===b.entryEdge)))||
      (b.partyWallEdges!==undefined && (!Array.isArray(b.partyWallEdges)||b.partyWallEdges.length>b.outer.length||
        new Set(b.partyWallEdges).size!==b.partyWallEdges.length||
        b.partyWallEdges.some(edge=>!Number.isInteger(edge)||edge<0||edge>=b.outer.length)))||
      (b.balconyFrontages!==undefined && (!Array.isArray(b.balconyFrontages)||b.balconyFrontages.length>b.outer.length||
        b.balconyFrontages.some(row=>!Array.isArray(row)||row.length!==3||!Number.isInteger(row[0])||row[0]<0||row[0]>=b.outer.length||
          !Number.isFinite(row[1])||row[1]<0||row[1]>4||typeof row[2]!=='boolean'||b.partyWallEdges?.includes(row[0]))||
        new Set(b.balconyFrontages.map(row=>row[0])).size!==b.balconyFrontages.length))||
      (b.partyWallHeights!==undefined && (!Array.isArray(b.partyWallHeights)||b.partyWallHeights.length>b.outer.length||
        b.partyWallHeights.some(row=>!Array.isArray(row)||row.length!==2||!b.partyWallEdges?.includes(row[0])||
          !Number.isFinite(row[1])||row[1]<=0||row[1]>=b.height)||
        new Set(b.partyWallHeights.map(row=>row[0])).size!==b.partyWallHeights.length))||
      (b.garageAccess!==undefined && (!b.garageAccess||b.kind!=='residential'&&b.typology!=='garage'||
        (b.garageAccess.decorative!==undefined&&b.garageAccess.decorative!==true)||
        !Number.isInteger(b.garageAccess.edge)||b.garageAccess.edge<0||b.garageAccess.edge>=b.outer.length||
        b.partyWallEdges?.includes(b.garageAccess.edge)||!Number.isFinite(b.garageAccess.fraction)||
        b.garageAccess.fraction<=0||b.garageAccess.fraction>=1))||
      (b.venue!==undefined&&!['town-hall','hospital'].includes(b.venue))||
      (b.storefrontCategory!==undefined&&(lifted||b.groundFloorUse!=='retail'||!storefrontCategories.includes(b.storefrontCategory)))||
      (b.storefrontLocale!==undefined&&(lifted||b.groundFloorUse!=='retail'||!storefrontLocales.includes(b.storefrontLocale)))||
      (b.parentFeatureId!==undefined&&(typeof b.parentFeatureId!=='string'||!/^\d{1,20}$/.test(b.parentFeatureId)))||
      (lifted&&(!Number.isFinite(offset)||offset<=0||b.foundationFloors!==undefined||
        b.garageAccess!==undefined||b.shopFrontEdges!==undefined))||
      !Number.isInteger(b.floors)||b.floors<1||b.floors>BUILDING_LIMITS.maxStoreys||
      (b.windowlessShaft!==undefined&&(b.windowlessShaft!==true||b.floors!==1))||
      !Number.isFinite(b.baseY)||!Number.isFinite(b.height)||b.height<(lifted?BUILDING_LIMITS.minElevatedThicknessMeters:1.8)||
      !Number.isFinite(b.roofHeight)||b.roofHeight<0||b.roofHeight>30||
      b.height+b.roofHeight+offset>BUILDING_LIMITS.maxBuildingHeightMeters+1e-8||
      !['residential','commercial','industrial','civic'].includes(b.kind)||
      !buildingProfiles.includes(b.profile)||
      (b.neighborhood!==undefined&&!buildingNeighborhoods.includes(b.neighborhood))||
      !roofStyles.includes(b.roofStyle)||!validStoreyStep(b)||!validRoofTower(b)||!validRoofWings(b)||
      (b.roofProfile!==undefined&&(!Array.isArray(b.roofProfile)||b.roofProfile.length<5||b.roofProfile.length>32||
        b.roofStyle!=='barrel'||b.roofAuthority!=='surveyed'||!Number.isFinite(b.roofDirectionDegrees)||
        b.roofProfile.some(value=>!Number.isFinite(value)||value<0||value>1)))||
      (b.roofFitted!==undefined&&(b.roofFitted!==true||b.minHeightMeters!==undefined))||
      !['mapped','levels','estimated'].includes(b.heightAuthority)||
      (b.roofAuthority!==undefined&&!['tagged','estimated','surveyed','simplified'].includes(b.roofAuthority))||
      (b.roofOrientation!==undefined&&!['along','across'].includes(b.roofOrientation))||
      (b.roofDirectionDegrees!==undefined&&(!Number.isFinite(b.roofDirectionDegrees)||b.roofDirectionDegrees<0||b.roofDirectionDegrees>=360))||
      (b.roofSection!==undefined&&(!Array.isArray(b.roofSection)||b.roofSection.length!==2||
        b.roofAuthority!=='surveyed'||b.roofStyle!=='gable'||b.roofDirectionDegrees===undefined||
        !b.roofSection.every(Number.isFinite)||b.roofSection[0]<.19||b.roofSection[0]>.81||b.roofSection[1]<0||b.roofSection[1]>=1))||
      (b.use!==undefined&&!Object.hasOwn(BUILDING_USE_COLORS,b.use))||
      (b.typology!==undefined&&!['house','terraced','apartment','shop','office','hotel','warehouse','workshop','institutional','place-of-worship','station','recreation-hall','farm-building','garage','shed','unknown'].includes(b.typology))||
      (b.groundFloorUse!==undefined&&!['residential','retail','office','lobby','loading','public','service','unknown'].includes(b.groundFloorUse))||
      (b.wallMaterialAuthority!==undefined&&!['tagged','estimated'].includes(b.wallMaterialAuthority))||
      (b.constructionYear!==undefined&&(!Number.isInteger(b.constructionYear)||b.constructionYear<1100||b.constructionYear>2100))||
      (b.roofMaterialAuthority!==undefined&&!['tagged','estimated'].includes(b.roofMaterialAuthority))||
      (b.wallMaterial!==undefined&&!['stone','plaster','brick','concrete','wood','metal','glass'].includes(b.wallMaterial))||
      (b.roofMaterial!==undefined&&!['tile','slate','metal','concrete','gravel'].includes(b.roofMaterial))||
      ![b.wallColor,b.roofColor,b.trimColor].every(c=>Number.isInteger(c)&&c>=0&&c<=0xffffff)) fail();
    ids.add(b.id);
    let buildingPoints=0;
    const rings = [b.outer, ...b.holes];
    if (b.foundationFloors !== undefined &&
        (!Array.isArray(b.foundationFloors) || b.foundationFloors.length !== rings.length)) fail();
    for (const [index, ring] of rings.entries()) {
      if (!Array.isArray(ring)||ring.length<3) fail();
      buildingPoints+=ring.length;
      if (buildingPoints>BUILDING_LIMITS.maxFootprintPoints) fail();
      const edgeFloors = b.foundationFloors?.[index];
      if (b.foundationFloors && (!Array.isArray(edgeFloors) || edgeFloors.length !== ring.length ||
        edgeFloors.some((y: unknown) => y !== null && (typeof y !== 'number' || !Number.isFinite(y) ||
          y > b.baseY || b.baseY-y > BUILDING_LIMITS.maxFoundationDropMeters+.1)))) fail();
      for (const point of ring) {
        const gradeDelta=b.baseY-offset-point?.[1];
        if (!Array.isArray(point)||point.length!==3||!point.every(Number.isFinite)||
          point[0]<min[0]-radius||point[0]>max[0]+radius||point[2]<min[2]-radius||point[2]>max[2]+radius||
          gradeDelta<(lifted?-BUILDING_LIMITS.maxFoundationDropMeters-.1:-.01)||
          gradeDelta>BUILDING_LIMITS.maxFoundationDropMeters+.1) fail();
      }
    }
    cellPoints+=buildingPoints;
  }
  if (cellPoints>BUILDING_LIMITS.maxCellPoints||buildingPacketBytes(packet)>BUILDING_LIMITS.maxCellBytes) fail();
}
