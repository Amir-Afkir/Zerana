import { RAIL_GAUGE_METERS, RAIL_WIDTH_METERS } from '../bridges/rail-mesh.js';
import { cross2, signedArea } from './convex.js';
import type { Point2 } from './convex.js';
import { pointKey, value } from './exact.js';
import type { RoadFootprint } from './footprint.js';
import type { RoadAttributes, RoadGraph, RoadEdge } from './model.js';
import { ROAD_MATERIAL_MODE } from './surface-style.js';
import type { RoadSurfaceStyle } from './surface-style.js';

const steel: RoadSurfaceStyle = {
  widthMeters: .14, widthProvenance: 'estimated', material: 'paved-path', materialProvenance: 'estimated',
  priority: 0, paintMode: ROAD_MATERIAL_MODE.steelRail, color: [.29, .30, .30],
};
const ballast: RoadSurfaceStyle = {
  widthMeters: 3, widthProvenance: 'estimated', material: 'paved-path', materialProvenance: 'estimated',
  priority: 0, paintMode: ROAD_MATERIAL_MODE.ballast, color: [.19, .164, .137],
};
const railOffset = (RAIL_GAUGE_METERS + RAIL_WIDTH_METERS) * .5;
const streetRail = (a: RoadAttributes) => ['tram', 'light_rail'].includes(a.sourceType) ||
  (a.sourceClass === 'minor_rail' && !a.sourceType);
type Metric = (p: Point2) => Point2;
type End = { readonly point: Point2; readonly metric: Point2; readonly direction: Point2; readonly key: string };

function end(at: Point2, to: Point2, key: string, metricAt: Metric): End {
  const metric = metricAt(at);
  const x = (to[0] - at[0]) * metric[0], y = (to[1] - at[1]) * metric[1];
  const length = Math.hypot(x, y);
  return { point: at, metric, direction: [x / length, y / length], key };
}

function miter(current: End, neighbours: readonly End[]): Point2 {
  const [x, y] = current.direction;
  let alignment = -.5, turn: Point2 | undefined;
  for (const other of neighbours) {
    const [u, v] = other.direction;
    const dot = x * u + y * v;
    if (other !== current && dot < alignment) {
      alignment = dot;
      turn = other.direction;
    }
  }
  // Both ends point outward from their shared vertex.
  return turn ? [(turn[1] - y) / (1 - alignment), (x - turn[0]) / (1 - alignment)] : [-y, x];
}

/** Source vectors already distinguish parallel tram tracks and sidings.
 * Offset each surveyed axis once and keep the joins in the same frame across cells. */
export function railFootprints(graph: RoadGraph, near: (p: Point2) => Point2,
  overlaps: (a: Point2, b: Point2) => boolean, metricAt: Metric): readonly RoadFootprint[] {
  const segments: { edge: RoadEdge; a: End; b: End; embedded: boolean }[] = [];
  const joins = new Map<string, End[]>();
  const seen = new Set<string>();
  const locate = (p: RoadEdge['a']) => near([value(p.u), value(p.v)]);
  for (const edge of graph.edges) {
    const attr = edge.attributes;
    if (attr.category !== 'RAILWAY' || attr.structure !== 'ground' || (attr.layer ?? 0) !== 0) continue;
    const a = locate(edge.a), b = locate(edge.b);
    if (!overlaps(a, b) || (a[0] === b[0] && a[1] === b[1])) continue;
    const from = pointKey(edge.a), to = pointKey(edge.b);
    const axisKey = from < to ? `${from}/${to}` : `${to}/${from}`;
    if (seen.has(axisKey)) continue;
    seen.add(axisKey);
    const embedded = streetRail(attr);
    const ends = [end(a, b, `${embedded}/${from}`, metricAt),
      end(b, a, `${embedded}/${to}`, metricAt)] as const;
    for (const at of ends) {
      const neighbours = joins.get(at.key);
      if (neighbours) neighbours.push(at);
      else joins.set(at.key, [at]);
    }
    segments.push({ edge, a: ends[0], b: ends[1], embedded });
  }
  const footprints: RoadFootprint[] = [];
  for (const {edge, a, b, embedded} of segments) {
    const start = miter(a, joins.get(a.key)!);
    const finish = miter(b, joins.get(b.key)!);
    const [x, y] = a.direction;
    const origin = locate(edge.context[0]);
    const at = (e: End, normal: Point2, shift: number): Point2 =>
      [e.point[0] + normal[0] * shift / e.metric[0], e.point[1] + normal[1] * shift / e.metric[1]];
    const append = (style: RoadSurfaceStyle, shift: number): void => {
      const half = style.widthMeters / 2;
      const ribbon = (from: Point2, to: Point2) => [at(a, from, shift + half), at(b, to, -shift - half),
        at(b, to, -shift + half), at(a, from, shift - half)];
      let polygon = ribbon(start, finish);
      const turns = polygon.map((p, i) => cross2(p, polygon[(i + 1) % 4]!, polygon[(i + 2) % 4]!));
      if (turns.some(k => k < 0) && turns.some(k => k > 0)) {
        // A very short edge at a switch can fold if its miter is longer than the edge.
        const [u, v] = b.direction;
        polygon = ribbon([-y, x], [-v, u]);
      }
      const offsetOrigin: Point2 = [origin[0] - y * shift / a.metric[0], origin[1] + x * shift / a.metric[1]];
      const side = Math.sign(shift) || 1;
      footprints.push({key: `rail/${edge.key}/${shift}`, polygon: signedArea(polygon) < 0 ? polygon.reverse() : polygon, style,
        paintProjection: {origin: offsetOrigin, along: [x * a.metric[0], y * a.metric[1]],
          across: [-y * a.metric[0] * side / half, x * a.metric[1] * side / half]}});
    };
    if (!embedded) append(ballast, 0);
    append(steel, -railOffset);
    append(steel, railOffset);
  }
  return footprints;
}
