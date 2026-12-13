// Fit the finger joints to the two hands of the Zerana survivor.
// Install @gltf-transform/core@4.5.1 and three@0.177.0 alongside this offline tool.
// node articulate-survivor-fingers.mjs input.glb output.glb
import { NodeIO } from '@gltf-transform/core';
import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';

const [inputFile, outputFile] = process.argv.slice(2);
if (!outputFile || inputFile === outputFile) throw new Error('Provide input and separate output GLB paths.');
const io = new NodeIO();
const doc = await io.read(inputFile);
const root = doc.getRoot();
const actor = root.listNodes().find(node => node.getSkin() && node.getMesh());
const skin = actor.getSkin();
const jointList = skin.listJoints();
const matrices = skin.getInverseBindMatrices();
const bind = [...matrices.getArray()];
const buffer = root.listBuffers()[0];
const digits = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
const sides = {
  // Measured pivots and fingertips in centimetres, in anatomical palm space.
  // Axes are toward the thumb, along the fingers and into the palm.
  Right: {
    across: [-.8, 0, .6], inward: [-.6, 0, -.8], cut: 14.9, socket: [-.67, 12.43, 3.84],
    fingers: [
      [[3.7, 7.3, 1.3], [4.95, 11.8, 1.15], [5.1, 15.2, 1.11], [5.4, 17.88, 1.15]],
      [[1.35, 12.15, -.5], [1.24, 16.9, -.35], [.55, 19.65, .18], [.18, 22.03, .66]],
      [[-2.15, 12.4, -.49], [-2.25, 17.55, -.58], [-2.7, 20.45, .16], [-2.88, 22.9, .45]],
      [[-4.60, 11.5, .57], [-5, 15.78, .53], [-5.45, 18.55, 1.17], [-5.58, 20.7, 1.57]],
      [[-6.65, 10.6, 1.38], [-7.55, 13.55, 1.66], [-7.8, 15.6, 1.93], [-7.82, 17.58, 1.98]],
    ],
  },
  Left: {
    across: [.8, 0, .6], inward: [.6, 0, -.8], cut: 15.92, socket: [-.01, 13.55, 3.72],
    fingers: [
      [[3.85, 8.05, 1], [5.25, 12.5, .6], [5.45, 16.1, .55], [5.63, 19.22, .55]],
      [[2.4, 13, -.8], [1.84, 17.8, -1.05], [1.25, 20.8, -.4], [.88, 23.53, .1]],
      [[-1.22, 13.63, -1], [-1.85, 18.2, -.91], [-1.92, 21.63, -.23], [-1.87, 24.5, .31]],
      [[-4.13, 12.58, .15], [-4.5, 17.15, .42], [-4.95, 19.9, .9], [-4.99, 22.3, 1.2]],
      [[-6.2, 11.67, 1.15], [-7, 15.03, 1.52], [-7.36, 17.35, 1.95], [-7.42, 19.2, 2.23]],
    ],
  },
};

const v = values => new Vector3().fromArray(values);
const y = new Vector3(0, 1, 0);
const smooth = MathUtils.smoothstep;
const output = (type, values) => doc.createAccessor().setBuffer(buffer).setType(type).setArray(Float32Array.from(values));
const timeline = output('SCALAR', [0, 1]);
const doorGrip = doc.createAnimation('doorGrip');
const fingerGrip = doc.createAnimation('fingerGrip');
function pose(clip, joint, rotation) {
  const values = output('VEC4', [0, 0, 0, 1, ...rotation.normalize().toArray()]);
  const sampler = doc.createAnimationSampler().setInterpolation('LINEAR').setInput(timeline).setOutput(values);
  clip.addSampler(sampler).addChannel(doc.createAnimationChannel()
    .setTargetNode(joint).setTargetPath('rotation').setSampler(sampler));
}

function nearestChain(point, chain) {
  let nearest = Infinity, at = 0, passed = 0;
  for (let i = 0; i < chain.length - 1; i++) {
    const start = chain[i];
    const axis = chain[i + 1].clone().sub(start);
    const length = axis.length();
    axis.divideScalar(length);
    const distance = MathUtils.clamp(point.clone().sub(start).dot(axis), 0, length);
    const error = start.clone().addScaledVector(axis, distance).distanceTo(point);
    if (error < nearest) {
      nearest = error;
      at = passed + distance;
    }
    passed += length;
  }
  return { distance: nearest, at };
}

