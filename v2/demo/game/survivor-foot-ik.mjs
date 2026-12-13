import { MathUtils, Quaternion, Vector3 } from 'three';
import { bootSoleMarkers } from './foot-contact-shadows.mjs';

const clearance = .023;
const limit = (value, min, max) => MathUtils.clamp(value, min, max);
const smooth = (value, from, to) => MathUtils.smoothstep(value, from, to);
const pointAt = (object, out) => out.setFromMatrixPosition(object.matrixWorld);
const rotateInWorld = (bone, rotation, scratch) => {
  bone.parent.getWorldQuaternion(scratch).invert();
  bone.quaternion.copy(scratch.multiply(rotation));
  bone.updateWorldMatrix(false, true);
};

function makeLeg(model, [side, heel, toe]) {
  const bones = ['UpLeg', 'Leg', 'Foot', 'ToeBase'].map(name => model.getObjectByName(side + name));
  if (bones.some(bone => !bone)) return null;
  const [hip, knee, ankle, forefoot] = bones;
  return {
    hip, knee, ankle, forefoot,
    heelMarker: new Vector3(...heel), toeMarker: new Vector3(...toe),
    original: [new Quaternion(), new Quaternion(), new Quaternion()],
    heel: new Vector3(), toe: new Vector3(), heelGround: new Vector3(), toeGround: new Vector3(),
    heelNormal: new Vector3(), toeNormal: new Vector3(), orientation: new Quaternion(),
    nextGround: new Vector3(), nextNormal: new Vector3(),
    anchor: new Vector3(), supportPoint: new Vector3(), forward: new Vector3(), target: new Vector3(),
    lastHeel: new Vector3(), lastToe: new Vector3(), flatOffset: new Vector3(), flatContact: false,
    lock: false, roll: 0, release: 0, shift: 0, needsSolve: false, turning: 0, support: 0, stepAdaptation: 0, pitch: 0,
    contact: { point: new Vector3(), normal: new Vector3(), planted: false, valid: false, weight: 0 },
  };
}

/**
 * The authored gaits carry the foot through swing. On the way down, the two
 * sole markers find the support surface and the stance foot acquires an anchor
 * in the current terrain frame. The visual solver never moves the capsule.
 */
export class SurvivorFootIK {
  constructor(model, actor) {
    this.actor = actor;
    this.pelvis = model.getObjectByName('Hips');
    this.legs = bootSoleMarkers.map(marker => makeLeg(model, marker)).filter(Boolean);
    this.contacts = this.legs.map(leg => leg.contact);
    this.originalPelvis = new Vector3();
    this.up = new Vector3();
    this.facing = new Vector3();
    this.previousFacing = new Vector3();
    this.body = new Vector3();
    this.hip = new Vector3();
    this.knee = new Vector3();
    this.ankle = new Vector3();
    this.axis = new Vector3();
    this.bend = new Vector3();
    this.scratch = new Vector3();
    this.pivot = new Vector3();
    this.offset = new Vector3();
    this.direction = new Vector3();
    this.treadAxis = new Vector3();
    this.treadPoint = new Vector3();
    this.treadNormal = new Vector3();
    this.solePoint = new Vector3();
    this.wantedKnee = new Vector3();
    this.animatedRotation = new Quaternion();
    this.tilt = new Quaternion();
    this.turn = new Quaternion();
    this.rotation = new Quaternion();
    this.parentRotation = new Quaternion();
    this.worldScale = new Vector3();
    this.pelvisDrop = 0;
  }

  reset() {
    for (const leg of this.legs) {
      leg.lock = false;
      leg.release = 0;
      leg.shift = 0;
      leg.turning = 0;
      leg.support = 0;
      leg.stepAdaptation = 0;
      leg.pitch = 0;
      leg.flatContact = false;
      leg.contact.valid = false;
      leg.contact.planted = false;
      leg.contact.weight = 0;
    }
    this.pelvisDrop = 0;
    this.previousFacing.set(0, 0, 0);
  }

  restore() {
    if (!this.applied) return;
    // AnimationMixer caches identical key values and may skip their writes.
    // Restore the exact pose it produced before solving the next frame.
    this.pelvis.position.copy(this.originalPelvis);
    for (const { hip, knee, ankle, original } of this.legs) {
      hip.quaternion.copy(original[0]);
      knee.quaternion.copy(original[1]);
      ankle.quaternion.copy(original[2]);
    }
    this.applied = false;
  }

