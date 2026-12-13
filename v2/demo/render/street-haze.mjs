import { MathUtils, ShaderChunk, Vector3, Vector4 } from 'three';
import { airlight,CLOUD_BASE,CLOUD_U,CLOUD_V,LOW_PERIOD } from './day-sky.mjs';

const RAY = 'varying vec4 vStreetAir;';
const SUN_BORDER = /* glsl */`
  // Fade the last tenth of the sun's moving shadow map into the far lighting.
  float sunShadowBorder(vec4 coordinate) {
    vec2 uv=coordinate.xy/coordinate.w;
    vec2 nearest=min(uv,1.-uv);
    return smoothstep(0.,.10,min(nearest.x,nearest.y));
  }
`;
const LIGHTS = ShaderChunk.lights_fragment_begin.replace(
  'directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias',
  'directionalLightShadow.shadowIntensity*sunShadowBorder(vDirectionalShadowCoord[ i ]), directionalLightShadow.shadowBias')
  .replace('getDirectionalLightInfo( directionalLight, directLight );',`
    getDirectionalLightInfo( directionalLight, directLight );
    #ifdef USE_FOG
      directLight.color*=vStreetAir.w;
    #endif`);

// The low cloud map covers 13.5 km. Even a level-one texel spans 105 m.
// Filter just four samples around the eye, shared across all street meshes.
const RADIUS=32;
function densityAt(image,u,v){
  const {width,height,data}=image;
  function texel(x,y,size){
    const left=(x*size+width)%width,top=(y*size+height)%height;
    let sum=0;
    for(let j=top;j<top+size;j++)for(let i=left;i<left+size;i++){
      const index=(j*width+i)*2;
      sum+=data[index]+.11*data[index+1];
    }
    return sum/(size*size*255)-.055;
  }
  function mip(size){
    const px=(u-Math.floor(u))*width/size-.5,pz=(v-Math.floor(v))*height/size-.5;
    const x=Math.floor(px),z=Math.floor(pz);
    const a=MathUtils.lerp(texel(x,z,size),texel(x+1,z,size),px-x);
    const b=MathUtils.lerp(texel(x,z+1,size),texel(x+1,z+1,size),px-x);
    return MathUtils.lerp(a,b,pz-z);
  }
  return MathUtils.lerp(mip(2),mip(4),.65);
}

function updateClouds(sky,uniforms,sun){
  const image=sky.districtCloudNoise.value?.image;
  const strength=uniforms.streetCloudStrength;
  if(!image){strength.value=0;return;}
  const eye=sky.districtCloudEye.value,offset=sky.districtCloudOrigin.value;
  const basis=sky.districtCloudBasis.value,flow=sky.districtCloudFlow.value;
  sun.copy(sky.districtSkySun.value).applyMatrix3(basis);
  strength.value=MathUtils.lerp(.22,.09,sky.districtSkyNight.value)*MathUtils.smoothstep(sun.y,.08,.38)
    *MathUtils.smoothstep(CLOUD_BASE-eye.y,0,130);
  if(!strength.value)return;
  const dx=sun.x/sun.y,dz=sun.z/sun.y;
  const u=(eye.x+dx*(CLOUD_BASE-eye.y))/LOW_PERIOD+flow.x+CLOUD_U;
  const v=(eye.z+dz*(CLOUD_BASE-eye.y))/LOW_PERIOD+flow.y+CLOUD_V;
  const r=RADIUS/LOW_PERIOD;
  uniforms.streetCloudDensity.value.set(densityAt(image,u-r,v-r),densityAt(image,u+r,v-r),
    densityAt(image,u-r,v+r),densityAt(image,u+r,v+r));

  // Project world positions onto this patch along the light direction.
  // World-space offsets keep the reflected camera and the main view aligned.
  const m=basis.elements;
  function plane(target,row,slope,delta){
    target.value.set(m[row]-m[1]*slope,m[row+3]-m[4]*slope,m[row+6]-m[7]*slope,
      RADIUS+delta-(offset.y-eye.y)*slope).multiplyScalar(.5/RADIUS);
  }
  plane(uniforms.streetCloudU,0,dx,offset.x-eye.x);
  plane(uniforms.streetCloudV,2,dz,offset.z-eye.z);
}

const SUNLIGHT = /* glsl */`
  vec4 point=vec4(cameraPosition+vStreetAir.xyz,1.);
  vec2 uv=clamp(vec2(dot(point,streetCloudU),dot(point,streetCloudV)),0.,1.);
  vec2 densities=mix(streetCloudDensity.xy,streetCloudDensity.zw,uv.y);
  float density=mix(densities.x,densities.y,uv.x);
  vStreetAir.w=1.-streetCloudStrength*smoothstep(districtCloudThreshold-.057,districtCloudThreshold+.077,density);
`;