// Topological island separation keeps adjacent digits independent after the
// knuckles. Weld by bind position for the fit, so UV/normal seams move together.
function findDigitIslands(vertices, cut, chains) {
  const unvisited = new Set(vertices.filter(vertex => vertex.point.y >= cut));
  while (unvisited.size) {
    const start = unvisited.values().next().value;
    const island = [start];
    unvisited.delete(start);
    const center = new Vector3();
    for (let i = 0; i < island.length; i++) {
      const current = island[i];
      center.add(current.point);
      for (const neighbor of current.neighbors) if (unvisited.delete(neighbor)) island.push(neighbor);
    }
    if (island.length < 5) continue;
    center.divideScalar(island.length);
    let closest = 0;
    for (let i = 1; i < chains.length; i++) {
      if (nearestChain(center, chains[i]).distance < nearestChain(center, chains[closest]).distance) closest = i;
    }
    for (const vertex of island) vertex.digit = closest;
  }
}

function fingerWeights(prim, hand, setup, indicesByDigit) {
  const position = prim.getAttribute('POSITION');
  const indices = prim.getAttribute('JOINTS_0');
  const weights = prim.getAttribute('WEIGHTS_0');
  const palette = jointList.indexOf(hand);
  const inverse = new Matrix4().fromArray(hand.getWorldMatrix()).invert();
  const across = v(setup.across), inward = v(setup.inward);
  const chains = setup.fingers.map(chain => chain.map(v));
  const keys = new Map(), vertexAt = [];
  for (let i = 0; i < position.getCount(); i++) {
    if (!indices.getElement(i, []).includes(palette)) continue;
    const raw = position.getElement(i, []), local = v(raw).applyMatrix4(inverse);
    const point = new Vector3(local.dot(across), local.y, local.dot(inward));
    if (point.y < 5.2) continue;
    const key = raw.join(',');
    let vertex = keys.get(key);
    if (!vertex) {
      vertex = { point, neighbors: new Set(), rows: [] };
      keys.set(key, vertex);
    }
    vertexAt[i] = vertex;
    vertex.rows.push(i);
  }
  const triangles = prim.getIndices().getArray();
  for (let i = 0; i < triangles.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = vertexAt[triangles[i + j]], b = vertexAt[triangles[i + (j + 1) % 3]];
      if (a && b && a !== b) {
        a.neighbors.add(b);
        b.neighbors.add(a);
      }
    }
  }
  const vertices = [...keys.values()];
  findDigitIslands(vertices, setup.cut, chains);

  const firstJoints = chains.map(chain => chain[0].distanceTo(chain[1]));
  const secondJoints = chains.map((chain, i) => firstJoints[i] + chain[1].distanceTo(chain[2]));
  for (const { point, rows, digit } of vertices) {
    const profiles = chains.map((chain, i) => {
      const nearest = nearestChain(point, chain);
      const axis = chain[1].clone().sub(chain[0]).normalize();
      const onset = point.clone().sub(chain[0]).dot(axis);
      const blend = smooth(onset, i === 0 ? -.8 : -1.05, i === 0 ? 2.15 : 1.35);
      return { i, blend, ...nearest };
    });
    profiles.sort((a, b) => a.distance - b.distance);
    const first = profiles[0], second = profiles[1];
    let candidates = [first], proportions = [1];
    if (digit !== undefined) candidates = [profiles.find(profile => profile.i === digit)];
    else if (second.distance - first.distance < 1.15) {
      candidates.push(second);
      const crossFade = .5 * (1 - smooth(second.distance - first.distance, 0, 1.15));
      proportions = [1 - crossFade, crossFade];
    }
    const localWeights = new Map([[palette, 1]]);
    for (const [k, { i, at, blend }] of candidates.entries()) {
      const driven = blend * proportions[k];
      const firstBend = smooth(at, firstJoints[i] - .8, firstJoints[i] + .9);
      const nextBend = smooth(at, secondJoints[i] - .64, secondJoints[i] + .7);
      const [a, b, c] = indicesByDigit[i];
      localWeights.set(palette, localWeights.get(palette) - driven);
      localWeights.set(a, driven * (1 - firstBend));
      localWeights.set(b, driven * firstBend * (1 - nextBend));
      localWeights.set(c, driven * firstBend * nextBend);
    }
    for (const row of rows) {
      const oldIndices = indices.getElement(row, []);
      const oldWeights = weights.getElement(row, []);
      const next = new Map();
      for (const [k, joint] of oldIndices.entries()) {
        const base = oldWeights[k];
        if (base <= 0) continue;
        if (joint === palette) {
          for (const [id, fraction] of localWeights) next.set(id, base * fraction);
        } else next.set(joint, base);
      }
      const best = [...next].filter(([, weight]) => weight > 1e-6).sort((a, b) => b[1] - a[1]).slice(0, 4);
      const total = best.reduce((sum, [, weight]) => sum + weight, 0);
      if (!total) continue;
      while (best.length < 4) best.push([0, 0]);
      indices.setElement(row, best.map(([joint]) => joint));
      weights.setElement(row, best.map(([, weight]) => weight / total));
    }
  }
}

