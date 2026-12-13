// Bake ACCAD's walk transitions to the existing survivor skeleton.
// Copy this script to an empty directory with @gltf-transform/core@4.5.1 and three@0.177.0.
// node fit-survivor-transitions.mjs survivor.glb path/to/ACCAD-Male1 output.glb
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three';
import { BVHLoader } from 'three/addons/loaders/BVHLoader.js';

const [inputFile, directory, outputFile] = process.argv.slice(2);
if (!outputFile || inputFile === outputFile) throw new Error('Provide input GLB, BVH directory and a separate output GLB');

const io = new NodeIO();
const document = await io.read(inputFile);
const root = document.getRoot();
const nodes = new Map(root.listNodes().map(node => [node.getName(), node]));
const buffer = root.listBuffers()[0];
const mapping = new Map([
  ['Hips', 'Hips'], ['Spine02', 'ToSpine'], ['Spine01', 'Spine'],
  ['Spine', 'Spine1'], ['neck', 'Neck'], ['Head', 'Head'],
]);
const armSegments = new Map();
for (const side of ['Left', 'Right']) {
  for (const part of ['UpLeg', 'Leg', 'Foot', 'ToeBase', 'Shoulder', 'Arm', 'ForeArm', 'Hand']) mapping.set(side + part, side + part);
  armSegments.set(side + 'Arm', side + 'ForeArm');
  armSegments.set(side + 'ForeArm', side + 'Hand');
}
const sources = [
  { name: 'walkStart', file: 'Male1_B1_StandToWalk.bvh', first: 72, last: 122, rest: 65 },
  { name: 'walkStop', file: 'Male1_B2_WalkToStand.bvh', first: 140, last: 190, rest: 190 },
];
const quat = values => new Quaternion().fromArray(values);
const vec = values => new Vector3().fromArray(values);
const measuredPosition = (object) => object.getWorldPosition(new Vector3());
const measuredRotation = (object) => object.getWorldQuaternion(new Quaternion());
const storedBind = new Map([...mapping.keys()].map(name => {
  const node = nodes.get(name);
  return [node, [node.getRotation(), node.getTranslation()]];
}));
const idle = root.listAnimations().find(clip => clip.getName() === 'idle');
for (const channel of idle.listChannels()) {
  const node = channel.getTargetNode();
  if (!storedBind.has(node)) continue;
  const value = channel.getSampler().getOutput().getElement(0, []);
  if (channel.getTargetPath() === 'rotation') node.setRotation(value);
  if (channel.getTargetPath() === 'translation') node.setTranslation(value);
}
const hips = nodes.get('Hips');
const idleHips = vec(hips.getTranslation());
const parent = hips.getParentNode();
const toHips = quat(parent.getWorldRotation()).invert();
const hipsScale = vec(parent.getWorldScale());

function createAttribute(type, values) {
  return document.createAccessor().setBuffer(buffer).setType(type).setArray(Float32Array.from(values));
}
function addTrack(clip, node, path, times, values) {
  const sampler = document.createAnimationSampler().setInterpolation('LINEAR').setInput(times)
    .setOutput(createAttribute(path === 'rotation' ? 'VEC4' : 'VEC3', values));
  clip.addSampler(sampler);
  clip.addChannel(document.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
}

for (const { name, file, first, last, rest } of sources) {
  if (root.listAnimations().some(animation => animation.getName() === name)) continue;
  const { skeleton, clip } = new BVHLoader().parse(await readFile(join(directory, file), 'utf8'));
  const sourceRoot = skeleton.bones[0], mixer = new AnimationMixer(sourceRoot);
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
  action.paused = true;
  const source = new Map(skeleton.bones.map(bone => [bone.name, bone]));
  function sample(frame) {
    action.time = frame / 30;
    mixer.update(0);
    sourceRoot.updateMatrixWorld(true);
  }
  sample(rest);
  const side = measuredPosition(source.get('LeftUpLeg')).sub(measuredPosition(source.get('RightUpLeg')));
  const alignment = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.atan2(side.z, side.x));
  const restingPosition = sourceRoot.position.clone();
  const registration = new Map();
  for (const [targetName, sourceName] of mapping) {
    const node = nodes.get(targetName), origin = source.get(sourceName);
    const targetRotation = quat(node.getWorldRotation());
    const childName = armSegments.get(targetName);
    if (childName) {
      // The captured arm direction sets the reach while the original twist
      // keeps the palms, sleeves and grip orientation registered to the model.
      const sourceDirection = measuredPosition(source.get(childName)).sub(measuredPosition(origin)).applyQuaternion(alignment).normalize();
      const targetDirection = vec(nodes.get(childName).getWorldTranslation()).sub(vec(node.getWorldTranslation())).normalize();
      targetRotation.premultiply(new Quaternion().setFromUnitVectors(targetDirection, sourceDirection));
    }
    const offset = measuredRotation(origin).premultiply(alignment).invert().multiply(targetRotation);
    registration.set(node, { origin, offset, keys: [] });
  }

  sample(first);
  const start = sourceRoot.position.clone();
  sample(last);
  const travel = sourceRoot.position.clone().sub(start).applyQuaternion(alignment).setY(0).normalize();
  const clock = [], translation = [];
  for (let frame = first; frame <= last; frame++) {
    sample(frame);
    clock.push((frame - first) / 30);
    const world = new Map([...registration].map(([node, { origin, offset }]) =>
      [node, measuredRotation(origin).premultiply(alignment).multiply(offset)]));
    for (const [node, { keys }] of registration) {
      const parent = node.getParentNode();
      const local = (world.get(parent) ?? quat(parent.getWorldRotation())).clone().invert().multiply(world.get(node)).normalize();
      if (keys.length && local.dot(new Quaternion().fromArray(keys, keys.length - 4)) < 0) local.set(-local.x, -local.y, -local.z, -local.w);
      keys.push(...local.toArray());
    }
    // Leave travel along the path to the collision capsule. Preserve the
    // side-to-side pelvis transfer and vertical sway from the captured take.
    const delta = sourceRoot.position.clone().sub(restingPosition).applyQuaternion(alignment).multiplyScalar(.01);
    delta.addScaledVector(travel, -delta.dot(travel));
    delta.clamp(new Vector3(-.065, -.07, -.065), new Vector3(.065, .07, .065));
    translation.push(...delta.applyQuaternion(toHips).divide(hipsScale).add(idleHips).toArray());
  }
  const actionName = document.createAnimation(name).setExtras({
    attribution: 'Open Motion Project by ACCAD / The Ohio State University',
    license: 'CC BY 3.0', source: file, frames: [first, last],
  });
  const times = createAttribute('SCALAR', clock);
  for (const [node, { keys }] of registration) addTrack(actionName, node, 'rotation', times, keys);
  addTrack(actionName, hips, 'translation', times, translation);
}
for (const [node, [rotation, translation]] of storedBind) node.setRotation(rotation).setTranslation(translation);

