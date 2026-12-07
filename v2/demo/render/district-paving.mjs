import * as THREE from 'three';
import { PATH_MASK_SIZE, paintDistrictApproaches } from './district-approaches.mjs';
export { districtMapPoint, districtApproach } from './district-approaches.mjs';
import { DISTRICT_GRID } from '../../src/generation/buildings/synthetic.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { DEFAULT_ROAD_WIDTHS } from '../../src/generation/roads/surface-style.ts';
import { ROAD_SIDEWALK_WIDTH_METERS } from '../../src/generation/roads/street-layout.ts';

const BLOCKS = DISTRICT_GRID.extent * 2 ** DISTRICT_GRID.sourceLevel / DISTRICT_GRID.step;
const ARTERIAL_EVERY = DISTRICT_GRID.arterialStep / DISTRICT_GRID.step;
const SIDEWALK_METERS = ROAD_SIDEWALK_WIDTH_METERS;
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
    paths: approachTexture(),
  };
}

function approachTexture() {
  const size = PATH_MASK_SIZE;
  const texture = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size);
  texture.name = 'district-approach-paths';
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

export function updateDistrictApproaches(texture,packet,approaches,buildings=[],walls=[],trees=[]) {
  const size=texture.image.width,data=texture.image.data;
  paintDistrictApproaches(data,size,packet,approaches,buildings,walls,trees);
  texture.needsUpdate=true;
}
