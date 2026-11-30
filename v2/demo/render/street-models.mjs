import * as THREE from 'three';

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
async function loadWoodlandCanopy() {
  const map = await new THREE.TextureLoader().loadAsync(new URL('../assets/streets/woodland-canopy.webp',import.meta.url).href);
  map.colorSpace = THREE.SRGBColorSpace;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([
    -1,0,0, 1,0,0, 1,1,0, -1,1,0, -1,.73,1, 1,.73,1, 1,.73,-1, -1,.73,-1,
  ],3));
  geometry.setAttribute('normal',new THREE.Float32BufferAttribute([
    0,.8,.6, 0,.8,.6, 0,1,0, 0,1,0, 0,1,0, 0,1,0, 0,1,0, 0,1,0,
  ],3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute([0,0,1,0,1,1,0,1,0,0,1,0,1,1,0,1],2));
  geometry.setIndex([0,1,2,0,2,3,4,5,6,4,6,7]);
  geometry.computeBoundingSphere();
  const cutout = { map, side: THREE.DoubleSide, alphaTest: .29 };
  const material = new THREE.MeshLambertMaterial(cutout);
  const depthMaterial = new THREE.MeshDepthMaterial({ ...cutout, depthPacking: THREE.RGBADepthPacking });
  material.shadowSide = THREE.DoubleSide;
  const projectCanopy = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      mat4 frame = modelViewMatrix;
      #ifdef USE_INSTANCING
        frame *= instanceMatrix;
      #endif
      vec3 eye = isOrthographic ? vec3(0.,0.,1.) : normalize(-(frame*vec4(0.,.5,0.,1.)).xyz);
      vec3 direction=vec3(dot(eye,normalize(frame[0].xyz)),dot(eye,normalize(frame[1].xyz)),dot(eye,normalize(frame[2].xyz)));
      float angle=atan(direction.x,direction.z);
      bool overhead=direction.y>.84;
      bool topFace=abs(position.z)>.5;
      float index=overhead ? 8. : mod(floor(angle*1.27323954+.5)+8.,8.);
      vMapUv=(uv+vec2(mod(index,3.),2.-floor(index/3.)))/3.;
      if (!topFace) transformed.xz=position.x*vec2(cos(angle),-sin(angle));
    `).replace('#include <project_vertex>', `
      #include <project_vertex>
      if (topFace!=overhead) gl_Position=vec4(2.,2.,2.,1.);
    `);
  };
  // The sun's orthographic pass reads the same silhouette from its own angle.
  for (const pass of [material, depthMaterial]) {
    pass.customProgramCacheKey = () => 'zerana-woodland-canopy-v2';
    pass.onBeforeCompile = projectCanopy;
  }
  return { geometry, material, depthMaterial };
}

export async function loadStreetFoliage(kind) {
  if (kind === 'woodland') return loadWoodlandCanopy();
  const url = kind === 'fern' ? new URL('../assets/streets/fern.webp', import.meta.url) : kind === 'shrub'
    ? new URL('../assets/streets/shrub.webp', import.meta.url)
    : new URL('../assets/streets/tree-crown.webp', import.meta.url);
  const map = await new THREE.TextureLoader().loadAsync(url.href);
  map.colorSpace=THREE.SRGBColorSpace;
  const material=new THREE.MeshLambertMaterial({map,side:THREE.DoubleSide,alphaTest:.28});
  material.shadowSide=THREE.DoubleSide;
  material.customProgramCacheKey=()=>kind === 'fern' ? 'zerana-fern-four-forms' : 'zerana-tree-slices-v1';
  material.onBeforeCompile=shader=>{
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
    shader.vertexShader='attribute float sliceAxis;\n'+shader.vertexShader.replace('#include <project_vertex>',`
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

export async function loadStreetBench() {
  const { GLTFLoader }=await import('three/addons/loaders/GLTFLoader.js');
  const { scene }=await new GLTFLoader().loadAsync(new URL('../assets/streets/park-bench.glb',import.meta.url).href);
  const mesh=scene.getObjectByProperty('isMesh',true), geometry=mesh.geometry;
  // Furnishing instances specify depth along X, height along Y and length along Z.
  geometry.rotateY(Math.PI/2);
  geometry.computeBoundingBox();
  const box=geometry.boundingBox, size=box.getSize(new THREE.Vector3()), centre=box.getCenter(new THREE.Vector3());
  geometry.translate(-centre.x,-box.min.y,-centre.z);
  geometry.scale(1/size.x,1/size.y,1/size.z);
  return {geometry,material:mesh.material};
}

export function disposeStreetModel(model) {
  if(!model)return;
  for(const map of new Set(Object.values(model.material).filter(value=>value?.isTexture)))map.dispose();
  model.hedgeGeometry?.dispose();
  model.depthMaterial?.dispose();
  model.geometry.dispose();model.material.dispose();
}
