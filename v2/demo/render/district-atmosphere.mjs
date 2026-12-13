import { createDaySky, skySampling } from './day-sky.mjs';
import { SnowTracks } from './snow-tracks.mjs';
import { Precipitation } from './precipitation.mjs';
import { StreetHaze } from './street-haze.mjs';
import * as THREE from 'three';

export const DAYLIGHT = Object.freeze({
  // Local east is +X and south is +Z. The playable day starts in
  // the afternoon, with grazing light on the south-facing shop fronts.
  sun: new THREE.Vector3(-.64,.82,.59).normalize(),
  horizon: new THREE.Color(0xdde8ee),
  zenith: new THREE.Color(0x447fbe),
});

const ATMOSPHERE = Object.freeze({
  day: { ...DAYLIGHT, ambient: 0xd5e7ff, ground: 0x897864,
    ambientIntensity: 1.75, lightColor: 0xffebce, lightIntensity: 2.69, night: 0,
    cloudTint: 0xfff9ed, cloudThreshold: .535 },
  arrival: {
    sun: new THREE.Vector3(-.89,.44,.14).normalize(),
    horizon: new THREE.Color(0xeac4a9), zenith: new THREE.Color(0x486da2),
    ambient: 0xc5d6ef, ground: 0x826953,
    ambientIntensity: 1.61, lightColor: 0xffc48c, lightIntensity: 2.22, night: 0,
    cloudTint: 0xffe6d3, cloudThreshold: .518,
  },
  blueHour: {
    sun: new THREE.Vector3(-.97,.14,-.16).normalize(),
    horizon: new THREE.Color(0xad8290), zenith: new THREE.Color(0x1d3664),
    ambient: 0xa6c7f5, ground: 0x867585,
    ambientIntensity: 1.4, lightColor: 0xffac78, lightIntensity: 1.04, night: .58,
    cloudTint: 0xe2a59a, cloudThreshold: .521,
  },
  night: {
    sun: new THREE.Vector3(0.52, 0.51, -0.68).normalize(),
    horizon: new THREE.Color(0x374860), zenith: new THREE.Color(0x101c32),
    ambient: 0xa2b8e3, ground: 0x67616e,
    ambientIntensity: 0.94, lightColor: 0xbad1ff, lightIntensity: 0.91, night: 1,
    cloudTint: 0x6c83ab, cloudThreshold: .55,
  },
});

const MISSION = Object.freeze({
  ...ATMOSPHERE,
  night: {
    sun: ATMOSPHERE.night.sun,
    horizon: new THREE.Color(0x3e5674), zenith: new THREE.Color(0x071228),
    ambient: 0xa1bde7, ground: 0x78859a,
    ambientIntensity: 1.23, lightColor: 0xb9d7ff, lightIntensity: 1.27, night: 1,
    cloudTint: 0x526581, cloudThreshold: .56,
  },
  dawn: {
    sun: new THREE.Vector3(.92,.24,.14).normalize(),
    horizon: new THREE.Color(0xf4b795), zenith: new THREE.Color(0x496794),
    ambient: 0xbfcfea, ground: 0x87726a,
    ambientIntensity: 1.4, lightColor: 0xffc48f, lightIntensity: 1.44, night: .30,
    cloudTint: 0xffd5bd, cloudThreshold: .531,
  },
});

export function missionLight(time, sunset, dawn) {
  if (time < sunset-105) return ['day','day',0];
  if (time < sunset-32) return ['day','arrival',THREE.MathUtils.smoothstep(time,sunset-105,sunset-32)];
  if (time < sunset+12) return ['arrival','blueHour',THREE.MathUtils.smoothstep(time,sunset-32,sunset+12)];
  if (time < sunset+54) return ['blueHour','night',THREE.MathUtils.smoothstep(time,sunset+12,sunset+54)];
  if (time < dawn-32) return ['night','night',0];
  return ['night','day',THREE.MathUtils.smoothstep(time,dawn-32,dawn)];
}

function mixLighting(a,b,t) {
  if (t===0) return a;
  if (t===1) return b;
  const color=key=>new THREE.Color(a[key]).lerp(new THREE.Color(b[key]),t).getHex();
  const amount=key=>THREE.MathUtils.lerp(a[key],b[key],t);
  return {sun:a.sun.clone().lerp(b.sun,t).normalize(), horizon:a.horizon.clone().lerp(b.horizon,t),
    zenith:a.zenith.clone().lerp(b.zenith,t), ambient:color('ambient'),ground:color('ground'),lightColor:color('lightColor'),
    ambientIntensity:amount('ambientIntensity'),lightIntensity:amount('lightIntensity'),night:amount('night'),
    cloudTint:color('cloudTint'),cloudThreshold:amount('cloudThreshold')};
}

