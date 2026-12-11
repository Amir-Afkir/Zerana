import { geodeticToEcef } from '../../geo/ecef.js';
import { geodeticRadians } from '../../geo/geodetic.js';
import type { Vec3 } from '../../geo/linear.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { ecefToThreeLocal } from '../../geo/three-frame.js';
import { meters } from '../../geo/units.js';
import { CURB_HEIGHT_METERS, ROAD_SIDEWALK_WIDTH_METERS } from '../roads/street-layout.js';
import type { StreetCrossingMarking } from '../roads/street-layout.js';
import { bridgeCrossingPainter } from '../roads/crossing-paint.js';
import { fraction } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import { ROAD_MATERIAL_MODE, resolveRoadSurfaceStyle, roadAppearanceMode } from '../roads/surface-style.js';
import { ROAD_SURFACE_LIMITS, roadSurfaceBytes, validateRoadSurface } from '../roads/surface.js';
import type { RoadSurfaceBridge, RoadSurfacePacket } from '../roads/surface.js';
import type { RoadApproachTriangle } from '../roads/approach-contact.js';
import { sampleTerrainPoint } from '../terrain/surface-query.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import type { TerrainRoadFace } from '../terrain/road-contact.js';
import { bridgeSidewalkTaperMeters, masonryVaultStrips } from './profiles.js';
import type { BridgeProfile, BridgeStation } from './profiles.js';
import { appendRailDetails, RAIL_GAUGE_METERS, RAIL_WIDTH_METERS } from './rail-mesh.js';
import { fitBridgeTopToTerrain } from './ground-contact.js';
import type { FittedTopVertex } from './ground-contact.js';

interface BridgeVertex {
  readonly u: number;
  readonly v: number;
  readonly height: number;
  readonly deckHeight: number;
  readonly along: number;
  readonly across: number;
  readonly groundCap?: number;
}
type Face = readonly [BridgeVertex, BridgeVertex, BridgeVertex];
type Bounds = readonly [west: number, north: number, east: number, south: number];
type Surface = { readonly color: Vec3; readonly mode: number; readonly asphalt?: boolean };
type Emit = (face: Face, surface: Surface, collidable: boolean, approach: boolean, topSurface?: boolean) => void;

const FASCIA: Surface = { color: [.26, .242, .207], mode: 0 };
const UNDERSIDE: Surface = { color: [.195, .181, .155], mode: 0 };
const PAVEMENT: Surface = { color: [.285, .273, .25], mode: 8 };
const PARAPET: Surface = { color: [.38, .352, .303], mode: 0 };
const CAPSTONE: Surface = { color: [.46, .425, .368], mode: 0 };
const VAULT_STONE: Surface = { color: [.37,.33,.273], mode: ROAD_MATERIAL_MODE.stoneWall };
const CONCRETE: Surface = { color: [.46, .475, .46], mode: 0 };
const STEEL: Surface = { color: [.235, .29, .32], mode: 0 };
const CABLE: Surface = { color: [.32, .365, .39], mode: 0 };
const GATE: Surface = { color: [.63, .055, .032], mode: 0 };
const RAIL_MATERIAL: Record<'ballast' | 'sleeper' | 'steel', Surface> = {
  ballast: { color: [.19, .175, .155], mode: 0 },
  sleeper: { color: [.15, .107, .074], mode: 0 },
  steel: { color: [.36, .39, .41], mode: 0 },
};
const APPROACH_BLEND_METERS = 3;
const GROUND_FIT_FULL_METERS = 9;
const GROUND_FIT_END_METERS = 14;
const OPENING_TRANSITION_METERS = .75;
const GUARD_TRANSITION_METERS = 2;
const RAMP_JOIN_BLEND_METERS = 6;
const SAMPLE_SCALE = 2 ** 49;
const clamp = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));
const interpolate = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (rate: number): number => rate * rate * (3 - 2 * rate);

function interpolateVertex(a: BridgeVertex, b: BridgeVertex, t: number): BridgeVertex {
  return {u: interpolate(a.u, b.u, t), v: interpolate(a.v, b.v, t),
    height: interpolate(a.height, b.height, t), deckHeight: interpolate(a.deckHeight, b.deckHeight, t),
    along: interpolate(a.along, b.along, t), across: interpolate(a.across, b.across, t),
    ...(a.groundCap||b.groundCap?{groundCap:interpolate(a.groundCap??0,b.groundCap??0,t)}:{})};
}

function slice(face: readonly BridgeVertex[], axis: 'u' | 'v', bound: number, sign: number): BridgeVertex[] {
  const kept: BridgeVertex[] = [];
  for (let i = 0; i < face.length; i++) {
    const a = face[i]!, b = face[(i + 1) % face.length]!;
    const da = (a[axis] - bound) * sign, db = (b[axis] - bound) * sign;
    if (da >= 0) kept.push(a);
    if (da * db >= 0) continue;
    const t = da / (da - db);
    kept.push({...interpolateVertex(a, b, t), [axis]: bound});
  }
  return kept;
}

function clip(face: readonly BridgeVertex[], [west, north, east, south]: Bounds): readonly BridgeVertex[] {
  if (face.every(p => p.u < west) || face.every(p => p.u >= east) || face.every(p => p.v < north) ||
      face.every(p => south === 1 ? p.v > south : p.v >= south)) return [];
  let polygon: readonly BridgeVertex[] = face;
  for (const [axis, bound, sign] of [['u', west, 1], ['u', east, -1], ['v', north, 1], ['v', south, -1]] as const) {
    if (polygon.some(p => (p[axis] - bound) * sign < 0)) polygon = slice(polygon, axis, bound, sign);
    if (polygon.length < 3) return [];
  }
  return polygon;
}

function positionAt(point: Pick<BridgeVertex, 'u' | 'v'>, height: number, terrain: TerrainCellPacket): Vec3 {
  const { longitudeRad, latitudeRad } = unprojectMercator(point);
  return ecefToThreeLocal(geodeticToEcef(geodeticRadians(longitudeRad, latitudeRad, meters(height))), terrain.anchor);
}

function localVertex(point: BridgeVertex, terrain: TerrainCellPacket, length: number, approach: boolean,
  groundStart: boolean, groundEnd: boolean, sampleBounds?: Bounds): Vec3 {
  const result = positionAt(point, point.height, terrain);
  const distance = Math.min(groundStart ? point.along : Infinity, groundEnd ? length - point.along : Infinity);
  const blend = 1 - smooth(clamp(distance / APPROACH_BLEND_METERS, 0, 1));
  if (!approach || blend <= 0) return result;
  const sample = sampleBounds ? {u:clamp(point.u,sampleBounds[0],sampleBounds[2]),
    v:clamp(point.v,sampleBounds[1],sampleBounds[3])} : point;
  const gauge = positionAt(sample, point.deckHeight, terrain);
  const ground = sampleTerrainPoint({u: fraction(Math.round(sample.u * SAMPLE_SCALE), SAMPLE_SCALE),
    v: fraction(Math.round(sample.v * SAMPLE_SCALE), SAMPLE_SCALE)}, terrain);
  // Use the same rendered triangles as the adjoining draped road. Apply the
  // correction to the entire section so the parapet and slab stay attached.
  return [result[0] + (ground[0] - gauge[0]) * blend, result[1] + (ground[1] - gauge[1]) * blend,
    result[2] + (ground[2] - gauge[2]) * blend];
}

