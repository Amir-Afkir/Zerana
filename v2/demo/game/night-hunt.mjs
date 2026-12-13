import { Frustum, Matrix4, Ray, Sphere, Vector3 } from 'three';
import { NightShadows } from '../render/night-shadows.mjs';
import { CarAlarm } from './car-alarm.mjs';
import { ZombieEncounter } from './zombie.mjs';
import { ZombieSunBurn } from './zombie-sun-burn.mjs';
import { streetAmbush } from './street-ambush.mjs';
import { Sectors,archetype } from './sector-horde.mjs';
import { CYCLE_SECONDS } from './shelter-state.mjs';

const spawnInterval = 1.4;
const outdoorLimit = 12;
const indoorLimit = 8;
const burnLeadSeconds = 4;
const moveSampleSeconds = .24;
const pulseRange = 32;

function pulseCandidates(targets, pose, camera) {
  const player = new Vector3().fromArray(pose.foot);
  const forward = new Vector3().fromArray(pose.forward);
  const eye = camera ? camera.getWorldPosition(new Vector3()) : new Vector3().fromArray(pose.eye ?? pose.foot);
  if (!camera && !pose.eye) eye.y += 1.32;
  const direction = camera ? camera.getWorldDirection(new Vector3()) :
    pose.target ? new Vector3().fromArray(pose.target).sub(eye).normalize() : forward;
  const shoulder = Math.abs((eye.x - player.x) * forward.z - (eye.z - player.z) * forward.x);
  const ray = new Ray(eye, direction);
  const delta = new Vector3(), lower = new Vector3(), upper = new Vector3();
  const candidates = [];
  for (const encounter of targets) {
    const foot = encounter.model.position;
    delta.subVectors(foot, player);
    const range = delta.length();
    if (range > pulseRange || delta.dot(forward) <= 0) continue;
    lower.copy(foot).y += .38;
    upper.copy(foot).y += 1.48;
    const point = new Vector3();
    const distance = Math.sqrt(Math.max(0, ray.distanceSqToSegment(lower, upper, undefined, point)));
    const depth = delta.subVectors(point, eye).dot(direction);
    const shoulderAssist = Math.min(.72, shoulder) * Math.max(0, 3 - range) * .15;
    const error = Math.max(0, distance - .34 - shoulderAssist);
    if (depth <= 0 || error > .05 + depth * .016) continue;
    candidates.push({ encounter, point, depth, error: error / depth });
  }
  candidates.sort((first, second) => first.error - second.error || first.depth - second.depth);
  return { eye, candidates };
}

export class NightHunt {
  constructor(template, scene, saved, onDamage, onNotice, onAlarm) {
    this.onAlarm=onAlarm;
    this.alarm=new CarAlarm();
    this.template = template;
    this.scene = scene;
    this.saved = saved;
    this.onDamage = onDamage;
    this.onNotice = onNotice;
    this.encounters = [];
    this.cycle = -1;
    this.serial = 0;
    if(import.meta.env?.MODE==='driving-benchmark'){
      this.profileCost={updates:0,perceptionMs:0,animationMs:0,navigationMs:0,collisionMs:0,collisionQueries:0,routeMs:0,routeQueries:0};
    }
    this.nextSpawn = 0;
    this.cooldown = 0;
    this.burn = new ZombieSunBurn(scene);
    this.frustum = new Frustum();
    this.projection = new Matrix4();
    this.spawnBounds = new Sphere();
    this.canSpawn = (point, covered) => {
      if (!covered && !this.offCamera(point, 1.45)) return false;
      return this.encounters.every(encounter => !encounter.position ||
        encounter.model.position.distanceToSquared(point) > 3.2 ** 2);
    };
    this.separate = (encounter, point, direction) => {
      const sideX = direction.z, sideZ = -direction.x;
      let sideways = 0;
      for (const neighbor of this.encounters) {
        if (neighbor === encounter || !neighbor.position || !neighbor.health || !neighbor.model.visible) continue;
        const dx = point.x - neighbor.model.position.x, dz = point.z - neighbor.model.position.z;
        const distance = Math.hypot(dx, dz);
        if (distance >= 1.1 || Math.abs(point.y - neighbor.model.position.y) > 1.1) continue;
        const side = sideX * dx + sideZ * dz;
        const turn = Math.abs(side) > .035 ? Math.sign(side) : neighbor.serial < encounter.serial ? 1 : -1;
        sideways += turn * (1 - distance / 1.1) * .52;
      }
      sideways = Math.max(-.45, Math.min(.45, sideways));
      direction.x += sideX * sideways;
      direction.z += sideZ * sideways;
      return direction.normalize();
    };
  }

