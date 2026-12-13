import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { refineFurniture } from './street-furniture.mjs';
import { canopyShellGeometry, fetchCanopyAtlas, oakGrowth, projectCanopyCard } from './woodland-canopy.mjs';
import { woodlandTreeGeometry } from './woodland-tree.mjs';

export function foliageWind(strength) {
  return `
    float windPhase = .0;
    #ifdef USE_INSTANCING
      windPhase = dot(instanceMatrix[3].xz,vec2(.109,.151)) + instanceMatrix[0].z;
    #endif
    float flex = clamp(transformed.y,0.,1.);
    float sway = .62*sin(streetWindTime*1.14+windPhase) + .38*sin(streetWindTime*2.7+windPhase*.74);
    transformed.xz += vec2(sway,.58*sin(streetWindTime*1.38+windPhase+1.6))*flex*flex*${strength};
  `;
}

// Three orthographic views of the source tree, each cut into three depth
// slices. The slices keep holes between branches and give parallax as the
// player walks around the trunk. A top projection covers the aerial camera.
function treeSlices() {
  const positions=[],normals=[],uvs=[],axes=[],indices=[];
  for(let axis=0;axis<3;axis++)for(let slice=0;slice<3;slice++){
    const depth=(slice+.5)/3, first=positions.length/3;
    for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]){
      const x=axis===1?depth:u, y=axis===2?depth:v, z=axis===0?depth:axis===1?u:v;
      positions.push(x*2-1,y,z*2-1);
      const normal=new THREE.Vector3(x-.5,.38+y*.32,z-.5).normalize();
      normals.push(normal.x,normal.y,normal.z);
      uvs.push((axis+u)/3,(2-slice+v)/3);
      axes.push(axis);
    }
    indices.push(first,first+1,first+2,first,first+2,first+3);
  }
  const geo=new THREE.BufferGeometry();
  for(const [name,data,size] of [['position',positions,3],['normal',normals,3],['uv',uvs,2],['sliceAxis',axes,1]])
    geo.setAttribute(name,new THREE.Float32BufferAttribute(data,size));
  geo.setIndex(indices);geo.computeBoundingSphere();
  return geo;
}