function groundSurfaceUnderpassCap(point: BridgeVertex, terrain: TerrainCellPacket, clearance:number): Vec3 {
  const ground=sampleTerrainPoint({
    u:fraction(Math.round(point.u*SAMPLE_SCALE),SAMPLE_SCALE),
    v:fraction(Math.round(point.v*SAMPLE_SCALE),SAMPLE_SCALE),
  },terrain);
  const top=positionAt(point,point.deckHeight+clearance+.23,terrain);
  const vertex=positionAt(point,point.height,terrain);
  return [vertex[0],vertex[1]+(point.groundCap??0)*Math.max(0,ground[1]-.035-top[1]),vertex[2]];
}

function normal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [u, v, w] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [y * w - z * v, z * u - x * w, x * v - y * u];
}

function quad(emit: Emit, a: BridgeVertex, b: BridgeVertex, c: BridgeVertex, d: BridgeVertex,
  surface: Surface, collidable = true, approach = true): void {
  emit([a, b, c], surface, collidable, approach);
  emit([a, c, d], surface, collidable, approach);
}

interface Section {
  readonly station: BridgeStation;
  readonly sideU: number;
  readonly sideV: number;
}

function section(stations: readonly BridgeStation[], i: number): Section {
  const station = stations[i]!, before = stations[i - 1] ?? station, after = stations[i + 1] ?? station;
  const [mx, my] = metricAt([station.u, station.v]);
  const perpendicular = (a: BridgeStation, b: BridgeStation): readonly [number, number] => {
    const x = (b.u - a.u) * mx, y = (b.v - a.v) * my, length = Math.hypot(x, y);
    return length > 0 ? [-y / length, x / length] : [0, 0];
  };
  const incoming = perpendicular(before, station), outgoing = perpendicular(station, after);
  const x = incoming[0] + outgoing[0], y = incoming[1] + outgoing[1], length = Math.hypot(x, y);
  const miter = length < .1 ? outgoing : [x / length, y / length] as const;
  const divisor = miter[0] * outgoing[0] + miter[1] * outgoing[1];
  const extent = before === station || after === station ? 1 : 1 / clamp(divisor, .74, 1);
  return {station, sideU: miter[0] * extent / mx, sideV: miter[1] * extent / my};
}

function vertex(section: Section, across: number, up: number, paintAcross = across): BridgeVertex {
  return { u: section.station.u + across * section.sideU, v: section.station.v + across * section.sideV,
    height: section.station.heightMeters + up, deckHeight: section.station.heightMeters,
    along: section.station.distanceMeters, across: paintAcross };
}

function sectionAt(sections: readonly Section[], distance: number): Section {
  const index = sections.findIndex(s => s.station.distanceMeters >= distance);
  if (index <= 0) return index === -1 ? sections[sections.length - 1]! : sections[0]!;
  const b = sections[index]!, a = sections[index - 1]!;
  if (b.station.distanceMeters === distance) return b;
  const t = (distance - a.station.distanceMeters) / (b.station.distanceMeters - a.station.distanceMeters);
  return {station: {u: interpolate(a.station.u, b.station.u, t), v: interpolate(a.station.v, b.station.v, t),
    heightMeters: interpolate(a.station.heightMeters, b.station.heightMeters, t), distanceMeters: distance},
    sideU: interpolate(a.sideU, b.sideU, t), sideV: interpolate(a.sideV, b.sideV, t)};
}

function openingBounds({distanceMeters, radiusMeters}: NonNullable<BridgeProfile['rampOpenings']>[number]): readonly [number, number] {
  return [distanceMeters - radiusMeters, distanceMeters + radiusMeters];
}

function splitSections(sections: readonly Section[], profile: BridgeProfile, divisions: readonly number[] = []): Section[] {
  const length = sections[sections.length - 1]!.station.distanceMeters;
  const existing = new Set(sections.map(s => s.station.distanceMeters));
  const splits = new Set(divisions);
  if (sidewalkSize(profile) > 0) {
    const taper = bridgeSidewalkTaperMeters(length);
    const fullGuard = taper + Math.min(GUARD_TRANSITION_METERS, length / 4);
    for (const d of [taper, fullGuard, length - fullGuard, length - taper]) splits.add(d);
  }
  for (const opening of profile.rampOpenings ?? []) {
    const [start, end] = openingBounds(opening);
    for (const d of [start - OPENING_TRANSITION_METERS, start, end, end + OPENING_TRANSITION_METERS]) splits.add(d);
  }
  return [...sections, ...[...splits].filter(d => d > 0 && d < length && !existing.has(d)).map(d => sectionAt(sections, d))]
    .sort((a, b) => a.station.distanceMeters - b.station.distanceMeters);
}

const halfRoadway = (profile: BridgeProfile): number => (profile.roadwayWidthMeters ?? profile.widthMeters) / 2;
const sidewalkTaper = (distance: number, length: number): number =>
  length > 0 ? clamp(distance / bridgeSidewalkTaperMeters(length), 0, 1) : 0;

function sidewalkSize(profile: BridgeProfile, side?: number): number {
  if (profile.ramp) return 0;
  const widths = profile.sidewalkWidthsMeters;
  if (widths) return side === undefined ? Math.max(...widths) : widths[side < 0 ? 0 : 1];
  if (profile.roadwayWidthMeters !== undefined) return Math.max(0, profile.widthMeters / 2 - halfRoadway(profile));
  const style = resolveRoadSurfaceStyle({...profile.attributes, structure: 'ground', layer: 0});
  return style?.material === 'asphalt' && !['MOTORWAY', 'TRUNK'].includes(profile.attributes.category)
    ? ROAD_SIDEWALK_WIDTH_METERS : 0;
}

function openingRelief(profile: BridgeProfile, distance: number, side: number): number {
  let relief = 1;
  for (const opening of profile.rampOpenings ?? []) if (opening.side === side) {
    const [start, end] = openingBounds(opening);
    // Use the section boundaries directly so a vanishing guard emits no cap over the pavement.
    const gap = Math.max(start - distance, distance - end);
    relief = Math.min(relief, clamp(gap / OPENING_TRANSITION_METERS, 0, 1));
  }
  return relief;
}

function clipOutline(vertices: readonly BridgeVertex[], signedDistance: (p: BridgeVertex) => number): BridgeVertex[] {
  const result: BridgeVertex[] = [];
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i]!, b = vertices[(i + 1) % vertices.length]!;
    const da = signedDistance(a), db = signedDistance(b);
    if (da >= 0) result.push(a);
    if (da * db < 0) result.push(interpolateVertex(a, b, da / (da - db)));
  }
  return result;
}

type FitRampEnd = (face: readonly BridgeVertex[]) => readonly (readonly BridgeVertex[])[];

/** Cut the ramp to the same edge segments used by the upper carriageway.
 * Match deck elevations at those joins and relax back to the solved ramp. */
