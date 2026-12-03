import * as THREE from 'three';
import { frameTransform } from '../../src/geo/floating-origin.ts';
import { seamlessNoise } from './tile-noise.mjs';

const CLOUD_SIZE = 256;
const LOW_PERIOD = 13500, HIGH_PERIOD = 24000;
const phase = value => value-Math.floor(value);

function cloudTexture() {
  const data = new Uint8Array(CLOUD_SIZE*CLOUD_SIZE*2);
  for(let y=0;y<CLOUD_SIZE;y++)for(let x=0;x<CLOUD_SIZE;x++){
    const u=x/CLOUD_SIZE,v=y/CLOUD_SIZE,i=(y*CLOUD_SIZE+x)*2;
    const body=.45*seamlessNoise(u,v,9,83)+.255*seamlessNoise(u,v,18,19)+
      .168*seamlessNoise(u,v,36,31)+.089*seamlessNoise(u,v,72,97)+.038*seamlessNoise(u,v,144,127);
    const strands=.61*seamlessNoise(u,v,12,101)+.26*seamlessNoise(u,v,30,29)+.13*seamlessNoise(u,v,72,23);
    data[i]=Math.round(255*body);
    data[i+1]=Math.round(255*strands);
  }
  const texture=new THREE.DataTexture(data,CLOUD_SIZE,CLOUD_SIZE,THREE.RGFormat);
  texture.name='procedural-cloud-density';
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  texture.magFilter=THREE.LinearFilter;
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps=true;
  texture.needsUpdate=true;
  return texture;
}

// Both the sky and glass sample the same cloud field and the same light.
export const skySampling = /* glsl */`
  uniform float districtSkyEnabled, districtSkyNight, districtCloudThreshold;
  uniform vec3 districtSkyHorizon, districtSkyZenith, districtSkySun, districtCloudTint;
  uniform vec3 districtCloudEye;
  uniform mat3 districtCloudBasis;
  uniform vec4 districtCloudFlow;
  uniform sampler2D districtCloudNoise;

  vec3 districtSkyBase(vec3 ray) {
    float altitude=max(ray.y,0.);
    float light=max(dot(ray,districtSkySun),0.);
    vec3 sky=mix(districtSkyHorizon,districtSkyZenith,pow(altitude,.53));
    vec3 sunGlow=vec3(.24,.145,.061)*pow(light,12.)+vec3(.90,.62,.29)*smoothstep(.9988,.9996,light);
    vec3 moonGlow=vec3(.027,.042,.079)*pow(light,24.)+vec3(.41,.54,.75)*smoothstep(.9995,.99982,light);
    return sky+mix(sunGlow,moonGlow,smoothstep(.15,.95,districtSkyNight));
  }

  vec3 sampleDistrictSky(vec3 ray) {
    vec3 sky=districtSkyBase(ray);
    if(ray.y<=.045)return sky;
    float light=max(dot(ray,districtSkySun),0.);

    vec3 heading=districtCloudBasis*ray;
    vec2 horizonRay=heading.xz/max(heading.y,.045);
    float clearing=smoothstep(.045,.24,heading.y);
    vec2 wisps=(districtCloudEye.xz+horizonRay*max(0.,2600.-districtCloudEye.y))
      *vec2(.73,2.1)/${HIGH_PERIOD}.+districtCloudFlow.zw+vec2(.48,.27);
    float high=smoothstep(.55,.75,texture2D(districtCloudNoise,wisps).g);
    sky=mix(sky,districtCloudTint,high*clearing*mix(.14,.075,districtSkyNight)
      *smoothstep(0.,180.,2600.-districtCloudEye.y));

    vec2 uv=(districtCloudEye.xz+horizonRay*max(0.,1150.-districtCloudEye.y))
      /${LOW_PERIOD}.+districtCloudFlow.xy+vec2(.21,.56);
    vec2 density=texture2D(districtCloudNoise,uv).rg;
    float grain=texture2D(districtCloudNoise,uv*3.+vec2(.31,.17)).g;
    float field=density.r+(density.g-.5)*.11+(grain-.5)*.105;
    float cover=smoothstep(districtCloudThreshold-.015,districtCloudThreshold+.055,field);
    vec2 sunward=normalize((districtCloudBasis*districtSkySun).xz);
    float facing=texture2D(districtCloudNoise,uv+sunward*.019).r;
    float shade=smoothstep(.47,.69,facing);
    float rim=smoothstep(-.06,.14,field-facing)*(.52+.48*pow(light,6.));
    vec3 shadow=mix(vec3(.25,.32,.44),vec3(.035,.050,.085),districtSkyNight);
    vec3 cloud=mix(shadow,districtCloudTint,clamp(.90-.62*shade+.29*rim+(grain-.5)*.20,0.,1.));
    float opacity=cover*clearing*smoothstep(0.,130.,1150.-districtCloudEye.y);
    return mix(sky,cloud,opacity);
  }

  // A rough reflection only needs the broad low cloud layer. Sample the live
  // sky's projection with a wider mip footprint than the sky itself.
  vec3 sampleStreetSky(vec3 ray) {
    vec3 sky=districtSkyBase(ray);
    vec3 heading=districtCloudBasis*ray;
    if(heading.y<=.045)return sky;
    vec2 uv=(districtCloudEye.xz+heading.xz/heading.y*max(0.,1150.-districtCloudEye.y))
      /${LOW_PERIOD}.+districtCloudFlow.xy+vec2(.21,.56);
    vec2 density=textureLod(districtCloudNoise,uv,1.8).rg;
    float cover=smoothstep(districtCloudThreshold-.038,districtCloudThreshold+.080,density.r+(density.g-.5)*.11);
    vec3 cloud=mix(vec3(.24,.30,.39),vec3(.039,.052,.082),districtSkyNight);
    cloud=mix(cloud,districtCloudTint,.48);
    return mix(sky,cloud,cover*smoothstep(.045,.24,heading.y));
  }`;

