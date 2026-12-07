import * as THREE from 'three';
import {CANOPY_STRIDE,SECTOR_CANOPY_LIMIT} from '../hydro/canopy-preview.mjs';
import {canopyCardGeometry,projectCanopyCard,treeInstanceAppearance} from './woodland-canopy.mjs';

const fallbackUniforms={oakCanopy:{value:null},pineCanopy:{value:null},oakCanopyReady:{value:0},pineCanopyReady:{value:0}};
export const CANOPY_INSTANCE_BYTES=Float32Array.BYTES_PER_ELEMENT*(16+3+3);
export const CANOPY_CARD_BYTES=Float32Array.BYTES_PER_ELEMENT*8*(3+3+2)+Uint16Array.BYTES_PER_ELEMENT*12;

function validPlacement(data) {
  if (!(data instanceof Float32Array)||!data.length||data.length%CANOPY_STRIDE||
      data.length>SECTOR_CANOPY_LIMIT*CANOPY_STRIDE||!data.every(Number.isFinite)) return false;
  for (let i=0;i<data.length;i+=CANOPY_STRIDE) {
    const [,,,u,v,height,radius,,tint,species]=data.subarray(i,i+CANOPY_STRIDE);
    if (u<0||u>1||v<0||v>1||height<.5||height>45||radius<=0||radius>10||
        !Number.isInteger(tint)||tint<0||tint>4||!Number.isInteger(species)||species<0||species>4) return false;
  }
  return true;
}

export function distantCanopyMesh(data,material,atlases) {
  if (!validPlacement(data)) return null;
  const count=data.length/CANOPY_STRIDE;
  const geometry=canopyCardGeometry(),newOwner=new Float32Array(count*3);
  geometry.setAttribute('canopyOwner',new THREE.InstancedBufferAttribute(newOwner,3));
  const mesh=new THREE.InstancedMesh(geometry,material,count);
  const transform=new THREE.Object3D(),color=new THREE.Color();
  let oaks=false,pines=false;
  for (let i=0;i<count;i++) {
    const [x,y,z,u,v,height,radius,bearing,tint,type]=data.subarray(i*CANOPY_STRIDE,(i+1)*CANOPY_STRIDE);
    transform.position.set(x,y,z);
    transform.rotation.y=bearing;
    treeInstanceAppearance(transform.scale,color,radius,height,tint,type===1||type===2);
    transform.updateMatrix();
    mesh.setMatrixAt(i,transform.matrix);
    mesh.setColorAt(i,color);
    const pine=type===2;
    newOwner.set([u,v,type],i*3);
    pines ||= pine;
    oaks ||= type<4&&!pine;
  }
  mesh.computeBoundingBox();
  mesh.boundingSphere=mesh.boundingBox.getBoundingSphere(new THREE.Sphere());
  if (oaks) atlases?.load('oak').catch(()=>{});
  if (pines) atlases?.load('pine').catch(()=>{});

  const mask=material.onBeforeCompile;
  material.customProgramCacheKey=()=> 'zerana-distant-canopy-v3';
  material.onBeforeCompile=shader=>{
    mask(shader);
    Object.assign(shader.uniforms,atlases?.uniforms??fallbackUniforms);
    const varyings='varying vec2 canopyAtlasUv,canopyUv; varying float canopyType,canopyOverhead;\n';
    shader.vertexShader='attribute vec3 canopyOwner;\n'+varyings+shader.vertexShader
      .replace('vReliefUv = uv;','vReliefUv=canopyOwner.xy;');
    projectCanopyCard(shader,'canopyAtlasUv',`
      canopyUv=uv; canopyType=canopyOwner.z; canopyOverhead=float(overhead);
      if(canopyType>2.5&&canopyType<3.5&&!overhead)canopyAtlasUv.y+=.36*(1.-uv.y)/3.;
    `);
    shader.fragmentShader=varyings+`
      uniform sampler2D oakCanopy,pineCanopy;
      uniform float oakCanopyReady,pineCanopyReady;
      vec4 palmCanopy(vec2 uv,bool overhead) {
        float trunk=float(!overhead)*step(abs(uv.x-.5),.041)*step(uv.y,.84);
        float leaves=0.;
        if(overhead){
          vec2 centered=(uv-.5)*2.;
          float radius=length(centered);
          float blades=cos(atan(centered.y,centered.x)*8.+radius*2.7);
          leaves=step(radius,.97)*smoothstep(.42,.66,blades+(.5-radius)*.8);
        }else{
          float side=abs(uv.x-.5)*2.;
          for(int frond=0;frond<4;frond++){
            float band=float(frond),span=.97-band*.15;
            float t=clamp(side/span,0.,1.);
            float stem=.83+(.64+band*.21)*.21*t-.28*t*t+band*.008;
            float width=(.016+.034*sin(t*3.14159))*(.85+.15*cos(t*43.));
            leaves=max(leaves,step(side,span)*(1.-smoothstep(width*.64,width,abs(uv.y-stem))));
          }
        }
        return vec4(mix(vec3(.242,.167,.086),vec3(.132,.222,.061),leaves),max(trunk,leaves));
      }
      vec4 fallbackCanopy(vec2 uv,bool pine,bool shrub,bool overhead) {
        vec2 p=uv*2.-1.;
        float trunk=float(!overhead&&!shrub)*step(abs(p.x),.055)*step(uv.y,.63);
        float broad=1.-length((uv-vec2(.5,.67))*vec2(2.08,2.95));
        broad=max(broad,1.-length((uv-vec2(.31,.67))*vec2(3.32,3.98)));
        broad=max(broad,1.-length((uv-vec2(.67,.58))*vec2(3.5,4.0)));
        float tapered=(1.-uv.y)*(.88+.17*sin(uv.y*44.))-abs(p.x);
        float needles=min(tapered,(uv.y-.16)*1.62);
        float low=1.-length((uv-vec2(.5,.36))*vec2(2.07,1.55));
        float crown=overhead?1.-length(p)*1.08:shrub?low:pine?needles:broad;
        float fringe=.025*sin(uv.x*72.+uv.y*48.)*sin(uv.y*83.);
        float leaves=smoothstep(-.02,.04,crown+fringe);
        vec3 branch=vec3(.143,.087,.042),leaf=pine?vec3(.066,.145,.069):vec3(.101,.187,.055);
        return vec4(mix(branch,leaf*(.8+.29*uv.y),leaves),max(trunk,leaves));
      }
    `+shader.fragmentShader.replace('#include <map_fragment>',`
      bool pine=canopyType>1.5&&canopyType<2.5;
      vec2 crownDx=dFdx(canopyAtlasUv),crownDy=dFdy(canopyAtlasUv);
      vec4 crown;
      if (canopyType>3.5) crown=palmCanopy(canopyUv,canopyOverhead>.5);
      else if (pine&&pineCanopyReady>.5) crown=sampleCanopy(pineCanopy,canopyAtlasUv,crownDx,crownDy);
      else if (!pine&&oakCanopyReady>.5) crown=sampleCanopy(oakCanopy,canopyAtlasUv,crownDx,crownDy);
      else crown=fallbackCanopy(canopyUv,pine,canopyType>2.5,canopyOverhead>.5);
      diffuseColor*=crown;
    `);
  };
  return mesh;
}
