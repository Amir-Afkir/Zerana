// Use the same offline NodeIO dependency as fit-survivor-walk.mjs.
// node fit-survivor-sole-weights.mjs survivor.glb output.glb
import { NodeIO } from '@gltf-transform/core';

const [inputFile, outputFile] = process.argv.slice(2);
if (!inputFile || !outputFile || inputFile === outputFile) {
  throw new Error('Provide input and separate output GLB paths');
}
const io = new NodeIO();
const document = await io.read(inputFile);
const actor = document.getRoot().listNodes().find(node => node.getSkin() && node.getMesh());
const joints = actor.getSkin().listJoints().map(joint => joint.getName());
const primitive = actor.getMesh().listPrimitives()[0];
const positions = primitive.getAttribute('POSITION');
const indices = primitive.getAttribute('JOINTS_0');
const weights = primitive.getAttribute('WEIGHTS_0');
const boneIds = [0, 0, 0, 0], position = [0, 0, 0], values = [0, 0, 0, 0];

for (let vertex = 0; vertex < positions.getCount(); vertex++) {
  positions.getElement(vertex, position);
  const [x, y] = position;
  if (y > .13) continue;
  const side = x > 0 ? 'Left' : 'Right';
  indices.getElement(vertex, boneIds);
  weights.getElement(vertex, values);
  const calf = boneIds.indexOf(joints.indexOf(side + 'Leg'));
  const ankle = boneIds.indexOf(joints.indexOf(side + 'Foot'));
  if (calf < 0 || ankle < 0 || values[calf] < 1e-8) continue;

  // The calf bends the boot above the ankle. Below it, the sole follows
  // the foot and retains the original toe weights for push-off.
  const blend = Math.max(0, Math.min(1, (y - .03) / .10));
  const transfer = values[calf] * (1 - blend * blend * (3 - 2 * blend));
  values[calf] -= transfer;
  values[ankle] += transfer;
  weights.setElement(vertex, values);
}
await io.write(outputFile, document);
