import assert from 'node:assert/strict';
import test from 'node:test';
import { Color, Vector3 } from 'three';
import { createDaySky } from '../../demo/render/day-sky.mjs';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';

test('procedural clouds keep their position and wind through a floating-origin rebase', () => {
  const sky=createDaySky();
  const original=createGeoAnchor(geodeticDegrees(1.95,47.93,110));
  const rebased=createGeoAnchor(geodeticDegrees(1.957,47.929,128));
  const eye=[509,1.64,-130];
  const ecef=threeLocalToEcef(eye,original);
  sky.setAnchor(original);
  sky.setEnabled(true);
  const texture=sky.uniforms.districtCloudNoise.value;
  assert.ok(texture.image.data.some(value=>value>0));
  sky.update(new Vector3(...eye),original,.1);
  const position=sky.uniforms.districtCloudEye.value.clone();
  const flow=sky.uniforms.districtCloudFlow.value.clone();

  const newEye=new Vector3(...ecefToThreeLocal(ecef,rebased));
  sky.update(newEye,rebased,0);
  assert.ok(sky.uniforms.districtCloudEye.value.distanceTo(position)<1e-6);
  assert.ok(sky.uniforms.districtCloudFlow.value.equals(flow));
  sky.update(newEye,rebased,.1);
  assert.ok(!sky.uniforms.districtCloudFlow.value.equals(flow));

  sky.setPreset({
    horizon:new Color(0x374860),zenith:new Color(0x101c32),sun:new Vector3(.4,.8,-.4),
    night:1,cloudThreshold:.55,cloudTint:0x6c83ab,
  });
  assert.equal(sky.uniforms.districtSkyNight.value,1);
  assert.equal(sky.uniforms.districtCloudNoise.value,texture);
  sky.dispose();
});
