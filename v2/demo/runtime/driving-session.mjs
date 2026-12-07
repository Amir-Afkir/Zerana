import * as THREE from 'three';
import { MetricPlayer, PLAYER } from '../../src/runtime/metric-player.ts';
import { add, sub, scale, dot, cross, length, unit } from '../../src/physics/geometry.ts';
import { VEHICLE_BODY, vehiclePoint } from '../../src/physics/parking-vehicles.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { frameTransform, transformDirection, transformPoint } from '../../src/geo/floating-origin.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { streamCellKey } from '../../src/streaming/selection.ts';
import { vehicleBatch } from '../render/vehicle-models.mjs';
import { driveStep } from '../../src/runtime/vehicle-motion.ts';

const scheme = new MercatorCellScheme();
const hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
const vertical = [0, 1, 0];
const lerp = (a, b, t) => add(a, scale(sub(b, a), t));

function inFrame(pose, transform) {
  return { ...pose, position: transformPoint(pose.position, transform),
    right: transformDirection(pose.right, transform), up: transformDirection(pose.up, transform),
    forward: transformDirection(pose.forward, transform) };
}

export class DrivingSession {
  constructor(player, district) {
    this.player = player;
    this.district = district;
    this.taken = new Map();
    this.parked = new Map();
  }

  reset() {
    for (const { mesh } of this.taken.values()) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    this.taken.clear();
    this.parked.clear();
    this.active = null;
    this.candidate = null;
    this.nextPrompt = 0;
  }

  prepareParking(detail) {
    const vehicles = [];
    for (const { near, body, vehicles: batch } of detail.trees?.loadLevels ?? []) {
      if (!body) continue;
      for (const [index, vehicle] of batch.entries()) {
        if (this.taken.has(this.id(detail, vehicle))) {
          near.setMatrixAt(index, hiddenMatrix);
          near.instanceMatrix.needsUpdate = true;
        } else vehicles.push(vehicle);
      }
    }
    const anchor = detail.road.bundle.packet.anchor;
    for (const car of this.parked.get(detail.key) ?? []) {
      vehicles.push(inFrame(car.pose, frameTransform(car.anchor, anchor)));
    }
    return vehicles;
  }

  id(detail, vehicle) {
    return `${detail.key}:${vehicle.seed}`;
  }

  assess() {
    const { player, physics } = this.player;
    if (!player?.state.grounded || this.active) return null;
    let best = null, nearest = 2.2;
    const consider = (car, point) => {
      const { width, length: size } = VEHICLE_BODY[car.pose.body];
      const relative = sub(point, car.pose.position);
      const gap = Math.max(0, Math.abs(dot(relative, car.pose.right)) - width / 2);
      const endGap = Math.max(0, Math.abs(dot(relative, car.pose.forward)) - size / 2);
      const score = Math.hypot(gap, endGap, dot(relative, car.pose.up) * 1.8);
      if (score >= nearest) return;
      const side = Math.sign(dot(relative, car.pose.right)) || 1;
      const along = Math.max(-size / 2 - .45, Math.min(size / 2 + .45, dot(relative, car.pose.forward)));
      const to = vehiclePoint(car.pose, [side * (width / 2 + .36), 0, along]);
      const delta = frameTransform(car.anchor, player.frame);
      const foot = ecefToThreeLocal(player.state.ecefPosition, player.frame);
      const access = transformPoint(to, delta);
      const up = transformDirection(vertical, delta);
      const travel = sub(access, foot);
      const move = physics.move({ foot: add(foot, scale(up, .04)), up, radius: PLAYER.radiusMeters,
        height: PLAYER.heightMeters }, sub(travel, scale(up, dot(travel, up))));
      if (move.limited || length(sub(sub(move.position, foot), travel)) > .65) return;
      nearest = score;
      best = { car, side };
    };
    for (const detail of this.district.records.values()) {
      if (detail.stage !== 'ready' || !detail.road.cell.root.visible) continue;
      const anchor = detail.road.bundle.packet.anchor;
      const point = ecefToThreeLocal(player.state.ecefPosition, anchor);
      for (const { near, body, vehicles: batch } of detail.trees?.loadLevels ?? []) {
        if (!body) continue;
        for (const pose of batch) {
          const id = this.id(detail, pose);
          if (!this.taken.has(id)) consider({ id, anchor, pose, near, key: detail.key }, point);
        }
      }
      for (const car of this.parked.get(detail.key) ?? []) consider(car, ecefToThreeLocal(player.state.ecefPosition, car.anchor));
    }
    return best;
  }

