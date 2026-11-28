import { geodeticRadians } from '../../geo/geodetic.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { meters } from '../../geo/units.js';
import { value } from '../roads/exact.js';
import { metricAt } from '../roads/footprint.js';
import type { RoadGraph } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import type { TerrainHeightSource } from '../terrain/elevation-source.js';
import type { RetainingWall, RetainingWallStation, RoadCutShoulders, WallBridgeProfile } from './retaining-wall-model.js';

type Point = readonly [number, number];
type Axis = { readonly a: Point; readonly b: Point; readonly direction: Point; readonly length: number };
type Road = Axis & { readonly width: number; readonly key: string; readonly link: boolean };
type Grade = Axis & { readonly start: number; readonly end: number; readonly highA: number; readonly highB: number };
type Profile = { readonly source: WallBridgeProfile; readonly path: readonly Grade[] };
type Section = { readonly at: Point; readonly bottom: number; readonly top: number; readonly guard: number };

const THICKNESS = .38;
const MAX_APPROACH = 180;
const SHOULDER = .08;
const LOWER_MARGIN = .55;
const MAX_SHOULDER_GAP = 11;
const MIN_DROP = .48;
const GUARD_HEIGHT = .92;
const SPACING = 1.75;
const MAX_ABUTMENT_JOINT_METERS = 7;
const MAX_WALLS = 64;
const MAX_STATIONS = 192;
const MAX_ROADS = 512;

const add = (a: Point, b: Point, t: number): Point => [a[0] + b[0] * t, a[1] + b[1] * t];
const delta = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Point, b: Point): number => a[0] * b[1] - a[1] * b[0];
const right = (a: Point): Point => [-a[1], a[0]];
const limit = (t: number, a: number, b: number): number => Math.max(a, Math.min(b, t));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

function axis(a: Point, b: Point): Axis | null {
  const [x, y] = delta(b, a), length = Math.hypot(x, y);
  return length >= .025 ? {a, b, direction: [x / length, y / length], length} : null;
}

function frame(u: number, v: number, terrain: TerrainHeightSource) {
  const [east, south] = metricAt([u, v]);
  return {
    local: ([x, y]: Point): Point => [(x + Math.round(u - x) - u) * east, (y - v) * south],
    station: ({at: [x, y], bottom, top, guard}: Section): RetainingWallStation =>
      ({u: u + x / east, v: v + y / south, bottomMeters: bottom, topMeters: top, guardHeightMeters: guard}),
    height: ([x, y]: Point): number => {
      const latitude = v + y / south;
      if (latitude < 0 || latitude > 1) return NaN;
      const {longitudeRad, latitudeRad} = unprojectMercator({u: u + x / east, v: latitude});
      try {
        return terrain.heightAt(geodeticRadians(longitudeRad, latitudeRad, meters(0)));
      } catch (error: unknown) {
        if (error instanceof Error && /^(?:Missing raster coverage|Elevation nodata|RASTER_SAMPLE_UNAVAILABLE|HYDRO_CONTEXT_INCOMPLETE)/.test(error.message)) return NaN;
        throw error;
      }
    },
  };
}
type Frame = ReturnType<typeof frame>;

function measuredProfile(source: WallBridgeProfile, local: Frame['local']): Profile {
  const path: Grade[] = [];
  for (let i = 1; i < source.stations.length; i++) {
    const a = source.stations[i - 1]!, b = source.stations[i]!;
    const segment = axis(local([a.u, a.v]), local([b.u, b.v]));
    if (segment && b.distanceMeters > a.distanceMeters) path.push({...segment,
      start: a.distanceMeters, end: b.distanceMeters, highA: a.heightMeters, highB: b.heightMeters});
  }
  return {source, path};
}

