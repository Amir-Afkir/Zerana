import type { Vec3 } from '../../geo/linear.js';
import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import { cross2, partitionConvex, signedArea } from './convex.js';
import type { ConvexPolygon, Point2 } from './convex.js';
import type { RoadApproachTriangle } from './approach-contact.js';
import type { StreetCrossingMarking } from './street-layout.js';

type Projection = StreetCrossingMarking['projection'];
type PaintedVertex = { readonly weights: Vec3 };
interface PaintedFace {
  readonly vertices: readonly [PaintedVertex, PaintedVertex, PaintedVertex];
  readonly projection?: Projection;
}

// A mapped crossing on the lower road must not paint the crossing span.
const MAX_CROSSING_HEIGHT_FROM_GROUND_METERS = .45;

/** Split the visible approach top into complementary paint areas. All
 * resulting vertices lie on the source road triangle. */
export function bridgeCrossingPainter(terrain: TerrainCellPacket, crossings: readonly StreetCrossingMarking[]) {
  const n = terrain.subdivisions, scale = n * 2 ** terrain.id.level;
  const point = ([u, v]: Point2): Point2 => [u * scale - terrain.id.x * n, v * scale - terrain.id.y * n];
  const marks = crossings.map(mark => ({...mark, polygon: mark.polygon.map(point)}));
  const groundY = ([x, y]: Point2): number => {
    const col = Math.max(0, Math.min(n - 1, Math.floor(x))), row = Math.max(0, Math.min(n - 1, Math.floor(y)));
    const dx = Math.max(0, Math.min(1, x - col)), dy = Math.max(0, Math.min(1, y - row));
    const a = row * (n + 1) + col, b = a + 1, c = a + n + 1, d = c + 1;
    const up = (i: number): number => terrain.positions[i * 3 + 1]!;
    return dx + dy <= 1 ? (1 - dx - dy) * up(a) + dx * up(b) + dy * up(c)
      : (1 - dy) * up(b) + (1 - dx) * up(c) + (dx + dy - 1) * up(d);
  };

  return ([a, b, c]: RoadApproachTriangle): readonly PaintedFace[] | null => {
    const p = point([a[0], a[1]]), q = point([b[0], b[1]]), r = point([c[0], c[1]]);
    const twiceArea = cross2(p, q, r);
    if (Math.abs(twiceArea) <= 1e-18) return null;
    const weights = (s: Point2): Vec3 => {
      const y = cross2(p, s, r) / twiceArea, z = cross2(p, q, s) / twiceArea;
      return [1 - y - z, y, z];
    };
    const compatible = (s: Point2): boolean => {
      const w = weights(s), up = a[2] * w[0] + b[2] * w[1] + c[2] * w[2];
      return Math.abs(up - groundY(s)) <= MAX_CROSSING_HEIGHT_FROM_GROUND_METERS;
    };
    const faces: PaintedFace[] = [];
    const emit = (polygon: ConvexPolygon, projection?: Projection): void => {
      for (let i = 1; i + 1 < polygon.length; i++) {
        const x = polygon[0]!, y = polygon[i]!, z = polygon[i + 1]!;
        if (Math.abs(signedArea([x, y, z])) <= 1e-18) continue;
        const vertices = twiceArea > 0
          ? [{weights:weights(x)}, {weights:weights(y)}, {weights:weights(z)}] as const
          : [{weights:weights(x)}, {weights:weights(z)}, {weights:weights(y)}] as const;
        faces.push({vertices, ...(projection ? {projection} : {})});
      }
    };

    let remaining: ConvexPolygon[] = [twiceArea > 0 ? [p,q,r] : [p,r,q]];
    for (const mark of marks) {
      const next: ConvexPolygon[] = [];
      for (const polygon of remaining) {
        const {inside, outside} = partitionConvex(polygon, mark.polygon);
        if (!inside.length || !inside.every(compatible)) {
          next.push(polygon);
          continue;
        }
        emit(inside, mark.projection);
        next.push(...outside);
      }
      remaining = next;
      if (!remaining.length) break;
    }
    if (!faces.length) return null;
    for (const polygon of remaining) emit(polygon);
    return faces;
  };
}
