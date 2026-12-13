// Bake the zombie's ground contacts. Install @gltf-transform/core@4.5.1 and the
// project's Three.js version beside a copy, then pass the source and output GLBs.
import { readFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { AnimationMixer, Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const [inputFile, outputFile] = process.argv.slice(2);
if (!inputFile || !outputFile || inputFile === outputFile) {
  throw new Error('Provide input and separate output GLB paths');
}
const io = new NodeIO();
const document = await io.read(inputFile);
const root = document.getRoot();
const gltfScene = root.listScenes()[0];
const loader = new GLTFLoader().register(parser => ({
  name: 'geometry-only',
  beforeRoot() {
    for (const mesh of parser.json.meshes) {
      for (const primitive of mesh.primitives) delete primitive.material;
    }
  }
}));
const { scene, animations } = await loader.parseAsync(Uint8Array.from(await readFile(inputFile)).buffer, '');
scene.updateMatrixWorld(true);
const skin = scene.getObjectByName('Zombie');
const pelvis = scene.getObjectByName('Hips');
const skeleton = skin.skeleton;
const samples = 96;
const cycle = phase => MathUtils.euclideanModulo(phase, 1);
const position = bone => bone.getWorldPosition(new Vector3());
const rotation = bone => bone.getWorldQuaternion(new Quaternion());
const setRotation = (bone, quaternion) => {
  bone.quaternion.copy(rotation(bone.parent).invert().multiply(quaternion)).normalize();
  bone.updateWorldMatrix(false, true);
};
const gaits = {
  shamble: {
    stride: 1.62, left: [0.98, 1.55], right: [0.47, 1.02],
    lift: [0.093, 0.15], stepOut: [0.022, 0.054], rise: 0.022, drop: 0.047, sway: 0.045
  },
  stagger: {
    stride: 1.28, left: [0.01, 0.58], right: [0.45, 1.025],
    lift: [0.175, 0.103], stepOut: [0.072, 0.039], rise: 0.027, drop: 0.026, sway: 0.047
  },
  chase: {
    stride: 1.72, left: [0.105, 0.475], right: [0.605, 0.97],
    lift: [0.245, 0.213], stepOut: [0.04, 0.063], rise: 0.034, drop: 0.007, sway: 0.036
  }
};
const skinIndices = skin.geometry.getAttribute('skinIndex');
const skinWeights = skin.geometry.getAttribute('skinWeight');
const legs = ['Left', 'Right'].map((side, index) => {
  const [hip, knee, ankle] = ['UpperLeg', 'LowerLeg', 'Foot'].map(name => scene.getObjectByName(side + name));
  const skinIndex = skeleton.bones.indexOf(ankle);
  const sole = [];
  for (let vertex = 0; vertex < skinIndices.count; vertex++) {
    for (let channel = 0; channel < 4; channel++) {
      if (skinIndices.getComponent(vertex, channel) === skinIndex && skinWeights.getComponent(vertex, channel) > 0.62) {
        sole.push(vertex);
        break;
      }
    }
  }
  if (!sole.length) throw new Error(`Missing ${side} zombie boot geometry`);
  return { hip, knee, ankle, sole, index, side: side.toLowerCase(), feetOut: index ? -1 : 1,
    thigh: position(hip).distanceTo(position(knee)), calf: position(knee).distanceTo(position(ankle)) };
});
function surface(leg) {
  return leg.sole.map(index => skin.getVertexPosition(index, new Vector3()).applyMatrix4(skin.matrixWorld));
}
function bottom(leg) {
  return Math.min(...surface(leg).map(point => point.y));
}
function sampler(name) {
  const clip = animations.find(animation => animation.name === name);
  if (!clip) throw new Error(`Missing zombie clip ${name}`);
  const mixer = new AnimationMixer(scene);
  const action = mixer.clipAction(clip).play();
  action.paused = true;
  return {
    sample(phase, repeat = true) {
      action.time = clip.duration * (repeat ? cycle(phase) : Math.min(phase, 1 - 1e-8));
      mixer.update(0);
      scene.updateMatrixWorld(true);
    },
    close() {
      mixer.stopAllAction();
      mixer.uncacheRoot(scene);
    },
    clip
  };
}
const reference = sampler('walk');
const neutral = legs.map((leg, index) => {
  reference.sample(index === 0 ? 0.29 : 0.78);
  const ankle = position(leg.ankle);
  const orientation = rotation(leg.ankle);
  const boot = surface(leg);
  const height = Math.min(...boot.map(point => point.y));
  const sole = boot.filter(point => point.y < height + 0.02);
  const rear = Math.min(...sole.map(point => point.z));
  const front = Math.max(...sole.map(point => point.z));
  const localHeel = new Vector3(ankle.x, height, rear).sub(ankle).applyQuaternion(orientation.clone().invert());
  const localToe = new Vector3(ankle.x, height, front).sub(ankle).applyQuaternion(orientation.clone().invert());
  return {
    orientation, localHeel, localToe,
    ankleHeight: ankle.y - height,
    referenceX: ankle.x + leg.feetOut * 0.014,
    referenceZ: index === 0 ? -0.027 : -0.013
  };
});
legs.forEach((leg, index) => Object.assign(leg, neutral[index]));
const legBones = legs.flatMap(leg => [leg.hip, leg.knee, leg.ankle]);
// Transfer the natural joint twists from the zombie's original walk. The planted
// targets below replace its joint directions and prevent the bent bind pose from
// accumulating the flexion of a second skeleton.
const native = Array.from({ length: samples }, (_, frame) => {
  reference.sample(frame / samples);
  return legBones.map(bone => bone.quaternion.clone());
});
reference.close();
function nativeRotation(phase, index) {
  const frame = cycle(phase) * samples;
  const previous = Math.floor(frame);
  return native[previous][index].clone().slerp(native[(previous + 1) % samples][index], frame - previous);
}

function aim(bone, child, target) {
  const pivot = position(bone);
  const direction = position(child).sub(pivot).normalize();
  const difference = new Quaternion().setFromUnitVectors(direction, target.clone().sub(pivot).normalize());
  setRotation(bone, difference.multiply(rotation(bone)));
}
function solve(leg, target, soleRotation) {
  const hip = position(leg.hip);
  const axis = target.clone().sub(hip);
  const distance = MathUtils.clamp(axis.length(), Math.abs(leg.thigh - leg.calf) + 0.001, leg.thigh + leg.calf - 0.002);
  axis.normalize();
  const bend = new Vector3(leg.feetOut * 0.1, 0, 1);
  bend.addScaledVector(axis, -bend.dot(axis)).normalize();
  const along = (leg.thigh ** 2 - leg.calf ** 2 + distance ** 2) / (2 * distance);
  const knee = hip.clone().addScaledVector(axis, along)
    .addScaledVector(bend, Math.sqrt(Math.max(0, leg.thigh ** 2 - along ** 2)));
  aim(leg.hip, leg.knee, knee);
  aim(leg.knee, leg.ankle, target);
  setRotation(leg.ankle, soleRotation);
}
function footTarget(leg, gait, phase) {
  const [start, end] = gait[leg.side];
  const stance = end - start;
  const progress = cycle(phase - start);
  const swing = Math.max(0, (progress - stance) / (1 - stance));
  const lead = (gait.stride * stance) / 2;
  const elevation = Math.sin(Math.PI * swing) ** 1.35;
  let offset = lead - gait.stride * progress;
  if (swing > 0) {
    // Both endpoints match the backward support velocity. The return arc leaves
    // the ground before accelerating forward and decelerates before touchdown.
    const t = swing;
    const ease = t * t * (3 - 2 * t);
    const tangent = t * (1 - t) * (1 - 2 * t);
    offset = MathUtils.lerp(-lead, lead, ease) - gait.stride * (1 - stance) * tangent;
  }
  const stanceProgress = progress / stance;
  const heel = 1 - MathUtils.smoothstep(stanceProgress, 0, 0.16);
  const toe = MathUtils.smoothstep(stanceProgress, 0.79, 1);
  const pitch = swing > 0
    ? MathUtils.lerp(0.27, -0.10, MathUtils.smoothstep(swing, 0, 0.81)) + elevation * 0.15
    : toe * 0.27 - heel * 0.10;
  const lean = leg.feetOut * elevation * 0.06;
  const quaternion = new Quaternion().setFromEuler(new Euler(pitch, 0, lean)).multiply(leg.orientation);
  const pivot = pitch > 0 ? leg.localToe : leg.localHeel;
  const rock = pivot.clone().applyQuaternion(leg.orientation).sub(pivot.clone().applyQuaternion(quaternion));
  const target = new Vector3(leg.referenceX + leg.feetOut * gait.stepOut[leg.index] * elevation,
    leg.ankleHeight + 0.004 + gait.lift[leg.index] * elevation, offset + leg.referenceZ).add(rock);
  return { target, quaternion, clearance: 0.004 + gait.lift[leg.index] * elevation };
}
const nodes = new Map(root.listNodes().map(node => [node.getName(), node]));
const clips = new Map(root.listAnimations().map(animation => [animation.getName(), animation]));
const buffer = root.listBuffers()[0];
function replaceTrack(animation, bone, path, input, values) {
  const channel = animation.listChannels().find(c => c.getTargetNode() === nodes.get(bone.name) && c.getTargetPath() === path);
  if (!channel) throw new Error(`Missing channel ${bone.name}.${path}`);
  const old = channel.getSampler();
  const output = document.createAccessor().setBuffer(buffer).setType(path === 'rotation' ? 'VEC4' : 'VEC3')
    .setArray(Float32Array.from(values));
  const replacement = document.createAnimationSampler().setInterpolation('LINEAR').setInput(input).setOutput(output);
  animation.addSampler(replacement);
  channel.setSampler(replacement);
  if (animation.listChannels().every(c => c.getSampler() !== old)) {
    const accessors = [old.getInput(), old.getOutput()];
    old.dispose();
    for (const accessor of accessors) if (accessor.listParents().every(parent => parent === root)) accessor.dispose();
  }
}
const saveRotation = (bone, values) => {
  const q = bone.quaternion;
  const sign = values.length && new Quaternion().fromArray(values, values.length - 4).dot(q) < 0 ? -1 : 1;
  values.push(q.x * sign, q.y * sign, q.z * sign, q.w * sign);
};
function closeUpperBodyLoop(clip) {
  const corrections = new Map();
  for (const track of clip.tracks) {
    const bone = scene.getObjectByName(track.name.replace(/\.quaternion$/, ''));
    if (!bone || bone === pelvis || legBones.includes(bone) || track.getValueSize() !== 4) continue;
    const first = new Quaternion().fromArray(track.values).normalize();
    const last = new Quaternion().fromArray(track.values, track.values.length - 4).normalize();
    if (first.angleTo(last) < 0.001) continue;
    const seam = first.clone().slerp(last, 0.5);
    corrections.set(bone, {
      first: first.invert().multiply(seam),
      last: last.invert().multiply(seam)
    });
  }
  return corrections;
}
const postureBones = ['Spine', 'Chest', 'Neck'].map(name => scene.getObjectByName(name));
const postureDegrees = {
  shamble: [-10, -9, -7],
  stagger: [-9, -8, -5],
  chase: [-9, -6, -3]
};
const modelRight = new Vector3(1, 0, 0);
for (const [name, gait] of Object.entries(gaits)) {
  const source = sampler(name);
  const seam = closeUpperBodyLoop(source.clip);
  const posture = postureDegrees[name];
  const curves = new Map([...legBones, pelvis, ...seam.keys(), ...postureBones].map(bone => [bone, []]));
  const hipKeys = [];
  const times = [];
  const errors = [0, 0];
  let drop = 0;
  for (let frame = 0; frame <= samples; frame++) {
    const phase = cycle(frame / samples);
    source.sample(phase);
    const original = [...curves.keys()].map(bone => bone.quaternion.clone());
    const originalPosition = pelvis.position.clone();
    for (const [bone, { first, last }] of seam) {
      const departing = phase < 0.5;
      const distance = departing ? phase : 1 - phase;
      const weight = 1 - MathUtils.smoothstep(distance, 0, 0.075);
      bone.quaternion.multiply(new Quaternion().slerp(departing ? first : last, weight));
    }
    const pelvisRotation = rotation(pelvis);
    const euler = new Euler().setFromQuaternion(pelvisRotation);
    const beat = (phase - (gait.left[0] + gait.left[1]) / 2) * Math.PI * 2;
    // Moderate lateral roll at the hips and keep the motion of the original chest,
    // shoulders, wrists and head. A shallow two-beat rise transfers body weight.
    euler.z *= 0.60;
    setRotation(pelvis, new Quaternion().setFromEuler(euler));
    const worldPose = position(pelvis);
    const body = new Vector3(MathUtils.clamp(worldPose.x, -0.075, 0.005) * 0.44 - 0.025 + gait.sway * Math.cos(beat),
      0.825 - gait.drop + gait.rise * 0.5 * (1 - Math.cos(2 * beat)) + (worldPose.y - 0.86) * 0.16,
      MathUtils.clamp(worldPose.z, -0.055, 0.055) * 0.54);
    pelvis.position.copy(pelvis.parent.worldToLocal(body.clone()));
    const poses = legs.map(leg => footTarget(leg, gait, phase));
    legBones.forEach((bone, index) => bone.quaternion.copy(nativeRotation(phase - gait.left[0], index)));
    scene.updateMatrixWorld(true);
    for (const [index, bone] of postureBones.entries()) {
      const correction = new Quaternion().setFromAxisAngle(modelRight, MathUtils.degToRad(posture[index]));
      setRotation(bone, correction.multiply(rotation(bone)));
    }
    for (const [index, leg] of legs.entries()) {
      const { target } = poses[index];
      const hip = position(leg.hip);
      const reach = leg.thigh + leg.calf - 0.006;
      const height = Math.sqrt(Math.max(0, reach ** 2 - (hip.x - target.x) ** 2 - (hip.z - target.z) ** 2));
      body.y -= Math.max(0, hip.y - target.y - height);
      pelvis.position.copy(pelvis.parent.worldToLocal(body.clone()));
      scene.updateMatrixWorld(true);
    }
    for (const [index, leg] of legs.entries()) {
      const { target, quaternion, clearance } = poses[index];
      solve(leg, target, quaternion);
      for (let attempt = 0; attempt < 2; attempt++) {
        const difference = clearance - bottom(leg);
        target.y += difference;
        solve(leg, target, quaternion);
      }
      errors[index] = Math.max(errors[index], Math.abs(clearance - bottom(leg)));
    }
    drop = Math.max(drop, worldPose.y - body.y);
    hipKeys.push(...pelvis.position.toArray());
    times.push(source.clip.duration * frame / samples);
    for (const [bone, values] of curves) saveRotation(bone, values);
    Array.from(curves.keys()).forEach((bone, index) => bone.quaternion.copy(original[index]));
    pelvis.position.copy(originalPosition);
  }
  source.close();
  const input = document.createAccessor().setBuffer(buffer).setType('SCALAR').setArray(Float32Array.from(times));
  const animation = clips.get(name);
  replaceTrack(animation, pelvis, 'translation', input, hipKeys);
  for (const [bone, values] of curves) replaceTrack(animation, bone, 'rotation', input, values);
  console.log(name, 'maximum sole error (mm)', errors.map(error => (error * 1000).toFixed(1)).join('/'),
    'maximum hip correction (cm)', (drop * 100).toFixed(1));
}

// Brace on the leading foot while the chest lifts for the alert. The other
// foot takes a short weight-shift step without displacing the actor.
{
  const source = sampler('notice');
  const curves = new Map([...legBones, ...postureBones].map(bone => [bone, []]));
  const hipKeys = [];
  const times = [];
  for (let frame = 0; frame <= samples; frame++) {
    const phase = frame / samples;
    source.sample(phase, false);
    const original = [...curves.keys()].map(bone => bone.quaternion.clone());
    const originalPosition = pelvis.position.clone();
    const response = MathUtils.smoothstep(phase, 0.06, 0.31) *
      (1 - MathUtils.smoothstep(phase, 0.59, 0.95));
    const shift = MathUtils.smoothstep(phase, 0.13, 0.36) *
      (1 - MathUtils.smoothstep(phase, 0.48, 0.7));
    const body = position(pelvis);
    body.x = -0.02 + body.x * 0.42 + shift * 0.036;
    body.y = 0.77 + response * 0.056 + (body.y - 0.83) * 0.35;
    body.z = body.z * 0.35 + shift * 0.049;
    pelvis.position.copy(pelvis.parent.worldToLocal(body));
    legBones.forEach((bone, index) => bone.quaternion.copy(nativeRotation(0.26, index)));
    scene.updateMatrixWorld(true);
    for (const [index, bone] of postureBones.entries()) {
      const correction = new Quaternion().setFromAxisAngle(modelRight,
        MathUtils.degToRad(-3 - response * [9, 7, 5][index]));
      setRotation(bone, correction.multiply(rotation(bone)));
    }
    for (const [index, leg] of legs.entries()) {
      const rear = index === 1;
      const clearance = 0.004 + (rear ? shift * 0.038 : 0);
      const target = new Vector3(
        leg.referenceX - (rear ? shift * 0.029 : 0),
        leg.ankleHeight + clearance,
        rear ? -0.23 + shift * 0.049 : 0.23
      );
      const orientation = new Quaternion().setFromAxisAngle(modelRight, rear ? shift * 0.11 : 0)
        .multiply(leg.orientation);
      solve(leg, target, orientation);
      for (let attempt = 0; attempt < 2; attempt++) {
        target.y += clearance - bottom(leg);
        solve(leg, target, orientation);
      }
    }
    hipKeys.push(...pelvis.position.toArray());
    times.push(source.clip.duration * phase);
    for (const [bone, values] of curves) saveRotation(bone, values);
    Array.from(curves.keys()).forEach((bone, index) => bone.quaternion.copy(original[index]));
    pelvis.position.copy(originalPosition);
  }
  source.close();
  const input = document.createAccessor().setBuffer(buffer).setType('SCALAR').setArray(Float32Array.from(times));
  const animation = clips.get('notice');
  replaceTrack(animation, pelvis, 'translation', input, hipKeys);
  for (const [bone, values] of curves) replaceTrack(animation, bone, 'rotation', input, values);
}
const zombieGaits = Object.fromEntries(Object.entries(gaits).map(([name, { stride, left, right }]) => [name, { stride, left, right }]));
gltfScene.setExtras({ ...gltfScene.getExtras(), zombieGaits });
await io.write(outputFile, document);
