import { MathUtils, Quaternion, Vector3 } from 'three';

const up = [0, 1, 0];
const down = [0, -1, 0];
const smooth = (value, min, max) => MathUtils.smoothstep(value, min, max);
const limit = (value, min, max) => MathUtils.clamp(value, min, max);
const pointAt = (bone, target) => target.setFromMatrixPosition(bone.matrixWorld);
const cycle = value => value - Math.floor(value);

// Sole points in the two ankle frames, measured on the weighted boot vertices.
const markers = {
  left: [[.025, .014, -.102], [-.038, .232, -.052]],
  right: [[.026, .010, -.072], [.036, .202, -.038]],
};

function makeLeg(model, side) {
  const name = side[0].toUpperCase() + side.slice(1);
  const hip = model.getObjectByName(name + 'UpperLeg');
  const knee = model.getObjectByName(name + 'LowerLeg');
  const ankle = model.getObjectByName(name + 'Foot');
  if (!hip || !knee || !ankle) return null;
  const [heel, toe] = markers[side];
  return {
    side, hip, knee, ankle,
    heelMarker: new Vector3(...heel), toeMarker: new Vector3(...toe),
    previousHeel: new Vector3(), previousToe: new Vector3(), anchorOffset: new Vector3(),
    hipPose: new Quaternion(), kneePose: new Quaternion(), anklePose: new Quaternion(),
    supported: false, solved: false, lift: 0,
  };
}

function clearContact(leg) {
  leg.supported = false;
  leg.anchorOffset.set(0, 0, 0);
  leg.lift = 0;
}

export class ZombieFootContact {
  constructor(model) {
    this.model = model;
    this.pelvis = model.getObjectByName('Hips');
    this.legs = ['left', 'right'].map(side => makeLeg(model, side)).filter(Boolean);
    this.root = new Vector3();
    this.heel = new Vector3();
    this.toe = new Vector3();
    this.pivot = new Vector3();
    this.previousPivot = new Vector3();
    this.offset = new Vector3();
    this.target = new Vector3();
    this.hip = new Vector3();
    this.knee = new Vector3();
    this.ankle = new Vector3();
    this.axis = new Vector3();
    this.bend = new Vector3();
    this.targetKnee = new Vector3();
    this.from = new Vector3();
    this.to = new Vector3();
    this.rotation = new Quaternion();
    this.worldRotation = new Quaternion();
    this.parentRotation = new Quaternion();
    this.worldAnkle = new Quaternion();
    this.rayOrigin = [0, 0, 0];
  }

  restore() {
    for (const leg of this.legs) {
      if (!leg.solved) continue;
      leg.hip.quaternion.copy(leg.hipPose);
      leg.knee.quaternion.copy(leg.kneePose);
      leg.ankle.quaternion.copy(leg.anklePose);
      leg.solved = false;
    }
  }

  reset() {
    this.restore();
    for (const leg of this.legs) clearContact(leg);
  }

  update(dt, { phase, contacts, physics, speed, turnSpeed, stairs }) {
    if (!contacts || !physics || !this.pelvis || !Number.isFinite(phase) || dt <= 0 || speed < .08) {
      this.reset();
      return;
    }
    this.pelvis.updateWorldMatrix(true, false);
    pointAt(this.model, this.root);
    const turn = smooth(Math.abs(turnSpeed), .20, 1.35);
    const movement = smooth(speed, .08, .42);
    for (const leg of this.legs) {
      const interval = contacts[leg.side];
      if (!interval) {
        clearContact(leg);
        continue;
      }
      const duration = cycle(interval[1] - interval[0]);
      const progress = cycle(phase - interval[0]);
      if (progress >= duration) {
        clearContact(leg);
        continue;
      }
      const pressure = smooth(progress, 0, .035) * (1 - smooth(progress, duration - .048, duration));
      leg.hip.updateWorldMatrix(false, true);
      this.support(leg, physics, dt, turn, movement * pressure, stairs);
    }
  }