function mirrorStop() {
  if (root.listAnimations().some(animation => animation.getName() === 'walkStopOther')) return;
  const stop = root.listAnimations().find(animation => animation.getName() === 'walkStop');
  const opposite = document.createAnimation('walkStopOther').setExtras({ ...stop.getExtras(), mirrored: true });
  const channels = stop.listChannels();
  const clock = channels[0].getSampler().getInput();
  const turns = new Map(channels.filter(channel => channel.getTargetPath() === 'rotation')
    .map(channel => [channel.getTargetNode(), channel.getSampler().getOutput()]));
  const bind = new Map([...nodes.values()].map(node => [node, quat(node.getWorldRotation())]));
  const curves = new Map([...turns.keys()].map(node => [node, []]));
  const otherSide = name => name.replace(/^(Left|Right)/, side => side === 'Left' ? 'Right' : 'Left');
  for (let frame = 0; frame < clock.getCount(); frame++) {
    const original = new Map(), mirrored = new Map();
    function originalWorld(node) {
      if (!original.has(node)) {
        const rotation = quat(turns.get(node)?.getElement(frame, []) ?? node.getRotation());
        const parent = node.getParentNode();
        if (parent) rotation.premultiply(originalWorld(parent));
        original.set(node, rotation);
      }
      return original.get(node);
    }
    function mirroredWorld(node) {
      if (!turns.has(node)) return bind.get(node);
      if (!mirrored.has(node)) {
        const partner = nodes.get(otherSide(node.getName()));
        const delta = originalWorld(partner).clone().multiply(bind.get(partner).clone().invert());
        // Reflect the world-space motion, then apply it to the opposite bone's own bind axes.
        delta.set(delta.x, -delta.y, -delta.z, delta.w);
        mirrored.set(node, delta.multiply(bind.get(node)));
      }
      return mirrored.get(node);
    }
    for (const [node, keys] of curves) {
      const local = mirroredWorld(node.getParentNode()).clone().invert().multiply(mirroredWorld(node)).normalize();
      if (keys.length && local.dot(new Quaternion().fromArray(keys, keys.length - 4)) < 0) local.set(-local.x, -local.y, -local.z, -local.w);
      keys.push(...local.toArray());
    }
  }
  const translation = channels.find(channel => channel.getTargetPath() === 'translation').getSampler().getOutput();
  const bindPosition = vec(hips.getTranslation()), toWorld = bind.get(hips.getParentNode());
  const toLocal = toWorld.clone().invert();
  const positions = [];
  for (let frame = 0; frame < clock.getCount(); frame++) {
    const delta = vec(translation.getElement(frame, [])).sub(bindPosition).applyQuaternion(toWorld);
    delta.x = -delta.x;
    positions.push(...delta.applyQuaternion(toLocal).add(bindPosition).toArray());
  }
  addTrack(opposite, hips, 'translation', clock, positions);
  for (const [node, keys] of curves) addTrack(opposite, node, 'rotation', clock, keys);
}

mirrorStop();
await io.write(outputFile, document);
