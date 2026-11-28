import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { districtStreetDressing } from '../../src/generation/dressing/street-greenery.ts';

const leafTints = [0xd8ebbc, 0xb9d8a0, 0xe7deb0, 0xd6e5c0, 0xf0e4b3];
const up = new THREE.Vector3(0, 1, 0);
const CANOPY_LOD_IN_METERS = 55;
const CANOPY_LOD_OUT_METERS = 70;
const CANOPY_LOD_UPDATE_MS = 125;

function mergeParts(parts) {
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  geometry.computeBoundingSphere();
  return geometry;
}

function treeGeometry(variant = 'district', distant = false) {
  const parts = [];
  const add = (raw, color, brightness = 0) => {
    const geometry = raw.index ? raw.toNonIndexed() : raw;
    if (geometry !== raw) raw.dispose();
    geometry.deleteAttribute('uv');
    const positions = geometry.attributes.position;
    const colors = new Float32Array(positions.count * 3);
    for (let i = 0; i < positions.count; i++) {
      const light = 1 + brightness * THREE.MathUtils.clamp((positions.getY(i) - 0.65) * 3, -0.85, 1);
      const texture = 0.93 + 0.07 * Math.sin(positions.getX(i) * 91 + positions.getZ(i) * 53);
      colors.set([color.r * light * texture, color.g * light * texture, color.b * light * texture], i * 3);
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(geometry);
  };
  const bark = new THREE.Color(0x73614d);
  const scrub = variant === 'scrub';
  const district = variant === 'district';
  const trunk = new THREE.CylinderGeometry(0.03, 0.079, scrub ? 0.36 : 0.64, distant ? 4 : 7, 1);
  add(trunk.translate(0, scrub ? 0.17 : 0.31, 0), bark);
  for (let i = 0; i < (scrub || distant ? 0 : district ? 5 : 3); i++) {
    const angle = i * 2.399963;
    const start = new THREE.Vector3(0, 0.35 + (i % 2) * 0.06, 0);
    const end = new THREE.Vector3(Math.cos(angle) * 0.40, 0.67 + i * 0.024, Math.sin(angle) * 0.40);
    const stem = new THREE.Vector3().subVectors(end, start);
    const q = new THREE.Quaternion().setFromUnitVectors(up, stem.clone().normalize());
    const m = new THREE.Matrix4().compose(start.lerp(end, 0.5), q, new THREE.Vector3(1, 1, 1));
    add(new THREE.CylinderGeometry(0.016, 0.031, stem.length(), 5, 1).applyMatrix4(m), bark);
  }
  if (district) add(new THREE.CylinderGeometry(0.52, 0.51, 0.008, 12, 1).translate(0, 0.002, 0), new THREE.Color(0x494036));
  const foliage = [0x567239, 0x718a44, 0x5c7a42, 0x849453];
  if (distant) {
    add(new THREE.IcosahedronGeometry(1, 0).scale(.94, scrub ? .43 : .23, .89)
      .translate(0, scrub ? .50 : .71, 0), new THREE.Color(foliage[0]), .18);
    add(new THREE.IcosahedronGeometry(1, 0).scale(.66, scrub ? .29 : .18, .73)
      .rotateY(.59).translate(-.08, scrub ? .69 : .85, .06), new THREE.Color(foliage[1]), .18);
    return mergeParts(parts);
  }
  for (let i = 0; i < (district ? 13 : scrub ? 5 : 8); i++) {
    const angle = i * 2.399963;
    const lower = i < (district ? 7 : 4);
    const offset = lower ? 0.42 + (i % 3) * 0.035 : 0.18 + (i % 2) * 0.08;
    const height = lower ? 0.63 + (i % 3) * 0.05 : 0.81 + (i % 2) * 0.065;
    const radius = lower ? 0.39 + (i % 2) * 0.025 : 0.36;
    const blob = new THREE.IcosahedronGeometry(1, (district || !scrub) && lower ? 1 : 0)
      .scale(scrub ? radius * 1.4 : radius, scrub ? .34 : lower ? .18 : .14, radius * (0.94 + (i % 2) * 0.11))
      .rotateY(angle).translate(Math.cos(angle) * offset, scrub ? height - .21 : height, Math.sin(angle) * offset);
    add(blob, new THREE.Color(foliage[i % foliage.length]), 0.24);
  }
  return mergeParts(parts);
}

function paintedGeometry(parts) {
  return mergeParts(parts.map(([raw, color]) => {
    const geometry = raw.index ? raw.toNonIndexed() : raw;
    if (geometry !== raw) raw.dispose();
    geometry.deleteAttribute('uv');
    const colors = new Float32Array(geometry.attributes.position.count * 3);
    for (let i = 0; i < colors.length; i += 3) colors.set([color.r, color.g, color.b], i);
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geometry;
  }));
}

function lampGeometry() {
  const iron = new THREE.Color(0x303835), glass = new THREE.Color(0xe7dbb3);
  const end = new THREE.Vector3(0, 3.74, 0.38);
  const reach = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(0, 3.10, 0), new THREE.Vector3(0, 3.74, 0), end,
  );
  return paintedGeometry([
    [new THREE.CylinderGeometry(0.115, 0.162, 0.085, 8).translate(0, 0.035, 0), iron],
    [new THREE.CylinderGeometry(0.07, 0.093, 0.42, 7).translate(0, 0.27, 0), iron],
    [new THREE.CylinderGeometry(0.041, 0.065, 2.65, 7).translate(0, 1.81, 0), iron],
    [new THREE.TubeGeometry(reach, 7, 0.045, 6, false), iron],
    [new THREE.CylinderGeometry(0.048, 0.048, 0.17, 6).translate(0, 3.675, end.z), iron],
    [new THREE.CylinderGeometry(0.165, 0.183, 0.12, 6).translate(0, 3.56, end.z), iron],
    [new THREE.CylinderGeometry(0.148, 0.114, 0.125, 6).translate(0, 3.44, end.z), glass],
    [new THREE.CylinderGeometry(0.115, 0.1, 0.035, 6).translate(0, 3.365, end.z), iron],
  ]);
}

