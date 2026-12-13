// Refine upper-body motion on the authored survivor walk, using the same offline
// dependencies as fit-survivor-walk.mjs. The leg motions and gait data stay intact.
// node refine-survivor-carriage.mjs survivor.glb output.glb
import { readFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const [inputFile, outputFile] = process.argv.slice(2);
if (!inputFile || !outputFile || inputFile === outputFile) {
  throw new Error('Provide input and separate output GLB paths');
}
const io = new NodeIO();
const document = await io.read(inputFile);
const root = document.getRoot();
const loader = new GLTFLoader().register(parser => ({
  name: 'geometry-only',
  beforeRoot() {
    for (const mesh of parser.json.meshes) {
      for (const primitive of mesh.primitives) delete primitive.material;
    }
  },
}));
const { scene, animations } = await loader.parseAsync(Uint8Array.from(await readFile(inputFile)).buffer, '');
const affectedClips = new Map([
  ['idle', .12], ['walkStart', .15], ['walk', .21], ['walkStop', .15], ['walkStopOther', .15],
]);
const position = bone => bone.getWorldPosition(new Vector3());
const orientation = bone => bone.getWorldQuaternion(new Quaternion());
const hips = scene.getObjectByName('Hips');
const spine = scene.getObjectByName('Spine');
const forwardAxis = new Vector3(0, 0, 1);
const palmAxis = new Vector3(0, 1, 0);
const mixer = new AnimationMixer(scene);
const buffer = root.listBuffers()[0];

function lateralLean() {
  const line = position(spine).sub(position(hips));
  return Math.atan2(line.x, line.y);
}

for (const [name, tuck] of affectedClips) {
  const clip = animations.find(animation => animation.name === name);
  const authored = root.listAnimations().find(animation => animation.getName() === name);
  if (!clip || !authored) continue;
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
  action.paused = true;
  function pose(time) {
    action.time = time;
    mixer.update(0);
    scene.updateMatrixWorld(true);
  }
  let meanLean = 0;
  for (let frame = 0; frame < 60; frame++) {
    pose(clip.duration * frame / 60);
    meanLean += lateralLean() / 60;
  }
  for (const channel of authored.listChannels()) {
    if (channel.getTargetPath() !== 'rotation') continue;
    const jointName = channel.getTargetNode().getName();
    const upperArm = /^(Left|Right)Arm$/.test(jointName);
    const wrist = /^(Left|Right)Hand$/.test(jointName);
    if (jointName !== 'Spine02' && !upperArm && !wrist) continue;
    const joint = scene.getObjectByName(jointName);
    const sampler = channel.getSampler();
    const values = [];
    let previous;
    for (const time of sampler.getInput().getArray()) {
      pose(time);
      const delta = new Quaternion();
      if (jointName === 'Spine02') {
        // Reduce side tilt without touching the supporting hip or the spine's turn.
        delta.setFromAxisAngle(forwardAxis, (lateralLean() - meanLean) * .27);
      } else if (upperArm) {
        const elbow = joint.children[0];
        const current = position(elbow).sub(position(joint)).normalize();
        const wanted = current.clone();
        wanted.x *= 1 - tuck;
        delta.setFromUnitVectors(current, wanted.normalize());
      } else {
        // Keep the captured palm roll while easing the wrist toward its sleeve.
        const hand = palmAxis.clone().transformDirection(joint.matrixWorld);
        const forearm = position(joint).sub(position(joint.parent)).normalize();
        delta.setFromUnitVectors(hand, forearm).slerp(new Quaternion(), .78);
      }
      const local = orientation(joint.parent).invert().multiply(delta).multiply(orientation(joint)).normalize();
      if (previous && local.dot(previous) < 0) local.set(-local.x, -local.y, -local.z, -local.w);
      values.push(...local.toArray());
      previous = local;
    }
    const replacement = document.createAccessor().setBuffer(buffer).setType('VEC4').setArray(Float32Array.from(values));
    const prior = sampler.getOutput();
    sampler.setOutput(replacement);
    if (prior.listParents().every(parent => parent === root)) prior.dispose();
  }
  action.stop();
}
await io.write(outputFile, document);