function roadsNear(graph: RoadGraph, local: Frame['local'], profiles: readonly Profile[]): Road[] {
  const points = profiles.flatMap(({path}) => path.flatMap(({a, b}) => [a, b]));
  const [left, rightEdge, north, south] = points.reduce(([l, r, n, s], [x, y]) =>
    [Math.min(l, x), Math.max(r, x), Math.min(n, y), Math.max(s, y)], [Infinity, -Infinity, Infinity, -Infinity]);
  const roads: Road[] = [];
  for (const {attributes, a, b, key} of graph.edges) {
    if (attributes.structure !== 'ground') continue;
    const style = resolveRoadSurfaceStyle(attributes);
    if (style?.material !== 'asphalt') continue;
    const start = local([value(a.u), value(a.v)]), end = local([value(b.u), value(b.v)]);
    const pad = MAX_SHOULDER_GAP + style.widthMeters;
    if (Math.max(start[0], end[0]) < left! - pad || Math.min(start[0], end[0]) > rightEdge! + pad ||
        Math.max(start[1], end[1]) < north! - pad || Math.min(start[1], end[1]) > south! + pad) continue;
    const segment = axis(start, end);
    if (segment) roads.push({...segment, width: style.widthMeters, key,
      link: attributes.sourceClass.endsWith('_link') || attributes.sourceType.endsWith('_link')});
    if (roads.length > MAX_ROADS) return [];
  }
  return roads.sort((a, b) => a.key.localeCompare(b.key));
}

function sampleAt(profile: Profile, point: Point, offset = profile.source.widthMeters / 2) {
  let nearest = offset;
  let best: { readonly distance: number; readonly height: number; readonly grade: Grade } | null = null;
  for (const grade of profile.path) {
    const run = dot(delta(point, grade.a), grade.direction);
    if (run < -.025 || run > grade.length + .025) continue;
    const gap = Math.abs(cross(grade.direction, delta(point, grade.a)));
    if (gap >= nearest) continue;
    nearest = gap;
    const t = limit(run / grade.length, 0, 1);
    best = {distance: mix(grade.start, grade.end, t), height: mix(grade.highA, grade.highB, t), grade};
  }
  return best;
}

function crossingRoads(bridge: Profile, roads: readonly Road[], height: Frame['height']): Road[] {
  const start = bridge.source.spanStartMeters ?? bridge.path[0]!.start;
  const end = bridge.source.spanEndMeters ?? bridge.path.at(-1)!.end;
  return roads.filter(road => !road.link && bridge.path.some(grade => {
    const angle = cross(grade.direction, road.direction);
    if (Math.abs(angle) < .58) return false;
    const relative = delta(road.a, grade.a);
    const run = cross(relative, road.direction) / angle;
    const below = cross(relative, grade.direction) / angle;
    if (run < 0 || run > grade.length || below < 0 || below > road.length) return false;
    const distance = mix(grade.start, grade.end, run / grade.length);
    if (distance < start || distance > end) return false;
    const top = mix(grade.highA, grade.highB, run / grade.length) - bridge.source.thicknessMeters;
    return top - height(add(grade.a, grade.direction, run)) >= 2.25;
  }));
}

function roadFoot(road: Road, point: Point): Point {
  return add(road.a, road.direction, limit(dot(delta(point, road.a), road.direction), 0, road.length));
}

function clearsRoads(at: Point, roads: readonly Road[]): boolean {
  return roads.every(road => Math.hypot(...delta(at, roadFoot(road, at))) >= road.width / 2 + LOWER_MARGIN + THICKNESS / 2 - .0001);
}

function support(at: Point, top: number, base: number, guard: number, height: Frame['height']): Section | null {
  const ground = height(at);
  if (!Number.isFinite(ground) || !Number.isFinite(base) || !Number.isFinite(top) || top - base < MIN_DROP) return null;
  return {at, bottom: Math.min(ground, base) - .22, top, guard};
}

