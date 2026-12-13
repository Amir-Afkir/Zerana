// Transfer the ACCAD B3 walk to the survivor and close its loop. Use the same
// offline dependencies as fit-survivor-gaits.mjs.
// node fit-survivor-walk.mjs survivor.glb path/to/ACCAD-Male1 output.glb
// Then run fit-survivor-gaits.mjs on the output with the optional walk argument.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { AnimationMixer, LoopOnce, MathUtils, Quaternion, Vector3 } from 'three';
import { BVHLoader } from 'three/addons/loaders/BVHLoader.js';

const [inputFile, directory, outputFile] = process.argv.slice(2);
if (!outputFile || inputFile === outputFile) throw new Error('Provide input GLB, BVH directory and a separate output GLB');
const walk = { name: 'walk', file: 'Male1_B3_Walk.bvh', first: 48, last: 82, stance: .61, overlap: 4 };
const io = new NodeIO();
const doc = await io.read(inputFile), root = doc.getRoot(), scene = root.listScenes()[0];
const previousGaits = scene.getExtras().plantedGaits;
if (!previousGaits?.walk) throw new Error('Expected the current survivor with plantar gait metadata');
const joints = new Map(root.listNodes().map(node => [node.getName(), node]));
const mapping = new Map([
  ['Hips', 'Hips'], ['Spine02', 'ToSpine'], ['Spine01', 'Spine'],
  ['Spine', 'Spine1'], ['neck', 'Neck'], ['Head', 'Head'],
]);
const segmentEnds = new Map();
for (const side of ['Left', 'Right']) {
  for (const part of ['UpLeg', 'Leg', 'Foot', 'ToeBase', 'Shoulder', 'Arm', 'ForeArm', 'Hand']) mapping.set(side + part, side + part);
  for (const [part, end] of Object.entries({ Arm: 'ForeArm', ForeArm: 'Hand', UpLeg: 'Leg', Leg: 'Foot', Foot: 'ToeBase' })) {
    segmentEnds.set(side + part, side + end);
  }
}
const vec = a => new Vector3().fromArray(a);
const quat = a => new Quaternion().fromArray(a);
const up = new Vector3(0, 1, 0);
const p = node => node.getWorldPosition(new Vector3());
const q = node => node.getWorldQuaternion(new Quaternion());
const storedBind = new Map([...mapping.keys()].map(name => {
  const node = joints.get(name);
  return [node, [node.getRotation(), node.getTranslation()]];
}));

function motion(file) {
  const { skeleton, clip } = new BVHLoader().parse(file);
  const hips = skeleton.bones[0], mixer = new AnimationMixer(hips);
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
  action.paused = true;
  return { hips, joints: new Map(skeleton.bones.map(bone => [bone.name, bone])), sample(frame) {
    action.time = frame / 30;
    mixer.update(0);
    hips.updateMatrixWorld(true);
  }};
}

const idle = root.listAnimations().find(clip => clip.getName() === 'idle');
for (const channel of idle.listChannels()) {
  const node = channel.getTargetNode();
  if (!storedBind.has(node)) continue;
  const value = channel.getSampler().getOutput().getElement(0, []);
  if (channel.getTargetPath() === 'rotation') node.setRotation(value);
  if (channel.getTargetPath() === 'translation') node.setTranslation(value);
}
const hips = joints.get('Hips'), idleHips = vec(hips.getTranslation());
const parent = hips.getParentNode(), hipsScale = vec(parent.getWorldScale()), toParent = quat(parent.getWorldRotation()).invert();
const standing = motion(await readFile(join(directory, 'Male1_B1_StandToWalk.bvh'), 'utf8'));
standing.sample(65);
const side = p(standing.joints.get('LeftUpLeg')).sub(p(standing.joints.get('RightUpLeg')));
const standYaw = new Quaternion().setFromAxisAngle(up, Math.atan2(side.z, side.x));
const sourceLegLength = ['LeftUpLeg', 'LeftLeg', 'LeftFoot'].map(n => p(standing.joints.get(n)));
const modelLegLength = ['LeftUpLeg', 'LeftLeg', 'LeftFoot'].map(n => vec(joints.get(n).getWorldTranslation()));
const length = ([hip, knee, ankle]) => hip.distanceTo(knee) + knee.distanceTo(ankle);
const modelScale = length(modelLegLength) / length(sourceLegLength);
const registration = new Map();
for (const [targetName, sourceName] of mapping) {
  const node = joints.get(targetName), reference = standing.joints.get(sourceName);
  const targetRotation = quat(node.getWorldRotation());
  const childName = segmentEnds.get(targetName);
  if (childName) {
    const sourceDirection = p(standing.joints.get(childName)).sub(p(reference)).applyQuaternion(standYaw).normalize();
    const targetDirection = vec(joints.get(childName).getWorldTranslation()).sub(vec(node.getWorldTranslation())).normalize();
    targetRotation.premultiply(new Quaternion().setFromUnitVectors(targetDirection, sourceDirection));
  }
  registration.set(node, { sourceName, offset: q(reference).premultiply(standYaw).invert().multiply(targetRotation) });
}
const buffer = root.listBuffers()[0];
function createAttribute(type, values) {
  return doc.createAccessor().setBuffer(buffer).setType(type).setArray(Float32Array.from(values));
}
function addTrack(clip, node, path, times, values) {
  const sampler = doc.createAnimationSampler().setInterpolation('LINEAR').setInput(times)
    .setOutput(createAttribute(path === 'rotation' ? 'VEC4' : 'VEC3', values));
  clip.addSampler(sampler);
  clip.addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
}

