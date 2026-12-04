import * as THREE from 'three';
import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';
import { WATER_BANK_REACH_METERS } from '../../src/generation/water/model.ts';
import { DAYLIGHT } from './district-atmosphere.mjs';
import { skySampling } from './day-sky.mjs';
import { groundCover } from './ground-cover.mjs';
import { reflectionFragment, reflectionVertex } from './water-reflections.mjs';

export function waterLightingUniforms(sky){
  return {
    nightWater:{value:0}, sunDirection:{value:DAYLIGHT.sun.clone()},
    horizonColor:{value:DAYLIGHT.horizon.clone()}, zenithColor:{value:DAYLIGHT.zenith.clone()},
    ...sky?.uniforms,
  };
}

export function waterOptics(sky){
  return /* glsl */`
    uniform float nightWater;
    uniform vec3 sunDirection, horizonColor, zenithColor;
    ${sky?skySampling:''}
    float waterFresnel(vec3 n,vec3 eye){
      return .02+.98*pow(1.-clamp(dot(n,eye),0.,1.),5.);
    }
    vec3 waterColumn(float flow){
      return mix(vec3(.022,.048,.041),vec3(.032,.050,.043),flow);
    }
    vec3 waterBodyColor(float bank,float flow){
      vec3 shallows=mix(vec3(.065,.092,.053),vec3(.113,.097,.063),flow);
      return mix(waterColumn(flow),shallows,.73*bank);
    }
    vec3 reflectedWater(vec3 n,vec3 eye,float fresnel,vec3 body,vec4 localReflection){
      vec3 reflection=(vec4(reflect(-eye,n),0.)*viewMatrix).xyz;
      vec3 reflectedSky=mix(horizonColor,zenithColor,pow(clamp(reflection.y,0.,1.),.53));
      ${sky?'if(districtSkyEnabled>.5)reflectedSky=sampleStreetSky(reflection);':''}
      reflectedSky=mix(reflectedSky,localReflection.rgb,localReflection.a);
      float glint=max(dot(reflection,sunDirection),0.);
      vec3 specular=mix(vec3(1.,.87,.65),vec3(.39,.55,.80),nightWater)*(.045*pow(glint,24.)+.30*pow(glint,220.));
      return mix(body,reflectedSky*.73,.92*fresnel)+specular;
    }
    vec3 reflectedWater(vec3 n,vec3 eye,float fresnel,float bank,float flow){
      return reflectedWater(n,eye,fresnel,waterBodyColor(bank,flow),vec4(0.0));
    }
    vec3 waterNightTint(){
      return mix(vec3(1.),vec3(.48,.60,.79),nightWater);
    }`;
}

const shallowWater = rippleField => /* glsl */`
  uniform highp sampler2D waterBedCover;
  uniform float waterBedCoverSide;
  uniform vec2 waterBedCellMeters;

  vec3 waterNearShore(vec3 body,float approach,float throughFlow,float incidence,float distanceFade,
    vec2 eyePlane,vec2 ripples){
    float bankDistance=${WATER_BANK_REACH_METERS}.0*(1.-clamp(approach,0.,1.));
    float visibleBed=(1.-smoothstep(.55,4.7,bankDistance))*(1.-distanceFade);
    ${rippleField ? 'vec2 bedDx=dFdx(waterUv)*5., bedDy=dFdy(waterUv)*5.;' : ''}
    if(visibleBed<=0.)return body;

    // Bank distance supplies a visual depth ramp. The mapped outline gives
    // no bathymetry. Use an approximate refracted ray and spectral absorption.
    float depth=(.10+.43*bankDistance)*mix(.86,1.19,throughFlow);
    float rayCosine=sqrt(.44+.56*incidence*incidence);
    vec3 extinction=mix(vec3(2.44,1.50,1.26),vec3(3.35,2.38,1.98),throughFlow);
    vec3 transmission=exp(-extinction*(depth/rayCosine));
    vec2 opticalOffset=-eyePlane*(.40*depth/rayCosine)+ripples*1.6;
    vec3 bed=mix(vec3(.132,.137,.080),vec3(.215,.169,.103),throughFlow);
    if(waterBedCoverSide>0.){
      vec2 cellUv=vec2(waterUv.x,-waterUv.y)*waterCellUv.x+waterCellUv.yz;
      // The texture has an existing one-texel halo shared with neighbours.
      // Keep optical distortion within that halo even at a cell edge.
      vec2 offset=clamp(opticalOffset/waterBedCellMeters,vec2(-.47/waterBedCoverSide),vec2(.47/waterBedCoverSide));
      vec2 sampleUv=((cellUv+offset)*waterBedCoverSide+1.)/(waterBedCoverSide+2.);
      vec3 substrate=texture2D(waterBedCover,sampleUv).rgb;
      float lightness=dot(substrate,vec3(.2126,.7152,.0722));
      bed*=mix(.76,1.33,smoothstep(.04,.40,lightness));
    }
    ${rippleField ? /* glsl */`
      vec2 bedUv=(waterUv+opticalOffset*vec2(1.,-1.)/(waterBedCellMeters*waterCellUv.x))*5.;
      vec2 grain=textureGrad(waterRipples,bedUv,bedDx,bedDy).rg-vec2(128./255.);
      bed*=.88+.34*smoothstep(.025,.35,length(grain));
    ` : ''}
    return mix(body,mix(waterColumn(throughFlow),bed,transmission),visibleBed);
  }
`;

