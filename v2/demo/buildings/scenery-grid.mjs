// Unsigned 16-bit wall vertices share integer fields for style and storey count.
// Even the longest footprint edge fits within 128 columns at 2.7 m per bay.
export const BAY_SCALE = 128;
export const ROW_SCALE = 128;
export const ROW_ORIGIN = 2048;
export const STYLE_SCALE = 4096;
export const GROUND_SCALE = 2048;

export function sceneryWindowGrid(bays, base, style, levels, wallHeight) {
  const columns = levels.rows * BAY_SCALE;
  const lower = ROW_ORIGIN + Math.round(base * ROW_SCALE);
  const upper = ROW_ORIGIN + levels.rows * ROW_SCALE;
  const ground = levels.rows > 1 ? levels.first * levels.rows / wallHeight : 0;
  const band = style * STYLE_SCALE + Math.round(ground * GROUND_SCALE);
  return [[columns,lower,band],[columns+bays,lower,band],[columns+bays,upper,band],[columns,upper,band]];
}