/** Blend ground haze and the outer edge of the moving sunlight shadow map. */
export class StreetHaze {
  constructor(sky) {
    this.applied=new WeakSet();
    this.uniforms={streetGroundHeight:{value:0},streetHazeStrength:{value:.10}};
    if(sky){
      this.sky=sky.uniforms;
      this.sun=new Vector3();
      const {districtCloudThreshold,districtSkySun,districtSkyNight,districtSkyHorizon}=this.sky;
      Object.assign(this.uniforms,{districtCloudThreshold,streetCloudStrength:{value:0},
        streetCloudDensity:{value:new Vector4()},streetCloudU:{value:new Vector4()},streetCloudV:{value:new Vector4()},
        streetHazeSun:districtSkySun,streetHazeNight:districtSkyNight,streetHazeHorizon:districtSkyHorizon});
    }
  }

  update(foot, world, dt, inside, night) {
    const height=this.uniforms.streetGroundHeight;
    if(foot){
      if(world!==this.world)height.value=foot[1];
      else if(!inside)height.value+=(foot[1]-height.value)*(1-Math.exp(-3*Math.min(dt,.1)));
      this.world=world;
    }
    this.uniforms.streetHazeStrength.value=.115+night*.085;
    if(this.sky)updateClouds(this.sky,this.uniforms,this.sun);
  }

  apply(material, waterCover = false) {
    if(!material?.fog || material.isShaderMaterial || this.applied.has(material))return;
    this.applied.add(material);
    const directional=!!this.uniforms.streetHazeSun;
    const clouds=directional&&material.isMeshStandardMaterial;
    const compile=material.onBeforeCompile, key=material.customProgramCacheKey;
    const priorKey=key===Object.getPrototypeOf(material).customProgramCacheKey?compile.toString():key.call(material);
    material.customProgramCacheKey=()=>priorKey+`/street-air-v3/${directional}/${!!clouds}/${waterCover}`;
    material.onBeforeCompile=(shader,renderer)=>{
      compile.call(material,shader,renderer);
      Object.assign(shader.uniforms,this.uniforms);
      shader.vertexShader=shader.vertexShader
        .replace('#include <fog_pars_vertex>',`#include <fog_pars_vertex>
          #ifdef USE_FOG
            ${RAY}
            ${clouds?`
              uniform float districtCloudThreshold,streetCloudStrength;
              uniform vec4 streetCloudDensity,streetCloudU,streetCloudV;`:''}
          #endif`)
        .replace('#include <fog_vertex>',`#include <fog_vertex>
          #ifdef USE_FOG
            // mvPosition already includes batching, instances and wind.
            vStreetAir=vec4(mvPosition.xyz*mat3(viewMatrix),1.);
            ${clouds?`{${SUNLIGHT}}`:''}
          #endif`);
      shader.fragmentShader=shader.fragmentShader
        .replace('#include <shadowmap_pars_fragment>',`#include <shadowmap_pars_fragment>\n${SUN_BORDER}`)
        .replace('#include <lights_fragment_begin>',LIGHTS)
        .replace('#include <fog_pars_fragment>',`#include <fog_pars_fragment>
          #ifdef USE_FOG
            ${RAY}
            ${directional?`${airlight}
              uniform vec3 streetHazeSun,streetHazeHorizon;
              uniform float streetHazeNight;`:''}
            uniform float streetGroundHeight,streetHazeStrength;
          #endif`)
        .replace('#include <fog_fragment>',`#if defined(USE_FOG) && !defined(FOG_EXP2)
            if(vFogDepth>min(6.,fogNear)){
              float envelope=smoothstep(fogNear,fogFar,vFogDepth);
              float heightInAir=cameraPosition.y+vStreetAir.y-streetGroundHeight;
              float lowAir=1.-smoothstep(1.4,14.,heightInAir);
              float haze=mix(envelope*mix(.69,1.,lowAir),envelope,smoothstep(.57,.96,envelope));
              float groundFog=streetHazeStrength*(.28+.72*lowAir)*smoothstep(6.,clamp(fogNear+24.,50.,99.),vFogDepth);
              float fogAmount=haze+(1.-haze)*groundFog;
              vec3 airColor=fogColor;
              ${directional?`
                float towardSun=dot(normalize(vStreetAir.xyz),streetHazeSun);
                vec3 tint=horizonAir(streetHazeHorizon,streetHazeSun,streetHazeNight,towardSun);
                airColor=linearToOutputTexel(vec4(tint,1.)).rgb;`:''}
              ${waterCover?`
                fogAmount=mix(fogAmount,envelope,sceneryWater);
                airColor=mix(airColor,fogColor,sceneryWater);`:''}
              gl_FragColor.rgb=mix(gl_FragColor.rgb,airColor,fogAmount);
            }
          #else
            #include <fog_fragment>
          #endif`);
    };
  }
}
