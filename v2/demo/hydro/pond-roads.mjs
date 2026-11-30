import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { pointInRing } from '../../src/generation/environment/kernel.ts';
import { metricAt, roadFootprints } from '../../src/generation/roads/footprint.ts';
import { resolveRoadSurfaceStyle } from '../../src/generation/roads/surface-style.ts';
import { ZERO, ONE, add, compare, div, fraction, interpolate, key, sub, value } from '../../src/generation/roads/exact.ts';
import { bounds, cross, overlaps, partition } from '../../src/generation/water/geometry.ts';
import { WATER_LIMITS } from '../../src/generation/water/model.ts';

const ROAD_EDGE_TOLERANCE_METERS = .25;
const COORDINATE_SCALE = 2 ** 44;
const exact = ([u, v]) => ({
  u: fraction(Math.round(u * COORDINATE_SCALE), COORDINATE_SCALE),
  v: fraction(Math.round(v * COORDINATE_SCALE), COORDINATE_SCALE),
});

export function isOnWaterGeometry(geometry, u, v) {
  const point = exact([u, v]);
  return geometry.primitives.some(({polygon, bounds: box}) =>
    compare(point.u, box.west) >= 0 && compare(point.u, box.east) <= 0 &&
    compare(point.v, box.north) >= 0 && compare(point.v, box.south) <= 0 &&
    pointInRing(point, polygon) !== 'outside');
}

function nearBank(a, b, rings, start, end, length, { metric, maxDepth }, spend) {
  const steps = Math.max(1, Math.ceil(length / .5));
  const [u,v] = [value(a.u),value(a.v)], du = value(b.u)-u, dv = value(b.v)-v;
  for (let i = 0; i <= steps; i++) {
    const t = value(start) + value(sub(end,start))*i/steps, x = u + du*t, y = v + dv*t;
    let closest = Infinity;
    for (const ring of rings) for (let j = 0; j < ring.length; j++) {
      spend();
      const p=ring[j],q=ring[(j+1)%ring.length];
      const dx=(value(q.u)-value(p.u))*metric[0],dy=(value(q.v)-value(p.v))*metric[1];
      const ox=(x-value(p.u))*metric[0],oy=(y-value(p.v))*metric[1];
      const k=Math.max(0,Math.min(1,(ox*dx+oy*dy)/(dx*dx+dy*dy||1)));
      closest=Math.min(closest,Math.hypot(ox-k*dx,oy-k*dy));
    }
    // Distance to the border is 1-Lipschitz. Bound the space between probes
    // as well, so sparse samples never mistake a deeper section for a shore.
    if (closest + length/steps*.5 > maxDepth) return false;
  }
  return true;
}

function wetAxis(a, b, rings, length, spend, shallow) {
  const cuts = new Map([['0', ZERO], ['1', ONE]]);
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    spend();
    const c = ring[i], d = ring[(i + 1) % ring.length];
    const left = cross(a, b, c), right = cross(a, b, d);
    if (left.n < 0n && right.n < 0n || left.n > 0n && right.n > 0n) continue;
    const entry = cross(c, d, a), exit = cross(c, d, b);
    if (compare(entry, exit) === 0) continue;
    const t = div(entry, sub(entry, exit));
    if (compare(t, ZERO) > 0 && compare(t, ONE) < 0) cuts.set(key(t), t);
  }
  const sorted = [...cuts.values()].sort(compare);
  let wetLength = 0;
  for (let i = 1; i < sorted.length; i++) {
    const start = sorted[i - 1], end = sorted[i];
    const midpoint = interpolate(a, b, div(add(start, end), fraction(2)));
    spend(rings.reduce((sum, ring) => sum + ring.length, 0));
    if (pointInRing(midpoint, rings[0]) === 'inside' &&
      rings.slice(1).every(ring => pointInRing(midpoint, ring) === 'outside')) {
      const span = length * value(sub(end, start));
      if (shallow && nearBank(a,b,rings,start,end,span,shallow,spend)) continue;
      wetLength += span;
      if (wetLength > ROAD_EDGE_TOLERANCE_METERS) return true;
    }
  }
  return false;
}

/** A paved road whose axis runs beside a standing basin owns the small
 * overlap with its estimated road width. A genuinely wet axis is still
 * deferred as a crossing. The original ring continues to constrain the
 * level from measured bank heights. */
