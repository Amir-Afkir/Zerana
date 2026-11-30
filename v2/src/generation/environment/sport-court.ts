import type { WorldCellId } from '../../geo/cell-scheme.js';
import { parcelFrame } from './parcel.js';

const layouts = {
  football: { id: 1, length: 105, width: 68, minLength: 18, stroke: .11 },
  basketball: { id: 2, length: 28, width: 15, minLength: 11, stroke: .05 },
  tennis: { id: 3, length: 23.77, width: 10.97, minLength: 11, stroke: .05 },
  volleyball: { id: 4, length: 18, width: 9, minLength: 8, stroke: .05 },
} as const;

export const SPORT_COURTS = Object.freeze({ maxPerCell: 8, valuesPerCourt: 12 });
type Point = readonly [number, number];
type Sport = keyof typeof layouts;

export function sportForPitch(sourceClass: string, sourceType: string): Sport | undefined {
  if (sourceClass !== 'pitch') return undefined;
  for (const tag of sourceType.toLowerCase().split(';')) {
    const type = tag.trim();
    if (type === 'soccer') return 'football';
    if (Object.hasOwn(layouts, type)) return type as Sport;
  }
  return undefined;
}

/** Stable metre frame in the source parcel. Adapt the entire line layout
 * proportionally for small municipal courts, while retaining paint width. */
export function sportCourtFrame(outer: readonly Point[], sport: Sport) {
  const frame = parcelFrame(outer);
  if (!frame) return null;
  const layout = layouts[sport];
  const length = frame.a1 - frame.a0, width = frame.b1 - frame.b0;
  const margin = sport === 'football' ? Math.min(.6, width * .025) : Math.min(.35, width * .035);
  const scale = Math.min(1, (length - 2 * margin) / layout.length, (width - 2 * margin) / layout.width);
  if (scale * layout.length < layout.minLength) return null;
  return { frame, layout, scale, centreA: (frame.a0 + frame.a1) / 2, centreB: (frame.b0 + frame.b1) / 2 };
}

/** Coordinate transform from the renderer's south-origin terrain UV to the
 * same court across child cells and rebases. Parameters stay close to zero. */
export function sportCourtTileParameters(court: NonNullable<ReturnType<typeof sportCourtFrame>>,
  id: WorldCellId): readonly number[] {
  const { frame, layout, scale, centreA, centreB } = court;
  const n = 2 ** id.level, west = id.x / n, east = (id.x + 1) / n;
  const north = id.y / n, south = (id.y + 1) / n;
  const shift = Math.round((west + east) / 2 - frame.world(centreA, centreB)[0]);
  const a = frame.project([west - shift, south]), b = frame.project([east - shift, south]);
  const c = frame.project([west - shift, north]);
  return [a[0] - centreA, b[0] - a[0], c[0] - a[0], layout.length / 2,
    a[1] - centreB, b[1] - a[1], c[1] - a[1], layout.width / 2,
    layout.id, scale, layout.stroke, 0];
}
