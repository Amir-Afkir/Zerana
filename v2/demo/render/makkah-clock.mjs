import * as THREE from 'three';
import { MAKKAH_CLOCK_TOWERS } from '../../src/generation/landmarks/catalog.ts';

const limestone = 0xb8a58b;
const shadowStone = 0x827261;
const carvedStone = 0xd9c5a3;
const brass = 0xc39b45;
const gold = 0xe7c569;
const crownGlass = 0x264c45;
const glassTints = [0x3f5b57, 0x52635d, 0x637675, 0x3d504d];

function facade(x, z, width, depth, side) {
  const angle = side * Math.PI / 2;
  const c = Math.cos(angle), s = Math.sin(angle);
  const normal = (side % 2 ? width : depth) / 2;
  return {
    angle,
    span: side % 2 ? depth : width,
    point(u, y, offset = 0) {
      return new THREE.Vector3(x + c * u + s * (normal + offset), y, z - s * u + c * (normal + offset));
    },
  };
}

function faceBox(g, face, u, y, offset, width, height, depth, colour) {
  const p = face.point(u, y, offset);
  g.add(new THREE.BoxGeometry(width, height, depth).rotateY(face.angle).translate(p.x, p.y, p.z), colour);
}

function windowQuad(positions, face, left, right, bottom, top) {
  const a = face.point(left, bottom, .07), b = face.point(right, bottom, .07);
  const c = face.point(right, top, .07), d = face.point(left, top, .07);
  for (const p of [a, b, c, a, c, d]) positions.push(p.x, p.y, p.z);
}

function addFaceQuads(g, positions, colour) {
  if (!positions.length) return;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  g.add(geometry, colour);
}

function stoneTier(g, x, z, width, depth, bottom, top, near, bays = 6) {
  const corniceHeight = 1.6;
  const wallTop = top - corniceHeight;
  g.box(x, (bottom + wallTop) / 2, z, width, wallTop - bottom, depth, limestone);
  const surfaces = glassTints.map(() => []);
  const pitch = near ? 5.5 : 28;
  const visibleBays = near ? bays : Math.min(4, bays);
  for (let side = 0; side < 4; side++) {
    const face = facade(x, z, width, depth, side);
    const bayWidth = face.span / (visibleBays + 1);
    const usableBottom = bottom + 2.2, usableTop = top - 1.8;
    for (let bay = 0; bay < visibleBays; bay++) {
      const u = (bay - (visibleBays - 1) / 2) * bayWidth;
      const pane = bayWidth * (bay % 3 === 1 ? .36 : .31);
      for (let y = usableBottom, floor = 0; y + pitch * .68 < usableTop; y += pitch, floor++) {
        const i = (side + bay * 3 + floor * 5 + Math.floor(floor / 4)) % glassTints.length;
        const windowTop = Math.min(usableTop, y + pitch * (near ? .73 : .82));
        windowQuad(surfaces[i], face, u - pane, u + pane, y, windowTop);
      }
    }
    if (near) for (const sign of [-1, 1]) {
      faceBox(g, face, sign * face.span * .44, (bottom + wallTop) / 2, .14, 1.1, wallTop - bottom, .32, carvedStone);
    }
  }
  for (const [i, positions] of surfaces.entries()) addFaceQuads(g, positions, glassTints[i]);
  g.box(x, top - corniceHeight / 2, z, width + .07, corniceHeight, depth + .07, carvedStone);
}

function plinth(g, tower, top, near) {
  const {x, z, width, depth} = tower;
  const footing = -12;
  const capHeight = 1.8;
  const wallTop = top - capHeight;
  // Each base stays inside its building footprint. Nearby mapped streets remain open.
  g.box(x, (footing + wallTop) / 2, z, width, wallTop - footing, depth, shadowStone);
  g.box(x, top - capHeight / 2, z, width, capHeight, depth, carvedStone);
  for (let side = 0; side < 4; side++) {
    const face = facade(x, z, width, depth, side);
    const count = near ? 6 : 3;
    const interval = face.span / (count + 1);
    for (let i = 0; i < count; i++) {
      const u = (i - (count - 1) / 2) * interval;
      faceBox(g, face, u, 3.7, .035, interval * .54, 7, .07, glassTints[0]);
      if (near) {
        faceBox(g, face, u, 8.6, .06, interval * .61, 1.2, .12, carvedStone);
        faceBox(g, face, u + interval * .36, 4.2, .06, .58, 8.4, .12, carvedStone);
      }
    }
  }
}

