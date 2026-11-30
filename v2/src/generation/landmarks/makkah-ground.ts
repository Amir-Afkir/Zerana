import type { WorldCellId } from '../../geo/cell-scheme.js';
import { geodeticRadians } from '../../geo/geodetic.js';
import type { GeodeticPosition } from '../../geo/geodetic.js';
import { projectMercator, unprojectMercator } from '../../geo/mercator.js';
import { meters } from '../../geo/units.js';
import type { TerrainHeightSource } from '../terrain/elevation-source.js';
import { MAKKAH_HARAM, MAKKAH_HARAM_SITE } from './catalog.js';

const site = MAKKAH_HARAM_SITE;
const transitionMeters = 42;
const [west, north, east, south] = MAKKAH_HARAM.bounds;
const [apronWest, apronNorth, apronEast, apronSouth] = MAKKAH_HARAM.apron;
const limits = [
  site.u + Math.min(west, apronWest) / site.mx - transitionMeters / site.mx,
  site.v + Math.min(north, apronNorth) / site.mz - transitionMeters / site.mz,
  site.u + Math.max(east, apronEast) / site.mx + transitionMeters / site.mx,
  site.v + Math.max(south, apronSouth) / site.mz + transitionMeters / site.mz,
] as const;

/** Reference taps are in the open court, away from the Kaaba and arcade roofs. */
export const MAKKAH_MATAF_LEVEL_TAPS = ([[-25,0],[25,0],[0,-25],[0,25],[-18,18]] as const).map(([x,z]) => ({
  u: site.u + x / site.mx,
  v: site.v + z / site.mz,
}));

function overlapsGrade(w: number, n: number, e: number, s: number): boolean {
  return w <= limits[2] && e >= limits[0] && n <= limits[3] && s >= limits[1];
}

export function needsMakkahGround(cells: readonly WorldCellId[], subdivisions: number): boolean {
  return cells.some(cell => {
    const scale = 2 ** cell.level, halo = 1 / subdivisions;
    return overlapsGrade((cell.x - halo) / scale, (cell.y - halo) / scale,
      (cell.x + 1 + halo) / scale, (cell.y + 1 + halo) / scale);
  });
}

function distanceToContact(x: number, z: number): number {
  const ring = MAKKAH_HARAM.outline;
  let inside = false;
  let nearest = Math.hypot(Math.max(apronWest - x, x - apronEast, 0),
    Math.max(apronNorth - z, z - apronSouth, 0));
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i]!;
    const [bx, bz] = ring[(i + 1) % ring.length]!;
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
    const dx = bx - ax, dz = bz - az, spanSquared = dx * dx + dz * dz;
    if (spanSquared === 0) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / spanSquared));
    nearest = Math.min(nearest, Math.hypot(x - (ax + t * dx), z - (az + t * dz)));
  }
  return inside ? 0 : nearest;
}

function gradeWeight(distance: number): number {
  const t = Math.max(0, Math.min(1, 1 - distance / transitionMeters));
  return t * t * t * (t * (6 * t - 15) + 10);
}

export function makkahGroundWeight(u: number,v: number): number {
  if(!overlapsGrade(u,v,u,v))return 0;
  return gradeWeight(distanceToContact((u-site.u)*site.mx,(v-site.v)*site.mz));
}

/** Deterministic contact surface for playing the scene. The upstream DEM and
 * its datum/evidence remain owned by the source, including all exterior terrain. */
export function makkahGroundSource(source: TerrainHeightSource): TerrainHeightSource {
  const elevations = MAKKAH_MATAF_LEVEL_TAPS.map(point => {
    const {longitudeRad, latitudeRad} = unprojectMercator(point);
    return source.heightAt(geodeticRadians(longitudeRad, latitudeRad, meters(0)));
  }).sort((a,b) => a-b);
  const level = elevations[2]!;
  const blend = (raw: number, weight: number) => raw + weight * (level - raw);
  const readBounds = source.heightBounds?.bind(source);
  return Object.freeze({
    ...source,
    id: `${source.id}/makkah-ground-v1`,
    heightAt(position: GeodeticPosition) {
      const {u,v} = projectMercator(position.longitudeRad, position.latitudeRad);
      const weight = makkahGroundWeight(u,v);
      if(weight===0)return source.heightAt(position);
      return weight === 1 ? level : meters(blend(source.heightAt(position), weight));
    },
    ...(readBounds ? {heightBounds(w: number, n: number, e: number, s: number) {
      const raw = readBounds(w, n, e, s);
      if (!overlapsGrade(w, n, e, s)) return raw;
      // Distance to the footprint is 1-Lipschitz. The half-diagonal bounds
      // every possible blend weight in the rectangle, even around a corner.
      const distance = distanceToContact(((w + e) / 2 - site.u) * site.mx, ((n + s) / 2 - site.v) * site.mz);
      const radius = Math.hypot((e - w) * site.mx, (s - n) * site.mz) / 2;
      const low = gradeWeight(distance + radius), high = gradeWeight(distance - radius);
      return {
        minimumMeters: Math.min(blend(raw.minimumMeters, low), blend(raw.minimumMeters, high)),
        maximumMeters: Math.max(blend(raw.maximumMeters, low), blend(raw.maximumMeters, high)),
      };
    }} : {}),
  });
}
