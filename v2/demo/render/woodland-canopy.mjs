import * as THREE from 'three';

const atlases={
  oak:new URL('../assets/streets/oak-canopy.webp',import.meta.url),
  pine:new URL('../assets/streets/pine-canopy.webp',import.meta.url),
};
const leafTints=[0xd8ebbc,0xb9d8a0,0xe7deb0,0xd6e5c0,0xf0e4b3];
const forestTints=[0xe8edcf,0xc4d4b8,0xeadcaa,0xd4e3bf,0xdfe6d1];

export function treeInstanceAppearance(scale,color,radius,height,leafTint,forest) {
  const spread=.86+.06*leafTint;
  scale.set(radius*spread,height,radius/spread);
  color.setHex((forest?forestTints:leafTints)[leafTint]);
}

export async function fetchCanopyAtlas(species) {
  const map=await new THREE.TextureLoader().loadAsync(atlases[species].href);
  map.colorSpace=THREE.SRGBColorSpace;
  return map;
}

/** Atlas textures live for the viewport. All local and streamed batches
 * borrow the same GPU texture, even when the horizon is rebuilt. */
export class WoodlandCanopyAtlases {
  constructor() {
    this.uniforms={oakCanopy:{value:null},pineCanopy:{value:null},oakCanopyReady:{value:0},pineCanopyReady:{value:0}};
    this.requests=new Map();
  }

  load(species) {
    if (this.disposed) return Promise.resolve(null);
    if (!this.requests.has(species)) this.requests.set(species,fetchCanopyAtlas(species).then(map=>{
      if (this.disposed) {map.dispose();return null;}
      this.uniforms[`${species}Canopy`].value=map;
      this.uniforms[`${species}CanopyReady`].value=1;
      return map;
    }));
    return this.requests.get(species);
  }

  dispose() {
    this.disposed=true;
    for (const kind of ['oak','pine']) {
      this.uniforms[`${kind}Canopy`].value?.dispose();
      this.uniforms[`${kind}Canopy`].value=null;
      this.uniforms[`${kind}CanopyReady`].value=0;
    }
    this.requests.clear();
  }
}

export function canopyCardGeometry() {
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([
    -1,0,0, 1,0,0, 1,1,0, -1,1,0, -1,.73,1, 1,.73,1, 1,.73,-1, -1,.73,-1,
  ],3));
  geometry.setAttribute('normal',new THREE.Float32BufferAttribute([
    0,.8,.6, 0,.8,.6, 0,1,0, 0,1,0, 0,1,0, 0,1,0, 0,1,0, 0,1,0,
  ],3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute([0,0,1,0,1,1,0,1,0,0,1,0,1,1,0,1],2));
  geometry.setIndex([0,1,2,0,2,3,4,5,6,4,6,7]);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

const CANOPY_ATLAS = /* glsl */`
  varying vec2 vCanopyAtlasOrigin;
  vec4 sampleCanopy(sampler2D atlas,vec2 uv,vec2 dx,vec2 dy) {
    // Keep the entire mip footprint inside this view. The trunk of the
    // adjoining view otherwise leaks above the crown at oblique distances.
    vec2 inset=clamp(max(abs(dx),abs(dy))*1.75+1./1344.,vec2(1./1344.),vec2(.16));
    vec2 address=clamp(uv,vCanopyAtlasOrigin+inset,vCanopyAtlasOrigin+1./3.-inset);
    return textureGrad(atlas,address,dx,dy);
  }
`;

export function projectCanopyCard(shader,atlasUv,animation='') {
  shader.fragmentShader=CANOPY_ATLAS+shader.fragmentShader;
  shader.vertexShader='varying vec2 vCanopyAtlasOrigin;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
    #include <begin_vertex>
    mat4 frame=modelViewMatrix;
    #ifdef USE_INSTANCING
      frame*=instanceMatrix;
    #endif
    vec3 eye=isOrthographic?vec3(0.,0.,1.):normalize(-(frame*vec4(0.,.5,0.,1.)).xyz);
    vec3 direction=vec3(dot(eye,normalize(frame[0].xyz)),dot(eye,normalize(frame[1].xyz)),dot(eye,normalize(frame[2].xyz)));
    float angle=atan(direction.x,direction.z);
    bool overhead=direction.y>.84;
    bool topFace=abs(position.z)>.5;
    float viewIndex=overhead?8.:mod(floor(angle*1.27323954+.5)+8.,8.);
    vCanopyAtlasOrigin=vec2(mod(viewIndex,3.),2.-floor(viewIndex/3.))/3.;
    ${atlasUv}=vCanopyAtlasOrigin+uv/3.;
    if (!topFace) transformed.xz=position.x*vec2(cos(angle),-sin(angle));
    ${animation}
  `).replace('#include <project_vertex>',`
    #include <project_vertex>
    if (topFace!=overhead) gl_Position=vec4(2.,2.,2.,1.);
  `);
}
