import earcut from 'earcut';
import { pointInRing } from '../../src/generation/environment/kernel.ts';
import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';
import { canonicalBasinRings } from '../../src/generation/hydro/profiles.ts';
import { ZERO, ONE, add, compare, div, fraction, interpolate, key, pointKey, sub, value } from '../../src/generation/roads/exact.ts';
import { area2, bounds, cross, intersect, overlaps } from '../../src/generation/water/geometry.ts';
import { WATER_LIMITS } from '../../src/generation/water/model.ts';

const MAX_SPAN_METERS = 300;
const MIN_SHARED_AREA = .5;
const MIN_SHARED_FRACTION = .25;
const MIN_DUPLICATE_FRACTION = .8;
const MAX_COMPONENT_POINTS = 512;
const HALF = fraction(1,2);
const BUDGET = 'HYDRO_POND_CONTOUR_BUDGET';

function trianglesOf(rings) {
  const origin = rings[0][0], points = [], flat = [], holes = [];
  for (const ring of rings) {
    if (points.length) holes.push(points.length);
    for (const p of ring) {
      points.push(p);
      flat.push(value(sub(p.u, origin.u)), value(sub(p.v, origin.v)));
    }
  }
  const indices = earcut(flat, holes, 2);
  if (!indices.length || earcut.deviation(flat, holes, 2, indices) > 1e-9) return [];
  const triangles = [];
  for (let i = 0; i < indices.length; i += 3) {
    const tri = indices.slice(i, i + 3).map(j => points[j]);
    triangles.push({ polygon: area2(tri).n < 0n ? tri.reverse() : tri, box: bounds(tri) });
  }
  return triangles;
}

function overlapArea(a, b, spend) {
  let shared = 0;
  for (const first of a.triangles ??= trianglesOf(a.rings))
    for (const second of b.triangles ??= trianglesOf(b.rings)) {
      spend();
      if (overlaps(first.box, second.box)) {
        const patch = intersect(first.polygon, second.polygon);
        shared += Math.abs(value(area2(patch))) / 2;
      }
    }
  return shared;
}

function addCut(segment, t) {
  if (compare(t, ZERO) > 0 && compare(t, ONE) < 0) segment.cuts.set(key(t), t);
}

function splitAtIntersection(a, b) {
  const lineA = [cross(b.p, b.q, a.p), cross(b.p, b.q, a.q)];
  const lineB = [cross(a.p, a.q, b.p), cross(a.p, a.q, b.q)];
  if (lineA.every(n => n.n === 0n) && lineB.every(n => n.n === 0n)) {
    const axis = compare(a.p.u, a.q.u) === 0 ? 'v' : 'u';
    for (const [edge, other] of [[a,b], [b,a]]) {
      const delta = sub(edge.q[axis], edge.p[axis]);
      for (const p of [other.p, other.q]) addCut(edge, div(sub(p[axis], edge.p[axis]), delta));
    }
    return;
  }
  if (lineA[0].n * lineA[1].n > 0n || lineB[0].n * lineB[1].n > 0n) return;
  addCut(a, div(lineA[0], sub(...lineA)));
  addCut(b, div(lineB[0], sub(...lineB)));
}

function unionRings(group, spend) {
  const segments = [];
  for (const [owner, {rings}] of group.entries()) for (const [i, ring] of rings.entries()) {
    // Always orient water to the left, including when a source reverses a hole.
    const oriented = (area2(ring).n > 0n) === (i === 0) ? ring : [...ring].reverse();
    for (const [j, p] of oriented.entries()) {
      const q = oriented[(j + 1) % oriented.length];
      if (pointKey(p) !== pointKey(q)) segments.push({ owner, p, q, cuts: new Map([['0',ZERO], ['1',ONE]]) });
    }
  }
  if (segments.length > MAX_COMPONENT_POINTS) return null;
  for (const [i, a] of segments.entries()) for (let j = i + 1; j < segments.length; j++) {
    spend();
    if (a.owner !== segments[j].owner) splitAtIntersection(a, segments[j]);
  }
  const boundary = new Map();
  for (const { owner, p, q, cuts } of segments) {
    const ordered = [...cuts.values()].sort(compare);
    for (let i = 1; i < ordered.length; i++) {
      const start = ordered[i-1], end = ordered[i];
      const mid = interpolate(p, q, div(add(start, end), fraction(2)));
      const insideNeighbour = group.some(({rings, points}, j) => {
        if (j === owner) return false;
        spend(points);
        return pointInRing(mid, rings[0]) === 'inside' &&
          rings.slice(1).every(hole => pointInRing(mid, hole) === 'outside');
      });
      if (insideNeighbour) continue;
      const a = interpolate(p, q, start), b = interpolate(p, q, end);
      const from = pointKey(a), to = pointKey(b), forward = from < to;
      const id = forward ? from + ';' + to : to + ';' + from;
      const edge = boundary.get(id) ?? { a: forward ? a : b, b: forward ? b : a, forward: false, backward: false };
      edge[forward ? 'forward' : 'backward'] = true;
      boundary.set(id, edge);
    }
  }
  const next = new Map();
  for (const edge of boundary.values()) {
    if (edge.forward === edge.backward) continue;
    const [from, to] = edge.forward ? [edge.a, edge.b] : [edge.b, edge.a];
    const id = pointKey(from);
    if (next.has(id)) return null;
    next.set(id, { from, to });
  }
  const rings = [];
  while (next.size) {
    const origin = next.keys().next().value, ring = [];
    let cursor = origin;
    do {
      const edge = next.get(cursor);
      if (!edge) return null;
      ring.push(edge.from);
      next.delete(cursor);
      cursor = pointKey(edge.to);
    } while (cursor !== origin);
    rings.push(ring.filter((p, i) => cross(ring[(i + ring.length - 1) % ring.length], p, ring[(i + 1) % ring.length]).n !== 0n));
  }
  const outer = rings.filter(ring => area2(ring).n > 0n), holes = rings.filter(ring => area2(ring).n < 0n);
  if (outer.length !== 1 || holes.some(ring => pointInRing(ring[0], outer[0]) !== 'inside')) return null;
  return canonicalBasinRings([outer[0], ...holes]).rings;
}

