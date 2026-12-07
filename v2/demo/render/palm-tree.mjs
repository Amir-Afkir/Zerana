import * as THREE from 'three';

/** Local metres are supplied by the tree instance. This mesh is one crown
 * radius wide from the trunk and one tree height tall. */
export function palmTreeParts(distant = false) {
  const parts = [];
  const trunk = new THREE.Color(0x887457);
  const bark = new THREE.CylinderGeometry(.065, .10, .835, distant ? 5 : 8, 1);
  parts.push([bark.translate(0, .4175, 0), trunk]);
  if (!distant) for (let ring = 1; ring < 15; ring++) {
    const height = ring * .054;
    const radius = .10 - height * .04;
    const rim = new THREE.CylinderGeometry(radius + .006, radius - .002, .008, 8, 1, true);
    parts.push([rim.translate(0, height, 0), new THREE.Color(ring % 3 === 0 ? 0x9b8666 : 0x725d43)]);
  }
  parts.push([new THREE.CylinderGeometry(.15, .09, .095, 8).translate(0, .814, 0), new THREE.Color(0x756341)]);

  const colors = [0x59753c, 0x526d34, 0x688041, 0x3e6132];
  const frondCount = distant ? 8 : 13;
  for (let frond = 0; frond < frondCount; frond++) {
    const angle = frond * 2.399963, x = Math.cos(angle), z = Math.sin(angle);
    const lower = frond % 3 === 0, upper = frond % 3 === 1;
    const reach = upper ? .73 : lower ? .96 : .88;
    const lift = upper ? .14 : lower ? .064 : .105;
    const drop = upper ? .016 : lower ? .19 : .10;
    const axis = t => {
      const run = reach * t;
      return new THREE.Vector3(x * run, .833 + lift * Math.sin(Math.PI * t) + .13 * t - drop * t ** 2, z * run);
    };
    const vertices = [];
    const blade = (a, b, c) => vertices.push(...a, ...b, ...c, ...c, ...b, ...a);
    const segments = distant ? 5 : 9;
    for (let segment = 0; segment < segments; segment++) {
      const t = segment / segments, end = (segment + 1) / segments;
      const root = axis(t), next = axis(end);
      const ribWidth = .019 * (1 - t) + .003;
      const across = (p, width) => p.clone().add(new THREE.Vector3(-z * width, 0, x * width));
      const left = across(root, -ribWidth), right = across(root, ribWidth);
      blade(left, right, next);
      const taper = Math.sin(Math.PI * (t + .2) / 1.16);
      const width = (.31 + .025 * (frond % 3)) * taper;
      for (const sign of [-1, 1]) {
        const tip = across(axis(Math.min(1, t + (distant ? .145 : .21))), sign * width);
        tip.y -= (lower ? .13 : .09) * taper;
        const base = sign < 0 ? left : right;
        const crease = base.clone().lerp(tip, .54);
        crease.y += .015 * taper;
        blade(base, crease, next);
        blade(crease, tip, next);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.computeVertexNormals();
    parts.push([geometry, new THREE.Color(colors[frond % colors.length])]);
  }
  return parts;
}
