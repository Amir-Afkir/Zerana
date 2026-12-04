import type { RoadAttributes } from '../roads/model.js';

/** The solved bridge and ramp geometry used to place walls before cell clipping. */
export interface WallBridgeProfile {
  readonly key: string;
  readonly attributes: RoadAttributes;
  readonly widthMeters: number;
  readonly thicknessMeters: number;
  readonly stations: readonly { readonly u: number; readonly v: number;
    readonly heightMeters: number; readonly distanceMeters: number }[];
  readonly spanStartMeters?: number;
  readonly spanEndMeters?: number;
  readonly ramp?: true;
  readonly rampParentKey?: string;
  readonly rampEndParentKey?: string;
  readonly rampSourceKeys?: readonly string[];
  readonly rampOpenings?: readonly { readonly distanceMeters: number; readonly radiusMeters: number;
    readonly side: -1 | 1 }[];
}

/** Normalized Mercator location and heights in the source terrain datum. */
export interface RetainingWallStation {
  readonly u: number;
  readonly v: number;
  readonly bottomMeters: number;
  readonly topMeters: number;
  readonly guardHeightMeters: number;
  readonly leftWaterlineMeters?: number;
  readonly rightWaterlineMeters?: number;
}

export interface RetainingWall {
  readonly key: string;
  readonly thicknessMeters: number;
  readonly material?: 'stone';
  readonly stations: readonly RetainingWallStation[];
}

/** Both shoulders are sampled from the same cut used to generate the ground. */
export interface RoadCutShoulders {
  readonly bridgeKey: string;
  readonly sides: readonly [readonly Omit<RetainingWallStation, 'guardHeightMeters'>[],
    readonly Omit<RetainingWallStation, 'guardHeightMeters'>[]];
}
