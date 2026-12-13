import { districtFieldShader, districtReflectionShader, LIGHTS } from './district-field.mjs';

// Common to both road ribbons and the terrain underneath. Work in metres
// in the current floating origin, independent of the tile and its UVs.
export const groundLightingFunctions = wet => /* glsl */`
  ${wet ? districtReflectionShader : districtFieldShader}
  uniform vec4 zeranaCarFrame;
  uniform vec3 zeranaCarSize;

  float carContact(vec3 p) {
    vec2 delta=p.xz-zeranaCarFrame.xy;
    vec2 forward=zeranaCarFrame.zw;
    vec2 local=abs(vec2(dot(delta,forward.yx*vec2(1.,-1.)),dot(delta,forward)));
    vec2 edge=max(local-zeranaCarSize.yz*vec2(.65,.75),0.);
    return (1.-smoothstep(.0,.91,length(edge)))*(1.-smoothstep(.48,1.35,abs(p.y-zeranaCarSize.x)));
  }

  vec3 streetPools(vec3 p, vec3 tint, vec3 ray, float polish) {
    vec3 contribution=vec3(0.);
    for(int i=0;i<${LIGHTS};i++){
      if(i>=zeranaLampCount)break;
      vec3 delta=zeranaLamps[i]-p;
      float r2=dot(delta.xz,delta.xz);
      if(delta.y<.2 || delta.y>6. || r2>225.)continue;
      vec2 midway=(p.xz+.5*delta.xz-zeranaFieldFrame.xy)*zeranaFieldFrame.w+.5;
      float roof=textureLod(zeranaDistrictField,midway,0.).g;
      if(roof>0. && (roof-.25)*64.+zeranaFieldFrame.z>p.y+.5*delta.y)continue;
      float pool=max(0.,1.-r2/31.);
      float aligned=max(0.,dot(normalize(delta),ray));
      float streak=smoothstep(.954,1.,aligned)*(1.-smoothstep(15.,225.,r2));
      contribution+=zeranaLampPower[i]*vec3(1.,.616,.295)*(1.37*tint*pool*pool+polish*streak*streak);
    }
    return contribution*smoothstep(.12,.75,districtSkyNight);
  }
`;

export const groundLighting = (wet, hardSurface) => /* glsl */`
  if(zeranaFieldFrame.w>0. && distanceMeters<48. && plane.y>.57) {
    vec3 p=cameraPosition-vViewPosition*mat3(viewMatrix);
    vec2 local=(p.xz-zeranaFieldFrame.xy)*zeranaFieldFrame.w;
    float coverage=1.-smoothstep(.385,.5,max(abs(local.x),abs(local.y)));
    coverage*=smoothstep(.57,.91,plane.y)*(1.-smoothstep(36.,48.,distanceMeters));
    vec4 field=textureLod(zeranaDistrictField,local+.5,0.);
    float contact=field.r*.70+field.a*.16;
    if(zeranaCarSize.z>0.) contact=max(contact,.76*carContact(p));
    float materialGloss=${hardSurface};
    vec3 eye=normalize(vViewPosition);
    vec3 smoothN=normalize(mix(nonPerturbedNormal,normal,.22));
    vec3 ray=inverseTransformDirection(reflect(-eye,smoothN),viewMatrix);
    float grazing=pow(1.-clamp(dot(smoothN,eye),0.,1.),4.);
    // The dry coat is very rough. Only the wet film resolves an image.
    float coat=materialGloss*(.004+.028*grazing)*(1.-roughnessFactor*.54);
    outgoingLight+=mix(districtSkyHorizon,districtSkyZenith,clamp(ray.y,0.,1.))*coat*coverage*(1.-.85*districtSkyNight);
    float polish=.023*materialGloss;
    ${wet ? `
      if(pooling>.03 || damp>.15) {
        vec3 reflected=reflectedStreet(p,ray,vec3(0.,1.,0.),coverage,sampleStreetSky(ray));
        float sheen=pooling*(.095+.55*grazing)+damp*(.018+.065*grazing);
        outgoingLight=mix(outgoingLight,reflected,coverage*sheen*(1.-.38*districtSkyNight));
        polish+=.245*pooling+.079*damp;
      }
    ` : ''}
    if(districtSkyNight>.12 && zeranaLampCount>0)
      outgoingLight+=streetPools(p,diffuseColor.rgb,ray,polish)*coverage;
    outgoingLight*=1.-coverage*contact;
  }
`;
