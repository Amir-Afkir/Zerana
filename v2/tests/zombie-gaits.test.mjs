import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { AnimationMixer, MathUtils, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { zombieFall } from '../demo/game/zombie-fall.mjs';

const loader = new GLTFLoader().register(parser => ({
  name: 'geometry-only',
  beforeRoot() {
    for (const mesh of parser.json.meshes) {
      for (const primitive of mesh.primitives) delete primitive.material;
    }
  },
}));
const bytes = await readFile(new URL('../demo/assets/characters/zombie-01.glb', import.meta.url));
const { scene, animations } = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
const skin = scene.getObjectByName('Zombie');
const indices = skin.geometry.getAttribute('skinIndex');
const weights = skin.geometry.getAttribute('skinWeight');
const feet = ['Left', 'Right'].map(side => {
  const joint = skin.skeleton.bones.indexOf(scene.getObjectByName(side + 'Foot'));
  const vertices = [];
  for (let vertex = 0; vertex < indices.count; vertex++) {
    if ([0, 1, 2, 3].some(slot => indices.getComponent(vertex, slot) === joint &&
        weights.getComponent(vertex, slot) > .62)) vertices.push(vertex);
  }
  return [side.toLowerCase(), vertices];
});

test('the zombie boots stay low and planted at the authored stride', () => {
  for (const name of ['shamble', 'stagger', 'chase']) {
    const gait = scene.userData.zombieGaits[name];
    assert.ok(gait.stride >= 1 && gait.stride <= 2);
    const clip = animations.find(animation => animation.name === name);
    const mixer = new AnimationMixer(scene);
    const action = mixer.clipAction(clip).play();
    action.paused = true;
    const point = new Vector3();
    for (const [side, vertices] of feet) {
      assert.ok(vertices.length > 0);
      const [start, end] = gait[side];
      let plant;
      for (const progress of [.21, .33, .45, .57, .69]) {
        const phase = MathUtils.lerp(start, end, progress);
        action.time = MathUtils.euclideanModulo(phase, 1) * clip.duration;
        mixer.update(0);
        scene.updateMatrixWorld(true);
        let sole = Infinity;
        for (const vertex of vertices) {
          skin.getVertexPosition(vertex, point).applyMatrix4(skin.matrixWorld);
          if (progress === .21 && point.y < sole) plant = { vertex, point: point.clone() };
          sole = Math.min(sole, point.y);
        }
        assert.ok(Math.abs(sole) < .02, `${name} ${side} boot loses ground contact`);
        if (progress === .21) plant.point.z += phase * gait.stride;
        skin.getVertexPosition(plant.vertex, point).applyMatrix4(skin.matrixWorld);
        point.z += phase * gait.stride;
        assert.ok(point.distanceTo(plant.point) < .035, `${name} ${side} boot slides on its support`);
      }
    }
    mixer.stopAllAction();
    mixer.uncacheRoot(scene);
  }
});

test('both knockout clips bring the head and torso down and settle without a floating body', () => {
  const source = animations.find(clip=>clip.name==='death');
  for (const side of [-1,1]) {
    const clip = zombieFall(scene,source,side);
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(clip).play();
    const height = name=>scene.getObjectByName(name).getWorldPosition(new Vector3()).y;
    mixer.setTime(.23);
    assert.ok(height('Head')>1.3);
    mixer.setTime(.9);
    assert.ok(height('Head')<.8);
    mixer.setTime(1.43);
    assert.ok(height('Head')>.06 && height('Head')<.35);
    assert.ok(height('Hips')<.27 && height('Chest')<.34);
    let lowest=Infinity;
    const point=new Vector3();
    scene.updateMatrixWorld(true);
    const positions=skin.geometry.getAttribute('position');
    for(let i=0;i<positions.count;i++){
      skin.getVertexPosition(i,point).applyMatrix4(skin.matrixWorld);
      lowest=Math.min(lowest,point.y);
    }
    assert.ok(lowest>-.09 && lowest<.16,`ground clearance ${lowest}`);
    mixer.uncacheRoot(scene);
  }
});

import {landingPlane,settleBody,settleFall} from '../demo/game/zombie-fall.mjs';

test('fallen bodies avoid blocked directions, rest on an incline and use a cheap distant pose',()=>{
  let queries=0;
  const physics={raycast:([x,y,z],[dx,dy,dz])=>{
    queries++;
    if(dy===0)return dz<-.85?{distance:.38}:null;
    return {distance:y+.17*z,normal:[0,.986,.167]};
  }};
  const hit=landingPlane(new Vector3(),0,physics);
  assert.equal(hit.delta,.68);
  assert.ok(hit.pitch>.12&&hit.pitch<.15);
  assert.equal(landingPlane(new Vector3(),0,{raycast:()=>null}),undefined);
  const body={y:.083,speed:0};
  for(let i=0;i<30;i++)settleBody(body,.04);
  assert.ok(body.rest&&body.y===0);
  const actor={state:'fall-right',model:scene,actions:new Map([['fall-right',{time:.39}]]),yaw:0,serial:1};
  const before=queries;
  settleFall(actor,physics,.02,20);
  assert.equal(queries,before);
  settleFall(actor,physics,.02,5);
  actor.actions.get(actor.state).time=1.3;
  const once=queries;
  for(let i=0;i<25;i++){
    scene.position.set(0,0,0);
    settleFall(actor,physics,.02,5);
  }
  assert.equal(queries,once);
  assert.ok(actor.fallContact.rest);
  assert.equal(scene.rotation.y,.68);
  scene.rotation.set(0,0,0);
});
