const repairs = [
  [.17,.23,.112,.045,-.20], [.52,.43,.075,.047,.15],
  [.88,.65,.116,.033,.08], [.39,.87,.039,.037,.39],
].map(([u,v,width,depth,angle])=>({u,v,width,depth,c:Math.cos(angle),s:Math.sin(angle)}));

/** Signed repair edges in the spare alpha channel of the shared detail map. */
export function roadRepair(u,v,cover,aggregate) {
  let mask=0;
  for (const patch of repairs) {
    const dx=u-patch.u, dy=v-patch.v;
    const x=dx-Math.round(dx), y=dy-Math.round(dy);
    const across=Math.abs(patch.c*x+patch.s*y)-patch.width;
    const along=Math.abs(-patch.s*x+patch.c*y)-patch.depth;
    const edge=Math.max(across,along)+.005*(cover-.5)+.004*(aggregate-.5);
    mask=Math.max(mask,Math.min(1,.5-edge*92));
  }
  return Math.round(255*mask);
}

export const roadWear = /* glsl */`
  float extent = 1.-smoothstep(24.,78.,distanceMeters);
  vec2 macroUv = projected/128.;
  vec2 macroDx=dFdx(macroUv), macroDy=dFdy(macroUv);
  float gutter = 0., wheelTrack = 0.;
  float pooling = 0., damp = 0., moisture = 0.;
  float acrossDerivative=fwidth(vZeranaRoad.y);
  if(asphalt)diffuseColor.rgb*=mix(vec3(1.),vec3(1.21,1.28,1.36),1.-smoothstep(45.,115.,distanceMeters));
  if(asphalt && extent>0.){
    vec2 region=textureGrad(zeranaDetailMap,macroUv,macroDx,macroDy).rb;
    moisture=smoothstep(.29,.72,region.y);
    // Across is normalized by the mapped road width. Nodes and zebra panels
    // have no carriageway axis suitable for gutters.
    float axis = float(mode<3.5 || mode>4.5) * smoothstep(.000002,.00003,acrossDerivative);
    gutter=axis*smoothstep(.70,.98,across);
    wheelTrack=axis*(1.-smoothstep(.064,.207,min(abs(across-.32),abs(across-.69))));
    float sediment=gutter*(.32+.68*smoothstep(.26,.65,zeranaDetail.r));
    vec3 asphaltTint=mix(vec3(.81,.85,.86),vec3(1.34,1.31,1.26),smoothstep(.22,.74,region.x));
    float resurfaced=.26+.74*smoothstep(.29,.63,region.y);
    float repair=smoothstep(.29,.81,zeranaDetail.a)*resurfaced;
    float oldSeam=(smoothstep(.12,.42,zeranaDetail.a)-smoothstep(.48,.79,zeranaDetail.a))*resurfaced;
    asphaltTint*=1.14-.10*wheelTrack-.24*repair-.19*oldSeam+.20*(zeranaDetail.g-.5);
    asphaltTint=mix(asphaltTint,vec3(1.31,1.15,.88),sediment*.55);
    diffuseColor.rgb*=mix(vec3(1.),asphaltTint,extent);
  }
  // Litter follows the ground itself. Cell-local metric UVs are projected
  // by the road shader and do not depend on camera position.
  if((asphalt||concrete)&&vZeranaRoadUp>.87&&distanceMeters<28.){
    float vergeMask=concrete?.36:gutter;
    float patchiness=smoothstep(.39,.66,zeranaDetail.b+.1*zeranaDetail.r);
    float pile=vergeMask*patchiness*(1.-smoothstep(13.,28.,distanceMeters));
    vec2 p=projected*3.1;
    vec2 tile=floor(p);
    vec3 hash=fract(tile.xyx*vec3(.1031,.11369,.13787));
    hash+=dot(hash,hash.yzx+19.19);
    vec3 h=fract((hash.xxy+hash.yzz)*hash.zyx);
    vec2 local=fract(p)-.5-(h.xy-.5)*.51;
    float angle=h.z*6.28;
    vec2 leaf=mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*local;
    float shape=abs(leaf.x)*.55+abs(leaf.y)+.07*leaf.x;
    float aa=clamp(length(macroDx+macroDy)*270.,.009,.12);
    float mask=(1.-smoothstep(.064,.074+aa,shape))*smoothstep(.25,.57,h.x);
    vec3 tint=mix(vec3(.043,.029,.012),vec3(.30,.149,.036),h.y);
    diffuseColor.rgb=mix(diffuseColor.rgb,tint,min(1.,pile*mask*2.7));
    diffuseColor.rgb*=1.-.19*pile;
  }
`;

export const roadWetness = /* glsl */`
  if(districtWeather.x>0.||districtWeather.y>0.){
    float waterEdge=zeranaDetail.b+(zeranaDetail.r-.5)*.24+(zeranaDetail.g-.5)*.064;
    waterEdge+=gutter*(.072+.17*moisture)-wheelTrack*.047;
    float edgeAA=clamp(fwidth(waterEdge)+.029,.044,.11);
    if(asphalt && districtSkyEnabled>.5 && distanceMeters<64.){
      float slope=smoothstep(.974,.9994,vZeranaRoadUp);
      float roadWetness=districtWeather.x;
      float wet=1.-smoothstep(27.,64.,distanceMeters);
      waterEdge+=.083*roadWetness+.047*(zeranaDetail.g-.5);
      float film=wet*smoothstep(.39,.73,waterEdge)*(.40+.60*moisture);
      pooling=wet*slope*smoothstep(.648,.648+edgeAA,waterEdge)*(.43+.57*moisture);
      float activation=clamp(roadWetness*4.+districtWeather.y,0.,1.);
      pooling*=activation*.62;
      damp=max(max(film*activation,pooling),roadWetness*wet*.82);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.54,.62,.67),damp*.59);
    }
    if(concrete&&vZeranaRoadUp>.85){
      damp=districtWeather.x*(.52+.25*zeranaDetail.r);
      diffuseColor.rgb*=1.-damp*.38;
    }
    if(districtWeather.y>.001&&vZeranaRoadUp>.65){
      float dusting=smoothstep(.15,.64,waterEdge+.21*districtWeather.y-.25*wheelTrack);
      diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.65,.71,.76),dusting*districtWeather.y*.86);
      damp*=1.-districtWeather.y;
      pooling*=1.-districtWeather.y;
    }
  }
`;
