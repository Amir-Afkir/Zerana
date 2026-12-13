import assert from 'node:assert/strict';
import test from 'node:test';
import { Color, DirectionalLight, HemisphereLight, MeshStandardMaterial, PerspectiveCamera, Scene, ShaderLib, Vector3, Vector4 } from 'three';
import { CLOUD_BASE,CLOUD_U,CLOUD_V,createDaySky,LOW_PERIOD } from '../../demo/render/day-sky.mjs';
import { DistrictAtmosphere, missionLight } from '../../demo/render/district-atmosphere.mjs';
import { StreetHaze } from '../../demo/render/street-haze.mjs';
import { groundPlantMaterial } from '../../demo/render/ground-plants.mjs';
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
  const street=[500,-1.5,-115];
  const cloudPoint=point=>new Vector3(...point).applyMatrix3(sky.uniforms.districtCloudBasis.value)
    .add(sky.uniforms.districtCloudOrigin.value);
  const projected=cloudPoint(street);
  const flow=sky.uniforms.districtCloudFlow.value.clone();
  const haze=new StreetHaze(sky);
  const globalSun=new Vector3(-.6,.8,0);
  function shadowProjection(point){
    sky.uniforms.districtSkySun.value.copy(globalSun).applyMatrix3(sky.uniforms.districtCloudBasis.value.clone().transpose());
    haze.update(null,null,0,false,0);
    const {streetCloudU,streetCloudV}=haze.uniforms,world=new Vector4(...point,1);
    return [streetCloudU.value.dot(world),streetCloudV.value.dot(world)];
  }
  const originalUv=shadowProjection(street);

  const newEye=new Vector3(...ecefToThreeLocal(ecef,rebased));
  sky.update(newEye,rebased,0);
  assert.ok(sky.uniforms.districtCloudEye.value.distanceTo(position)<1e-6);
  const rebasedStreet=ecefToThreeLocal(threeLocalToEcef(street,original),rebased);
  assert.ok(cloudPoint(rebasedStreet).distanceTo(projected)<1e-6);
  assert.ok(shadowProjection(rebasedStreet).every((v,i)=>Math.abs(v-originalUv[i])<1e-6));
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