  update(dt, { grounded, speed, phase, running, sampleFoot, crouch=0, landing=0, transitionWeight = 0, forwardWalk = 0 }) {
    if (!grounded || !sampleFoot || !this.pelvis || this.legs.length !== 2) {
      this.reset();
      return;
    }
    this.updateLegMatrices(true);
    this.up.set(0, 1, 0).transformDirection(this.actor.matrixWorld);
    pointAt(this.actor, this.body);
    const facing = this.facing.set(0, 0, 1).transformDirection(this.actor.matrixWorld);
    const turnSpeed = dt > 0 && this.previousFacing.lengthSq() > .5 ? facing.angleTo(this.previousFacing) / dt : 0;
    this.previousFacing.copy(facing);
    // Anchor a tight walking turn and a braking stride. Leave the
    // authored straight sprint alone once the two gaits agree.
    const braking=smooth(running,.08,.56)*(1-smooth(speed,2.4,4.2));
    const turnHelp=Math.max(smooth(turnSpeed,.18,1.2),braking);
    const flatWalk = smooth(forwardWalk, .82, .97) * (1 - smooth(turnSpeed, .22, .65));
    this.originalPelvis.copy(this.pelvis.position);
    this.applied = true;
    const motion = smooth(speed, .22, .65);
    const stance = MathUtils.lerp(.52, .23, running);
    const anticipateTreads = speed > .22 && running < .25;
    let drop = 0;
    for (const [index, leg] of this.legs.entries()) {
      leg.original[0].copy(leg.hip.quaternion);
      leg.original[1].copy(leg.knee.quaternion);
      leg.original[2].copy(leg.ankle.quaternion);
      const progress = (phase + 1 - index * .5) % 1;
      const pressure = smooth(progress, 0, .027) * (1 - smooth(progress, stance - .055, stance));
      this.footTarget(leg, sampleFoot, pressure * motion, motion, turnHelp, transitionWeight,
        anticipateTreads, flatWalk, progress, dt);
      if((crouch>0||landing>0)&&!leg.needsSolve){
        leg.target.copy(pointAt(leg.ankle,this.ankle));
        leg.ankle.getWorldQuaternion(leg.orientation);
        leg.needsSolve=true;
      }
      if (!leg.needsSolve) continue;
      const hip = pointAt(leg.hip, this.hip);
      const knee = pointAt(leg.knee, this.knee);
      const ankle = pointAt(leg.ankle, this.ankle);
      const reach = hip.distanceTo(knee) + knee.distanceTo(ankle) - .009;
      const delta = this.axis.subVectors(hip, leg.target);
      const height = delta.dot(this.up);
      const horizontal = delta.addScaledVector(this.up, -height).lengthSq();
      const targetHeight = Math.sqrt(Math.max(.001, reach * reach - horizontal));
      drop = Math.max(drop, height - targetHeight);
    }
    const heightBlend = 1 - Math.exp(-dt * 24);
    this.pelvisDrop += (Math.min(.10, drop) - this.pelvisDrop) * heightBlend;
    const compression=this.pelvisDrop+.316*crouch+.083*landing;
    this.flex=Math.min(1,crouch*1.65+landing*.5);
    if (compression > .0001) {
      const parent = this.pelvis.parent;
      const offset = this.offset.copy(this.up).multiplyScalar(-compression);
      offset.applyQuaternion(parent.getWorldQuaternion(this.parentRotation).invert());
      offset.divide(parent.getWorldScale(this.worldScale));
      this.pelvis.position.add(offset);
      this.updateLegMatrices(false);
    }
    for (const leg of this.legs) {
      if (leg.needsSolve) this.solve(leg);
    }
  }

  updateLegMatrices(parents) {
    this.pelvis.updateWorldMatrix(parents, false);
    for (const { hip } of this.legs) hip.updateWorldMatrix(false, true);
  }