/** Distinct polygons with real shared water can represent one enclosed
 * basin. Preserve the exterior and islands, and sample the water level from
 * that boundary alone. Mere touches, tiny overlaps and open bodies stay
 * independent. A known closed contour anchors each reconciliation. */
export function reconcilePondContours(bodies, standing, permitsStanding) {
  const roadContourSources = new Map();
  const byOutline = new Map();
  for (const body of bodies) {
    const {key: outline, rings} = canonicalBasinRings(standing.get(body.key) ?? body.rings);
    const existing = byOutline.get(outline);
    if (existing) {
      existing.members.push(body);
      continue;
    }
    const box = bounds(rings[0]), north = value(box.north), south = value(box.south);
    const [eastMeters, southMeters] = metricFactors((north + south) / 2);
    if ((value(box.east) - value(box.west)) * eastMeters > MAX_SPAN_METERS ||
      (south - north) * southMeters > MAX_SPAN_METERS) continue;
    const points = rings.reduce((sum, ring) => sum + ring.length, 0);
    if (points > MAX_COMPONENT_POINTS) continue;
    const area = rings.reduce((sum, ring, i) => sum + (i ? -1 : 1) * Math.abs(value(area2(ring))) / 2, 0);
    byOutline.set(outline, { outline, box, rings, points, area, metric: eastMeters * southMeters, members: [body], copies: new Set() });
  }
  const candidates = [...byOutline.values()].sort((a, b) => a.outline.localeCompare(b.outline));
  const roots = candidates.map((_, i) => i);
  const root = i => {
    while (roots[i] !== i) i = roots[i];
    return i;
  };
  let operations = 0;
  const spend = (amount = 1) => {
    operations += amount;
    if (operations > WATER_LIMITS.maxOperations) throw new Error(BUDGET);
  };
  try {
    for (const [i, a] of candidates.entries()) for (let j = i + 1; j < candidates.length; j++) {
      spend();
      const b = candidates[j];
      if (!overlaps(a.box,b.box)) continue;
      const shared = overlapArea(a,b,spend);
      if (shared >= MIN_DUPLICATE_FRACTION * Math.max(a.area,b.area)) a.copies.add(b.outline);
      if (shared >= Math.max(MIN_SHARED_AREA / Math.min(a.metric, b.metric), MIN_SHARED_FRACTION * Math.min(a.area,b.area)))
        roots[root(j)] = root(i);
    }
    const components = new Map();
    for (const [i, body] of candidates.entries()) {
      const id = root(i), component = components.get(id) ?? [];
      component.push(body);
      components.set(id,component);
    }
    for (const group of components.values()) {
      if (group.length < 2) continue;
      const closed = group.filter(({members}) => members.some(body => standing.has(body.key)));
      if (!closed.length) continue;
      const rings = unionRings(group, spend);
      if (!rings || !permitsStanding(rings)) continue;
      const box = bounds(rings[0]), metric = metricFactors((value(box.north) + value(box.south))/2);
      if ((value(box.east)-value(box.west))*metric[0] > MAX_SPAN_METERS ||
        (value(box.south)-value(box.north))*metric[1] > MAX_SPAN_METERS) continue;
      if (group.every((a, i) => group.slice(i + 1).every(b => a.copies.has(b.outline))))
        roadContourSources.set(rings, closed.map(body => body.rings));
      for (const {members} of group) for (const body of members) standing.set(body.key, rings);
    }
  } catch (error) {
    if (error.message !== BUDGET) throw error;
  }
  return roadContourSources;
}