function fitRampEnd(ramp: BridgeProfile, parent: BridgeProfile, fromStart: boolean, shift: number): FitRampEnd | null {
  const anchor = ramp.stations[fromStart ? 0 : ramp.stations.length - 1]!;
  const out = ramp.stations[fromStart ? 1 : ramp.stations.length - 2]!;
  const [mx, my] = metricAt([anchor.u, anchor.v]);
  const parentShift = Math.round(anchor.u - parent.stations[0]!.u);
  const stations = parent.stations.map(s => ({...s, u: s.u + parentShift}));
  const index = stations.findIndex(s => Math.hypot((s.u - anchor.u) * mx, (s.v - anchor.v) * my) < .02);
  if (index < 0) return null;
  const sections = stations.map((_, i) => section(stations, i));
  const junction = sections[index]!, run = junction.station.distanceMeters;
  const normalX = junction.sideU * mx, normalY = junction.sideV * my, norm = Math.hypot(normalX, normalY);
  if (norm < .1) return null;
  const x = normalX / norm, y = normalY / norm, originU = anchor.u + shift;
  const side = Math.sign(x * (out.u - anchor.u) * mx + y * (out.v - anchor.v) * my);
  if (!side || openingRelief(parent, run, side) > 0) return null;
  const across = (p: BridgeVertex): number => side * ((p.u - originU) * mx * x + (p.v - anchor.v) * my * y);
  const along = (p: BridgeVertex): number => (p.u - originU) * mx * y - (p.v - anchor.v) * my * x;
  const half = halfRoadway(parent), sidewalk = sidewalkSize(parent);
  const length = sections[sections.length - 1]!.station.distanceMeters;
  const sectionsAtJoin = splitSections(sections, parent).filter(s => Math.abs(s.station.distanceMeters - run) < 24);
  const outline = sectionsAtJoin.map(s => {
    const distance = s.station.distanceMeters;
    const width = half + sidewalk * sidewalkTaper(Math.min(distance, length - distance), length);
    const point = vertex(s, side * width, 0);
    const position = {...point, u: point.u + shift};
    return {along: along(position), across: across(position), height: position.height};
  });
  if (outline.length < 2 || outline.some((p, i) => i > 0 && p.along <= outline[i - 1]!.along + .001)) return null;
  const rampLength = ramp.stations[ramp.stations.length - 1]!.distanceMeters;
  const limit = half + sidewalk + RAMP_JOIN_BLEND_METERS + 9;
  const outside = Math.max(...outline.map(p => p.across)) + RAMP_JOIN_BLEND_METERS;
  return face => {
    if (face.every(p => across(p) >= outside || (fromStart ? p.along : rampLength - p.along) > limit)) return [face];
    const pieces: BridgeVertex[][] = [];
    for (let i = 1; i < outline.length; i++) {
      const a = outline[i - 1]!, b = outline[i]!;
      let band = [...face];
      if (i > 1) band = clipOutline(band, p => along(p) - a.along);
      if (i < outline.length - 1) band = clipOutline(band, p => b.along - along(p));
      if (band.length < 3) continue;
      const t = (p: BridgeVertex): number => clamp((along(p) - a.along) / (b.along - a.along), 0, 1);
      const edge = (p: BridgeVertex): number => across(p) - interpolate(a.across, b.across, t(p));
      band = clipOutline(band, edge);
      if (band.length < 3) continue;
      pieces.push(band.map(p => {
        const mix = 1 - smooth(clamp(edge(p) / RAMP_JOIN_BLEND_METERS, 0, 1));
        const correction = (interpolate(a.height, b.height, t(p)) - p.deckHeight) * mix;
        return {...p, height: p.height + correction, deckHeight: p.deckHeight + correction};
      }));
    }
    return pieces;
  };
}

/** A bar in the bridge's shared geodetic frame, clipped just like the deck. */
function bar(emit: Emit, a: BridgeVertex, b: BridgeVertex, width: number, depth: number,
  surface: Surface, collidable = false): void {
  const [mx, my] = metricAt([(a.u + b.u) / 2, (a.v + b.v) / 2]);
  const x = (b.u - a.u) * mx, y = b.height - a.height, z = (b.v - a.v) * my;
  const length = Math.hypot(x, y, z), run = Math.hypot(x, z);
  if (length < .025) return;
  const sideX = run > .001 ? -z / run : 1, sideZ = run > .001 ? x / run : 0;
  const up: Vec3 = [y * sideZ / length, (z * sideX - x * sideZ) / length, -y * sideX / length];
  const ring = (p: BridgeVertex): BridgeVertex[] => ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i,j]) => {
    const side = width * i / 2, height = depth * j / 2;
    return {...p, u: p.u + (sideX * side + up[0] * height) / mx,
      v: p.v + (sideZ * side + up[2] * height) / my, height: p.height + up[1] * height};
  });
  const [a0,a1,a2,a3] = ring(a) as [BridgeVertex, BridgeVertex, BridgeVertex, BridgeVertex];
  const [b0,b1,b2,b3] = ring(b) as [BridgeVertex, BridgeVertex, BridgeVertex, BridgeVertex];
  quad(emit, a0,a3,a2,a1, surface, collidable, false);
  quad(emit, b0,b1,b2,b3, surface, collidable, false);
  quad(emit, a0,a1,b1,b0, surface, collidable, false);
  quad(emit, a1,a2,b2,b1, surface, collidable, false);
  quad(emit, a2,a3,b3,b2, surface, collidable, false);
  quad(emit, a3,a0,b0,b3, surface, collidable, false);
}

function structureExtent(profile: BridgeProfile, length: number): readonly [number, number] {
  const begin = clamp(profile.spanStartMeters ?? length * .08, 0, length);
  const end = clamp(profile.spanEndMeters ?? length * .92, 0, length);
  return end > begin ? [begin, end] : [length * .08, length * .92];
}

function movableExtent(begin: number, end: number): readonly [number, number] {
  const length = end - begin;
  return [begin + length * .23, end - length * .23];
}

const moveHeight = (length: number): number => clamp(length * .38, 4, 15);
type Transform = (point: BridgeVertex) => BridgeVertex;

function movableTransform(style: BridgeProfile['structuralStyle'], part: number, first: Section, last: Section,
  open: number): Transform | null {
  if (part === 0 || open === 0) return null;
  if (style === 'lift') {
    const offset = moveHeight(last.station.distanceMeters - first.station.distanceMeters) * open;
    return p => ({...p, height: p.height + offset});
  }
  const hinge = part < 0 ? first : last;
  const {u,v,heightMeters} = hinge.station;
  const [mx,my] = metricAt([u,v]);
  const sideX = hinge.sideU * mx, sideZ = hinge.sideV * my, norm = Math.hypot(sideX,sideZ);
  if (norm < .01) return null;
  const east = sideZ / norm, south = -sideX / norm;
  const angle = -Math.sign(part) * Math.PI * .36 * open;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return p => {
    const x = (p.u - u) * mx * east + (p.v - v) * my * south, y = p.height - heightMeters;
    const offset = x * (cos - 1) - y * sin;
    return {...p, u: p.u + offset * east / mx, v: p.v + offset * south / my, height: heightMeters + x * sin + y * cos};
  };
}

