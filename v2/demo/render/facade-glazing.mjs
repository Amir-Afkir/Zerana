import * as THREE from 'three';
import { DAMAGE_SLOT_STRIDE } from './window-condition.mjs';
import { districtReflectionShader } from './district-field.mjs';

export const HOUSE_GLASS = 17;
export const HOUSE_WINDOW_SLOT = 5;

// The static glass and the moving door share the same eye ray and street.
// The field contains silhouettes, so keep them soft, especially at roof level.
export const paneReflectionFunctions = /* glsl */`
  ${districtReflectionShader}
  vec3 paneReflection(vec3 light, vec3 toEye, vec3 n, vec2 uv, float glazing, vec2 coating) {
    float distanceToPane=length(toEye);
    vec3 eye=toEye/max(distanceToPane,.001);
    mat3 toWorld=transpose(mat3(viewMatrix));
    vec3 ray=toWorld*reflect(-eye,n);
    float facing=clamp(dot(eye,n),0.,1.);
    float nearPane=1.-smoothstep(19.,39.,distanceToPane);
    // Start outside the reveal. At grazing angles a ray can re-enter its own wall.
    vec3 origin=cameraPosition-toWorld*toEye;
    vec3 paving=vec3(.105,.103,.096)*mix(vec3(1.),vec3(.09,.13,.20),districtSkyNight);
    vec3 reflection=mix(paving,sampleStreetSky(ray),smoothstep(-.11,.085,ray.y));
    float reach=nearPane*smoothstep(.04,.23,facing)*.86;
    reflection=reflectedStreet(origin,ray,toWorld*n,reach,reflection);
    float fresnel=pow(1.-facing,4.);
    vec2 inset=min(uv,1.-uv);
    float seal=nearPane*(1.-smoothstep(.0,.054,min(inset.x,inset.y)));
    return mix(light,reflection*vec3(.91,.97,.99),glazing*(coating.x+coating.y*fresnel))*(1.-.24*seal*glazing);
  }
`;

/** Stable light selection per window. Save and tile reloads preserve the pattern. */
export function houseWindowLight(seed, edge, station, sill){
  let state=(seed^Math.imul(edge+1,0x45d9f3b)^Math.imul(Math.round(station*10),0x27d4eb2d)^
    Math.imul(Math.round(sill*10),0x165667b1))>>>0;
  state=Math.imul(state^(state>>>16),0x7feb352d)>>>0;
  return ((state^(state>>>15))>>>0)/4294967295;
}

export const houseWindowNight = /* glsl */`
  float occupancy=vBuildingWindowBand.x;
  float lamp=districtGrid[buildingCircuit]*smoothstep(.35,.8,districtSkyNight)*smoothstep(.72,.93,occupancy)
    *(1.-step(${DAMAGE_SLOT_STRIDE*3}.,damage));
  vec3 lit=mix(vec3(.43,.24,.14),vec3(.69,.46,.24),smoothstep(.77,1.,occupancy));
  room=room*mix(1.,.095,districtSkyNight)+lit*lamp*lampMask;
  outgoingLight+=lit*lamp*curtain*.22;
`;

const curtainWidth = /* glsl */`
  vec2 houseCurtainWidth(float slot) {
    if(slot>7.5) return vec2(0.,.24);
    if(slot>6.5) return vec2(.29,.12);
    if(slot>5.5) return vec2(.17,.18);
    return vec2(0.);
  }
`;

