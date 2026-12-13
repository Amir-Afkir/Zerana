// Bake the Hiker's right-handed grip onto an existing survivor GLB.
// Install @gltf-transform/core@4.5.1 and three@0.177.0 alongside this offline script.
// node grip-survivor.mjs input.glb output.glb
import { NodeIO } from '@gltf-transform/core';
import { Vector3, Quaternion, Matrix3, CubicBezierCurve3, MathUtils } from 'three';
const [inputFile, outputFile] = process.argv.slice(2);
if (!outputFile || inputFile === outputFile) throw new Error('Provide input and separate output GLB paths.');
const io = new NodeIO(), doc = await io.read(inputFile), root = doc.getRoot();
const actor = root.listNodes().find(n => n.getSkin() && n.getMesh());
const skin = actor.getSkin(), mesh = actor.getMesh();
const handIndex = skin.listJoints().findIndex(n => n.getName() === 'RightHand');
const hand = skin.listJoints()[handIndex], wrist = new Vector3().fromArray(hand.getWorldTranslation());
const rotation = new Quaternion().fromArray(hand.getWorldRotation()), inverse = rotation.clone().invert();
const thumbSide = new Vector3(-.8, 0, .6), along = new Vector3(0, 1, 0);
const inward = thumbSide.clone().cross(along);
const morphName = 'RightGrip';

function palmSpace(point) {
  const local = point.clone().sub(wrist).applyQuaternion(inverse).multiplyScalar(100);
  return new Vector3(local.dot(thumbSide), local.y, local.dot(inward));
}
function fromPalm(p) {
  return thumbSide.clone().multiplyScalar(p.x).addScaledVector(along, p.y).addScaledVector(inward, p.z)
    .multiplyScalar(.01).applyQuaternion(rotation).add(wrist);
}

// Coordinates in centimetres across the palm, along the fingers and toward the palm surface.
// The separated thumb sweeps across the handle from the opposite side.
const thumbBase = new Vector3(5.15, 6.8, 1.3);
const thumbCurve = new CubicBezierCurve3(thumbBase, new Vector3(5.8, 10.1, 4.7),
  new Vector3(4.5, 12.1, 6.55), new Vector3(-.75, 11.6, 5.85));
function closeHand(point) {
  const p = palmSpace(point);
  const height = 11.25 + .135 * p.x, depth = 3.65 - .15 * p.x;
  const radius = 3.03, length = Math.max(0, p.y - height);
  const angle = Math.min(length / radius, 3.52), tail = Math.max(0, length - angle * radius);
  const pad = MathUtils.smoothstep(p.y, 11.6, 16.8) * (.32 + .52 * MathUtils.smoothstep(p.x, -6.5, -2.0));
  const curlRadius = depth - p.z - pad;
  const closed = p.clone();
  if (length > 0) {
    closed.y = height + Math.sin(angle) * curlRadius + tail * Math.cos(angle);
    closed.z = depth - Math.cos(angle) * curlRadius + tail * Math.sin(angle);
  }
  const spread = MathUtils.smoothstep(p.y, 7.5, 11);
  const thumbWeight = MathUtils.smoothstep(p.x, 2.4 + spread * 1.24, 5.3 - spread * 1.46) *
    MathUtils.smoothstep(p.y, 6.8, 9.5);
  if (thumbWeight > 0) {
    const t = MathUtils.clamp((p.y - thumbBase.y) / 11.35, 0, 1);
    const swing = new Quaternion().setFromUnitVectors(along, thumbCurve.getTangentAt(t));
    const thickness = new Vector3(p.x - thumbBase.x, 0, p.z - thumbBase.z).applyQuaternion(swing);
    closed.lerp(thumbCurve.getPointAt(t).add(thickness), thumbWeight);
  }
  return fromPalm(closed);
}

let affected = 0;
for (const prim of mesh.listPrimitives()) {
  const position = prim.getAttribute('POSITION'), normal = prim.getAttribute('NORMAL');
  const indices = prim.getAttribute('JOINTS_0'), weights = prim.getAttribute('WEIGHTS_0');
  const posDeltas = new Float32Array(position.getCount() * 3);
  const normalDeltas = new Float32Array(posDeltas.length);
  for (let i = 0; i < position.getCount(); i++) {
    const influences = weights.getElement(i, []);
    if (!indices.getElement(i, []).some((id, k) => id === handIndex && influences[k] > 0)) continue;
    const p = new Vector3().fromArray(position.getElement(i, []));
    const delta = closeHand(p).sub(p);
    if (delta.lengthSq() < 1e-14) continue;
    delta.toArray(posDeltas, 3 * i);
    // Inverse transpose of the local deformation keeps seams and the original smoothed normals.
    const ds = .00001;
    const basis = ['x', 'y', 'z'].map(axis => {
      const a = p.clone(), b = p.clone(); a[axis] += ds; b[axis] -= ds;
      return closeHand(a).sub(closeHand(b)).divideScalar(2 * ds);
    });
    const [x,y,z] = basis;
    const jacobian = new Matrix3().set(x.x,y.x,z.x, x.y,y.y,z.y, x.z,y.z,z.z);
    const n = new Vector3().fromArray(normal.getElement(i, []));
    n.clone().applyMatrix3(jacobian.invert().transpose()).normalize().sub(n).toArray(normalDeltas, 3 * i);
    affected++;
  }
  const existing = prim.listTargets().find(target => target.getName() === morphName);
  const target = existing ?? doc.createPrimitiveTarget(morphName);
  for (const [semantic, array] of [['POSITION', posDeltas], ['NORMAL', normalDeltas]]) {
    const previous = target.getAttribute(semantic);
    target.setAttribute(semantic, doc.createAccessor().setBuffer(root.listBuffers()[0])
      .setType('VEC3').setArray(array).setSparse(true));
    if (previous?.listParents().every(parent => parent === root)) previous.dispose();
  }
  if (!existing) prim.addTarget(target);
}
const targets = mesh.listPrimitives()[0].listTargets();
const weights = mesh.getWeights();
mesh.setWeights(targets.map((target, i) => target.getName() === morphName ? 0 : weights[i] ?? 0));
// A metric attachment point at the centre of the curled fingers. The bat mesh
// can be authored in metres even though the hand bone is authored in centimetres.
const grip = hand.listChildren().find(node => node.getName() === 'BatGrip') ?? doc.createNode('BatGrip');
const handScale = hand.getWorldScale();
const axis = new Vector3(-.71, .135, .72).normalize();
grip.setTranslation([-.0219, .1125, -.0292].map((value, i) => value / handScale[i]));
grip.setRotation(new Quaternion().setFromUnitVectors(along, axis).toArray());
grip.setScale(handScale.map(value => 1 / value));
hand.addChild(grip);
await io.write(outputFile, doc);
console.log(morphName, affected, 'vertices');
