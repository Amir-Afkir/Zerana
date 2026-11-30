import { geodeticRadians } from '../../geo/geodetic.js';
import type { GeodeticPosition } from '../../geo/geodetic.js';
import { projectMercator, unprojectMercator } from '../../geo/mercator.js';
import { meters } from '../../geo/units.js';
import { metricFactors, smoothQuintic } from '../hydro/conditioned-elevation.js';
import type { HydroConditionedElevationSource, Point2 } from '../hydro/conditioned-elevation.js';
import { pointKey, value, wrap } from '../roads/exact.js';
import type { RoadPoint } from '../roads/exact.js';
import type { RoadEdge, RoadGraph } from '../roads/model.js';
import { resolveRoadSurfaceStyle } from '../roads/surface-style.js';
import type { BridgeProfile } from './profiles.js';

export const DRY_ROAD_CUT_VERSION = 'dry-road-cut-v1';
const MAX_CUTS = 12;
const MAX_LANE_STEPS = 48;
const MAX_DEPTH_METERS = 5.2;
const MAX_ADDED_GRADE = .085;
const SHOULDER_METERS = 1.05;
const SIDE_FADE_METERS = 2.4;
const MIN_CORRIDOR_ALIGNMENT = .92;

interface Lane {
  readonly edge: RoadEdge;
  readonly width: number;
  readonly a: Point2;
  readonly b: Point2;
}
interface Crossing { readonly lane: Lane; readonly point: Point2; }
interface Station { readonly run: number; readonly left: number; readonly right: number; }
interface Cut {
  readonly bridgeKey: string;
  readonly origin: Point2;
  readonly metric: Point2;
  readonly direction: Point2;
  readonly depth: number;
  readonly flat: number;
  readonly reach: number;
  readonly outer: number;
  readonly stations: readonly Station[];
}
export interface RoadCutShoulderStation {
  readonly u: number;
  readonly v: number;
  readonly bottomMeters: number;
  readonly topMeters: number;
}
export interface RoadCutShoulders {
  readonly bridgeKey: string;
  readonly sides: readonly [readonly RoadCutShoulderStation[], readonly RoadCutShoulderStation[]];
}
export interface DryRoadCuts {
  readonly loweringAt: (p: GeodeticPosition) => number;
  readonly bytes: number;
  readonly cutCount: number;
  readonly bridgeKeys: ReadonlySet<string>;
  readonly shoulders: readonly RoadCutShoulders[];
}

const uv = (p: RoadPoint): Point2 => [value(wrap(p.u)), value(p.v)];
const key = (p: Point2): string => `${p[0] - Math.floor(p[0])},${p[1]}`;
const add = (a: Point2, b: Point2, scale = 1): Point2 => [a[0] + b[0] * scale, a[1] + b[1] * scale];
const sub = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point2, b: Point2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: Point2, b: Point2): number => a[0] * b[1] - a[1] * b[0];
const unit = (a: Point2): Point2 => [a[0] / Math.hypot(...a), a[1] / Math.hypot(...a)];
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

function local(point: Point2, origin: Point2, metric: Point2): Point2 {
  const u = point[0] - origin[0];
  return [(u - Math.round(u)) * metric[0], (point[1] - origin[1]) * metric[1]];
}

function geographic([u, v]: Point2): GeodeticPosition {
  const { longitudeRad, latitudeRad } = unprojectMercator({ u, v });
  return geodeticRadians(longitudeRad, latitudeRad, meters(0));
}

function isLink(edge: RoadEdge): boolean {
  return edge.attributes.sourceClass.endsWith('_link') || edge.attributes.sourceType.endsWith('_link');
}

function isEligibleLane(edge: RoadEdge): boolean {
  const a = edge.attributes;
  return a.structure === 'ground' && (a.layer ?? 0) <= 0 && a.oneway === 'forward' &&
    ['PRIMARY', 'TRUNK', 'MOTORWAY'].includes(a.category) && !isLink(edge);
}