  support(leg, physics, dt, turn, influence, stairs) {
    const { heel, toe, pivot, previousPivot, offset, target, rayOrigin, root } = this;
    heel.copy(leg.heelMarker).applyMatrix4(leg.ankle.matrixWorld);
    toe.copy(leg.toeMarker).applyMatrix4(leg.ankle.matrixWorld);
    const roll = smooth(heel.y - toe.y, -.045, .045);
    pivot.lerpVectors(heel, toe, roll);
    offset.set(0, 0, 0);
    if (leg.supported) {
      // Compare both poses at the same spot on the sole so the foot can roll.
      previousPivot.lerpVectors(leg.previousHeel, leg.previousToe, roll).sub(pivot);
      previousPivot.y = 0;
      leg.anchorOffset.add(previousPivot).clampLength(0, .16);
      offset.copy(leg.anchorOffset).multiplyScalar(turn * influence);
    }

    rayOrigin[0] = pivot.x + offset.x;
    rayOrigin[1] = Math.max(root.y, pivot.y) + .25;
    rayOrigin[2] = pivot.z + offset.z;
    const hit = physics.raycastFootSupport
      ? physics.raycastFootSupport(rayOrigin, up, .53)
      : physics.raycast?.(rayOrigin, down, .53);
    if (!hit || hit.normal[1] < .71) {
      clearContact(leg);
      return;
    }
    const ground = rayOrigin[1] - hit.distance;
    const uneven = Math.abs(ground - (root.y - .018));
    const lowerSole = Math.min(heel.y, toe.y);
    const liftLimit = stairs ? .205 : .135;
    const adapted = limit(ground - lowerSole + .012, -.105, liftLimit);
    const penetration = limit(ground - lowerSole - .014, 0, liftLimit);
    // Let the authored cycle handle flat ground. Follow height differences
    // across a step or slope, with a small guard against shoe penetration.
    const lift = MathUtils.lerp(penetration, adapted, smooth(uneven, .009, .050));
    leg.lift = MathUtils.damp(leg.lift, lift, 31, dt);
    leg.supported = true;
    leg.previousHeel.copy(heel);
    leg.previousToe.copy(toe);
    offset.y = leg.lift * influence;
    if (offset.lengthSq() < 1e-6) return;

    target.copy(pointAt(leg.ankle, this.ankle)).add(offset);
    this.solve(leg, target);
  }

  solve(leg, target) {
    const hip = pointAt(leg.hip, this.hip), knee = pointAt(leg.knee, this.knee), ankle = this.ankle;
    const thigh = hip.distanceTo(knee), shin = knee.distanceTo(ankle);
    const axis = this.axis.subVectors(target, hip);
    if (axis.lengthSq() < 1e-8 || Math.min(thigh, shin) < .02) return;
    const distance = limit(axis.length(), Math.abs(thigh - shin) + .002, thigh + shin - .002);
    axis.normalize();
    const bend = this.bend.subVectors(knee, hip).projectOnPlane(axis);
    if (bend.lengthSq() < 1e-8) bend.set(0, 0, 1).transformDirection(this.model.matrixWorld).projectOnPlane(axis);
    if (bend.lengthSq() < 1e-8) return;
    const along = (thigh * thigh - shin * shin + distance * distance) / (2 * distance);
    this.targetKnee.copy(hip).addScaledVector(axis, along)
      .addScaledVector(bend.normalize(), Math.sqrt(Math.max(0, thigh * thigh - along * along)));
    target.copy(hip).addScaledVector(axis, distance);
    leg.hipPose.copy(leg.hip.quaternion);
    leg.kneePose.copy(leg.knee.quaternion);
    leg.anklePose.copy(leg.ankle.quaternion);
    leg.ankle.getWorldQuaternion(this.worldAnkle);
    this.aim(leg.hip, leg.knee, this.targetKnee);
    this.aim(leg.knee, leg.ankle, target);
    this.rotateInWorld(leg.ankle, this.worldAnkle);
    leg.solved = true;
  }

  aim(bone, child, target) {
    const pivot = pointAt(bone, this.pivot);
    pointAt(child, this.from).sub(pivot).normalize();
    this.to.subVectors(target, pivot).normalize();
    const rotation = this.rotation.setFromUnitVectors(this.from, this.to)
      .multiply(bone.getWorldQuaternion(this.worldRotation));
    this.rotateInWorld(bone, rotation);
  }

  rotateInWorld(bone, rotation) {
    bone.parent.getWorldQuaternion(this.parentRotation).invert();
    bone.quaternion.copy(this.parentRotation.multiply(rotation));
    bone.updateWorldMatrix(false, true);
  }
}