function taper(g, x, z, bottom, top, bottomWidth, topWidth, colour, segments = 4) {
  const squareScale = segments === 4 ? Math.SQRT2 : 1;
  const profile = new THREE.CylinderGeometry(topWidth / 2 * squareScale, bottomWidth / 2 * squareScale,
    top - bottom, segments);
  if (segments === 4) profile.rotateY(Math.PI / 4);
  g.add(profile.translate(x, (bottom + top) / 2, z), colour);
}

function hotel(g, tower, near) {
  const {x, z, width, depth, height} = tower;
  const roof = height - 23;
  plinth(g, tower, 21, near);
  stoneTier(g, x, z, width * .93, depth * .93, 21, roof - 20, near, 4);
  stoneTier(g, x, z, width * .80, depth * .82, roof - 20, roof, near, 5);
  g.box(x, roof + 2.2, z, width * .83, 4.4, depth * .84, carvedStone);
  g.box(x, roof + 9.4, z, width * .68, 10, depth * .69, crownGlass);
  taper(g, x, z, roof + 14.4, height - 3.8, width * .53, width * .32, crownGlass);
  g.box(x, height - 2, z, width * .34, 4, depth * .35, carvedStone);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const cornerX = x + sx * width * .33, cornerZ = z + sz * depth * .33;
    g.box(cornerX, roof + 8.5, cornerZ, 4.4, 12.6, 4.4, limestone);
    taper(g, cornerX, cornerZ, roof + 14.8, roof + 19.6, 4.8, 1.7, brass);
  }
}

function clockRing(g, face, y, extension, outer, inner, stretch, segments, colour) {
  const profile = inner ? new THREE.RingGeometry(inner, outer, segments) : new THREE.CircleGeometry(outer, segments);
  const p = face.point(0, y, extension);
  profile.scale(stretch, 1, 1).rotateY(face.angle).translate(p.x, p.y, p.z);
  g.add(profile, colour);
}

function clockFace(g, side, width, depth, near) {
  const face = facade(0, 0, width, depth, side);
  const y = 450, stretch = (side % 2 ? 37 : 43) / 43;
  const segments = near ? 64 : 32;
  faceBox(g, face, 0, y, .22, 46.5 * stretch, 48, .44, crownGlass);
  clockRing(g, face, y, .56, 22.7, 20.9, stretch, segments, brass);
  clockRing(g, face, y, .64, 21.5, 0, stretch, segments, 0xe5e5cf);
  clockRing(g, face, y, .72, 21, 19.45, stretch, segments, 0x254c3d);
  clockRing(g, face, y, .76, 20.82, 20.39, stretch, segments, gold);
  const hand = (angle, start, length, widthMetres, offset, colour) => {
    const p = distance => face.point(Math.sin(angle) * distance * stretch, y + Math.cos(angle) * distance, offset);
    g.beam(p(start), p(length), widthMetres, colour, .31);
  };
  const marks = [];
  const mark = (angle, start, end, halfWidth) => {
    const sin = Math.sin(angle), cos = Math.cos(angle);
    const p = (radius, across) => face.point((radius * sin + across * cos) * stretch,
      y + radius * cos - across * sin, .85);
    const a = p(start, -halfWidth), b = p(start, halfWidth), c = p(end, halfWidth), d = p(end, -halfWidth);
    for (const point of [a, b, c, a, c, d]) marks.push(point.x, point.y, point.z);
  };
  for (let hour = 0; hour < 12; hour++) {
    mark(hour * Math.PI / 6, hour % 3 === 0 ? 15.8 : 17.1, 19.25, hour % 3 === 0 ? .52 : .34);
  }
  if (near) for (let minute = 0; minute < 60; minute++) {
    if (minute % 5) mark(minute * Math.PI / 30, 18.45, 19.05, .11);
  }
  addFaceQuads(g, marks, crownGlass);
  // The static face is visible at all detail levels.
  hand(-Math.PI / 3 + .085, -3.8, 14.4, 1.5, 1.31, 0x172b23);
  hand(Math.PI / 3, -4.5, 18.75, 1.05, 1.55, 0x172b23);
  clockRing(g, face, y, 1.74, 1.36, 0, stretch, segments, brass);

  faceBox(g, face, 0, 481.2, .14, 36 * stretch, 9.8, .28, crownGlass);
  for (const sign of [-1, 1]) {
    faceBox(g, face, 0, 481.2 + sign * 4.68, .28, 36 * stretch, .38, .32, gold);
    faceBox(g, face, sign * 17.6 * stretch, 481.2, .28, .43, 9.8, .32, gold);
  }
  if (near) for (const u of [-11, -5.5, 0, 5.5, 11]) {
    const x = u * stretch;
    const corners = [face.point(x - 1.55, 481.2, .44), face.point(x, 482.85, .44),
      face.point(x + 1.55, 481.2, .44), face.point(x, 479.55, .44)];
    for (let i = 0; i < corners.length; i++) g.beam(corners[i], corners[(i + 1) % corners.length], .37, gold);
  }
}

