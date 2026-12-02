import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';

const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1], [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2], [-Math.SQRT1_2, -Math.SQRT1_2]];

function withinRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, , az] = ring[i];
    const [bx, , bz] = ring[j];
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

function overWater(x, z, surface) {
  if (!surface) return false;
  const { positions, indices } = surface;
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2];
    const ax = positions[a], az = positions[a + 2], bx = positions[b], bz = positions[b + 2], cx = positions[c], cz = positions[c + 2];
    if (x < Math.min(ax, bx, cx) || x > Math.max(ax, bx, cx) || z < Math.min(az, bz, cz) || z > Math.max(az, bz, cz)) continue;
    if (Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) < 1e-8) continue;
    const ab = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    const bc = (cx - bx) * (z - bz) - (cz - bz) * (x - bx);
    const ca = (ax - cx) * (z - cz) - (az - cz) * (x - cx);
    if ((ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0)) return true;
  }
  return false;
}

export function spawnOrigins(frame, bundles = []) {
  const offsets = [[0, 0], ...[5, 12, 24].flatMap(distance => DIRECTIONS.map(([x, z]) => [x * distance, z * distance]))];
  return offsets.map(([x, z]) => threeLocalToEcef([x, 0, z], frame)).filter(origin => {
    for (const { packet, buildings, water } of bundles) {
      const [x, , z] = ecefToThreeLocal(origin, packet.anchor);
      if (overWater(x, z, water)) return false;
      if (buildings?.buildings.some(b => withinRing(x, z, b.outer) && !b.holes.some(hole => withinRing(x, z, hole)))) return false;
    }
    return true;
  });
}