/** Cut at real changes of eligibility, then refine the cut to the shared edge. */
function runs(start: number, end: number, at: (s: number) => Section | null): Section[][] {
  const count = Math.ceil((end - start) / SPACING), result: Section[][] = [];
  let previous = at(start), last = start, run: Section[] = previous ? [previous] : [];
  for (let i = 1; i <= count; i++) {
    const distance = mix(start, end, i / count), current = at(distance);
    if (Boolean(previous) !== Boolean(current)) {
      let a = last, b = distance, boundary = previous ?? current!;
      for (let j = 0; j < 10; j++) {
        const mid = (a + b) / 2, sample = at(mid);
        if (sample) boundary = sample;
        if (Boolean(previous) === Boolean(sample)) a = mid;
        else b = mid;
      }
      if (previous) {
        if (Math.hypot(...delta(run.at(-1)!.at, boundary.at)) > .025) run.push(boundary);
        if (run.length > 1) result.push(run);
        run = [];
      } else run.push(boundary);
    }
    if (current && (!run.length || Math.hypot(...delta(run.at(-1)!.at, current.at)) > .025)) run.push(current);
    previous = current;
    last = distance;
  }
  if (run.length > 1) result.push(run);
  return result;
}

function abutments(bridge: Profile, corridor: readonly Road[], roads: readonly Road[], height: Frame['height']): Section[][] {
  const direction = corridor[0]!.direction, normal = right(direction);
  const points = bridge.path.flatMap(({a, b}) => [dot(a, direction), dot(b, direction)]);
  const padding = bridge.source.widthMeters / 2 + .1;
  const start = Math.min(...points) - padding, end = Math.max(...points) + padding;
  const outer = (position: number, side: number): {readonly at: Point; readonly offset: number} | null => {
    let best: {readonly at: Point; readonly offset: number} | null = null;
    const cut = add([0, 0], direction, position);
    for (const road of corridor) {
      const cosine = dot(road.direction, direction);
      const radius = road.width / 2 + LOWER_MARGIN + THICKNESS / 2;
      const center = add(road.a, road.direction, (position - dot(road.a, direction)) / cosine);
      const edge = dot(center, normal) + side * radius / Math.abs(cosine);
      const at = add(cut, normal, edge), run = dot(delta(at, road.a), road.direction);
      if (run >= 0 && run <= road.length && (!best || edge * side > best.offset * side)) {
        best = {at: roadFoot(road, at), offset: edge};
      }
      // The swept lane also includes the circular footprint of each endpoint.
      // Keeping these caps in the envelope avoids a gap at an angled lane join.
      for (const end of [road.a, road.b]) {
        const lead = Math.abs(position - dot(end, direction));
        if (lead > radius) continue;
        const offset = dot(end, normal) + side * Math.sqrt(radius * radius - lead * lead);
        if (!best || offset * side > best.offset * side) best = {at: end, offset};
      }
    }
    return best;
  };
  return [-1, 1].flatMap(side => runs(start, end, position => {
    const edge = outer(position, side);
    if (!edge) return null;
    const at = add(add([0, 0], direction, position), normal, edge.offset);
    const deck = sampleAt(bridge, at);
    if (!deck || deck.distance < (bridge.source.spanStartMeters ?? 0) || deck.distance > (bridge.source.spanEndMeters ?? Infinity) || !clearsRoads(at, roads)) return null;
    return support(at, deck.height - bridge.source.thicknessMeters, height(edge.at), 0, height);
  }));
}

