import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CityCharacter } from '../demo/game/city-character.mjs';

const loader = new GLTFLoader().register(parser => ({
  name: 'geometry-only',
  beforeRoot() {
    for (const mesh of parser.json.meshes) {
      for (const primitive of mesh.primitives) delete primitive.material;
    }
  },
}));
const bytes = await readFile(new URL('../demo/assets/characters/zerana-survivor.glb', import.meta.url));
const character = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
const percentile = (values, fraction) => values.toSorted((a, b) => a - b)[Math.round((values.length - 1) * fraction)];
const stepSeconds = 1 / 120;
const slope = .245;
const tread = .43;
const riser = .17;

async function trace(course, correct, speed = course === 'turn' ? 7 : 1.36) {
  const actor = new CityCharacter({ shadow: false });
  await actor.prepare();
  const mesh = actor.model.getObjectByName('char1');
  const positions = mesh.geometry.getAttribute('position');
  const soles = [[], []];
  for (let i = 0; i < positions.count; i++) {
    if (positions.getY(i) < .022) soles[positions.getX(i) > 0 ? 0 : 1].push(i);
  }
  const position = new Vector3();
  const groundHeight = z => {
    if (course === 'slope') return z * slope;
    if (course === 'upstairs') return Math.floor(z / tread) * riser;
    if (course === 'downstairs') return Math.floor(z / tread) * -riser;
    return 0;
  };
  const sampleFoot = (from, point, normal) => {
    point.set(from.x, groundHeight(from.z), from.z);
    normal.set(0, 1, course === 'slope' ? -slope : 0).normalize();
    return true;
  };
  const isStairs = course === 'upstairs' || course === 'downstairs';
  const slide = [], penetration = [];
  let previous;
  try {
    for (let frame = 0; frame < 360; frame++) {
      const time = frame * stepSeconds;
      const heading = Math.PI + (course === 'turn' ? 2 * Math.max(0, Math.min(1, (time - .85) / .46)) : 0);
      position.x += Math.sin(heading) * speed * stepSeconds;
      position.z -= Math.cos(heading) * speed * stepSeconds;
      // The collision capsule follows a continuous trajectory across the nosings.
      if (isStairs) position.y += (groundHeight(position.z + .16) - position.y) * (1 - Math.exp(-13 * stepSeconds));
      else position.y = groundHeight(position.z);
      actor.root.position.copy(position);
      actor.root.position.y += .015;
      actor.animate(stepSeconds, { heading, forward: speed, sampleFoot: correct ? sampleFoot : undefined });
      actor.root.updateMatrixWorld(true);
      const points = soles.map(indices => indices.map(index =>
        mesh.getVertexPosition(index, new Vector3()).applyMatrix4(mesh.matrixWorld)));
      const heights = points.map(foot => foot.map(({ y, z }) => y - groundHeight(z)));
      if (frame > 50) penetration.push(Math.max(0, -Math.min(...heights.flat())));
      if (time > .85 && (course === 'flat' || course === 'turn' && time < 1.6)) {
        for (const [side, foot] of points.entries()) {
          const progress = (actor.phase + 1 - side * .5) % 1;
          if (course === 'flat' ? progress < .05 || progress > .47 : progress < .03 || progress > .18) continue;
          const floor = Math.min(...heights[side]);
          const contact = foot.flatMap((point, index) => {
            if (heights[side][index] > floor + .006 || heights[side][index] > .06) return [];
            const last = previous[side][index];
            return [Math.hypot(point.x - last.x, point.z - last.z) / stepSeconds];
          });
          if (contact.length) slide.push(percentile(contact, .5));
        }
      }
      previous = points;
    }
    return { slide, penetration };
  } finally {
    actor.dispose();
  }
}