  update(dt, clock, pose, frame, physics, { camera, doors, driving, grounded, records, roads, reveal, street, stealth=0, hearing = 1, sight = 1, seed = 0 }) {
    dt = Math.min(dt, .08);
    if (clock.phase !== 'night' || clock.time >= CYCLE_SECONDS - burnLeadSeconds) {
      if(this.shadows)this.shadows.mesh.visible=false;
      if(street?.state.expedition)delete street.state.expedition.sectors;
      this.sectors=undefined;
      this.outsideNight(dt, frame);
      return;
    }
    if (this.cycle !== clock.cycle) {
      this.clear();
      this.cycle = clock.cycle;
    }
    const day=clock.cycle+1,expedition=street?.state.expedition;
    this.sectors??=new Sectors(day,pose.footEcef,expedition?.journal?.outcome,expedition?.sectors);
    this.sectors.tick(dt,pose.footEcef);
    if(expedition)expedition.sectors=this.sectors;
    this.quiet=stealth;
    this.hearing=hearing;
    this.driving = Boolean(driving);
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.noticeDelay = Math.max(0, this.noticeDelay - dt);
    this.nextSpawn -= dt;
    this.shelterId = doors[0]?.building;
    this.sampleMovement(dt, pose.footEcef, grounded, driving);
    if(street){
      const alarm=this.alarm.update(dt,clock,pose,frame,physics,camera,records,street.cars,street.state,
        !driving&&grounded&&!street.inside&&street.speed>3.6,this.onAlarm);
      if(alarm)for(const zombie of this.encounters)zombie.disturb(alarm,38*this.hearing);
    }
    const wave=day%7===0||day===22;
    const limit = this.shelterId ? indoorLimit+(wave?3:0) : outdoorLimit+(wave?4:0);
    const maySpawn = !driving || Math.abs(driving.speed) <= 16;
    const queueSpawn = maySpawn && this.encounters.length < limit && this.nextSpawn <= 0;
    const recycle = this.nextSpawn <= 0 && this.encounters.length >= limit;
    const checkCamera = queueSpawn || recycle || this.encounters.some(encounter => !encounter.position || !encounter.health);
    if (checkCamera) {
      camera.updateWorldMatrix(true,false);
      this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    }
    if (queueSpawn) {
      const ticket=this.sectors.take(pose.footEcef);
      if(ticket){
        this.queueEncounter(ticket,day);
        if(wave)this.nextSpawn=.78;
      }else this.nextSpawn=.75;
    }
    // Benchmarks alone time the narrow phase. Never wrap the live physics
    // object in production or include the player's movement in AI costs.
    const metrics=this.profileCost;
    if(metrics&&this.measuredWorld!==physics){
      this.measuredWorld=physics;
      this.probe={};
      for(const key of ['move','raycast','raycastFootSupport','hasSupport']){
        if(!physics[key])continue;
        this.probe[key]=(...args)=>{
          const start=performance.now();
          const result=physics[key](...args);
          metrics.collisionMs+=performance.now()-start;
          metrics.collisionQueries++;
          return result;
        };
      }
    }
    const context = { metrics:this.profileCost,sight:sight*(1-.28*stealth), canSpawn: this.canSpawn, separate: this.separate, doors, shelterId: this.shelterId, driving:this.driving };
    if (records && checkCamera) {
      context.street = serial => streetAmbush(records, frame, pose, camera, serial + seed + clock.cycle, reveal, roads);
    }
    for (const encounter of this.encounters) {
      const sleeping = !encounter.engaged;
      encounter.update(dt, pose, frame, this.probe??physics, context);
      if(!encounter.health)this.sectors.release(encounter.ticket,true);
      let calling=false;
      if(encounter.kind==='screamer'&&encounter.engaged&&encounter.health&&encounter.position){
        encounter.callIn=(encounter.callIn??0)-dt;
        if(encounter.callIn<=0){
          encounter.callIn=12;
          calling=true;
          for(const other of this.encounters)if(other!==encounter)other.disturb(encounter.position,34*hearing);
        }
      }
      // The alarm is the sound that alerted the group. It has priority
      // over individual wake-up grunts, even if the player is upstairs.
      if(this.onNotice&&encounter.health&&(calling||(sleeping&&encounter.engaged&&!this.noticeDelay))){
        const point=encounter.model.position;
        const origin=[pose.foot[0],pose.foot[1]+1.42,pose.foot[2]];
        const x=point.x-origin[0],y=point.y+(encounter.kind==='crawler'?.44:1.36)-origin[1],z=point.z-origin[2];
        const range=Math.hypot(x,y,z);
        if(range<(calling?34:16)){
          camera.updateWorldMatrix(true,false);
          const m=camera.matrixWorld.elements,scale=Math.max(.01,range);
          // Keep the horizon level when the camera pitches up or down.
          const width=Math.hypot(m[0],m[2])||1;
          const pan=(x*m[0]+z*m[2])/(width*scale);
          const depth=(z*m[0]-x*m[2])/(width*scale);
          const occluded=range>.5&&Boolean(physics.raycast?.(origin,[x,y,z],range-.26));
          this.onNotice(pan,range,encounter.profile,depth,occluded,encounter.kind,y/scale);
          this.noticeDelay=.9;
        }
      }
      // A pending spawn can wait for a camera pan or more streamed ground.
      if (!encounter.position) encounter.retireIn = (encounter.retireIn ?? 7) - dt;
      else if (!encounter.health || !encounter.model.visible) {
        encounter.retireIn = (encounter.retireIn ?? 6.5) - dt;
      } else encounter.retireIn = undefined;
    }
    if(street?.field&&this.encounters.length){
      this.shadows??=new NightShadows(this.scene);
      this.shadows.update(this.encounters,street.field,physics);
    }else if(this.shadows)this.shadows.mesh.visible=false;
    // Hand actors back to the coarse sector even if a chase took them
    // out of simulation range before the last sighting could expire.
    // Free slots for the next block without removing visible sleepers.
    if (recycle) this.nextSpawn = .65;
    this.encounters = this.encounters.filter(encounter => {
      if(encounter.position&&encounter.health&&!encounter.model.visible&&
          encounter.model.position.distanceToSquared(this.spawnBounds.center.set(...pose.foot))>80**2){
        this.sectors.release(encounter.ticket,false,encounter.position);
        encounter.dispose();
        return false;
      }
      if (recycle && encounter.state === 'sleep' && !encounter.engaged && encounter.position) {
        const {x,z} = encounter.model.position;
        if ((x-pose.foot[0])**2 + (z-pose.foot[2])**2 > 38**2 && this.offCamera(encounter.model.position,1.45)) {
          this.sectors.release(encounter.ticket,false,encounter.position);
          encounter.dispose();
          return false;
        }
      }
      if (!(encounter.retireIn <= 0)) return true;
      if (encounter.position && encounter.model.visible && !this.offCamera(encounter.model.position)) return true;
      this.sectors.release(encounter.ticket,!encounter.health,encounter.position);
      encounter.dispose();
      return false;
    });
  }