function rampWalls(ramp: Profile, deck: Profile, others: readonly Profile[], corridor: readonly Road[], roads: readonly Road[], height: Frame['height']): Section[][] {
  const start = ramp.path[0]!.start, end = ramp.path.at(-1)!.end;
  return [-1, 1].flatMap(side => runs(start, end, distance => {
    const grade = ramp.path.find(part => distance >= part.start && distance <= part.end);
    if (!grade) return null;
    const t = (distance - grade.start) / (grade.end - grade.start), center = add(grade.a, grade.direction, grade.length * t);
    const top = mix(grade.highA, grade.highB, t), outward = right(grade.direction);
    const at = add(center, outward, side * (ramp.source.widthMeters / 2 + SHOULDER + THICKNESS / 2));
    let base: Point | null = null, best = MAX_SHOULDER_GAP;
    for (const road of corridor) {
      if (Math.abs(dot(road.direction, grade.direction)) < .58) continue;
      const foot = roadFoot(road, at), toward = delta(foot, at);
      const gap = Math.hypot(...toward) - road.width / 2;
      if (dot(toward, outward) * side > 0 && gap < best) { base = foot; best = gap; }
    }
    if (!base || !clearsRoads(at, roads)) return null;
    // Upper junction openings belong to traffic. A collision wall must never
    // traverse the connected pavement while the ramp is still beside the deck.
    const onUpperPavement = others.some(other => {
      if (other === ramp) return false;
      const lane = sampleAt(other, at, other.source.widthMeters / 2 + THICKNESS / 2 + .12);
      if (!lane) return false;
      if (other === deck) {
        const side = Math.sign(cross(lane.grade.direction, delta(at, lane.grade.a)));
        if (deck.source.rampOpenings?.some(opening => opening.side === side && Math.abs(opening.distanceMeters - lane.distance) <= opening.radiusMeters)) return true;
      }
      return Math.abs(lane.height - top) < .75;
    });
    if (onUpperPavement) return null;
    const floor = height(base), guard = GUARD_HEIGHT * limit((top - floor - MIN_DROP) / 1.1, 0, 1);
    return support(at, top, floor, guard, height);
  }));
}

/** Joint only where a short common shoulder is clear of both running surfaces. */
function connectRamp(run: Section[], ends: readonly Section[], roads: readonly Road[], upper: readonly Profile[]): Section[] {
  for (const reverse of [false, true]) {
    const end = reverse ? run.at(-1)! : run[0]!;
    const closest = ends.map(joint => ({joint, distance: Math.hypot(...delta(end.at, joint.at))}))
      .filter(({joint, distance}) => distance > .025 && distance <= MAX_ABUTMENT_JOINT_METERS && Math.abs(end.top - joint.top) <= 1.6)
      .sort((a, b) => a.distance - b.distance)[0]?.joint;
    if (!closest) continue;
    const direction = delta(closest.at, end.at);
    const safe = [.2, .4, .6, .8].every(t => {
      const at = add(end.at, direction, t), head = mix(end.top + end.guard, closest.top, t);
      return clearsRoads(at, roads) && upper.every(profile => {
        const sample = sampleAt(profile, at);
        return !sample || head <= sample.height + .02;
      });
    });
    if (safe) return reverse ? [...run, closest] : [closest, ...run];
  }
  return run;
}

function cutWalls(cut: RoadCutShoulders, deck: Profile, ramps: readonly Profile[], local: Frame): Section[][] {
  const widths = deck.source.widthMeters / 2;
  return cut.sides.flatMap(side => {
    if (side.length < 2) return [];
    const points = side.map(s => ({at: local.local([s.u, s.v]), bottom: s.bottomMeters, top: s.topMeters}));
    const distances = [0];
    for (let i = 1; i < points.length; i++) distances.push(distances[i-1]! + Math.hypot(...delta(points[i]!.at, points[i-1]!.at)));
    const length = distances.at(-1)!;
    if (length < .1) return [];
    return runs(0, length, distance => {
      const index = Math.max(1, distances.findIndex(d => d >= distance));
      const a = points[index-1]!, b = points[index]!;
      const t = limit((distance - distances[index-1]!) / (distances[index]! - distances[index-1]!), 0, 1);
      if (!Number.isFinite(t)) return null;
      const at = add(a.at, delta(b.at,a.at),t), bottom = mix(a.bottom,b.bottom,t);
      let top = mix(a.top,b.top,t);
      // At the bridge there is one wall from the cut floor to the underside.
      // Set back the rising guard from the deck edge and its matching sidewalk.
      const roof = sampleAt(deck,at,widths + .65);
      const inSpan = roof && roof.distance >= (deck.source.spanStartMeters ?? 0) && roof.distance <= (deck.source.spanEndMeters ?? Infinity);
      if (inSpan && Math.abs(cross(roof.grade.direction,delta(at,roof.grade.a))) <= widths) {
        top = roof.height - deck.source.thicknessMeters;
      }
      let guard = inSpan ? 0 : GUARD_HEIGHT * limit((top - bottom - MIN_DROP - .22) / 1.1, 0, 1);
      for (const ramp of ramps) {
        const lane = sampleAt(ramp, at, ramp.source.widthMeters / 2 + THICKNESS / 2 + .28);
        if (!lane || lane.height < bottom || lane.height > top + guard + .55) continue;
        top = Math.min(top, lane.height - .07);
        guard = 0;
      }
      return Number.isFinite(top) && Number.isFinite(bottom) && top - bottom >= MIN_DROP ? {at,bottom,top,guard} : null;
    });
  });
}

