import { loadStreetFoliage, loadStreetBench, disposeStreetModel } from './street-models.mjs';
import { woodlandTreeGeometry } from './woodland-tree.mjs';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { districtStreetDressing } from '../../src/generation/dressing/street-greenery.ts';

const leafTints = [0xd8ebbc, 0xb9d8a0, 0xe7deb0, 0xd6e5c0, 0xf0e4b3];
const forestTints = [0xdce6ba, 0xb0c495, 0xe0d2a3, 0xc1d2a8, 0xd1daae];
const up = new THREE.Vector3(0, 1, 0);
const CANOPY_LOD_IN_METERS = 55;
const CANOPY_LOD_OUT_METERS = 70;
const CANOPY_LOD_UPDATE_MS = 125;
const WOODLAND_LOD_IN_METERS = 30;
const WOODLAND_LOD_OUT_METERS = 38;
const WOODLAND_FORMS = 3;

function mergeParts(parts) {
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  geometry.computeBoundingSphere();
  return geometry;
}

function treeGeometry(variant = 'district', distant = false) {
  if (variant==='conifer') {
    const layers=distant?2:5;
    const parts=[[new THREE.CylinderGeometry(.07,.12,.78,7).translate(0,.39,0),new THREE.Color(0x705344)]];
    for (let i=0;i<layers;i++) {
      const k=i/layers;
      parts.push([new THREE.ConeGeometry(1-.8*k,.58-.19*k,distant?6:11).rotateY(i*.8).translate(0,.38+.63*k,0),
        new THREE.Color(i%2?0x526d52:0x3e5e48)]);
    }
    return paintedGeometry(parts);
  }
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
  const pale = new THREE.Color(0xe8e5da), blue = new THREE.Color(0x2b638a);
  if(kind==='boulder')return paintedGeometry([
    [new THREE.DodecahedronGeometry(1).scale(.50,.50,.43).rotateY(.57).translate(0,.21,0),new THREE.Color(0x948879)],
    [new THREE.IcosahedronGeometry(.24).scale(.8,1,1.1).translate(.32,.07,.25),new THREE.Color(0x827568)],
  ]);
  if(kind==='stump')return paintedGeometry([
    [new THREE.CylinderGeometry(.37,.51,.94,8).translate(0,.47,0),new THREE.Color(0x695039)],
    [new THREE.CylinderGeometry(.36,.36,.045,8).translate(0,.95,0),new THREE.Color(0xb09062)],
  ]);
  if(kind==='fence' || kind==='wood_fence'){
    const paint=kind==='wood_fence'?wood:iron;
    return paintedGeometry([box(1,1,.055,0,.5,-.475,paint),box(.6,.08,1,0,.27,0,paint),box(.6,.08,1,0,.82,0,paint),
      ...[-.27,-.08,.11,.30].map(z=>box(.47,.77,.038,0,.51,z,paint))]);
  }
  if (kind==='bus_stop') return paintedGeometry([
    box(.12,.96,.22,0,.49,0,iron), box(1,.17,.44,0,.87,0,blue),
    box(.77,.09,.055,0,.87,.25,pale),box(.58,.16,.15,0,.59,0,pale),
  ]);
  if (kind==='memorial') return paintedGeometry([
    box(1,.12,1,0,.06,0,iron),box(.77,.12,.77,0,.18,0,pale),
    [new THREE.CylinderGeometry(.21,.35,.67,4).rotateY(Math.PI/4).translate(0,.57,0),new THREE.Color(0xa8a59a)],
    [new THREE.ConeGeometry(.22,.15,4).rotateY(Math.PI/4).translate(0,.975,0),pale],
    box(.26,.15,.035,0,.43,.24,iron),
  ]);
  if (kind==='vine') return paintedGeometry([
    ...[-.44,.44].map(z=>box(.09,1,.035,0,.50,z,wood)),box(.035,.025,1,0,.76,0,iron),
    ...[-.34,0,.34].map((z,i)=>[new THREE.IcosahedronGeometry(1,1).scale(.47,.27,.22).translate(0,.59+i%2*.08,z),
      new THREE.Color(i%2?0x657e39:0x496633)]),
  ]);
  if (kind==='soccer_goal') return paintedGeometry([
    ...[-.49,.49].flatMap(x=>[box(.019,1,.07,x,.50,.45,pale),box(.019,.05,.97,x,.025,0,pale)]),
    box(1,.033,.07,0,.98,.45,pale),
    ...[-.45,-.30,-.15,0,.15,.30,.45].map(x=>box(.006,.67,.015,x,.34,-.45,pale)),
    ...[.12,.25,.38,.51,.64].map(y=>box(.98,.009,.015,0,y,-.45,pale)),
  ]);
  if (kind==='basket') return paintedGeometry([
    box(.07,.90,.08,0,.45,-.4,iron),box(.07,.035,.65,0,.88,-.10,iron),
    box(1,.25,.06,0,.875,.23,pale),
    [new THREE.TorusGeometry(.16,.015,5,14).rotateX(Math.PI/2).translate(0,.807,.40),new THREE.Color(0xb8512f)],
  ]);
  if (kind==='swing') return paintedGeometry([
    ...[-.47,.47].flatMap(x=>[-.34,.34].map(z=>box(.06,.98,.06,x,.49,z,wood))),
    box(1,.065,.10,0,.97,0,wood),...[-.17,.17].map(x=>box(.014,.72,.018,x,.60,0,iron)),
    box(.40,.055,.22,0,.24,0,blue),
  ]);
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
    if (kind === 'fern') {
      transform.scale.set(entry.radiusMeters, entry.heightMeters, entry.radiusMeters);
    } else if (kind === 'tree') {
      // Elongation and bearing vary for each tree and stay identical in both LODs.
      const spread=.86+.06*entry.leafTint;
      transform.scale.set(entry.radiusMeters*spread, entry.heightMeters, entry.radiusMeters/spread);
      const palette = entry.variant === 'woodland' || entry.variant === 'conifer' ? forestTints : leafTints;
      mesh.setColorAt(i, tint.setHex(palette[entry.leafTint]));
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
  if (!trees.length) return [];
  if (Math.max(max[0] - min[0], max[2] - min[2]) <= 90) return [trees];
  const midX = (min[0] + max[0]) / 2, midZ = (min[2] + max[2]) / 2;
  const buckets = [[], [], [], []];
  for (const tree of trees) buckets[Number(tree.position[0] >= midX) + 2 * Number(tree.position[2] >= midZ)].push(tree);
  return buckets.filter(bucket => bucket.length);
}

function updateWoodlandLod(lod, camera, force) {
  const { trees, nearForTree, nearFlags, meshes, distant, matrices, colors } = lod;
  let changed = force;
  for (const [i, { position: [x, y, z] }] of trees.entries()) {
    const limit = nearFlags[i] ? WOODLAND_LOD_OUT_METERS : WOODLAND_LOD_IN_METERS;
    const near = Number((camera.x - x) ** 2 + (camera.y - y) ** 2 + (camera.z - z) ** 2 < limit ** 2);
    if (near !== nearFlags[i]) changed = true;
    nearFlags[i] = near;
  }
  if (!changed) return false;

  for (const mesh of meshes) mesh.count = 0;
  for (const [i, nearMesh] of nearForTree.entries()) {
    const mesh = nearFlags[i] ? nearMesh : distant;
    const slot = mesh.count++;
    mesh.instanceMatrix.array.set(matrices.subarray(i * 16, (i + 1) * 16), slot * 16);
    mesh.instanceColor.array.set(colors.subarray(i * 3, (i + 1) * 3), slot * 3);
  }
  for (const mesh of meshes) {
    mesh.visible = mesh.count > 0;
    if (!mesh.visible) continue;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }
  return true;
}

/** The owning cell controls visibility and rebase for street scenery. */
export class StreetGreeneryView {
  constructor(view) {
    this.view = view;
    this.localCamera = new THREE.Vector3();
    this.geometries = new Map();
    this.materials = new Map();
    this.models = new Map();
  }

  woodlandMaterial() {
    const current = this.materials.get('woodland');
    if (current) return current;
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: .94 });
    this.materials.set('woodland', material);
    const barkUrl = new URL('../assets/streets/woodland-bark.webp', import.meta.url).href;
    new THREE.TextureLoader().loadAsync(barkUrl).then(texture => {
      if (this.materials.get('woodland') !== material) {
        texture.dispose();
        return;
      }
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = texture.wrapT = THREE.MirroredRepeatWrapping;
      texture.anisotropy = Math.min(4, this.view.renderer.capabilities.getMaxAnisotropy());
      texture.needsUpdate = true;
      material.userData.barkTexture = texture;
      material.customProgramCacheKey = () => 'zerana-woodland-bark';
      material.onBeforeCompile = shader => {
        shader.uniforms.woodlandBarkMap = { value: texture };
        shader.vertexShader = 'attribute vec2 woodlandBarkUv; attribute float woodlandBark; varying vec3 vWoodlandBark;\n'
          + shader.vertexShader.replace('#include <begin_vertex>', `
            #include <begin_vertex>
            vWoodlandBark = vec3(woodlandBarkUv, woodlandBark);
          `);
        shader.fragmentShader = 'uniform sampler2D woodlandBarkMap; varying vec3 vWoodlandBark;\n'
          + shader.fragmentShader.replace('#include <color_fragment>', `
            #include <color_fragment>
            if (vWoodlandBark.z > .5) {
              vec3 bark = texture2D(woodlandBarkMap, vWoodlandBark.xy * vec2(2., 5.)).rgb;
              diffuseColor.rgb = mix(diffuseColor.rgb, bark, .72);
            }
          `);
      };
      material.needsUpdate = true;
    }, () => { /* Vertex colours give the mesh bark when the optional scan is unavailable. */ });
    return material;
  }

  stage(cell, bundle) {
    const dressing = bundle.dressing ?? (bundle.buildings && districtStreetDressing(cell.packet, bundle.buildings,
      [bundle.roadSurface, bundle.water].filter(Boolean)));
    if (!dressing) return null;
    const { trees, lamps, furnishings = [], ferns = [] } = dressing;
    if (!trees.length && !lamps.length && !furnishings.length && !ferns.length) return null;
    const group = new THREE.Group();
    const meshes = [], resources = [], loadLevels = [];
    let woodland = null;
    group.visible = false;
    const geometryFor = (name, build) => {
      if (!this.geometries.has(name)) this.geometries.set(name, build());
      return this.geometries.get(name);
    };
    const attach = mesh => {
      resources.push(mesh);
      meshes.push(mesh);
      group.add(mesh);
    };
    const defaultMaterial = foliage => {
      if (!this.materials.has(foliage)) this.materials.set(foliage, new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: foliage ? 0.94 : 0.72, metalness: foliage ? 0 : 0.1,
      }));
      return this.materials.get(foliage);
    };
    const append = (name, build, entries, kind, shadows = true, distantBuild) => {
      if (!entries.length) return;
      const foliage = kind === 'tree' || kind === 'hedge' || kind === 'fern';
      const mesh = streetInstances(name, geometryFor(name, build), defaultMaterial(foliage), entries, kind, shadows);
      if (kind === 'fern') mesh.userData.streetModel = 'fern';
      if (kind === 'bench') mesh.userData.streetModel = 'bench';
      if (kind === 'tree' && !name.endsWith('conifer') && !name.endsWith('orchard')) mesh.userData.streetModel = name.endsWith('scrub') ? 'shrub' : 'tree';
      if (kind === 'hedge') {
        mesh.userData.streetModel = 'shrub';
        mesh.userData.hedge = true;
      }
      attach(mesh);
      if (!distantBuild) return;
      const distant = new THREE.InstancedMesh(geometryFor(name + '-distance', distantBuild), mesh.material, mesh.count);
      distant.name = name + '-distance';
      distant.instanceMatrix = mesh.instanceMatrix;
      distant.instanceColor = mesh.instanceColor;
      distant.computeBoundingSphere();
      distant.visible = false;
      attach(distant);
      loadLevels.push({ near: mesh, distant });
    };
    try {
      if (bundle.dressing) {
        const broadleaves = trees.filter(tree => tree.variant === 'woodland');
        if (broadleaves.length) {
          const material = this.woodlandMaterial();
          const forms = broadleaves.map(tree => {
            const turn = tree.bearingRad / (2 * Math.PI);
            return Math.floor((turn - Math.floor(turn)) * WOODLAND_FORMS);
          });
          const nearByForm = Array.from({ length: WOODLAND_FORMS }, (_, form) => {
            const entries = broadleaves.filter((_, index) => forms[index] === form);
            if (!entries.length) return null;
            const name = `woodland-tree-3d-${form}`;
            return streetInstances(name, geometryFor(name, () => woodlandTreeGeometry(form)), material, entries, 'tree', true);
          });
          const distant = streetInstances('woodland-tree-distant', geometryFor('woodland-tree-distant', () => treeGeometry('woodland', true)),
            defaultMaterial(true), broadleaves, 'tree', true);
          distant.userData.streetModel = 'woodland';
          const levels = [...nearByForm.filter(Boolean), distant];
          for (const mesh of levels) {
            mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
            attach(mesh);
          }
          woodland = { trees: broadleaves, nearForTree: forms.map(form => nearByForm[form]), distant,
            nearFlags: new Uint8Array(broadleaves.length), meshes: levels,
            matrices: distant.instanceMatrix.array.slice(), colors: distant.instanceColor.array.slice() };
        }
        for (const variant of ['street','scrub','conifer','orchard']) {
          for (const batch of treeBatches(trees.filter(tree => tree.variant === variant), cell.packet.bounds)) {
            append('procedural-trees-' + variant, () => treeGeometry(variant), batch, 'tree',
              variant === 'street' || variant === 'conifer',
              () => treeGeometry(variant, true));
          }
        }
      } else append('procedural-street-trees', treeGeometry, trees, 'tree');
      for (const batch of treeBatches(ferns,cell.packet.bounds)) {
        append('forest-ferns', () => treeGeometry('scrub',true), batch, 'fern', false);
        loadLevels.push({near:meshes.at(-1),distant:null});
      }
      append('procedural-street-lamps', lampGeometry, lamps, 'lamp');
      for (const kind of ['hedge','bench','bin','bollard','bus_shelter','bus_stop','memorial','fence','wood_fence','stump','boulder','vine','soccer_goal','basket','swing']) {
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
      const woodlandBytes = woodland ? woodland.nearFlags.byteLength + woodland.matrices.byteLength + woodland.colors.byteLength : 0;
      return { cell, group, meshes, resources, trees, lamps, furnishings, ferns, loadLevels, woodland, lastLodUpdate: -Infinity,
        stats: { bytes: bytes + woodlandBytes }, disposed: false };
    } catch (error) {
      group.removeFromParent();
      for (const resource of resources) resource.dispose();
      throw error;
    }
  }

  applyModel(mesh, model) {
    mesh.geometry = mesh.userData.hedge ? model.hedgeGeometry : model.geometry;
    mesh.material = model.material;
    mesh.computeBoundingSphere();
    if (mesh.castShadow && model.depthMaterial) {
      mesh.customDepthMaterial = model.depthMaterial;
      this.view.renderer.shadowMap.needsUpdate = true;
    }
  }

  requestModel(mesh) {
    const kind = mesh.userData.streetModel;
    if (!kind) return;
    let entry = this.models.get(kind);
    if (!entry) {
      entry = { model: null, waiting: new Set() };
      this.models.set(kind, entry);
      const loading = kind === 'bench' ? loadStreetBench() : loadStreetFoliage(kind);
      loading.then(model => {
        if (this.models.get(kind) !== entry) {
          disposeStreetModel(model);
          return;
        }
        entry.model = model;
        for (const pending of entry.waiting) this.applyModel(pending, model);
      }, () => { /* The cell already has procedural geometry for this model. */ })
        .finally(() => { entry.waiting = null; });
    }
    if (entry.model) this.applyModel(mesh, entry.model);
    else entry.waiting?.add(mesh);
  }

  compile(handle) {
    if (!handle || handle.disposed) return;
    // A slow decorative download must never hold a cell or its neighbours in staging.
    for (const mesh of handle.meshes) this.requestModel(mesh);
    return this.view.renderer.compileAsync(handle.group, this.view.camera, this.view.scene);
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
    if (!handle || handle.disposed || (!handle.woodland && !handle.loadLevels.length)) return;
    const now = performance.now();
    if (!force && now - handle.lastLodUpdate < CANOPY_LOD_UPDATE_MS) return;
    handle.lastLodUpdate = now;
    const camera = this.view.camera.getWorldPosition(this.localCamera);
    handle.group.worldToLocal(camera);
    if (handle.woodland && updateWoodlandLod(handle.woodland, camera, force)) {
      this.view.renderer.shadowMap.needsUpdate = true;
    }
    for (const { near, distant } of handle.loadLevels) {
      const { center, radius } = near.boundingSphere;
      const distance = camera.distanceTo(center) - radius;
      const threshold = near.visible ? CANOPY_LOD_OUT_METERS : CANOPY_LOD_IN_METERS;
      const visible = distance < (distant ? threshold : 40);
      if (visible !== near.visible && near.castShadow) this.view.renderer.shadowMap.needsUpdate = true;
      near.visible = visible;
      if (distant) distant.visible = !near.visible;
    }
  }

  dispose() {
    this.materials.get('woodland')?.userData.barkTexture?.dispose();
    for (const resource of [...this.geometries.values(), ...this.materials.values()]) resource.dispose();
    for (const entry of this.models.values()) {
      entry.waiting?.clear();
      disposeStreetModel(entry.model);
    }
    this.models.clear();
    this.geometries.clear();
    this.materials.clear();
  }

  remove(handle) {
    if (!handle || handle.disposed) return;
    handle.disposed = true;
    handle.group.removeFromParent();
    for (const resource of handle.resources) {
      this.models.get(resource.userData.streetModel)?.waiting?.delete(resource);
      if (handle.cell.resources.has(resource) && this.view.resources.has(resource)) resource.dispose();
      handle.cell.resources.delete(resource);
      this.view.resources.delete(resource);
    }
    if (handle.cell.streetGreenery === handle) handle.cell.streetGreenery = null;
  }
}