export function reconcilePondRoadEdges(graph, geometries) {
  if (!geometries.some(geometry => geometry.basins.length)) return geometries;
  const pavement = graph.edges.flatMap(edge => {
    if (edge.attributes.structure !== 'ground') return [];
    const style = resolveRoadSurfaceStyle(edge.attributes);
    if (!style || style.material === 'earth') return [];
    return [{edge, width: style.widthMeters,
      u: [value(edge.a.u), value(edge.b.u)], v: [value(edge.a.v), value(edge.b.v)]}];
  });
  if (!pavement.length) return geometries;
  return geometries.map(geometry => {
    if (!geometry.basins.length) return geometry;
    let operations = 0;
    const spend = (amount = 1) => {
      operations += amount;
      if (operations > WATER_LIMITS.maxOperations) throw new Error('HYDRO_POND_ROAD_BUDGET');
    };
    try {
      const cutters = new Map();
      for (const basin of geometry.basins) {
        const box = bounds(basin.rings[0]);
        const middle = [(value(box.west) + value(box.east)) / 2, (value(box.north) + value(box.south)) / 2];
        const metric = metricAt(middle);
        // Keep shore treatment local to small bodies. Large lakes belong to
        // regional shoreline reconciliation and retain their mapped geometry.
        if ((value(box.east) - value(box.west)) * metric[0] > 300 ||
          (value(box.south) - value(box.north)) * metric[1] > 300) continue;
        const edges = [];
        for (const {edge, width, u, v} of pavement) {
          spend();
          const margin = width / 2 + .05;
          if (Math.min(...u) > value(box.east) + margin / metric[0] ||
            Math.max(...u) < value(box.west) - margin / metric[0] ||
            Math.min(...v) > value(box.south) + margin / metric[1] ||
            Math.max(...v) < value(box.north) - margin / metric[1]) continue;
          const length = Math.hypot((u[1] - u[0]) * metric[0], (v[1] - v[0]) * metric[1]);
          const wet = rings => wetAxis(edge.a,edge.b,rings,length,spend);
          if (!wet(basin.rings)) {
            edges.push(edge);
          } else if (basin.roadContourSources?.some(rings => !wet(rings)) &&
            !wetAxis(edge.a,edge.b,basin.rings,length,spend,{metric,maxDepth:Math.min(width/2, 2.5)})) {
            // A small discrepancy between two verified copies can place
            // the bank over a road known to run beside the original basin.
            edges.push(edge);
          }
        }
        if (!edges.length) continue;
        const id = cellId(geometry.z, geometry.x, geometry.y);
        const local = roadFootprints({ ...graph, edges }, id).map(road => {
          const polygon = road.polygon.map(exact);
          return { polygon, bounds: bounds(polygon) };
        });
        if (local.length) cutters.set(basin.key, local);
      }
      if (!cutters.size) return geometry;
      const primitives = [];
      let changed = false;
      for (const primitive of geometry.primitives) {
        let pieces = [primitive];
        for (const cutter of cutters.get(primitive.basinKey) ?? []) {
          if (!overlaps(primitive.bounds, cutter.bounds)) continue;
          pieces = pieces.flatMap(piece => {
            spend();
            if (!overlaps(piece.bounds, cutter.bounds)) return [piece];
            const result = partition(piece.polygon, cutter.polygon);
            if (!result.inside.length) return [piece];
            changed = true;
            return result.outside.map(polygon => ({ ...piece, polygon, bounds: bounds(polygon) }));
          });
          if (pieces.length > WATER_LIMITS.maxPieces) throw new Error('HYDRO_POND_ROAD_BUDGET');
        }
        primitives.push(...pieces.map((piece, index) => piece === primitive ? piece : { ...piece, key: `${primitive.key}/shore/${index}` }));
        if (primitives.length > WATER_LIMITS.maxSourceTriangles) throw new Error('HYDRO_POND_ROAD_BUDGET');
      }
      return changed ? { ...geometry, primitives } : geometry;
    } catch (error) {
      if (error.message !== 'HYDRO_POND_ROAD_BUDGET' && !/^ROAD_SURFACE_[A-Z]+_BUDGET$/.test(error.message)) throw error;
      return geometry;
    }
  });
}
