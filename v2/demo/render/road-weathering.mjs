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
  vec3 worldRegion = (vZeranaPosition+zeranaRoadOffset)/128.;
  vec2 macroUv = weights.x > max(weights.y,weights.z) ? worldRegion.yz
    : weights.y > weights.z ? worldRegion.xz : worldRegion.xy;
  vec2 macroDx=dFdx(macroUv), macroDy=dFdy(macroUv);
  float gutter = 0., wheelTrack = 0.;
  float pooling = 0., damp = 0., moisture = 0.;
  float acrossDerivative=fwidth(vZeranaRoad.y);
  if(asphalt)diffuseColor.rgb*=mix(vec3(1.),vec3(1.54,1.34,1.17),1.-smoothstep(45.,115.,distanceMeters));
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
    asphaltTint*=1.17-.16*wheelTrack-.43*repair-.35*oldSeam+.30*(zeranaDetail.g-.5);
    asphaltTint=mix(asphaltTint,vec3(1.31,1.15,.88),sediment*.55);
    diffuseColor.rgb*=mix(vec3(1.),asphaltTint,extent);
  }
`;

export const roadWetness = /* glsl */`
  float waterEdge=zeranaDetail.b+(zeranaDetail.r-.5)*.24+(zeranaDetail.g-.5)*.064;
  waterEdge+=gutter*(.072+.17*moisture)-wheelTrack*.047;
  float edgeAA=clamp(fwidth(waterEdge),.015,.09);
  if(asphalt && districtSkyEnabled>.5 && distanceMeters<64.){
    float slope=smoothstep(.974,.9994,vZeranaRoadUp);
    float wet=1.-smoothstep(27.,64.,distanceMeters);
    float film=wet*smoothstep(.39,.73,waterEdge)*(.40+.60*moisture);
    pooling=wet*slope*smoothstep(.664,.664+edgeAA,waterEdge)*(.43+.57*moisture);
    damp=max(film,pooling);
    diffuseColor.rgb*=mix(vec3(1.),vec3(.54,.62,.67),damp*.59);
  }
`;
