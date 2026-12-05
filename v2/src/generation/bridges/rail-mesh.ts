export type RailDetailMaterial = 'sleeper' | 'steel';

type DrawRailDetail = (startMeters: number, endMeters: number, leftMeters: number, rightMeters: number,
  bottomMeters: number, topMeters: number, material: RailDetailMaterial) => void;

export const RAIL_GAUGE_METERS = 1.435;
export const RAIL_WIDTH_METERS = .08;
const SLEEPER_LENGTH_METERS = .24;
const MAX_SLEEPERS = 96;

/** Mapbox carries railway axes. Build one track with a plausible standard gauge
 * per axis. Detail stationing is bridge-wide so cell boundaries never reset it. */
export function appendRailDetails(lengthMeters: number, widthMeters: number, draw: DrawRailDetail): void {
  if (!Number.isFinite(lengthMeters) || !Number.isFinite(widthMeters) ||
      lengthMeters < SLEEPER_LENGTH_METERS || widthMeters < RAIL_GAUGE_METERS + 2 * RAIL_WIDTH_METERS) return;

  const sleeperCount = Math.max(1, Math.min(MAX_SLEEPERS, Math.floor(lengthMeters / 1.6)));
  const spacingMeters = lengthMeters / sleeperCount;
  const halfSleepersWidth = Math.min(1.27, widthMeters / 2 - .04);
  const halfLength = SLEEPER_LENGTH_METERS / 2;
  for (let i = 0; i < sleeperCount; i++) {
    const s = (i + .5) * spacingMeters;
    draw(s - halfLength, s + halfLength, -halfSleepersWidth, halfSleepersWidth, 0, .11, 'sleeper');
  }

  const offset = (RAIL_GAUGE_METERS + RAIL_WIDTH_METERS) / 2;
  const halfRailWidth = RAIL_WIDTH_METERS / 2;
  for (const x of [-offset, offset]) {
    draw(0, lengthMeters, x - halfRailWidth, x + halfRailWidth, .11, .23, 'steel');
  }
}