  offCamera(point, margin = 1.2) {
    this.spawnBounds.center.set(point.x, point.y + .9, point.z);
    this.spawnBounds.radius = margin;
    return !this.frustum.intersectsSphere(this.spawnBounds);
  }

  queueEncounter(ticket,day=1) {
    this.nextSpawn = spawnInterval;
    const saved = this.saved?.health ? this.saved : undefined;
    this.saved = undefined;
    const encounter=new ZombieEncounter(this.template, this.scene, saved, (amount, cause) => {
      if (this.driving) return;
      this.onDamage?.(amount, cause);
    }, this.serial,archetype(day,this.serial++));
    encounter.ticket=ticket;
    this.encounters.push(encounter);
  }

  sampleMovement(dt, position, grounded, driving) {
    const previous = this.noiseSample;
    const landed = !driving && grounded && this.wasGrounded === false;
    this.wasGrounded = grounded;
    if (landed) this.disturb(position, 12);
    if (!previous) {
      this.noiseSample = { position, elapsed: 0 };
      return;
    }
    previous.elapsed += dt;
    if (previous.elapsed < (driving ? .55 : moveSampleSeconds)) return;
    const speed = Math.hypot(position.xMeters - previous.position.xMeters,
      position.yMeters - previous.position.yMeters, position.zMeters - previous.position.zMeters) / previous.elapsed;
    this.noiseSample = { position, elapsed: 0 };
    if (driving) {
      const throttle = Math.abs(driving.input?.forward ?? 0);
      this.disturb(position, Math.min(37, 8 + Math.abs(driving.speed) * 1.15 + throttle * 9));
    } else if (grounded && speed > .35) {
      this.disturb(position, (speed > 2.4 ? Math.min(19, 9 + speed * 1.7) : 4 + speed * 2)*(1-.59*(this.quiet??0)));
    }
  }