export const houseWindowFunctions = /* glsl */`
  ${curtainWidth}

  // Trace the view from the glass into a small, unlit room. The hit on a wall,
  // floor or ceiling moves with the player's viewpoint without a room mesh.
  vec3 houseRoomColor(vec2 aperture, vec3 eye, vec3 surfaceNormal, float slot) {
    mat3 toWorld=transpose(mat3(viewMatrix));
    vec3 worldNormal=toWorld*surfaceNormal;
    vec3 intoRoom=toWorld*(-eye);
    vec3 across=normalize(cross(worldNormal,vec3(0.,1.,0.)));
    vec3 ray=vec3(dot(intoRoom,across),intoRoom.y,max(.10,-dot(intoRoom,worldNormal)));
    vec2 direction=step(vec2(0.),ray.xy);
    vec2 side=mix(vec2(-.34,-.66),vec2(1.34,1.27),direction);
    vec2 reach=(side-aperture)/((2.*direction-1.)*max(abs(ray.xy),vec2(.001)));
    float back=(1.61+.13*(slot-5.))/ray.z;
    float travel=min(back,min(abs(reach.x),abs(reach.y)));
    vec2 hit=aperture+travel*ray.xy;
    vec3 wall=mix(vec3(.092,.083,.073),vec3(.155,.135,.106),step(back,travel+.001));
    bool floorHit=abs(reach.y)<min(back,abs(reach.x))&&ray.y<0.;
    float bottom=1.-smoothstep(-.54,-.22,hit.y);
    float skirting=(1.-smoothstep(.02,.07,abs(hit.y+.49)))*float(!floorHit);
    float cabinet=smoothstep(.03,.07,hit.x)*(1.-smoothstep(.41,.46,hit.x))
      *(1.-smoothstep(.26,.31,hit.y))*step(back,travel+.001);
    vec3 color=mix(wall,vec3(.095,.060,.038),bottom);
    color*=1.-.33*skirting-.47*cabinet;
    return color*(.85+.15*smoothstep(-.55,1.,hit.y));
  }
`;

export const houseWindowSurface = /* glsl */`
  bool houseWindow=finish==${HOUSE_GLASS}.;
  float curtain=0.;
  if(houseWindow){
    vec2 sides=houseCurtainWidth(facadeSlot);
    float distanceToCloth=max(sides.x-vBuildingGrid.x,vBuildingGrid.x-(1.-sides.y));
    float pixel=clamp(fwidth(vBuildingGrid.x),.002,.08);
    curtain=float(sides.x+sides.y>0.)*smoothstep(-pixel,pixel,distanceToCloth);
    // The daylight view is the real street. Curtains retain their cloth from both sides.
    if(!gl_FrontFacing&&curtain<.5)discard;
    float folds=.78+.22*cos(vBuildingGrid.x*112.+.32*cos(vBuildingGrid.y*7.));
    folds=mix(1.,folds,1.-smoothstep(.008,.04,pixel));
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.43,.39,.33)*folds,curtain);
  }
`;

/** Use the same clear panes for the directional shadow. No transparent draw is required. */
export function houseWindowShadow() {
  const material=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
  material.onBeforeCompile=shader=>{
    shader.vertexShader=`attribute float buildingFinish; attribute vec3 buildingGrid;
      varying vec3 vHouseShadow;
      ${shader.vertexShader}`.replace('#include <begin_vertex>',`#include <begin_vertex>
      vHouseShadow=vec3(buildingGrid.xz/256.,buildingFinish);`);
    shader.fragmentShader=`varying vec3 vHouseShadow;
      ${curtainWidth}
      ${shader.fragmentShader}`.replace('#include <alphatest_fragment>',`#include <alphatest_fragment>
      if(vHouseShadow.z==${HOUSE_GLASS}.){
        float slot=floor(-vHouseShadow.y*256.+.5)/256.;
        vec2 sides=houseCurtainWidth(floor(mod(slot,${DAMAGE_SLOT_STRIDE}.)));
        if(vHouseShadow.x>sides.x&&vHouseShadow.x<1.-sides.y)discard;
      }`);
  };
  return material;
}

