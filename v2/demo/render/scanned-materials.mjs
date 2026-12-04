import * as THREE from 'three';

// Each column is one seamless physical surface. Both rows are linear data:
// a colour multiplier for the authored palette, then tangent XY and roughness.
const LAYERS = 12;
const SIZE = 256;
export const SCAN = Object.freeze({ plaster:0, stone:1, tile:2, gravel:3, brick:4,
  slate:5, concrete:6, asphalt:7, grass:8, pavers:9, sand:10, forestFloor:11, snow:12, beach:13, rock:14 });

export function createScannedMaterials(anisotropy) {
  const uniforms = { streetColor:{value:null}, streetNormalRough:{value:null}, streetScansReady:{value:0}, biomeScansReady:{value:0} };
  let loading, extraLoading, disposed=false, extraImage;
  const total=LAYERS+3;
  function load() {
    if (loading || disposed) return loading;
    const image=new Image();
    image.decoding='async';
    image.src=new URL('../assets/streets/street-materials.webp',import.meta.url).href;
    loading=image.decode().then(()=>{
      if(disposed || image.width!==SIZE*LAYERS || image.height!==SIZE*2)return;
      const canvas=document.createElement('canvas');
      canvas.width=SIZE; canvas.height=SIZE*LAYERS;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      if(!ctx)return;
      for(const [row,target] of [uniforms.streetColor,uniforms.streetNormalRough].entries()){
        for(let i=0;i<LAYERS;i++)ctx.drawImage(image,i*SIZE,row*SIZE,SIZE,SIZE,0,i*SIZE,SIZE,SIZE);
        const bytes=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        const data=new Uint8Array(SIZE*SIZE*total*4);
        data.set(bytes);
        const texture=new THREE.DataArrayTexture(data,SIZE,SIZE,total);
        texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
        texture.minFilter=THREE.LinearMipmapLinearFilter;
        texture.magFilter=THREE.LinearFilter;
        texture.generateMipmaps=true;
        texture.anisotropy=Math.min(4,anisotropy);
        texture.needsUpdate=true;
        target.value=texture;
      }
      uniforms.streetScansReady.value=1;
      applyExtra();
    }).catch(()=>{/* The procedural materials remain available during image decoding failures. */});
    return loading;
  }
  function applyExtra() {
    if(disposed || !extraImage || !uniforms.streetScansReady.value)return;
    const canvas=document.createElement('canvas');
    canvas.width=SIZE; canvas.height=SIZE;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx)return;
    for(const [row,target] of [uniforms.streetColor,uniforms.streetNormalRough].entries()){
      const texture=target.value;
      for(let col=0;col<3;col++){
        ctx.drawImage(extraImage,col*SIZE,row*SIZE,SIZE,SIZE,0,0,SIZE,SIZE);
        texture.image.data.set(ctx.getImageData(0,0,SIZE,SIZE).data,(LAYERS+col)*SIZE*SIZE*4);
      }
      texture.needsUpdate=true;
    }
    uniforms.biomeScansReady.value=1;
    extraImage=null;
  }
  function loadBiomes() {
    if(extraLoading || disposed)return extraLoading;
    const image=new Image();
    image.decoding='async';
    image.src=new URL('../assets/streets/biome-materials.webp',import.meta.url).href;
    extraLoading=image.decode().then(()=>{
      if(disposed || image.width!==SIZE*3 || image.height!==SIZE*2)return;
      extraImage=image; applyExtra();
    }).catch(()=>{});
    return extraLoading;
  }
  return {uniforms,load,loadBiomes,dispose(){
    disposed=true;
    uniforms.streetColor.value?.dispose();
    uniforms.streetNormalRough.value?.dispose();
  }};
}

export const scanUniforms = /* glsl */`
  uniform highp sampler2DArray streetColor;
  uniform highp sampler2DArray streetNormalRough;
  uniform float streetScansReady;
  uniform float biomeScansReady;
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

function sampleSurface({ground=false}={}) {
  return /* glsl */`
  vec2 scanDx=${ground?'dFdx(projected)/scanPeriod':'dFdx(scanUv)'}, scanDy=${ground?'dFdy(projected)/scanPeriod':'dFdy(scanUv)'};
  vec3 scanSurface=vec3(.5,.5,.9);
  float scanWeight=streetScansReady * (scanLayer==${SCAN.concrete}. ? .52 : 1.) * float(scanLayer>=0.) * (1.0-smoothstep(40.,115.,length(vViewPosition)));
  ${ground?'scanWeight*=mix(coverInfluence,1.,coverBlend.z)*(bareBank ? .65*coverMoisture : 1.);':''}
  if(scanWeight>0.){
    vec3 coord=vec3(scanUv,scanLayer);
    vec3 albedo=textureGrad(streetColor,coord,scanDx,scanDy).rgb;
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
export const sampleGroundScan = sampleSurface({ground:true});