  outsideNight(dt, frame) {
    if (!this.burning && this.encounters.length) {
      this.burning = true;
      const burning = this.burn.start(this.encounters);
      for (const encounter of this.encounters) if (!burning.includes(encounter)) encounter.dispose();
      this.encounters = burning;
    }
    if (!this.burning) return;
    const finished = this.burn.update(dt, frame);
    if (!finished.length) return;
    for (const encounter of finished) encounter.dispose();
    this.encounters = this.encounters.filter(encounter => !finished.includes(encounter));
  }

  get doorOccupants() {
    return this.encounters.filter(encounter => encounter.health && encounter.model.visible && encounter.position)
      .map(encounter => encounter.position);
  }

  disturb(position, radius = 19, sourceDoor) {
    if (this.burning) return;
    for (const encounter of this.encounters) {
      // A walker hears other doors but its own blows should not replace
      // the last sound inside the apartment with the middle of the jamb.
      if(sourceDoor&&encounter.doorStrike===sourceDoor)continue;
      encounter.disturb(position, radius*(this.hearing??1), this.shelterId);
    }
  }

  strike(pose, frame, physics, equipped, camera) {
    if (this.cooldown || this.driving || this.burning) return null;
    const bat = equipped === 'bat' || equipped === true;
    const pulse = equipped === 'pulse';
    this.cooldown = pulse ? .40 : bat ? .52 : .38;
    this.disturb(pose.footEcef, pulse ? 36 : bat ? 9 : 5);
    const targets = this.encounters.filter(encounter => encounter.health && encounter.model.visible);
    let target, hits = 0, kills = 0;
    if (pulse) {
      const { eye, candidates } = pulseCandidates(targets, pose, camera);
      for (const { encounter, point } of candidates) {
        if (!encounter.pulse(pose, eye, point, physics)) continue;
        target = point;
        hits = 1;
        kills = Number(!encounter.health);
        break;
      }
    } else {
      const foot = new Vector3().fromArray(pose.foot);
      targets.sort((first, second) => first.model.position.distanceToSquared(foot) - second.model.position.distanceToSquared(foot));
      for (const encounter of targets) {
        if (!encounter.strike(pose, frame, physics, bat)) continue;
        target ??= encounter.model.position.clone().add(new Vector3(0, 1.08, 0));
        hits++;
        if (!encounter.health) kills++;
        if (!bat || hits >= 3) break;
      }
    }
    if(kills)for(const e of targets)if(!e.health)this.sectors?.release(e.ticket,true);
    return { missed: !hits, killed: kills > 0, hits, kills, cooldown: this.cooldown, target };
  }

  snapshot() {
    if (this.burning) return undefined;
    return this.encounters.find(encounter => encounter.health && encounter.position)?.snapshot() ?? this.saved;
  }

  clear() {
    this.alarm=new CarAlarm();
    if(this.shadows)this.shadows.mesh.visible=false;
    this.burn.clear();
    this.sectors=undefined;
    for (const encounter of this.encounters) encounter.dispose();
    this.encounters.length = 0;
    this.burning = false;
    this.cooldown = 0;
    this.nextSpawn = 0;
    this.noticeDelay = 0;
    this.noiseSample = undefined;
    this.wasGrounded = undefined;
  }

  dispose() {
    this.clear();
    this.shadows?.dispose();
    this.burn.dispose();
  }
}
