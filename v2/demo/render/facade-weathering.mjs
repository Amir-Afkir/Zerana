/* Damp follows the terrain at the foot of the wall. Narrow variations rising
 * out of that band and shallow vertical runs give a scanned wall irregular
 * colour without introducing a second scanned texture or a decal pass. */
export const facadeWeathering=/* glsl */`
  float facadeDamp=0.;
  if(!interiorWall && masonryBase>0. && gl_FrontFacing && vBuildingGroundHeights.x<99. && closeDetail>.001){
    float aboveGround=max(0.,vBuildingGroundHeights.x);
    vec3 exposure=texture2D(zeranaBuildingGrain,meters*vec2(.34,.085)).rgb;
    float dampLine=.29+.58*exposure.b+.21*smoothstep(.43,.64,exposure.r);
    float splash=(1.-smoothstep(.07,dampLine,aboveGround))*(.42+.58*exposure.b);
    float algae=smoothstep(.43,.72,exposure.r+.17*exposure.b)*splash;
    float streak=smoothstep(.50,.75,exposure.r)*(.26+.74*exposure.b);
    facadeDamp=closeDetail*splash;
    diffuseColor.rgb*=mix(vec3(1.),vec3(.69,.65,.59),facadeDamp*.87);
    diffuseColor.rgb*=mix(vec3(1.),vec3(.72,.86,.54),algae*closeDetail*.56);
    diffuseColor.rgb*=1.-streak*closeDetail*.19;
  }
`;