function crossing(lane: Lane, bridge: readonly Point2[]): Crossing | null {
  const direction = sub(lane.b, lane.a);
  for (let i = 1; i < bridge.length; i++) {
    const a = bridge[i - 1]!, delta = sub(bridge[i]!, a), determinant = cross(delta, direction);
    if (Math.abs(determinant) < .55 * Math.hypot(...delta) * Math.hypot(...direction) || Math.abs(determinant) < 1e-4) continue;
    const diff = sub(lane.a, a);
    const run = cross(diff, direction) / determinant, lateral = cross(diff, delta) / determinant;
    if (run >= 0 && run <= 1 && lateral >= 0 && lateral <= 1) {
      return { lane, point: add(a, delta, run) };
    }
  }
  return null;
}

function paired(crossings: readonly Crossing[]): readonly [Crossing, Crossing] | null {
  const pairs: [Crossing, Crossing][] = [];
  for (let i = 0; i < crossings.length; i++) {
    const a = crossings[i]!, axis = unit(sub(a.lane.b, a.lane.a));
    for (let j = i + 1; j < crossings.length; j++) {
      const b = crossings[j]!, opposite = unit(sub(b.lane.b, b.lane.a));
      if (a.lane.edge.attributes.category !== b.lane.edge.attributes.category || dot(axis, opposite) > -MIN_CORRIDOR_ALIGNMENT) continue;
      const separation = Math.abs(cross(axis, sub(b.point, a.point)));
      if (separation < 3.5 || separation > 17) continue;
      pairs.push([a, b]);
    }
  }
  return pairs.length === 1 ? pairs[0]! : null;
}

function lanePath(start: Lane, lanesAt: ReadonlyMap<string, readonly Lane[]>, direction: Point2,
  middle: Point2, reach: number): readonly Lane[] | null {
  const extend = (fromStart: boolean): Lane[] | null => {
    const following: Lane[] = [];
    const visited = new Set<Lane>([start]);
    let lane = start;
    for (let i = 0; i < MAX_LANE_STEPS; i++) {
      const current = fromStart ? lane.a : lane.b;
      if (Math.abs(dot(sub(current, middle), direction)) >= reach) return following;
      const point = fromStart ? lane.edge.a : lane.edge.b;
      const candidates = (lanesAt.get(pointKey(point)) ?? []).filter(next => !visited.has(next) &&
        next.edge.attributes.category === start.edge.attributes.category &&
        pointKey(fromStart ? next.edge.b : next.edge.a) === pointKey(point) &&
        Math.abs(dot(unit(sub(next.b, next.a)), direction)) >= MIN_CORRIDOR_ALIGNMENT);
      if (candidates.length !== 1) return null;
      lane = candidates[0]!;
      following.push(lane);
      visited.add(lane);
    }
    return null;
  };
  const first = extend(true), last = extend(false);
  return first && last ? [...first.reverse(), start, ...last] : null;
}

function section(path: readonly Lane[], middle: Point2, direction: Point2, run: number): readonly [number, number] | null {
  for (const lane of path) {
    const a = sub(lane.a, middle), d = sub(lane.b, lane.a), advance = dot(d, direction);
    if (Math.abs(advance) < 1e-3) continue;
    const t = (run - dot(a, direction)) / advance;
    if (t < -1e-6 || t > 1 + 1e-6) continue;
    const bank = cross(direction, add(a, d, Math.max(0, Math.min(1, t))));
    const half = lane.width * Math.hypot(...d) / (2 * Math.abs(advance));
    return [bank - half, bank + half];
  }
  return null;
}

function atRun(cut: Cut, run: number): Station {
  const first = cut.stations[0]!, last = cut.stations.at(-1)!;
  const index = Math.min(cut.stations.length - 2, Math.max(0,
    Math.floor((run - first.run) / (last.run - first.run) * (cut.stations.length - 1))));
  const a = cut.stations[index]!, b = cut.stations[index + 1]!, t = (run - a.run) / (b.run - a.run);
  return { run, left: mix(a.left, b.left, t), right: mix(a.right, b.right, t) };
}

