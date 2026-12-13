// Bake the Hiker's five planted gaits. Install @gltf-transform/core@4.5.1 and
// three@0.177.0 beside a copy, then run: node fit-survivor-gaits.mjs input.glb output.glb
// Use an additional `walk` argument to fit only the recorded forward walk
// prepared by fit-survivor-walk.mjs and keep the other gaits.
import { readFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { AnimationMixer, MathUtils, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const [inputFile, outputFile, selection] = process.argv.slice(2);
if (!outputFile || inputFile === outputFile) throw new Error('Provide input and separate output GLB paths');
if (selection !== undefined && selection !== 'walk') throw new Error('Expected the optional walk selection');
const io = new NodeIO(),
  document = await io.read(inputFile),
  root = document.getRoot();
const gltfScene = root.listScenes()[0];
const existingGaits = gltfScene.getExtras().plantedGaits;
if (!selection && existingGaits)
  throw new Error('Start from the survivor with the original unplanted gait clips');
if (selection && !Number.isFinite(existingGaits?.walk?.stance))
  throw new Error('The recorded walk needs stance metadata from fit-survivor-walk.mjs');
const loader = new GLTFLoader().register((parser) => ({
  name: 'geometry-only',
  beforeRoot() {
    for (const mesh of parser.json.meshes) for (const prim of mesh.primitives) delete prim.material;
  }
}));
const { scene, animations } = await loader.parseAsync(Uint8Array.from(await readFile(inputFile)).buffer, '');
const skin = scene.getObjectByName('char1'),
  pelvis = scene.getObjectByName('Hips');
const worldPosition = (node) => node.getWorldPosition(new Vector3());
const worldRotation = (node) => node.getWorldQuaternion(new Quaternion());
const mod = (n) => ((n % 1) + 1) % 1;
const soft = (value, a, b) => MathUtils.smoothstep(value, a, b);
const samples = 96;
// Follow the boot from heel strike to toe off, in the coordinates of the rendered model.
// The two source strafe clips move opposite to the actor's right/left controls.
const gaits = selection ? [{ source: 'walk', name: 'walk', axis: [0, 0, 1], ...existingGaits.walk }] : [
  { source: 'walk', name: 'walk', stride: 1.55, plant: 0.26, stance: 0.56, axis: [0, 0, 1] },
  { source: 'back', name: 'back', stride: 0.96, plant: 0.515, stance: 0.51, axis: [0, 0, -1] },
  { source: 'right', name: 'left', stride: 0.68, plant: 0.505, stance: 0.5, axis: [1, 0, 0] },
  { source: 'left', name: 'right', stride: 0.68, plant: 0.985, stance: 0.53, axis: [-1, 0, 0] },
  { source: 'run', name: 'run', stride: 3.38, plant: 0.29, stance: 0.225, axis: [0, 0, 1] }
];

// Collect both boots' sole surfaces in bind space. No vertices are sampled in the game.
const positions = skin.geometry.getAttribute('position');
const legs = ['Left', 'Right'].map((side, index) => {
  const vertices = [],
    sign = index ? -1 : 1;
  for (let i = 0; i < positions.count; i++) {
    const p = new Vector3().fromBufferAttribute(positions, i);
    if (p.y < 0.05 && sign * p.x > 0) vertices.push(i);
  }
  if (!vertices.length) throw new Error('Expected Hiker sole geometry');
  const [hip, knee, ankle, toe] = ['UpLeg', 'Leg', 'Foot', 'ToeBase'].map((n) =>
    scene.getObjectByName(side + n)
  );
  return { hip, knee, ankle, toe, vertices };
});
function surface(leg) {
  const sole = leg.vertices.map((i) =>
    skin.getVertexPosition(i, new Vector3()).applyMatrix4(skin.matrixWorld)
  );
  const bottom = Math.min(...sole.map((p) => p.y));
  return {
    sole,
    bottom,
    hip: worldPosition(leg.hip),
    knee: worldPosition(leg.knee),
    ankle: worldPosition(leg.ankle)
  };
}
function setWorldRotation(bone, q) {
  bone.quaternion.copy(worldRotation(bone.parent).invert().multiply(q)).normalize();
  bone.updateWorldMatrix(false, true);
}
function aim(bone, child, target) {
  const pivot = worldPosition(bone);
  const current = worldPosition(child).sub(pivot).normalize(),
    desired = target.clone().sub(pivot).normalize();
  setWorldRotation(bone, new Quaternion().setFromUnitVectors(current, desired).multiply(worldRotation(bone)));
}
function solve(leg, target) {
  const hip = worldPosition(leg.hip),
    knee = worldPosition(leg.knee),
    ankle = worldPosition(leg.ankle);
  const orientation = worldRotation(leg.ankle);
  const thigh = hip.distanceTo(knee),
    shin = knee.distanceTo(ankle);
  const axis = target.clone().sub(hip),
    distance = MathUtils.clamp(axis.length(), Math.abs(thigh - shin) + 0.0001, thigh + shin - 0.0001);
  axis.normalize();
  const bend = knee.clone().sub(hip);
  bend.addScaledVector(axis, -bend.dot(axis));
  if (bend.lengthSq() < 1e-8) bend.set(0, 0, 1).addScaledVector(axis, -axis.z);
  const along = (thigh * thigh - shin * shin + distance * distance) / (2 * distance);
  const wantedKnee = hip
    .clone()
    .addScaledVector(axis, along)
    .addScaledVector(bend.normalize(), Math.sqrt(Math.max(0, thigh * thigh - along * along)));
  aim(leg.hip, leg.knee, wantedKnee);
  aim(leg.knee, leg.ankle, target);
  setWorldRotation(leg.ankle, orientation);
}
const nodes = new Map(root.listNodes().map((node) => [node.getName(), node]));
const clips = new Map(root.listAnimations().map((anim) => [anim.getName(), anim]));
const buffer = root.listBuffers()[0];
function replaceTrack(animation, bone, path, input, values) {
  const channel = animation
    .listChannels()
    .find((c) => c.getTargetNode() === nodes.get(bone.name) && c.getTargetPath() === path);
  if (!channel) throw new Error('Missing channel ' + bone.name + '.' + path);
  const old = channel.getSampler(),
    type = path === 'rotation' ? 'VEC4' : 'VEC3';
  const output = document
    .createAccessor()
    .setBuffer(buffer)
    .setType(type)
    .setArray(Float32Array.from(values));
  const sampler = document
    .createAnimationSampler()
    .setInterpolation('LINEAR')
    .setInput(input)
    .setOutput(output);
  animation.addSampler(sampler);
  channel.setSampler(sampler);
  if (animation.listChannels().every((c) => c.getSampler() !== old)) {
    const oldKeys = [old.getInput(), old.getOutput()];
    old.dispose();
    for (const key of oldKeys) if (key.listParents().every((parent) => parent === root)) key.dispose();
  }
}
for (const gait of gaits) {
  const axis = new Vector3(...gait.axis),
    clip = animations.find((a) => a.name === gait.source);
  const mixer = new AnimationMixer(scene),
    action = mixer.clipAction(clip).play();
  const sample = (i) => {
    action.time = (clip.duration * (i % samples)) / samples;
    mixer.update(0);
    scene.updateMatrixWorld(true);
  };
  const progress = (frame, leg) => {
    const p = mod(frame / samples - gait.plant - leg * 0.5);
    return p > 0.91 ? p - 1 : p;
  };
  const lead = gait.name === 'run' ? 0.016 : 0.055,
    trail = gait.name === 'run' ? 0.012 : 0.06;
  const planted = (p) => soft(p, -lead, 0.022) * (1 - soft(p, gait.stance - 0.018, gait.stance + trail));
  // Shuffling and backpedalling place the whole sole down. Keep its orientation
  // through that support, and release it before the foot swings to its next step.
  const flat = ['back', 'left', 'right'].includes(gait.name);
  const footBones = legs.flatMap((leg) => [leg.ankle, leg.toe]);
  const resting = legs.map((leg, k) => {
    sample(Math.round(samples * mod(gait.plant + k * 0.5 + gait.stance * 0.5)));
    return [worldRotation(leg.ankle), worldRotation(leg.toe)];
  });
  function seatBoots(i) {
    if (!flat) return;
    for (let k = 0; k < legs.length; k++) {
      const p = progress(i, k),
        weight = planted(p);
      if (!weight) continue;
      const { ankle, toe } = legs[k],
        anklePose = worldRotation(ankle),
        toePose = worldRotation(toe);
      setWorldRotation(ankle, anklePose.slerp(resting[k][0], weight));
      setWorldRotation(toe, toePose.slerp(resting[k][1], weight));
    }
  }
  const frames = Array.from({ length: samples }, (_, i) => {
    sample(i);
    const original = footBones.map((b) => b.quaternion.clone());
    seatBoots(i);
    const frame = legs.map(surface);
    footBones.forEach((b, k) => b.quaternion.copy(original[k]));
    return frame;
  });
  // Integrate the movement of the material points actually touching the floor.
  // The heel can stay still at touchdown while the boot rolls onto its toes.
  const corrections = legs.map((_, k) => {
    const order = Array.from({ length: samples }, (_, i) => i).sort(
      (a, b) => progress(a, k) - progress(b, k)
    );
    const offsets = [],
      center = new Vector3(),
      delta = new Vector3();
    let weight = 0;
    for (let j = 0; j < order.length; j++) {
      const i = order[j],
        prev = order[Math.max(0, j - 1)];
      const now = frames[i][k],
        last = frames[prev][k],
        offset = new Vector3();
      if (j) {
        let count = 0;
        for (let v = 0; v < now.sole.length; v++) {
          const a = last.sole[v],
            b = now.sole[v];
          const h = (a.y - last.bottom + b.y - now.bottom) * 0.5;
          const w = 1 - soft(h, 0, 0.009);
          offset.addScaledVector(delta.subVectors(a, b), w);
          count += w;
        }
        offset
          .divideScalar(count)
          .addScaledVector(axis, -gait.stride / samples)
          .add(offsets[prev]);
      }
      offsets[i] = offset;
      const p = progress(i, k),
        w = soft(p, 0, 0.055) * (1 - soft(p, gait.stance - 0.055, gait.stance));
      center.addScaledVector(offset, w);
      weight += w;
    }
    center.divideScalar(weight);
    return offsets.map((offset) => offset.sub(center));
  });
  let drop = 0;
  const targets = frames.map((frame, i) =>
    frame.map((f, k) => {
      const p = progress(i, k),
        w = planted(p);
      const correction = corrections[k][i].clone().multiplyScalar(w);
      const land = w;
      const swing = mod(p - gait.stance);
      const clearance =
        gait.name === 'run'
          ? 0.035 * (1 - w)
          : 0.032 * soft(swing, 0, 0.1) * (1 - soft(swing, 1 - gait.stance - 0.1, 1 - gait.stance));
      correction.y = Math.max(0.002 + clearance - f.bottom, (0.002 - f.bottom) * land);
      const target = f.ankle.clone().add(correction);
      const reach = f.hip.distanceTo(f.knee) + f.knee.distanceTo(f.ankle) - 0.002;
      const vertical = Math.sqrt(
        Math.max(0, reach * reach - (f.hip.x - target.x) ** 2 - (f.hip.z - target.z) ** 2)
      );
      drop = Math.max(drop, f.hip.y - target.y - vertical);
      return target;
    })
  );
  if (drop > 0.08) throw new Error('Foot target outside natural leg reach for ' + gait.name + ': ' + drop);
  const rotating = legs.flatMap((leg) =>
    flat ? [leg.hip, leg.knee, leg.ankle, leg.toe] : [leg.hip, leg.knee, leg.ankle]
  );
  const curves = new Map(rotating.map((b) => [b, []])),
    hipKeys = [],
    times = [];
  const dropLocal = new Vector3(0, -drop, 0).applyQuaternion(worldRotation(pelvis.parent).invert());
  dropLocal.divide(pelvis.parent.getWorldScale(new Vector3()));
  for (let frame = 0; frame <= samples; frame++) {
    sample(frame);
    times.push((clip.duration * frame) / samples);
    const original = rotating.map((b) => b.quaternion.clone()),
      base = pelvis.position.clone();
    seatBoots(frame % samples);
    pelvis.position.add(dropLocal);
    pelvis.updateWorldMatrix(false, true);
    hipKeys.push(...pelvis.position.toArray());
    for (let k = 0; k < legs.length; k++) solve(legs[k], targets[frame % samples][k]);
    for (const [bone, values] of curves) {
      const prev = values.length >= 4 ? new Quaternion().fromArray(values, values.length - 4) : null,
        q = bone.quaternion;
      const sign = prev && prev.dot(q) < 0 ? -1 : 1;
      values.push(q.x * sign, q.y * sign, q.z * sign, q.w * sign);
    }
    pelvis.position.copy(base);
    rotating.forEach((b, k) => b.quaternion.copy(original[k]));
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(scene);
  const input = document
    .createAccessor()
    .setBuffer(buffer)
    .setType('SCALAR')
    .setArray(Float32Array.from(times));
  const anim = clips.get(gait.source);
  anim.setName(gait.name);
  replaceTrack(anim, pelvis, 'translation', input, hipKeys);
  for (const [bone, keys] of curves) replaceTrack(anim, bone, 'rotation', input, keys);
  console.log(gait.name, 'pelvis drop (cm)', (drop * 100).toFixed(1));
}
const plantedGaits = Object.fromEntries(gaits.map(({ name, plant, stride }) => [name, { plant, stride }]));
gltfScene.setExtras({ ...gltfScene.getExtras(), plantedGaits: { ...existingGaits, ...plantedGaits } });
await io.write(outputFile, document);