function superstructure(profile: BridgeProfile, sections: readonly Section[], half: number, length: number, open: number,
  emit: Emit): void {
  const kind = profile.structuralStyle;
  if (!kind || kind === 'beam' || kind === 'viaduct') return;
  const [begin,end] = structureExtent(profile, length), span = end - begin;
  if (span < 4) return;
  const [hingeA,hingeB] = movableExtent(begin,end);
  const side = Math.max(.45, half - .14);
  const point = (t: number, x: number, y: number) => vertex(sectionAt(sections, t), x, y);
  const pylon = (distance: number, rise: number, crossbar: boolean): void => {
    const width = clamp(profile.widthMeters * .075, .35, 1.2);
    for (const sign of [-1,1]) {
      const x = sign * side;
      bar(emit, point(distance,x,-profile.thicknessMeters), point(distance,x,rise), width, width, CONCRETE, true);
    }
    if (crossbar) bar(emit, point(distance,-side,rise - width), point(distance,side,rise - width), width, width, CONCRETE);
  };
  if (kind === 'arch') {
    const rise = clamp(span * .18, 2.2, 23), steps = 12;
    for (const sign of [-1,1]) {
      const x = sign * side;
      const rib = (i: number) => point(begin + span * i / steps, x, 4 * rise * (i / steps) * (1 - i / steps));
      for (let i = 1; i <= steps; i++) {
        bar(emit, rib(i - 1), rib(i), .43, clamp(span * .012, .42, 1.2), STEEL);
        if (i < steps && i % 2 === 0) bar(emit, point(begin + span * i / steps,x,1.04), rib(i), .095, .095, CABLE);
      }
    }
    return;
  }
  if (kind === 'lift' || kind === 'bascule') {
    const leaf = hingeB - hingeA;
    if (kind === 'lift') {
      const rise = moveHeight(leaf) + 3;
      for (const distance of [hingeA,hingeB]) pylon(distance, rise, true);
      const raised = open * moveHeight(leaf);
      for (const x of [-side,side]) {
        bar(emit, point(hingeA,x,raised + 1.25), point(hingeB,x,raised + 1.25), .24, .22, STEEL);
        for (const distance of [hingeA,hingeB]) bar(emit, point(distance,x,raised + 1.25), point(distance,x,rise - .38), .09, .09, CABLE);
        for (let i = 0; i < 6; i++) {
          const a = hingeA + leaf * i / 6, b = hingeA + leaf * (i + 1) / 6;
          bar(emit, point(a,x,raised + 1.18), point(b,x,raised + .1), .16, .16, STEEL);
        }
      }
    } else {
      for (const distance of [hingeA,hingeB]) {
        bar(emit, point(distance,-side,-.22), point(distance,side,-.22), .36, .46, STEEL);
        for (const x of [-side,side]) {
          bar(emit, point(distance,x,-.4), point(distance,x,1.15), .52, .65, STEEL);
        }
      }
      const center = (hingeA + hingeB) / 2;
      if (!open) bar(emit, point(center,-side,.035), point(center,side,.035), .045, .22, STEEL);
    }
    for (const distance of [hingeA - .55,hingeB + .55]) {
      const x = side + .03;
      for (const sign of [-1,1]) bar(emit, point(distance,sign*x,0), point(distance,sign*x,1.24), .18, .18, GATE);
      if (open > 0) {
        bar(emit, point(distance,-x,1.17), point(distance,x,1.17), .21, .28, GATE, true);
        bar(emit, point(distance,-x,.6), point(distance,x,.6), .18, .2, GATE, true);
      } else bar(emit, point(distance,-x,1.16), point(distance,-x,2.38), .13, .13, GATE);
    }
    return;
  }
  const suspended = kind === 'suspension', rise = clamp(span * (suspended ? .21 : .19), 4, 38);
  const towerA = begin + span * .27, towerB = end - span * .27;
  for (const distance of [towerA,towerB]) pylon(distance, rise, suspended);
  for (const x of [-side,side]) {
    if (suspended) {
      const cable = (i: number) => point(interpolate(towerA,towerB,i/12), x, rise * (.28 + .72 * (2*i/12-1)**2));
      bar(emit, point(begin,x,.28), cable(0), .22, .22, STEEL);
      bar(emit, cable(12), point(end,x,.28), .22, .22, STEEL);
      for (let i = 1; i <= 12; i++) {
        bar(emit, cable(i-1), cable(i), .22, .22, STEEL);
        if (i < 12) bar(emit, point(interpolate(towerA,towerB,i/12),x,.46), cable(i), .075, .075, CABLE);
      }
    } else {
      const midpoint = (towerA + towerB) / 2;
      for (const [tower,outside] of [[towerA,begin],[towerB,end]] as const) for (const end of [outside,midpoint]) {
        for (let i = 1; i <= 5; i++) {
          const foot = interpolate(tower, end, i/6);
          bar(emit, point(tower,x,rise*(.62 + i*.07)), point(foot,x,.50), .085, .085, CABLE);
        }
      }
    }
  }
}

function masonryVaults(profile: BridgeProfile, sections: readonly Section[], half: number, length: number, emit: Emit): void {
  const vault=profile.masonryVault;
  if(!vault)return;
  const {springingDepthMeters,foundationDepthMeters}=vault;
  const stone=(s:Section,x:number,depth:number)=>vertex(s,x,-depth,1-depth/foundationDepthMeters);
  for(const {from,to,fromDepth:lowA,toDepth:lowB,pier} of masonryVaultStrips(profile,length)){
    const a=sectionAt(sections,from),b=sectionAt(sections,to);
    for(const side of [-1,1]){
      const x=side*half;
      const aa=stone(a,x,profile.thicknessMeters-.015),bb=stone(b,x,profile.thicknessMeters-.015);
      const cc=stone(b,x,lowB),dd=stone(a,x,lowA);
      if(side>0)quad(emit,aa,dd,cc,bb,VAULT_STONE,true,false);
      else quad(emit,aa,bb,cc,dd,VAULT_STONE,true,false);
    }
    quad(emit,stone(a,-half,lowA),stone(b,-half,lowB),stone(b,half,lowB),stone(a,half,lowA),
      VAULT_STONE,true,false);
    if(!pier)continue;
    quad(emit,stone(a,-half,springingDepthMeters),stone(a,-half,foundationDepthMeters),
      stone(a,half,foundationDepthMeters),stone(a,half,springingDepthMeters),VAULT_STONE,true,false);
    quad(emit,stone(b,half,springingDepthMeters),stone(b,half,foundationDepthMeters),
      stone(b,-half,foundationDepthMeters),stone(b,-half,springingDepthMeters),VAULT_STONE,true,false);
  }
}

