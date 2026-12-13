import * as THREE from 'three';
import { buildingSeed } from '../../src/generation/buildings/model.ts';

const poolRadius = 3.2;
const haloCorners = [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]];

export function lampPhase(lamp){
  const seed=buildingSeed(lamp.id);
  return seed%7===1?1+seed%71:0;
}

// Match the additive bulb animation for the nearest reflected lights.
// Evaluate once per source per frame instead of repeating it per fragment.
export function lampPower(phase,seconds){
  const t=seconds+phase;
  if(!phase||t%6.9>=.71)return 1;
  const x=Math.min(1,Math.max(0,(Math.sin(t*32)+.37*Math.cos(t*67)+.4)/.8));
  return .07+.93*x*x*(3-2*x);
}

export function lampHead(lamp){
  if(buildingSeed(lamp.id)%5===0)return null;
  const [x,y,z]=lamp.position;
  const [offset,height]=lamp.variant==='manhattan' ? [1.18,4.694] : [.51,3.465];
  return [x+Math.sin(lamp.bearingRad)*offset,y+height,z+Math.cos(lamp.bearingRad)*offset];
}

export function lampGlowGeometry(lamps, road, circuit=0) {
  const positions = [], samples = [], phases = [];
  // Limit preparation of projected pools on unusually dense cells.
  const pools = road && road.indices.length * lamps.length <= 300000;
  for (const lamp of lamps) {
    const head=lampHead(lamp);
    if(!head)continue;
    const [x,y,z]=head,baseY=lamp.position[1];
    for (const [u,v] of haloCorners) {
      positions.push(x,y,z);
      samples.push(u,v,1);
    }
    const phase=lampPhase(lamp)+128*circuit;
    for(let i=0;i<6;i++)phases.push(phase);
    if (!pools) continue;
    const { indices, positions: vertices, normals } = road;
    for (let index = 0; index < indices.length; index += 3) {
      const a = indices[index] * 3, b = indices[index+1] * 3, c = indices[index+2] * 3;
      if (normals[a+1] < .85 || Math.abs(vertices[a+1] - baseY) > .6 ||
          Math.max(vertices[a],vertices[b],vertices[c]) < x-poolRadius ||
          Math.min(vertices[a],vertices[b],vertices[c]) > x+poolRadius ||
          Math.max(vertices[a+2],vertices[b+2],vertices[c+2]) < z-poolRadius ||
          Math.min(vertices[a+2],vertices[b+2],vertices[c+2]) > z+poolRadius) continue;
      for (const offset of [a,b,c]) {
        positions.push(vertices[offset], vertices[offset+1], vertices[offset+2]);
        phases.push(phase);
        samples.push((vertices[offset]-x)/poolRadius, (vertices[offset+2]-z)/poolRadius, 0);
      }
    }
  }
  if (!positions.length) return;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('lampPhase',new THREE.Float32BufferAttribute(phases,1));
  geometry.setAttribute('lampSample',new THREE.Float32BufferAttribute(samples,3));
  geometry.computeBoundingSphere();
  geometry.boundingSphere.radius += 1;
  return geometry;
}

export function lampGlowMaterial(night,weather={value:new THREE.Vector4()},grid={value:new THREE.Vector4(1,1,1,1)}) {
  return new THREE.ShaderMaterial({
    uniforms: { lampNight: night, districtWeather:weather, districtGrid:grid },
    transparent:true, depthWrite:false, blending:THREE.AdditiveBlending, toneMapped:false,
    polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2,
    vertexShader: `
      uniform float lampNight;
      uniform vec4 districtWeather, districtGrid;
      attribute float lampPhase;
      attribute vec3 lampSample;
      varying vec3 samplePoint;
      varying float strength;
      void main() {
        vec4 eye=modelViewMatrix*vec4(position,1.);
        samplePoint=lampSample;
        if(lampSample.z>.5) {
          eye.xy+=lampSample.xy*.86;
          eye.z+=.15;
        }
        strength=smoothstep(.15,.55,lampNight)*(1.-smoothstep(27.,78.,-eye.z));
        strength*=districtGrid[int(lampPhase/128.)];
        float phase=mod(lampPhase,128.);
        float time=districtWeather.z+phase;
        if(phase>0. && mod(time,6.9)<.71)
          strength*=.07+.93*smoothstep(-.4,.4,sin(time*32.)+.37*cos(time*67.));
        gl_Position=projectionMatrix*eye;
      }`,
    fragmentShader: `
      varying vec3 samplePoint;
      varying float strength;
      void main() {
        float radius2=dot(samplePoint.xy,samplePoint.xy);
        float falloff=max(0.,1.-radius2);
        vec3 amber=vec3(1.,.68,.33);
        vec3 glow=amber*.16*falloff*falloff;
        if(samplePoint.z>.5) {
          float lens=1.-smoothstep(.011,.026,radius2);
          glow=vec3(1.,.88,.59)*lens+amber*.30*falloff*falloff/(1.+12.*radius2);
        }
        gl_FragColor=vec4(glow,strength);
      }`,
  });
}