function thumbPose(chain, inward, across, fist) {
  // The thumb opposes the other digits from the base of its metacarpal.
  const directions = [
    chain[1].clone().sub(chain[0]).normalize().addScaledVector(inward, fist ? .72 : .70),
    chain[2].clone().sub(chain[1]).normalize().addScaledVector(inward, .60).addScaledVector(across, fist ? -.90 : -.72),
    chain[3].clone().sub(chain[2]).normalize().addScaledVector(across, fist ? -1.95 : -1.38).addScaledVector(inward, .44),
  ].map(direction => direction.normalize());
  let parent = new Quaternion();
  return directions.map((direction, i) => {
    const from = chain[i + 1].clone().sub(chain[i]).normalize();
    const world = new Quaternion().setFromUnitVectors(from, direction);
    const local = parent.clone().invert().multiply(world);
    parent = world;
    return local;
  });
}

function curlPose(chain, inward, across, digit, fist) {
  const axis = chain[1].clone().sub(chain[0]).cross(inward).normalize();
  const bend = fist ? [57, 78, 52] : [
    [0, 0, 0], [30, 59, 38], [33, 54, 35], [38, 61, 43], [42, 55, 34],
  ][digit];
  return bend.map((degrees, i) => {
    const fold = new Quaternion().setFromAxisAngle(axis, MathUtils.degToRad(degrees));
    if (i !== 0) return fold;
    // The ring and little fingers follow the narrower side of the knob.
    const spread = [0, -6, 1, 9, 17][digit];
    const adduction = new Quaternion().setFromAxisAngle(y.clone().cross(across).normalize(), MathUtils.degToRad(spread));
    return adduction.multiply(fold);
  });
}

for (const [side, setup] of Object.entries(sides)) {
  const hand = jointList.find(node => node.getName() === side + 'Hand');
  if (!hand || hand.listChildren().some(node => node.getName() === side + 'Thumb1')) throw new Error('Expected the original survivor hands.');
  const across = v(setup.across), inward = v(setup.inward);
  const toLocal = ([x, height, z]) => across.clone().multiplyScalar(x).addScaledVector(y,height).addScaledVector(inward,z);
  const indices = [];
  for (const [i, landmarks] of setup.fingers.entries()) {
    const chain = landmarks.map(toLocal);
    const round = i === 0 ? thumbPose(chain, inward, across, false) : curlPose(chain, inward, across, i, false);
    const fist = i === 0 ? thumbPose(chain, inward, across, true) : curlPose(chain, inward, across, i, true);
    let parent = hand;
    indices[i] = [];
    for (let j = 0; j < 3; j++) {
      const offset = j ? chain[j].clone().sub(chain[j - 1]) : chain[0];
      const joint = doc.createNode(side + digits[i] + (j + 1)).setTranslation(offset.toArray());
      parent.addChild(joint);
      const inverse = new Matrix4().fromArray(joint.getWorldMatrix()).invert();
      bind.push(...inverse.elements);
      indices[i].push(skin.listJoints().length);
      skin.addJoint(joint);
      pose(doorGrip, joint, round[j]);
      pose(fingerGrip, joint, fist[j]);
      parent = joint;
    }
  }
  for (const primitive of actor.getMesh().listPrimitives()) fingerWeights(primitive, hand, setup, indices);

  const aperture = doc.createNode(side + 'DoorGrip');
  const basis = new Matrix4().makeBasis(y.clone().cross(inward).normalize(), y, inward);
  aperture.setTranslation(toLocal(setup.socket).toArray());
  aperture.setScale(hand.getWorldScale().map(value => 1/value));
  aperture.setRotation(new Quaternion().setFromRotationMatrix(basis).normalize().toArray());
  hand.addChild(aperture);
}
matrices.setArray(Float32Array.from(bind));
await io.write(outputFile, doc);
