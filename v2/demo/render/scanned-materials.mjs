import * as THREE from 'three';
import { extractScanRows, SCAN_SIZE } from './scan-atlas.mjs';

// Each column is one seamless physical surface. Both rows are linear data:
// a colour multiplier for the authored palette, then tangent XY and roughness.
const LAYERS = 12;
const SIZE = SCAN_SIZE;
const SCAN_URL=new URL('../assets/streets/street-materials.webp',import.meta.url);
const BIOME_URL=new URL('../assets/streets/biome-materials.webp',import.meta.url);
const ARCHITECTURE_URL=new URL('../assets/streets/architecture-materials.webp',import.meta.url);
export const SCAN = Object.freeze({ plaster:0, stone:1, tile:2, gravel:3, brick:4,
  slate:5, concrete:6, asphalt:7, grass:8, pavers:9, sand:10, forestFloor:11, snow:12, beach:13, rock:14,
  plasteredStone:15, ashlar:16, shutterWood:17 });

export function createScannedMaterials(anisotropy) {
  const uniforms = { streetColor:{value:null}, streetNormalRough:{value:null}, streetScansReady:{value:0},
    biomeScansReady:{value:0}, architectureScansReady:{value:0} };
  let loading, biomeLoading, architectureLoading, disposed=false, worker, serial=0, workerDecodes=0;
  const total=SCAN.shutterWood+1;
  const layerBytes=SIZE*SIZE*4;
  const requests=new Map(), readyTextures=new WeakSet();
  const closeWorker=()=>{
    worker?.terminate();
    worker=null;
    for(const {reject} of requests.values())reject(new Error('STREET_ATLAS_WORKER'));
    requests.clear();
  };
  async function decode(url,columns,grassLayer) {
    if(typeof Worker==='function'&&typeof OffscreenCanvas==='function')try {
      if(!worker){
        worker=new Worker(new URL('./scan-atlas.worker.mjs',import.meta.url),{type:'module'});
        worker.onmessage=({data:{id,rows,failed}})=>{
          const request=requests.get(id);
          if(!request)return;
          requests.delete(id);
          if(failed)request.reject(new Error('STREET_ATLAS_DECODE'));
          else request.resolve(rows);
          if(!requests.size)closeWorker();
        };
        worker.onerror=closeWorker;
        worker.onmessageerror=closeWorker;
      }
      const rows=await new Promise((resolve,reject)=>{
        const id=++serial;
        requests.set(id,{resolve,reject});
        try{worker.postMessage({id,url:url.href,columns,grassLayer});}
        catch(error){requests.delete(id);reject(error);}
      });
      workerDecodes++;
      return rows;
    } catch { if(disposed)return null; }
    const image=new Image();
    image.decoding='async';
    image.src=url.href;
    await image.decode();
    return disposed?null:extractScanRows(image,columns,document.createElement('canvas'),grassLayer);
  }
  function load() {
    if (loading || disposed) return loading;
    loading=decode(SCAN_URL,LAYERS,SCAN.grass).then(rows=>{
      if(disposed||!rows)return;
      for(const [row,target] of [uniforms.streetColor,uniforms.streetNormalRough].entries()){
        const data=new Uint8Array(layerBytes*total);
        data.set(rows[row]);
        const texture=new THREE.DataArrayTexture(data,SIZE,SIZE,total);
        texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
        texture.minFilter=THREE.LinearMipmapLinearFilter;
        texture.magFilter=THREE.LinearFilter;
        texture.generateMipmaps=true;
        texture.anisotropy=Math.min(4,anisotropy);
        texture.onUpdate=()=>readyTextures.add(texture);
        texture.needsUpdate=true;
        target.value=texture;
      }
      uniforms.streetScansReady.value=1;
    }).catch(()=>{/* The procedural materials remain available during image decoding failures. */});
    return loading;
  }
  function loadLayers(url, firstLayer, ready) {
    const layerCount=3;
    return Promise.all([load(),decode(url,layerCount)]).then(([,rows])=>{
      if(disposed||!rows||!uniforms.streetScansReady.value)return;
      for(const [row,target] of [uniforms.streetColor,uniforms.streetNormalRough].entries()){
        const texture=target.value;
        texture.image.data.set(rows[row],firstLayer*layerBytes);
        if(readyTextures.has(texture))
          for(let layer=firstLayer;layer<firstLayer+layerCount;layer++)texture.addLayerUpdate(layer);
        texture.needsUpdate=true;
      }
      ready.value=1;
    }).catch(()=>{/* An optional finish can use the base atlas instead. */});
  }
  function loadBiomes() {
    if(!disposed)biomeLoading??=loadLayers(BIOME_URL,SCAN.snow,uniforms.biomeScansReady);
    return biomeLoading;
  }
  function loadArchitecture() {
    if(!disposed)architectureLoading??=loadLayers(ARCHITECTURE_URL,SCAN.plasteredStone,uniforms.architectureScansReady);
    return architectureLoading;
  }
  return {uniforms,load,loadBiomes,loadArchitecture,get workerDecodes(){return workerDecodes;},dispose(){
    disposed=true;
    closeWorker();
    uniforms.streetColor.value?.dispose();
    uniforms.streetNormalRough.value?.dispose();
  }};
}

