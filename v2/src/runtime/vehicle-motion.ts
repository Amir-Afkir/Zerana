import { add, sub, scale, dot, cross, length, unit } from '../physics/geometry.js';
import { VEHICLE_BODY, vehiclePoint } from '../physics/parking-vehicles.js';
import type { ParkedVehicle } from '../physics/parking-vehicles.js';
import type { PhysicsWorld } from '../physics/terrain-physics.js';
import type { Vec3 } from '../geo/linear.js';

const approach = (value:number, target:number, amount:number) =>
  value + Math.sign(target - value) * Math.min(amount, Math.abs(target - value));

interface DriveInput { readonly forward:number; readonly right:number; readonly jump:boolean; }
interface DriveMotion { readonly pose:ParkedVehicle; readonly speed:number; readonly blocked:'obstacle'|'streaming'|null; }

export function driveStep(physics:PhysicsWorld, pose:ParkedVehicle, gravityUp:Vec3, speed:number, input:DriveInput, dt:number):DriveMotion {
  const throttle = input.forward;
  const target = throttle * (throttle < 0 ? 5 : 18);
  const braking = input.jump || (throttle && Math.sign(throttle) !== Math.sign(speed) && Math.abs(speed) > .05);
  speed = approach(speed, braking ? 0 : target, (braking ? 10 : throttle ? 4 : 2) * dt);
  if (!speed) return { pose, speed, blocked: null };

  const { width, length: bodyLength, roof, wheelbase } = VEHICLE_BODY[pose.body];
  const turn = input.right * speed * dt / (wheelbase + .085 * speed * speed);
  const horizontal = unit(sub(pose.forward, scale(gravityUp, dot(pose.forward, gravityUp))));
  const side = cross(gravityUp, horizontal);
  const heading = add(scale(horizontal, Math.cos(turn)), scale(side, -Math.sin(turn)));
  const center = add(pose.position, scale(unit(add(horizontal, heading)), speed * dt));
  const right = cross(gravityUp, heading);
  const down = scale(gravityUp, -1);
  const wheels = [-1, 1].flatMap(axle => [-1, 1].map(sideSign => {
    const point = add(center, add(scale(heading, axle * wheelbase / 2), scale(right, sideSign * width * .39)));
    const from = add(point, scale(gravityUp, .85));
    const hit = physics.raycast(from, down, 1.7);
    return hit && dot(hit.normal, gravityUp) >= .78 ? add(from, scale(down, hit.distance)) : null;
  }));
  const [rearLeft,rearRight,frontLeft,frontRight] = wheels;
  if (!rearLeft || !rearRight || !frontLeft || !frontRight) {
    const supported = physics.hasSupport(center, gravityUp, width / 2);
    return { pose, speed: 0, blocked: supported ? 'obstacle' : 'streaming' };
  }
  const rear = scale(add(rearLeft, rearRight), .5);
  const front = scale(add(frontLeft, frontRight), .5);
  const forward = unit(sub(front, rear));
  const across = add(sub(rearRight, rearLeft), sub(frontRight, frontLeft));
  const up = unit(cross(forward, across));
  if (dot(up, gravityUp) < .82) return { pose, speed: 0, blocked: 'obstacle' };
  const next = { ...pose, position: scale(add(front, rear), .5), forward, up, right: cross(up, forward) };

  // Sweep the front, cabin and rear, including the lateral motion during a turn.
  const radius = width * .48;
  const overhang = bodyLength / 2 - radius;
  for (const z of [-overhang, 0, overhang]) {
    const from = vehiclePoint(pose, [0, .23, z]);
    const to = vehiclePoint(next, [0, .23, z]);
    const delta = sub(to, from);
    const motion = physics.move({ foot: from, up: gravityUp, radius, height: Math.max(radius * 2, roof - .15) }, delta);
    if (motion.limited || length(sub(motion.position, to)) > .022)
      return { pose, speed: 0, blocked: 'obstacle' };
  }
  return { pose: next, speed, blocked: null };
}
