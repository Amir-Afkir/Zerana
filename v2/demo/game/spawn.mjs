import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { doorKey, insideBuilding } from '../buildings/portal-plan.mjs';

const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1], [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2], [-Math.SQRT1_2, -Math.SQRT1_2]];

const PLACE_ARC_PEDESTRIAN_ARRIVAL = Object.freeze([1.905035, 47.906345]);

export function placeArcStreetArrival(longitude, latitude) {
  // The geocoded street pin is under the mall. The pedestrian route starts
  // just below the stairs on rue de la République.
  const longitudeOffset = (longitude - 1.905494) * Math.cos(47.907018 * Math.PI / 180);
  if (111200 * Math.hypot(longitudeOffset, latitude - 47.907018) <= 3) return PLACE_ARC_PEDESTRIAN_ARRIVAL;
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

export function spawnOrigins(frame, bundles = [], interior) {
  const offsets = [[0, 0], ...[5, 12, 24].flatMap(distance => DIRECTIONS.map(([x, z]) => [x * distance, z * distance]))];
  return offsets.map(([x, z]) => threeLocalToEcef([x, 0, z], frame)).filter((origin,index) => {
    for (const { packet, buildings, water } of bundles) {
      const [x, , z] = ecefToThreeLocal(origin, packet.anchor);
      if (overWater(x, z, water)) return false;
      if (buildings?.buildings.some(b => insideBuilding(x,z,b) && !(index===0 && interior===doorKey(b)))) return false;
    }
    return true;
  });
}
