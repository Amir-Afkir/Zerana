import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { frameTransform, transformDirection } from '../../src/geo/floating-origin.ts';
import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { meters } from '../../src/geo/units.ts';

const COARSE_SUBDIVISIONS = 16;
const REFINED_SUBDIVISIONS = 64;
const MISSING_TILE = Symbol('missing relief tile');
const BORDER_SHIFTS = [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]];
export const MAX_RELIEF_TILES = 16;

function point(u, v, height = 0) {
  const {longitudeRad, latitudeRad} = unprojectMercator({u, v});
  return geodeticRadians(longitudeRad, latitudeRad, meters(height));
}

function heightAt(source, u, v) {
  try {
    const height = source.heightAt(point(u, v));
    return Number.isFinite(height) ? height : undefined;
  } catch (error) {
    if (error instanceof RangeError && /raster coverage/i.test(error.message)) return MISSING_TILE;
    if (error instanceof RangeError && /Elevation nodata/i.test(error.message)) return undefined;
    throw error;
  }
}

function edgeHeight(source, u, v, scale) {
  // All neighboring meshes try the same directions at a shared boundary.
  const shift = 1 / (scale * 256);
  for (const [dx, dy] of BORDER_SHIFTS) {
    const sampleV = v + dy * shift;
    if (sampleV < 0 || sampleV > 1) continue;
    const height = heightAt(source, u + dx * shift, sampleV);
    if (typeof height === 'number') return height;
  }
  return undefined;
}

function normalsOf(positions, indices) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    for (const vertex of [a, b, c]) {
      normals[vertex] += nx;
      normals[vertex + 1] += ny;
      normals[vertex + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (length === 0) normals[i + 1] = 1;
    else {
      normals[i] /= length;
      normals[i + 1] /= length;
      normals[i + 2] /= length;
    }
  }
  return normals;
}

/** Keep the same Cartesian edge as the coarse tile beside it. The extra
 * interior measurements remain intact, including while scenery streams in. */
function stitchRefinedSides({id,positions,valid,subdivisions:n},refinements) {
  const width=n+1, stride=n/COARSE_SUBDIVISIONS, wrap=2**id.level;
  const sides=[
    [-1,0,i=>i*width],[1,0,i=>i*width+n],
    [0,-1,i=>i],[0,1,i=>n*width+i],
  ];
  for(const [dx,dy,index] of sides){
    const key=`${id.level}/${(id.x+dx+wrap)%wrap}/${id.y+dy}`;
    if(refinements.has(key))continue;
    for(let i=1;i<n;i++){
      const step=i%stride;
      if(!step)continue;
      const at=index(i), a=index(i-step), b=index(i-step+stride);
      if(!valid[a]||!valid[b]){valid[at]=0;continue;}
      const weight=step/stride;
      for(let axis=0;axis<3;axis++){
        const from=positions[a*3+axis],to=positions[b*3+axis];
        positions[at*3+axis]=from+(to-from)*weight;
      }
      valid[at]=1;
    }
  }
}

