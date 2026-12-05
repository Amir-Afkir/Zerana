// Plain panels reuse the window-band attribute for the horizontal distance to
// a runoff source and the fraction of the wet zone below an opening.
export const RUNOFF_RANGE=256;
export const RUNOFF_DROP_SCALE=1024;
export const RUNOFF_DRAIN=65535;

export const facadeWeathering=/* glsl */`
  float facadeDamp=0., plasterLoss=0.;
  vec3 wallExposure=vec3(0.);
  if(!interiorWall && masonryBase>0. && gl_FrontFacing && vBuildingGroundHeights.x<99. && closeDetail>.001){
    float aboveGround=max(0.,vBuildingGroundHeights.x);
    wallExposure=texture2D(zeranaBuildingGrain,meters*vec2(.34,.085)).rgb;
    float dampLine=.29+.58*wallExposure.b+.21*smoothstep(.43,.64,wallExposure.r);
    float splash=(1.-smoothstep(.07,dampLine,aboveGround))*(.42+.58*wallExposure.b);
    float runoff=0.;
    if(vBuildingGrid.z==0.&&vBuildingWindowBand.y>0.){
      float distance=(2.*vBuildingWindowBand.x-1.)*${RUNOFF_RANGE}.;
      float aa=clamp(pixelWidth.x,.006,.048);
      if(vBuildingWindowBand.y>.99999){
        float streak=1.-smoothstep(.028,.14+aa,abs(distance-.021*(wallExposure.b-.5)));
        float splashBack=(1.-smoothstep(.07,.28,abs(distance)))*(1.-smoothstep(.09,.48,aboveGround));
        runoff=max(streak*(.25+.48*wallExposure.r),splashBack*.82);
      }else{
        float drop=(vBuildingWindowBand.y*65535.-1.)/${RUNOFF_DROP_SCALE}.;
        float streak=1.-smoothstep(.018,.087+aa,abs(distance-(wallExposure.r-.5)*.043));
        float taper=1.-smoothstep(.11,.45+.44*wallExposure.b,drop);
        runoff=streak*taper*(.48+.52*wallExposure.g);
      }
    }
    float wet=max(splash,runoff);
    float algae=smoothstep(.50,.77,wallExposure.r+.17*wallExposure.b)*wet;
    facadeDamp=closeDetail*wet;
    diffuseColor.rgb*=mix(vec3(1.),vec3(.69,.65,.59),facadeDamp*.9);
    diffuseColor.rgb*=mix(vec3(1.),vec3(.72,.86,.54),algae*closeDetail*.55);
    if(finish==1.){
      // Splash and runoff soften plaster in patches and expose its dull substrate.
      float mottling=.56*wallExposure.r+.44*wallExposure.g;
      float outline=smoothstep(.67,.75,mottling+.28*wet)*smoothstep(.27,.58,wet);
      plasterLoss=outline*closeDetail;
      diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.68,.62,.56)+vec3(.018),plasterLoss*.84);
    }
  }
`;
