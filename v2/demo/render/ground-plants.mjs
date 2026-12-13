import * as THREE from 'three';
import { groundPlantPlots, supportsGroundPlants } from '../../src/generation/dressing/street-greenery.ts';
import { districtApproach } from './district-approaches.mjs';

const FADE_START = 13;
export const GROUND_PLANT_RANGE = 24;
const SELECTION_MARGIN = 2.5;
const plantCovers=new WeakMap();
const selectionBounds=new THREE.Box3();

export function canRenderGroundPlants(packet,landCover) {
  if ((packet?.id?.level??0)<19) return false;
  if (!landCover) return packet.sourceId==='synthetic-district-v1';
  if (!plantCovers.has(landCover)) plantCovers.set(landCover,landCover.materialIds.some(supportsGroundPlants));
  return plantCovers.get(landCover);
}

export function groundPlantGeometry() {
  const positions=[], normals=[], bankBlades=[], bankLeaves=[], shoots=[], indices=[];
  for (let i=0;i<9;i++) {
    const azimuth=i*2.399963, x=Math.cos(azimuth), z=Math.sin(azimuth);
    const root=.014+(i%3)*.016, bend=.034+(i%4)*.014, height=.45+(i%5)*.135;
    const width=.006+(i%4)*.002, first=positions.length/3;
    const stem=i>=7, bankHeight=stem ? .91+.16*(i-7) : .48+.105*(i%5);
    const bankBend=stem ? .058+.02*(i-7) : .16+.041*(i%4);
    for (const [rise, reach, bladeWidth] of [[0,0,.92],[.54,.18,1],[.85,.56,.58],[.95,1,0]]) {
      const offset=root+bend*reach;
      const bankOffset=.025+(i%4)*.012+bankBend*reach;
      const seedHead=stem&&rise>.8;
      const bankWidth=stem ? (seedHead ? .015 : .004) : .012+.004*(i%4);
      for (const side of bladeWidth===0 ? [0] : [-1,1]) {
        shoots.push(Math.round(255*rise),i*97%256);
        const shift=side*width*bladeWidth;
        positions.push(x*offset-z*shift,rise*height,z*offset+x*shift);
        const edge=side*bankWidth*bladeWidth;
        bankBlades.push(x*bankOffset-z*edge,rise*bankHeight,z*bankOffset+x*edge,Number(seedHead));
        const leafSpread=.019+(.20+(i%4)*.036)*rise;
        const leafWidth=(.036+(i%4)*.008)*bladeWidth*reach;
        const leafHeight=(.23+(i%5)*.069)*rise+Math.sin(rise*Math.PI)*.17;
        bankLeaves.push(x*leafSpread-z*leafWidth*side,leafHeight,z*leafSpread+x*leafWidth*side);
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
  geometry.setAttribute('bankBlade',new THREE.Float32BufferAttribute(bankBlades,4));
  geometry.setAttribute('bankLeaf',new THREE.Float32BufferAttribute(bankLeaves,3));
  geometry.setAttribute('shoot',new THREE.Uint8BufferAttribute(shoots,2,true));
  geometry.setIndex(indices);
  return geometry;
}

export function groundPlantMaterial(windTime) {
  const material=new THREE.MeshStandardMaterial({roughness:.89,side:THREE.DoubleSide});
  material.name='grass-weeds-and-bank-sedges';
  material.onBeforeCompile=shader=>{
    shader.uniforms.groundPlantClock=windTime;
    shader.uniforms.drySeason=windTime.season??{value:0};
    shader.vertexShader=/* glsl */`
      attribute vec4 groundPlant;
      attribute vec4 bankBlade;
      attribute vec3 bankLeaf;
      attribute vec2 shoot;
      uniform float groundPlantClock;
      uniform float drySeason;
      varying vec3 vGroundPlantColor;
      ${shader.vertexShader}
    `.replace('#include <beginnormal_vertex>',/* glsl */`
      #include <beginnormal_vertex>
      float seed=fract(groundPlant.w);
      float spin=seed*6.2831853;
      mat2 turn=mat2(cos(spin),sin(spin),-sin(spin),cos(spin));
      objectNormal.xz=turn*objectNormal.xz;
    `).replace('#include <begin_vertex>',/* glsl */`
      // The detail reveal pass also binds its per-cell visibility here.
      #include <begin_vertex>
      vec3 eye=(modelViewMatrix*vec4(groundPlant.xyz,1.)).xyz;
      float type=floor(groundPlant.w);
      bool herb=type>3.5;
      bool sedge=type==3.;
      float fade=1.-smoothstep(type>=3.?324.:${FADE_START**2}.,${GROUND_PLANT_RANGE**2}.,dot(eye,eye));
      float variation=fract(seed*13.7);
      float tall=step(.73,seed);
      float height=herb?mix(.69,1.22,variation):sedge?mix(.62,1.15,variation):
        type==0.?mix(.074,.21,variation)*(.78+.46*tall):mix(.13,.33,variation);
      float spread=sedge?mix(.56,.86,variation):herb?mix(.43,.69,variation):mix(.84,1.27,variation);
      float leaf=fract(seed*7.31+shoot.y);
      float rosette=type==2.?smoothstep(.42,.84,seed):0.;
      vec3 blade=herb?bankLeaf:sedge?bankBlade.xyz:position;
      // Alternate curled ground leaves and upright grass within one woodland
      // plot. Stay inside the generator's 17 cm dry-ground clearance.
      blade=mix(blade,bankLeaf*vec3(.31,1.42,.31),rosette);
      float gust=sin(groundPlantClock*1.35-dot(groundPlant.xz,vec2(.71,.34)));
      float flutter=sin(groundPlantClock*3.2+spin+shoot.y*6.28);
      vec2 bend=vec2(1.,.51)*(sedge ? .037+.026*tall : .015+.012*tall)*(.76*gust+.24*flutter);
      vec2 onGround=turn*blade.xz*spread+bend*blade.y*blade.y;
      transformed=groundPlant.xyz+vec3(onGround.x,blade.y*height,onGround.y)*fade;
      vec3 tip=mix(vec3(.188,.292,.061),vec3(.347,.312,.107),smoothstep(.72,.99,seed));
      tip=mix(tip,vec3(.128,.234,.058),step(1.5,type)*.72);
      if(sedge){
        tip=mix(vec3(.138,.205,.073),vec3(.276,.268,.123),smoothstep(.38,.96,seed));
        tip=mix(tip,vec3(.35,.252,.117),bankBlade.w*mix(.40,.81,variation));
      }else if(herb)tip=mix(vec3(.113,.220,.066),vec3(.208,.277,.108),variation);
      // Occlusion at the base, softer transmitted light at the exposed tips.
      tip=mix(tip,vec3(.332,.215,.067)*(.65+.6*seed),drySeason*(.36+.56*variation));
      tip*=.82+.36*leaf;
      tip+=vec3(.106,.066,.023)*smoothstep(.71,.95,shoot.x)*smoothstep(.58,.94,leaf);
      vGroundPlantColor=mix(vec3(.033,.048,.015),tip,smoothstep(.03,1.,shoot.x));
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

export function prepareGroundPlantPlots(packet,cover,buildings,surfaces,approaches=[]) {
  // Synthetic footpaths are drawn by the ground shader. Reserve their exact runs at the same thresholds.
  const paths=approaches.map(approach=>({ ...approach,distance:districtApproach(packet,approach).distance }))
    .filter(({distance})=>distance>.08&&distance<=14);
  const clear=([x,,z],radius)=>!paths.some(({center,outward,width,distance})=>{
    const dx=x-center[0], dz=z-center[2];
    const along=dx*outward[0]+dz*outward[1];
    const side=dx*outward[1]-dz*outward[0];
    const extra=Math.max(0,radius-.17);
    return along>=-.14-extra && along<=distance+.16+extra && Math.abs(side)<=Math.max(.56,width*.5+.12)+.12+extra;
  });
  return groundPlantPlots(packet,cover,buildings,surfaces,clear);
}

export function buildGroundPlants(plots,base,material) {
  if (!plots.length) return null;
  const geometry=new THREE.InstancedBufferGeometry().copy(base);
  geometry.instanceCount=0;
  geometry.setAttribute('groundPlant',new THREE.InstancedBufferAttribute(new Float32Array(plots.length),4).setUsage(THREE.DynamicDrawUsage));
  const bounds=new THREE.Box3(), root=new THREE.Vector3();
  let bankPlants=0,bankHerbs=0;
  for (let i=0;i<plots.length;i+=4) {
    bounds.expandByPoint(root.fromArray(plots,i));
    if(plots[i+3]>=3)bankPlants++;
    if(plots[i+3]>=4)bankHerbs++;
  }
  bounds.min.add(new THREE.Vector3(-.50,-.03,-.50));
  bounds.max.add(new THREE.Vector3(.50,bankPlants?1.27:.42,.50));
  geometry.boundingBox=bounds;
  geometry.boundingSphere=bounds.getBoundingSphere(new THREE.Sphere());
  const mesh=new THREE.Mesh(geometry,material);
  mesh.name='near-ground-plants';
  mesh.userData.bankPlants=bankPlants;
  mesh.userData.bankHerbs=bankHerbs;
  mesh.userData.selection={plots,eye:new THREE.Vector3(Infinity,Infinity,Infinity),world:null};
  mesh.receiveShadow=true;
  return mesh;
}

/** Keep every root that could contribute a pixel in the main view or its mirror. */
export function updateGroundPlants(mesh,eye,world){
  const selection=mesh.userData.selection;
  const moved=(eye.x-selection.eye.x)**2+(eye.z-selection.eye.z)**2;
  if(selection.world===world&&moved<SELECTION_MARGIN**2)return;
  selection.world=world;
  selection.eye.copy(eye);
  mesh.updateWorldMatrix(true,false);
  const m=mesh.matrixWorld.elements,plots=selection.plots;
  const attribute=mesh.geometry.attributes.groundPlant;
  const active=attribute.array,reach=(GROUND_PLANT_RANGE+SELECTION_MARGIN)**2;
  selectionBounds.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
  const outsideX=Math.max(selectionBounds.min.x-eye.x,0,eye.x-selectionBounds.max.x);
  const outsideZ=Math.max(selectionBounds.min.z-eye.z,0,eye.z-selectionBounds.max.z);
  if(outsideX**2+outsideZ**2>=reach){
    mesh.geometry.instanceCount=0;
    mesh.visible=false;
    return;
  }
  let count=0;
  for(let i=0;i<plots.length;i+=4){
    const x=plots[i],y=plots[i+1],z=plots[i+2];
    const dx=m[0]*x+m[4]*y+m[8]*z+m[12]-eye.x;
    const dz=m[2]*x+m[6]*y+m[10]*z+m[14]-eye.z;
    // The mirror changes the eye's altitude only. Horizontal distance is a
    // lower bound on distance to either eye used by the existing shader.
    if(dx*dx+dz*dz>=reach)continue;
    active[count++]=x;
    active[count++]=y;
    active[count++]=z;
    active[count++]=plots[i+3];
  }
  mesh.geometry.instanceCount=count/4;
  mesh.visible=count>0;
  if(count){
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0,count);
    attribute.needsUpdate=true;
  }
}