function profileDepth(cut: Cut, run: number): number {
  return cut.depth * (1 - smoothQuintic((Math.abs(run) - cut.flat) / (cut.reach - cut.flat)));
}

/**
 * Derive a dry underpass corridor only where the bridge and one-way links
 * establish two levels over a pair of continuous, opposing carriageways.
 * A bare overpass tag alone cannot select excavation.
 */
export function buildDryRoadCuts(graph: RoadGraph, terrain: HydroConditionedElevationSource,
  bridges: readonly BridgeProfile[]): DryRoadCuts {
  const cuts: Cut[] = [];
  const groundLanes = graph.edges.filter(isEligibleLane);
  const directionsAt = new Map<string, number>();
  for (const edge of graph.edges) if (edge.attributes.structure === 'ground' && edge.attributes.oneway === 'forward' && isLink(edge)) {
    for (const [point, flag] of [[edge.a, 1], [edge.b, 2]] as const) {
      const id = key(uv(point));
      directionsAt.set(id, (directionsAt.get(id) ?? 0) | flag);
    }
  }
  for (const bridge of bridges) {
    if (cuts.length >= MAX_CUTS) break;
    if (bridge.ramp || !['PRIMARY', 'SECONDARY', 'TRUNK', 'MOTORWAY'].includes(bridge.attributes.category) ||
      !Number.isFinite(bridge.spanStartMeters) || !Number.isFinite(bridge.spanEndMeters)) continue;
    const forks = bridge.stations.reduce((flags, s) => flags | (directionsAt.get(key([s.u, s.v])) ?? 0), 0);
    if (forks !== 3) continue;
    const span = bridge.stations.filter(s => s.distanceMeters >= bridge.spanStartMeters! - .01 &&
      s.distanceMeters <= bridge.spanEndMeters! + .01);
    if (span.length < 2) continue;
    const center = span[Math.floor(span.length / 2)]!;
    const origin: Point2 = [center.u, center.v], metric = metricFactors(center.v);
    const points = span.map(s => local([s.u, s.v], origin, metric));
    const depth = Math.min(MAX_DEPTH_METERS, Math.max(...span.map(s =>
      s.heightMeters - terrain.heightAt(geographic([s.u, s.v])))) - .15);
    if (depth < 2.8) continue;
    const flat = Math.max(10, bridge.widthMeters / 2 + 3), reach = flat + Math.ceil(depth * 1.875 / MAX_ADDED_GRADE);
    const lanes: Lane[] = [];
    const at = new Map<string, Lane[]>();
    for (const edge of groundLanes) {
      const a = local(uv(edge.a), origin, metric), b = local(uv(edge.b), origin, metric), radius = reach + 28;
      if ([0, 1].some(i => Math.min(a[i]!, b[i]!) > radius || Math.max(a[i]!, b[i]!) < -radius)) continue;
      const style = resolveRoadSurfaceStyle(edge.attributes);
      if (!style || Math.hypot(...sub(b, a)) < .05) continue;
      const lane = { edge, width: style.widthMeters, a, b };
      lanes.push(lane);
      for (const point of [edge.a, edge.b]) {
        const id = pointKey(point), links = at.get(id) ?? [];
        links.push(lane);
        at.set(id, links);
      }
    }
    const pair = paired(lanes.flatMap(lane => crossing(lane, points) ?? []));
    if (!pair) continue;
    const [a, b] = pair, direction = unit(sub(a.lane.b, a.lane.a)), middle = add(a.point, sub(b.point, a.point), .5);
    const pathA = lanePath(a.lane, at, direction, middle, reach), pathB = lanePath(b.lane, at, direction, middle, reach);
    if (!pathA || !pathB) continue;
    const stations: Station[] = [];
    const count = Math.ceil(reach / 2);
    const competing = lanes.filter(lane => !pathA.includes(lane) && !pathB.includes(lane));
    const normal: Point2 = [-direction[1], direction[0]];
    const dry = (run: number, across: number): boolean => {
      const [x, y] = add(add(middle, direction, run), normal, across);
      const p = geographic([origin[0] + x / metric[0], origin[1] + y / metric[1]]);
      try {
        return terrain.sample(p).waterHeightMeters === null;
      } catch (error) {
        // An optional excavation needs a measured shoulder along its entire length.
        if (error instanceof Error && /^(?:Missing raster coverage: |Elevation nodata in active interpolation footprint$|RASTER_SAMPLE_UNAVAILABLE$|HYDRO_CONTEXT_INCOMPLETE$)/.test(error.message))
          return false;
        throw error;
      }
    };
    for (let i = -count; i <= count; i++) {
      const run = i * reach / count;
      const left = section(pathA, middle, direction, run), right = section(pathB, middle, direction, run);
      if (!left || !right || Math.abs((left[0] + left[1] - right[0] - right[1]) / 2) > 17) break;
      const l = Math.min(left[0], right[0]) - SHOULDER_METERS, r = Math.max(left[1], right[1]) + SHOULDER_METERS;
      if (!dry(run, l) || !dry(run, (l + r) / 2) || !dry(run, r)) break;
      if (competing.some(lane => {
        const outside = section([lane], middle, direction, run);
        return outside && outside[1] > l - SIDE_FADE_METERS && outside[0] < r + SIDE_FADE_METERS;
      })) break;
      stations.push({ run, left: l, right: r });
    }
    if (stations.length !== 2 * count + 1) continue;
    const mid = add(origin, [middle[0] / metric[0], middle[1] / metric[1]]);
    if (cuts.some(cut => Math.hypot(...local(mid, cut.origin, cut.metric)) < 20)) continue;
    cuts.push({ bridgeKey: bridge.key, origin: mid, metric, direction, depth, flat, reach, stations,
      outer: Math.max(...stations.map(s => Math.max(Math.abs(s.left), Math.abs(s.right)))) + SIDE_FADE_METERS });
  }
  const shoulders: RoadCutShoulders[] = cuts.map(cut => {
    const bank = (side: 'left' | 'right'): RoadCutShoulderStation[] => cut.stations.map(station => {
      const [x, y] = add(add([0, 0], cut.direction, station.run), [-cut.direction[1], cut.direction[0]], station[side]);
      const u = cut.origin[0] + x / cut.metric[0], v = cut.origin[1] + y / cut.metric[1];
      const topMeters = terrain.heightAt(geographic([u, v]));
      return { u, v, topMeters, bottomMeters: topMeters - profileDepth(cut, station.run) - .22 };
    });
    return { bridgeKey: cut.bridgeKey, sides: [bank('left'), bank('right')] };
  });
  return {
    cutCount: cuts.length,
    bridgeKeys: new Set(cuts.map(cut => cut.bridgeKey)),
    shoulders,
    bytes: cuts.reduce((n, cut) => n + 160 + cut.stations.length * 192, 0),
    loweringAt(p) {
      if (!cuts.length) return 0;
      const { u, v } = projectMercator(p.longitudeRad, p.latitudeRad);
      let lowering = 0;
      for (const cut of cuts) {
        const at = local([u, v], cut.origin, cut.metric), run = dot(at, cut.direction), crosswise = cross(cut.direction, at);
        if (Math.abs(run) >= cut.reach || Math.abs(crosswise) >= cut.outer) continue;
        const { left, right } = atRun(cut, run), outside = Math.max(0, left - crosswise, crosswise - right);
        lowering = Math.max(lowering, profileDepth(cut, run) * (1 - smoothQuintic(outside / SIDE_FADE_METERS)));
      }
      return lowering > 0 && terrain.sample(p).waterHeightMeters === null ? lowering : 0;
    },
  };
}
