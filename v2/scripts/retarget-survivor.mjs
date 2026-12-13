// Asset tool, executed outside the game. Install these packages in an empty directory
// next to a copy of this script: npm i @gltf-transform/{core,extensions,functions}@4.5.1 meshoptimizer@1.3.0 three@0.177.0
// node retarget-survivor.mjs input-survivor.glb mesh2motion-clips/ output-survivor.glb
// Source filenames refer to the Mesh2Motion revision recorded in assets/characters/SOURCES.md.
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, resample } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import { Quaternion, Vector3 } from 'three';

const [inputFile, motionsDirectory, outputFile] = process.argv.slice(2);
if (!outputFile || inputFile === outputFile) throw new Error('Supply an input GLB, source clips directory, and separate output GLB.');
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const document = await io.read(inputFile);
const root = document.getRoot();
const nodes = new Map(root.listNodes().map(node => [node.getName(), node]));
const clips = {
  idle: 'idle-a', left: 'strafe-left', right: 'strafe-right', back: 'walk-backwards',
  jump: 'jump-start', fall: 'jump-air', land: 'jump-land', punch: 'punch-cross', swing: 'sword-regular-a',
};
const joints = {
  Hips: 'pelvis', Spine02: 'spine_01', Spine01: 'spine_02', Spine: 'spine_03', neck: 'neck_01', Head: 'head',
};
const armChildren = new Map();
for (const [side, suffix] of [['Left', 'l'], ['Right', 'r']]) {
  const limb = { Shoulder: 'clavicle', Arm: 'upperarm', ForeArm: 'lowerarm', Hand: 'hand',
    UpLeg: 'thigh', Leg: 'calf', Foot: 'foot', ToeBase: 'ball' };
  for (const [target, source] of Object.entries(limb)) joints[side + target] = source + '_' + suffix;
  armChildren.set(side + 'Arm', side + 'ForeArm');
  armChildren.set(side + 'ForeArm', side + 'Hand');
  armChildren.set(side + 'Hand', null);
}

function rotationCurves(clip) {
  const result = new Map();
  for (const channel of clip.listChannels().filter(channel => channel.getTargetPath() === 'rotation')) {
    const sampler = channel.getSampler(), output = sampler.getOutput();
    // getElement decodes normalized int16 rotations before interpolation, including meshopt clips.
    const keys = Array.from({ length: output.getCount() }, (_, i) =>
      new Quaternion().fromArray(output.getElement(i, [])).normalize());
    result.set(channel.getTargetNode(), { times: sampler.getInput().getArray(), keys });
  }
  return result;
}

function localRotation(curves, node, time) {
  const curve = curves.get(node);
  if (!curve) return new Quaternion().fromArray(node.getRotation());
  const { times, keys } = curve;
  const next = times.findIndex(t => t > time);
  if (next === -1) return keys.at(-1).clone();
  if (next === 0) return keys[0].clone();
  const i = next - 1;
  return keys[i].clone().slerp(keys[next], (time - times[i]) / (times[next] - times[i]));
}

function worldRotations(curves, time) {
  const cache = new Map();
  function get(node) {
    if (!cache.has(node)) {
      const rotation = localRotation(curves, node, time);
      if (node.getParentNode()) rotation.premultiply(get(node.getParentNode()));
      cache.set(node, rotation.normalize());
    }
    return cache.get(node);
  }
  return get;
}

function bindDirection(node, child) {
  if (!child) return new Vector3(0, 1, 0).applyQuaternion(new Quaternion().fromArray(node.getWorldRotation()));
  return new Vector3().fromArray(child.getWorldTranslation()).sub(new Vector3().fromArray(node.getWorldTranslation())).normalize();
}

const walk = root.listAnimations().find(clip => clip.getName() === 'walk');
const walkCurves = rotationCurves(walk);
const walkDuration = Math.max(...walk.listSamplers().map(sampler => sampler.getInput().getMax([])[0]));
const buffer = root.listBuffers()[0];
for (const [name, filename] of Object.entries(clips)) {
  const destination = root.listAnimations().find(clip => clip.getName() === name);
  const source = (await io.read(join(motionsDirectory, filename + '.glb'))).getRoot();
  const clip = source.listAnimations()[0], curves = rotationCurves(clip);
  const sourceNodes = new Map(source.listNodes().map(node => [node.getName(), node]));
  const offsets = new Map();
  for (const [targetName, sourceName] of Object.entries(joints)) {
    const target = nodes.get(targetName), origin = sourceNodes.get(sourceName);
    const rest = new Quaternion().fromArray(target.getWorldRotation());
    // Align the target A-pose segment with the source T-pose before applying the motion.
    if (armChildren.has(targetName)) {
      const child = armChildren.get(targetName);
      rest.premultiply(new Quaternion().setFromUnitVectors(
        bindDirection(target, nodes.get(child)), bindDirection(origin, sourceNodes.get(joints[child]))));
    }
    const offset = new Quaternion().fromArray(origin.getWorldRotation()).invert().multiply(rest);
    offsets.set(target, { origin, offset, keys: [] });
  }

  const clock = [...new Set(clip.listSamplers().flatMap(s => [...s.getInput().getArray()]))].sort((a, b) => a - b);
  for (const time of clock) {
    const sourceWorld = worldRotations(curves, time);
    const rotations = new Map([...offsets].map(([node, { origin, offset }]) =>
      [node, sourceWorld(origin).clone().multiply(offset).normalize()]));
    for (const [node, { keys }] of offsets) {
      const parent = node.getParentNode();
      const parentRotation = rotations.get(parent) ?? new Quaternion().fromArray(parent.getWorldRotation());
      let q = parentRotation.clone().invert().multiply(rotations.get(node)).normalize();
      if (name === 'idle') {
        // Preserve the survivor's relaxed idle, with a small contribution from the breathing animation.
        const relaxed = localRotation(walkCurves, node, walkDuration * .172)
          .slerp(localRotation(walkCurves, node, walkDuration * .672), .5);
        const quiet = /^(Left|Right)(UpLeg|Leg|Foot|ToeBase|Hand)$/.test(node.getName());
        q = relaxed.slerp(q, quiet ? .06 : .14);
      }
      if (keys.length && q.dot(new Quaternion().fromArray(keys, keys.length - 4)) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      keys.push(...q.toArray());
    }
  }

  const times = document.createAccessor().setBuffer(buffer).setType('SCALAR').setArray(Float32Array.from(clock));
  for (const channel of destination.listChannels().filter(c => c.getTargetPath() === 'rotation')) {
    const keys = offsets.get(channel.getTargetNode()).keys;
    const values = document.createAccessor().setBuffer(buffer).setType('VEC4').setArray(Float32Array.from(keys));
    const old = channel.getSampler();
    const sampler = document.createAnimationSampler().setInterpolation('LINEAR').setInput(times).setOutput(values);
    destination.addSampler(sampler);
    channel.setSampler(sampler);
    if (destination.listChannels().every(c => c.getSampler() !== old)) old.dispose();
  }
}
await document.transform(resample(), dedup(), prune());
await io.write(outputFile, document);
