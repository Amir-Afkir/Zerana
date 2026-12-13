import { warmUniforms } from './stream-renderer.mjs';
import { loadStreetFoliage, loadStreetFurniture, disposeStreetModel, STREET_FURNITURE_MODELS } from './street-models.mjs';
import { sidewalkGeometry, sidewalkMaterial } from './sidewalk-scenes.mjs';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addCurbVehicles, districtParkedVehicles, parkedVehicles } from '../../src/physics/parking-vehicles.ts';
import { disposeParkedVehicleModels, loadParkedVehicleModels, vehicleBatch, vehicleGeometry, vehicleMaterial } from './vehicle-models.mjs';
import { refitStreetFixtures, refitTraffic, trafficModelParts } from './traffic-fixtures.mjs';
import { STREET_TRAFFIC_MODELS } from '../../src/generation/roads/traffic-layout.ts';
import { districtStreetDressing, MANHATTAN_FIXTURES } from '../../src/generation/dressing/street-greenery.ts';
import { distantManhattanFixture, loadManhattanStreetKit, manhattanFireEscapes, manhattanRanges } from './manhattan-street-models.mjs';
import { inManhattan } from '../../src/generation/dressing/manhattan.ts';
import { treeInstanceAppearance } from './woodland-canopy.mjs';
import { clearHedgeEntrances } from './district-frontage.mjs';
import { distantFurniture, furnitureRanges } from './street-furniture.mjs';
import { circuitIndex } from '../game/power-grid.mjs';
import { lampGlowGeometry, lampGlowMaterial } from './street-lamp-glow.mjs';
import { buildGroundPlants, canRenderGroundPlants, groundPlantGeometry, groundPlantMaterial, prepareGroundPlantPlots } from './ground-plants.mjs';

const up = new THREE.Vector3(0, 1, 0);
const CANOPY_LOD_IN_METERS = 55;
const CANOPY_LOD_OUT_METERS = 70;
const VEHICLE_LOD_IN_METERS = 27;
const VEHICLE_LOD_OUT_METERS = 34;
const CANOPY_LOD_UPDATE_MS = 125;
const MAX_MESHES_PER_UPLOAD = 3;
const PLANT_LOD = {
  oak: { enter: 27, leave: 34, distance: Infinity },
  pine: { enter: 24, leave: 31, distance: Infinity },
  fern: { enter: 11, leave: 15, distance: 42 },
};

function mergeParts(parts) {
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  geometry.computeBoundingSphere();
  return geometry;
}