  interact() {
    if (this.active) return this.exit();
    const candidate = this.assess();
    if (!candidate) return null;
    const { car, side } = candidate;
    const { player, view } = this.player;
    if (!car.mesh) {
      car.mesh = vehicleBatch(car.near.geometry, car.near.material, [
        { ...car.pose, position: [0, 0, 0], right: [1, 0, 0], up: vertical, forward: [0, 0, 1] },
      ]);
      car.mesh.customDepthMaterial = car.near.customDepthMaterial;
      car.mesh.matrixAutoUpdate = false;
      car.mesh.name = 'drivable-' + car.pose.body;
      view.scene.add(car.mesh);
      this.taken.set(car.id, car);
      delete car.near;
    } else {
      const parked = this.parked.get(car.key);
      parked.delete(car);
      if (!parked.size) this.parked.delete(car.key);
    }
    this.active = { car, side, speed: 0, previous: car.pose, checkpoint: player.state, yaw: 0, pitch: .37 };
    const detail = this.district.records.get(car.key);
    if (detail?.stage === 'ready') this.district.refreshVehicles(detail);
    view.renderer.shadowMap.needsUpdate = true;
    this.player.root.visible = false;
    this.updatePlayer();
    this.player.draw(1);
    this.candidate = null;
    return { action: 'entered' };
  }

  look(yaw, pitch) {
    const active = this.active;
    active.yaw = (active.yaw + yaw) % (2 * Math.PI);
    active.pitch = THREE.MathUtils.clamp(active.pitch + pitch, .08, 1.22);
  }

  exit() {
    const { car, speed, side } = this.active;
    if (Math.abs(speed) > 1) return { action: 'blocked', message: 'Arrête la voiture pour descendre.' };
    const { player, physics } = this.player;
    const { width, length: size } = VEHICLE_BODY[car.pose.body];
    const toWorld = frameTransform(car.anchor, player.frame);
    const up = transformDirection(vertical, toWorld);
    const offsets = [[side, .32], [-side, .32], [side, -.85], [-side, -.85]];
    for (const [doorSide, z] of offsets) {
      const sill = transformPoint(vehiclePoint(car.pose, [doorSide * width / 2, .18, z]), toWorld);
      const delta = transformDirection(scale(car.pose.right, doorSide * .67), toWorld);
      const { position, limited } = physics.move({ foot: sill, up, radius: PLAYER.radiusMeters,
        height: PLAYER.heightMeters }, delta);
      if (limited || length(sub(position, add(sill, delta))) > .12) continue;
      const key = streamCellKey(scheme.getCellAt(ecefToGeodetic(player.state.ecefPosition), this.district.stream.config.level));
      const destination = this.district.records.get(key);
      if (destination?.stage !== 'ready') continue;
      let walking;
      try { walking = new MetricPlayer(threeLocalToEcef(position, player.frame), player.frame, physics, true); }
      catch { continue; }
      const next = ecefToThreeLocal(walking.state.ecefPosition, car.anchor);
      if (Math.abs(dot(sub(next, car.pose.position), car.pose.right)) < width / 2 + PLAYER.radiusMeters ||
          Math.abs(dot(sub(next, car.pose.position), car.pose.forward)) > size / 2) continue;
      walking.look(player.state.headingRad, -.15, true);
      car.key = key;
      let parked = this.parked.get(key);
      if (!parked) this.parked.set(key, parked = new Set());
      parked.add(car);
      this.active = null;
      this.player.touchBrake = false;
      this.player.view.renderer.shadowMap.needsUpdate = true;
      this.district.refreshVehicles(destination);
      this.player.player = walking;
      this.player.root.visible = !this.player.firstPerson;
      this.player.draw(1);
      this.nextPrompt = 0;
      return { action: 'exited' };
    }
    return { action: 'blocked', message: 'Aucun espace libre pour ouvrir une portière.' };
  }