export function createDaySky() {
  const uniforms={
    districtSkyEnabled:{value:0},districtSkyNight:{value:0},districtCloudThreshold:{value:.55},
    districtSkyHorizon:{value:new THREE.Color()},districtSkyZenith:{value:new THREE.Color()},
    districtSkySun:{value:new THREE.Vector3()},districtCloudTint:{value:new THREE.Color()},
    districtCloudEye:{value:new THREE.Vector3()},districtCloudBasis:{value:new THREE.Matrix3()},
    districtCloudFlow:{value:new THREE.Vector4()},districtCloudNoise:{value:null},
  };
  let anchor,worldFrame,elapsed=0;
  const offset=new THREE.Vector3();
  return {
    uniforms,
    setEnabled(enabled){
      if(enabled)uniforms.districtCloudNoise.value??=cloudTexture();
      uniforms.districtSkyEnabled.value=Number(enabled);
    },
    setPreset(preset){
      uniforms.districtSkyNight.value=preset.night;
      uniforms.districtSkyHorizon.value.copy(preset.horizon);
      uniforms.districtSkyZenith.value.copy(preset.zenith);
      uniforms.districtSkySun.value.copy(preset.sun);
      uniforms.districtCloudTint.value.setHex(preset.cloudTint);
      uniforms.districtCloudThreshold.value=preset.cloudThreshold;
    },
    setAnchor(next){
      anchor=next;
      worldFrame=undefined;
    },
    update(eye,world,dt){
      if(world&&anchor&&world!==worldFrame){
        const {rotation:r,translationMeters}=frameTransform(world,anchor);
        uniforms.districtCloudBasis.value.set(...r);
        offset.fromArray(translationMeters);
        worldFrame=world;
      }
      uniforms.districtCloudEye.value.copy(eye).applyMatrix3(uniforms.districtCloudBasis.value).add(offset);
      elapsed+=Math.max(0,Math.min(dt,.1));
      uniforms.districtCloudFlow.value.set(phase(-elapsed*9/LOW_PERIOD),phase(-elapsed*3/LOW_PERIOD),
        phase(-elapsed*15*.73/HIGH_PERIOD),phase(elapsed*5*2.1/HIGH_PERIOD));
    },
    dispose(){
      uniforms.districtSkyEnabled.value=0;
      uniforms.districtCloudNoise.value?.dispose();
      uniforms.districtCloudNoise.value=null;
    }
  };
}
