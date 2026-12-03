import { createDaySky, skySampling } from './day-sky.mjs';
import * as THREE from 'three';

export const DAYLIGHT = Object.freeze({
  sun: new THREE.Vector3(-0.68, 0.74, -0.38).normalize(),
  horizon: new THREE.Color(0xd8e4e6),
  zenith: new THREE.Color(0x6196cd),
});

const ATMOSPHERE = Object.freeze({
  day: { ...DAYLIGHT, ambient: 0xe4efff, ground: 0x6c6355,
    ambientIntensity: 1.65, lightColor: 0xffe6c3, lightIntensity: 2.45, night: 0,
    cloudTint: 0xf3f1e9, cloudThreshold: .535 },
  arrival: {
    sun: new THREE.Vector3(-0.78, 0.41, -0.46).normalize(),
    horizon: new THREE.Color(0xe4bd99), zenith: new THREE.Color(0x537fa7),
    ambient: 0xcbd6d6, ground: 0x75644f,
    ambientIntensity: 1.55, lightColor: 0xffd0a2, lightIntensity: 1.95, night: 0,
    cloudTint: 0xffe6d3, cloudThreshold: .518,
  },
  night: {
    sun: new THREE.Vector3(0.52, 0.51, -0.68).normalize(),
    horizon: new THREE.Color(0x374860), zenith: new THREE.Color(0x101c32),
    ambient: 0xa2b8e3, ground: 0x67616e,
    ambientIntensity: 0.94, lightColor: 0xbad1ff, lightIntensity: 0.91, night: 1,
    cloudTint: 0x6c83ab, cloudThreshold: .55,
  },
});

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
      toneMapping: view.renderer.toneMapping,
    };
    this.centre = new THREE.Vector3(Infinity, Infinity, Infinity);
    this.shadowRight = new THREE.Vector3();
    this.shadowUp = new THREE.Vector3();
    this.worldUp = new THREE.Vector3(0,1,0);
    this.fog = new THREE.Fog(DAYLIGHT.horizon, 44, 124);
    this.sceneryBlend = 0;
    this.sceneryVisible = false;
    view.daySky=createDaySky();
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 16), new THREE.ShaderMaterial({
      uniforms: view.daySky.uniforms,
      vertexShader: `varying vec3 skyDirection;
        void main(){
          skyDirection=position;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
          gl_Position.z=gl_Position.w;
        }`,
      fragmentShader: `${skySampling}
        varying vec3 skyDirection;
        void main(){
          gl_FragColor=vec4(sampleDistrictSky(normalize(skyDirection)),1.0);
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
    this.sky.visible = enabled;
    renderer.shadowMap.enabled = enabled;
    renderer.shadowMap.autoUpdate = false;
    if(this.streetLighting)renderer.toneMapping=enabled ? THREE.NeutralToneMapping : this.initial.toneMapping;
    this.sun.castShadow = enabled;
    scene.fog = enabled ? this.fog : this.initial.fog;
    this.sceneryBlend = 0;
    this.sceneryVisible = false;
    this.extendedView = !district && !landmarkVisit;
    if (enabled) {
      this.view.daySky.setAnchor(packet.anchor);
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
    const preset = this.preset;
    this.view.atmosphereLighting = preset;
    this.view.daySky.setPreset(preset);
    this.view.daySky.setEnabled(true);
    this.fog.color.copy(preset.horizon);
    this.ambient.color.setHex(preset.ambient);
    this.ambient.groundColor.setHex(preset.ground);
    this.ambient.intensity = this.streetLighting ? preset.ambientIntensity*(preset.night ? .81 : .72) : preset.ambientIntensity;
    this.sun.color.setHex(this.streetLighting&&preset===ATMOSPHERE.arrival ? 0xffddbe : preset.lightColor);
    this.sun.intensity = this.streetLighting ? preset.lightIntensity*(preset.night ? 1 : 1.09) : preset.lightIntensity;
    this.shadowRight.crossVectors(preset.sun,this.worldUp).normalize();
    this.shadowUp.crossVectors(this.shadowRight,preset.sun).normalize();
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
    this.view.daySky.update(eye,this.view.world,dt);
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
    this.sky.removeFromParent();
    this.view.daySky.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.sun.shadow.dispose();
  }
}
