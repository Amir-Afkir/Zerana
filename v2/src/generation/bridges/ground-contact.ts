import type { RoadApproachTriangle } from '../roads/approach-contact.js';
import { cross2, intersectConvex } from '../roads/convex.js';
import type { ConvexPolygon, Point2 } from '../roads/convex.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';

type Weights = readonly [number, number, number];

export interface FittedTopVertex {
  readonly weights: Weights;
  readonly upMeters: number;
}

export type FittedTopFace = readonly [FittedTopVertex, FittedTopVertex, FittedTopVertex];

const MAX_GROUND_LIFT_METERS = .12;
const MAX_GROUND_DEFICIT_METERS = MAX_GROUND_LIFT_METERS * 2;
const MIN_GROUND_LIFT_METERS = .003;

type GroundPatch = {
  readonly polygon: ConvexPolygon;
  readonly deficitAt: (point: Point2) => number;
};

function splitAtDeficit(polygon: ConvexPolygon, deficitAt: GroundPatch['deficitAt'], threshold: number) {
  const low: Point2[] = [], high: Point2[] = [];
  let previous = polygon[polygon.length - 1]!;
  let previousGap = deficitAt(previous) - threshold;
  for (const point of polygon) {
    const gap = deficitAt(point) - threshold;
    if ((gap < 0 && previousGap > 0) || (gap > 0 && previousGap < 0)) {
      const t = previousGap / (previousGap - gap);
      const shared: Point2 = [
        previous[0] + (point[0] - previous[0]) * t,
        previous[1] + (point[1] - previous[1]) * t,
      ];
      low.push(shared);
      high.push(shared);
    }
    if (gap <= 0) low.push(point);
    if (gap >= 0) high.push(point);
    previous = point;
    previousGap = gap;
  }
  return {low, high};
}

/** Fold a near-grade top onto the same facets used by the terrain mesh. Each
 * returned triangle stays in one terrain facet and one affine lift interval. */
export function fitBridgeTopToTerrain(terrain: TerrainCellPacket, top: RoadApproachTriangle): readonly FittedTopFace[] | null {
  const {id, positions, subdivisions: n} = terrain;
  const scale = n * 2 ** id.level;
  const gridPoint = ([u, v]: RoadApproachTriangle[number]): Point2 => [u * scale - id.x * n, v * scale - id.y * n];
  const [a, b, c] = [gridPoint(top[0]), gridPoint(top[1]), gridPoint(top[2])] as const;
  const area = cross2(a, b, c);
  if (Math.abs(area) <= 1e-18) return null;
  const footprint = [a, b, c];
  const cornerY = (x: number, y: number) => positions[(y * (n + 1) + x) * 3 + 1]!;
  const weightsAt = (point: Point2): Weights => {
    const wb = cross2(a, point, c) / area;
    const wc = cross2(a, b, point) / area;
    return [1 - wb - wc, wb, wc];
  };
  const deckY = ([wa, wb, wc]: Weights) => top[0][2] * wa + top[1][2] * wb + top[2][2] * wc;
  const minX = Math.max(0, Math.floor(Math.min(...footprint.map(point => point[0]))));
  const maxX = Math.min(n - 1, Math.floor(Math.max(...footprint.map(point => point[0]))));
  const minY = Math.max(0, Math.floor(Math.min(...footprint.map(point => point[1]))));
  const maxY = Math.min(n - 1, Math.floor(Math.max(...footprint.map(point => point[1]))));
  const patches: GroundPatch[] = [];
  let liftable = false;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const nw: Point2 = [x, y], ne: Point2 = [x + 1, y], sw: Point2 = [x, y + 1], se: Point2 = [x + 1, y + 1];
    const hNW = cornerY(x, y), hNE = cornerY(x + 1, y), hSW = cornerY(x, y + 1), hSE = cornerY(x + 1, y + 1);
    for (const north of [true, false]) {
      const polygon = intersectConvex(footprint, north ? [nw, ne, sw] : [ne, se, sw]);
      if (!polygon.length) continue;
      const deficitAt = ([px, py]: Point2): number => {
        const dx = px - x, dy = py - y;
        const ground = north ? hNW + (hNE - hNW) * dx + (hSW - hNW) * dy
          : hSE + (hSW - hSE) * (1 - dx) + (hNE - hSE) * (1 - dy);
        return ground - deckY(weightsAt([px, py]));
      };
      const deficits = polygon.map(deficitAt);
      liftable ||= Math.max(...deficits) > MIN_GROUND_LIFT_METERS && Math.min(...deficits) < MAX_GROUND_DEFICIT_METERS;
      patches.push({polygon, deficitAt});
    }
  }
  if (!liftable) return null;

  const faces: FittedTopFace[] = [];
  for (const {polygon, deficitAt} of patches) {
    // Split at the knees so no triangle edge interpolates across a change
    // in the lift slope. Strict checks keep a whole coplanar patch unique.
    const split = (candidate: ConvexPolygon, at: number): ConvexPolygon[] => {
      if (!candidate.some(point => deficitAt(point) < at) || !candidate.some(point => deficitAt(point) > at))
        return [candidate];
      const {low, high} = splitAtDeficit(candidate, deficitAt, at);
      return [low, high];
    };
    const fitted = (point: Point2): FittedTopVertex => {
      const weights = weightsAt(point);
      const deficit = deficitAt(point);
      const lift = Math.max(0, Math.min(deficit, MAX_GROUND_DEFICIT_METERS - deficit));
      return {weights, upMeters: deckY(weights) + lift};
    };
    const parts = split(polygon, 0)
      .flatMap(candidate => split(candidate, MAX_GROUND_LIFT_METERS))
      .flatMap(candidate => split(candidate, MAX_GROUND_DEFICIT_METERS));
    for (const part of parts) {
      for (let i = 1; i + 1 < part.length; i++) {
        const first = part[0]!, second = part[i]!, third = part[i + 1]!;
        if (Math.abs(cross2(first, second, third)) <= 1e-18) continue;
        faces.push([fitted(first), fitted(second), fitted(third)]);
      }
    }
  }
  return faces.length ? faces : null;
}
