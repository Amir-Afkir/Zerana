import * as THREE from 'three';
import { DAMAGE_SLOT_STRIDE } from './window-condition.mjs';

export const HOUSE_GLASS = 17;
export const HOUSE_WINDOW_SLOT = 5;

/** Stable light selection per window. Save and tile reloads preserve the pattern. */
export function houseWindowLight(seed, edge, station, sill){
  let state=(seed^Math.imul(edge+1,0x45d9f3b)^Math.imul(Math.round(station*10),0x27d4eb2d)^
    Math.imul(Math.round(sill*10),0x165667b1))>>>0;
  state=Math.imul(state^(state>>>16),0x7feb352d)>>>0;
  return ((state^(state>>>15))>>>0)/4294967295;
}

export const houseWindowNight = /* glsl */`
  float occupancy=vBuildingWindowBand.x;
  float lamp=smoothstep(.35,.8,districtSkyNight)*smoothstep(.72,.93,occupancy)
    *(1.-step(${DAMAGE_SLOT_STRIDE*3}.,damage));
  vec3 lit=mix(vec3(.43,.24,.14),vec3(.69,.46,.24),smoothstep(.77,1.,occupancy));
  room=room*mix(1.,.095,districtSkyNight)+lit*lamp;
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
