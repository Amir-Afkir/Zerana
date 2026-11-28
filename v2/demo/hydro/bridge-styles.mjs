import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { regionalBridgeHints } from '../regional/assembly.mjs';

const LOOKUP_LEVEL = 19;
const LOOKUP_SCALE = 2 ** LOOKUP_LEVEL;
const ALIGNMENT_METERS = 8;

function stationAt(stations, distance) {
  const index = stations.findIndex(station => station.distanceMeters >= distance);
  if (index <= 0) return stations[index < 0 ? stations.length - 1 : 0];
  const a = stations[index - 1], b = stations[index];
  const t = (distance - a.distanceMeters) / (b.distanceMeters - a.distanceMeters);
  return {u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t};
}

function alignmentVotes(profile, hints) {
  const start = profile.spanStartMeters, length = profile.spanEndMeters - start;
  const width = Math.max(ALIGNMENT_METERS, profile.widthMeters / 2 + 2);
  const samples = [.15, .32, .5, .68, .85].map(t => {
    const station = stationAt(profile.stations, start + t * length);
    const before = stationAt(profile.stations, start + (t - .05) * length);
    const after = stationAt(profile.stations, start + (t + .05) * length);
    const [mx, my] = metricAt([station.u, station.v]);
    return {...station, mx, my, dx: (after.u - before.u) * mx, dy: (after.v - before.v) * my};
  });
  const votes = new Map();
  for (const sample of samples) {
    const matched = new Set();
    for (const hint of hints) for (const path of hint.paths) {
      for (let i = 1; i < path.length; i++) {
        const [u0, v0] = path[i - 1], [u1, v1] = path[i];
        const shift = Math.round(sample.u - u0);
        const ax = (u0 + shift - sample.u) * sample.mx, ay = (v0 - sample.v) * sample.my;
        const bx = (u1 + shift - sample.u) * sample.mx, by = (v1 - sample.v) * sample.my;
        if (Math.min(ax, bx) > width || Math.max(ax, bx) < -width ||
            Math.min(ay, by) > width || Math.max(ay, by) < -width) continue;
        const dx = bx - ax, dy = by - ay, squared = dx * dx + dy * dy;
        if (squared === 0 || Math.abs(dx * sample.dx + dy * sample.dy) < .8 * Math.sqrt(squared) * Math.hypot(sample.dx, sample.dy)) continue;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / squared));
        if (Math.hypot(ax + dx * t, ay + dy * t) <= width) {
          matched.add(hint.style);
          break;
        }
      }
    }
    if (matched.size === 1) {
      const [style] = matched;
      votes.set(style, (votes.get(style) ?? 0) + 1);
    }
  }
  return [...votes].find(([, count]) => count >= 3)?.[0];
}

/** Both regions resolving the same span consult the same pack, even at a source seam. */
export async function resolveRegionalBridgeStyles(profiles, regional, signal) {
  if (!regional.base || !profiles.length) return {profiles, attributions: []};
  const attributions = new Set();
  const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
  const resolved = await Promise.all(profiles.map(async profile => {
    if (profile.ramp || profile.attributes.bridgeStyle) return profile;
    const {u, v} = stationAt(profile.stations, (profile.spanStartMeters + profile.spanEndMeters) / 2);
    const x = Math.floor((u - Math.floor(u)) * LOOKUP_SCALE);
    const y = Math.min(LOOKUP_SCALE - 1, Math.floor(v * LOOKUP_SCALE));
    let input;
    try { input = await regional.load(cellId(LOOKUP_LEVEL, x, y), lookupSignal); }
    catch { signal.throwIfAborted(); return profile; }
    const style = alignmentVotes(profile, regionalBridgeHints(input));
    if (!style) return profile;
    for (const source of input.sources) if (source.collection === 'bridges') attributions.add(source.attribution);
    return {...profile, structuralStyle: style};
  }));
  return {profiles: resolved, attributions: [...attributions].sort()};
}