const plantedGaits = {...previousGaits};
async function transferWalk({ name, file, first, last, stance, overlap }) {
  const data = motion(await readFile(join(directory, file), 'utf8'));
  data.sample(first);
  const start = data.hips.position.clone();
  data.sample(last);
  const advance = data.hips.position.clone().sub(start);
  const heading = advance.clone().setY(0);
  const alignment = new Quaternion().setFromAxisAngle(up, -Math.atan2(heading.x, heading.z));
  const period = last - first;
  const stride = heading.length() * modelScale;
  const tracks = new Map([...registration.keys()].map(node => [node, []]));
  const translations = [], time = [];
  let meanHeight = 0;
  for (let frame = first; frame < last; frame++) {
    data.sample(frame);
    meanHeight += data.hips.position.y - start.y - advance.y * (frame - first) / period;
  }
  meanHeight /= period;
  function captured(frame) {
    data.sample(frame);
    const rotations = new Map([...registration].map(([node, {sourceName, offset}]) => [
      node, q(data.joints.get(sourceName)).premultiply(alignment).multiply(offset).normalize()
    ]));
    const shift = data.hips.position.clone().sub(start).addScaledVector(advance, -(frame - first) / period);
    shift.y -= meanHeight;
    shift.applyQuaternion(alignment).multiplyScalar(modelScale);
    return { rotations, shift };
  }
  for (let step = 0; step <= period; step++) {
    const frame = step === period ? first : first + step;
    time.push(step / 30);
    const { rotations, shift } = captured(frame);
    // Compare the two samples at the same gait phase across the cut. The
    // short overlap avoids a visible jump without smoothing the whole stride.
    const distanceFromCut = Math.min(step, period - step);
    const blend = .5 * (1 - MathUtils.smoothstep(distanceFromCut, 0, overlap));
    if (blend) {
      const aroundCut = captured(frame + (frame < first + overlap ? period : -period));
      for (const [node, rotation] of rotations) rotation.slerp(aroundCut.rotations.get(node), blend);
      shift.lerp(aroundCut.shift, blend);
    }
    for (const [node, keys] of tracks) {
      const parent = node.getParentNode();
      const rotation = (rotations.get(parent) ?? quat(parent.getWorldRotation())).clone()
        .invert().multiply(rotations.get(node)).normalize();
      if (keys.length && rotation.dot(quat(keys.slice(-4))) < 0) rotation.set(-rotation.x,-rotation.y,-rotation.z,-rotation.w);
      keys.push(...rotation.toArray());
    }
    translations.push(...shift.applyQuaternion(toParent).divide(hipsScale).add(idleHips).toArray());
  }
  const action = root.listAnimations().find(animation => animation.getName() === name) ?? doc.createAnimation(name);
  const samplers = action.listSamplers();
  const oldKeys = new Set(samplers.flatMap(sampler => [sampler.getInput(), sampler.getOutput()]));
  for (const channel of action.listChannels()) channel.dispose();
  for (const sampler of samplers) sampler.dispose();
  for (const key of oldKeys) if (key.listParents().every(parent => parent === root)) key.dispose();
  action.setExtras({ attribution:'Open Motion Project by ACCAD / The Ohio State University', license:'CC BY 3.0', source:file, frames:[first,last] });
  const times = createAttribute('SCALAR', time);
  for (const [node, keys] of tracks) addTrack(action,node,'rotation',times,keys);
  addTrack(action,hips,'translation',times,translations);
  plantedGaits[name] = { stride, plant: 0, stance };
  console.log(name, 'stride', stride.toFixed(3), 'period', (period / 30).toFixed(3), 'recorded m/s', (stride * 30/period).toFixed(2));
}
await transferWalk(walk);
for (const [node, [rotation, translation]] of storedBind) node.setRotation(rotation).setTranslation(translation);
scene.setExtras({...scene.getExtras(),plantedGaits});
await io.write(outputFile,doc);
