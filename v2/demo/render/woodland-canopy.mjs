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

// Bearing and dimensions are stable across cell rebases, LOD compaction and
// shadow passes. Vary branch angle, lower skirt and crown asymmetry without
// moving the root, changing the tree height or allocating instance attributes.
export const oakGrowth=/* glsl */`
  #ifdef USE_INSTANCING
    vec2 form=fract(instanceMatrix[0].xz*vec2(7.23,11.37)+instanceMatrix[1].y*.53)*2.-1.;
    float crown=smoothstep(.22,.74,transformed.y);
    transformed.y+=form.x*.24*transformed.y*(1.-transformed.y)*smoothstep(.15,.43,transformed.y);
    transformed.xz+=crown*(1.-min(length(transformed.xz),1.))*form*vec2(.16,.12);
  #endif
`;

export async function fetchCanopyAtlas(species) {
  const map=await new THREE.TextureLoader().loadAsync(atlases[species].href);
  map.colorSpace=THREE.SRGBColorSpace;
  return map;
}

/** Atlas textures live for the viewport. All local and streamed batches
 * borrow the same GPU texture, even when the horizon is rebuilt. */
export class WoodlandCanopyAtlases {
  constructor(renderer) {
    // Compressed alpha atlases trade a larger first download for smaller
    // resident textures. Prefer WebP on desktops and metered connections.
    if(renderer){
      const choice=new URLSearchParams(location.search).get('canopy');
      const compact=navigator.deviceMemory<=4&&!navigator.connection?.saveData;
      if((choice==='ktx2'||(!choice&&compact))&&['WEBGL_compressed_texture_astc',
        'WEBGL_compressed_texture_etc','WEBGL_compressed_texture_s3tc'].some(key=>renderer.extensions.has(key)))
        this.renderer=renderer;
    }
    this.uniforms={oakCanopy:{value:null},pineCanopy:{value:null},oakCanopyReady:{value:0},pineCanopyReady:{value:0}};
    this.requests=new Map();
  }

  async fetch(species){
    if(this.renderer){
      try{
        this.transcoder??=import('./compressed-canopy.mjs').then(({compressedCanopy})=>compressedCanopy(this.renderer));
        const loader=await this.transcoder;
        if(this.disposed)return null;
        return await loader.load(species);
      }catch{ /* Keep the same UV layout and alpha test if transcoding is unavailable. */ }
    }
    return this.disposed?null:fetchCanopyAtlas(species);
  }

  load(species) {
    if (this.disposed) return Promise.resolve(null);
    if (!this.requests.has(species)) this.requests.set(species,this.fetch(species).then(map=>{
      if(!map)return null;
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
    if(this.transcoder){
      const loader=this.transcoder;
      Promise.allSettled([...this.requests.values()]).then(()=>loader.then(t=>t.dispose(),()=>{}));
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

// Intermediate LOD. Wrap the atlas over an arched strip, keeping the trunk
// on its own plane and all rows joined. Distant sectors retain the 4-tri card.
export function canopyShellGeometry() {
  const positions=[], normals=[], uvs=[], indices=[];
  for(const [y,depth] of [[0,0],[.28,0],[.64,.42],[1,.09]]) {
    for(let i=0;i<5;i++){
      const x=i*.5-1,k=positions.length/3;
      positions.push(x,y,depth*(1-x*x));
      normals.push(x,.27+y*.72,.64*(1-x*x));
      uvs.push(i*.25,y);
      if(i&&y)indices.push(k-6,k-5,k-1,k-5,k,k-1);
    }
  }
  const top=positions.length/3;
  for(const [x,z] of [[-1,1],[1,1],[1,-1],[-1,-1]]) {
    positions.push(x,.73,z);
    normals.push(0,1,0);
    uvs.push((x+1)*.5,(1-z)*.5);
  }
  indices.push(top,top+1,top+2,top,top+2,top+3);
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
  geometry.setIndex(indices);
  geometry.normalizeNormals();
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

export function projectCanopyCard(shader,atlasUv,animation='',shell=false) {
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
    ${shell ? `if (!topFace) {
      mat2 turnToEye=mat2(cos(angle),-sin(angle),sin(angle),cos(angle));
      transformed.xz=turnToEye*position.xz;
      #if defined(LAMBERT) && !defined(FLAT_SHADED)
        vec2 lateral=turnToEye*normal.xz;
        vNormal=normalize(normalize(frame[0].xyz)*lateral.x+normalize(frame[1].xyz)*normal.y+normalize(frame[2].xyz)*lateral.y);
      #endif
    }` : 'if (!topFace) transformed.xz=position.x*vec2(cos(angle),-sin(angle));'}
    ${animation}
  `).replace('#include <project_vertex>',`
    #include <project_vertex>
    if (topFace!=overhead) gl_Position=vec4(2.,2.,2.,1.);
  `);
}
