import {
  Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, MathUtils, Mesh,
  PlaneGeometry, ShaderMaterial, UniformsLib, UniformsUtils, Vector3,
} from 'three';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';

const capacity = 18;
const bodyEnd = 2.45;
const smokeEnd = 4.20;
const soot = new Color(0x282522);
const ember = new Color(0xff5c19);
const noFinished = Object.freeze([]);

const particleTypes = [
  { kind: 0, count: 15, span: 2.04, life: 1.65, variation: .38 },
  { kind: 1, count: 11, span: 1.58, life: .52, variation: .24 },
  { kind: 2, count: 8, span: 1.80, life: .44, variation: .42 },
];
const particles = particleTypes.flatMap(({ kind, count, span, life, variation }) =>
  Array.from({ length: count }, (_, index) => {
    const seed = MathUtils.euclideanModulo((index + kind * 13 + 1) * .61803398875, 1);
    return {
      kind, seed, angle: seed * Math.PI * 2,
      birth: (.3 + index) / count * span,
      lifetime: life + variation * seed,
    };
  })
);

function createPlume() {
  const plane = new PlaneGeometry(1, 1);
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(plane.index);
  geometry.setAttribute('position', plane.attributes.position);
  geometry.setAttribute('uv', plane.attributes.uv);
  plane.dispose();
  const positions = new InstancedBufferAttribute(new Float32Array(capacity * particles.length * 3), 3);
  const styles = new InstancedBufferAttribute(new Float32Array(capacity * particles.length * 4), 4);
  geometry.setAttribute('particleCentre', positions.setUsage(DynamicDrawUsage));
  geometry.setAttribute('particleStyle', styles.setUsage(DynamicDrawUsage));
  geometry.instanceCount = 0;
  const material = new ShaderMaterial({
    uniforms: { ...UniformsUtils.clone(UniformsLib.fog), plumeTime: { value: 0 } },
    transparent: true, depthWrite: false, fog: true,
    vertexShader: `
      attribute vec3 particleCentre;
      attribute vec4 particleStyle;
      varying vec2 offset;
      varying vec3 appearance;
      #include <fog_pars_vertex>
      void main() {
        offset = 2.0 * uv - 1.0;
        appearance = particleStyle.yzw;
        float kind = appearance.y;
        float aspect = kind < .5 ? 1.1 : (kind < 1.5 ? 1.95 : 1.45);
        float angle = (appearance.z - .5) * (kind < .5 ? 3.14 : .7);
        mat2 spin = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
        vec4 mvPosition = viewMatrix * vec4(particleCentre, 1.0);
        mvPosition.xy += spin * vec2(position.x, position.y * aspect) * particleStyle.x;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform float plumeTime;
      varying vec2 offset;
      varying vec3 appearance;
      #include <fog_pars_fragment>
      float hash(vec2 p) {
        p = fract(p * vec2(.1031, .11369));
        p += dot(p, p.yx + 19.19);
        return fract((p.x + p.y) * p.x);
      }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 s = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), s.x),
          mix(hash(i + vec2(0, 1)), hash(i + vec2(1)), s.x), s.y);
      }
      void main() {
        vec2 p = offset;
        float kind = appearance.y, seed = appearance.z;
        float alpha = appearance.x;
        vec3 color;
        if (kind < .5) {
          float cloud = mix(noise(p * 2.6 + vec2(seed * 23.0, -plumeTime * .6)),
            noise(p * 5.1 + vec2(seed * 11.0, -plumeTime)), .32);
          float density = 1.0 - smoothstep(.18, .92, length(p) + (.5 - cloud) * .43);
          alpha *= density * (.54 + .46 * cloud);
          color = mix(vec3(.032, .027, .023), vec3(.19, .16, .135), cloud);
        } else if (kind < 1.5) {
          float flicker = noise(p * 6.0 + vec2(seed * 19.0, -plumeTime * 12.0));
          float height = .5 + .5 * p.y;
          p.x += .27 * sin(seed * 18.0 + plumeTime * 13.0 + p.y * 3.0) * height;
          p.x /= mix(.94, .27, height);
          float tongue = 1.0 - smoothstep(.25, .97, length(p) + (.5 - flicker) * .37);
          alpha *= tongue * (.75 + flicker * .25);
          color = mix(vec3(1.0, .079, .008), vec3(1.0, .82, .29), pow(tongue, 1.4) * .89);
        } else {
          float glow = 1.0 - smoothstep(.02, .92, dot(p, p));
          alpha *= glow * glow;
          color = vec3(1.0, .58, .12);
        }
        gl_FragColor = vec4(color, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = 'Zombie embers and dawn smoke';
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.userData.radiance = false;
  mesh.renderOrder = 12;
  return mesh;
}

function restoreMaterial({ material, color, emissive, intensity, opacity, transparent, depthWrite }) {
  if (color) material.color.copy(color);
  if (emissive) material.emissive.copy(emissive);
  material.emissiveIntensity = intensity;
  material.opacity = opacity;
  if (material.transparent !== transparent) material.needsUpdate = true;
  material.transparent = transparent;
  material.depthWrite = depthWrite;
}

export class ZombieSunBurn {
  constructor(scene) {
    this.scene = scene;
    this.active = new Map();
  }

  start(encounters) {
    const started = [];
    for (const encounter of encounters) {
      if (this.active.size >= capacity) break;
      if (!encounter.position || !encounter.model.visible || !encounter.health || this.active.has(encounter)) continue;
      const materials = [...encounter.materials.values()].map(material => ({
        material, color: material.color?.clone(), emissive: material.emissive?.clone(),
        intensity: material.emissiveIntensity, opacity: material.opacity,
        transparent: material.transparent, depthWrite: material.depthWrite,
      }));
      this.active.set(encounter, {
        age: -.22 * MathUtils.euclideanModulo(encounter.serial * .618, 1), materials,
        turn: encounter.serial * .74, visible: encounter.model.visible,
        hips: encounter.model.getObjectByName('Hips'),
        chest: encounter.model.getObjectByName('Chest'),
        lower: new Vector3(), upper: new Vector3(),
        birthCentres: new Float32Array(particles.length * 3),
        emitted: new Uint8Array(particles.length),
      });
      encounter.play('death', 1.05);
      started.push(encounter);
    }
    if (started.length && !this.mesh) {
      this.mesh = createPlume();
      this.scene.add(this.mesh);
    }
    return started;
  }

  update(dt, frame) {
    if (!this.active.size) return noFinished;
    dt = MathUtils.clamp(dt, 0, .08);
    const finished = [];
    const { geometry, material } = this.mesh;
    const { particleCentre: centres, particleStyle: styles } = geometry.attributes;
    let count = 0;
    material.uniforms.plumeTime.value += dt;
    for (const [encounter, burn] of this.active) {
      burn.age += dt;
      const age = Math.max(0, burn.age);
      if (age >= smokeEnd) {
        for (const value of burn.materials) restoreMaterial(value);
        this.active.delete(encounter);
        finished.push(encounter);
        continue;
      }
      if (burn.frame !== frame) {
        burn.frame = frame;
        burn.origin = ecefToThreeLocal(encounter.position, frame);
        encounter.model.position.fromArray(burn.origin);
      }
      if (encounter.model.visible) {
        this.updateBody(encounter, burn, age, dt);
        this.updateEmitters(burn);
      }
      for (let lane = 0; lane < particles.length; lane++) {
        const particle = particles[lane];
        const progress = (age - particle.birth) / particle.lifetime;
        if (progress <= 0 || progress >= 1) continue;
        this.placeParticle(count++, lane, particle, progress, burn, centres, styles);
      }
    }
    geometry.instanceCount = count;
    this.mesh.visible = count > 0;
    if (count) {
      centres.clearUpdateRanges();
      styles.clearUpdateRanges();
      centres.addUpdateRange(0, count * 3);
      styles.addUpdateRange(0, count * 4);
      centres.needsUpdate = true;
      styles.needsUpdate = true;
    }
    return finished;
  }

  updateBody(encounter, burn, age, dt) {
    const char = .83 * MathUtils.smoothstep(age, .10, 1.59);
    const glow = MathUtils.smoothstep(age, 0, .29) * (1 - MathUtils.smoothstep(age, .64, bodyEnd));
    const fade = MathUtils.smoothstep(age, 1.31, bodyEnd);
    for (const { material, color, emissive, intensity, opacity } of burn.materials) {
      material.color?.copy(color).lerp(soot, char);
      material.emissive?.copy(emissive).lerp(ember, glow * .13);
      if (emissive) material.emissiveIntensity = intensity + glow * .24;
      if (fade > 0 && !material.transparent) {
        material.transparent = true;
        material.depthWrite = false;
        material.needsUpdate = true;
      }
      material.opacity = opacity * (1 - fade);
    }
    encounter.model.visible = age < bodyEnd;
    if (encounter.model.visible) encounter.animate(dt, 0);
  }

  updateEmitters({ origin, hips, chest, lower, upper }) {
    const [x, y, z] = origin;
    if (hips) {
      hips.getWorldPosition(lower);
      lower.set(lower.x - x, lower.y - y, lower.z - z);
    } else lower.set(0, .6, 0);
    if (chest) {
      chest.getWorldPosition(upper);
      upper.set(upper.x - x, upper.y - y, upper.z - z);
    } else upper.set(0, 1.15, 0);
  }

  placeParticle(index, lane, particle, progress, burn, centres, styles) {
    const { kind, seed, angle } = particle;
    const smoke = kind === 0;
    const flame = kind === 1;
    const [x, y, z] = burn.origin;
    const slot = lane * 3;
    const { lower, upper, birthCentres, emitted } = burn;
    if (!emitted[lane]) {
      const body = smoke ? .62 + .61 * seed : -.50 + 1.63 * seed;
      birthCentres[slot] = MathUtils.lerp(lower.x, upper.x, body);
      birthCentres[slot + 1] = Math.max(.18, MathUtils.lerp(lower.y, upper.y, body));
      birthCentres[slot + 2] = MathUtils.lerp(lower.z, upper.z, body);
      emitted[lane] = 1;
    }
    const curl = angle + burn.turn + progress * (smoke ? .85 : .49);
    const radius = smoke ? .15 + progress * .45 : .13 + progress * (flame ? .07 : .48);
    const lift = smoke ? progress * (1.14 + seed * .67) : progress * (flame ? .47 : 1.25);
    const size = smoke ? .42 + progress * (.79 + seed * .42) : flame ? .2 + seed * .26 : .04 + .055 * seed;
    const alpha = MathUtils.smoothstep(progress, 0, .18) * (1 - MathUtils.smoothstep(progress, .42, 1)) *
      (smoke ? .68 : flame ? .86 : .96);
    centres.setXYZ(index, x + birthCentres[slot] + Math.cos(curl) * radius + progress * .33,
      y + birthCentres[slot + 1] + lift, z + birthCentres[slot + 2] + Math.sin(curl) * radius - progress * .13);
    styles.setXYZW(index, size, alpha, kind, seed);
  }

  clear() {
    for (const [encounter, burn] of this.active) {
      for (const material of burn.materials) restoreMaterial(material);
      encounter.model.visible = burn.visible;
    }
    this.active.clear();
    if (!this.mesh) return;
    this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
  }

  dispose() {
    this.clear();
    if (!this.mesh) return;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh = undefined;
  }
}
