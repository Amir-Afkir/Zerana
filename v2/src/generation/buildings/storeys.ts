import type { BuildingStoreyStep, GroundFloorUse } from './model.js';

export const FINISHED_FLOOR_OFFSET = .018;
export const MIN_CEILING_HEIGHT = 2.40;
export const SLAB_DEPTH = .12;
export const ENTRY_RISER_METERS = .18; // Below the player's 22 cm step limit.
const MIN_SLAB_DEPTH = .04;
const MIN_UPPER_STOREY = 2.15;

export const PUBLIC_USES: ReadonlySet<GroundFloorUse> = new Set(['public','lobby','office','retail']);
const SERVICE_USES: ReadonlySet<GroundFloorUse> = new Set(['service','loading']);

export function minimumFacadeHeight(floors: number): number {
  return FINISHED_FLOOR_OFFSET + MIN_CEILING_HEIGHT + MIN_SLAB_DEPTH + (floors - 1) * MIN_UPPER_STOREY;
}

export function validStoreyStepHeight(height:number,eave:number):boolean {
  return Number.isFinite(height)&&height>=minimumFacadeHeight(1)-1e-8&&eave-height>=MIN_UPPER_STOREY-1e-8;
}

/** Use one vertical layout for visible rows, door clearances and interior slabs.
 * A conflicting height takes precedence over a storey count that cannot fit. */
export function facadeLevels(building: { readonly floors: number; readonly minHeightMeters?: number;
  readonly storeyStep?: BuildingStoreyStep }, wallHeight: number, use: GroundFloorUse) {
  if (building.minHeightMeters!==undefined) {
    const rows=Math.max(1,Math.min(building.floors,Math.floor(wallHeight/MIN_UPPER_STOREY+1e-8)));
    const storey=wallHeight/rows;
    return {rows,first:storey,upper:storey,roomHeight:0};
  }
  const rows = Math.max(1,Math.min(building.floors,1+Math.floor((wallHeight-minimumFacadeHeight(1)+1e-8)/MIN_UPPER_STOREY)));
  const average = wallHeight/rows;
  const preferred = SERVICE_USES.has(use) ? 3.25 : use === 'retail' ? 3.05 : PUBLIC_USES.has(use) ? 2.85 : 2.50;
  const extra = SERVICE_USES.has(use) ? .55 : PUBLIC_USES.has(use) ? .35 : .15;
  const first = building.storeyStep?.height ?? Math.min(wallHeight-(rows-1)*MIN_UPPER_STOREY,
    Math.max(average+extra,preferred+FINISHED_FLOOR_OFFSET+SLAB_DEPTH));
  const upper = (wallHeight-first)/Math.max(1,rows-1);
  const available = first-FINISHED_FLOOR_OFFSET;
  const roomHeight = Math.min(preferred,Math.max(MIN_CEILING_HEIGHT,available-SLAB_DEPTH),available-MIN_SLAB_DEPTH);
  return { rows, first, upper, roomHeight };
}
