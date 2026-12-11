import { ZombieEncounter } from './zombie.mjs';

const spawnInterval = 5;

export class NightHunt {
  constructor(template, scene, saved, onDamage) {
    this.template = template;
    this.scene = scene;
    this.saved = saved;
    this.onDamage = onDamage;
    this.encounters = [];
    this.cycle = -1;
    this.serial = 0;
  }

  update(dt, cycle, pose, frame, physics, entry, driving) {
    if (this.cycle !== cycle) {
      this.clear();
      this.cycle = cycle;
    }
    this.cooldown = Math.max(0, (this.cooldown ?? 0) - dt);
    this.damageDelay = Math.max(0, (this.damageDelay ?? 0) - dt);
    this.nextSpawn = (this.nextSpawn ?? 0) - dt;
    this.driving = driving;
    for (const encounter of this.encounters) {
      encounter.update(dt, pose, frame, physics, entry);
      if ((!encounter.health || !encounter.model.visible) &&
          (encounter.retireIn = (encounter.retireIn ?? 5) - dt) <= 0) encounter.dispose();
      else if(encounter.health&&encounter.model.visible)encounter.retireIn=undefined;
    }
    this.encounters = this.encounters.filter(encounter => encounter.model.parent);
    const limit = entry ? 1 : 3;
    if (!driving && this.nextSpawn <= 0 && this.encounters.length < limit) {
      this.nextSpawn = spawnInterval;
      const saved = this.saved?.health ? this.saved : undefined;
      this.saved = undefined;
      this.encounters.push(new ZombieEncounter(this.template, this.scene, saved, amount => {
        if (this.damageDelay || this.driving) return;
        this.damageDelay = 1.1;
        this.onDamage?.(amount);
      }, this.serial++));
    }
  }

  get nearest() {
    return this.encounters.find(encounter => encounter.health && encounter.model.visible)?.position;
  }

  disturb(position) {
    for (const encounter of this.encounters) encounter.disturb(position);
  }

  strike(pose, frame, physics, armed) {
    if (this.cooldown || this.driving) return null;
    this.cooldown = armed ? .52 : .38;
    const targets = this.encounters.filter(encounter => encounter.health && encounter.model.visible);
    targets.sort((a,b) => a.model.position.distanceToSquared({x:pose.foot[0],y:pose.foot[1],z:pose.foot[2]}) -
      b.model.position.distanceToSquared({x:pose.foot[0],y:pose.foot[1],z:pose.foot[2]}));
    for (const encounter of targets) {
      if (encounter.strike(pose,frame,physics,armed)) return {killed:!encounter.health};
    }
    return {missed:true};
  }

  snapshot() {
    return this.encounters.find(encounter => encounter.health && encounter.position)?.snapshot() ?? this.saved;
  }

  clear() {
    for (const encounter of this.encounters) encounter.dispose();
    this.encounters.length = 0;
    this.nextSpawn = 0;
  }
}