/** Solve shared world-space profiles before clipping them into individual cells. */
export function planRetainingWalls(profiles: readonly WallBridgeProfile[], graph: RoadGraph, terrain: TerrainHeightSource,
  cutShoulders: readonly RoadCutShoulders[] = []): RetainingWall[] {
  const result: RetainingWall[] = [];
  for (const bridge of profiles.filter(p => !p.ramp && p.attributes.structure === 'bridge')
    .sort((a, b) => a.key.localeCompare(b.key))) {
    const anchor = bridge.stations[0];
    if (!anchor || bridge.stations.length < 2 || bridge.stations.at(-1)!.distanceMeters > 450 ||
      resolveRoadSurfaceStyle({...bridge.attributes, structure: 'ground', layer: 0})?.material !== 'asphalt') continue;
    const local = frame(anchor.u, anchor.v, terrain);
    const deck = measuredProfile(bridge, local.local);
    if (!deck.path.length) continue;
    const cut = cutShoulders.find(item => item.bridgeKey === bridge.key);
    // A cut may meet the far end of a linked chain whose only parent is the
    // next ramp profile. Consider that pavement when making guard openings.
    const ramps = profiles.filter(p => p.ramp && p.stations.length > 1 && (cut ||
      (p.rampParentKey === bridge.key || p.rampEndParentKey === bridge.key) && p.stations.at(-1)!.distanceMeters <= MAX_APPROACH))
      .sort((a, b) => a.key.localeCompare(b.key)).map(profile => measuredProfile(profile, local.local)).filter(profile => profile.path.length);
    if (cut) {
      for (const [i, run] of cutWalls(cut,deck,ramps,local).entries()) {
        if (result.length >= MAX_WALLS) return result;
        if (run.length > MAX_STATIONS) continue;
        result.push({key:`retaining-wall/${bridge.key}/${i}`,thicknessMeters:THICKNESS,stations:run.map(local.station)});
      }
      continue;
    }
    const upper = [deck, ...ramps];
    const replaced = new Set(ramps.flatMap(ramp => ramp.source.rampSourceKeys ?? []));
    const roads = roadsNear(graph, local.local, upper).filter(road => !replaced.has(road.key));
    const crossed = crossingRoads(deck, roads, local.height);
    const first = crossed[0];
    if (!first || crossed.some(road => Math.abs(dot(road.direction, first.direction)) < .84)) continue;
    // Fresh segments on the same carriageway remain eligible across source splits.
    const corridor = roads.filter(road => !road.link && crossed.some(track => Math.abs(dot(road.direction, track.direction)) >= .91 &&
      Math.min(Math.abs(cross(track.direction, delta(road.a, track.a))), Math.abs(cross(track.direction, delta(road.b, track.a)))) <= 2));
    const bases = abutments(deck, corridor, roads, local.height);
    if (!bases.length) continue;
    const ends = bases.flatMap(run => [run[0]!, run.at(-1)!]);
    const sections = [...bases, ...ramps.flatMap(ramp => rampWalls(ramp, deck, upper, corridor, roads, local.height)
      .map(run => connectRamp(run, ends, roads, upper)))];
    for (const [i, run] of sections.entries()) {
      if (result.length >= MAX_WALLS) return result;
      if (run.length > MAX_STATIONS) continue;
      result.push({key: `retaining-wall/${bridge.key}/${i}`, thicknessMeters: THICKNESS, stations: run.map(local.station)});
    }
  }
  return result;
}
