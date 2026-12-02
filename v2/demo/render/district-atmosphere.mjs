import { createDaySky, skySampling } from './day-sky.mjs';
import * as THREE from 'three';

export const DAYLIGHT = Object.freeze({
  sun: new THREE.Vector3(-0.68, 0.74, -0.38).normalize(),
  horizon: new THREE.Color(0xd8e4e6),
  zenith: new THREE.Color(0x6196cd),
});

const ATMOSPHERE = Object.freeze({
  day: { ...DAYLIGHT, ambient: 0xe4efff, ground: 0x6c6355,
    ambientIntensity: 1.65, lightColor: 0xffe6c3, lightIntensity: 2.45, night: 0 },
  arrival: {
    sun: new THREE.Vector3(-0.78, 0.41, -0.46).normalize(),
    horizon: new THREE.Color(0xe4bd99), zenith: new THREE.Color(0x71949d),
    ambient: 0xcbd6d6, ground: 0x75644f,
    ambientIntensity: 1.55, lightColor: 0xffd0a2, lightIntensity: 1.95, night: 0, panoramaBlend: 0.42,
  },
  night: {
    sun: new THREE.Vector3(0.52, 0.51, -0.68).normalize(),
    horizon: new THREE.Color(0x374860), zenith: new THREE.Color(0x101c32),
    ambient: 0xa2b8e3, ground: 0x67616e,
    ambientIntensity: 0.94, lightColor: 0xbad1ff, lightIntensity: 0.91, night: 1,
  },
});

/** The camera-centred sky stays separate from geo-anchored scenery. The near
 * shadow map tracks the view in discrete steps and is rebuilt only on changes. */
