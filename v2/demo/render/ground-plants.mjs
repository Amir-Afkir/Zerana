import * as THREE from 'three';
import { groundPlantPlots, supportsGroundPlants } from '../../src/generation/dressing/street-greenery.ts';
import { districtApproach } from './district-paving.mjs';

const FADE_START = 13;
export const GROUND_PLANT_RANGE = 24;
const plantCovers=new WeakMap();

export function canRenderGroundPlants(packet,landCover) {
  if ((packet?.id?.level??0)<19) return false;
  if (!landCover) return packet.sourceId==='synthetic-district-v1';
  if (!plantCovers.has(landCover)) plantCovers.set(landCover,landCover.materialIds.some(supportsGroundPlants));
  return plantCovers.get(landCover);
}

export function groundPlantGeometry() {
  const positions=[], normals=[], indices=[];
  for (let i=0;i<9;i++) {
    const azimuth=i*2.399963, x=Math.cos(azimuth), z=Math.sin(azimuth);
    const root=.009+i*.005, bend=.023+(i%4)*.019, height=.40+(i%5)*.15;
    const width=.004+(i%4)*.002, first=positions.length/3;
    for (const [rise, reach, bladeWidth] of [[0,0,.92],[.54,.18,1],[.85,.56,.58],[.95,1,0]]) {
      const offset=root+bend*reach;
      for (const side of bladeWidth===0 ? [0] : [-1,1]) {
        const shift=side*width*bladeWidth;
        positions.push(x*offset-z*shift,rise*height,z*offset+x*shift);
        // Bias the upper section toward the sky for two-sided blade lighting.
        normals.push(x*(.33+.25*reach),.94-.09*reach,z*(.33+.25*reach));
      }
    }
    indices.push(first,first+1,first+2,first+2,first+1,first+3,
      first+2,first+3,first+4,first+4,first+3,first+5,first+4,first+5,first+6);
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
  geometry.setIndex(indices);
  return geometry;
}

export function groundPlantMaterial(windTime) {
  const material=new THREE.MeshStandardMaterial({roughness:.89,side:THREE.DoubleSide});
  material.name='grass-and-low-weeds';
  material.onBeforeCompile=shader=>{
    shader.uniforms.groundPlantClock=windTime;
    shader.vertexShader=/* glsl */`
      attribute vec4 groundPlant;
      uniform float groundPlantClock;
      varying vec3 vGroundPlantColor;
      ${shader.vertexShader}
    `.replace('#include <begin_vertex>',/* glsl */`
      vec3 eye=(modelViewMatrix*vec4(groundPlant.xyz,1.)).xyz;
      float fade=1.-smoothstep(${FADE_START**2}.,${GROUND_PLANT_RANGE**2}.,dot(eye,eye));
      float seed=fract(groundPlant.w);
      float type=floor(groundPlant.w);
      float spin=seed*6.2831853;
      mat2 turn=mat2(cos(spin),sin(spin),-sin(spin),cos(spin));
      float variation=fract(seed*13.7);
      float tall=step(.73,seed);
      bool sedge=type>2.5;
      float height=sedge ? mix(.22,.62,variation) : type==0. ? mix(.07,.27,variation)*(.73+.49*tall) : mix(.15,.38,variation);
      float spread=mix(.79,1.40,variation)*(type==1. ? 1.26 : 1.);
      vec2 bend=vec2(1.,.51)*(.016+.018*tall)*sin(groundPlantClock*1.9+spin+groundPlant.x*.37);
      vec2 onGround=turn*position.xz*spread+bend*position.y*position.y;
      vec3 transformed=groundPlant.xyz+vec3(onGround.x,position.y*height,onGround.y)*fade;
      vec3 tip=mix(vec3(.201,.240,.084),vec3(.298,.275,.109),smoothstep(.76,.99,seed));
      tip=mix(tip,vec3(.123,.172,.051),step(1.5,type)*.62);
      if(sedge)tip=mix(vec3(.111,.162,.062),vec3(.246,.219,.113),smoothstep(.54,.91,seed));
      vGroundPlantColor=mix(vec3(.068,.086,.031),tip,clamp(position.y+.20,0.,1.));
    `);
    shader.fragmentShader=/* glsl */`
      varying vec3 vGroundPlantColor;
      ${shader.fragmentShader}
    `.replace('#include <color_fragment>',`#include <color_fragment>
      diffuseColor.rgb *= vGroundPlantColor;`)
      .replace('#include <normal_fragment_begin>',`#include <normal_fragment_begin>
      if (!gl_FrontFacing) { normal=-normal; nonPerturbedNormal=-nonPerturbedNormal; }`);
  };
  return material;
}

export function buildGroundPlants(cell,bundle,building,base,material) {
  const packet=cell.packet;
  // Synthetic footpaths are drawn by the ground shader. Reserve their exact runs at the same thresholds.
  const paths=(building?.approaches??[]).map(approach=>({ ...approach,distance:districtApproach(packet,approach).distance }))
    .filter(({distance})=>distance>.08&&distance<=14);
  const clear=([x,,z])=>!paths.some(({center,outward,width,distance})=>{
    const dx=x-center[0], dz=z-center[2];
    const along=dx*outward[0]+dz*outward[1];
    const side=dx*outward[1]-dz*outward[0];
    return along>=-.14 && along<=distance+.16 && Math.abs(side)<=Math.max(.56,width*.5+.12)+.12;
  });
  const plots=groundPlantPlots(packet,bundle.landCover,bundle.buildings,
    [bundle.roadSurface,bundle.water].filter(Boolean),clear);
  if (!plots.length) return null;
  const geometry=new THREE.InstancedBufferGeometry().copy(base);
  geometry.instanceCount=plots.length/4;
  geometry.setAttribute('groundPlant',new THREE.InstancedBufferAttribute(plots,4));
  const bounds=new THREE.Box3(), root=new THREE.Vector3();
  for (let i=0;i<plots.length;i+=4) bounds.expandByPoint(root.fromArray(plots,i));
  bounds.expandByScalar(.65);
  geometry.boundingBox=bounds;
  geometry.boundingSphere=bounds.getBoundingSphere(new THREE.Sphere());
  const mesh=new THREE.Mesh(geometry,material);
  mesh.name='near-ground-plants';
  mesh.receiveShadow=true;
  return mesh;
}
