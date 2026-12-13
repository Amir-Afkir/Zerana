import * as THREE from 'three';
import { frameTransform } from '../../src/geo/floating-origin.ts';
import { seamlessNoise } from './tile-noise.mjs';

const CLOUD_SIZE = 256;
const HIGH_PERIOD = 24000;
export const LOW_PERIOD = 13500, CLOUD_BASE = 1150, CLOUD_U = .21, CLOUD_V = .56;
const phase = value => value-Math.floor(value);

// Fog at its opaque limit must meet the sky in the same colour, even when
// facing the sun at dusk. All values here are linear, including reflections.
export const airlight = /* glsl */`
  #ifndef ZERANA_AIRLIGHT
  #define ZERANA_AIRLIGHT
  vec3 horizonAir(vec3 horizon,vec3 sun,float night,float alignment) {
    float toward=max(alignment,0.);
    float forward=toward*toward;
    float low=(1.-smoothstep(.11,.64,sun.y))*(1.-smoothstep(.61,.96,night));
    vec3 clearAir=horizon*mix(vec3(.83,.91,1.),vec3(.54,.77,1.12),low);
    vec3 scattered=mix(vec3(.23,.135,.045),vec3(.53,.19,.038),low);
    scattered=mix(scattered,vec3(.047,.063,.102),smoothstep(.61,.96,night));
    return mix(clearAir,horizon,.32+.68*forward)+scattered*forward*forward;
  }
  #endif
`;