export class DistrictAtmosphere {
  constructor(view) {
    this.view = view;
    this.preset = ATMOSPHERE.day;
    const { scene } = view;
    this.ambient = scene.children.find(light => light.isHemisphereLight);
    this.sun = scene.children.find(light => light.isDirectionalLight);
    this.initial = {
      fog: scene.fog,
      ambientColor: this.ambient.color.clone(), groundColor: this.ambient.groundColor.clone(),
      ambientIntensity: this.ambient.intensity,
      sunColor: this.sun.color.clone(), sunIntensity: this.sun.intensity, sunPosition: this.sun.position.clone(),
    };
    this.centre = new THREE.Vector3(Infinity, Infinity, Infinity);
    this.fog = new THREE.Fog(DAYLIGHT.horizon, 44, 124);
    this.sceneryBlend = 0;
    this.sceneryVisible = false;
    view.daySky=createDaySky();
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 16), new THREE.ShaderMaterial({
      uniforms: { ...view.daySky.uniforms, sun: { value: DAYLIGHT.sun }, haze: { value: DAYLIGHT.horizon },
        blue: { value: DAYLIGHT.zenith }, night: { value: 0 }, panoramaBlend: { value: 0.91 } },
      vertexShader: `varying vec3 skyDirection;
        void main(){skyDirection=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader: `${skySampling}
        uniform vec3 sun; uniform vec3 haze; uniform vec3 blue; uniform float night; uniform float panoramaBlend;
        varying vec3 skyDirection;
        void main(){
          vec3 ray = normalize(skyDirection);
          float altitude = max(ray.y,0.0);
          vec3 sky = mix(haze,blue,pow(altitude,0.53));
          float light = max(dot(ray,sun),0.0);
          if (night > 0.5) {
            sky += vec3(0.027,0.042,0.079)*pow(light,24.0)
              + vec3(0.41,0.54,0.75)*smoothstep(0.9995,0.99982,light);
          } else {
            sky += vec3(0.24,0.145,0.061)*pow(light,12.0) + vec3(0.9,0.62,0.29)*smoothstep(0.9988,0.9996,light);
          }
          if(dayPanoramaWeight>.5){
            vec3 clouds=scannedSky(ray);
            sky=mix(sky,clouds, smoothstep(-.02,.16,ray.y)*panoramaBlend);
          }
          gl_FragColor=vec4(sky,1.0);
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide, depthWrite: false, toneMapped: false,
    }));
    this.sky.name = 'district-sky';
    this.sky.scale.setScalar(1200);
    this.sky.renderOrder = -100;
    this.sky.frustumCulled = false;
    this.sky.visible = false;
    scene.add(this.sky, this.sun.target);
    const shadow = this.sun.shadow;
    shadow.mapSize.set(1024, 1024);
    Object.assign(shadow.camera, { left: -34, right: 34, top: 34, bottom: -34, near: 0.5, far: 145 });
    shadow.camera.updateProjectionMatrix();
    shadow.bias = -0.0002;
    shadow.normalBias = 0.12;
  }

  configure(enabled, district, packet, landmarkVisit=false) {
    const { renderer, scene } = this.view;
    this.sky.visible = enabled;
    renderer.shadowMap.enabled = enabled;
    renderer.shadowMap.autoUpdate = false;
    this.sun.castShadow = enabled;
    scene.fog = enabled ? this.fog : this.initial.fog;
    this.sceneryBlend = 0;
    this.sceneryVisible = false;
    this.extendedView = !district && !landmarkVisit;
    if (enabled) {
      const middle = packet.subdivisions * 3;
      const width = Math.abs(packet.positions[middle] - packet.positions[0]);
      this.fogNear = district ? THREE.MathUtils.clamp(width * 0.56, 16, 60) : 78;
      this.fogFar = district ? THREE.MathUtils.clamp(width * 1.9, 42, 136) : 225;
      if(landmarkVisit){this.fogNear=450;this.fogFar=1600;}
      this.applyPreset();
    } else {
      this.view.daySky.setEnabled(false);
      this.view.atmosphereLighting = null;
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
    if (!Object.hasOwn(ATMOSPHERE,timeOfDay) || this.preset === ATMOSPHERE[timeOfDay]) return;
    this.preset = ATMOSPHERE[timeOfDay];
    if (this.sky.visible) this.applyPreset();
  }

  applyPreset() {
    const preset = this.preset, { uniforms } = this.sky.material;
    this.view.atmosphereLighting = preset;
    this.view.daySky.setEnabled(!preset.night);
    uniforms.sun.value = preset.sun;
    uniforms.haze.value = preset.horizon;
    uniforms.blue.value = preset.zenith;
    uniforms.night.value = preset.night;
    uniforms.panoramaBlend.value = preset.panoramaBlend ?? 0.91;
    this.fog.color.copy(preset.horizon);
    this.ambient.color.setHex(preset.ambient);
    this.ambient.groundColor.setHex(preset.ground);
    this.ambient.intensity = preset.ambientIntensity;
    this.sun.color.setHex(preset.lightColor);
    this.sun.intensity = preset.lightIntensity;
    this.centre.set(Infinity, Infinity, Infinity);
    this.update();
  }

  invalidateShadows() {
    if (this.sky.visible) this.view.renderer.shadowMap.needsUpdate = true;
  }

  setSceneryVisible(visible) { this.sceneryVisible = visible; }

  update(dt=0) {
    if (!this.sky.visible) return;
    const { camera, controls } = this.view;
    const eye = camera.position;
    this.sky.position.copy(eye);
    // Keep the area around the orbit target legible when viewing shorelines from above.
    const targetBlend=Number(this.extendedView&&this.sceneryVisible);
    this.sceneryBlend=THREE.MathUtils.damp(this.sceneryBlend,targetBlend,4,Math.min(dt,.1));
    const near=THREE.MathUtils.lerp(this.fogNear,155,this.sceneryBlend);
    const far=THREE.MathUtils.lerp(this.fogFar,860,this.sceneryBlend);
    const orbitOffset = controls.enabled ? Math.max(0, eye.distanceTo(controls.target) - near * 0.5) : 0;
    this.fog.near = near + orbitOffset;
    this.fog.far = far + orbitOffset;
    if (this.centre.distanceToSquared(eye) <= 16) return;
    this.centre.copy(eye);
    this.sun.target.position.copy(eye);
    this.sun.position.copy(eye).addScaledVector(this.preset.sun, 62);
    this.invalidateShadows();
  }

  dispose() {
    this.sky.removeFromParent();
    this.view.daySky.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.sun.shadow.dispose();
  }
}
