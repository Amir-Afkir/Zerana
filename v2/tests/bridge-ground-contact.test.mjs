import assert from 'node:assert/strict';
import test from 'node:test';
import { fitBridgeTopToTerrain } from '../dist/generation/bridges/ground-contact.js';
import { cross2 } from '../dist/generation/roads/convex.js';

const id = {scheme:'web-mercator',level:19,x:264960,y:182396};
const subdivisions = 4, scale = 2 ** id.level * subdivisions;
const toWorld = ([x,y,h]) => [(id.x * subdivisions + x) / scale, (id.y * subdivisions + y) / scale, h];
const footprint = [[0,0], [0,3], [3,0]];
const near = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, 'Expected ' + expected + ', got ' + actual);

function terrain(height) {
  const positions = new Float32Array((subdivisions + 1) ** 2 * 3);
  for (let y = 0; y <= subdivisions; y++) for (let x = 0; x <= subdivisions; x++)
    positions.set([x,height(x,y),y], (y * (subdivisions + 1) + x) * 3);
  return {id,subdivisions,positions};
}

function bridge(height) {
  return footprint.map(([x,y]) => toWorld([x,y,height]));
}

function unpack({weights,upMeters}) {
  return weights.reduce(([x,y,h], w, i) => [x + footprint[i][0] * w, y + footprint[i][1] * w, h],
    [0,0,upMeters]);
}

function heightAt(faces, point) {
  for (const [a,b,c] of faces) {
    const area = cross2(a,b,c);
    const wb = cross2(a,point,c) / area, wc = cross2(a,b,point) / area, wa = 1 - wb - wc;
    if ([wa,wb,wc].every(w => w >= -1e-10)) return wa * a[2] + wb * b[2] + wc * c[2];
  }
  assert.fail('Missing face at ' + point.join(','));
}

test('bridge approach meets the interior of a terrain ridge and retains its footprint and winding', () => {
  const faces = fitBridgeTopToTerrain(terrain((x,y) => x === 1 && y === 1 ? .04 : 0),bridge(0))
    .map(face => face.map(unpack));
  near(heightAt(faces,[1,1]),.04);
  near(heightAt(faces,[.8,1]),.032);
  near(heightAt(faces,[0,0]),0);
  const areas = faces.map(([a,b,c]) => cross2(a,b,c));
  assert.ok(areas.every(area => area < 0));
  near(areas.reduce((sum,area) => sum + area,0),-9);
});

test('the terrain fit tapers continuously to zero for buried faces', () => {
  const ground = terrain(x => (x - 1) * .16);
  const faces = fitBridgeTopToTerrain(ground,bridge(0)).map(face => face.map(unpack));
  near(heightAt(faces,[.5,.2]),0);
  near(heightAt(faces,[1.375,.2]),.06);
  near(heightAt(faces,[1.75,.2]),.12);
  near(heightAt(faces,[2.125,.2]),.06);
  near(heightAt(faces,[2.6,.2]),0);
  assert.equal(fitBridgeTopToTerrain(ground,bridge(4)),null);
  assert.equal(fitBridgeTopToTerrain(ground,bridge(-4)),null);
});