export const scanUniforms = /* glsl */`
  uniform highp sampler2DArray streetColor;
  uniform highp sampler2DArray streetNormalRough;
  uniform float streetScansReady;
  uniform float biomeScansReady;
  uniform float architectureScansReady;
`;

// Form a tangent frame from metric UV derivatives. This handles both vertical
// facades and the two sides of a pitched roof, including mirrored UV charts.
export const scanNormal = /* glsl */`
  vec3 qx=dFdx(-vViewPosition), qy=dFdy(-vViewPosition);
  if(scanWeight>0.0){
    vec3 t=cross(qy,normal)*scanDx.x + cross(normal,qx)*scanDy.x;
    vec3 b=cross(qy,normal)*scanDx.y + cross(normal,qx)*scanDy.y;
    float scale=inversesqrt(max(max(dot(t,t),dot(b,b)),1e-12));
    vec2 slope=scanSurface.rg*2.0-1.0;
    normal=normalize(normal + (t*slope.x+b*slope.y)*scale*scanWeight);
  }
`;

function sampleSurface({ground=false,grass=false}={}) {
  return /* glsl */`
  vec2 scanDx=${ground?'dFdx(projected)/scanPeriod':'dFdx(scanUv)'}, scanDy=${ground?'dFdy(projected)/scanPeriod':'dFdy(scanUv)'};
  vec3 scanSurface=vec3(.5,.5,.9);
  float scanWeight=streetScansReady * (scanLayer==${SCAN.concrete}. ? .52 : 1.) * float(scanLayer>=0.) * (1.0-smoothstep(40.,115.,length(vViewPosition)));
  ${ground?'scanWeight*=mix(coverInfluence,1.,coverBlend.z)*(bareBank ? .65*coverMoisture : 1.);':''}
  ${grass?'float turfFibre=0.;':''}
  if(scanWeight>0.){
    vec3 coord=vec3(scanUv,scanLayer);
    vec4 colour=textureGrad(streetColor,coord,scanDx,scanDy);
    vec3 albedo=colour.rgb;
    ${grass?`if(scanLayer==${SCAN.grass}.){
      turfFibre=(colour.a-.435)*scanWeight*(1.-smoothstep(3.,13.,distanceMeters));
      albedo*=vec3(.82,1.15,1.04)*(1.+.87*turfFibre);
    }`:''}
    scanSurface=textureGrad(streetNormalRough,coord,scanDx,scanDy).rgb;
    ${ground?/* glsl */`
      float adjacentWeight=coverBlend.y*coverBlend.z;
      if(adjacentWeight>0.){
        vec2 second=zeranaCoverScan(coverBlend.x);
        if(second.x!=scanLayer||second.y!=scanPeriod){
          vec3 adjacent=vec3(projected/second.y,second.x);
          vec2 dx=scanDx*(scanPeriod/second.y),dy=scanDy*(scanPeriod/second.y);
          albedo=mix(albedo,textureGrad(streetColor,adjacent,dx,dy).rgb,adjacentWeight);
          scanSurface=mix(scanSurface,textureGrad(streetNormalRough,adjacent,dx,dy).rgb,adjacentWeight);
        }
      }
    `:''}
    diffuseColor.rgb *= mix(vec3(1.),albedo*2.05,scanWeight);
  }
`;
}
export const sampleScan = sampleSurface();
export const sampleGroundScan = sampleSurface({ground:true,grass:true});
export const sampleDistrictScan = sampleSurface({grass:true});