test('survivor boot contact through turns, slopes and steps', async t => {
  t.mock.method(GLTFLoader.prototype, 'loadAsync', async () => character);
  await t.test('crouching keeps each knee on its own side and both feet planted',async()=>{
    const actor=new CityCharacter({shadow:false});
    await actor.prepare();
    const sampleFoot=(from,point,normal)=>{point.set(from.x,0,from.z);normal.set(0,1,0);return true;};
    const at=name=>actor.model.getObjectByName(name).getWorldPosition(new Vector3());
    for(let i=0;i<80;i++)actor.animate(1/60,{heading:Math.PI,forward:0,sampleFoot});
    const hip=at('Hips'),left=at('LeftFoot'),right=at('RightFoot');
    for(let i=0;i<30;i++)actor.animate(1/60,{heading:Math.PI,forward:0,crouch:Math.min(1,i/15),sampleFoot});
    assert.ok(hip.y-at('Hips').y>.28);
    assert.ok(at('LeftLeg').x>0&&at('RightLeg').x<0);
    assert.ok(left.distanceTo(at('LeftFoot'))<.055&&right.distanceTo(at('RightFoot'))<.055);
    actor.dispose();
  });
  await t.test('a walk transfers weight through a cushioned departure and braking step', async () => {
    const actor = new CityCharacter({ shadow: false });
    await actor.prepare();
    const step = 1 / 60;
    const motion = forward => ({ forward, right: 0, sprint: false, jump: false });
    function tick(input) {
      const applied = actor.walkingInput(input, step, true);
      actor.root.position.z += 4 * applied.forward * step;
      actor.animate(step, { heading: Math.PI, forward: 4 * applied.forward, sampleFoot: (from, point, normal) => {
        point.set(from.x, 0, from.z);
        normal.set(0, 1, 0);
        return true;
      } });
      return applied.forward;
    }
    try {
      const first = tick(motion(.29));
      assert.ok(first > 0 && first < .12, 'first step responds immediately and does not jump to walking speed');
      for (let frame = 0; frame < 13; frame++) tick(motion(.29));
      assert.equal(actor.walkTransition?.name, 'walkStart');
      assert.ok(actor.actions.get('walkStart').getEffectiveWeight() > .5);
      for (let frame = 0; frame < 40; frame++) tick(motion(.29));
      assert.ok(Math.abs(actor.walkForward - .29) < 1e-8);
      const position = actor.root.position.z;
      assert.ok(tick(motion(0)) > 0, 'braking continues briefly after release');
      for (let frame = 0; frame < 12; frame++) tick(motion(0));
      assert.equal(actor.walkForward, 0);
      assert.equal(actor.walkTransition?.name, 'walkStop');
      assert.ok(actor.actions.get('walkStop').getEffectiveWeight() > .5);
      assert.ok(actor.root.position.z - position < .10, 'the slow approach must stop near the requested position');
      const sprint = { ...motion(1), sprint: true };
      assert.deepEqual(actor.walkingInput(sprint, step, true), sprint);
      assert.equal(actor.walkTransition, undefined);
      assert.equal(tick(motion(.6)), .6, 'releasing sprint while walking forward is not a departure from rest');
      assert.equal(actor.walkTransition, undefined);
    } finally { actor.dispose(); }
  });
  await t.test('walking starts with the captured lead foot and brakes from either support phase', async () => {
    const actor = new CityCharacter({ shadow: false });
    await actor.prepare();
    try {
      // Depart from two previous gait phases. The captured take leads with
      // the same foot either way, so an idle start uses the same locomotion phase.
      const startPhases = [.1, .9].map(previous => {
        actor.phase = previous;
        actor.walkTransition = { name: 'walkStart', elapsed: 0 };
        assert.equal(actor.sampleWalkTransition(1 / 60, true, 0).name, 'walkStart');
        return actor.phase;
      });
      assert.equal(startPhases[0], startPhases[1]);
      const variants = [.4, .9].map(phase => {
        actor.phase = phase;
        actor.walkTransition = { name: 'walkStop', elapsed: 0 };
        const transition = actor.sampleWalkTransition(1 / 60, true, 1.35);
        assert.ok(actor.actions.has(transition.name));
        return transition.name;
      });
      assert.deepEqual(variants, ['walkStop', 'walkStopOther']);
    } finally { actor.dispose(); }
  });
  await t.test('a tight sprint turn holds the planted boot in world space', async () => {
    const before = await trace('turn', false), after = await trace('turn', true);
    assert.ok(after.slide.length > 10, 'the course must include planted feet in the turn');
    assert.ok(percentile(after.slide, .85) < percentile(before.slide, .85) * .30,
      'the world-space stance anchor should remove most of the slide');
  });
  await t.test('a straight sprint preserves the captured sole roll at full pace', async () => {
    const authored = await trace('flat', false, 7), adjusted = await trace('flat', true, 7);
    assert.ok(adjusted.slide.length > 60);
    assert.ok(percentile(adjusted.slide, .5) <= percentile(authored.slide, .5) + .001);
    assert.ok(percentile(adjusted.slide, .85) < .28);
  });
  await t.test('releasing sprint keeps the planted toe through the blend', async () => {
    const actor = new CityCharacter({shadow:false});
    await actor.prepare();
    const sampleFoot=(from,point,normal)=>{point.set(from.x,0,from.z);normal.set(0,1,0);return true;};
    const drift=[];
    try {
      for(let trial=0;trial<18;trial++){
        actor.resetFacing(Math.PI);
        actor.phase=trial/18;
        let last;
        for(let i=0;i<78;i++){
          const speed=i<60?7:1.36;
          actor.root.position.z+=speed/60;
          actor.root.position.y=.015;
          actor.animate(1/60,{heading:Math.PI,forward:speed,sampleFoot});
          actor.root.updateMatrixWorld(true);
          const pads=actor.footIK.legs.map(leg=>({
            pressure:leg.contact.weight,
            toe:leg.toeMarker.clone().applyMatrix4(leg.forefoot.matrixWorld),
            heel:leg.heelMarker.clone().applyMatrix4(leg.ankle.matrixWorld)
          }));
          if(i>=60)for(const [side,pad] of pads.entries()){
            const prev=last[side];
            if(Math.min(pad.pressure,prev.pressure)<.7)continue;
            const key=pad.toe.y<pad.heel.y?'toe':'heel';
            if(Math.max(pad[key].y,prev[key].y)<.06)
              drift.push(Math.hypot(pad[key].x-prev[key].x,pad[key].z-prev[key].z));
          }
          last=pads;
        }
      }
      // Each sample is the same heel or toe marker on two 60 Hz
      // frames. Cover both boots and every release phase, in metres.
      assert.ok(drift.length>200);
      assert.ok(percentile(drift,.5)<.004);
      assert.ok(percentile(drift,.85)<.014);
      assert.ok(Math.max(...drift)<.05);
    } finally {actor.dispose();}
  });
  await t.test('flat walking stabilizes the skinned sole during a planted stride', async () => {
    const authored = await trace('flat', false), adjusted = await trace('flat', true);
    assert.ok(adjusted.slide.length > 30, 'sample both boots during their contact phases');
    assert.ok(percentile(adjusted.slide, .5) < percentile(authored.slide, .5) * .45);
    assert.ok(percentile(adjusted.slide, .85) < .045, 'most sole points should stay near their support');
    assert.ok(Math.max(...adjusted.penetration) < .007);
  });
  for (const course of ['slope', 'upstairs', 'downstairs']) {
    await t.test('the boot clears the support on ' + course, async () => {
      // Check the captured pace and a brisk input against the same surface.
      for (const speed of [1.36, 2.4]) {
        const before = await trace(course, false, speed), after = await trace(course, true, speed);
        const reference = percentile(before.penetration, .85);
        assert.ok(percentile(after.penetration, .85) < Math.min(.012, reference * .25));
        const peak = course==='slope' ? .030 : .020;
        assert.ok(Math.max(...after.penetration) < peak, 'the sole must clear the stair nosing during swing');
      }
    });
  }
  await t.test('the correction resets into the authored airborne pose', async () => {
    const adjusted = new CityCharacter({ shadow: false });
    const reference = new CityCharacter({ shadow: false });
    try {
      await Promise.all([adjusted.prepare(), reference.prepare()]);
      const sampleFoot = (from, point, normal) => {
        point.set(from.x, from.z * slope, from.z);
        normal.set(0, 1, -slope).normalize();
        return true;
      };
      for (let frame = 0; frame < 60; frame++) {
        adjusted.animate(stepSeconds, { heading: Math.PI, sampleFoot });
        reference.animate(stepSeconds, { heading: Math.PI });
      }
      assert.ok(adjusted.footIK.contacts.every(contact => contact.valid));
      adjusted.animate(stepSeconds, { heading: Math.PI, grounded: false, vertical: 3, sampleFoot });
      reference.animate(stepSeconds, { heading: Math.PI, grounded: false, vertical: 3 });
      assert.ok(adjusted.footIK.contacts.every(contact => !contact.valid && !contact.planted));
      for (const name of ['Hips', 'LeftFoot', 'RightFoot']) {
        const a = adjusted.model.getObjectByName(name).getWorldPosition(new Vector3());
        const b = reference.model.getObjectByName(name).getWorldPosition(new Vector3());
        assert.ok(a.distanceTo(b) < 1e-6, 'the previous support must leave no offset on takeoff');
      }
    } finally {
      adjusted.dispose();
      reference.dispose();
    }
  });
});