// Fictional room in window coordinates. One ray per covered pixel and no
// texture fetch. The horizontal axis follows the increasing station of the
// wall, including the return of a corner. The two leaves share one origin.
export const apartmentRoomFunctions = /* glsl */`
  float roomPanel(vec2 pt, vec2 halfSpan, float aa){
    vec2 d=abs(pt)-halfSpan;
    return 1.-smoothstep(-aa,aa,max(d.x,d.y));
  }
  vec3 apartmentBehindGlass(vec2 uv,vec3 eye,vec3 n,float seed,float aa,float depthRatio,out float lampMask){
    vec3 up=viewMatrix[1].xyz;
    vec2 ray=-vec2(dot(eye,cross(n,up)),dot(eye,up))/max(.12,dot(eye,n));
    ray.x*=depthRatio;
    vec2 farSide=mix(vec2(-.49,-.58),vec2(1.49,1.39),step(vec2(0.),ray));
    vec2 travel=abs(farSide-uv)/max(abs(ray),vec2(.0001));
    float depth=1.38+.72*fract(17.23*seed);
    float t=min(depth,min(travel.x,travel.y));
    vec2 hit=uv+t*ray;
    bool endWall=t==depth;
    bool horizontal=!endWall&&travel.y<travel.x;
    float style=fract(5.69*seed);
    float bulb=0.;
    vec3 plaster=mix(vec3(.168,.144,.123),vec3(.11,.155,.158),step(.51,style));
    vec3 light=plaster*(.82+.18*smoothstep(-.4,.94,hit.y));
    float blur=clamp(aa*(1.+length(ray)),.007,.065);
    if(horizontal){
      if(ray.y<0.) light=vec3(.064,.046,.033);
      else {
        // Overhead beams and a shadow at the junction with the walls.
        light=plaster*(.83+.24*min(1.,t));
        light*=.65+.35*smoothstep(0.,.20,min(depth-t,.99-abs(hit.x-.5)));
        light*=1.-.33*roomPanel(vec2(t-.55,0.),vec2(.044,1.),blur);
      }
    }else{
      vec2 wall=vec2(endWall?hit.x:t/depth*1.98-.49,hit.y);
      if(seed>.5)wall.x=1.-wall.x;
      light*=.62+.38*smoothstep(0.,.22,min(.99-abs(wall.x-.5),1.39-wall.y));
      light*=1.-.55*roomPanel(wall-vec2(.5,-.51),vec2(1.,.04),blur);
      if(endWall){
        float door=roomPanel(wall-vec2(1.07,.08),vec2(.248,.695),blur);
        float jamb=roomPanel(wall-vec2(1.07,.08),vec2(.283,.738),blur);
        light=mix(light,vec3(.24,.207,.168),jamb);
        light=mix(light,vec3(.030,.032,.029),door);
      }
      vec2 printAt=wall-vec2(.22,.62);
      float rim=roomPanel(printAt,vec2(.307,.231),blur);
      float paper=roomPanel(printAt,vec2(.274,.196),blur);
      light=mix(light,vec3(.046,.032,.022),rim);
      light=mix(light,mix(vec3(.25,.213,.16),vec3(.056,.097,.09),
           smoothstep(-blur,blur,.30*printAt.x-printAt.y)),paper);
    }
    // A pendant sits forward of the wall. It stays attached to the ceiling
    // and disappears behind the side wall on a grazing view.
    if(style>.27&&t>.68){
      vec2 p=uv+.68*ray-vec2(.27+.5*fract(7.23*seed),.84);
      float cord=roomPanel(p-vec2(0.,.30),vec2(.008,.26),blur);
      float shade=roomPanel(p,vec2(.148-.43*p.y,.075),blur);
      light=mix(light,vec3(.024),cord);
      light=mix(light,vec3(.34,.225,.117)*(.94+p.y),shade);
      bulb=shade+.28*max(0.,1.-length(p)*2.3);
    }
    // Foreground fabric sits just inside the frame, ahead of the furniture.
    vec2 cloth=uv+.066*ray;
    float hem=.092+.23*fract(seed*19.)+.017*sin(cloth.y*8.+seed*9.);
    float edge=min(cloth.x,1.-cloth.x);
    float folds=cos(91.*cloth.x+.56*sin(cloth.y*4.6));
    float drape=(1.-smoothstep(hem-aa,hem+aa,edge))*step(.20,seed);
    vec3 fabric=mix(vec3(.34,.307,.245),vec3(.124,.181,.18),step(.63,style));
    float pleat=.82+.18*folds*(1.-smoothstep(.007,.036,aa));
    // Preserve the print, jambs and folds under power. The lamp contributes
    // through the existing circuit, so blackouts and daytime still work.
    lampMask=mix(clamp(.08+4.4*light.g+.59*bulb,.08,1.35),.52*pleat,drape);
    return mix(light,fabric*pleat,drape);
  }
`;
