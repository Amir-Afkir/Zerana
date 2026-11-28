import * as THREE from 'three';
import { DISTRICT_GRID, syntheticBuildingFootprints } from '../../src/generation/buildings/synthetic.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { DEFAULT_ROAD_WIDTHS } from '../../src/generation/roads/surface-style.ts';

const BLOCKS = DISTRICT_GRID.extent * 2 ** DISTRICT_GRID.sourceLevel / DISTRICT_GRID.step;
const ARTERIAL_EVERY = DISTRICT_GRID.arterialStep / DISTRICT_GRID.step;
const SIDEWALK_METERS = 1.65;
const PATH_MASK_SIZE = 128;
const STREET_HALF_WIDTH = DEFAULT_ROAD_WIDTHS.STREET / 2;
const ARTERIAL_HALF_WIDTH = DEFAULT_ROAD_WIDTHS.PRIMARY / 2;

/** Sidewalk shoulders are evaluated against the same lattice and estimated
 * widths as district roads. Paths are a small mask clipped to the owning block. */
export function districtPaving(packet) {
  const { id } = packet;
  const scale = 2 ** id.level;
  const gridScale = BLOCKS / scale;
  const west = id.x / scale, north = id.y / scale;
  const near = metricAt([west, north]), far = metricAt([west, north + 1 / scale]);
  return {
    origin: new THREE.Vector2(id.x * gridScale % ARTERIAL_EVERY, id.y * gridScale % ARTERIAL_EVERY),
    gridScale,
    metricNorth: new THREE.Vector2(near[0] / BLOCKS, near[1] / BLOCKS),
    metricSouth: new THREE.Vector2(far[0] / BLOCKS, far[1] / BLOCKS),
    arterialEvery: ARTERIAL_EVERY,
    halfWidths: new THREE.Vector2(STREET_HALF_WIDTH, ARTERIAL_HALF_WIDTH),
    sidewalkWidth: SIDEWALK_METERS,
    paths: approachPaths(packet, scale, west, north),
  };
}

function approachPaths(packet, scale, west, north) {
  const bounds = [];
  for (const { outer, entryEdge } of syntheticBuildingFootprints(packet.id)) {
    const start = outer[entryEdge], end = outer[(entryEdge + 1) % outer.length];
    const u = (start[0] + end[0]) / 2, v = (start[1] + end[1]) / 2;
    const row = Math.round(v * BLOCKS), street = row / BLOCKS;
    const [metresU, metresV] = metricAt([u, street]);
    const halfRoad = row % ARTERIAL_EVERY === 0 ? ARTERIAL_HALF_WIDTH : STREET_HALF_WIDTH;
    const foot = street + Math.sign(v - street) * (halfRoad + SIDEWALK_METERS - .3) / metresV;
    const halfPath = .75 / metresU;
    bounds.push([
      (u - halfPath - west) * scale, (u + halfPath - west) * scale,
      1 - (Math.max(foot, v) - north) * scale, 1 - (Math.min(foot, v) - north) * scale,
    ]);
  }
  if (!bounds.length) return null;
  const size = PATH_MASK_SIZE;
  const data = new Uint8Array(size * size);
  for (const [left, right, bottom, top] of bounds) {
    for (let y = Math.max(0, Math.floor(bottom * size)); y < Math.min(size, Math.ceil(top * size)); y++) {
      const overlapY = Math.min(y + 1, top * size) - Math.max(y, bottom * size);
      for (let x = Math.max(0, Math.floor(left * size)); x < Math.min(size, Math.ceil(right * size)); x++) {
        const overlapX = Math.min(x + 1, right * size) - Math.max(x, left * size);
        data[y * size + x] = Math.max(data[y * size + x], Math.round(Math.min(overlapX, overlapY) * 255));
      }
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  texture.name = 'district-approach-paths';
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