/** The camera-centred sky stays separate from geo-anchored scenery. The near
 * shadow map tracks the view in discrete steps and is rebuilt only on changes. */
export class DistrictAtmosphere {
  constructor(view, streetLighting = false) {
    this.view = view;
    this.streetLighting = streetLighting;
    this.preset = ATMOSPHERE.day;
    const { scene } = view;
    this.ambient = scene.children.find(light => light.isHemisphereLight);
    this.sun = scene.children.find(light => light.isDirectionalLight);
    this.initial = {
      fog: scene.fog,
      ambientColor: this.ambient.color.clone(), groundColor: this.ambient.groundColor.clone(),
      ambientIntensity: this.ambient.intensity,
      sunColor: this.sun.color.clone(), sunIntensity: this.sun.intensity, sunPosition: this.sun.position.clone(),
      toneMapping: view.renderer.toneMapping, exposure:view.renderer.toneMappingExposure,
    };
    this.centre = new THREE.Vector3(Infinity, Infinity, Infinity);
    this.shadowRight = new THREE.Vector3();
    this.shadowUp = new THREE.Vector3();
    this.worldUp = new THREE.Vector3(0,1,0);
    this.fog = new THREE.Fog(DAYLIGHT.horizon, 44, 124);
    this.sceneryBlend = 0;
    this.sceneryVisible = false;
    this.coverageBlend = undefined;
    this.districtWidth = 0;
    view.daySky=createDaySky();
    if(view.districtField)Object.assign(view.daySky.uniforms,view.districtField.uniforms);
    view.haze=new StreetHaze(view.daySky);
    if (streetLighting) view.streetLampNight=view.daySky.uniforms.districtSkyNight;
    const radiance=view.radiance?.supported?view.radiance:null;
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 16), new THREE.ShaderMaterial({
      defines: streetLighting ? { SURVIVAL_SKY: 1 } : {},
      uniforms: {...view.daySky.uniforms,...radiance?.uniforms},
      vertexShader: `varying vec3 skyDirection;
        void main(){
          skyDirection=position;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
          gl_Position.z=gl_Position.w;
        }`,
      fragmentShader: `${skySampling}
        ${radiance?.volumeChunk()??''}
        varying vec3 skyDirection;
        void main(){
          vec3 skyRay=normalize(skyDirection);
          vec3 color=sampleDistrictSky(skyRay);
          ${radiance?'color=rcVolume(color,cameraPosition,skyRay,20000.);':''}
          gl_FragColor=vec4(color,1.0);
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide, depthWrite: false, toneMapped: false,
    }));
    this.sky.name = 'district-sky';
    this.sky.scale.setScalar(1200);
    // Opaque scenery fills the depth buffer before the sky shades uncovered pixels.
    this.sky.renderOrder = 100;
    this.sky.frustumCulled = false;
    this.sky.visible = false;
    scene.add(this.sky, this.sun.target);
    const shadow = this.sun.shadow;
    shadow.mapSize.set(1024, 1024);
    Object.assign(shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 0.5, far: 145 });
    shadow.camera.updateProjectionMatrix();
    shadow.bias = -0.0002;
    shadow.normalBias = streetLighting ? .046 : .12;
  }

  configure(enabled, district, packet, landmarkVisit=false) {
    const { renderer, scene } = this.view;
    this.weather=undefined;
    this.skylineVisible=false;
    this.tracks?.clear();
    this.view.daySky.uniforms.districtGrid.value.set(1,1,1,1);
    this.view.daySky.uniforms.districtWeather.value.set(0,0,0,0);
    if(this.precipitation)this.precipitation.mesh.visible=false;
    this.sky.visible = enabled;
    renderer.shadowMap.enabled = enabled;
    renderer.shadowMap.autoUpdate = false;
    if(this.streetLighting)renderer.toneMapping=enabled ? THREE.NeutralToneMapping : this.initial.toneMapping;
    this.sun.castShadow = enabled;
    scene.fog = enabled ? this.fog : this.initial.fog;
    this.sceneryBlend = 0;
    this.sceneryVisible = false;
    this.coverageBlend = undefined;
    this.districtWidth = 0;
    this.extendedView = !district && !landmarkVisit;
    if (enabled) {
      this.view.daySky.setAnchor(packet.anchor);
      const middle = packet.subdivisions * 3;
      const width = Math.abs(packet.positions[middle] - packet.positions[0]);
      if(district)this.districtWidth=width;
      this.fogNear = district ? THREE.MathUtils.clamp(width * 0.56, 16, 60) : 78;
      this.fogFar = district ? THREE.MathUtils.clamp(width * 1.9, 42, 136) : 225;
      if(landmarkVisit){this.fogNear=450;this.fogFar=1600;}
      this.applyPreset();
    } else {
      this.view.daySky.setEnabled(false);
      this.view.atmosphereLighting = null;
      renderer.toneMappingExposure=this.initial.exposure;
      this.ambient.color.copy(this.initial.ambientColor);
      this.ambient.groundColor.copy(this.initial.groundColor);
      this.ambient.intensity = this.initial.ambientIntensity;
      this.sun.color.copy(this.initial.sunColor);
      this.sun.intensity = this.initial.sunIntensity;
      this.sun.position.copy(this.initial.sunPosition);
      this.sun.target.position.set(0, 0, 0);
    }
  }

  setTimeOfDay(timeOfDay) {
    if (!Object.hasOwn(ATMOSPHERE,timeOfDay)) return;
    this.missionLightingKey=undefined;
    this.inside=false;
    if (this.preset === ATMOSPHERE[timeOfDay]) return;
    this.preset = ATMOSPHERE[timeOfDay];
    if (this.sky.visible) this.applyPreset();
  }

  setMissionTime(time, sunset, dawn, inside=false) {
    this.inside=inside;
    const [from,to,per]=missionLight(time,sunset,dawn);
    // Keep shadow refreshes bounded even while the colours and sky change.
    const blend=Math.round(per*72)/72;
    const key=`${from}/${to}/${blend}`;
    if (key===this.missionLightingKey) return false;
    this.missionLightingKey=key;
    if (from==='night' && to==='day') {
      this.preset=blend<.5 ? mixLighting(MISSION.night,MISSION.dawn,blend*2)
        : mixLighting(MISSION.dawn,MISSION.day,blend*2-1);
    } else {
      this.preset=mixLighting(MISSION[from],MISSION[to],blend);
    }
    if (this.sky.visible) this.applyPreset();
    return true;
  }

  applyPreset() {
    const preset = this.preset;
    this.view.atmosphereLighting = preset;
    this.view.daySky.setPreset(preset);
    this.view.daySky.setEnabled(true);
    this.fog.color.copy(preset.horizon);
    this.ambient.color.setHex(preset.ambient);
    this.ambient.groundColor.setHex(preset.ground);
    this.ambient.intensity = this.streetLighting ? preset.ambientIntensity*(.72+.09*preset.night) : preset.ambientIntensity;
    this.sun.color.setHex(preset.lightColor);
    this.sun.intensity = this.streetLighting ? preset.lightIntensity*(1.09-.09*preset.night) : preset.lightIntensity;
    this.shadowRight.crossVectors(preset.sun,this.worldUp).normalize();
    this.shadowUp.crossVectors(this.shadowRight,preset.sun).normalize();
    this.centre.set(Infinity, Infinity, Infinity);
    this.update();
  }

  setWeather(weather,seconds,inside){
    this.weather=weather;
    const {wet,rain,fog,flash,snow}=weather, p=this.preset;
    const sky=this.view.daySky.uniforms;
    if(weather.grid)sky.districtGrid.value.fromArray(weather.grid);
    sky.districtWeather.value.set(wet,snow,seconds,flash);
    const overcast=Math.min(1,fog*.92+rain*.49+snow*.32);
    sky.districtCloudThreshold.value=p.cloudThreshold-.19*overcast;
    sky.districtSkyZenith.value.copy(p.zenith).lerp(p.horizon,.82*overcast);
    sky.districtSkyHorizon.value.copy(p.horizon).multiplyScalar(1-.32*overcast+.47*flash);
    this.fog.color.copy(sky.districtSkyHorizon.value);
    this.sun.intensity=p.lightIntensity*(1.09-.09*p.night)*(1-.68*overcast)+flash*2.7;
    this.ambient.intensity=p.ambientIntensity*(.72+.09*p.night)*(1-.15*overcast)+.64*flash;
    if(snow>.15)this.tracks??=new SnowTracks(this.view.scene);
    if(rain+snow>.01)this.precipitation??=new Precipitation(this.view.scene);
    this.precipitation?.update(weather,seconds,p.night,inside);
  }

  invalidateShadows() {
    if (this.sky.visible) this.view.renderer.shadowMap.needsUpdate = true;
  }

  setSceneryVisible(visible, skyline=false, preparing=false) {
    this.sceneryVisible=visible;
    this.skylineVisible=this.extendedView&&skyline;
    // The loading screen hides this change. Avoid beginning play with
    // completely fog-coloured silhouettes against the clouds.
    if(preparing&&this.skylineVisible){
      this.sceneryBlend=.72;
      this.coverageBlend=1;
    }
  }

  update(dt=0, foot, visibleGround=Infinity) {
    if (!this.sky.visible) return;
    const { camera, controls, renderer } = this.view;
    const eye = camera.position;
    this.sky.position.copy(eye);
    this.view.daySky.update(eye,this.view.world,dt);
    this.view.haze.update(foot,this.view.world,dt,this.inside,this.preset.night);
    this.view.radiance?.setAtmosphere(this.view.haze.uniforms.streetGroundHeight.value,this.inside);
    if (this.streetLighting && dt>0) {
      const dark=this.weather?.blackout ? .16*this.preset.night : 0;
      const target=this.initial.exposure*((this.inside ? 1.11+.10*this.preset.night : 1)+dark);
      renderer.toneMappingExposure=THREE.MathUtils.damp(renderer.toneMappingExposure,target,2.4,Math.min(dt,.1));
    }
    // Keep the area around the orbit target legible when viewing shorelines from above.
    // A provisional skyline already has roofs and streets. Open a shorter
    // view until the complete sector mosaic can support the full sightline.
    const targetBlend=this.sceneryVisible ? Number(this.extendedView||this.districtWidth>0) : this.skylineVisible ? .72 : 0;
    this.sceneryBlend=THREE.MathUtils.damp(this.sceneryBlend,targetBlend,4,Math.min(dt,.1));
    const longNear=this.districtWidth?Math.max(this.fogNear,this.districtWidth*.76):155;
    const longFar=this.districtWidth?Math.max(this.fogFar,Math.min(255,this.districtWidth*3.35)):860;
    const near=THREE.MathUtils.lerp(this.fogNear,longNear,this.sceneryBlend);
    const far=THREE.MathUtils.lerp(this.fogFar,longFar,this.sceneryBlend);
    if(dt>0){
      // When the distant relief is still streaming, lose the edge in ground
      // haze. Reopen the view gradually as the next ring becomes visible.
      const coverage=this.skylineVisible?1:THREE.MathUtils.clamp(visibleGround/far,.17,1);
      this.coverageBlend=THREE.MathUtils.damp(this.coverageBlend??coverage,coverage,
        coverage<this.coverageBlend?9:2.6,Math.min(dt,.1));
    }
    const coverage=this.coverageBlend??1;
    const orbitOffset = controls.enabled ? Math.max(0, eye.distanceTo(controls.target) - near * 0.5) : 0;
    const night = this.streetLighting ? this.preset.night : 0;
    this.fog.near = near*coverage*(1-.46*night) + orbitOffset;
    this.fog.far = far*coverage*(1-.27*night) + orbitOffset;
    if(this.weather){
      const blend=this.weather.fog;
      this.fog.near*=1-blend;
      this.fog.far=Math.min(this.fog.far,1/(1/this.fog.far+blend*blend/43));
      this.fog.near=Math.min(this.fog.near,this.fog.far*.57);
    }
    if (this.centre.distanceToSquared(eye) <= 16) return;
    this.centre.copy(eye);
    const target=this.sun.target.position.copy(eye);
    if(this.streetLighting){
      const {camera,mapSize}=this.sun.shadow;
      const dx=(camera.right-camera.left)/mapSize.x,dy=(camera.top-camera.bottom)/mapSize.y;
      const x=eye.dot(this.shadowRight),y=eye.dot(this.shadowUp);
      target.addScaledVector(this.shadowRight,Math.round(x/dx)*dx-x)
        .addScaledVector(this.shadowUp,Math.round(y/dy)*dy-y);
    }
    this.sun.position.copy(target).addScaledVector(this.preset.sun, 62);
    this.invalidateShadows();
  }

  dispose() {
    this.tracks?.dispose();
    this.precipitation?.dispose();
    this.sky.removeFromParent();
    this.view.daySky.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.sun.shadow.dispose();
  }
}
