import { AnimationMixer, Color, LoopOnce, MathUtils, Sphere, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { ecefToGeodetic, geodeticToEcef } from '../../src/geo/ecef.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { degrees } from '../../src/geo/units.ts';
import { warmUniforms } from '../render/stream-renderer.mjs';
import { ZombieFootContact } from './zombie-foot-contact.mjs';
import { walkZombie, zombieCapsule as capsule } from './zombie-movement.mjs';
import { zombieFall, settleFall } from './zombie-fall.mjs';

const modelUrl = new URL('../assets/characters/zombie-01.glb', import.meta.url).href;
const clips = ['sleep','attack','death','lurking','idle','stagger','shamble','chase','scratch','notice','recoil'];
const up = [0, 1, 0];
const radius = .25;
const visionRange = 16;
const biteReach = 1.02;
const doorReach = 1.18;
const maxHealth = 3;
const strikeReach = 2.25;
const spawnOffsets = [0, .55, -.55, 1.08, -1.08, 1.62, -1.62, 2.23, -2.23, Math.PI];
const skinTints=[0xe9ebde,0xd4e1d5,0xe5ddd7];
const gaitDefaults = {
  shamble: { stride: 1.48, left: [0, .54], right: [.5, 1.03] },
  stagger: { stride: 1.22, left: [0, .54], right: [.5, 1.03] },
  chase: { stride: 1.76, left: [.10, .31], right: [.60, .81] },
};
const period = phase => MathUtils.euclideanModulo(phase, 1);
const gaitProgress = (phase, gait) => {
  const offset = period(phase - gait.left[0]);
  const half = period(gait.right[0] - gait.left[0]);
  return offset < half ? .5 * offset / half : .5 + .5 * (offset - half) / (1 - half);
};
const gaitTime = (progress, gait) => {
  const half = period(gait.right[0] - gait.left[0]);
  const offset = progress < .5 ? 2 * progress * half : half + (2 * progress - 1) * (1 - half);
  return period(gait.left[0] + offset);
};
let modelPromise, fallClips;

export async function loadZombie() {
  modelPromise ??= new GLTFLoader().loadAsync(modelUrl).catch(error => {
    modelPromise = undefined;
    throw error;
  });
  const { scene, animations } = await modelPromise;
  if (!clips.every(name => animations.some(clip => clip.name === name))) throw new Error('ZOMBIE_ANIMATIONS_MISSING');
  const death = animations.find(clip => clip.name === 'death');
  fallClips ??= [-1,1].map(side=>zombieFall(scene,death,side));
  return { scene, animations:[...animations,...fallClips] };
}

// The live actor clones materials to tint them, but shares the skin,
// geometry and textures. Warm that program without creating a live actor.
export async function prepareZombie(view,model){
  if(view.disposed||!view.renderer?.compileAsync)return;
  const meshes=[];
  model.traverse(object=>{if(object.isSkinnedMesh)meshes.push(object);});
  try{
    await view.renderer.compileAsync(model,view.camera,view.scene);
    if(view.disposed)return;
    for(const mesh of meshes)for(const material of [mesh.material].flat())
      warmUniforms(view.renderer,material);
    view.warmMeshes(meshes);
  }catch{ /* The visible model still gets a normal first draw. */ }
}

function ground(point, physics, above, below) {
  const hit = physics.raycast([point.x, point.y + above, point.z], [0, -1, 0], above + below);
  if (!hit || hit.normal[1] < .71) return null;
  const foot = new Vector3(point.x, point.y + above - hit.distance + .018, point.z);
  return physics.hasSupport(foot.toArray(), up, radius) ? foot : null;
}

function fits(point, physics) {
  const fit = physics.move(capsule(point), [0, 0, 0]);
  return !fit.limited && new Vector3().fromArray(fit.position).distanceToSquared(point) <= .015;
}

function clearPath(from, to, physics, y = 1.08) {
  const foot = from.clone().add(new Vector3(0, y - .06, 0));
  const delta = to.clone().sub(from);
  const result = physics.move(capsule(foot, .06, .12), delta.toArray());
  return !result.limited && new Vector3().fromArray(result.position).distanceToSquared(foot.add(delta)) < .003;
}

function facing(yaw, delta, cone) {
  const distance = Math.hypot(delta.x, delta.z);
  return distance > 0 && (Math.sin(yaw) * delta.x + Math.cos(yaw) * delta.z) >= cone * distance;
}

function doorInteriorSide(point, door) {
  const [x, , z] = door.threshold;
  return (point.x - x) * (door.inside[0] - x) + (point.z - z) * (door.inside[2] - z) > 0;
}

// End the line test just before the panel, so a bedroom partition or
// stair soffit can still interrupt an attack from around the corner.
function reachesPanel(point,door,physics){
  const to=new Vector3().fromArray(door.threshold);
  const d=point.distanceTo(to);
  return d<=doorReach+.06&&Math.abs(point.y-to.y)<.4&&
    clearPath(point,to.lerp(point,Math.min(1,.16/Math.max(.01,d))),physics);
}

function doorApproach(point, door, offset) {
  const [x, y, z] = door.outside;
  const dx = x - door.threshold[0], dz = z - door.threshold[2];
  const width = Math.hypot(dx, dz) || 1;
  return point.set(x + dz / width * offset, y, z - dx / width * offset);
}

export class ZombieEncounter {
  constructor({ scene, animations }, parent, saved, onDamage, serial = 0,kind) {
    this.kind=saved?.kind??kind??['sleeper','walker','runner'][serial%3];
    this.profile=({sleeper:0,walker:1,runner:2,screamer:1,crawler:0,stalker:2,brute:0})[this.kind];
    this.model = clone(scene);
    this.model.name = 'Infecté · '+this.kind;
    if(this.kind==='brute')this.model.scale.multiply(new Vector3(1.23,1.08,1.19));
    if(this.kind==='stalker')this.model.scale.multiply(new Vector3(.9,1.015,.9));
    this.model.visible = false;
    this.materials=new Map();
    const tintMaterial=material=>{
      if(!this.materials.has(material)){
        const copy=material.clone();
        copy.color?.multiply(new Color(({screamer:0xf2bb8a,brute:0xb89581,stalker:0x9ca3af,crawler:0x899f79})[this.kind]??skinTints[this.profile]));
        this.materials.set(material,copy);
      }
      return this.materials.get(material);
    };
    this.model.traverse(object => {
      if (object.isSkinnedMesh) {
        // Cover lunges and falls outside the standing pose without re-skinning
        // vertices every frame or drawing the entire horde outside the camera.
        object.boundingSphere = new Sphere(new Vector3(0, .72, 0), 2.15);
        object.receiveShadow = true;
        object.material=Array.isArray(object.material)?object.material.map(tintMaterial):tintMaterial(object.material);
      }
    });
    parent.add(this.model);
    this.mixer = new AnimationMixer(this.model);
    this.actions = new Map(animations.map(clip => [clip.name, this.mixer.clipAction(clip)]));
    this.gaits = { ...gaitDefaults, ...scene.userData.zombieGaits };
    this.footContact = new ZombieFootContact(this.model);
    this.actionWeights = new Map();
    this.travelRate = 0;
    this.turnRate = 0;
    for (const name of ['attack','scratch','death','fall-left','fall-right','notice','recoil']) {
      const action = this.actions.get(name);
      if (!action) continue;
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
    }
    this.saved = saved;
    this.onDamage = onDamage;
    this.serial = serial;
    this.speed = ({brute:.81,screamer:1.04,crawler:.68,stalker:3.18})[this.kind]??[.98, 1.48, 4.65][this.profile];
    this.doorOffset = (serial % 5 - 2) * .12;
    this.idle=this.profile===0?'lurking':'idle';
    this.health = saved?.health ?? (this.kind==='brute'?5:this.kind==='crawler'?2:maxHealth);
    this.yaw = saved?.yaw ?? 0;
    this.spawnDelay = 0;
    this.spawnAttempts = 0;
    this.playerDelay = 0;
    this.biteRecovery = 0;
    this.windupHit = false;
    this.engaged = false;
    this.head = this.model.getObjectByName('Head');
    this.mouth = new Vector3();
    this.steerDirection = new Vector3();
  }

  play(name, timescale = 1) {
    if (this.state === name) return;
    const falling = name==='death'||name.startsWith('fall-');
    if (name==='attack'||name==='scratch'||name==='recoil'||falling) this.travelRate = 0;
    const previousName = this.state;
    const previous = this.actions.get(previousName);
    this.state = name;
    const action = this.actions.get(name);
    action.reset().setEffectiveTimeScale(timescale).setEffectiveWeight(1).play();
    if (this.gaits[name]) {
      const progress = this.gaits[previousName]
        ? gaitProgress(previous.time / previous.getClip().duration, this.gaits[previousName])
        : this.serial % 2 ? .5 : 0;
      action.time = gaitTime(progress, this.gaits[name]) * action.getClip().duration;
      action.paused = true;
    }
    if (!previous) {
      this.actionWeights.set(name, 1);
      return;
    }
    const duration = this.gaits[name] && this.gaits[previousName] ? .26 :
      name === 'attack' || name === 'scratch' || name === 'recoil' ? .12 : falling ? .15 : .22;
    this.fade = { from: new Map(this.actionWeights), elapsed: 0, duration };
    action.setEffectiveWeight(this.actionWeights.get(name) ?? 0);
    this.actionWeights.set(name, action.getEffectiveWeight());
  }

  animate(dt, traveled) {
    if(this.crawlJoints)for(const {bone,rotation,position} of this.crawlJoints){
      bone.quaternion.copy(rotation);bone.position.copy(position);
    }
    this.footContact.restore();
    let blend = 1;
    const fade = this.fade;
    if (fade) {
      fade.elapsed += dt;
      blend = MathUtils.smoothstep(fade.elapsed, 0, fade.duration);
    }
    for (const [name] of this.actionWeights) {
      const action = this.actions.get(name);
      const goal = Number(name === this.state);
      const weight = fade ? MathUtils.lerp(fade.from.get(name) ?? 0, goal, blend) : goal;
      if (!weight && blend === 1 && !goal) {
        action.stop();
        this.actionWeights.delete(name);
        continue;
      }
      action.setEffectiveWeight(weight);
      this.actionWeights.set(name, weight);
      const gait = this.gaits[name];
      if (gait && traveled > 0) {
        const duration = action.getClip().duration;
        const stride = this.onStairs ? gait.stride*.77 : gait.stride;
        action.time = (action.time + traveled / stride * duration) % duration;
      }
    }
    if (blend === 1) this.fade = undefined;
    this.mixer.update(dt);
  }

  spawn(dt, foot, pose, frame, physics, { canSpawn, street }) {
    this.spawnDelay -= dt;
    if (this.spawnDelay > 0) return false;
    this.spawnDelay = .45;
    this.spawnAttempts++;
    let point;
    if (this.saved) {
      const elevation = ecefToGeodetic(pose.footEcef).ellipsoidHeightMeters;
      const { longitude, latitude } = this.saved;
      const savedHeight = this.saved.altitudeMeters;
      const origin = geodeticToEcef(geodeticDegrees(degrees(longitude), degrees(latitude), savedHeight??elevation));
      const candidate = new Vector3().fromArray(ecefToThreeLocal(origin, frame));
      if (candidate.distanceToSquared(foot) < 70 ** 2) {
        const landing = savedHeight===undefined ? ground(candidate, physics, 18, 18) : ground(candidate,physics,.25,.54);
        if (landing && fits(landing, physics)) point = landing;
      }
      if (!point && this.spawnAttempts < 4) return false;
    }
    const sites = !point && street?.(this.serial + this.spawnAttempts - 1);
    if (sites) {
      let probes = 0;
      for (const corner of sites.corners) {
        if (!canSpawn(corner.point, true) || !sites.outside(corner.point)) continue;
        if (++probes > 6) break;
        const landing = ground(corner.point, physics, 2.8, 3.2);
        if (!landing || !corner.covered(landing) || !fits(landing, physics)) continue;
        point = landing;
        this.yaw = corner.yaw;
        break;
      }
    }
    if (!point) {
      const behind = Math.atan2(pose.forward[0], pose.forward[2]) + Math.PI;
      const scatter = ((this.serial * 7 + this.spawnAttempts * 3) % 13 - 6) * .075;
      const range = 12 + (this.serial * 3 + this.spawnAttempts * 2) % 10;
      const candidate = new Vector3();
      for (const offset of spawnOffsets) {
        const yaw = behind + offset + scatter;
        candidate.set(foot.x + Math.sin(yaw) * range, foot.y, foot.z + Math.cos(yaw) * range);
        const landing = ground(candidate, physics, 2.8, 3.2);
        if (!landing || (canSpawn ? !canSpawn(landing, false) : Math.abs(offset) > 1.08) ||
            (sites && !sites.outside(landing)) || !fits(landing, physics)) continue;
        point = landing;
        this.yaw = 2 * Math.PI * period(this.serial * .618 + this.spawnAttempts * .173);
        break;
      }
    }
    if (!point) return false;
    this.position = threeLocalToEcef(point.toArray(), frame);
    this.play(this.health ? 'sleep' : 'death');
    if (this.health) this.actions.get('sleep').time = (this.serial % 7) * .3;
    if (!this.health) this.mixer.update(this.actions.get('death').getClip().duration);
    return true;
  }

  disturb(position, range = 19, shelterId) {
    const here = this.position;
    if (here && (here.xMeters - position.xMeters) ** 2 + (here.yMeters - position.yMeters) ** 2 +
        (here.zMeters - position.zMeters) ** 2 >= range ** 2) return;
    if (!this.pendingNoise || range >= this.pendingNoise.range) this.pendingNoise = { position, range, shelterId };
  }

  update(dt, pose, frame, physics, context = {}) {
    dt = Math.min(dt, .08);
    const player = new Vector3().fromArray(pose.foot);
    if (!this.position && !this.spawn(dt, player, pose, frame, physics, context)) return;
    const point = new Vector3().fromArray(ecefToThreeLocal(this.position, frame));
    const delta = player.clone().sub(point);
    const distance = Math.hypot(delta.x, delta.z);
    this.model.visible = distance < 70 && Math.abs(delta.y) < 20;
    if (!this.model.visible) {
      this.model.position.copy(point);
      this.footContact.reset();
      return;
    }
    this.playerDelay = Math.max(0, this.playerDelay - dt);
    this.biteRecovery = Math.max(0, this.biteRecovery - dt);
    if (!this.gaits[this.state]) this.travelRate = Math.max(0, this.travelRate - dt*5);
    const x = point.x, z = point.z;
    const yaw = this.yaw;
    this.onStairs = false;
    if (this.health && dt > 0) {
      this.metrics=context.metrics;
      const start=this.metrics?performance.now():0;
      this.separate = context.separate;
      this.operate(dt, point, player, delta, distance, pose, frame, physics, context);
      if(this.metrics){this.metrics.updates++;this.metrics.navigationMs+=performance.now()-start;}
    }
    this.position = threeLocalToEcef(point.toArray(), frame);
    this.model.position.copy(point);
    this.model.rotation.y = this.yaw;
    const traveled = Math.hypot(point.x - x, point.z - z);
    const animationStart=this.metrics?performance.now():0;
    this.animate(dt, traveled);
    if(!this.health)settleFall(this,physics,dt,distance);
    if(this.kind==='crawler'&&this.health)this.crawlPose(traveled);
    const contacts = this.gaits[this.state];
    if (this.footFrame !== frame || this.footGait !== this.state) this.footContact.reset();
    this.footFrame = frame;
    this.footGait = this.state;
    if (dt > 0 && distance < 22 && this.kind!=='crawler' && contacts && this.actionWeights.get(this.state) > .65) {
      const action = this.actions.get(this.state);
      this.footContact.update(dt, {
        phase: action.time / action.getClip().duration, contacts, physics,
        speed: traveled / dt, turnSpeed: (this.yaw - yaw) / dt, stairs:this.onStairs,
      });
    } else {
      this.footContact.reset();
    }
    if(this.metrics)this.metrics.animationMs+=performance.now()-animationStart;
  }

  crawlPose(traveled){
    this.crawlPhase=(this.crawlPhase??0)+traveled*7;
    this.crawlJoints??=['Hips','Neck',...['Left','Right'].flatMap(s=>['UpperArm','LowerArm','UpperLeg','LowerLeg'].map(k=>s+k))]
      .map(name=>this.model.getObjectByName(name)).filter(Boolean).map(bone=>({bone,rotation:bone.quaternion.clone(),position:bone.position.clone()}));
    for(const {bone,rotation,position} of this.crawlJoints){rotation.copy(bone.quaternion);position.copy(bone.position);}
    const hip=this.model.getObjectByName('Hips');
    if(!hip)return;
    const pulse=Math.sin(this.crawlPhase),reach=this.state==='attack'?.26:0;
    hip.position.y=.36+.04*Math.abs(pulse);
    hip.position.z=-.34;
    // Rotate the rig, then counter-rotate the legs and neck. The survivor
    // sees alternating reaches whose phase follows actual displacement.
    hip.rotateX(1.13-reach);
    this.model.getObjectByName('Neck')?.rotateX(-.82);
    for(const [side,s] of [['Left',1],['Right',-1]]){
      this.model.getObjectByName(side+'UpperArm')?.rotateX(-1.04+.48*s*pulse);
      this.model.getObjectByName(side+'LowerArm')?.rotateX(-.42);
      this.model.getObjectByName(side+'UpperLeg')?.rotateX(.24*s*pulse);
      this.model.getObjectByName(side+'LowerLeg')?.rotateX(.31);
    }
  }

  operate(dt, point, player, delta, distance, pose, frame, physics, context) {
    const started=this.metrics?performance.now():0;
    const doors = context.doors ?? [];
    const shelterId = context.shelterId ?? doors[0]?.building;
    if (this.lastSeen && (this.lastSeen.remaining -= dt) <= 0) this.lastSeen = undefined;
    if (this.lastHeard && (this.lastHeard.remaining -= dt) <= 0) this.lastHeard = undefined;
    this.visionDelay = (this.visionDelay ?? this.serial % 5 * .023) - dt;
    if (this.visionDelay <= 0) {
      this.visionDelay = this.engaged ? .15 : .31;
      const visible = distance < (this.engaged ? visionRange + 5 : (this.kind==='stalker'?25:visionRange)*(context.sight??1)) && Math.abs(delta.y) < 2.25 &&
        (distance < .8 || facing(this.yaw, delta, this.engaged ? -.30 : .32));
      this.seesPlayer = visible && clearPath(point, player, physics, 1.18);
      if (this.seesPlayer) this.lastSeen = { position: pose.footEcef, remaining: this.kind==='stalker'?9:3.4 };
    }

    const noise = this.pendingNoise;
    this.pendingNoise = undefined;
    if (noise) {
      const source = new Vector3().fromArray(ecefToThreeLocal(noise.position, frame));
      const meters = point.distanceTo(source);
      const attenuation=Math.abs(point.y-source.y)>2?.23:.54;
      if (meters < noise.range && (meters < noise.range * attenuation || clearPath(point, source, physics))) {
        this.lastHeard = { ...noise, remaining: 6.5 };
      }
    }
    if(this.metrics)this.metrics.perceptionMs+=performance.now()-started;
    if (shelterId !== this.lastShelter) {
      this.knownShelter = undefined;
      if (shelterId && this.lastSeen?.remaining > 2.0) {
        const seen = new Vector3().fromArray(ecefToThreeLocal(this.lastSeen.position, frame));
        if (doors.some(door => !door.interior&&seen.distanceToSquared(new Vector3().fromArray(door.threshold)) < 3.25 ** 2)) {
          this.knownShelter = shelterId;
        }
      }
      this.lastShelter = shelterId;
      this.doorRoute = undefined;
      this.doorDelay = 0;
      this.crossingDoor = false;
      this.enteredShelter = undefined;
      this.stairTarget = undefined;
    }
    if (shelterId && (this.seesPlayer || this.lastHeard?.shelterId === shelterId)) this.knownShelter = shelterId;
    const alerted = this.seesPlayer || Boolean(this.lastSeen || this.lastHeard || this.knownShelter);
    const waking = alerted && !this.engaged;
    this.engaged = alerted;
    const action = this.actions.get(this.state);
    if (this.state === 'attack' || this.state === 'scratch') {
      this.finishAttack(dt, point, player, delta, distance, physics, doors, context.driving);
      return;
    }
    if ((this.state === 'notice' || this.state === 'recoil') && action.isRunning()) return;
    if (waking) {
      this.play('notice', this.profile === 2 ? 2.85 : 3.3);
      return;
    }
    const inside = doors[0]?.contains?.(this.position);
    if (this.crossingDoor && this.knownShelter && this.approachShelter(dt, point, doors, physics)) return;
    if (inside) this.enteredShelter = shelterId;
    const hint = this.lastSeen?.position ?? this.lastHeard?.position;
    // Inside a known shelter, floor changes get their own route. Stairs
    // remain usable after the first turn hides the player from view.
    const target = this.seesPlayer ? player : hint && new Vector3().fromArray(ecefToThreeLocal(hint,frame));
    if(inside&&target&&!this.seesPlayer&&this.approachStudio(dt,point,target,doors,physics))return;
    if (inside && alerted && (this.stairTarget || target) &&
        this.followStairs(dt, point, target ?? point, doors[0].stairs, physics, doors[0].navigate)) return;
    if(inside&&alerted&&target&&(!this.seesPlayer||distance>2.4)){
      const via=this.route(doors[0].navigate,point,target);
      if(via){
        this.followHint(dt,point,new Vector3().fromArray(via),physics,.07,true);
        return;
      }
    }
    if (this.seesPlayer && distance <= 2.4 && (!shelterId || inside)) {
      this.think(dt, point, player, delta, distance, physics, context.driving);
      return;
    }
    if (this.knownShelter && !inside && this.enteredShelter !== shelterId && doors.length &&
        this.approachShelter(dt, point, doors, physics)) return;
    if (this.seesPlayer) {
      this.think(dt, point, player, delta, distance, physics, context.driving);
      return;
    }
    if (target) this.followHint(dt, point, target, physics);
    else this.play(this.engaged ? this.idle : 'sleep');
  }

  approachStudio(dt,point,target,doors,physics){
    // Use the last perceived position, never a live player location through
    // a closed wall. Exit the current unit before entering another one.
    let gate,leaving=false;
    for(const door of doors){
      if(!door.interior||door.passable||Math.abs(door.threshold[1]-point.y)>.4)continue;
      const here=door.interior(point.toArray());
      if(here===door.interior(target.toArray()))continue;
      if(here||Math.abs(door.threshold[1]-target.y)<.4)gate=door;
      if(here){leaving=true;break;}
    }
    if(!gate)return false;
    const aim=new Vector3().fromArray(gate.threshold);
    if(!reachesPanel(point,gate,physics)){
      const approach=new Vector3().fromArray(leaving?gate.inside:gate.outside);
      const via=this.route(doors[0].navigate,point,approach);
      this.followHint(dt,point,via?approach.fromArray(via):approach,physics,.065,true);
    }else{
      const direction=aim.sub(point);
      this.turnToward(Math.atan2(direction.x,direction.z),dt);
      if(gate.closed&&facing(this.yaw,direction,.78)){
        this.doorStrike=gate.id;
        // A struggle at the panel sustains the memory of the sound,
        // without updating it to the hidden survivor's live position.
        const clue=this.lastSeen??this.lastHeard;
        if(clue)clue.remaining=Math.max(clue.remaining,2.4);
        this.windupHit=false;
        this.play('scratch',1.1);
      }else this.play(this.idle);
    }
    return true;
  }

  approachShelter(dt, point, doors, physics) {
    this.doorDelay = (this.doorDelay ?? 0) - dt;
    if (this.doorDelay <= 0 && !this.crossingDoor) {
      this.doorDelay = .56;
      let nearest = 38;
      let selected;
      const outside = new Vector3();
      for (const door of doors) {
        if(door.interior)continue;
        if(door.window){
          // Opportunistic only. A window never draws a walker across the street.
          if(!door.closed||doorInteriorSide(point,door))continue;
          const d=point.distanceTo(outside.fromArray(door.threshold));
          if(d<nearest&&d<doorReach&&reachesPanel(point,door,physics)){
            nearest=d;
            selected=door.id;
          }
          continue;
        }
        outside.fromArray(door.toe ?? door.outside);
        const distance = Math.hypot(point.x-outside.x,point.z-outside.z) + (door.passable ? 0 : 5);
        if (distance < nearest && (clearPath(point, outside, physics) || distance < 3.8)) {
          nearest = distance;
          selected = door.id;
        }
      }
      this.doorRoute = selected;
    }
    const door = doors.find(door => door.id === this.doorRoute);
    if (!door||door.window&&(!door.closed||!reachesPanel(point,door,physics))) {
      this.crossingDoor = false;
      return false;
    }
    const delta = new Vector3().fromArray(door.threshold).sub(point);
    const reach = Math.hypot(delta.x, delta.z);
    const outside = doorApproach(new Vector3(), door, door.closed ? this.doorOffset : 0);
    if (door.passable ?? !door.closed) {
      const inside = new Vector3().fromArray(door.inside);
      if (reach < 2.4 && doorInteriorSide(point, door) && Math.hypot(point.x-inside.x,point.z-inside.z) < .24) {
        this.crossingDoor = false;
        this.enteredShelter = this.knownShelter;
        return false;
      }
      const entry = new Vector3().fromArray(door.entry ?? door.threshold);
      const toe = new Vector3().fromArray(door.toe ?? door.outside);
      const inward = inside.clone().sub(entry).setY(0).normalize();
      const align = point.clone().sub(entry);
      const depth = align.dot(inward);
      align.addScaledVector(inward,-depth);
      const linedUp = align.setY(0).length() < .26 && depth > -entry.distanceTo(toe)-.24;
      this.crossingDoor = linedUp || depth>=-.10;
      this.followHint(dt, point, depth>=-.10 ? inside : linedUp ? entry : toe, physics, .055, true);
    } else if (reach > doorReach || Math.abs(delta.y) > .44) {
      this.crossingDoor = false;
      const toe = new Vector3().fromArray(door.toe ?? door.outside);
      const align = Math.hypot(point.x-toe.x,point.z-toe.z);
      this.followHint(dt, point, reach < 1.6 || align < .27 ? outside : toe, physics, .065, true);
    } else if (door.closed && !doorInteriorSide(point, door)) {
      this.crossingDoor = false;
      this.turnToward(Math.atan2(delta.x, delta.z), dt);
      if (facing(this.yaw, delta, .78)) {
        this.doorStrike = door.id;
        this.windupHit = false;
        this.play('scratch', 1.1);
      } else {
        this.play(this.idle);
      }
    } else this.play(this.idle);
    return true;
  }

  turnToward(yaw, dt) {
    const remaining = Math.atan2(Math.sin(yaw - this.yaw), Math.cos(yaw - this.yaw));
    const maxRate = this.profile === 2 ? 3.1 : 2.5;
    const target = MathUtils.clamp(remaining * 5, -maxRate, maxRate);
    this.turnRate = MathUtils.damp(this.turnRate, target, 11, dt);
    const turn = Math.sign(remaining) * Math.min(Math.abs(remaining), Math.abs(this.turnRate) * dt);
    if (turn * this.turnRate > 0) this.yaw += turn;
  }

  headingToward(point, delta, distance) {
    if (!this.separate || distance <= 2.1) return Math.atan2(delta.x, delta.z);
    const direction = this.steerDirection.set(delta.x / distance, 0, delta.z / distance);
    this.separate(this, point, direction);
    return Math.atan2(direction.x, direction.z);
  }

  followHint(dt, point, target, physics, stopAt = .8, precise = false) {
    const delta = target.clone().sub(point), distance = Math.hypot(delta.x, delta.z);
    if (distance < stopAt + .015 || Math.abs(delta.y) > (precise ? 4 : 2)) {
      this.play(this.idle);
      return;
    }
    this.turnToward(precise ? Math.atan2(delta.x,delta.z) : this.headingToward(point, delta, distance), dt);
    if (facing(this.yaw, delta, precise ? .94 : .45))
      this.advance(dt, point, physics, distance, false, stopAt, precise ? Math.atan2(delta.x,delta.z) : this.yaw, precise);
    else this.play(this.idle);
  }

  route(navigate,point,target){
    if(!navigate)return;
    const start=this.metrics?performance.now():0;
    const via=navigate(point.toArray(),target.toArray());
    if(this.metrics){this.metrics.routeMs+=performance.now()-start;this.metrics.routeQueries++;}
    return via;
  }

  followStairs(dt, point, player, routes, physics, navigate) {
    if (!routes?.length) return false;
    const vertical = player.y-point.y;
    let task = this.stairTarget;
    if (!task) {
      if (Math.abs(vertical) < .68) return false;
      const direction = Math.sign(vertical);
      let best = Infinity;
      for (let index=0; index<routes.length; index++) {
        const route = routes[index];
        const end = route.length-1;
        const start = direction > 0 ? 0 : end;
        const exit = direction > 0 ? end : 0;
        if ((route[exit][1]-point.y)*direction < .22) continue;
        for (let node=0; node<end; node++) {
          const a = new Vector3().fromArray(route[node]);
          const vector = new Vector3().fromArray(route[node+1]).sub(a);
          const f = MathUtils.clamp(point.clone().sub(a).dot(vector)/vector.lengthSq(),0,1);
          const gap = a.addScaledVector(vector,f).sub(point);
          if (Math.abs(gap.y) > .72) continue;
          const score = gap.lengthSq();
          if (score >= best) continue;
          const step = gap.lengthSq()<.55**2 ? (direction>0 ? node+1 : node) : start;
          if (step === start && Math.abs(route[start][1]-point.y) > .38) continue;
          best = score;
          task = {index,step,direction};
        }
      }
      if (!task) return false;
      this.stairTarget = task;
    }
    const route = routes[task.index];
    if (!route) {
      this.stairTarget = undefined;
      return false;
    }
    const target = new Vector3().fromArray(route[task.step]);
    if (Math.hypot(point.x-target.x,point.z-target.z) < .17 && Math.abs(point.y-target.y) < .33) {
      task.step += task.direction;
      if (task.step < 0 || task.step >= route.length) this.stairTarget = undefined;
      return Boolean(this.stairTarget);
    }
    const first = task.direction>0 ? 0 : route.length-1;
    const via=task.step===first&&this.route(navigate,point,target);
    if(via)target.fromArray(via);
    this.followHint(dt,point,target,physics,.065,task.step!==first||Boolean(via));
    return true;
  }

  finishAttack(dt, point, player, delta, distance, physics, doors, driving) {
    const action = this.actions.get(this.state);
    const scratch = this.state === 'scratch';
    const impact = scratch ? .66 : .60;
    if (!scratch && !this.windupHit && action.time < .35) this.turnToward(Math.atan2(delta.x,delta.z),dt);
    if (!scratch && !this.windupHit && action.time >= .35 && distance > .76 && facing(this.yaw,delta,.85)) {
      const lunge = Math.min(distance-.76,dt*.72);
      const reached = walkZombie(physics,point,Math.sin(this.yaw)*lunge,Math.cos(this.yaw)*lunge);
      if (reached) {
        point.copy(reached);
        delta.subVectors(player,point);
        distance = Math.hypot(delta.x,delta.z);
      }
    }
    if (!this.windupHit && action.time >= impact) {
      this.windupHit = true;
      if (scratch) {
        const door = doors.find(door => door.id === this.doorStrike);
        if (door?.closed && (door.interior?reachesPanel(point,door,physics):!doorInteriorSide(point, door)&&(!door.window||reachesPanel(point,door,physics)))) {
          const target = new Vector3().fromArray(door.threshold).sub(point);
          if (target.length() <= doorReach + .06 && facing(this.yaw, target, .78)){
            door.hit();
            if(this.kind==='brute'&&door.closed)door.hit();
          }
        }
      } else if (!driving && distance <= biteReach + .04 && Math.abs(delta.y) < .64 &&
          facing(this.yaw, delta, .76) && clearPath(point, player, physics, 1.35)) {
        // The native lunge brings the head forward before its contact frame.
        // Include the player's capsule radius when checking the final distance.
        this.head?.getWorldPosition(this.mouth);
        const mouthClose = !this.head || Math.hypot(player.x - this.mouth.x, player.z - this.mouth.z) <= .51;
        if (mouthClose) this.onDamage?.(this.kind==='brute'?26:18, 'bite');
      }
    }
    if (!action.isRunning()) {
      this.doorStrike = undefined;
      this.play(this.idle);
    }
  }

  think(dt, point, player, delta, distance, physics, driving) {
    if (distance > .01) this.turnToward(this.headingToward(point, delta, distance), dt);
    if (!driving && this.biteRecovery <= 0 && distance <= biteReach && Math.abs(delta.y) < .62 &&
        facing(this.yaw, delta, .79) && clearPath(point, player, physics, 1.35)) {
      this.windupHit = false;
      this.biteRecovery = this.profile===2 ? 1.65 : 2.15;
      this.play('attack', this.profile===2 ? 1.13 : .97);
      return;
    }
    if (distance < .8 || !facing(this.yaw, delta, .45)) {
      this.play(this.idle);
      return;
    }
    this.advance(dt, point, physics, distance, this.profile === 2 && distance > 2.8);
  }

  advance(dt, point, physics, distance, chase, stopAt = .8, heading = this.yaw, precise = false) {
    const topSpeed = chase ? this.speed : Math.min(this.speed, 1.48);
    const brake = .36 + .64 * MathUtils.smoothstep(distance, stopAt + .25, stopAt + 1.1);
    const corner = 1 - .26 * MathUtils.smoothstep(Math.abs(this.turnRate), 1.1, 3.1);
    const targetSpeed = (precise ? Math.min(topSpeed,1.12) : topSpeed) * brake * corner;
    const acceleration = this.profile === 2 ? 3.6 : 2.15;
    this.travelRate += MathUtils.clamp(targetSpeed - this.travelRate, -dt * 4.4, dt * acceleration);
    const step = Math.min(this.travelRate * dt, distance - stopAt, .23);
    if (step <= .00001) return;
    let reached = walkZombie(physics,point,Math.sin(heading)*step,Math.cos(heading)*step);
    if (!reached && !precise) {
      const side = (this.serial%2 ? 1 : -1)*.92;
      for (const offset of [side,-side]) {
        reached = walkZombie(physics,point,Math.sin(heading+offset)*step,Math.cos(heading+offset)*step);
        if (reached) break;
      }
    }
    if (!reached) {
      this.travelRate *= .55;
      this.play(this.idle);
      return;
    }
    if (Math.abs(reached.y-point.y) > .20*Math.hypot(reached.x-point.x,reached.z-point.z)) this.onStairs = true;
    point.copy(reached);
    const motion = !this.onStairs && this.profile === 2 && this.travelRate > (this.state === 'chase' ? 1.95 : 2.2)
      ? 'chase' : this.profile === 0 ? 'shamble' : 'stagger';
    this.play(motion);
  }

  strike(pose, frame, physics, armed=false) {
    if (!this.health || !this.position || this.playerDelay > 0) return false;
    const foot = new Vector3().fromArray(pose.foot);
    const target = new Vector3().fromArray(ecefToThreeLocal(this.position, frame));
    const delta = target.clone().sub(foot);
    const yaw = Math.atan2(pose.forward[0], pose.forward[2]);
    if (Math.hypot(delta.x, delta.z) > strikeReach+(armed ? .43 : 0) || Math.abs(delta.y) >= 1 ||
        !facing(yaw, delta, .60) || !clearPath(foot, target, physics)) return false;
    return this.takeHit(armed ? 2 : 1);
  }

  pulse(pose, eye, point, physics) {
    if (!this.health || !this.position || this.playerDelay > 0) return false;
    const player = new Vector3().fromArray(pose.foot);
    player.y += 1.32;
    if (!clearPath(eye, point, physics, 0) || !clearPath(player, point, physics, 0)) return false;
    return this.takeHit(2);
  }

  takeHit(damage) {
    this.playerDelay = .36;
    this.health = Math.max(0, this.health - damage);
    const fall = this.serial%2 ? 'fall-left' : 'fall-right';
    const reaction = this.health ? 'recoil' : this.actions.has(fall) ? fall : 'death';
    this.play(reaction, this.health ? .93+this.profile*.10 : .93+this.profile*.065);
    return true;
  }

  snapshot() {
    if (!this.position) return this.saved;
    const point = ecefToGeodetic(this.position);
    return { longitude: point.longitudeRad * 180 / Math.PI, latitude: point.latitudeRad * 180 / Math.PI, altitudeMeters:point.ellipsoidHeightMeters,
      yaw: Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw)), health: this.health,kind:this.kind };
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    this.model.removeFromParent();
    this.model.traverse(object => { if (object.isSkinnedMesh) object.skeleton.dispose(); });
    for(const material of this.materials.values())material.dispose();
  }
}