function furnitureGeometry(kind) {
  const iron = new THREE.Color(0x343d3b), wood = new THREE.Color(0x997457);
  const box = (x, y, z, a, b, c, color) => [new THREE.BoxGeometry(x, y, z).translate(a, b, c), color];
  if (kind === 'hedge') return paintedGeometry([
    box(.78, .62, 1, 0, .36, 0, new THREE.Color(0x3e5a32)),
    ...[-.33, 0, .33].map((v, i) => [
      new THREE.IcosahedronGeometry(1, 0).scale(.52, .28, .34).translate(0, .71 + i % 2 * .05, v),
      new THREE.Color([0x597447, 0x64804c, 0x4c693b][i]),
    ]),
  ]);
  if (kind === 'bench') return paintedGeometry([
    ...[-.34, .34].flatMap(z => [
      box(.65, .12, .10, .02, .07, z, iron), box(.08, .76, .09, -.32, .45, z, iron),
      box(.08, .52, .10, .28, .26, z, iron),
    ]),
    ...[-.24, 0, .24].map(x => box(.21, .075, 1, x, .55, 0, wood)),
    ...[.76, .93].map(y => box(.085, .13, 1, -.35, y, 0, wood)),
  ]);
  if (kind === 'bus_shelter') return paintedGeometry([
    ...[-.46, .46].flatMap(z => [
      box(.052, .95, .026, -.45, .47, z, iron), box(.055, .95, .026, .38, .47, z, iron),
    ]),
    box(1, .045, 1, 0, .97, 0, iron), box(.035, .79, .94, -.46, .52, 0, new THREE.Color(0x879e9d)),
    box(.33, .035, .68, -.27, .28, 0, wood),
    box(.043, .26, .044, -.27, .14, -.28, iron), box(.043, .26, .044, -.27, .14, .28, iron),
  ]);
  if (kind === 'bin') return paintedGeometry([
    [new THREE.CylinderGeometry(.45, .36, .74, 10).translate(0, .45, 0), iron],
    [new THREE.CylinderGeometry(.47, .47, .11, 10).translate(0, .86, 0), new THREE.Color(0x63746b)],
    [new THREE.CylinderGeometry(.26, .32, .12, 10).translate(0, .06, 0), iron],
  ]);
  return paintedGeometry([
    [new THREE.CylinderGeometry(.41, .5, .85, 9).translate(0, .43, 0), iron],
    [new THREE.CylinderGeometry(.34, .41, .14, 9).translate(0, .92, 0), new THREE.Color(0x829286)],
  ]);
}