  footTarget(leg, sampleFoot, pressure, motion, turnHelp, transitionWeight, anticipateTreads, flatWalk, progress, dt) {
    const { hip, ankle, forefoot, heel, toe, heelGround, toeGround, heelNormal, toeNormal, contact } = leg;
    heel.copy(leg.heelMarker).applyMatrix4(ankle.matrixWorld);
    toe.copy(leg.toeMarker).applyMatrix4(forefoot.matrixWorld);
    const up = this.up;
    const direction = this.direction.subVectors(toe, heel).projectOnPlane(up).normalize();
    const roll = smooth(this.offset.subVectors(heel, toe).dot(up), -.035, .045);
    const pivot = this.pivot;
    const animated = this.animatedRotation;
    ankle.getWorldQuaternion(animated);
    leg.orientation.copy(animated);
    const offset = this.offset.set(0, 0, 0);
    leg.turning += (turnHelp - leg.turning) * (1 - Math.exp(-dt * 36));
    if (pressure < .04) {
      leg.lock = false;
      leg.release = 0;
      leg.support = 0;
    }
    if (leg.lock) {
      pivot.lerpVectors(heel, toe, leg.roll);
      offset.subVectors(leg.anchor, pivot).projectOnPlane(up);
      const separation = pointAt(hip, this.hip).distanceTo(pointAt(ankle, this.ankle).add(offset));
      const reach = this.hip.distanceTo(pointAt(leg.knee, this.knee)) +
        this.knee.distanceTo(pointAt(ankle, this.ankle));
      const allowed = 1 - Math.max(smooth(separation - reach, -.005, .075), smooth(offset.length(), .16, .44));
      leg.release = Math.max(leg.release, 1 - allowed);
      const assistance = Math.max(leg.turning, leg.stepAdaptation, smooth(transitionWeight,.015,.42));
      // A blend can finish halfway through a stance. Preserve the anchor
      // until the boot actually rolls off or the chain runs out of reach.
      leg.support = Math.max(leg.support, assistance);
      const influence = pressure * (1 - leg.release) * leg.support;
      const yaw = Math.atan2(this.scratch.crossVectors(direction, leg.forward).dot(up), direction.dot(leg.forward));
      this.turn.setFromAxisAngle(up, limit(yaw, -.95, .95) * influence);
      leg.orientation.premultiply(this.turn);
      pivot.sub(this.ankle).applyQuaternion(this.turn).add(this.ankle);
      offset.subVectors(leg.anchor, pivot).projectOnPlane(up).multiplyScalar(influence);
      // The changing reach limit can release a planted boot in one frame.
      // Ease its world-space pivot toward the clip, then lift away naturally.
      if(leg.support>.1 && pressure>.1 && leg.release>0){
        const travel=this.scratch.subVectors(pivot,leg.supportPoint).add(offset).projectOnPlane(up);
        const remaining=travel.length()-dt*(.40+4.*(1.-pressure));
        if(remaining>0)offset.sub(travel.setLength(remaining)).clampLength(0,.27);
      }
      leg.supportPoint.copy(pivot).add(offset);
    }
    // At an edge, try both ends. The forward probe gives the toe enough room
    // to clear a tread at the next animation sample.
    const hasHeel = sampleFoot(this.scratch.copy(heel).add(offset).addScaledVector(direction, -.036), heelGround, heelNormal);
    const toeEdge = anticipateTreads ? .063 : .047;
    const hasToe = sampleFoot(this.scratch.copy(toe).add(offset).addScaledVector(direction, toeEdge), toeGround, toeNormal);
    contact.valid = hasHeel || hasToe;
    contact.planted = false;
    contact.weight = 0;
    leg.needsSolve = false;
    if (!contact.valid) {
      leg.lock = false;
      leg.shift = 0;
      leg.flatContact = false;
      return;
    }
    const surfaceHeight = (ground, normal, at) => this.scratch.subVectors(ground, at).dot(normal) / normal.dot(up);
    const heelLift = hasHeel ? surfaceHeight(heelGround, heelNormal, heel) : -Infinity;
    const toeLift = hasToe ? surfaceHeight(toeGround, toeNormal, toe) : -Infinity;
    const onHeel = heelLift > toeLift;
    const surface = onHeel ? heelGround : toeGround;
    const normal = onHeel ? heelNormal : toeNormal;
    if (!leg.lock && pressure > .12 && Math.max(heelLift, toeLift) > -.075) {
      leg.lock = true;
      leg.roll = roll;
      leg.anchor.lerpVectors(heel, toe, roll);
      leg.supportPoint.copy(leg.anchor);
      leg.forward.copy(direction);
    }
    const oblique = normal.dot(up) < .9988;
    const splitLevel = hasHeel && hasToe && Math.abs(heelGround.dot(up) - toeGround.dot(up)) > .055;
    const aboveFloor = Math.abs(surfaceHeight(surface, normal, this.body)) > .038;
    const stepping = !oblique && (splitLevel || aboveFloor);
    leg.stepAdaptation += ((stepping ? .70 : 0) - leg.stepAdaptation) * (1 - Math.exp(-dt * 16));
    const heelToToe = this.treadAxis.subVectors(toe, heel);
    const heelToeHeight = heelToToe.dot(up);
    const horizontalSpan = Math.sqrt(Math.max(.12 ** 2, heelToToe.lengthSq() - heelToeHeight ** 2));
    const heelToePitch = Math.atan2(heelToeHeight, horizontalSpan);
    const treadPitch = splitLevel
      ? Math.atan2(this.scratch.subVectors(toeGround, heelGround).dot(up), horizontalSpan + .036 + toeEdge)
      : heelToePitch;
    const wantPitch = anticipateTreads ? limit(treadPitch - heelToePitch, -.30, .30) : 0;
    leg.pitch += (wantPitch - leg.pitch) * (1 - Math.exp(-dt * 18));
    let toeAnticipation = 0;
    if (hasToe && anticipateTreads && pressure < .6 && normal.dot(up) > .9988) {
      // Raise the swinging boot a little before its front edge reaches a
      // higher tread. Only shelf-sized rises qualify as a stair nosing.
      const ahead = this.scratch.copy(toe).add(offset).addScaledVector(direction, .12);
      if (sampleFoot(ahead, leg.nextGround, leg.nextNormal) && leg.nextNormal.dot(up) > .9988) {
        const rise = this.scratch.subVectors(leg.nextGround, toeGround).dot(up);
        if (rise > .045 && rise < .24) toeAnticipation = .38 * rise * (1 - smooth(pressure, .19, .6));
      }
    }
    const upper = heelGround.dot(up) > toeGround.dot(up) ? heelGround : toeGround;
    const upperNormal = upper === heelGround ? heelNormal : toeNormal;
    contact.point.copy(splitLevel ? upper : surface);
    contact.normal.copy(splitLevel ? upperNormal : normal);
    contact.weight = pressure;
    contact.planted = leg.lock && leg.release < .3;
    // Keep conforming briefly after both probes leave the higher tread.
    // The animation can still carry the middle of the sole over its edge.
    const adapt = oblique || splitLevel || aboveFloor || leg.stepAdaptation > .015 ||
      toeAnticipation > 0 || transitionWeight > .04 || offset.lengthSq() > 1e-8;
    const planar = hasHeel && hasToe && heelNormal.dot(up) > .9988 && toeNormal.dot(up) > .9988 &&
      Math.abs(this.scratch.subVectors(heelGround, toeGround).dot(up)) < .018;
    if (!adapt && planar && Math.abs(leg.shift) < .0001 && flatWalk > 0 && progress < .585) {
      this.correctFlatContact(leg, roll, progress, flatWalk);
      return;
    }
    leg.flatContact = false;
    if (!adapt && Math.abs(leg.shift) < .0001) return;
    const sitting = Math.max(pressure, 1 - motion);
    // Pitch the boot with the surface at support while keeping the authored
    // heel-to-toe roll. Shape the swing only when there is a step to clear.
    this.tilt.setFromUnitVectors(up, normal).slerp(this.turn.identity(), 1 - sitting);
    leg.orientation.premultiply(this.tilt);
    if (Math.abs(leg.pitch) > .001) {
      this.treadAxis.crossVectors(direction, up).normalize();
      leg.orientation.premultiply(this.tilt.setFromAxisAngle(this.treadAxis, leg.pitch));
    }
    this.rotation.copy(leg.orientation).multiply(animated.invert());
    const anklePoint = pointAt(ankle, this.ankle);
    const liftFor = (ground, normal, marker) => {
      const rotated = this.scratch.subVectors(marker, anklePoint).applyQuaternion(this.rotation).add(anklePoint).add(offset);
      return surfaceHeight(ground, normal, rotated);
    };
    const alignedHeel = hasHeel ? liftFor(heelGround, heelNormal, heel) : -Infinity;
    const alignedToe = hasToe ? liftFor(toeGround, toeNormal, toe) : -Infinity;
    let requiredLift = Math.max(alignedHeel, alignedToe + toeAnticipation);
    if (splitLevel) {
      // Check the part of the tilted sole that spans the nosing. Each end
      // can approach its own tread while the midsole clears the higher edge.
      for (const fraction of [.25, .50, .75]) {
        const probe = this.solePoint.lerpVectors(heel, toe, fraction);
        probe.sub(anklePoint).applyQuaternion(this.rotation).add(anklePoint).add(offset);
        if (sampleFoot(probe, this.treadPoint, this.treadNormal)) {
          requiredLift = Math.max(requiredLift, surfaceHeight(this.treadPoint, this.treadNormal, probe));
        }
      }
      const envelope = Math.max(liftFor(upper, upperNormal, heel), liftFor(upper, upperNormal, toe) + toeAnticipation);
      requiredLift = Math.max(requiredLift + .012, MathUtils.lerp(requiredLift, envelope, .65));
    }
    const lift = limit(requiredLift + clearance, -.28, .34);
    const wanted = adapt ? Math.max(lift, lift * sitting) : 0;
    // Lower an adopted foot gradually as the last contact crosses an edge;
    // a riser can raise it immediately to avoid sinking through the tread.
    leg.shift = Math.max(wanted, leg.shift - dt * 2.4);
    leg.target.copy(anklePoint).add(offset).addScaledVector(up, leg.shift);
    leg.needsSolve = true;
  }

