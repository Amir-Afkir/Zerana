import { AnimationMixer, LoopOnce, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { ecefToGeodetic, geodeticToEcef } from '../../src/geo/ecef.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { degrees } from '../../src/geo/units.ts';

const modelUrl = new URL('../assets/characters/zombie-01.glb', import.meta.url).href;
const clips = ['sleep', 'walk', 'attack', 'death'];
const up = [0, 1, 0];
const radius = .28;
const height = 1.65;
const zone = 14;
const reach = 1.45;
const impactTime = .60;
const maxHealth = 3;
const strikeReach = 2.25;
const spawnOffsets = [0, .35, -.35, .7, -.7, 1.15, -1.15, Math.PI];
let modelPromise;

export async function loadZombie() {
  modelPromise ??= new GLTFLoader().loadAsync(modelUrl).catch(error => {
    modelPromise = undefined;
    throw error;
  });
  const { scene, animations } = await modelPromise;
  if (!clips.every(name => animations.some(clip => clip.name === name))) throw new Error('ZOMBIE_ANIMATIONS_MISSING');
  return { scene, animations };
}

function capsule(foot, bodyRadius = radius, bodyHeight = height) {
  return { foot: foot.toArray(), up, radius: bodyRadius, height: bodyHeight };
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

export class ZombieEncounter {
  constructor({ scene, animations }, parent, saved, onDamage, serial = 0) {
    this.model = clone(scene);
    this.model.name = 'Zombie 01';
    this.model.visible = false;
    this.model.traverse(object => {
      if (object.isSkinnedMesh) {
        // The fall extends outside the mesh's standing bind pose.
        object.frustumCulled = false;
        object.receiveShadow = true;
      }
    });
    parent.add(this.model);
    this.mixer = new AnimationMixer(this.model);
    this.actions = new Map(animations.map(clip => [clip.name, this.mixer.clipAction(clip)]));
    for (const name of ['attack', 'death']) {
      const action = this.actions.get(name);
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
    }
    this.saved = saved;
    this.onDamage = onDamage;
    this.serial = serial;
    this.speed = .95 + serial % 3 * .20;
    this.health = saved?.health ?? maxHealth;
    this.yaw = saved?.yaw ?? 0;
    this.spawnDelay = 0;
    this.playerDelay = 0;
    this.windupHit = false;
    this.engaged = false;
  }

  play(name) {
    if (this.state === name) return;
    const previous = this.actions.get(this.state);
    this.state = name;
    const action = this.actions.get(name);
    action.reset().setEffectiveTimeScale(name==='walk' ? this.speed/.72 : 1).setEffectiveWeight(1).play();
    if (previous) action.crossFadeFrom(previous, name === 'attack' ? .12 : .18, false);
  }

  spawn(dt, foot, pose, frame, physics, entry) {
    this.spawnDelay -= dt;
    if (this.spawnDelay > 0) return false;
    this.spawnDelay = .45;
    let point;
    if (this.saved) {
      const elevation = ecefToGeodetic(pose.footEcef).ellipsoidHeightMeters;
      const { longitude, latitude } = this.saved;
      const origin = geodeticToEcef(geodeticDegrees(degrees(longitude), degrees(latitude), elevation));
      const candidate = new Vector3().fromArray(ecefToThreeLocal(origin, frame));
      if (candidate.distanceToSquared(foot) < 70 ** 2) point = ground(candidate, physics, 18, 18);
    }
    if (!point && this.health && entry) {
      for (const [x,z] of [[0,0],[1.7,-1.7],[-1.7,1.7],[3,0],[0,3],[-3,0],[0,-3]]) {
        const candidate=new Vector3(entry.position[0]+x,entry.position[1],entry.position[2]+z);
        const landing=ground(candidate,physics,2,2);
        if (!landing || !fits(landing,physics)) continue;
        point=landing;
        this.patrol=entry.target;
        const target=ecefToThreeLocal(this.patrol,frame);
        this.yaw=Math.atan2(target[0]-point.x,target[2]-point.z);
        break;
      }
    }
    if (!point && !this.saved) {
      const ahead = Math.atan2(pose.forward[0], pose.forward[2]);
      for (const angle of spawnOffsets) {
        const yaw = ahead + angle + (this.serial % 2 ? Math.PI : 0);
        const distance = 9 + this.serial % 3 * 1.3;
        const candidate = foot.clone().add(new Vector3(Math.sin(yaw) * distance, 0, Math.cos(yaw) * distance));
        point = ground(candidate, physics, 2, 2);
        if (point && clearPath(foot, point, physics) && fits(point, physics)) {
          this.yaw = yaw + Math.PI + .35;
          break;
        }
        point = null;
      }
    }
    if (!point || (this.saved && !fits(point, physics))) return false;
    this.position = threeLocalToEcef(point.toArray(), frame);
    this.play(this.health ? 'sleep' : 'death');
    if (!this.health) this.mixer.update(this.actions.get('death').getClip().duration);
    return true;
  }

  disturb(position) { this.noise={position,remaining:7}; }

  update(dt, pose, frame, physics, entry) {
    dt = Math.min(dt, .08);
    const player = new Vector3().fromArray(pose.foot);
    if (!this.position && !this.spawn(dt, player, pose, frame, physics, entry)) return;
    const point = new Vector3().fromArray(ecefToThreeLocal(this.position, frame));
    const delta = player.clone().sub(point);
    const distance = Math.hypot(delta.x, delta.z);
    this.model.visible = distance < 70 && Math.abs(delta.y) < 20;
    if (!this.model.visible) return;
    this.playerDelay = Math.max(0, this.playerDelay - dt);
    this.mixer.update(dt);
    if (this.noise && (this.noise.remaining-=dt)<=0) this.noise=undefined;
    if (this.health && dt > 0) {
      const notice = this.noise && new Vector3().fromArray(ecefToThreeLocal(this.noise.position,frame));
      const heard = notice?.distanceTo(point) < 19;
      const visible = !entry || distance<zone && Math.abs(delta.y)<2 && clearPath(point,player,physics);
      const destination=heard ? notice : !visible && this.patrol ? new Vector3().fromArray(ecefToThreeLocal(this.patrol,frame)) : undefined;
      if (destination && this.state!=='attack') this.followHint(dt,point,destination,physics);
      else if (visible || this.state==='attack') this.think(dt, point, player, delta, distance, physics);
      else this.play('sleep');
    }
    this.position = threeLocalToEcef(point.toArray(), frame);
    this.model.position.copy(point);
    this.model.rotation.y = this.yaw;
  }

  followHint(dt,point,target,physics) {
    const delta=target.clone().sub(point), distance=Math.hypot(delta.x,delta.z);
    if (distance<1 || Math.abs(delta.y)>2) { this.play('sleep'); return; }
    const yaw=Math.atan2(delta.x,delta.z), turn=Math.atan2(Math.sin(yaw-this.yaw),Math.cos(yaw-this.yaw));
    this.yaw+=Math.max(-3*dt,Math.min(3*dt,turn));
    if (facing(this.yaw,delta,.45)) this.advance(dt,point,physics,distance);
    else this.play('sleep');
  }

  think(dt, point, player, delta, distance, physics) {
    if (this.state === 'attack') {
      const action = this.actions.get('attack');
      if (!this.windupHit && action.time >= impactTime) {
        this.windupHit = true;
        if (distance <= reach && Math.abs(delta.y) < 1 && facing(this.yaw, delta, .70) && clearPath(point, player, physics)) {
          this.onDamage?.(20);
        }
      }
      if (action.isRunning()) return;
      this.play('sleep');
      return;
    }
    if (distance > (this.engaged ? zone + 3 : zone) || Math.abs(delta.y) >= 2) {
      this.engaged = false;
      this.play('sleep');
      return;
    }
    this.engaged = true;
    if (distance > .01) {
      const target = Math.atan2(delta.x, delta.z);
      const turn = Math.atan2(Math.sin(target - this.yaw), Math.cos(target - this.yaw));
      this.yaw += Math.max(-3 * dt, Math.min(3 * dt, turn));
    }
    if (distance <= reach && Math.abs(delta.y) < 1 && facing(this.yaw, delta, .70) && clearPath(point, player, physics)) {
      this.windupHit = false;
      this.play('attack');
      return;
    }
    if (distance < .8 || !facing(this.yaw, delta, .45)) {
      this.play('sleep');
      return;
    }
    this.advance(dt, point, physics, distance);
  }

  advance(dt, point, physics, distance) {
    const step = Math.min(this.speed * dt, distance - .8);
    const offset = new Vector3(Math.sin(this.yaw) * step, .15, Math.cos(this.yaw) * step);
    const target = ground(point.clone().add(offset), physics, .08, .50);
    if (!target || target.distanceToSquared(point) > .27 ** 2) {
      this.play('sleep');
      return;
    }
    const lifted = physics.move(capsule(point), [0, .17, 0]);
    const from = new Vector3().fromArray(lifted.position);
    const across = physics.move(capsule(from), [offset.x, 0, offset.z]);
    const reached = new Vector3().fromArray(across.position);
    const traveled = Math.hypot(reached.x - point.x, reached.z - point.z);
    const floor = ground(reached, physics, .04, .50);
    if (lifted.limited || across.limited || !floor || Math.abs(floor.y - point.y) > .25 || traveled < step * .15) {
      this.play('sleep');
      return;
    }
    const seated = physics.move(capsule(reached), [0, floor.y - reached.y, 0]);
    if (seated.limited || Math.abs(seated.position[1] - floor.y) > .02) {
      this.play('sleep');
      return;
    }
    point.fromArray(seated.position);
    this.play('walk');
  }

  strike(pose, frame, physics, armed=false) {
    if (!this.health || !this.position || this.playerDelay > 0) return false;
    this.playerDelay = .42;
    const foot = new Vector3().fromArray(pose.foot);
    const target = new Vector3().fromArray(ecefToThreeLocal(this.position, frame));
    const delta = target.clone().sub(foot);
    const yaw = Math.atan2(pose.forward[0], pose.forward[2]);
    if (Math.hypot(delta.x, delta.z) > strikeReach+(armed ? .43 : 0) || Math.abs(delta.y) >= 1 ||
        !facing(yaw, delta, .60) || !clearPath(foot, target, physics)) return false;
    this.health = Math.max(0,this.health-(armed?2:1));
    if (!this.health) this.play('death');
    return true;
  }

  snapshot() {
    if (!this.position) return this.saved;
    const point = ecefToGeodetic(this.position);
    return { longitude: point.longitudeRad * 180 / Math.PI, latitude: point.latitudeRad * 180 / Math.PI,
      yaw: Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw)), health: this.health };
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    this.model.removeFromParent();
    this.model.traverse(object => { if (object.isSkinnedMesh) object.skeleton.dispose(); });
  }
}