function buildTile(source, id, revision, water, subdivisions) {
  const scale = 2 ** id.level;
  const centreU = (id.x + 0.5) / scale, centreV = (id.y + 0.5) / scale;
  const sampledCentre = heightAt(source, centreU, centreV);
  const centreHeight = typeof sampledCentre === 'number' ? sampledCentre : 0;
  const anchor = createGeoAnchor(point(centreU, centreV, centreHeight));
  const width=subdivisions+1, count = width ** 2;
  const positions = new Float32Array(count * 3), uvs = new Float32Array(count * 2);
  const valid = new Uint8Array(count);
  for (let row = 0; row < width; row++) {
    const v = (id.y + row / subdivisions) / scale;
    for (let column = 0; column < width; column++) {
      const u = (id.x + column / subdivisions) / scale;
      const index = row * width + column;
      let height = heightAt(source, u, v);
      if (height === MISSING_TILE && (row === 0 || row === subdivisions || column === 0 || column === subdivisions)) {
        // Bilinear samples at the outside of a downloaded mosaic may require
        // the next raster tile. Extend its edge by a pixel for display only.
        height = edgeHeight(source, u, v, scale);
      }
      valid[index] = Number(typeof height === 'number');
      positions.set(ecefToThreeLocal(geodeticToEcef(point(u, v, valid[index] ? height : centreHeight)), anchor), index * 3);
      uvs.set([column / subdivisions, row / subdivisions], index * 2);
    }
  }
  if(subdivisions>COARSE_SUBDIVISIONS)stitchRefinedSides({id,positions,valid,subdivisions},source.refinedReliefTiles);
  const drawable = [];
  for (let row = 0; row < subdivisions; row++) {
    for (let column = 0; column < subdivisions; column++) {
      const a = row * width + column, b = a + 1, c = a + width, d = c + 1;
      if (valid[a] && valid[c] && valid[b]) drawable.push(a, c, b);
      if (valid[b] && valid[c] && valid[d]) drawable.push(b, c, d);
    }
  }
  if (drawable.length === 0) return null;
  const indices = new Uint16Array(drawable);
  return {id, revision, water, anchor, subdivisions, valid, positions, uvs, indices,
    normals: normalsOf(positions, indices)};
}

function smoothBorderNormals(tiles) {
  if (tiles.length < 2) return;
  const borders = new Map(), world = tiles[0].anchor;
  for (const tile of tiles) {
    const {id,anchor,normals,valid,subdivisions:n} = tile;
    const toWorld = frameTransform(anchor,world), toTile = frameTransform(world,anchor);
    const width=n+1,lattice=REFINED_SUBDIVISIONS,step=lattice/n;
    const period = 2 ** id.level * lattice;
    for (let row = 0; row <= n; row++) {
      for (let col = 0; col <= n; col++) {
        if (row > 0 && row < n && col > 0 && col < n) continue;
        const vertex = row * width + col;
        if (!valid[vertex]) continue;
        const key = `${id.level}/${(id.x*lattice+col*step)%period}/${id.y*lattice+row*step}`;
        const offset = vertex * 3;
        const normal = transformDirection(Array.from(normals.subarray(offset,offset + 3)),toWorld);
        if (!borders.has(key)) borders.set(key, []);
        borders.get(key).push({normals,offset,normal,toTile});
      }
    }
  }
  for (const shared of borders.values()) {
    if (shared.length < 2) continue;
    const summed = [0,0,0];
    for (const {normal} of shared) for (let axis = 0; axis < 3; axis++) summed[axis] += normal[axis];
    const length = Math.hypot(...summed);
    if (length === 0) continue;
    const average = summed.map(v => v / length);
    for (const {normals,offset,toTile} of shared) normals.set(transformDirection(average,toTile),offset);
  }
}

/** Index the downloaded DEM footprint. This worker packet never enters the physics world. */
export function buildReliefPreview(source, evidence) {
  if (!source || !Array.isArray(evidence)) return [];
  const tiles = new Map();
  for (const entry of evidence) {
    if (entry.layer !== 'elevation' || !/^\d+\/\d+\/\d+$/.test(entry.tile) || tiles.has(entry.tile)) continue;
    tiles.set(entry.tile, entry);
    if (tiles.size === MAX_RELIEF_TILES) break;
  }
  const preview = Array.from(tiles, ([key, entry]) => buildTile(source, cellId(...key.split('/').map(Number)),
    source.id, entry.waterFallback === true,source.refinedReliefTiles?.has(key)?REFINED_SUBDIVISIONS:COARSE_SUBDIVISIONS))
    .filter(Boolean);
  smoothBorderNormals(preview);
  return preview;
}

export function reliefTransfer(tiles) {
  return tiles.flatMap(tile => [tile.positions.buffer, tile.normals.buffer, tile.uvs.buffer, tile.indices.buffer, tile.valid.buffer]);
}
