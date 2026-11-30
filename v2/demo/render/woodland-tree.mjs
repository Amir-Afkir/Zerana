import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three';

const TURN = Math.PI * (3 - Math.sqrt(5));
const HEIGHT_PER_RADIUS = 2.8;
const SHAPES = [
  { spread: 1, height: .52, lift: .34, lean: .09, skew: .89, bark: 0x766454, leaves: [0x557136, 0x819651] },
  { spread: .77, height: .59, lift: .29, lean: -.07, skew: .94, bark: 0x898375, leaves: [0x526a40, 0x8ca260] },
  { spread: .91, height: .48, lift: .36, lean: .17, skew: .75, bark: 0x756653, leaves: [0x5b6837, 0x96a15a] },
];

function randomSequence(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/** A fixed, instanced mesh. X/Z use the crown radius, Y uses the tree height. */
export function woodlandTreeGeometry(form) {
  const shape = SHAPES[form];
  const random = randomSequence(149 + form * 71);
  const positions = [], colors = [], indices = [];
  const barkUvs = [], woody = [], seams = [];
  const bark = new Color(shape.bark);
  const shadowLeaf = new Color(shape.leaves[0]), sunLeaf = new Color(shape.leaves[1]);
  const tint = new Color();
  const jitter = amount => (random() * 2 - 1) * amount;
  const vertex = (point, color, light, barkU = 0, barkV = 0, isWood = 0) => {
    positions.push(point.x, point.y, point.z);
    colors.push(color.r * light, color.g * light, color.b * light);
    barkUvs.push(barkU, barkV);
    woody.push(isWood);
  };
  const trunkAt = height => new Vector3(
    shape.lean * height + .035 * Math.sin(height * 7 + form) * height,
    height, .065 * Math.sin(height * 6 - form * .8) * height,
  );

  // Connected cross-sections let limbs bend and taper, with grooves following their axes.
  function limb(points, radii, sides) {
    const first = positions.length / 3;
    const direction = points[1].clone().sub(points[0]).normalize();
    const reference = Math.abs(direction.y) > .8 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const ridges = Array.from({ length: sides }, () => .61 + random() * .63);
    const stride = sides + 1;
    let distance = 0;
    for (const [ring, centre] of points.entries()) {
      if (ring) {
        const previous = points[ring - 1];
        distance += Math.hypot((centre.x - previous.x) / HEIGHT_PER_RADIUS, centre.y - previous.y,
          (centre.z - previous.z) / HEIGHT_PER_RADIUS);
      }
      const axis = points[Math.min(ring + 1, points.length - 1)].clone().sub(points[Math.max(ring - 1, 0)]).normalize();
      const tangent = reference.clone().addScaledVector(axis, -reference.dot(axis)).normalize();
      const bitangent = new Vector3().crossVectors(axis, tangent);
      const start = first + ring * stride;
      for (let side = 0; side < sides; side++) {
        const angle = side * Math.PI * 2 / sides;
        const radius = radii[ring] * (.76 + ridges[side] * .25 + jitter(.065));
        const point = centre.clone().addScaledVector(tangent, Math.cos(angle) * radius)
          .addScaledVector(bitangent, Math.sin(angle) * radius);
        point.y = Math.max(0, point.y);
        vertex(point, bark, ridges[side] * (.78 + .22 * Math.min(1, centre.y * 8)) + jitter(.055), side / sides, distance, 1);
        if (ring === points.length - 1) continue;
        const a = start + side, b = a + 1;
        indices.push(a, b, a + stride, b, b + stride, a + stride);
      }
      const offset = start * 3;
      positions.push(positions[offset], positions[offset + 1], positions[offset + 2]);
      colors.push(colors[offset], colors[offset + 1], colors[offset + 2]);
      barkUvs.push(1, distance);
      woody.push(1);
      seams.push([start, start + sides]);
    }
  }

  // Small folded leaves face different directions within each cluster. The open
  // spaces between them give the crown depth and let the branch structure show.
  function foliage(centre, width, count) {
    const phase = random() * Math.PI * 2;
    for (let leaf = 0; leaf < count; leaf++) {
      const azimuth = phase + leaf * TURN + jitter(.24);
      const up = 2 * (leaf + .5) / count - 1;
      const radius = Math.sqrt(1 - up * up) * (.40 + .6 * Math.cbrt(random()));
      const root = centre.clone().add(new Vector3(
        Math.cos(azimuth) * radius * width, up * width * .42, Math.sin(azimuth) * radius * width,
      ));
      const yaw = random() * Math.PI * 2, pitch = jitter(.78), roll = jitter(1.4);
      const along = new Vector3(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch));
      const across = new Vector3(-Math.sin(yaw), 0, Math.cos(yaw)).applyAxisAngle(along, roll);
      const normal = new Vector3().crossVectors(along, across);
      const length = (.071 + random() * .062) * (.65 + .35 * width / .3);
      const halfWidth = length * (.32 + random() * .18);
      const point = (forward, lateral, fold = 0) => {
        const offset = along.clone().multiplyScalar(forward * length)
          .addScaledVector(across, lateral * halfWidth).addScaledVector(normal, fold * halfWidth);
        offset.y *= .43;
        return offset.add(root);
      };
      tint.copy(shadowLeaf).lerp(sunLeaf, Math.min(1, .12 + random() * .57 + (root.y - .5) * .65));
      const start = positions.length / 3;
      vertex(point(-.57, 0), tint, .82);
      vertex(point(-.12, -1), tint, 1.06);
      vertex(point(.61, .14), tint, 1.12);
      vertex(point(.07, 1), tint, .88);
      vertex(point(.09, 0, .38), tint, 1.01);
      for (let edge = 0; edge < 4; edge++) indices.push(start + edge, start + (edge + 1) % 4, start + 4);
    }
  }

  limb([0, .04, .14, .28, .45, .62, .74, .86].map(trunkAt), [.113, .084, .066, .057, .046, .032, .02, .004], 10);
  for (let root = 0; root < 5; root++) {
    const angle = root * TURN + form + jitter(.36);
    const distance = .18 + random() * .13;
    const direction = new Vector3(Math.cos(angle), 0, Math.sin(angle));
    limb([new Vector3(0, .055, 0), direction.clone().multiplyScalar(distance * .49).setY(.021),
      direction.multiplyScalar(distance).setY(.003)], [.061, .028, .005], 5);
  }

  for (let index = 0; index < 7; index++) {
    const rank = index / 6;
    const angle = index * TURN + form * .77 + jitter(.37);
    const direction = new Vector3(Math.cos(angle), 0, Math.sin(angle) * shape.skew);
    const length = shape.spread * (.49 + jitter(.105)) * (1 - .57 * rank ** 1.5);
    const start = trunkAt(.25 + rank * .47 + jitter(.025));
    const tip = start.clone().addScaledVector(direction, length).setY(shape.height + rank * shape.lift + jitter(.028));
    const elbow = start.clone().lerp(tip, .54).setY(start.y + (tip.y - start.y) * .31);
    const thickness = .046 * (1 - .62 * rank);
    limb([start, elbow, tip], [thickness, thickness * .60, .004], 6);
    foliage(tip, .23 + .06 * (1 - rank), 48);

    for (const side of [-1, 1]) {
      const forkAngle = angle + side * (.68 + jitter(.21));
      const fork = elbow.clone().add(new Vector3(Math.cos(forkAngle) * (.15 + length * .35),
        .11 + jitter(.045), Math.sin(forkAngle) * (.19 + length * .28)));
      limb([elbow, fork], [thickness * .42, .004], 5);
      foliage(fork, .20 + jitter(.034), 44);
    }
  }
  foliage(trunkAt(.88), .27, 56);

  // Keep all variants inside predictable per-instance bounds without changing their silhouette ratios.
  let height = 0, radius = 0;
  for (let i = 0; i < positions.length; i += 3) {
    height = Math.max(height, positions[i + 1]);
    radius = Math.max(radius, Math.hypot(positions[i], positions[i + 2]));
  }
  const spread = Math.max(1, radius);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] /= spread;
    positions[i + 1] /= height;
    positions[i + 2] /= spread;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geometry.setAttribute('woodlandBarkUv', new Float32BufferAttribute(barkUvs, 2));
  geometry.setAttribute('woodlandBark', new Float32BufferAttribute(woody, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  // Equalize the normals across the duplicate UV seam to keep the bark shading smooth.
  const normals = geometry.attributes.normal;
  const smooth = new Vector3(), other = new Vector3();
  for (const [a, b] of seams) {
    smooth.fromBufferAttribute(normals, a).add(other.fromBufferAttribute(normals, b)).normalize();
    normals.setXYZ(a, smooth.x, smooth.y, smooth.z);
    normals.setXYZ(b, smooth.x, smooth.y, smooth.z);
  }
  geometry.computeBoundingSphere();
  return geometry;
}