// Intersect a world-space ray with the same low cloud plane in the sky and
// the sun visibility pass. The projection is continuous over origin rebases.
export const cloudLayer = /* glsl */`
  uniform mat3 districtCloudBasis;
  uniform vec4 districtCloudFlow;
  uniform highp sampler2D districtCloudNoise;
  vec2 lowCloudUv(vec3 point,vec3 direction) {
    float distanceToLayer=max(0.,${CLOUD_BASE}.-point.y)/max(direction.y,.045);
    return (point.xz+direction.xz*distanceToLayer)/${LOW_PERIOD}.+districtCloudFlow.xy+vec2(${CLOUD_U},${CLOUD_V});
  }
`;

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
  ${airlight}
  ${cloudLayer}
  uniform vec4 districtWeather;
  uniform vec3 districtCloudEye;
  uniform float districtSkyEnabled, districtSkyNight, districtCloudThreshold;
  uniform vec3 districtSkyHorizon, districtSkyZenith, districtSkySun, districtCloudTint;

  #ifdef SURVIVAL_SKY
  float nightStars(vec3 direction) {
    vec2 grid=direction.xz*(33./(1.+direction.y));
    vec3 hash=fract(floor(grid).xyx*vec3(.1031,.1030,.0973));
    hash+=dot(hash,hash.yzx+33.33);
    vec3 seed=fract((hash.xxy+hash.yzz)*hash.zyx);
    vec2 delta=fract(grid)-(.12+.76*seed.xy);
    float width=clamp(fwidth(grid.x)+fwidth(grid.y),.035,.13);
    float spot=1.-smoothstep(0.,width,length(delta));
    return spot*smoothstep(.90,1.,seed.z)*(.004/width);
  }
  #endif

  vec3 districtSkyBase(vec3 ray) {
    float altitude=clamp(ray.y,0.,1.);
    float light=clamp(dot(ray,districtSkySun),0.,1.);
    vec3 air=horizonAir(districtSkyHorizon,districtSkySun,districtSkyNight,light);
    vec3 sky=mix(air,districtSkyZenith,sqrt(altitude));
    float moon=smoothstep(.62,.95,districtSkyNight);
    // Broad forward scattering only. A rough road reflection should never
    // turn the solar disc into a field of isolated white pixels.
    float aureole=light*smoothstep(0.,.11,altitude)/(1.+87.*(1.-light));
    return sky+mix(vec3(.55,.36,.19),vec3(.065,.098,.16),moon)*aureole;
  }

  vec3 sampleDistrictSky(vec3 ray) {
    vec3 sky=districtSkyBase(ray);
    if(ray.y<=.045)return sky;
    float light=clamp(dot(ray,districtSkySun),0.,1.);
    float sun=1.-smoothstep(.52,.73,districtSkyNight);
    float moon=smoothstep(.73,.97,districtSkyNight);
    sky+=vec3(1.,.89,.63)*sun*smoothstep(.99982,.99995,light);
    sky+=vec3(.69,.80,.91)*moon*smoothstep(.99977,.99988,light);

    vec3 heading=districtCloudBasis*ray;
    vec2 horizonRay=heading.xz/max(heading.y,.045);
    float clearing=smoothstep(.045,.24,heading.y);
    #ifdef SURVIVAL_SKY
    if(districtSkyNight>.58){
      float stars=nightStars(heading)*clearing*(1.-smoothstep(.88,.99,light));
      sky+=vec3(stars)*1.75*smoothstep(.58,1.,districtSkyNight);
    }
    #endif
    vec2 wisps=(districtCloudEye.xz+horizonRay*max(0.,2600.-districtCloudEye.y))
      *vec2(.73,2.1)/${HIGH_PERIOD}.+districtCloudFlow.zw+vec2(.48,.27);
    float high=smoothstep(.55,.75,texture2D(districtCloudNoise,wisps).g);
    sky=mix(sky,districtCloudTint,high*clearing*mix(.14,.075,districtSkyNight)
      *smoothstep(0.,180.,2600.-districtCloudEye.y));

    vec2 uv=lowCloudUv(districtCloudEye,heading);
    vec2 density=texture2D(districtCloudNoise,uv).rg;
    vec2 tufts=texture2D(districtCloudNoise,uv*3.+vec2(.31,.17)).rg-.5;
    float erosion=texture2D(districtCloudNoise,uv*12.+.062*tufts).g-.5;
    float field=density.r+(density.g-.5)*.11+tufts.g*.16+erosion*.069;
    float cover=smoothstep(districtCloudThreshold-.024,districtCloudThreshold+.068,field);
    // Estimate thickness toward the sun. Thin edges transmit more light.
    vec2 sunward=(districtCloudBasis*districtSkySun).xz;
    float facing=texture2D(districtCloudNoise,uv+sunward*.024).r;
    float shade=smoothstep(.46,.69,mix(field,facing,.58)-tufts.r*.095);
    float rim=smoothstep(-.04,.105,field-facing+erosion*.063);
    float forward=light*light*light*light;
    vec3 shadow=mix(districtSkyZenith, districtSkyHorizon,.35)*mix(.73,.55,districtSkyNight);
    vec3 cloud=mix(shadow,districtCloudTint,clamp(.84-.69*shade+.25*rim+.19*tufts.g,0.,1.));
    cloud+=districtCloudTint*(rim+.12)*(.14+.34*forward)*(1.-shade)*(.9-.54*districtSkyNight);
    float opacity=cover*clearing*smoothstep(0.,130.,${CLOUD_BASE}.-districtCloudEye.y);
    return mix(sky,cloud,opacity);
  }

  // A rough reflection only needs the broad low cloud layer. Sample the live
  // sky's projection with a wider mip footprint than the sky itself.
  vec3 sampleStreetSky(vec3 ray) {
    vec3 sky=districtSkyBase(ray);
    vec3 heading=districtCloudBasis*ray;
    if(heading.y<=.045)return sky;
    vec2 uv=lowCloudUv(districtCloudEye,heading);
    vec2 density=textureLod(districtCloudNoise,uv,1.8).rg;
    float cover=smoothstep(districtCloudThreshold-.038,districtCloudThreshold+.080,density.r+(density.g-.5)*.11);
    vec3 cloud=mix(vec3(.24,.30,.39),vec3(.039,.052,.082),districtSkyNight);
    cloud=mix(cloud,districtCloudTint,.48);
    return mix(sky,cloud,cover*smoothstep(.045,.24,heading.y)*smoothstep(0.,130.,${CLOUD_BASE}.-districtCloudEye.y));
  }`;

export function createDaySky() {
  const uniforms={
    districtGrid:{value:new THREE.Vector4(1,1,1,1)},districtWeather:{value:new THREE.Vector4()},districtSkyEnabled:{value:0},districtSkyNight:{value:0},districtCloudThreshold:{value:.55},
    districtSkyHorizon:{value:new THREE.Color()},districtSkyZenith:{value:new THREE.Color()},
    districtSkySun:{value:new THREE.Vector3()},districtCloudTint:{value:new THREE.Color()},
    districtCloudEye:{value:new THREE.Vector3()},districtCloudBasis:{value:new THREE.Matrix3()},
    districtCloudOrigin:{value:new THREE.Vector3()},
    districtCloudFlow:{value:new THREE.Vector4()},districtCloudNoise:{value:null},
  };
  let anchor,worldFrame,elapsed=0;
  const offset=uniforms.districtCloudOrigin.value;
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