  updatePlayer(dt) {
    const { car, previous, blocked } = this.active;
    const position = threeLocalToEcef(car.pose.position, car.anchor);
    const gravityFrame = createGeoAnchor(ecefToGeodetic(position));
    const forward = transformDirection(car.pose.forward, frameTransform(car.anchor, gravityFrame));
    const last = dt ? threeLocalToEcef(previous.position, car.anchor) : position;
    const velocity = dt ? [(position.xMeters - last.xMeters) / dt, (position.yMeters - last.yMeters) / dt,
      (position.zMeters - last.zMeters) / dt] : [0, 0, 0];
    this.player.player.followVehicle(position, Math.atan2(forward[0], -forward[2]), velocity,
      blocked === 'streaming', blocked === 'obstacle');
  }

  step(dt, input) {
    const active = this.active;
    const { car } = active;
    const { physics, player } = this.player;
    active.previous = car.pose;
    const position = threeLocalToEcef(car.pose.position, car.anchor);
    const gravityFrame = createGeoAnchor(ecefToGeodetic(position));
    const gravityUp = transformDirection(vertical, frameTransform(gravityFrame, player.frame));
    const toWorld = frameTransform(car.anchor, player.frame);
    const pose = inFrame(car.pose, toWorld);
    const next = driveStep(physics, pose, gravityUp, active.speed, input, dt);
    if (next.pose !== pose) {
      car.pose = inFrame(next.pose, frameTransform(player.frame, car.anchor));
    }
    active.speed = next.speed;
    active.blocked = next.blocked;
    this.updatePlayer(dt);
  }

  draw(alpha) {
    const { player, view, physics } = this.player;
    let activePose;
    for (const car of this.taken.values()) {
      const active = car === this.active?.car;
      car.mesh.visible = active || Boolean(this.district.records.get(car.key)?.road.cell.root.visible);
      if (!car.mesh.visible) continue;
      if (!active && car.drawnFrame === player.frame && car.drawnPose === car.pose) continue;
      const pose = inFrame(car.pose, frameTransform(car.anchor, player.frame));
      if (active && this.active.previous !== car.pose) {
        const previous = inFrame(this.active.previous, frameTransform(car.anchor, player.frame));
        pose.position = lerp(previous.position, pose.position, alpha);
        pose.forward = unit(lerp(previous.forward, pose.forward, alpha));
        pose.up = unit(lerp(previous.up, pose.up, alpha));
        pose.right = unit(lerp(previous.right, pose.right, alpha));
      }
      car.mesh.matrix.makeBasis(new THREE.Vector3(...pose.right), new THREE.Vector3(...pose.up),
        new THREE.Vector3(...pose.forward)).setPosition(...pose.position);
      car.mesh.matrixWorldNeedsUpdate = true;
      car.drawnFrame = player.frame;
      car.drawnPose = car.pose;
      if (active) activePose = pose;
    }
    if (activePose) {
      const pose = activePose;
      const up = transformDirection(vertical, frameTransform(createGeoAnchor(ecefToGeodetic(
        player.state.ecefPosition)), player.frame));
      const target = add(pose.position, scale(up, 1.55));
      const { yaw, pitch } = this.active;
      const forward = unit(sub(pose.forward, scale(up, dot(pose.forward, up))));
      const heading = add(scale(forward, Math.cos(yaw)), scale(cross(forward, up), Math.sin(yaw)));
      const offset = add(scale(heading, -7.4 * Math.cos(pitch)), scale(up, 7.4 * Math.sin(pitch)));
      const camera = physics.move({ foot: target, up, height: .3, radius: .15 }, offset);
      const eye = camera.position;
      view.camera.up.fromArray(up);
      view.camera.position.fromArray(eye);
      view.controls.target.fromArray(target);
      view.camera.lookAt(view.controls.target);
      view.camera.updateMatrixWorld(true);
      return { foot: pose.position, footEcef: threeLocalToEcef(pose.position, player.frame), up,
        forward: pose.forward, target, eye, eyeEcef: threeLocalToEcef(eye, player.frame) };
    }
    return null;
  }

  status() {
    const now = performance.now();
    if (!this.active && now >= (this.nextPrompt ?? 0)) {
      this.nextPrompt = now + 130;
      this.candidate = this.assess();
    }
    return { driving: Boolean(this.active), nearby: Boolean(this.candidate),
      speedKmh: Math.round(Math.abs(this.active?.speed ?? 0) * 3.6), blocked: this.active?.blocked ?? null };
  }
}
