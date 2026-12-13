// Plain panels reuse the window-band attribute for the horizontal distance to
// a runoff source and the fraction of the wet zone below an opening.
export const RUNOFF_RANGE=256;
export const RUNOFF_DROP_SCALE=1024;
export const RUNOFF_DRAIN=65535;

// Heights below are in metres. Only the near-field normal changes, so a
// streamed wall keeps its silhouette, UVs and collision geometry.
export const facadeRelief = /* glsl */`
  vec2 reliefGradient=vec2(dFdx(faceHeight),dFdy(faceHeight));
  float reliefFade=(1.-smoothstep(10.,35.,viewDistance))*solidCoverage;
  if(reliefFade>.001 && dot(reliefGradient,reliefGradient)>0.){
    vec3 alongX=cross(qy,nonPerturbedNormal), alongY=cross(nonPerturbedNormal,qx);
    float area=dot(qx,alongX);
    vec3 slope=(alongX*reliefGradient.x+alongY*reliefGradient.y)/max(area,1e-9);
    // Keep silhouettes and pixels crossing a new material free of spikes.
    slope*=inversesqrt(max(1.,dot(slope,slope)*15.));
    normal=normalize(normal-slope*reliefFade);
  }
`;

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
    // Slow vertical variation follows masonry coordinates, so the marks
    // survive LOD, camera travel and origin changes. Keep openings clear.
    float fallow=smoothstep(.43,.64,wallExposure.r*.72+wallExposure.b*.28);
    float tendril=1.-smoothstep(.04,.31,abs(wallExposure.g-.46));
    float root=(1.-smoothstep(.06,1.3+2.55*fallow,aboveGround))*fallow;
    float ivy=root*smoothstep(.36,.73,wallExposure.g+.17*tendril);
    if(ivy>.025&&viewDistance<32.){
      vec2 leaves=texture2D(zeranaBuildingGrain,meters*vec2(1.7,1.45)).gr;
      float cluster=smoothstep(.29,.64,leaves.x+.26*leaves.y);
      vec3 leaf=mix(vec3(.021,.034,.013),vec3(.132,.157,.041),leaves.y);
      diffuseColor.rgb=mix(diffuseColor.rgb,leaf,ivy*cluster*closeDetail*(1.-smoothstep(18.,32.,viewDistance)));
    }
    float wet=max(splash,runoff);
    float algae=smoothstep(.50,.77,wallExposure.r+.17*wallExposure.b)*wet;
    facadeDamp=closeDetail*wet;
    diffuseColor.rgb*=mix(vec3(1.),vec3(.69,.65,.59),facadeDamp*.9);
    diffuseColor.rgb*=mix(vec3(1.),vec3(.72,.86,.54),algae*closeDetail*.55);
    if(finish==1.||limeRender){
      // Splash and runoff soften plaster in patches and expose its dull substrate.
      float mottling=.56*wallExposure.r+.44*wallExposure.g;
      float outline=smoothstep(.67,.75,mottling+.28*wet)*smoothstep(.27,.58,wet);
      plasterLoss=outline*closeDetail;
      diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.68,.62,.56)+vec3(.018),plasterLoss*.84);
    }
  }
`;