function crescent(g, near) {
  const shape = new THREE.Shape(), segments = near ? 32 : 14;
  const radius = 11.5;
  shape.moveTo(radius, 0);
  for (let i = 1; i <= segments; i++) {
    const angle = Math.PI * i / segments;
    shape.lineTo(Math.cos(angle) * radius, -Math.sin(angle) * radius);
  }
  for (let i = segments - 1; i >= 0; i--) {
    const angle = Math.PI * i / segments;
    shape.lineTo(Math.cos(angle) * radius, -Math.sin(angle) * 4.4);
  }
  shape.closePath();
  const profile = new THREE.ExtrudeGeometry(shape, { depth: 3.8, bevelEnabled: false });
  g.add(profile.translate(0, 601, -1.9), gold);
}

function clockTower(g, tower, near) {
  const {width, depth} = tower;
  plinth(g, tower, 28, near);
  const tiers = [
    [28, 120, .96, .96], [120, 288, .87, .90], [288, 348, .80, .84], [348, 410, .73, .77],
  ];
  for (const [bottom, top, w, d] of tiers) stoneTier(g, 0, 0, width * w, depth * d, bottom, top, near, 7);
  g.box(0, 409, 0, 53, 5, 55, carvedStone);
  g.box(0, 451.5, 0, 49, 80, 50, 0x9e8244);
  for (let side = 0; side < 4; side++) clockFace(g, side, 49, 50, near);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * 23.5, z = sz * 24.3;
    g.box(x, 451, z, 4.7, 79, 4.7, brass);
    g.box(x, 492.6, z, 5.6, 5, 5.6, gold);
    taper(g, x, z, 495.1, 503.5, 5.2, 1.0, brass);
  }
  g.box(0, 491, 0, 49.8, 4.1, 50.5, gold);
  taper(g, 0, 0, 493, 510, 45, 28, crownGlass);
  taper(g, 0, 0, 510, 537, 28, 10, crownGlass);
  const lower = (x, z) => new THREE.Vector3(x * 22.5, 493, z * 22.5);
  const middle = (x, z) => new THREE.Vector3(x * 14, 510, z * 14);
  const upper = (x, z) => new THREE.Vector3(x * 5, 537, z * 5);
  for (const [x, z] of [[1, 1], [-1, 1], [1, -1], [-1, -1], [0, 1], [0, -1], [1, 0], [-1, 0]]) {
    g.beam(lower(x, z), middle(x, z), 1.1, gold);
    g.beam(middle(x, z), upper(x, z), .85, gold);
  }
  taper(g, 0, 0, 536, 552, 12, 7, brass, 12);
  taper(g, 0, 0, 552, 574, 7, 3.8, brass, 12);
  taper(g, 0, 0, 574, 589, 3.8, 2.5, gold, 12);
  taper(g, 0, 0, 589, 591, 4.5, 3.4, brass, 12);
  crescent(g, near);
}

export function makkahClock(g, near) {
  const [clock, ...hotels] = MAKKAH_CLOCK_TOWERS;
  clockTower(g, clock, near);
  for (const tower of hotels) hotel(g, tower, near);
}
