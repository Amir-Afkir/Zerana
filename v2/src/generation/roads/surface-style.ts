import type { RoadAttributes, RoadCategory } from './model.js';

/** Versioned visual defaults, not observations and not lane-count inference. */
export const ROAD_STYLE_VERSION = 'road-surface-style-v12';
export const ROAD_MATERIAL_MODE = { earth: 9, paving: 10, curb: 11, steppingStones: 12, stoneWall: 13,
  compactedTrail: 14, wetQuay: 15, earthJoin: 16, compactedTrailJoin: 17, ballast: 18, steelRail: 19,
  stoneSetts: 20, settFrontage: 21, boulevard: 22 } as const;
/** Distant masonry packs metres above water beside the legacy 1–2 range. */
export const QUAY_WATERLINE_OFFSET=64;
export type SurfaceMaterial = 'asphalt' | 'paved-path' | 'earth';
export interface RoadSurfaceStyle {
  readonly widthMeters: number;
  readonly widthProvenance: 'estimated' | 'surveyed';
  readonly material: SurfaceMaterial;
  readonly materialProvenance: 'source-classification' | 'estimated';
  readonly priority: number;
  /** Plain, edge, centre, verge, zebra, left/right/both cycle lanes, paving slabs, and kerbs. */
  readonly paintMode: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | typeof ROAD_MATERIAL_MODE.curb |
    typeof ROAD_MATERIAL_MODE.steppingStones | typeof ROAD_MATERIAL_MODE.compactedTrail |
    typeof ROAD_MATERIAL_MODE.ballast | typeof ROAD_MATERIAL_MODE.steelRail | typeof ROAD_MATERIAL_MODE.stoneSetts |
    typeof ROAD_MATERIAL_MODE.settFrontage | typeof ROAD_MATERIAL_MODE.boulevard;
  /** Linear RGB, consumed by a vertex-color material. */
  readonly color: readonly [number, number, number];
}

export function roadAppearanceMode(style: RoadSurfaceStyle, projected: boolean, radial = false): number {
  if (style.paintMode === ROAD_MATERIAL_MODE.compactedTrail) return radial ? ROAD_MATERIAL_MODE.compactedTrailJoin : style.paintMode;
  if (style.material === 'earth') return radial ? ROAD_MATERIAL_MODE.earthJoin : ROAD_MATERIAL_MODE.earth;
  if (style.paintMode === ROAD_MATERIAL_MODE.curb || style.paintMode === ROAD_MATERIAL_MODE.stoneSetts ||
      style.paintMode === ROAD_MATERIAL_MODE.settFrontage ||
      projected && style.paintMode) return style.paintMode;
  return style.material === 'paved-path' ? ROAD_MATERIAL_MODE.paving : 0;
}
export const SETT_FRONTAGE_STYLE: RoadSurfaceStyle = {
  widthMeters:0,widthProvenance:'estimated',material:'paved-path',materialProvenance:'estimated',
  priority:0,paintMode:ROAD_MATERIAL_MODE.settFrontage,color:[.263,.244,.212],
};
export const DEFAULT_ROAD_WIDTHS: Readonly<Partial<Record<RoadCategory, number>>> = Object.freeze({
  MOTORWAY: 10.5, TRUNK: 9, PRIMARY: 7, SECONDARY: 6.5, TERTIARY: 6,
  STREET: 5.5, SERVICE: 3.5, TRACK: 3, PEDESTRIAN: 3,
  CYCLEWAY: 2.5, FOOTWAY: 1.8, TRAIL: 1.2,
});
export const MAX_ROAD_WIDTH_METERS = 10.5;
/** Structure is an independent eligibility check. Unknown/deferred structures
 * never become flat ground infrastructure. Layer is drawing order, not height. */
export function resolveRoadSurfaceStyle(a: RoadAttributes): RoadSurfaceStyle | null {
  if (!['ground', 'ford'].includes(a.structure) || (a.layer !== null && a.layer !== 0)) return null;
  let widthMeters = DEFAULT_ROAD_WIDTHS[a.category];
  if (widthMeters === undefined) return null;
  if (a.sourceClass.endsWith('_link')) widthMeters = 4;
  if (a.category === 'STREET' && a.oneway === 'forward') widthMeters = 3.5;
  const path = ['FOOTWAY', 'CYCLEWAY', 'TRAIL', 'PEDESTRIAN'].includes(a.category);
  const stepping = path && a.pedestrianFinish === 'stepping-stones';
  const setts = a.surface!=='unpaved'&&path&&a.pedestrianFinish==='stone-setts';
  const compacted = path && a.pedestrianFinish === 'compacted-trail';
  if (compacted) widthMeters = 1.15;
  const earth = compacted || a.surface === 'unpaved' || (a.surface === 'unknown' && ['TRACK', 'TRAIL'].includes(a.category));
  const material: SurfaceMaterial = earth ? 'earth' : path ? 'paved-path' : 'asphalt';
  const painted = material === 'asphalt' && widthMeters >= 6 && a.structure === 'ground';
  const verge = material === 'asphalt' && a.category === 'STREET' && a.structure === 'ground';
  return Object.freeze({ widthMeters, widthProvenance: 'estimated', material,
    materialProvenance: a.surface === 'unknown' ? 'estimated' : 'source-classification',
    priority: path ? 1 : 2,
    paintMode: compacted ? ROAD_MATERIAL_MODE.compactedTrail : stepping ? ROAD_MATERIAL_MODE.steppingStones : setts ? ROAD_MATERIAL_MODE.stoneSetts
      : painted ? (a.oneway === 'forward' || a.category === 'MOTORWAY' ? 1 : 2) : verge ? 3 : 0,
    color: compacted ? [.23,.210,.173] as const : stepping ? [.51,.49,.43] as const : setts ? [.29,.263,.224] as const
      : material === 'asphalt' ? [.065, .074, .085] as const
      : material === 'earth' ? [.265,.242,.201] as const : [.34, .32, .28] as const,
  });
}