function bridgeMesh(profile: BridgeProfile, stations: readonly BridgeStation[], shift: number, emit: Emit): RoadSurfaceBridge | null {
  const railway = profile.attributes.category === 'RAILWAY';
  const style = resolveRoadSurfaceStyle({ ...profile.attributes, structure: 'ground', layer: 0 });
  if (!style && !railway) return null;
  const deck: Surface = railway || !style ? RAIL_MATERIAL.ballast : {
    color: style.color, mode: roadAppearanceMode(style, style.paintMode !== 3 && profile.markedRoadway !== false), asphalt: style.material === 'asphalt',
  };
  const apron: Surface = {...deck, mode: style ? roadAppearanceMode(style, false) : 0};
  const half = halfRoadway(profile), thickness = profile.thicknessMeters;
  const sidewalkWidth = sidewalkSize(profile);
  const length = stations[stations.length - 1]!.distanceMeters;
  const pace = (s: Section): number => Math.min(s.station.distanceMeters, length - s.station.distanceMeters);
  const mergePace = (s: Section): number => profile.ramp ? Math.min(
    profile.rampGroundStart ? s.station.distanceMeters : Infinity,
    profile.rampGroundEnd === false ? Infinity : length - s.station.distanceMeters) : pace(s);
  const footway = (s: Section, side: number): number => sidewalkSize(profile, side) * sidewalkTaper(pace(s), length);
  const relief = (s: Section, side: number): number => openingRelief(profile, s.station.distanceMeters, side);
  const curb = (s: Section, side: number): number => sidewalkSize(profile, side) > 0
    ? CURB_HEIGHT_METERS * clamp(pace(s) / 3, 0, 1) * relief(s, side) : 0;
  // Keep the parapet on the full-width edge through the transition to the approach sidewalk.
  const guardStart = sidewalkWidth > 0 ? bridgeSidewalkTaperMeters(length) : 0;
  const guardRise = sidewalkWidth > 0 ? Math.min(GUARD_TRANSITION_METERS, length / 4) : GUARD_TRANSITION_METERS;
  const rail = (s: Section, side: -1 | 1): number => profile.ramp || pace(s) <= guardStart ||
    (profile.parapetSides && !profile.parapetSides.includes(side)) ? 0
    : 1.05 * clamp((pace(s) - guardStart) / guardRise, 0, 1) * relief(s, side);
  const railWidth = Math.min(.26, profile.widthMeters / 7);
  const sections = stations.map((_, i) => section(stations, i));
  const kind = profile.structuralStyle ?? 'beam';
  const movable = kind === 'lift' || kind === 'bascule';
  const fraction = Number.isFinite(profile.openFraction) ? clamp(profile.openFraction ?? 0, 0, 1) : 0;
  const extent = structureExtent(profile, length);
  const open = movable && extent[1] - extent[0] >= 4 ? fraction : 0;
  const [hingeA, hingeB] = movableExtent(...extent);
  const center = (hingeA + hingeB) / 2;
  const moveEmits = new Map<number, Emit>();
  for (const part of open ? [-1,1] : []) {
    const transform = movableTransform(kind, part, sectionAt(sections, hingeA), sectionAt(sections, hingeB), open);
    if (transform) moveEmits.set(part, ([a,b,c], surface, collidable) => emit([transform(a),transform(b),transform(c)], surface, collidable, false));
  }
  const emitAt = (distance: number): Emit => distance > hingeA && distance < hingeB
    ? moveEmits.get(distance < center ? -1 : 1) ?? emit : emit;
  const divisions = open ? kind === 'lift' ? [hingeA,hingeB] : [hingeA,center,hingeB] : [];
  const ordered = splitSections(sections, profile, [...divisions, ...(profile.buriedSpan ?? [])]);

  const strip = (a: Section, b: Section, emit: Emit): void => {
    const top: Emit = (face, surface, collidable, approach) => emit(face, surface, collidable, approach, true);
    const leftA = vertex(a, -half, 0, -1), leftB = vertex(b, -half, 0, -1);
    const rightA = vertex(a, half, 0, 1), rightB = vertex(b, half, 0, 1);
    if (Math.min(mergePace(a), mergePace(b)) < APPROACH_BLEND_METERS) {
      const centerA = vertex(a, 0, 0), centerB = vertex(b, 0, 0);
      quad(top, leftA, centerA, centerB, leftB, deck);
      quad(top, centerA, rightA, rightB, centerB, deck);
    } else quad(top, leftA, rightA, rightB, leftB, deck);
    if (profile.embeddedRoadway) return;
    const outside = (s: Section, sign: number, up: number): BridgeVertex => vertex(s, sign * (half + footway(s, sign)), up);
    quad(emit, outside(a, -1, -thickness), outside(b, -1, -thickness),
      outside(b, 1, -thickness), outside(a, 1, -thickness), UNDERSIDE);
    for (const sign of [-1, 1] as const) {
      const sideQuad = (p: BridgeVertex, q: BridgeVertex, r: BridgeVertex, s: BridgeVertex,
        surface: Surface, invert = false): void => {
        if ((sign === 1) !== invert) quad(emit, p, s, r, q, surface);
        else quad(emit, p, q, r, s, surface);
      };
      const reliefA = relief(a, sign), reliefB = relief(b, sign);
      const curbA = curb(a, sign), curbB = curb(b, sign);
      const outerA = outside(a, sign, curbA), outerB = outside(b, sign, curbB);
      if (reliefA > 0 || reliefB > 0)
        sideQuad(outerA, outerB, outside(b, sign, -thickness), outside(a, sign, -thickness), FASCIA);
      if (sidewalkSize(profile, sign) > 0) {
        const innerA = vertex(a, sign * half, curbA), innerB = vertex(b, sign * half, curbB);
        const surface = reliefA < 1 || reliefB < 1 ? apron : PAVEMENT;
        if (sign === -1) quad(top, outerA, innerA, innerB, outerB, surface);
        else quad(top, innerA, outerA, outerB, innerB, surface);
        sideQuad(innerA, innerB, vertex(b, sign * half, 0), vertex(a, sign * half, 0), FASCIA, true);
      }
      const railA = rail(a, sign), railB = rail(b, sign);
      if (railA === 0 && railB === 0) continue;
      const railTop = (s: Section) => curb(s, sign) + rail(s, sign);
      const inside = (s: Section, y: number) => vertex(s, sign * (half + footway(s, sign) - railWidth), y);
      const topA = outside(a, sign, railTop(a)), topB = outside(b, sign, railTop(b));
      const inTopA = inside(a, railTop(a)), inTopB = inside(b, railTop(b));
      sideQuad(topA, topB, outerB, outerA, PARAPET);
      sideQuad(inTopA, inTopB, inside(b, curbB), inside(a, curbA), PARAPET, true);
      if (sign === -1) quad(emit, topA, inTopA, inTopB, topB, CAPSTONE);
      else quad(emit, inTopA, topA, topB, inTopB, CAPSTONE);
    }
  };
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1]!, b = ordered[i]!;
    strip(a, b, emitAt((a.station.distanceMeters + b.station.distanceMeters) / 2));
  }
  if(profile.railOffsetsMeters?.length){
    const [start,end]=extent;
    const track=[sectionAt(sections,start),...ordered.filter(({station})=>
      station.distanceMeters>start&&station.distanceMeters<end),sectionAt(sections,end)];
    for(const offset of profile.railOffsetsMeters)for(const side of [-1,1]){
      const x=offset+side*RAIL_GAUGE_METERS/2,left=x-RAIL_WIDTH_METERS/2,right=x+RAIL_WIDTH_METERS/2;
      for(let i=1;i<track.length;i++){
        const a=track[i-1]!,b=track[i]!;
        quad(emit,vertex(a,left,.017),vertex(a,right,.017),vertex(b,right,.017),vertex(b,left,.017),
          RAIL_MATERIAL.steel,false,false);
      }
    }
  }
  if(profile.coveredClearanceMeters!==undefined&&profile.spanStartMeters!==undefined&&profile.spanEndMeters!==undefined){
    const start=profile.spanStartMeters,end=profile.spanEndMeters,clearance=profile.coveredClearanceMeters;
    const covered=[sectionAt(sections,start),...ordered.filter(({station})=>
      station.distanceMeters>start&&station.distanceMeters<end),sectionAt(sections,end)];
    const cap=(s:Section,side:number)=>({...vertex(s,side*(half+.18),clearance+.23),groundCap:1});
    const soffit=(s:Section,side:number)=>vertex(s,side*(half+.18),clearance);
    const foot=(s:Section,side:number)=>vertex(s,side*(half+.18),-.16);
    for(let i=1;i<covered.length;i++){
      const a=covered[i-1]!,b=covered[i]!;
      quad(emit,soffit(a,-1),soffit(b,-1),soffit(b,1),soffit(a,1),UNDERSIDE,true,false);
      quad(emit,cap(a,-1),cap(a,1),cap(b,1),cap(b,-1),CONCRETE,true,false);
      quad(emit,foot(b,-1),cap(b,-1),cap(a,-1),foot(a,-1),CONCRETE,true,false);
      quad(emit,foot(a,1),cap(a,1),cap(b,1),foot(b,1),CONCRETE,true,false);
    }
    quad(emit,soffit(covered[0]!,-1),soffit(covered[0]!,1),cap(covered[0]!,1),cap(covered[0]!,-1),FASCIA,true,false);
    quad(emit,soffit(covered.at(-1)!,1),soffit(covered.at(-1)!,-1),cap(covered.at(-1)!,-1),cap(covered.at(-1)!,1),FASCIA,true,false);
  }
  const first = sections[0]!, last = sections[sections.length - 1]!;
  const cap = (s: Section, start: boolean, draw: Emit): void => {
    const left = -half - footway(s, -1), right = half + footway(s, 1);
    const a = vertex(s, left, curb(s, -1)), b = vertex(s, left, -thickness);
    const c = vertex(s, right, -thickness), d = vertex(s, right, curb(s, 1));
    if (start) quad(draw, a, b, c, d, FASCIA);
    else quad(draw, a, d, c, b, FASCIA);
  };
  if (!profile.embeddedRoadway) {
    if (!profile.ramp || profile.rampGroundStart) cap(first, true, emit);
    if (!profile.ramp || profile.rampGroundEnd !== false) cap(last, false, emit);
  }
  for (const distance of divisions) {
    const s = sectionAt(sections,distance);
    cap(s, false, emitAt(distance - .001));
    cap(s, true, emitAt(distance + .001));
  }

  if (railway) appendRailDetails(length,half * 2,(from,to,left,right,bottom,top,material)=>{
    const points = [sectionAt(ordered,from), ...ordered.filter(s=>s.station.distanceMeters>from&&s.station.distanceMeters<to), sectionAt(ordered,to)];
    const surface = RAIL_MATERIAL[material];
    for (let i=1;i<points.length;i++) {
      const a = points[i-1]!, b = points[i]!, draw = emitAt((a.station.distanceMeters + b.station.distanceMeters) / 2);
      quad(draw,vertex(a,left,top),vertex(a,right,top),vertex(b,right,top),vertex(b,left,top),surface,false);
      quad(draw,vertex(a,left,top),vertex(b,left,top),vertex(b,left,bottom),vertex(a,left,bottom),surface,false);
      quad(draw,vertex(a,right,top),vertex(a,right,bottom),vertex(b,right,bottom),vertex(b,right,top),surface,false);
      if (a === points[0]) quad(draw,vertex(a,left,top),vertex(a,left,bottom),vertex(a,right,bottom),vertex(a,right,top),surface,false);
      if (b === points[points.length-1]) quad(draw,vertex(b,left,top),vertex(b,right,top),vertex(b,right,bottom),vertex(b,left,bottom),surface,false);
    }
  });

  masonryVaults(profile,sections,half+sidewalkWidth,length,emit);
  superstructure(profile,sections,half + sidewalkWidth,length,open,emit);

  const halfAlong = clamp(profile.widthMeters * .12, .45, 1.35), halfAcross = clamp(profile.widthMeters * .34, .45, 3.5);
  for (const support of profile.supports) {
    const u = support.u + shift;
    const nearest = sections.reduce((best, candidate) => Math.hypot(candidate.station.u - u, candidate.station.v - support.v) <
      Math.hypot(best.station.u - u, best.station.v - support.v) ? candidate : best, first);
    // Keep the passage under the moving leaf free in either state. A pier
    // along a fixed approach keeps both its original footprint and footing.
    const distance = nearest.station.distanceMeters;
    if (movable && distance + halfAlong > hingeA && distance - halfAlong < hingeB) continue;
    const top = support.heightMeters - thickness + .035;
    if (top - support.baseHeightMeters < .12) continue;
    const [mx, my] = metricAt([u, support.v]);
    const sideX = nearest.sideU * mx, sideY = nearest.sideV * my, norm = Math.hypot(sideX, sideY);
    if (norm === 0) continue;
    const corner = (a: number, b: number, height: number): BridgeVertex => ({
      u: u + (sideY * a + sideX * b) / (norm * mx), v: support.v + (-sideX * a + sideY * b) / (norm * my),
      height, deckHeight: top, along: nearest.station.distanceMeters, across: 0,
    });
    const corners = [[-halfAlong,-halfAcross], [-halfAlong,halfAcross], [halfAlong,halfAcross], [halfAlong,-halfAcross]] as const;
    const bottom = support.baseHeightMeters-.24;
    const viaduct = kind === 'viaduct' && top - bottom > 1.3;
    for (let i = 0; i < corners.length; i++) {
      const [a,b] = corners[i]!, [c,d] = corners[(i + 1) % corners.length]!;
      if (viaduct) {
        quad(emit, corner(a,b,top),corner(a*.66,b*.58,top-.82),corner(c*.66,d*.58,top-.82),corner(c,d,top),CONCRETE,true,false);
        quad(emit, corner(a*.66,b*.58,top-.82),corner(a*.88,b*.8,bottom),corner(c*.88,d*.8,bottom),corner(c*.66,d*.58,top-.82),FASCIA,true,false);
      } else quad(emit, corner(a,b,top), corner(a,b,bottom), corner(c,d,bottom), corner(c,d,top), FASCIA,true,false);
    }
  }
  const path = ['FOOTWAY', 'CYCLEWAY', 'PEDESTRIAN', 'TRAIL'].includes(profile.attributes.category);
  return {key: profile.key, kind, use: railway ? 'rail' : path ? 'pedestrian' : 'road', openFraction: open};
}