  correctFlatContact(leg, roll, phase, strength) {
    // Measure both frames at the same point along the sole. The point can
    // migrate from heel to toe without treating that roll as shoe drift.
    if (leg.flatContact) {
      const current = this.pivot.lerpVectors(leg.heel, leg.toe, roll);
      const previous = this.scratch.lerpVectors(leg.lastHeel, leg.lastToe, roll);
      leg.flatOffset.sub(current.sub(previous).projectOnPlane(this.up)).clampLength(0, .025);
      const weight = .85 * strength * smooth(phase, 0, .065) * (1 - smooth(phase, .525, .585));
      leg.target.copy(pointAt(leg.ankle, this.ankle)).addScaledVector(leg.flatOffset, weight);
      leg.needsSolve = weight > .001 && leg.flatOffset.lengthSq() > 1e-10;
    } else {
      leg.flatOffset.set(0, 0, 0);
    }
    leg.lastHeel.copy(leg.heel);
    leg.lastToe.copy(leg.toe);
    leg.flatContact = true;
  }

  solve(leg) {
    const { hip, knee, ankle, target, orientation } = leg;
    const hipPoint = pointAt(hip, this.hip);
    const kneePoint = pointAt(knee, this.knee);
    const anklePoint = pointAt(ankle, this.ankle);
    const thigh = hipPoint.distanceTo(kneePoint), shin = kneePoint.distanceTo(anklePoint);
    const axis = this.axis.subVectors(target, hipPoint);
    const distance = limit(axis.length(), Math.abs(thigh - shin) + .002, thigh + shin - .002);
    axis.normalize();
    const bend = this.bend.subVectors(kneePoint, hipPoint).projectOnPlane(axis);
    if(this.flex>0){
      // At rest either knee can be almost straight. Its numerical bend
      // plane is then arbitrary. Guide each knee forward over its own boot.
      const pole=this.scratch.set(leg===this.legs[0]?.24:-.24,0,1)
        .transformDirection(this.actor.matrixWorld).projectOnPlane(axis).normalize();
      bend.normalize().lerp(pole,this.flex);
    }
    if (bend.lengthSq() < 1e-8) bend.set(0, 0, 1).transformDirection(this.actor.matrixWorld).projectOnPlane(axis);
    const along = (thigh * thigh - shin * shin + distance * distance) / (2 * distance);
    const wantedKnee = this.wantedKnee.copy(hipPoint).addScaledVector(axis, along)
      .addScaledVector(bend.normalize(), Math.sqrt(Math.max(0, thigh * thigh - along * along)));
    target.copy(hipPoint).addScaledVector(axis, distance);
    this.aim(hip, knee, wantedKnee);
    this.aim(knee, ankle, target);
    rotateInWorld(ankle, orientation, this.parentRotation);
  }

  aim(bone, child, target) {
    const pivot = pointAt(bone, this.pivot);
    const from = pointAt(child, this.scratch).sub(pivot).normalize();
    const to = this.direction.subVectors(target, pivot).normalize();
    this.rotation.setFromUnitVectors(from, to).multiply(bone.getWorldQuaternion(this.turn));
    rotateInWorld(bone, this.rotation, this.parentRotation);
  }
}