test('street lighting, haze and cloud shadows follow the sky without refreshing static shadows for wind', () => {
  const anchor=createGeoAnchor(geodeticDegrees(1.95,47.93,110));
  const scene=new Scene();
  scene.add(new HemisphereLight(),new DirectionalLight());
  const renderer={toneMapping:0,toneMappingExposure:1,shadowMap:{}};
  const view={scene,renderer,world:anchor,controls:{enabled:false},camera:new PerspectiveCamera(),
    districtField:{uniforms:{field:{value:1}}}};
  const atmosphere=new DistrictAtmosphere(view,true);
  atmosphere.configure(true,false,{anchor,positions:[0,0,0,60],subdivisions:1});
  const material=new MeshStandardMaterial();
  const shader={...ShaderLib.standard,uniforms:{}};
  view.haze.apply(material);
  material.onBeforeCompile(shader);
  const sky=atmosphere.sky.material.uniforms;
  assert.equal(sky.field,view.districtField.uniforms.field);
  assert.equal(shader.uniforms.districtCloudThreshold,sky.districtCloudThreshold);
  assert.equal(shader.uniforms.streetHazeHorizon,sky.districtSkyHorizon);
  assert.equal(shader.uniforms.streetHazeSun,sky.districtSkySun);
  assert.doesNotMatch(shader.vertexShader,/districtCloudNoise/);
  const grass=groundPlantMaterial({value:0});
  const plantShader={...ShaderLib.standard,uniforms:{}};
  view.haze.apply(grass);
  grass.onBeforeCompile(plantShader);
  assert.equal(plantShader.uniforms.streetCloudDensity,shader.uniforms.streetCloudDensity);
  assert.match(plantShader.vertexShader,/mix\(streetCloudDensity/);
  assert.doesNotMatch(plantShader.vertexShader,/districtCloudNoise/);
  assert.match(shader.fragmentShader,/directLight\.color\*=vStreetAir\.w/);
  assert.match(shader.fragmentShader,/horizonAir\(streetHazeHorizon/);
  const time=t=>atmosphere.setMissionTime(t,480,780);
  time(0);
  const daySun=sky.districtSkySun.value.clone();
  assert.ok(daySun.x<0 && daySun.z>0);
  const strength=shader.uniforms.streetHazeStrength;
  const dayStrength=strength.value;
  renderer.shadowMap.needsUpdate=false;
  atmosphere.update(1/60,[0,12,0]);
  assert.equal(shader.uniforms.streetGroundHeight.value,12);
  assert.equal(renderer.shadowMap.needsUpdate,false);
  time(480);
  assert.ok(sky.districtSkySun.value.y<daySun.y);
  assert.ok(strength.value>dayStrength);
  time(555);
  assert.equal(sky.districtSkyNight.value,1);
  assert.ok(atmosphere.fog.far>atmosphere.fog.near);
  time(764);
  assert.ok(sky.districtSkySun.value.x>0);
  time(780);
  assert.ok(sky.districtSkySun.value.equals(daySun));
  grass.dispose();
  material.dispose();
  atmosphere.dispose();
});

test('soft cloud shadows wrap with wind and project world points along the sun on the same patch',()=>{
  const sky=createDaySky(),haze=new StreetHaze(sky);
  const {streetCloudDensity,streetCloudStrength,streetCloudU,streetCloudV}=haze.uniforms;
  const anchor=createGeoAnchor(geodeticDegrees(1.95,47.93,110));
  const eye=new Vector3(14,2,-18),sun=new Vector3(-.6,.8,0);
  sky.setAnchor(anchor);
  sky.setEnabled(true);
  sky.uniforms.districtSkySun.value.copy(sun);
  sky.update(eye,anchor,0);
  const flow=sky.uniforms.districtCloudFlow.value;
  // Align the centre of the shadow patch with the wrapped edge of the source map.
  flow.x=-CLOUD_U-(eye.x+sun.x/sun.y*(CLOUD_BASE-eye.y))/LOW_PERIOD;
  flow.y=-CLOUD_V-eye.z/LOW_PERIOD;
  const {width,data}=sky.uniforms.districtCloudNoise.value.image;
  for(let i=0;i<data.length;i+=2){
    data[i]=(i/2)%width<width/2?255:0;
    data[i+1]=128;
  }
  haze.update(null,anchor,0,false,0);
  const density=streetCloudDensity.value.clone();
  assert.ok(density.x<.49 && density.y>.51);
  assert.equal(density.x,density.z);
  assert.ok(streetCloudStrength.value>0);
  for(const height of [-2,0,9]){
    const point=new Vector4(...eye.clone().addScaledVector(sun,height).toArray(),1);
    assert.ok(Math.abs(streetCloudU.value.dot(point)-.5)<1e-6);
    assert.ok(Math.abs(streetCloudV.value.dot(point)-.5)<1e-6);
  }
  flow.x+=1;
  haze.update(null,anchor,0,false,0);
  assert.ok(streetCloudDensity.value.clone().sub(density).length()<1e-6);
  flow.x+=.1;
  haze.update(null,anchor,0,false,0);
  assert.ok(streetCloudDensity.value.x>.99);
  sky.dispose();
});

test('mission lighting follows the saved time through dusk, blue hour and dawn', () => {
  const lighting=time=>missionLight(time,480,585);
  assert.deepEqual(lighting(448),['arrival','blueHour',0]);
  assert.deepEqual(lighting(470),['arrival','blueHour',.5]);
  assert.deepEqual(lighting(492),['blueHour','night',0]);
  assert.deepEqual(lighting(550),['night','night',0]);
  assert.deepEqual(lighting(585),['night','day',1]);
  assert.deepEqual(lighting(0),['day','day',0]);
});