function treeGeometry(variant = 'district', distant = false) {
  if (variant==='conifer') {
    if (!distant) return coniferGeometry();
    const bark = new THREE.Color(0x705344);
    const parts = [[new THREE.CylinderGeometry(.035,.075,.94,6).translate(0,.47,0), bark]];
    for (let i = 0; i < 4; i++) {
      const k = i / 3;
      parts.push([new THREE.ConeGeometry(.90-.70*k,.35-.11*k,7).rotateY(i*.8).translate(0,.39+.49*k,0),
        new THREE.Color(i % 2 ? 0x526d52 : 0x3e5e48)]);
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

function coniferGeometry() {
  const bark = new THREE.Color(0x695343);
  const needles = [0x455842, 0x4e6547, 0x617450].map(color => new THREE.Color(color));
  const parts = [[new THREE.CylinderGeometry(.007,.074,1,7).translate(0,.5,0), bark]];
  const faces = needles.map(() => []);
  function spray(base, angle, reach, width, rise, vertices) {
    const direction = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    const lateral = new THREE.Vector3(-direction.z, 0, direction.x);
    const tip = base.clone().addScaledVector(direction, reach).addScaledVector(up, rise);
    for (const side of [-1, 1]) {
      for (let stem = 0; stem < 7; stem++) {
        const t = (stem + (side < 0 ? .4 : 0)) / 8;
        const size = (.68 + .27*Math.sin(angle*5 + stem*1.6))*(1-.64*t);
        const root = base.clone().lerp(tip,t).addScaledVector(lateral,-side*width*.17);
        const end = base.clone().lerp(tip,t+.19);
        const needle = end.clone().addScaledVector(lateral,side*(width*size))
          .addScaledVector(up,(.021+.019*Math.sin(stem*2+angle))*size);
        end.addScaledVector(lateral,side*width*.24);
        // Needles read from both the canopy and the ground.
        vertices.push(...root,...needle,...end,...root,...end,...needle);
      }
    }
  }
  for (let ring = 0; ring < 8; ring++) {
    const count = ring < 5 ? 5 : 3;
    for (let branch = 0; branch < count; branch++) {
      const angle = ring * 2.4 + branch * 2 * Math.PI / count;
      const reach = (.97 - .111 * ring) * (.81 + .19 * Math.sin(angle * 2.5));
      const stem = new THREE.Vector3(0, .23 + ring*.099 + .038*Math.sin(angle*2.7), 0);
      const split = stem.clone().add(new THREE.Vector3(reach*.40*Math.cos(angle), -.033, reach*.40*Math.sin(angle)));
      const axis = split.clone().sub(stem);
      const branchMesh = new THREE.CylinderGeometry(.008,.025-ring*.002,axis.length(),4,1,true)
        .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up,axis.normalize()))
        .translate(...stem.clone().lerp(split,.5));
      parts.push([branchMesh, bark]);
      spray(split,angle,reach*.64,reach*.18,.015+.035*Math.cos(angle),faces[(ring+branch)%3]);
      for (const side of [-1, 1]) {
        const fan = reach*(.47+.09*Math.sin(angle+side));
        spray(split,angle+side*.82,fan,fan*.21,-.019+.026*Math.sin(angle*3+side),faces[(ring+branch+1)%3]);
      }
    }
  }
  for (const [i, positions] of faces.entries()) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.computeVertexNormals();
    parts.push([geometry, needles[i]]);
  }
  return paintedGeometry(parts);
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
  if(kind==='garden_fence'){
    const stone=new THREE.Color(0x9a8b76);
    return paintedGeometry([box(.76,.27,1,0,.135,0,stone),box(1,.055,1,0,.285,0,pale),
      box(.95,1,.072,0,.5,-.465,stone),box(.38,.042,.98,0,.82,0,iron),
      ...[-.34,-.23,-.12,-.01,.10,.21,.32,.43].map(z=>box(.28,.62,.019,0,.61,z,iron))]);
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
  if (kind === 'bus_shelter') return paintedGeometry([
    ...[-.46, .46].flatMap(z => [
      box(.052, .95, .026, -.45, .47, z, iron), box(.055, .95, .026, .38, .47, z, iron),
    ]),
    box(1, .045, 1, 0, .97, 0, iron), box(.035, .79, .94, -.46, .52, 0, new THREE.Color(0x879e9d)),
    box(.33, .035, .68, -.27, .28, 0, wood),
    box(.043, .26, .044, -.27, .14, -.28, iron), box(.043, .26, .044, -.27, .14, .28, iron),
  ]);
  throw new Error('STREET_FURNITURE_KIND');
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
      treeInstanceAppearance(transform.scale,tint,entry.radiusMeters,entry.heightMeters,entry.leafTint,
        entry.variant==='woodland'||entry.variant==='conifer');
      mesh.setColorAt(i,tint);
    } else if (manhattanRanges[kind]) {
      transform.scale.set(1,entry.verticalScale??1,1);
    } else if (kind !== 'lamp' && kind !== 'traffic') {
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

function updatePlantLod(lod, camera, force, touchesShadow) {
  const { entries, levels, bands, matrices, colors, range } = lod;
  let changed = force;
  for (const [i, { position: [x, y, z] }] of entries.entries()) {
    const squared = (camera.x - x) ** 2 + (camera.y - y) ** 2 + (camera.z - z) ** 2;
    const limit = bands[i] === 1 ? range.leave : range.enter;
    const band = squared < limit ** 2 ? 1 : squared < range.distance ** 2 ? 0 : 2;
    if (band !== bands[i]) changed = true;
    bands[i] = band;
  }
  if (!changed) return false;

  // Both bounds matter. An instance leaving a band can remove a shadow.
  const previousShadow=levels.some(mesh=>mesh.visible&&mesh.castShadow&&touchesShadow(mesh));
  for (const mesh of levels) mesh.count = 0;
  for (const [i, band] of bands.entries()) {
    if (band === 2) continue;
    const mesh = levels[band];
    const slot = mesh.count++;
    mesh.instanceMatrix.array.set(matrices.subarray(i * 16, (i + 1) * 16), slot * 16);
    if (colors) mesh.instanceColor.array.set(colors.subarray(i * 3, (i + 1) * 3), slot * 3);
  }
  for (const mesh of levels) {
    mesh.visible = mesh.count > 0;
    if (!mesh.visible) continue;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }
  return previousShadow||levels.some(mesh=>mesh.visible&&mesh.castShadow&&touchesShadow(mesh));
}

/** The owning cell controls visibility and rebase for street scenery. */
export class StreetGreeneryView {
  constructor(view) {
    this.view = view;
    this.localCamera = new THREE.Vector3();
    this.geometries = new Map();
    this.materials = new Map();
    this.models = new Map();
    this.furniture = null;
    this.disposed = false;
    this.windTime = {value:0,focus:{value:0},season:{value:0}};
  }

  stage(cell, bundle, gardenPlants = [], building, plots) {
    const work=this.prepare(cell,bundle,gardenPlants,building,plots);
    for(let result=work.next();;result=work.next())if(result.done)return result.value;
  }

  vehicleAppearance(body) {
    const model=this.vehicleModels?.get(body);
    if(model)return model.near;
    if(!this.geometries.has(body))this.geometries.set(body,vehicleGeometry(body));
    return {geometry:this.geometries.get(body),material:this.vehiclePaint()};
  }

  vehiclePaint(){
    if(!this.materials.has('parked-vehicles'))this.materials.set('parked-vehicles',vehicleMaterial());
    return this.materials.get('parked-vehicles');
  }

  *prepare(cell, bundle, gardenPlants = [], building, plots) {
    const dressing = bundle.dressing ?? (bundle.buildings && districtStreetDressing(cell.packet, bundle.buildings,
      [bundle.roadSurface, bundle.water].filter(Boolean)));
    const { trees=[], lamps:sourceLamps=[], furnishings: streetFurniture=[], ferns=[], traffic:signs=[] } = dressing??{};
    const doors=building?.doors??[];
    const lamps=sourceLamps.some(lamp=>lamp.variant) ?
      [...sourceLamps.filter(lamp=>!lamp.variant),...refitStreetFixtures(sourceLamps.filter(lamp=>lamp.variant),bundle.streetIndex,doors)] :
      sourceLamps;
    const cityFixtures=streetFurniture.filter(item=>item.kind.startsWith('ny-')||item.kind.startsWith('street-'));
    const {x,y,level}=cell.packet.id??{};
    const n=2**level;
    const escapes=Number.isFinite(n)&&inManhattan((x+.5)/n,(y+.5)/n) ?
      manhattanFireEscapes(building?.renderedBuildings) : [];
    const qualified=clearHedgeEntrances(cityFixtures.length ?
      [...streetFurniture.filter(item=>!item.kind.startsWith('ny-')&&!item.kind.startsWith('street-')),...refitStreetFixtures(cityFixtures,bundle.streetIndex,doors)] :
      streetFurniture,doors);
    const furnishings=gardenPlants.length ? [...qualified,...gardenPlants] : qualified;
    const traffic=refitTraffic(signs,bundle.streetIndex,building?.doors??[]);
    const parkingOptions={
      ground:bundle.colliderIndex, buildings:bundle.buildings?.buildings, entrances:building?.doors,
      obstacles:[...lamps,...trees,...furnishings,...traffic].map(item=>item.position),
    };
    const vehicles=bundle.districtParking ? districtParkedVehicles(cell.packet,parkingOptions) :
      parkedVehicles(cell.packet,bundle.landCover,parkingOptions);
    if(dressing?.curbBays?.length)addCurbVehicles(vehicles,dressing.curbBays,cell.packet,parkingOptions);
    const group = new THREE.Group();
    const meshes = [], resources = [], loadLevels = [];
    const plants = [], furnitureLods = [];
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
      const ny=manhattanRanges[kind];
      if(ny)this.loadManhattanKit();
      const asset = ny ? this.manhattanModels?.get(kind) : this.furniture?.get(kind);
      const range = ny ?? furnitureRanges[kind];
      // The lightweight mesh also fills in while the GLB is unavailable.
      const distanceShape = range && geometryFor(name + '-distance', () => ny ? distantManhattanFixture(kind) : distantFurniture(kind));
      const mesh = streetInstances(name, asset?.geometry??distanceShape??geometryFor(name, build),asset?.material??defaultMaterial(foliage),entries,kind,shadows);
      if(STREET_FURNITURE_MODELS.has(kind))mesh.userData.streetFurniture=kind;
      if(ny)mesh.userData.manhattanFixture=kind;
      if (name.endsWith('scrub')) mesh.userData.streetModel = 'shrub';
      if (kind === 'hedge') {
        mesh.userData.streetModel = 'shrub';
        mesh.userData.hedge = true;
      }
      attach(mesh);
      if (range && this.view.camera) {
        const far = new THREE.InstancedMesh(distanceShape, defaultMaterial(false), mesh.count);
        far.name = name + '-distance';
        far.castShadow = mesh.castShadow && !ny;
        far.receiveShadow = true;
        far.visible = false;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        far.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        attach(far);
        furnitureLods.push({ entries, levels: [far,mesh], range, bands: new Uint8Array(entries.length),
          matrices: mesh.instanceMatrix.array.slice() });
      }
      if (!distantBuild) return true;
      const distant = new THREE.InstancedMesh(geometryFor(name + '-distance', distantBuild), mesh.material, mesh.count);
      distant.name = name + '-distance';
      distant.instanceMatrix = mesh.instanceMatrix;
      distant.instanceColor = mesh.instanceColor;
      distant.computeBoundingSphere();
      distant.visible = false;
      attach(distant);
      loadLevels.push({ near: mesh, distant });
      return true;
    };
    const appendPlant = (species, entries, fallback, shadows) => {
      if (!entries.length) return;
      const kind = species === 'fern' ? 'fern' : 'tree';
      const levels = [species === 'fern' ? 'fern' : `${species}-canopy`, `${species}-mesh`].map((model, band) => {
        const name = `${species}-vegetation-${band}`;
        const mesh = streetInstances(name, geometryFor(name, () => fallback(band)), defaultMaterial(true), entries, kind, shadows);
        mesh.userData.streetModel = model;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage);
        attach(mesh);
        return mesh;
      });
      plants.push({ entries, levels, range: PLANT_LOD[species], bands: new Uint8Array(entries.length),
        matrices: levels[0].instanceMatrix.array.slice(), colors: levels[0].instanceColor?.array.slice() });
      return true;
    };
    let committed=false;
    try {
      let groundPlants=null;
      if (canRenderGroundPlants(cell.packet,bundle.landCover)) {
        if (!this.materials.has('ground-plants')) {
          const material=groundPlantMaterial(this.windTime);
          this.view.haze?.apply(material);
          this.materials.set('ground-plants',material);
        }
        const roots=plots??prepareGroundPlantPlots(cell.packet,bundle.landCover,bundle.buildings,
          [bundle.roadSurface,bundle.water].filter(Boolean),building?.approaches);
        groundPlants=buildGroundPlants(roots,geometryFor('ground-plants',groundPlantGeometry),
          this.materials.get('ground-plants'));
        if (groundPlants) {
          group.add(groundPlants);
          meshes.push(groundPlants);
          resources.push(groundPlants.geometry);
          yield;
        }
      }
      if(appendPlant('oak', trees.filter(tree => !tree.variant || tree.variant === 'woodland' || tree.variant === 'street' ||
        (!bundle.dressing && tree.variant==='orchard')),
        band => treeGeometry('woodland', !band), true))yield;
      if(appendPlant('pine', trees.filter(tree => tree.variant === 'conifer'), band => treeGeometry('conifer', !band), true))yield;
      if(appendPlant('fern', ferns, () => treeGeometry('scrub', true), false))yield;
      if (bundle.dressing) {
        for (const variant of ['scrub','orchard']) {
          for (const batch of treeBatches(trees.filter(tree => tree.variant === variant), cell.packet.bounds)) {
            if(append('procedural-trees-' + variant, () => treeGeometry(variant), batch, 'tree', false,
              () => treeGeometry(variant, true)))yield;
          }
        }
      }
      if(append('procedural-street-lamps', null, lamps.filter(lamp=>!lamp.variant), 'lamp'))yield;
      if(append('manhattan-street-lamps', null, lamps.filter(lamp=>lamp.variant==='manhattan'), 'ny-lamp'))yield;
      let lampGlow;
      if (lamps.length && this.view.streetLampNight) {
        const geometry = lampGlowGeometry(lamps,bundle.roadSurface,circuitIndex(cell.packet.id));
        if (geometry) {
          if (!this.materials.has('lamp-glow')) this.materials.set('lamp-glow',lampGlowMaterial(this.view.streetLampNight,this.view.daySky?.uniforms.districtWeather,this.view.daySky?.uniforms.districtGrid));
          lampGlow = new THREE.Mesh(geometry,this.materials.get('lamp-glow'));
          lampGlow.name = 'street-lamp-glow';
          group.add(lampGlow);
          meshes.push(lampGlow);
          resources.push(geometry);
          yield;
        }
      }
      for (const model of STREET_TRAFFIC_MODELS){
        if(append('procedural-traffic-'+model,()=>paintedGeometry(trafficModelParts(model)),
          traffic.filter(item=>item.model===model),'traffic'))yield;
      }
      if (vehicles.length) {
        this.loadVehicles();
        for(const body of new Set(vehicles.map(car=>car.body))){
          const batch=vehicles.filter(vehicle=>vehicle.body===body);
          if(!batch.length)continue;
          const model=this.vehicleModels?.get(body);
          const {geometry,material}=this.vehicleAppearance(body);
          const near=vehicleBatch(geometry,material,batch);
          const distant=new THREE.InstancedMesh(geometryFor(body+'-distance',()=>vehicleGeometry(body,true)),
            this.vehiclePaint(),near.count);
          distant.name=near.name+'-distance';
          distant.instanceMatrix=near.instanceMatrix;
          distant.instanceColor=near.instanceColor;
          distant.castShadow=false;
          distant.receiveShadow=true;
          distant.computeBoundingSphere();
          distant.visible=false;
          attach(near);
          attach(distant);
          loadLevels.push({near,distant,body,vehicles:batch});
          yield;
        }
      }
      for (const kind of ['hedge','bench','bin','bollard','bus_shelter','bus_stop','memorial','fence','wood_fence','garden_fence','stump','boulder','vine','soccer_goal','basket','swing']) {
        if(append('procedural-furniture-' + kind, () => furnitureGeometry(kind),
          furnishings.filter(item => item.kind === kind), kind, kind !== 'hedge'))yield;
      }
      for (const kind of MANHATTAN_FIXTURES){
        if(append('manhattan-'+kind,null,furnishings.filter(item=>item.kind===kind),kind,kind!=='ny-grate'))yield;
      }
      for (const kind of ['ny-fire-escape','ny-fire-stair']){
        if(append('manhattan-'+kind,null,escapes.filter(item=>item.kind===kind),kind))yield;
      }
      const sidewalk=sidewalkGeometry(furnishings);
      if(sidewalk){
        if(!this.materials.has('pavement')){
          const material=sidewalkMaterial(this.windTime);
          this.view.haze?.apply(material);
          this.materials.set('pavement',material);
        }
        const mesh=new THREE.Mesh(sidewalk,this.materials.get('pavement'));
        mesh.name='sidewalk-scenes';
        mesh.receiveShadow=mesh.castShadow=true;
        group.add(mesh);
        meshes.push(mesh);
        resources.push(sidewalk);
        loadLevels.push({near:mesh,pavement:true});
        yield;
      }
      if (!meshes.length) return null;
      cell.root.add(group);
      for (const resource of resources) {
        this.view.own(resource);
        cell.resources.add(resource);
      }
      const attributes = new Set([
        ...meshes.flatMap(mesh => [mesh.instanceMatrix, mesh.instanceColor].filter(Boolean)),
        ...(sidewalk?[sidewalk.index,...Object.values(sidewalk.attributes)]:[]),
        ...Object.values(lampGlow?.geometry.attributes ?? {}),
      ]);
      const bytes = [...attributes].reduce((sum, attribute) => sum + attribute.array.byteLength, 0);
      const instanceBytes = [...plants,...furnitureLods].reduce((sum, { bands, matrices, colors }) =>
        sum + bands.byteLength + matrices.byteLength + (colors?.byteLength ?? 0), 0);
      const groundGeometry=groundPlants?.geometry;
      const groundBytes=groundGeometry ? [groundGeometry.index,...Object.values(groundGeometry.attributes)]
        .reduce((sum,attribute)=>sum+attribute.array.byteLength,groundPlants.userData.selection.plots.byteLength) : 0;
      committed=true;
      return { cell, group, meshes, resources, trees, lamps, lampGlow, furnishings, ferns, vehicles, traffic, loadLevels, plants, furnitureLods, groundPlants,
        lastLodUpdate: -Infinity, uploadCursor: 0, stats: { bytes: bytes + instanceBytes + groundBytes }, disposed: false };
    } finally {
      if(!committed){
        group.removeFromParent();
        for(const resource of resources){
          cell.resources.delete(resource);
          this.view.resources?.delete(resource);
          resource.dispose();
        }
      }
    }
  }

  applyModel(mesh, model) {
    mesh.geometry = mesh.userData.hedge ? model.hedgeGeometry : model.geometry;
    mesh.material = model.material;
    for(const material of [mesh.material].flat())this.view.haze?.apply(material);
    mesh.computeBoundingSphere();
    if (mesh.castShadow && model.depthMaterial) {
      mesh.customDepthMaterial = model.depthMaterial;
      if(mesh.parent?.visible&&mesh.parent.parent?.visible)this.view.renderer.shadowMap.needsUpdate = true;
    }
  }

  requestModel(mesh) {
    const kind = mesh.userData.streetModel;
    if (!kind) return;
    const entry=this.modelEntry(kind);
    if(entry.model)this.applyModel(mesh,entry.model);
    else entry.waiting?.add(mesh);
    return entry.loading;
  }

  modelEntry(kind) {
    let entry = this.models.get(kind);
    if (!entry) {
      entry = { model: null, waiting: new Set() };
      this.models.set(kind, entry);
      const loading = loadStreetFoliage(kind,this.windTime,this.view.canopies);
      entry.loading = loading.then(model => {
        if (this.models.get(kind) !== entry) {
          disposeStreetModel(model);
          return;
        }
        if (!model) return;
        entry.model = model;
        for (const pending of entry.waiting) this.applyModel(pending, model);
      }, () => { /* The cell already has procedural geometry for this model. */ })
        .finally(() => { entry.waiting = null; });
    }
    return entry;
  }

  primeFoliage(){
    for(const kind of ['shrub','oak-canopy']){
      const entry=this.modelEntry(kind);
      entry.loading.then(()=>{
        if(!entry.model||this.disposed||this.view.disposed)return;
        const {geometry,material}=entry.model;
        this.view.warmMesh(new THREE.Mesh(geometry,material));
      }).catch(()=>{ /* The owning cell can still upload the textures. */ });
    }
  }

  loadFurniture() {
    this.furnitureLoading??=loadStreetFurniture().then(assets=>{
      if(!this.disposed)return (this.furniture=assets);
      const released=new Set();
      for(const model of assets.values())disposeStreetModel(model,released);
    },()=>null);
    return this.furnitureLoading;
  }

  async prepareVehicles() {
    const models=await this.loadVehicles();
    if(!models||this.disposed||!this.view.renderer?.compileAsync)return;
    const {view}=this, group=new THREE.Group();
    try{
      for(const {near} of models.values()){
        view.haze?.apply(near.material);
        const mesh=new THREE.InstancedMesh(near.geometry,near.material,1);
        mesh.setColorAt(0,new THREE.Color());
        group.add(mesh);
      }
      await view.renderer.compileAsync(group,view.camera,view.scene);
      if(this.disposed||view.disposed)return;
      for(const mesh of group.children)warmUniforms(view.renderer,mesh.material);
      view.warmMeshes(group.children);
    }catch{ /* Loading the real cell retries its own uploads. */ }
    finally{for(const mesh of group.children)mesh.dispose();}
  }

  loadVehicles() {
    this.vehicleLoading??=loadParkedVehicleModels().then(assets=>{
      if(!this.disposed)return (this.vehicleModels=assets);
      disposeParkedVehicleModels(assets);
    },()=>null);
    return this.vehicleLoading;
  }

  loadManhattanKit() {
    this.manhattanLoading??=loadManhattanStreetKit().then(models=>{
      if(!this.disposed)return (this.manhattanModels=models);
      const released=new Set();
      for(const model of models.values())disposeStreetModel(model,released);
    },()=>null);
    return this.manhattanLoading;
  }

  async compile(handle, waitForAssets = false) {
    if (!handle || handle.disposed) return;
    const models = handle.meshes.map(mesh => [mesh, this.requestModel(mesh)]);
    const vegetation = new Set(handle.plants.flatMap(plant => plant.levels));
    const furniture = handle.meshes.filter(mesh=>mesh.userData.streetFurniture);
    const cityFixtures=handle.meshes.filter(mesh=>mesh.userData.manhattanFixture);
    const [furnitureAssets,vehicleAssets]=await Promise.all([
      furniture.length ? this.loadFurniture() : null,
      handle.vehicles.length ? this.loadVehicles() : null,
    ]);
    if(handle.disposed)return;
    const cityAssets=this.manhattanModels;
    for (const mesh of cityFixtures) {
      const model=cityAssets?.get(mesh.userData.manhattanFixture);
      if(model && mesh.geometry!==model.geometry)this.applyModel(mesh,model);
    }
    if(cityFixtures.length && !cityAssets) this.loadManhattanKit().then(models=>{
      if(handle.disposed||this.disposed||!models)return;
      for(const mesh of cityFixtures){
        const model=models.get(mesh.userData.manhattanFixture);
        if(this.view.detailReveal) this.view.detailReveal.apply(model.material);
        this.applyModel(mesh,model);
      }
      if(cityFixtures.some(mesh=>mesh.castShadow&&mesh.visible)&&handle.group.visible)
        this.view.renderer.shadowMap.needsUpdate=true;
    });
    for(const mesh of furniture){
      const model=furnitureAssets?.get(mesh.userData.streetFurniture);
      if(model&&mesh.geometry!==model.geometry)this.applyModel(mesh,model);
    }
    if(vehicleAssets)for(const {near,body} of handle.loadLevels){
      const model=vehicleAssets.get(body);
      if(!model)continue;
      this.applyModel(near,model.near);

    }
    await Promise.all(models.filter(([mesh]) => waitForAssets || vegetation.has(mesh)).map(([, loading]) => loading));
    if (handle.disposed) return;
    if (this.view.detailReveal) for (const mesh of handle.meshes) {
      if (!mesh.name.startsWith('procedural-traffic-') && !mesh.name.startsWith('procedural-parked-'))
        for (const material of [mesh.material].flat()) this.view.detailReveal.apply(material);
    }
    await this.view.renderer.compileAsync(handle.group, this.view.camera, this.view.scene);
  }

  warmNext(handle) {
    const end=Math.min(handle.meshes.length,handle.uploadCursor+MAX_MESHES_PER_UPLOAD);
    this.view.warmMeshes(handle.meshes.slice(handle.uploadCursor,end));
    handle.uploadCursor=end;
    return end===handle.meshes.length;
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
    if (handle?.lampGlow) handle.lampGlow.visible = this.view.streetLampNight.value > .15;
    if (!handle || handle.disposed || (!handle.plants.length && !handle.loadLevels.length && !handle.furnitureLods?.length)) return;
    const now = performance.now();
    if (!force && now - handle.lastLodUpdate < CANOPY_LOD_UPDATE_MS) return;
    handle.lastLodUpdate = now;
    const camera = this.view.camera.getWorldPosition(this.localCamera);
    handle.group.worldToLocal(camera);
    const visibleCell=handle.cell.root.visible;
    const touchesShadow=mesh=>visibleCell&&(this.view.touchesShadowVolume?.(mesh)??true);
    for (const plant of handle.plants) if (updatePlantLod(plant, camera, force,touchesShadow)) {
      this.view.renderer.shadowMap.needsUpdate = true;
    }
    for (const fixtures of handle.furnitureLods ?? []) if (updatePlantLod(fixtures, camera, force,touchesShadow)) {
      this.view.renderer.shadowMap.needsUpdate = true;
    }
    for (const { near, distant, body, pavement } of handle.loadLevels) {
      const { center, radius } = pavement ? near.geometry.boundingSphere : near.boundingSphere;
      const distance = camera.distanceTo(center) - radius;
      const threshold = pavement ? (near.visible ? 48 : 41) : body
        ? (near.visible ? VEHICLE_LOD_OUT_METERS : VEHICLE_LOD_IN_METERS)
        : (near.visible ? CANOPY_LOD_OUT_METERS : CANOPY_LOD_IN_METERS);
      const visible = distance < threshold;
      if (visible !== near.visible && near.castShadow && (touchesShadow(near)||distant&&touchesShadow(distant)))
        this.view.renderer.shadowMap.needsUpdate = true;
      near.visible = visible;
      if (distant) distant.visible = !near.visible;
    }
  }

  dispose() {
    this.disposed=true;
    for (const resource of [...this.geometries.values(), ...this.materials.values()]) resource.dispose();
    for (const entry of this.models.values()) {
      entry.waiting?.clear();
      disposeStreetModel(entry.model);
    }
    const released=new Set();
    for(const model of this.furniture?.values()??[])disposeStreetModel(model,released);
    for(const model of this.manhattanModels?.values()??[])disposeStreetModel(model,released);
    this.furniture=null;
    disposeParkedVehicleModels(this.vehicleModels);
    this.vehicleModels=null;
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