// A whole crown per view keeps the trunk connected at oblique angles. Eight
// horizontal views and an overhead view share one texture and one instanced draw.
async function loadWoodlandCanopy(species,wind,canopies) {
  const map=await (canopies?canopies.load(species):fetchCanopyAtlas(species));
  if (!map) return null;
  const geometry=canopyShellGeometry();
  const cutout={map,side:THREE.DoubleSide,alphaTest:.29};
  const material=new THREE.MeshLambertMaterial(cutout);
  const depthMaterial=new THREE.MeshDepthMaterial({...cutout,depthPacking:THREE.RGBADepthPacking});
  material.shadowSide=THREE.DoubleSide;
  // The sun's orthographic pass reads the same silhouette from its own angle.
  for (const pass of [material,depthMaterial]) {
    pass.customProgramCacheKey=()=> `zerana-woodland-canopy-v6/${species}`;
    pass.onBeforeCompile=shader=>{
      shader.uniforms.streetWindTime=wind;
      shader.vertexShader='uniform float streetWindTime;\n'+shader.vertexShader;
      if(pass===material)clearCamera(shader,wind);
      projectCanopyCard(shader,'vMapUv',(species==='oak'?oakGrowth:'')+foliageWind(.032),true);
      shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
        diffuseColor*=sampleCanopy(map,vMapUv,dFdx(vMapUv),dFdy(vMapUv));
        ${pass===material ? `
          // The atlas has no self-shading beneath the crown. Match the
          // nearby canopy's occlusion, fading back to the horizon palette.
          float heightOnTree=(vMapUv.y-vCanopyAtlasOrigin.y)*3.;
          float crownLight=mix(.18,.67,smoothstep(.28,.99,heightOnTree));
          diffuseColor.rgb*=mix(crownLight,1.,smoothstep(62.,104.,length(vViewPosition)));
        ` : ''}
      `);
    };
  }
  return {geometry,material,depthMaterial,sharedMap:canopies?map:null};
}

export async function loadStreetFoliage(kind, wind = {value:0}, canopies) {
  const urls = {
    'oak-mesh': new URL('../assets/streets/oak-tree.glb', import.meta.url),
    'pine-mesh': new URL('../assets/streets/pine-tree.glb', import.meta.url),
    'fern-mesh': new URL('../assets/streets/forest-fern.glb', import.meta.url),
  };
  if (kind.endsWith('-canopy')) return loadWoodlandCanopy(kind.split('-')[0],wind,canopies);
  if (kind.endsWith('-mesh')) {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const { scene } = await new GLTFLoader().loadAsync(urls[kind].href);
    if(kind==='oak-mesh')return prepareOak(scene,wind);
    return prepareVegetation(scene, kind === 'fern-mesh', wind);
  }
  const url = kind === 'fern' ? new URL('../assets/streets/fern.webp', import.meta.url) : kind === 'shrub'
    ? new URL('../assets/streets/shrub.webp', import.meta.url)
    : new URL('../assets/streets/tree-crown.webp', import.meta.url);
  const map = await new THREE.TextureLoader().loadAsync(url.href);
  map.colorSpace=THREE.SRGBColorSpace;
  const material=new THREE.MeshLambertMaterial({map,side:THREE.DoubleSide,alphaTest:.28});
  material.shadowSide=THREE.DoubleSide;
  material.customProgramCacheKey=()=>`zerana-animated-slices/${kind}`;
  material.onBeforeCompile=shader=>{
    shader.uniforms.streetWindTime=wind;
    if (kind === 'fern') shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `
      #include <uv_vertex>
      #ifdef USE_INSTANCING
        // Stable across camera movement and cell rebases. Rotate through the four scanned plants.
        float form=floor(fract(abs(instanceMatrix[0].z)*71.371)*4.);
        vMapUv=(vMapUv+vec2(mod(form,2.),floor(form*.5)))*.5;
      #else
        vMapUv*=.5;
      #endif
    `);
    shader.vertexShader='attribute float sliceAxis; uniform float streetWindTime;\n'+shader.vertexShader
      .replace('#include <begin_vertex>',`#include <begin_vertex>\n${foliageWind(kind==='fern'?.081:.058)}`)
      .replace('#include <project_vertex>',`
      #include <project_vertex>
      mat4 treeFrame=modelViewMatrix;
      #ifdef USE_INSTANCING
        treeFrame *= instanceMatrix;
      #endif
      vec3 toEye=normalize(-(treeFrame*vec4(0.,.55,0.,1.)).xyz);
      vec3 facing=abs(vec3(dot(toEye,normalize(treeFrame[0].xyz)),
                           dot(toEye,normalize(treeFrame[1].xyz)),
                           dot(toEye,normalize(treeFrame[2].xyz))));
      float axis=facing.y>max(facing.x,facing.z)?2.:(facing.x>facing.z?1.:0.);
      if(abs(axis-sliceAxis)>.5)gl_Position=vec4(2.,2.,2.,1.);
    `);
    // Both faces of a cutout represent the same crown volume.
    shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
  };
  const geometry = treeSlices();
  // Tree instances use a radius while hedge segments carry their full width and length.
  const hedgeGeometry = kind === 'shrub' ? geometry.clone().scale(.5, 1, .5) : null;
  return { geometry, hedgeGeometry, material };
}

// The oak scan supplies the two PBR surfaces. Its simplified leaves had
// holes through their stems. Rebuild connected sprays once, before upload.
function prepareOak(scene,wind) {
  let bark,leaves;
  scene.traverse(mesh=>{
    if(!mesh.isMesh)return;
    if(mesh.material.alphaTest)leaves=mesh.material;
    else bark=mesh.material;
  });
  if(!bark||!leaves)return prepareVegetation(scene,false,wind);
  scene.traverse(mesh=>{if(mesh.isMesh)mesh.geometry.dispose();});
  bark.normalScale.multiplyScalar(.62);
  leaves.side=THREE.DoubleSide;
  shadeVegetation(bark,false,wind,true);
  shadeVegetation(leaves,false,wind,true);
  const depthMaterial=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
  depthMaterial.customProgramCacheKey=()=> 'zerana-oak-depth';
  depthMaterial.onBeforeCompile=shader=>{
    shader.uniforms.streetWindTime=wind;
    shader.vertexShader='uniform float streetWindTime;\n'+shader.vertexShader
      .replace('#include <begin_vertex>',`#include <begin_vertex>\n${oakGrowth}${foliageWind(.032)}`);
  };
  return {geometry:woodlandTreeGeometry(),material:[bark,leaves],depthMaterial};
}

// The two groups share the same tree transform and wind. Only foliage gets
// the per-tree tint and the smaller, independent motion of each branch tip.
// Hide only vegetation between a chase camera and its subject. The depth
// material is untouched, so the crown still casts its full shadow.
function clearCamera(shader,wind){
  shader.uniforms.streetFocus=wind.focus??{value:0};
  shader.fragmentShader='uniform float streetFocus;\n'+shader.fragmentShader.replace('#include <alphatest_fragment>',`
    #include <alphatest_fragment>
    if(streetFocus>0. && vViewPosition.z<streetFocus){
      float d=length(vViewPosition.xy);
      float radius=.9+.27*vViewPosition.z;
      float inside=1.-smoothstep(.72,1.05,d/radius);
      float coverage=inside*(1.-smoothstep(streetFocus-.9,streetFocus,vViewPosition.z));
      if(coverage>fract(dot(floor(gl_FragCoord.xy),vec2(.75488,.56984))))discard;
    }
  `);
}

function shadeVegetation(material, fern, wind, oak=false) {
  const leaves = fern || material.alphaTest > 0;
  material.customProgramCacheKey = () => `zerana-vegetation-v3/${oak}/${fern ? 'fern' : leaves ? 'leaves' : 'bark'}`;
  material.onBeforeCompile = shader => {
    shader.uniforms.streetWindTime = wind;
    const varying = 'varying float vPlantExposure;\n';
    shader.vertexShader = varying + 'uniform float streetWindTime;\n' + shader.vertexShader
      .replace('#include <begin_vertex>', /* glsl */`
        #include <begin_vertex>
        ${oak ? oakGrowth : ''}
        ${foliageWind(fern ? .071 : .032)}
        ${leaves ? `
          vPlantExposure = clamp(.81*flex + .57*length(position.xz) - .21, 0., 1.);
          float rustle = sin(streetWindTime*4.4 + windPhase + dot(position,vec3(15.,9.,10.)));
          transformed.xz += vec2(.006,-.003)*rustle*flex*vPlantExposure${oak?'*(1.-uv.y)':''};
        ` : `
          vPlantExposure = smoothstep(.005,.15,flex);
        `}
      `);
    shader.fragmentShader = varying + shader.fragmentShader;
    if(!fern)clearCamera(shader,wind);
    if (leaves) {
      // The folded faces use a volume normal on both sides.
      if(oak)shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_begin>',
        THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''));
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', /* glsl */`
        #include <color_fragment>
        diffuseColor.rgb *= mix(vec3(.58,.68,.71),vec3(1.33,1.19,1.08),vPlantExposure);
      `).replace('#include <aomap_fragment>', /* glsl */`
        #include <aomap_fragment>
        #if NUM_DIR_LIGHTS > 0
          // Backlit leaf margins pick up the low sun without emitting light at night.
          float through = max(0.,dot(-geometryViewDir,directionalLights[0].direction));
          reflectedLight.indirectDiffuse *= 1. + directionalLights[0].color * (.23*through*through*vPlantExposure);
        #endif
      `);
    } else {
      // Preserve the scanned bark's colour. Reuse its repeating albedo at
      // a finer scale to break up the large, smooth patches near eye level.
      shader.vertexShader = shader.vertexShader.replace('#include <color_vertex>', `
        #include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          vColor.xyz = vec3(1.);
        #endif
      `);
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', /* glsl */`
        #include <color_fragment>
        #ifdef USE_MAP
          float grain = texture2D(map,vMapUv*vec2(4.,2.) + vec2(.31,.17)).r;
          diffuseColor.rgb *= clamp(.84 + grain*1.72,.84,1.26);
        #endif
        diffuseColor.rgb *= mix(vec3(.58,.67,.53),vec3(1.),vPlantExposure);
      `);
    }
  };
}

function prepareVegetation(scene, fern, wind) {
  const parts = [], surfaces = [];
  const bounds = new THREE.Box3();
  scene.updateMatrixWorld(true);
  scene.traverse(mesh => {
    if (!mesh.isMesh) return;
    // Expand quantized scan attributes before applying the GLTF node transforms.
    const geometry = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'uv']) {
      const source = mesh.geometry.getAttribute(name);
      const values = new Float32Array(source.count * source.itemSize);
      for (let i = 0; i < source.count; i++) {
        for (let c = 0; c < source.itemSize; c++) values[i * source.itemSize + c] = source.getComponent(i, c);
      }
      geometry.setAttribute(name, new THREE.BufferAttribute(values, source.itemSize));
    }
    geometry.setIndex(mesh.geometry.index.clone());
    geometry.applyMatrix4(mesh.matrixWorld);
    geometry.computeBoundingBox();
    bounds.union(geometry.boundingBox);
    parts.push(geometry);
    surfaces.push(mesh.material);
    mesh.geometry.dispose();
  });
  const center = fern ? bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3();
  const height = bounds.max.y - bounds.min.y;
  let radius = 0;
  for (const part of parts) {
    const position = part.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      radius = Math.max(radius, Math.hypot(position.getX(i) - center.x, position.getZ(i) - center.z));
    }
  }
  const materials = [...new Set(surfaces)];
  const grouped = materials.length > 1;
  const geometry = mergeGeometries(parts, grouped);
  for (const part of parts) part.dispose();
  geometry.translate(-center.x, -bounds.min.y, -center.z).scale(1 / radius, 1 / height, 1 / radius);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  if (grouped) geometry.groups.forEach((group, i) => { group.materialIndex = materials.indexOf(surfaces[i]); });
  for (const material of materials) shadeVegetation(material, fern, wind);
  return { geometry, material: grouped ? materials : materials[0] };
}

export const STREET_FURNITURE_MODELS = new Set([
  'bench','bus_stop','soccer_goal','basket','lamp','bin','bollard','bus_shelter','memorial','fence','wood_fence','swing',
]);

export async function loadStreetFurniture() {
  const { GLTFLoader }=await import('three/addons/loaders/GLTFLoader.js');
  const { scene }=await new GLTFLoader().loadAsync(new URL('../assets/streets/street-furniture.glb',import.meta.url).href);
  // Give input and rendering a chance between expensive model conversions.
  const work=furnitureBatches(scene);
  let start=performance.now();
  for(let step=work.next();;step=work.next()){
    if(step.done)return step.value;
    if(performance.now()-start<3)continue;
    await (globalThis.scheduler?.yield?.()??new Promise(resolve=>setTimeout(resolve,0)));
    start=performance.now();
  }
}

export function prepareStreetFurniture(scene) {
  const work=furnitureBatches(scene);
  for(let step=work.next();;step=work.next())if(step.done)return step.value;
}

function* furnitureBatches(scene) {
  const models=new Map();
  const sourceGeometries=new Set(), sourceMaterials=new Set();
  scene.updateMatrixWorld(true);
  scene.traverse(mesh=>{
    if(!mesh.isMesh)return;
    sourceGeometries.add(mesh.geometry);
    for(const material of [mesh.material].flat())sourceMaterials.add(material);
  });
  try{
    for(const kind of STREET_FURNITURE_MODELS){
      const parts=[],material=[];
      scene.getObjectByName(kind)?.traverse(mesh=>{
        if(!mesh.isMesh)return;
        if(Array.isArray(mesh.material))throw new Error('STREET_FURNITURE_MATERIAL');
        parts.push(mesh.geometry.clone().applyMatrix4(mesh.matrixWorld));
        material.push(mesh.material);
      });
      if(!parts.length)throw new Error('STREET_FURNITURE_MODEL');
      refineFurniture(kind,parts,material);
      const geometry=mergeGeometries(parts,true);
      for(const part of parts)part.dispose();
      if(!geometry)throw new Error('STREET_FURNITURE_GEOMETRY');
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      for(const surface of material)if(surface.transparent)surface.depthWrite=false;
      models.set(kind,{geometry,material});
      yield;
    }
    return models;
  }catch(error){
    for(const model of models.values())model.geometry.dispose();
    for(const material of sourceMaterials)material.dispose();
    throw error;
  }finally{
    for(const geometry of sourceGeometries)geometry.dispose();
  }
}

export function disposeStreetModel(model, released = new Set()) {
  if(!model)return;
  for(const material of [model.material].flat()){
    if(released.has(material))continue;
    released.add(material);
    for(const map of Object.values(material).filter(value=>value?.isTexture)){
      if(map!==model.sharedMap&&!released.has(map)){map.dispose();released.add(map);}
    }
    material.dispose();
  }
  model.hedgeGeometry?.dispose();
  model.depthMaterial?.dispose();
  model.geometry.dispose();
}