export function waterMaterial(cell,distantCoverage=null,view){
  const {x,y,level}=cell.packet.id;
  // Water UVs use global level-20 coordinates modulo 256. The terrain texture
  // uses one cell and has its origin in the south-west corner.
  const span=2**(20-level);
  const crossings=cell.packet.waterPhotograph;
  const segments=Array.from({length:12},(_,i)=>new THREE.Vector4(...(crossings?.segments[i]?.slice(0,4)??[0,0,0,0])));
  const widths=Array.from({length:12},(_,i)=>crossings?.segments[i]?.[4]??0);
  const cellsAtLevel=2**level;
  const cellMeters=metricFactors((y+.5)/cellsAtLevel).map(value=>value/cellsAtLevel);
  const uniforms=THREE.UniformsUtils.merge([THREE.UniformsLib.fog,{
    waterTime:{value:0}, waterPhoto:{value:null}, waterPhotoMix:{value:0},
    waterCellUv:{value:new THREE.Vector3(1/span,-(x*span%256)/span,1+(y*span%256)/span)},
    waterPhotoUv:{value:new THREE.Vector4()},
    photoCrossingCount:{value:crossings?.segments.length??0}, photoCrossings:{value:segments}, photoCrossingWidths:{value:widths},
    photoCellMeters:{value:new THREE.Vector2(...(crossings?.meters??[1,1]))},
  }]);
  if(distantCoverage)uniforms.waterCoverage=distantCoverage;
  else Object.assign(uniforms,{waterBedCover:{value:null},waterBedCoverSide:{value:0},
    waterBedCellMeters:{value:new THREE.Vector2(...cellMeters)}});
  const sky=view?.daySky, rippleField=!distantCoverage&&view?.waterRipples;
  const reflections=!distantCoverage&&view?.waterReflections;
  Object.assign(uniforms,waterLightingUniforms(sky));
  if(reflections)Object.assign(uniforms,reflections.uniforms);
  if(rippleField)uniforms.waterRipples={value:rippleField};
  const material=new THREE.ShaderMaterial({uniforms,fog:true,depthTest:true,depthWrite:true,
    defines:distantCoverage?{DISTANT_WATER:1}:{},
    vertexShader:`
      #ifndef DISTANT_WATER
      attribute float shoreInfluence;
      attribute vec2 flowAxis;
      attribute vec2 flowCurrent;
      varying vec2 waterFlow, waterCurrent;
      #endif
      varying vec2 waterUv;
      varying vec3 waterNormal, waterEast, waterView;
      varying float waterBank;
      ${reflections?reflectionVertex:''}
      #include <fog_pars_vertex>
      void main(){
        waterUv=uv;
        #ifdef DISTANT_WATER
        waterBank=0.;
        waterNormal=normalize(normalMatrix*vec3(0.0,1.0,0.0));
        #else
        waterBank=shoreInfluence;
        waterFlow=flowAxis;
        waterCurrent=flowCurrent;
        waterNormal=normalize(normalMatrix*normal);
        #endif
        waterEast=normalize(normalMatrix*vec3(1.0,0.0,0.0));
        vec4 mvPosition=modelViewMatrix*vec4(position,1.0);
        waterView=-mvPosition.xyz;
        ${reflections?'waterWorldPosition=(modelMatrix*vec4(position,1.0)).xyz;':''}
        gl_Position=projectionMatrix*mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader:`
      uniform float waterTime, waterPhotoMix;
      uniform sampler2D waterPhoto;
      uniform vec3 waterCellUv;
      uniform vec4 waterPhotoUv;
      uniform int photoCrossingCount;
      uniform vec4 photoCrossings[12];
      uniform float photoCrossingWidths[12];
      uniform vec2 photoCellMeters;
      varying vec2 waterUv;
      varying vec3 waterNormal, waterEast, waterView;
      varying float waterBank;
      #ifdef DISTANT_WATER
      uniform sampler2D waterCoverage;
      #else
      varying vec2 waterFlow, waterCurrent;
      #endif
      ${waterOptics(sky)}
      ${reflections?reflectionFragment:''}
      ${rippleField?/* glsl */`
      uniform sampler2D waterRipples;
      vec4 rippleSlopes(vec2 uv,vec2 current,float bank){
        // All three frequencies have whole repeats across the 256-unit world
        // UV period. The wider field breaks up the pattern across the river.
        vec2 warp=(texture2D(waterRipples,uv*.125).rg-128./255.)*.92;
        float speed=smoothstep(.015,.16,length(current));
        vec2 drift=mix(vec2(.13,-.09),current*mix(.75,.24,bank),speed);
        float phase=fract(waterTime/12.);
        float secondPhase=fract(phase+.5);
        vec4 a=texture2D(waterRipples,uv*2.25+warp-drift*phase);
        vec2 q=uv*(529./256.)+warp.yx-drift*secondPhase;
        vec4 b=texture2D(waterRipples,vec2(q.y,-q.x)+vec2(.37,.69));
        b=vec4(256./255.-b.y,b.x,256./255.-b.w,b.z);
        // Both passes travel with the flow. Each wraps at minimum influence.
        return (mix(a,b,smoothstep(0.,1.,abs(2.*phase-1.)))-128./255.)*2.;
      }`:''}
      ${distantCoverage ? '' : shallowWater(rippleField)}
      #include <fog_pars_fragment>

      float photographWeight(vec2 cellUv){
        vec2 p=cellUv*photoCellMeters;
        float weight=1.0;
        for(int i=0;i<12;i++){
          if(i>=photoCrossingCount)break;
          vec2 start=photoCrossings[i].xy, axis=photoCrossings[i].zw-start;
          float t=clamp(dot(p-start,axis)/max(dot(axis,axis),.001),0.0,1.0);
          float d=length(p-start-axis*t);
          float width=photoCrossingWidths[i];
          weight=min(weight,smoothstep(width,width+4.0,d));
        }
        return weight;
      }

      void main(){
        float bank=smoothstep(.06,.94,waterBank);
        float flow=0.;
        float bankGrain=0.;
        float sedimentGrain=0.;
        vec3 n=normalize(waterNormal);
        #ifdef DISTANT_WATER
        if(texture2D(waterCoverage,waterUv).r>.5) discard;
        #else
        float distanceMeters=length(waterView);
        float distant=smoothstep(44.0,112.0,distanceMeters);
        vec3 normal=n;
        vec3 east=normalize(waterEast-normal*dot(waterEast,normal));
        vec3 south=cross(east,normal);
        vec2 axis=waterFlow*(1.-distant);
        flow=min(1.,length(axis));
        vec2 ripples=vec2(0.);
        ${rippleField?`vec4 slopes=rippleSlopes(waterUv,waterCurrent,bank);
        vec2 coarse=slopes.xy, fine=slopes.zw;
        ripples=coarse*.066+fine*.074*(1.-smoothstep(16.,61.,distanceMeters));
        // Stretch the crests along the channel using its doubled-angle axis.
        ripples-=.28*vec2(axis.x*ripples.x+axis.y*ripples.y,axis.y*ripples.x-axis.x*ripples.y);
        bankGrain=smoothstep(.12,.76,length(fine)+.58*length(coarse));
        sedimentGrain=smoothstep(-.16,.43,coarse.x*.61+coarse.y*.39);
        ripples*=mix(.48,1.,flow)*mix(1.,.58,bank)*(1.-distant);
        `:''}
        n=normalize(normal+east*ripples.x+south*ripples.y);
        #endif
        vec3 eye=normalize(waterView);
        float fresnel=waterFresnel(n,eye);
        vec4 localReflection=vec4(0.0);
        ${reflections?`if(distant<1.0){
          localReflection=waterSceneReflection(vec2(ripples.x,-ripples.y)*mix(.34,.52,flow),flow);
          localReflection.a*=mix(1.0,.73,flow)*(1.0-distant);
        }`:''}
        vec3 body=waterBodyColor(bank,flow);
        #ifndef DISTANT_WATER
        vec2 eyePlane=vec2(dot(eye,east),-dot(eye,south));
        float throughFlow=clamp(length(waterFlow),0.,1.);
        body=waterNearShore(body,waterBank,throughFlow,clamp(dot(normal,eye),0.,1.),distant,eyePlane,vec2(ripples.x,-ripples.y));
        #endif
        vec3 water=reflectedWater(n,eye,fresnel,body,localReflection);
        #ifndef DISTANT_WATER
        // Narrow contact band. Colour variations follow the mapped bank and disappear with distance.
        float contact=smoothstep(.84,.99,waterBank)*(1.-distant);
        water=mix(water,water*vec3(.68,.75,.66),contact*(.13+.34*bankGrain));
        water+=vec3(.055,.058,.051)*flow*contact*smoothstep(.75,1.,bankGrain);
        float sediment=bank*flow*(1.-fresnel)*(.14+.24*sedimentGrain);
        water=mix(water,water*vec3(1.13,1.02,.86)+sedimentGrain*vec3(.022,.014,.006),sediment);
        #endif

        #ifndef DISTANT_WATER
        if(waterPhotoMix > 0.0){
          vec2 cellUv=vec2(waterUv.x,-waterUv.y)*waterCellUv.x+waterCellUv.yz;
          vec3 photograph=texture2D(waterPhoto,cellUv*waterPhotoUv.xy+waterPhotoUv.zw).rgb;
          float blend=mix(.44*bank*(1.0-.66*fresnel),.96,distant)*waterPhotoMix*photographWeight(cellUv);
          water=mix(water,photograph,blend);
        }
        #endif
        water*=waterNightTint();
        gl_FragColor=vec4(water,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`});
  material.defaultAttributeValues.flowCurrent=[0,0];
  updateWaterMaterial(material,cell,performance.now()/1000);
  return material;
}

export function setWaterLighting(uniforms,lighting){
  const sky=lighting||DAYLIGHT;
  uniforms.sunDirection.value.copy(sky.sun);
  uniforms.horizonColor.value.copy(sky.horizon);
  uniforms.zenithColor.value.copy(sky.zenith);
  uniforms.nightWater.value=sky.night??0;
}

export function updateWaterMaterial(material,cell,time,lighting){
  const uniforms=material.uniforms;
  if(material.userData.waterLighting!==lighting){
    setWaterLighting(uniforms,lighting);
    material.userData.waterLighting=lighting;
  }
  const map=cell.photoMaterial?.map??null;
  if(uniforms.waterPhoto.value!==map){
    uniforms.waterPhoto.value=map;
    if(map){
      uniforms.waterPhotoUv.value.set(map.repeat.x,map.repeat.y,map.offset.x,map.offset.y);
      material.userData.waterPhotoArrival=time;
    }
  }
  if(uniforms.waterBedCover){
    const cover=cell.groundMaterial?.[groundCover]?.texture??null;
    if(uniforms.waterBedCover.value!==cover){
      uniforms.waterBedCover.value=cover;
      uniforms.waterBedCoverSide.value=cover?cover.image.width-2:0;
    }
  }
  uniforms.waterTime.value=time;
  uniforms.waterPhotoMix.value=map?THREE.MathUtils.clamp((time-material.userData.waterPhotoArrival)/.32,0,1):0;
}

export function waterGeometry(packet){
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(packet.positions,3));
  geometry.setAttribute('normal',new THREE.BufferAttribute(packet.normals,3));
  geometry.setAttribute('uv',new THREE.BufferAttribute(packet.uvs,2));
  geometry.setAttribute('shoreInfluence',new THREE.BufferAttribute(packet.shoreInfluence,1,true));
  geometry.setAttribute('flowAxis',new THREE.BufferAttribute(packet.flowAxis,2,true));
  if(packet.flowCurrent)geometry.setAttribute('flowCurrent',new THREE.BufferAttribute(packet.flowCurrent,2,true));
  geometry.setIndex(new THREE.BufferAttribute(packet.indices,1));
  geometry.computeBoundingBox();geometry.computeBoundingSphere();
  return geometry;
}

/** The cell root is hidden until terrain, water and physics have been prepared. */
export class WaterSurfaceView {
  constructor(view){this.view=view;}
  stage(cell,packet){
    if(!packet.triangleCount)return null;
    const geometry=waterGeometry(packet),material=waterMaterial(cell,null,this.view);
    try {
      const mesh=new THREE.Mesh(geometry,material);mesh.name='water-surface-preview';mesh.visible=false;mesh.renderOrder=3;cell.root.add(mesh);
      for(const resource of [geometry,material]){this.view.own(resource);cell.resources.add(resource);}
      return {cell,packet,mesh,geometry,material,disposed:false};
    }catch(e){geometry.dispose();material.dispose();throw e;}
  }
  compile(h){return h?this.view.renderer.compileAsync(h.mesh,this.view.camera,this.view.scene):Promise.resolve();}
  warm(h){if(h)this.view.warmMesh(h.mesh);}
  commit(h){if(!h)return;if(h.disposed||this.view.findCell(h.cell.packet.id)!==h.cell)throw new Error('HYDRO_STALE_RENDER_CELL');this.remove(h.cell.waterSurface);h.cell.waterSurface=h;h.mesh.visible=true;}
  remove(h){if(!h||h.disposed)return;h.disposed=true;h.mesh.removeFromParent();for(const resource of [h.geometry,h.material]){if(h.cell.resources.has(resource)&&this.view.resources.has(resource))resource.dispose();h.cell.resources.delete(resource);this.view.resources.delete(resource);}if(h.cell.waterSurface===h)h.cell.waterSurface=null;}
}
