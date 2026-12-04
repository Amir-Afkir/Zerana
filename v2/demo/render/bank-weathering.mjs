export const bankWeathering = /* glsl */`
  float zeranaQuayRunoff(float station,float waterline) {
    return .49+.26*sin(station*1.73+.62*sin(station*.39)+waterline*.7)
      +.15*sin(station*4.85+.28*sin(waterline*2.7));
  }

  vec2 zeranaBankWeathering(float waterline,float runoff) {
    float film=1.-smoothstep(.01+runoff*.07,.30+runoff*.22,waterline);
    float growth=smoothstep(.32,.74,runoff)*(1.-smoothstep(.24,.89,waterline))*smoothstep(-.29,-.035,waterline);
    return vec2(film,growth);
  }

  vec3 zeranaBankTint(vec2 weathering) {
    vec3 damp=mix(vec3(1.),vec3(.58,.69,.59),weathering.x);
    return damp*mix(vec3(1.),vec3(.59,.78,.42),weathering.y*.62);
  }
`;
