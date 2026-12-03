import * as THREE from 'three';
import { DAYLIGHT } from './district-atmosphere.mjs';
import { skySampling } from './day-sky.mjs';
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
    vec3 reflectedWater(vec3 n,vec3 eye,float fresnel,float bank,float flow,vec4 localReflection){
      vec3 reflection=(vec4(reflect(-eye,n),0.)*viewMatrix).xyz;
      vec3 reflectedSky=mix(horizonColor,zenithColor,pow(clamp(reflection.y,0.,1.),.53));
      ${sky?'if(districtSkyEnabled>.5)reflectedSky=sampleStreetSky(reflection);':''}
      reflectedSky=mix(reflectedSky,localReflection.rgb,localReflection.a);
      float glint=max(dot(reflection,sunDirection),0.);
      vec3 specular=mix(vec3(1.,.87,.65),vec3(.39,.55,.80),nightWater)*(.045*pow(glint,24.)+.30*pow(glint,220.));
      vec3 deep=mix(vec3(.022,.048,.041),vec3(.032,.050,.043),flow);
      vec3 shallows=mix(vec3(.065,.092,.053),vec3(.113,.097,.063),flow);
      return mix(mix(deep,shallows,.73*bank),reflectedSky*.73,.92*fresnel)+specular;
    }
    vec3 reflectedWater(vec3 n,vec3 eye,float fresnel,float bank,float flow){
      return reflectedWater(n,eye,fresnel,bank,flow,vec4(0.0));
    }
    vec3 waterNightTint(){
      return mix(vec3(1.),vec3(.48,.60,.79),nightWater);
    }`;
}

export function waterMaterial(cell,distantCoverage=null,view){
  const {x,y,level}=cell.packet.id;
  // Water UVs use global level-20 coordinates modulo 256. The terrain texture
  // uses one cell and has its origin in the south-west corner.
  const span=2**(20-level);
  const crossings=cell.packet.waterPhotograph;
  const segments=Array.from({length:12},(_,i)=>new THREE.Vector4(...(crossings?.segments[i]?.slice(0,4)??[0,0,0,0])));
  const widths=Array.from({length:12},(_,i)=>crossings?.segments[i]?.[4]??0);
  const uniforms=THREE.UniformsUtils.merge([THREE.UniformsLib.fog,{
    waterTime:{value:0}, waterPhoto:{value:null}, waterPhotoMix:{value:0},
    waterCellUv:{value:new THREE.Vector3(1/span,-(x*span%256)/span,1+(y*span%256)/span)},
    waterPhotoUv:{value:new THREE.Vector4()},
    photoCrossingCount:{value:crossings?.segments.length??0}, photoCrossings:{value:segments}, photoCrossingWidths:{value:widths},
    photoCellMeters:{value:new THREE.Vector2(...(crossings?.meters??[1,1]))},
  }]);
  if(distantCoverage)uniforms.waterCoverage=distantCoverage;
  const sky=view?.daySky, grain=view?.surfaceDetail;
  const reflections=!distantCoverage&&view?.waterReflections;
  Object.assign(uniforms,waterLightingUniforms(sky));
  if(reflections)Object.assign(uniforms,reflections.uniforms);
  if(grain)uniforms.waterGrain={value:grain};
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
      ${grain?/* glsl */`
      uniform sampler2D waterGrain;
      vec2 riverGrain(vec2 uv,vec2 current,float alongBank){
        vec2 drift=current*mix(.31,.125,alongBank);
        float phase=fract(waterTime/13.);
        // Blend two alternating passes through the repeating noise. Each
        // pass wraps while its weight is zero, even when the flow bends.
        vec2 a=texture2D(waterGrain,uv-drift*phase).rb;
        vec2 b=texture2D(waterGrain,uv-drift*fract(phase+.5)).rb;
        return mix(a,b,smoothstep(0.,1.,abs(2.*phase-1.)))-.5;
      }
      vec2 surfaceWaterGrain(vec2 uv,vec2 current,float bank){
        float weight=smoothstep(.018,.18,length(current));
        if(weight>=1.)return riverGrain(uv,current,bank);
        vec2 wind=texture2D(waterGrain,uv+waterTime*vec2(.010,-.006)).rb-.5;
        if(weight<=0.)return wind;
        return mix(wind,riverGrain(uv,current,bank),weight);
      }`:''}
      #include <fog_pars_fragment>

      vec2 wave(vec2 uv, vec2 cycles, float speed, float strength){
        // Whole cycles per 256-unit UV block keep phase continuous across cells.
        float spatial=dot(uv / 256.0,cycles);
        float phase=6.2831853*fract(spatial-waterTime*speed);
        float resolved=1.0-smoothstep(.09,.30,fwidth(spatial));
        return normalize(cycles)*(strength*resolved*sin(phase));
      }
      vec2 channelWave(vec2 uv,vec2 cycles,float speed,float strength,vec2 axis){
        vec2 unit=normalize(cycles);
        float stretch=dot(axis,vec2(unit.x*unit.x-unit.y*unit.y,2.*unit.x*unit.y));
        // Dampen wave vectors along the channel, so the small crests form long ribbons.
        float bend=1.-.56*stretch;
        return wave(uv,cycles,speed,strength*bend);
      }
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
        float distant=smoothstep(44.0,112.0,length(waterView));
        vec3 normal=n;
        vec3 east=normalize(waterEast-normal*dot(waterEast,normal));
        vec3 south=cross(east,normal);
        vec2 axis=waterFlow*(1.-distant);
        flow=min(1.,length(axis));
        vec2 current=waterCurrent*(1.-distant);
        // Broad winds change the direction and strength of the smaller ripples.
        vec2 wind=wave(waterUv,vec2(211.0,83.0),.037,.13)
            +wave(waterUv,vec2(-109.0,283.0),.047,.10);
        vec2 waveUv=waterUv+wind;
        ${grain?`vec2 surfaceGrain=surfaceWaterGrain(waterUv*.5,current,bank);
          waveUv+=mix(.13,.42,flow)*surfaceGrain;`:''}
        vec2 broad=channelWave(waveUv,vec2(947.,173.),.16,.012,axis)
            +channelWave(waveUv,vec2(-281.,1511.),.26,.014,axis);
        vec2 ripples=broad*mix(1.,.56,flow)
            +channelWave(waveUv,vec2(3713.,3203.),.40,.019,axis)
            +channelWave(waveUv,vec2(7949.,-7877.),.62,.015,axis)
            +channelWave(waveUv,vec2(3029.,5689.),.83,.014*flow,axis);
        float windStrength=.73+1.70*length(wind);
        float shear=bank*(1.-.58*bank)*flow;
        ${grain?`vec2 curl=vec2(-surfaceGrain.y,surfaceGrain.x);
        ripples+=mix(.020,.068,flow)*surfaceGrain+.18*shear*curl;
        windStrength*=mix(1.,.72+.65*smoothstep(-.30,.18,surfaceGrain.x),flow);
        sedimentGrain=smoothstep(-.12,.19,.81*surfaceGrain.x+.43*surfaceGrain.y);
        `:''}
        bankGrain=clamp(.5+8.*(length(ripples)-.035+wind.y*.15),0.,1.);
        ripples*=windStrength*mix(.62,1.45,flow)*mix(1.0,mix(.37,.86,flow),bank)*(1.0-.82*distant);
        n=normalize(normal+east*ripples.x+south*ripples.y);
        #endif
        vec3 eye=normalize(waterView);
        float fresnel=waterFresnel(n,eye);
        vec4 localReflection=vec4(0.0);
        ${reflections?`if(distant<1.0){
          localReflection=waterSceneReflection(vec2(ripples.x,-ripples.y)*mix(.74,1.12,flow),flow);
          localReflection.a*=mix(1.0,.73,flow)*(1.0-distant);
        }`:''}
        vec3 water=reflectedWater(n,eye,fresnel,bank,flow,localReflection);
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