interface PreparedBridgeMeshes {
  readonly contacts: readonly RoadApproachTriangle[];
  readonly terrainContacts: readonly TerrainRoadFace[];
  appendTo(road: RoadSurfacePacket): RoadSurfacePacket;
}

interface BridgeMeshOptions {
  readonly existingKeys?: readonly string[];
  readonly cutGround?: boolean;
  readonly crossings?: readonly StreetCrossingMarking[];
}

/** Keep the triangulation used for rendering and collision as the authority
 * for which approach surfaces may cover ordinary ground road polygons. */
export function prepareBridgeMeshes(terrain: TerrainCellPacket, profiles: readonly BridgeProfile[],
  options: BridgeMeshOptions = {}): PreparedBridgeMeshes {
  const n = 2 ** terrain.id.level, { x, y } = terrain.id;
  const bounds: Bounds = [x / n, y / n, (x + 1) / n, (y + 1) / n];
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], uvs: number[] = [], paint: number[] = [];
  const indices: number[] = [], walkable: number[] = [], keys = new Set(options.existingKeys);
  const structures: RoadSurfaceBridge[] = [], contacts: RoadApproachTriangle[] = [];
  const terrainContacts: TerrainRoadFace[] = [];
  const byKey = new Map(profiles.map(profile => [profile.key, profile]));
  const paintCrossings = options.crossings?.length ? bridgeCrossingPainter(terrain, options.crossings) : undefined;

  for (const profile of [...profiles].sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) {
    if (profile.stations.length < 2 || keys.has(profile.key)) continue;
    const first = profile.stations[0]!;
    const shift = Math.round((x + .5) / n - first.u);
    const stations = profile.stations.map(s => ({ ...s, u: s.u + shift }));
    const v = stations.reduce((outer, s) => Math.abs(s.v - .5) > Math.abs(outer - .5) ? s.v : outer, first.v);
    const margin = (profile.widthMeters / 2 + ROAD_SIDEWALK_WIDTH_METERS) * 1.5;
    const [mx, my] = metricAt([first.u, v]);
    if (stations.every(s => s.u < bounds[0] - margin / mx) || stations.every(s => s.u > bounds[2] + margin / mx) ||
        stations.every(s => s.v < bounds[1] - margin / my) || stations.every(s => s.v > bounds[3] + margin / my)) continue;
    const length = stations[stations.length - 1]!.distanceMeters;
    const countBefore = indices.length;
    const vertices = new Map<string, number>();
    const start = profile.rampParentKey ? byKey.get(profile.rampParentKey) : undefined;
    const end = profile.rampEndParentKey ? byKey.get(profile.rampEndParentKey) : undefined;
    const fits = [start && fitRampEnd(profile, start, true, shift), end && fitRampEnd(profile, end, false, shift)];
    const groundStart = !profile.ramp || profile.rampGroundStart === true;
    const groundEnd = !profile.ramp || profile.rampGroundEnd !== false;
    // Ground correction belongs to the joins. Preserve the solved profile
    // along the rest of the ramp and leave room for nearby cell colliders.
    const groundFit = (along: number): number => {
      const distance = Math.min(!profile.ramp || start ? along : Infinity,
        !profile.ramp || end ? length - along : Infinity);
      return 1 - smooth(clamp((distance - GROUND_FIT_FULL_METERS) /
        (GROUND_FIT_END_METERS - GROUND_FIT_FULL_METERS), 0, 1));
    };
    const topTriangle = (points: Face, local: readonly Vec3[]): RoadApproachTriangle => {
      const pointAt = (vertex: 0 | 1 | 2): RoadApproachTriangle[number] =>
        [points[vertex].u, points[vertex].v, local[vertex]![1]];
      return [pointAt(0), pointAt(1), pointAt(2)];
    };
    const emitTriangle = (points: Face, local: readonly Vec3[], surface: Surface, collidable: boolean,
      surfaceNormal?: Vec3, projection?: StreetCrossingMarking['projection']): void => {
      const norm = normal(local[0]!, local[1]!, local[2]!);
      const area = Math.hypot(...norm);
      if (area < 1e-10) return;
      const [nx,ny,nz] = surfaceNormal ?? norm.map(value => Math.fround(value / area));
      const mode = projection ? 4 : surface.mode;
      for (let k = 0; k < 3; k++) {
        const point = points[k]!, pos = local[k]!;
        const uv = [clamp(point.u * n - x, 0, 1), clamp(1 - (point.v * n - y), 0, 1)].map(Math.fround);
        const project = (axis: readonly [number, number]): number =>
          (point.u - projection!.origin[0]) * axis[0] + (point.v - projection!.origin[1]) * axis[1];
        const along = Math.fround(projection ? project(projection.along) : mode ? point.along : 0);
        const across = Math.fround(projection ? project(projection.across) : mode ? point.across : 0);
        const key = [...pos, ...uv, nx, ny, nz, ...surface.color, along, across, mode].join(',');
        let index = vertices.get(key);
        if (index === undefined) {
          index = positions.length / 3;
          if (index >= ROAD_SURFACE_LIMITS.maxVertices) throw new Error('BRIDGE_MESH_BUDGET');
          vertices.set(key, index); positions.push(...pos); normals.push(nx!, ny!, nz!); colors.push(...surface.color);
          uvs.push(...uv); paint.push(along, across, mode);
        }
        indices.push(index);
        if (collidable) walkable.push(index);
      }
      if (indices.length > ROAD_SURFACE_LIMITS.maxTriangles * 3 ||
          walkable.length > 8192 * 3) throw new Error('BRIDGE_MESH_BUDGET');
    };
    const terrainContact = (points: Face, local: readonly Vec3[]): void => {
      const buried = profile.buriedSpan;
      const along = (points[0].along + points[1].along + points[2].along) / 3;
      if (buried && along >= buried[0] && along <= buried[1]) return;
      terrainContacts.push({points:[local[0]!,local[1]!,local[2]!],
        ...(profile.retainedEarthwork?{retained:true,retainingEdges:([[0,1],[1,2],[2,0]] as const).filter(([a,b])=>
          Math.abs(points[a].across)>1-1e-6&&Math.abs(points[a].across-points[b].across)<1e-6)}:{}),
        ...(profile.surveyedCutMeters===undefined?{}:{surveyedCutMeters:profile.surveyedCutMeters})});
    };
    const cutWithCollar = profile.retainedEarthwork || profile.embeddedRoadway;
    const contactBounds: Bounds = [bounds[0]-.22/mx,bounds[1]-.22/my,bounds[2]+.22/mx,bounds[3]+.22/my];
    const appendTriangle = (points: Face, local: readonly Vec3[], surface: Surface, collidable: boolean,
      topSurface: boolean | undefined, surfaceNormal?: Vec3): void => {
      if (topSurface) {
        const turn = normal(local[0]!, local[1]!, local[2]!);
        const area = Math.hypot(...turn);
        if (area >= 1e-10 && turn[1] > 0) {
          const top = topTriangle(points, local);
          contacts.push(top);
          if (options.cutGround && collidable && profile.attributes.category !== 'RAILWAY' && !cutWithCollar)
            terrainContact(points,local);
          const painted = surface.asphalt ? paintCrossings?.(top) : undefined;
          if (painted) {
            const shade: Vec3 = surfaceNormal ?? [Math.fround(turn[0] / area),Math.fround(turn[1] / area),
              Math.fround(turn[2] / area)];
            const onFace = ([a,b,c]: Vec3): BridgeVertex => {
              const sample = (key: keyof Omit<BridgeVertex,'groundCap'>): number =>
                a * points[0][key] + b * points[1][key] + c * points[2][key];
              return {u:sample('u'),v:sample('v'),along:sample('along'),across:sample('across'),
                height:sample('height'),deckHeight:sample('deckHeight')};
            };
            const position = ([a,b,c]: Vec3): Vec3 => {
              const sample = (axis: 0 | 1 | 2): number =>
                Math.fround(a * local[0]![axis] + b * local[1]![axis] + c * local[2]![axis]);
              return [sample(0),sample(1),sample(2)];
            };
            for (const {vertices:[a,b,c],projection} of painted) {
              const corners: Face = [onFace(a.weights),onFace(b.weights),onFace(c.weights)];
              const samples = [position(a.weights),position(b.weights),position(c.weights)];
              emitTriangle(corners,samples,surface,collidable,shade,projection);
            }
            return;
          }
        }
      }
      emitTriangle(points,local,surface,collidable,surfaceNormal);
    };
    const append = (source: readonly BridgeVertex[], surface: Surface, collidable: boolean, approach: boolean,
      topSurface: boolean | undefined): void => {
      const localAt = (p: BridgeVertex, sampleBounds?: Bounds): Vec3 => (p.groundCap&&profile.coveredClearanceMeters!==undefined
        ? groundSurfaceUnderpassCap(p,terrain,profile.coveredClearanceMeters)
        : localVertex(p, terrain, length, approach, groundStart, groundEnd, sampleBounds)).map(Math.fround) as unknown as Vec3;
      if (options.cutGround && cutWithCollar && collidable && topSurface) {
        // The terrain's chord at a cell edge can sit just past the geographic clip of the deck.
        // Give the excavation a collar so a sliver of uncut ground cannot block the next cell.
        const contact = clip(source, contactBounds);
        for (let i=1;i+1<contact.length;i++) {
          const points = [contact[0]!,contact[i]!,contact[i+1]!] as const;
          const local = points.map(p=>localAt(p,bounds));
          if (normal(local[0]!,local[1]!,local[2]!)[1]>1e-10) terrainContact(points,local);
        }
      }
      const polygon = clip(source, bounds);
      for (let i = 1; i + 1 < polygon.length; i++) {
        const points = [polygon[0]!, polygon[i]!, polygon[i + 1]!] as const;
        const local = points.map(p=>localAt(p));
        const conformed = !options.cutGround && topSurface && approach && profile.attributes.category !== 'RAILWAY' &&
          points.some(point => groundFit(point.along) > 0)
          ? fitBridgeTopToTerrain(terrain, topTriangle(points, local)) : null;
        if (!conformed) {
          appendTriangle(points, local, surface, collidable, topSurface);
          continue;
        }
        const restored = ({weights: [, b, c]}: FittedTopVertex): BridgeVertex => {
          const sample = (key: keyof Omit<BridgeVertex,'groundCap'>): number => points[0][key] +
            b * (points[1][key] - points[0][key]) + c * (points[2][key] - points[0][key]);
          return {u:sample('u'), v:sample('v'), along:sample('along'), across:sample('across'),
            height:sample('height'), deckHeight:sample('deckHeight')};
        };
        const adjusted = ({weights: [a, b, c], upMeters}: FittedTopVertex): Vec3 => {
          const sample = (axis: 0 | 1 | 2): number =>
            a * local[0]![axis] + b * local[1]![axis] + c * local[2]![axis];
          const baseHeight = sample(1);
          const along = a * points[0].along + b * points[1].along + c * points[2].along;
          return [Math.fround(sample(0)), Math.fround(interpolate(baseHeight, upMeters, groundFit(along))),
            Math.fround(sample(2))];
        };
        const shade = normal(local[0]!, local[1]!, local[2]!);
        const shadeLength = Math.hypot(...shade);
        if (shadeLength < 1e-10) continue;
        const shadeNormal: Vec3 = [Math.fround(shade[0] / shadeLength), Math.fround(shade[1] / shadeLength),
          Math.fround(shade[2] / shadeLength)];
        for (const [a, b, c] of conformed)
          appendTriangle([restored(a), restored(b), restored(c)], [adjusted(a), adjusted(b), adjusted(c)],
            surface, collidable, topSurface, shadeNormal);
      }
    };
    const structure = bridgeMesh(profile, stations, shift, (source, surface, collidable, approach, topSurface) => {
      let pieces: readonly (readonly BridgeVertex[])[] = [source];
      for (const fit of fits) if (fit) pieces = pieces.flatMap(fit);
      for (const piece of pieces) append(piece, surface, collidable, approach, topSurface);
    });
    if (indices.length > countBefore && structure) {
      keys.add(profile.key);
      structures.push(structure);
    }
  }
  return { contacts, terrainContacts, appendTo };

  function appendTo(road: RoadSurfacePacket): RoadSurfacePacket {
    if (!indices.length) return road;
    const baseVertex = road.positions.length / 3;
    if (baseVertex + positions.length / 3 > ROAD_SURFACE_LIMITS.maxVertices ||
        road.indices.length + indices.length > ROAD_SURFACE_LIMITS.maxTriangles * 3 ||
        road.walkableIndices.length + walkable.length > 8192 * 3) throw new Error('BRIDGE_MESH_BUDGET');
    const floats = (base: Float32Array, other: readonly number[]): Float32Array => {
      const values = new Float32Array(base.length + other.length);
      values.set(base); values.set(other, base.length);
      return values;
    };
    const shorts = (base: Uint16Array, other: readonly number[]): Uint16Array => {
      const values = new Uint16Array(base.length + other.length);
      values.set(base);
      for (const [index, vertex] of other.entries()) values[base.length + index] = baseVertex + vertex;
      return values;
    };
    const result: RoadSurfacePacket = { ...road, positions: floats(road.positions, positions),
      normals: floats(road.normals, normals), colors: floats(road.colors, colors), uvs: floats(road.uvs, uvs),
      paintCoordinates: floats(road.paintCoordinates, paint), indices: shorts(road.indices, indices),
      walkableIndices: shorts(road.walkableIndices, walkable), triangleCount: road.triangleCount + indices.length / 3,
      bridges: {keys: [...keys].sort(), triangleCount: (road.bridges?.triangleCount ?? 0) + indices.length / 3,
        structures: [...(road.bridges?.structures ?? []), ...structures].sort((a,b)=>a.key < b.key ? -1 : a.key > b.key ? 1 : 0)} };
    if (roadSurfaceBytes(result) > ROAD_SURFACE_LIMITS.maxBytes) throw new Error('BRIDGE_MESH_BUDGET');
    validateRoadSurface(result, terrain);
    return result;
  }
}

/** Reuse the normal road packet lifecycle when there are no ground cuts. */
export function appendBridgeMeshes(road: RoadSurfacePacket, terrain: TerrainCellPacket,
  profiles: readonly BridgeProfile[]): RoadSurfacePacket {
  return prepareBridgeMeshes(terrain, profiles, {existingKeys:road.bridges?.keys ?? []}).appendTo(road);
}
