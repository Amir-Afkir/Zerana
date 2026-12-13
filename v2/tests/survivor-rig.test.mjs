import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { AnimationMixer, Group, MathUtils, Matrix4, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { FootContactShadows } from '../demo/game/foot-contact-shadows.mjs';
import { CityCharacter } from '../demo/game/city-character.mjs';
import { SurvivorDoorReach } from '../demo/game/survivor-door-reach.mjs';

const loader = new GLTFLoader().register(parser => ({
  name: 'geometry-only',
  beforeRoot() {
    // Load the shipped skin and clips in Node without decoding the browser textures.
    for (const mesh of parser.json.meshes) {
      for (const primitive of mesh.primitives) delete primitive.material;
    }
  },
}));
const bytes = await readFile(new URL('../demo/assets/characters/zerana-survivor.glb', import.meta.url));
const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
const skin = scene.getObjectByName('char1');
const positions = skin.geometry.getAttribute('position');

test('the reaching hand grips a swinging knob and eases back from its last reachable point', () => {
  const model = clone(scene), actor = new Group();
  actor.add(model);
  const mixer = new AnimationMixer(model);
  mixer.clipAction(animations.find(clip => clip.name === 'idle')).play();
  mixer.update(.5);
  const reach = new SurvivorDoorReach(model, actor, animations.find(clip => clip.name === 'doorGrip'));
  let time = 0;
  const knob = (point, normal) => {
    const angle = Math.PI * .52 * MathUtils.smoothstep((time - .28) / .42, 0, 1);
    point.set(.32 - (1 - Math.cos(angle)) * 2, 1.045, .375 + 2 * Math.sin(angle));
    normal.set(-Math.sin(angle), 0, -Math.cos(angle));
    return true;
  };
  assert.ok(reach.begin(knob, false) > 0);
  const socket = model.getObjectByName('LeftDoorGrip');
  const finger = model.getObjectByName('LeftIndex1');
  const regular = finger.quaternion.clone();
  const point = new Vector3(), normal = new Vector3(), current = new Vector3(), previous = new Vector3();
  for (let frame = 1; frame <= 65; frame++) {
    time = frame / 60;
    reach.restore();
    mixer.update(1 / 60);
    reach.update(1 / 60, 0, true);
    socket.getWorldPosition(current);
    if (frame >= 16 && frame <= 20) {
      knob(point, normal);
      assert.ok(point.distanceTo(current) < .02, 'the hand follows the knob while it can reach it');
      assert.ok(finger.quaternion.angleTo(regular) > .3, 'the index finger curls around the knob');
    }
    if (frame >= 22) assert.ok(current.distanceTo(previous) < .12, 'the arm does not snap back on release');
    previous.copy(current);
  }
  assert.equal(reach.motion, undefined);
  assert.ok(finger.quaternion.angleTo(regular) < .000001);
});

test('orbiting a stationary player turns the face, then walking turns the planted body', async t => {
  t.mock.method(GLTFLoader.prototype, 'loadAsync', async () => ({ scene, animations }));
  const actor = new CityCharacter({ shadow: false });
  t.after(() => actor.dispose());
  await actor.prepare();
  const dt = 1 / 120, target = 85 * Math.PI / 180;
  const at = name => actor.model.getObjectByName(name).getWorldPosition(new Vector3());
  const gaze = () => {
    const forward = at('headfront').sub(at('Head'));
    return Math.atan2(forward.x, forward.z);
  };
  for (let i = 0; i < 120; i++) actor.animate(dt, { heading: 0 });
  const start = gaze(), boots = ['LeftFoot', 'RightFoot'].map(at);
  for (let i = 0; i < 120; i++) actor.animate(dt, { heading: target });
  const delta = gaze() - start, yaw = Math.atan2(Math.sin(delta), Math.cos(delta));
  assert.ok(yaw < -.60 && yaw > -.95, 'the face turns towards the camera heading within neck range');
  for (const [i, name] of ['LeftFoot', 'RightFoot'].entries()) {
    assert.ok(boots[i].distanceTo(at(name)) < .01, 'looking aside moves a planted ankle');
  }
  actor.animate(dt, { heading: target, forward: 2.4 });
  assert.ok(Math.abs(actor.bodyHeading) < .1, 'the body snapped to the new heading');
  for (let i = 0; i < 60; i++) actor.animate(dt, { heading: target, forward: 2.4 });
  assert.ok(Math.abs(actor.bodyHeading - target) < .04, 'the body should follow travel on departure');
});

function sampleClip(name, visit) {
  const clip = animations.find(item => item.name === name);
  const mixer = new AnimationMixer(scene);
  const action = mixer.clipAction(clip).play();
  for (let frame = 0; frame < 16; frame++) {
    action.time = clip.duration * frame / 16;
    mixer.update(0);
    scene.updateMatrixWorld(true);
    visit();
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(scene);
}

test('boot contacts follow the support plane through a rebase and disappear in air', () => {
  const body = new Group(), actor = new Group(), model = clone(scene);
  actor.rotation.y = Math.PI / 3;
  body.add(actor);
  const shadows = new FootContactShadows(model);
  actor.add(model, shadows.mesh);
  const ground = [-.5, 0, Math.cos(Math.PI / 6)], extraClearance = .3 * (1 - ground[2]);
  shadows.update(true, ground, extraClearance);
  assert.equal(shadows.mesh.count, 2);
  assert.equal(shadows.mesh.visible, true);
  const matrices = shadows.mesh.instanceMatrix.array.slice();
  for (let i = 0; i < 2; i++) {
    const matrix = new Matrix4();
    shadows.mesh.getMatrixAt(i, matrix);
    const normal = new Vector3().setFromMatrixColumn(matrix, 1).applyQuaternion(actor.quaternion);
    assert.ok(normal.distanceTo(new Vector3(ground[0], ground[2], -ground[1])) < 1e-6);
    const center = new Vector3().setFromMatrixPosition(matrix).applyQuaternion(actor.quaternion);
    assert.ok(Math.abs(center.dot(normal) - (.018 - extraClearance)) < 1e-6);
  }
  body.position.set(-885, 12, 437);
  body.rotation.y = -.47;
  shadows.update(true, ground, extraClearance);
  assert.ok(matrices.every((value, i) => Math.abs(value - shadows.mesh.instanceMatrix.array[i]) < 1e-5));
  shadows.update(false);
  assert.equal(shadows.mesh.visible, false);
  shadows.update(true, ground, extraClearance);
  assert.equal(shadows.mesh.visible, true);
  shadows.dispose();
});

test('each boot shadow uses its own stair tread and hides when the probe misses', () => {
  const actor = new Group(), model = clone(scene);
  const shadows = new FootContactShadows(model);
  actor.add(model, shadows.mesh);
  const contacts = [.16, 0].map(y => ({ point: new Vector3(0, y, 0), normal: new Vector3(0, 1, 0), valid: true }));
  shadows.update(true, undefined, 0, contacts);
  const placement = new Matrix4();
  for (const [index, contact] of contacts.entries()) {
    shadows.mesh.getMatrixAt(index, placement);
    const position = new Vector3().setFromMatrixPosition(placement);
    assert.ok(Math.abs(position.y - contact.point.y - .018) < 1e-6);
  }
  contacts[1].valid = false;
  shadows.update(true, undefined, 0, contacts);
  assert.equal(shadows.strength.getX(1), 0);
  shadows.dispose();
});

test('the survivor mesh and bone bind matrices reconstruct the authored rest pose', () => {
  scene.updateMatrixWorld(true);
  const actual = new Vector3(), expected = new Vector3();
  for (let i = 0; i < positions.count; i++) {
    expected.fromBufferAttribute(positions, i);
    skin.getVertexPosition(i, actual).applyMatrix4(skin.matrixWorld);
    assert.ok(actual.distanceTo(expected) < .0001, 'bind pose differs by more than 0.1 mm');
  }
});

test('the wrists stay outside the torso throughout lateral and backward steps', () => {
  const at = name => scene.getObjectByName(name).getWorldPosition(new Vector3());
  for (const name of ['left', 'right', 'back']) {
    sampleClip(name, () => {
      const shoulder = at('RightArm'), opposite = at('LeftArm');
      const side = opposite.clone().sub(shoulder).normalize();
      const centre = shoulder.lerp(opposite, .5);
      assert.ok(at('LeftHand').sub(centre).dot(side) > .15, name + ' left wrist');
      assert.ok(centre.sub(at('RightHand')).dot(side) > .15, name + ' right wrist');
    });
  }
});

test('closing the named bat grip deforms only vertices attached to the right hand', () => {
  const wrist = scene.getObjectByName('RightHand'), socket = scene.getObjectByName('BatGrip');
  assert.equal(socket?.parent, wrist, 'the handle must follow the animated wrist');
  assert.ok(socket.getWorldScale(new Vector3()).distanceTo(new Vector3(1, 1, 1)) < .0001);
  const offset = socket.getWorldPosition(new Vector3()).distanceTo(wrist.getWorldPosition(new Vector3()));
  assert.ok(offset > .07 && offset < .15, 'the handle must be seated in the palm');
  const grip = skin.morphTargetDictionary?.RightGrip;
  assert.ok(Number.isInteger(grip), 'the runtime must be able to activate RightGrip');
  assert.equal(skin.morphTargetInfluences[grip], 0);
  const deltas = skin.geometry.morphAttributes.position[grip];
  const joints = skin.geometry.getAttribute('skinIndex'), weights = skin.geometry.getAttribute('skinWeight');
  const isRightHand = joint => {
    for (let bone = skin.skeleton.bones[joint]; bone; bone = bone.parent) {
      if (bone === wrist) return true;
    }
    return false;
  };
  const delta = new Vector3();
  let maxCurl = 0;
  for (let i = 0; i < deltas.count; i++) {
    const distance = delta.fromBufferAttribute(deltas, i).length();
    if (distance < .00001) continue;
    assert.ok([0, 1, 2, 3].some(j => isRightHand(joints.getComponent(i, j)) && weights.getComponent(i, j) > 0));
    maxCurl = Math.max(maxCurl, distance);
  }
  assert.ok(maxCurl > .05, 'the fingertips must reach around the handle');
});

test('each phalanx has its own skin weights and articulates around the door knob', () => {
  const indices = skin.geometry.getAttribute('skinIndex');
  const weights = skin.geometry.getAttribute('skinWeight');
  const used = new Set();
  for (let i = 0; i < indices.count; i++) {
    for (let j = 0; j < indices.itemSize; j++) if (weights.getComponent(i, j) > 0) used.add(indices.getComponent(i, j));
  }
  const hands = ['Left', 'Right'].map(side => {
    const wrist = scene.getObjectByName(side + 'Hand');
    const handle = scene.getObjectByName(side + 'DoorGrip');
    assert.equal(handle?.parent, wrist);
    assert.ok(handle.getWorldScale(new Vector3()).distanceTo(new Vector3(1, 1, 1)) < .0001);
    return ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'].map(digit => {
      let parent = wrist;
      for (let i = 1; i <= 3; i++) {
        const bone = scene.getObjectByName(side + digit + i);
        assert.ok(bone?.isBone && bone.parent === parent);
        assert.ok(used.has(skin.skeleton.bones.indexOf(bone)), bone.name + ' must control the skinned mesh');
        parent = bone;
      }
      return parent;
    });
  });
  const tips = hands.flat();
  const open = tips.map(bone => bone.getWorldPosition(new Vector3()));
  const mixer = new AnimationMixer(scene);
  const grip = mixer.clipAction(animations.find(clip => clip.name === 'doorGrip')).play();
  grip.time = .999;
  mixer.update(0);
  scene.updateMatrixWorld(true);
  for (const [i, tip] of tips.entries()) {
    assert.ok(tip.getWorldPosition(new Vector3()).distanceTo(open[i]) > .01, tip.name + ' must curl by its own rotation chain');
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(scene);
});

test('high-strain poses keep all mesh edges within 3 cm of extension from their rest spacing', () => {
  const rest = Array.from({ length: positions.count }, (_, i) => new Vector3().fromBufferAttribute(positions, i));
  const current = rest.map(() => new Vector3());
  const indices = skin.geometry.index.array;
  const lengths = new Float32Array(indices.length);
  const next = i => i % 3 === 2 ? i - 2 : i + 1;
  for (let i = 0; i < indices.length; i++) lengths[i] = rest[indices[i]].distanceTo(rest[indices[next(i)]]);
  for (const clip of ['run', 'jump', 'punch', 'swing']) sampleClip(clip, () => {
    for (let i = 0; i < current.length; i++) skin.getVertexPosition(i, current[i]).applyMatrix4(skin.matrixWorld);
    let maximum = 0;
    for (let i = 0; i < indices.length; i++) {
      const length = current[indices[i]].distanceTo(current[indices[next(i)]]);
      maximum = Math.max(maximum, length - lengths[i]);
    }
    assert.ok(maximum < .03, clip + ' maximum edge stretch in metres: ' + maximum);
  });
});

test('each planted boot holds the ground while the actor advances through a gait cycle', () => {
  const gaits = scene.userData.plantedGaits;
  const directions = { walk: [0, 1], back: [0, -1], left: [1, 0], right: [-1, 0], run: [0, 1] };
  const soles = [[], []];
  for (let i = 0; i < positions.count; i++) {
    if (positions.getY(i) < .05) soles[positions.getX(i) > 0 ? 0 : 1].push(i);
  }
  for (const [name, [dx, dz]] of Object.entries(directions)) {
    const { stride, plant } = gaits[name];
    const mixer = new AnimationMixer(scene), clip = animations.find(c => c.name === name);
    const action = mixer.clipAction(clip).play();
    try {
      for (let side = 0; side < 2; side++) {
        let previous;
        // Sample the middle of support. Both heel strike and rolling toe-off
        // legitimately move material points outside the current contact patch.
        for (let step = 0; step < 10; step++) {
          const phase = plant + .095 + side * .5 + step * .008;
          action.time = (phase % 1) * clip.duration;
          mixer.update(0);
          scene.updateMatrixWorld(true);
          const points = soles[side].map(i => skin.getVertexPosition(i, new Vector3()).applyMatrix4(skin.matrixWorld));
          const low = Math.min(...points.map(p => p.y));
          assert.ok(Math.abs(low) < .012, name + ' boot must touch the support plane');
          if (previous) {
            const drift = [];
            for (let i = 0; i < points.length; i++) {
              const p = points[i], q = previous.points[i];
              if (p.y > low + .007 || q.y > previous.low + .007) continue;
              drift.push(Math.hypot(p.x - q.x + .008 * stride * dx, p.z - q.z + .008 * stride * dz));
            }
            drift.sort((a, b) => a - b);
            assert.ok(drift[Math.floor(drift.length / 2)] < stride * .008 * .16,
              name + ' planted sole drifts too far relative to player travel');
          }
          previous = { points, low };
        }
      }
    } finally {
      mixer.stopAllAction();
      mixer.uncacheRoot(scene);
    }
  }
});
