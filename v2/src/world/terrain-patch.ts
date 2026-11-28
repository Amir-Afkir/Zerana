import type { GeodeticPosition } from '../geo/geodetic.js';
import type { WorldCellId } from '../geo/cell-scheme.js';
import { cellId, MercatorCellScheme } from '../geo/mercator-cell-scheme.js';

const scheme = new MercatorCellScheme();

/** Shift inward at coverage limits. A following 2×2 patch changes halfway
 * through a cell, keeping both sides of the boundary visible at crossing. */
export function terrainPatchCells(position: GeodeticPosition, level: number, side: 1 | 2 | 3 | 5,
  followsPlayer = false): readonly WorldCellId[] {
  if (side !== 1 && side !== 2 && side !== 3 && side !== 5) throw new RangeError('Patch side must be 1, 2, 3 or 5');
  const { id: center, fractionX, fractionY } = scheme.locate(position, level);
  const n = 2 ** level;
  if (n < side) throw new RangeError('Patch exceeds cell scheme at this level');
  const offset = Math.floor((side-1)/2);
  const startX = center.x - (side === 2 && followsPlayer && fractionX < .5 ? 1 : offset);
  const north = center.y - (side === 2 && followsPlayer && fractionY < .5 ? 1 : offset);
  const startY = Math.max(0, Math.min(n - side, north));
  const cells: WorldCellId[] = [];
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      cells.push(cellId(level, ((startX + column) % n + n) % n, startY + row));
    }
  }
  return Object.freeze(cells);
}
