import { Vector3 } from 'three';

const up = [0, 1, 0];
const radius = .25;
const rise = .245;
const drop = .26;
const walkable = motion => motion.normals?.some(normal => normal[1] >= .706);

export function zombieCapsule(foot, bodyRadius = radius, height = 1.65) {
  return { foot: foot.toArray(), up, radius:bodyRadius, height };
}

/** Use the same physical ramps and door leaves as the player. A capsule can
 * be supported by a stair nosing ahead of its centre, where a ray misses it. */
export function walkZombie(physics, foot, dx, dz) {
  const horizontal = [dx, 0, dz];
  const horizontalSq = dx*dx + dz*dz;
  const progress = ({position}) => (position[0]-foot.x)*dx + (position[2]-foot.z)*dz;
  const settle = (motion, lift) => {
    if (motion.limited || progress(motion) < horizontalSq*.12) return null;
    const position = new Vector3().fromArray(motion.position);
    const seated = walkable(motion) ? motion : physics.move(zombieCapsule(position), [0, -drop-lift, 0]);
    if (seated.limited || !walkable(seated) || progress(seated)<horizontalSq*.12 ||
        Math.abs(seated.position[1]-foot.y) > drop+.01 ||
        !physics.hasSupport(seated.position, up, radius)) return null;
    return new Vector3().fromArray(seated.position);
  };
  // Keep the downward component proportional to distance. A fixed pull into
  // the ground cancels short advances at the base of a ramp.
  const body = zombieCapsule(foot);
  const direct = physics.move(body, [dx, -.35*Math.sqrt(horizontalSq), dz]);
  const grounded = settle(direct, 0);
  if (grounded && progress(direct) >= horizontalSq*.87) return grounded;

  const lift = physics.move(body, [0, rise, 0]);
  if (lift.limited || lift.position[1] < foot.y+rise-.006) return grounded;
  const moved = physics.move(zombieCapsule(new Vector3().fromArray(lift.position)), horizontal);
  if (progress(moved) < (grounded ? progress(direct)+horizontalSq*.12 : horizontalSq*.12)) return grounded;
  return settle(moved, rise) ?? grounded;
}