function streetInstances(name, geometry, material, entries, kind, shadows) {
  const mesh = new THREE.InstancedMesh(geometry, material, entries.length);
  const transform = new THREE.Object3D(), tint = new THREE.Color();
  for (const [i, entry] of entries.entries()) {
    transform.position.fromArray(entry.position);
    transform.rotation.y = entry.bearingRad;
    if (kind === 'tree') {
      transform.scale.set(entry.radiusMeters, entry.heightMeters, entry.radiusMeters);
      mesh.setColorAt(i, tint.setHex(leafTints[entry.leafTint]));
    } else if (kind !== 'lamp') {
      transform.scale.set(entry.widthMeters, entry.heightMeters, entry.lengthMeters);
    }
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
  }
  mesh.name = name;
  mesh.castShadow = shadows;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

function treeBatches(trees, { min, max }) {
  if (Math.max(max[0] - min[0], max[2] - min[2]) <= 90) return [trees];
  const midX = (min[0] + max[0]) / 2, midZ = (min[2] + max[2]) / 2;
  const buckets = [[], [], [], []];
  for (const tree of trees) buckets[Number(tree.position[0] >= midX) + 2 * Number(tree.position[2] >= midZ)].push(tree);
  return buckets.filter(bucket => bucket.length);
}

/** The owning cell controls visibility and rebase for street scenery. */
export class StreetGreeneryView {
  constructor(view) {
    this.view = view;
    this.localCamera = new THREE.Vector3();
    this.geometries = new Map();
    this.materials = new Map();
  }

  stage(cell, bundle) {
    const dressing = bundle.dressing ?? (bundle.buildings && districtStreetDressing(cell.packet, bundle.buildings,
      [bundle.roadSurface, bundle.water].filter(Boolean)));
    if (!dressing) return null;
    const { trees, lamps, furnishings = [] } = dressing;
    if (!trees.length && !lamps.length && !furnishings.length) return null;
    const group = new THREE.Group();
    const meshes = [], resources = [], loadLevels = [];
    group.visible = false;
    const geometryFor = (name, build) => {
      if (!this.geometries.has(name)) this.geometries.set(name, build());
      return this.geometries.get(name);
    };
    const append = (name, build, entries, kind, shadows = true, distantBuild) => {
      if (!entries.length) return;
      const foliage = kind === 'tree' || kind === 'hedge';
      if (!this.materials.has(foliage)) this.materials.set(foliage, new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: foliage ? 0.94 : 0.72, metalness: foliage ? 0 : 0.1,
      }));
      const mesh = streetInstances(name, geometryFor(name, build), this.materials.get(foliage), entries, kind, shadows);
      resources.push(mesh);
      meshes.push(mesh);
      group.add(mesh);
      if (!distantBuild) return;
      const distant = new THREE.InstancedMesh(geometryFor(name + '-distance', distantBuild), mesh.material, mesh.count);
      distant.name = name + '-distance';
      distant.instanceMatrix = mesh.instanceMatrix;
      distant.instanceColor = mesh.instanceColor;
      distant.computeBoundingSphere();
      distant.visible = false;
      resources.push(distant);
      meshes.push(distant);
      group.add(distant);
      loadLevels.push({ near: mesh, distant });
    };
    try {
      if (bundle.dressing) {
        for (const variant of ['street', 'woodland', 'scrub']) {
          for (const batch of treeBatches(trees.filter(tree => tree.variant === variant), cell.packet.bounds)) {
            append('procedural-trees-' + variant, () => treeGeometry(variant), batch, 'tree', variant === 'street',
              () => treeGeometry(variant, true));
          }
        }
      } else append('procedural-street-trees', treeGeometry, trees, 'tree');
      append('procedural-street-lamps', lampGeometry, lamps, 'lamp');
      for (const kind of ['hedge', 'bench', 'bin', 'bollard', 'bus_shelter']) {
        append('procedural-furniture-' + kind, () => furnitureGeometry(kind),
          furnishings.filter(item => item.kind === kind), kind, kind !== 'hedge');
      }
      cell.root.add(group);
      for (const resource of resources) {
        this.view.own(resource);
        cell.resources.add(resource);
      }
      const attributes = new Set([
        ...meshes.flatMap(mesh => [mesh.instanceMatrix, mesh.instanceColor].filter(Boolean)),
      ]);
      const bytes = [...attributes].reduce((sum, attribute) => sum + attribute.array.byteLength, 0);
      return { cell, group, meshes, resources, trees, lamps, furnishings, loadLevels, lastLodUpdate: -Infinity,
        stats: { bytes }, disposed: false };
    } catch (error) {
      group.removeFromParent();
      for (const resource of resources) resource.dispose();
      throw error;
    }
  }

  compile(handle) {
    if (handle) return this.view.renderer.compileAsync(handle.group, this.view.camera, this.view.scene);
    return Promise.resolve();
  }

  warm(handle) {
    if (!handle) return;
    const warmed = new Set();
    for (const mesh of handle.meshes) if (!warmed.has(mesh.geometry)) {
      this.view.warmMesh(mesh);
      warmed.add(mesh.geometry);
    }
  }

  commit(handle) {
    if (!handle) return;
    if (handle.disposed || this.view.findCell(handle.cell.packet.id) !== handle.cell) {
      throw new Error('GREENERY_STALE_RENDER_CELL');
    }
    this.remove(handle.cell.streetGreenery);
    handle.cell.streetGreenery = handle;
    this.updateLod(handle, true);
    handle.group.visible = true;
  }

  updateLod(handle, force = false) {
    if (!handle?.loadLevels.length || handle.disposed) return;
    const now = performance.now();
    if (!force && now - handle.lastLodUpdate < CANOPY_LOD_UPDATE_MS) return;
    handle.lastLodUpdate = now;
    const camera = this.view.camera.getWorldPosition(this.localCamera);
    handle.group.worldToLocal(camera);
    for (const { near, distant } of handle.loadLevels) {
      const { center, radius } = near.boundingSphere;
      const distance = camera.distanceTo(center) - radius;
      const threshold = near.visible ? CANOPY_LOD_OUT_METERS : CANOPY_LOD_IN_METERS;
      near.visible = distance < threshold;
      distant.visible = !near.visible;
    }
  }

  dispose() {
    for (const resource of [...this.geometries.values(), ...this.materials.values()]) resource.dispose();
    this.geometries.clear();
    this.materials.clear();
  }

  remove(handle) {
    if (!handle || handle.disposed) return;
    handle.disposed = true;
    handle.group.removeFromParent();
    for (const resource of handle.resources) {
      if (handle.cell.resources.has(resource) && this.view.resources.has(resource)) resource.dispose();
      handle.cell.resources.delete(resource);
      this.view.resources.delete(resource);
    }
    if (handle.cell.streetGreenery === handle) handle.cell.streetGreenery = null;
  }
}
