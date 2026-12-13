import { SCAN, scanUniforms, sampleGroundScan, sampleDistrictScan, sampleScan, scanNormal } from './scanned-materials.mjs';
import * as THREE from 'three';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { frameTransform } from '../../src/geo/floating-origin.ts';
import { LAND_COVER_TEXEL, LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';
import { skySampling } from './day-sky.mjs';
import { groundLighting,groundLightingFunctions } from './street-lighting.mjs';
import { roadRepair,roadWear,roadWetness } from './road-weathering.mjs';
import { sportPaint, sportPaintFunctions } from './sport-paint.mjs';
import { parkingPaint, parkingPaintFunctions } from './parking-paint.mjs';
import { randomSample, seamlessNoise } from './tile-noise.mjs';
import { COVER_EDGE_BIT, COVER_ID_MASK } from './ground-cover.mjs';
import { bankWeathering } from './bank-weathering.mjs';

const PERIOD_METERS = 16;
const TEXTURE_SIZE = 256;
const wrap = (n, period) => ((n % period) + period) % period;

/** One reusable linear texture packs cover variation, fine aggregate and drainage. */
export function createSurfaceDetailTexture(maxAnisotropy) {
  const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4);
  for (let row = 0; row < TEXTURE_SIZE; row++) {
    for (let col = 0; col < TEXTURE_SIZE; col++) {
      const u = col / TEXTURE_SIZE, v = row / TEXTURE_SIZE;
      const offset = (row * TEXTURE_SIZE + col) * 4;
      const cover = 0.62 * seamlessNoise(u, v, 5, 71) + 0.38 * seamlessNoise(u, v, 23, 37);
      const aggregate = 0.44 * seamlessNoise(u, v, 51, 92) + 0.56 * randomSample(col, row, 193);
      data[offset] = Math.round(cover * 255);
      data[offset + 1] = Math.round(aggregate * 255);
      const pooling = .71 * seamlessNoise(u, v, 7, 73) + .29 * seamlessNoise(u, v, 19, 53);
      data[offset + 2] = Math.round(pooling * 255);
      data[offset + 3] = roadRepair(u,v,cover,aggregate);
    }
  }
  const texture = new THREE.DataTexture(data, TEXTURE_SIZE, TEXTURE_SIZE);
  texture.name = 'procedural-metric-surface-detail';
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

const GROUND = /* glsl */`
  vec3 variation = mix(vec3(.66, .74, .75), vec3(1.24, 1.19, .95), zeranaDetail.r);
  variation *= mix(.76, 1.27, zeranaDetail.g);
  diffuseColor.rgb *= mix(vec3(1.0), variation, 1.0 - smoothstep(32.0, 115.0, distanceMeters));
`;
const SHORE_WALL = /* glsl */`
  vec2 weathering=zeranaBankWeathering(vZeranaTileUv.y,.68*zeranaDetail.r+.32*zeranaDetail.b);
  diffuseColor.rgb*=zeranaBankTint(weathering)*mix(.83,1.18,zeranaDetail.g);
`;
const RETAINING_WALL = /* glsl */`
  diffuseColor.rgb*=mix(.85,1.15,zeranaDetail.g);
`;
const EARTH_BANK = /* glsl */`
  float grain=.62*zeranaDetail.r+.38*zeranaDetail.g;
  float damp=1.-smoothstep(-.02+.11*grain,.16+.33*grain,vZeranaTileUv.y);
  float cover=smoothstep(.04,.31,vZeranaTileUv.y)*smoothstep(.45,.76,zeranaDetail.g+.21*zeranaDetail.b);
  vec3 clay=mix(vec3(.74,.82,.67),vec3(1.13,1.02,.92),grain);
  vec3 moss=mix(vec3(.56,.73,.39),vec3(.78,.93,.49),zeranaDetail.r);
  vec2 weathering=vec2(damp,cover);
  diffuseColor.rgb*=mix(clay,moss,cover*.88)*mix(vec3(1.),vec3(.58,.68,.67),damp*.94);
`;
const id = cover => `${LAND_SURFACE_IDS[cover]}.0`;
const COVER_FUNCTIONS = /* glsl */`
  uniform highp sampler2D zeranaCover;

  int zeranaCoverCode(vec4 texel) { return int(floor(texel.a*255.+.5)); }
  float zeranaCoverId(vec4 texel) { return float(zeranaCoverCode(texel)&${COVER_ID_MASK}); }
  float zeranaShoreMoisture(vec4 texel) {
    return float((zeranaCoverCode(texel)>>${LAND_COVER_TEXEL.moistureShift})&${LAND_COVER_TEXEL.maxMoisture})/${LAND_COVER_TEXEL.maxMoisture}.;
  }
  bool zeranaHardEdge(float id) {
    return id==${id('WATER')}||id==${id('FOOTBALL')}||id==${id('BASKETBALL')}||id==${id('FIELD_LINE')};
  }
  bool zeranaSoftGround(float id) {
    return id==${id('GRASS')}||id==${id('SCRUB')}||id==${id('WOOD')}||id==${id('DIRT')}||
      id==${id('GRAVEL')}||id==${id('WETLAND')};
  }
  bool zeranaBlendableGround(float id) {
    return zeranaSoftGround(id)||id==${id('SAND')}||id==${id('BEACH')}||id==${id('DUNE')}||id==${id('STONE_BANK')};
  }

  vec3 zeranaGroundCover(vec2 uv,vec2 grain,float detail,out float coverId,out float influence,out float moisture,out vec3 blend) {
    vec2 grid=clamp(uv,vec2(0.),vec2(1.))*vec2(textureSize(zeranaCover,0)-ivec2(2))+.5;
    ivec2 lower=ivec2(floor(grid));
    vec2 portion=fract(grid);
    vec4 closest=texelFetch(zeranaCover,lower+ivec2(step(vec2(.5),portion)),0);
    coverId=zeranaCoverId(closest);
    influence=1.;
    moisture=zeranaShoreMoisture(closest);
    blend=vec3(-1.,0.,0.);
    if ((zeranaCoverCode(closest)&${COVER_EDGE_BIT})==0) return closest.rgb;

    vec4 sw=texelFetch(zeranaCover,lower,0), se=texelFetch(zeranaCover,lower+ivec2(1,0),0);
    vec4 nw=texelFetch(zeranaCover,lower+ivec2(0,1),0), ne=texelFetch(zeranaCover,lower+ivec2(1,1),0);
    vec4 labels=vec4(zeranaCoverId(sw),zeranaCoverId(se),zeranaCoverId(nw),zeranaCoverId(ne));
    if (zeranaHardEdge(labels.x)||zeranaHardEdge(labels.y)||zeranaHardEdge(labels.z)||zeranaHardEdge(labels.w)) return closest.rgb;

    // Keep the interpolation continuous at sample centres and cell borders.
    // Metric grain breaks up straight raster edges in the walking view.
    portion+=1.8*(grain-.5)*portion*(1.-portion)*detail;
    coverId=portion.y<.5?(portion.x<.5?labels.x:labels.y):(portion.x<.5?labels.z:labels.w);
    vec4 weights=vec4((1.-portion.x)*(1.-portion.y),portion.x*(1.-portion.y),(1.-portion.x)*portion.y,portion.x*portion.y);
    moisture=dot(weights,vec4(zeranaShoreMoisture(sw),zeranaShoreMoisture(se),zeranaShoreMoisture(nw),zeranaShoreMoisture(ne)));
    float support=dot(weights,vec4(equal(labels,vec4(coverId))));
    influence=smoothstep(.75,.99,support);
    if(support<.999&&zeranaBlendableGround(coverId)){
      // Combine repeated labels before choosing the neighbouring finish.
      // Fade the second scan where a third material has comparable weight.
      vec4 shares=vec4(dot(weights,vec4(equal(labels,labels.xxxx))),dot(weights,vec4(equal(labels,labels.yyyy))),
        dot(weights,vec4(equal(labels,labels.zzzz))),dot(weights,vec4(equal(labels,labels.wwww))))*vec4(notEqual(labels,vec4(coverId)));
      float share=max(max(shares.x,shares.y),max(shares.z,shares.w));
      float other=share==shares.x?labels.x:share==shares.y?labels.y:share==shares.z?labels.z:labels.w;
      if(zeranaBlendableGround(other)){
        float confidence=smoothstep(.57,.85,share/(1.-support));
        blend=vec3(other,share/(share+support),confidence);
      }
    }
    return sw.rgb*weights.x+se.rgb*weights.y+nw.rgb*weights.z+ne.rgb*weights.w;
  }

`;

// Running bond in metres. Compute the pixel footprint before staggering the
// rows so the row change itself never widens the joints. Both dimensions
// contain an even number of courses per 128 m, including the tint hash.
const PAVING = /* glsl */`
  vec3 zeranaSlabs(vec2 metres, vec2 pixel, vec2 density, vec2 grain, out vec2 slope) {
    vec2 course = metres*density;
    course.x += .5*mod(floor(course.y),2.);
    vec2 key = mod(floor(course),128.*density);
    vec3 hash = fract(key.xyx*vec3(.1031,.1030,.0973));
    hash += dot(hash,hash.yzx+33.33);
    float tone = fract((hash.x+hash.y)*hash.z)-.5;
    vec2 f = fract(course);
    vec2 d = min(f,1.-f)/density;
    float width = .0045+.0026*grain.x+.0018*grain.y;
    vec2 aa = max(pixel*.55,vec2(.0006));
    vec2 mortar = clamp((width+aa-d)/(2.*aa),0.,1.)-clamp((aa-width-d)/(2.*aa),0.,1.);
    vec2 lip = (1.-smoothstep(width+.001-aa,width+.008+aa,d))*(1.-mortar);
    vec2 bevel = lip*sign(.5-f)*(1.-smoothstep(.007,.03,pixel));
    float seam = max(mortar.x,mortar.y);
    float fade = 1.-smoothstep(.10,.55,max(pixel.x*density.x,pixel.y*density.y));
    // A minority of slabs carry a chipped corner, a thin fractured joint
    // or a ground-in stain. Use the same metric key on both sides of a cell.
    float scatter=fract((hash.x+hash.z)*hash.y);
    float footprint=max(pixel.x,pixel.y);
    float scar=0.;
    if(scatter<.28 && footprint<.065){
      vec2 m=(f-vec2(.5+tone*.63,.27+.4*fract(tone*93.)))/density;
      float radius=length(m*vec2(.78,1.))+.019*(grain.x-.5);
      float stain=1.-smoothstep(.017-footprint,.024+footprint,radius);
      float line=abs(m.y-m.x*(tone+.42)+.043*(grain.y-.5)+.011*sin(52.*m.x));
      float crack=(1.-smoothstep(.001,.004+footprint,line))*min(1.,.004/max(.001,footprint));
      float chip=1.-smoothstep(.004,.028+footprint,length(d)+.022*(grain.x-.5));
      scar=(.36*stain+.47*chip+.62*crack*step(.14,scatter))*(1.-smoothstep(.015,.065,footprint));
    }
    // Let the sun light the bevel. Leave only the recess baked into albedo.
    slope=.32*bevel*fade;
    return vec3(1.)+fade*(tone*vec3(.29,.25,.19)-seam*(.56-.24*grain.x)-scar);
  }
`;
const COVER_SCAN = /* glsl */`
  vec2 zeranaCoverScan(float mapped) {
    if(mapped==${id('ASPHALT')}||mapped==${id('HARDSCAPE')})return vec2(${SCAN.asphalt}.,4.);
    if(mapped==${id('CONCRETE')})return vec2(${SCAN.concrete}.,2.);
    if(mapped==${id('PAVERS')})return vec2(${SCAN.pavers}.,2.);
    if(mapped==${id('STONE_BANK')})return vec2(${SCAN.stone}.,4.);
    if(mapped==${id('SNOW')})return vec2(biomeScansReady>0.?${SCAN.snow}.:-1.,2.);
    if(mapped==${id('ICE')})return vec2(biomeScansReady>0.&&vZeranaSlope>.93?${SCAN.snow}.:-1.,2.);
    if(mapped==${id('ROCK')})return vec2(biomeScansReady>0.?${SCAN.rock}.:-1.,4.);
    if(mapped==${id('BEACH')})return vec2(biomeScansReady>0.?${SCAN.beach}.:${SCAN.sand}.,2.);
    if(mapped==${id('SAND')}||mapped==${id('WET_SAND')}||mapped==${id('DUNE')})return vec2(${SCAN.sand}.,2.);
    if(mapped==${id('GRAVEL')})return vec2(${SCAN.gravel}.,2.);
    if(mapped==${id('WOOD')}||mapped==${id('DIRT')}||mapped==${id('CROPS')}||mapped==${id('VINEYARD')})return vec2(${SCAN.forestFloor}.,2.);
    if(mapped==${id('ORCHARD')})return vec2(${SCAN.grass}.,2.);
    if(mapped==${id('GRASS')}||mapped==${id('SCRUB')}||mapped==${id('WETLAND')}||mapped==${id('FOOTBALL')})return vec2(${SCAN.grass}.,2.);
    return vec2(-1.,2.);
  }
`;
const COVER_GROUND = /* glsl */`
  float closeDetail = 1.0 - smoothstep(17.0, 66.0, distanceMeters);
  float macroGrain = zeranaDetail.r - .5;
  float microGrain = zeranaDetail.g - .5;
  vec3 tint = vec3(1.0 + .25 * macroGrain + .19 * microGrain);
  float coverRoughness = .95;
  relief = .012;
  if (coverId == ${id('WOOD')}) {
    vec2 forestFloor=texture2D(zeranaDetailMap,surfacePosition.xz*.75+vec2(.31,.17)).rg;
    float moss=smoothstep(.43,.64,.65*forestFloor.r+.35*zeranaDetail.r+.09*microGrain);
    float litter=smoothstep(.39,.66,zeranaDetail.r+.21*macroGrain);
    vec3 leaves=mix(vec3(.82,.74,.66),vec3(1.25,1.02,.76),litter);
    tint=mix(leaves,vec3(.69,1.12,.70),moss) * (.88+.27*zeranaDetail.g);
    coverRoughness=mix(.98,.85,moss);
    relief=mix(.025,.037,litter);
  } else if (coverId == ${id('GRASS')} || coverId == ${id('SCRUB')}) {
    tint += macroGrain * vec3(.34, .49, .15) + microGrain * vec3(.10, .15, .08);
    tint *= mix(vec3(.68,.92,.83),vec3(1.05,1.06,1.),smoothstep(.25,.72,zeranaDetail.b+.22*pores.r));
    relief = .021;
  } else if (coverId == ${id('CROPS')} || coverId == ${id('ORCHARD')} || coverId == ${id('VINEYARD')}) {
    float furrow = dot(vZeranaPosition,vec3(1.,2.,1.))*.5;
    float rows = cos(6.283185*furrow)*(1.-smoothstep(.12,.48,fwidth(furrow)));
    if (coverId==${id('CROPS')}) tint *= .94 + .12*rows;
    tint += macroGrain * vec3(.24, .37, .18);
    relief = .018;
  } else if (coverId == ${id('SAND')} || coverId == ${id('DUNE')} || coverId == ${id('BEACH')} || coverId == ${id('WET_SAND')}) {
    float wetSand = coverId == ${id('WET_SAND')} ? 1. : coverMoisture;
    tint = vec3(1.0 + .14 * macroGrain + mix(.15,.08,wetSand) * microGrain);
    float ripple = dot(vZeranaPosition,vec3(1.,1.,2.))*2. + .24*macroGrain;
    float dryRipples=cos(6.283185*ripple)*(1.-smoothstep(.14,.5,fwidth(ripple)));
    if (coverId!=${id('BEACH')}) tint *= mix(vec3(1.1,1.,.90)*(1.+.10*dryRipples),vec3(1.),wetSand);
    coverRoughness = mix(.97,.71,wetSand);
    relief = mix(.008,.004,wetSand);
  } else if (coverId == ${id('ASPHALT')} || coverId == ${id('HARDSCAPE')}) {
    tint = vec3(1.0 + .11 * macroGrain + .29 * microGrain);
    coverRoughness = .86;
    relief = .012;
  } else if (coverId == ${id('CONCRETE')} || coverId == ${id('PAVERS')}) {
    bool pavers = coverId == ${id('PAVERS')};
    // The stone scan already contains its own mortar.
    tint = vec3(1.0 + .14 * macroGrain + .12 * microGrain);
    if (!pavers) tint *= zeranaSlabs(projected,metricPixel,vec2(1.25,2.),pores.rg,slabSlope);
    slabSlope*=closeDetail*coverInfluence;
    coverRoughness = pavers ? .90 : .78;
    relief = pavers ? .011 : .006;
  } else if (coverId == ${id('GRAVEL')}) {
    tint = vec3(1.0 + .18 * macroGrain + .39 * microGrain);
    relief = .028;
  } else if (coverId == ${id('STONE_BANK')}) {
    float damp=smoothstep(.29,.98,coverMoisture+.16*macroGrain);
    vec3 dryStone=vec3(1.+.21*macroGrain+.17*microGrain);
    vec3 moss=mix(vec3(.71,.75,.66),vec3(.62,.72,.56),smoothstep(.42,.73,zeranaDetail.r));
    tint=mix(dryStone,moss,damp*.84);
    coverRoughness=mix(.92,.68,damp);
    relief=mix(.019,.011,damp);
  } else if (coverId == ${id('ROCK')}) {
    float strata=dot(vZeranaPosition,vec3(1.,0.,2.))*.25+.7*macroGrain;
    tint *= .84+.23*abs(sin(6.283185*strata));
    relief=.057;
  } else if (coverId == ${id('SNOW')} || coverId == ${id('ICE')}) {
    float snow=coverId==${id('SNOW')} ? 1. : smoothstep(.76,.98,vZeranaSlope+.12*macroGrain);
    tint=mix(vec3(.63,.87,1.03),vec3(1.09,1.07,1.04),snow)*(.98+.12*microGrain);
    coverRoughness=mix(.36,.91,snow);
    relief=mix(.01,.027,snow);
  } else if (coverId == ${id('DIRT')}) {
    tint += vec3(.22 * macroGrain + .13 * microGrain);
    relief = .019;
  } else if (coverId == ${id('WETLAND')}) {
    tint = vec3(1.0 + .20 * macroGrain + .05 * microGrain);
    coverRoughness = .86;
    relief = .005;
  } else if (coverId == ${id('WATER')}) {
    tint = vec3(1.0);
    relief = .0;
  }
  if(zeranaSoftGround(coverId)||coverId==${id('UNKNOWN')}){
    float dampGround=clamp(coverMoisture+1.5*macroGrain*coverMoisture*(1.-coverMoisture),0.,1.);
    float wetPatches=dampGround*(.68+.32*smoothstep(.26,.65,zeranaDetail.r));
    tint*=mix(vec3(1.),vec3(.78,.84,.79),wetPatches);
    coverRoughness=mix(coverRoughness,.70,wetPatches*.68);
  }
  diffuseColor.rgb *= mix(vec3(1.0), tint, closeDetail*coverInfluence);
  diffuseColor.rgb *= mix(1.,.84+.24*zeranaDetail.g+.08*zeranaDetail.r,closeDetail*(1.-coverInfluence));
  coverRoughness=mix(.95,coverRoughness,coverInfluence);
  relief=mix(.012,relief,coverInfluence)*(1.0-smoothstep(11.0,34.0,distanceMeters));
`;
const GRAIN_NORMAL = /* glsl */`
  vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
  vec3 rx = cross(dy, normal), ry = cross(normal, dx);
  float zeranaDet = dot(dx, rx);
  if (abs(zeranaDet) > 1e-12) {
    vec3 slope = grainDerivative.x * rx + grainDerivative.y * ry;
    normal = normalize(normal - clamp(slope / zeranaDet, vec3(-.35), vec3(.35)));
  }
`;
const IMAGERY = /* glsl */`
  float grain = .5 * zeranaDetail.r + .5 * zeranaDetail.g;
  float nearby = 1.0 - smoothstep(12.0, 55.0, distanceMeters);
  diffuseColor.rgb *= mix(1.0, mix(.62, 1.38, grain), nearby);
`;
const ROAD = district => /* glsl */`
  diffuseColor.rgb *= .72 + .28 * zeranaDetail.r + .28 * zeranaDetail.g;
  float across = earthJoin ? length(vZeranaRoad.xy) : abs(vZeranaRoad.y);
  float antialias = clamp(fwidth(vZeranaRoad.y), .001, .08);
  float feather = clamp(.19+fwidth(across)*1.3,.19,.33);
  float alongAA = fwidth(vZeranaRoad.x);
  float paintRange = 1.0 - smoothstep(80.0, 160.0, distanceMeters);
  if (earth) {
    float grain=.69*zeranaDetail.r+.31*zeranaDetail.b;
    float edge=mix(compactedTrail?.83:.87,1.,smoothstep(.21,.76,grain));
    float coverage=1.-smoothstep(edge-feather,edge,across);
    #ifdef ALPHA_TO_COVERAGE
      if(coverage<=.002)discard;
      diffuseColor.a*=coverage;
    #else
      if(coverage<.19+.57*zeranaDetail.g)discard;
    #endif
    float verge=smoothstep(.43,edge,across);
    float dust=smoothstep(.28,.64,grain);
    vec3 soil=mix(vec3(.77,.78,.73),vec3(1.13,1.10,1.04),dust);
    diffuseColor.rgb*=mix(soil,soil*vec3(.78,.86,.72),verge*.66);
  } else if (ballast) {
    float edge=.91+.08*zeranaDetail.r;
    float coverage=1.-smoothstep(edge-.20,edge,across);
    #ifdef ALPHA_TO_COVERAGE
      if(coverage<=.002) discard;
      diffuseColor.a*=coverage;
    #else
      if(coverage<.21+.53*zeranaDetail.g) discard;
    #endif
    float station=vZeranaRoad.x/.69;
    float joint=abs(fract(station+.5)-.5);
    float filterWidth=clamp(alongAA/.69,.012,.20);
    float tie=(1.-smoothstep(.10,.18+filterWidth,joint))*(1.-smoothstep(.76,.86,across));
    tie=mix(tie,.27*(1.-smoothstep(.76,.86,across)),smoothstep(.16,.42,alongAA));
    float shade=1.-.33*(1.-smoothstep(.17,.28,joint))*(1.-smoothstep(.81,.89,across));
    vec3 sleeper=vec3(.29,.265,.224)*(.76+.33*zeranaDetail.g);
    diffuseColor.rgb=mix(diffuseColor.rgb*shade,sleeper,tie*.97);
  } else if (steelRail) {
    float railAA=clamp(.45*fwidth(vZeranaRoad.y),.04,.55);
    float railTop=(1.-smoothstep(.54-railAA,.54+railAA,abs(vZeranaRoad.y-.21)));
    railTop=mix(railTop,.55,smoothstep(.35,1.35,fwidth(vZeranaRoad.y)));
    vec3 groove=mix(vec3(.064,.056,.046),vec3(.117,.109,.092),smoothstep(.52,.92,vZeranaRoad.y));
    vec3 polished=vec3(.34,.36,.38)*(.87+.26*zeranaDetail.g);
    diffuseColor.rgb=mix(groove,polished,railTop);
  } else if (stoneWall) {
    if(wetQuay){
      float runoff=zeranaQuayRunoff(vZeranaRoad.x,vZeranaRoad.y);
      vec2 weathering=zeranaBankWeathering(vZeranaRoad.y,runoff);
      quayFilm=weathering.x;
      diffuseColor.rgb*=zeranaBankTint(weathering)*mix(.84,1.13,zeranaDetail.r);
    }else{
      float footing=1.-smoothstep(.20+.08*zeranaDetail.r,.63+.12*zeranaDetail.g,vZeranaRoad.y);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.67,.69,.59),footing);
    }
    diffuseColor.rgb*=mix(.91,1.09,zeranaDetail.g);
  } else if (stoneSetts || settFrontage) {
    float channel=stoneSetts ? 1.-smoothstep(.028,.15+antialias,across) : 0.;
    float moisture=smoothstep(.35,.76,zeranaDetail.r);
    diffuseColor.rgb*=mix(vec3(1.),vec3(.69,.73,.75),channel*(.45+.30*moisture));
    diffuseColor.rgb*=.91+.18*zeranaDetail.g;
  } else if (mode == ${ROAD_MATERIAL_MODE.steppingStones}.) {
    float station=vZeranaRoad.x/.77;
    float joint=1.-smoothstep(.078,.078+clamp(fwidth(station),.006,.17),abs(fract(station+.5)-.5));
    float wear=.93+.15*fract(sin(floor(station+.5)*14.674)*879.53);
    diffuseColor.rgb*=mix(wear,.31,joint);
  } else if (mode == ${ROAD_MATERIAL_MODE.curb}.) {
    float curbStation=vZeranaRoad.x/1.05;
    float aa=clamp(fwidth(curbStation),.003,.17);
    float seam=(1.-smoothstep(.012,.012+aa,abs(fract(curbStation+.5)-.5)))
      *smoothstep(.000001,.00002,alongAA)*(1.-smoothstep(15.,56.,distanceMeters));
    float bevelShade=mix(.76,1.,smoothstep(.5,.96,vZeranaRoadUp));
    diffuseColor.rgb*=bevelShade*(.89+.19*zeranaDetail.r-.36*seam);
  } else if (mode == 8. || mode == ${ROAD_MATERIAL_MODE.paving}.) {
    // Mapped sidewalks follow the road. Junction infills have no station.
    bool aligned = mode==8. && alongAA>.000001;
    vec2 metres = aligned ? vZeranaRoad.xy : projected;
    vec2 footprint = aligned ? vec2(alongAA,antialias) : metricPixel;
    diffuseColor.rgb *= zeranaSlabs(metres,footprint,vec2(1.5,2.5),pores.rg,slabSlope);
    if(aligned)slabJacobian=roadJacobian;
  } else if (mode > 4.5 && mode < 7.5) {
    float laneEdge = 1.0 - smoothstep(.017, .017 + antialias, abs(across - .58));
    float markedSide = step(6.5, mode) + (mode < 5.5 ? 1.0 - step(0.0, vZeranaRoad.y) : step(0.0, vZeranaRoad.y));
    float dash = 1.0 - smoothstep(.28, .28 + clamp(alongAA / 4.0, .001, .2), abs(fract(vZeranaRoad.x / 4.0) - .5));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.52, .50, .45), laneEdge * min(markedSide, 1.0) * dash * paintRange);
  } else if (mode == 4.) {
    // Crossing X runs from curb to curb. Repeat across the road so each
    // white bar extends along the carriageway.
    float spacing = 1.05;
    float halfStripe = .25 / spacing;
    float station = vZeranaRoad.x / spacing;
    float stripe = abs(fract(station) - .5);
    float stripeAA = clamp(alongAA / spacing, .001, halfStripe);
    float zebra = 1.0 - smoothstep(halfStripe - stripeAA, halfStripe + stripeAA, stripe);
    zebra *= 1.0 - smoothstep(.91, .98, across);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.57, .55, .49) * (.78 + .22 * zeranaDetail.g), zebra * paintRange);
  } else if (mode == 3. && ${district ? 'false' : 'true'}) {
    float verge = smoothstep(.74 - antialias, .74 + antialias, across);
    float jointDistance = abs(fract(vZeranaRoad.x / .8 + .5) - .5);
    float jointAA = clamp(alongAA / .8, .001, .2);
    float joint = smoothstep(.016, .016 + jointAA, jointDistance);
    float bevel = smoothstep(.78, .86 + antialias, across);
    vec3 paving = mix(vec3(.115, .107, .094), vec3(.32, .298, .264), bevel);
    paving *= .78 + .22 * joint + .22 * zeranaDetail.g;
    diffuseColor.rgb = mix(diffuseColor.rgb, paving, verge);
  } else if (mode == ${ROAD_MATERIAL_MODE.boulevard}.) {
    // Relative guides only on straight, wide roadbeds. The intersection
    // polygon uses unpainted asphalt. Crossing paint has its own projection.
    float station=vZeranaRoad.x;
    float dash=1.-smoothstep(.15,.15+clamp(alongAA/8.,.001,.18),abs(fract(station/8.)-.5));
    float divider=1.-smoothstep(.007,.007+antialias,abs(across-.26));
    float edge=1.-smoothstep(.009,.009+antialias,abs(across-.78));
    float gutter=smoothstep(.88,.995,across);
    float wear=.48+.50*smoothstep(.18,.79,zeranaDetail.r*.55+pores.g*.45);
    diffuseColor.rgb*=1.-.24*gutter;
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.62,.60,.54),max(dash*divider,edge)*paintRange*wear);
  } else if (mode > .5 && mode < 2.5) {
    float shoulder = 1.0 - smoothstep(.012, .012 + antialias, abs(across - .89));
    float dashDistance = abs(fract(vZeranaRoad.x / 8.0) - .5);
    float dashAA = clamp(alongAA / 8.0, .001, .1);
    float dash = 1.0 - smoothstep(.18, .18 + dashAA, dashDistance);
    float centre = 1.0 - smoothstep(.012, .012 + antialias, across);
    float painted = (mode > 1.5 ? max(shoulder, centre * dash) : shoulder) * paintRange;
    vec3 offWhite = vec3(.53, .50, .42) * (.73 + .27 * zeranaDetail.g);
    float abrasion=.59+.40*smoothstep(.22,.72,.55*zeranaDetail.r+.45*zeranaDetail.g);
    diffuseColor.rgb = mix(diffuseColor.rgb, offWhite, painted * abrasion);
  }
`;

const ROAD_CLASSIFICATION = district => /* glsl */`
  float mode = floor(vZeranaRoad.z+.5);
  bool compactedTrail = mode==${ROAD_MATERIAL_MODE.compactedTrail}.||mode==${ROAD_MATERIAL_MODE.compactedTrailJoin}.;
  bool earthJoin = mode==${ROAD_MATERIAL_MODE.earthJoin}.||mode==${ROAD_MATERIAL_MODE.compactedTrailJoin}.;
  bool earth = mode==${ROAD_MATERIAL_MODE.earth}.||compactedTrail||earthJoin;
  bool wetQuay=mode==${ROAD_MATERIAL_MODE.wetQuay}.;
  bool stoneWall = mode==${ROAD_MATERIAL_MODE.stoneWall}.||wetQuay;
  bool ballast = mode==${ROAD_MATERIAL_MODE.ballast}.;
  bool steelRail = mode==${ROAD_MATERIAL_MODE.steelRail}.;
  bool stoneSetts = mode==${ROAD_MATERIAL_MODE.stoneSetts}.;
  bool settFrontage = mode==${ROAD_MATERIAL_MODE.settFrontage}.;
  float quayFilm=0.;
  // Mode zero also carries the structure-only bridge faces.
  bool concrete = stoneSetts || settFrontage || mode==8. || mode==${ROAD_MATERIAL_MODE.paving}. || mode==${ROAD_MATERIAL_MODE.curb}. || mode==${ROAD_MATERIAL_MODE.steppingStones}.
    || (mode<.5 && dot(diffuseColor.rgb,vec3(.333))>.14) ${district ? '' : '|| (mode==3. && abs(vZeranaRoad.y)>.76)'};
  bool asphalt = !earth && !concrete && !stoneWall && !ballast && !steelRail && vZeranaRoadUp>.58;
`;
const DISTRICT_GROUND = paths => /* glsl */`
  ${GROUND}
  vec2 tile = vec2(vZeranaTileUv.x, 1.0 - vZeranaTileUv.y);
  vec2 grid = zeranaGridOrigin + tile * zeranaGridScale;
  vec2 axis = floor(grid + .5);
  vec2 axisMetric = mix(zeranaMetricNorth, zeranaMetricSouth, tile.y);
  vec2 metresToAxis = abs(grid - axis) * axisMetric;
  vec2 arterial = 1.0 - step(vec2(.5), mod(axis, zeranaArterialEvery));
  vec2 roadHalfWidth = mix(vec2(zeranaHalfWidths.x), vec2(zeranaHalfWidths.y), arterial);
  // Union of the two roads, so sidewalks form a single corner around junctions.
  vec2 margins = metresToAxis - roadHalfWidth;
  float edge = min(margins.x, margins.y);
  float edgeAA = clamp(max(fwidth(margins.x), fwidth(margins.y)), .012, .16);
  float sidewalk = 1.0 - smoothstep(zeranaSidewalkWidth - edgeAA, zeranaSidewalkWidth + edgeAA, edge);
  float pavement = smoothstep(-.09 - edgeAA, -.09 + edgeAA, edge) * sidewalk;
  vec4 frontage = ${paths ? 'texture2D(zeranaPathMap, vZeranaTileUv)' : 'vec4(0.)'};
  float soil = smoothstep(.10,.8,frontage.a)*(.63+.27*zeranaDetail.r);
  diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.118,.087,.049)*(.8+.34*zeranaDetail.g),soil);

  // The concrete scan supplies the aggregate, the joints follow the ground.
  float curb = 1.0 - smoothstep(.13 - edgeAA, .20 + edgeAA, abs(edge));
  vec3 slab = vec3(.37, .36, .327) * (.85 + .30 * zeranaDetail.r + .13 * zeranaDetail.g);
  slab *= zeranaSlabs(projected,metricPixel,vec2(1.5,2.5),pores.rg,slabSlope);
  slabSlope*=max(pavement,frontage.r)*(1.-frontage.g);
  slab = mix(slab, vec3(.52, .49, .42), curb * .72);
  diffuseColor.rgb = mix(diffuseColor.rgb, slab, max(pavement, frontage.r));
  vec3 driveway = vec3(.245,.224,.194) * (.81 + .26 * zeranaDetail.r + .18 * zeranaDetail.g);
  diffuseColor.rgb = mix(diffuseColor.rgb, driveway, frontage.g);
`;

// A shared tangent plane keeps slabs square even far from the equator. Pick
// it once per patch, never per cell or rebase. Quantize the initial location
// so starting a second walk in the same neighbourhood keeps the same joints.
export function surfaceFrame({geodetic}) {
  const step = Math.PI / 720;
  const snap = angle => Math.round(angle/step)*step;
  return createGeoAnchor({longitudeRad:snap(geodetic.longitudeRad),
    latitudeRad:snap(geodetic.latitudeRad),ellipsoidHeightMeters:0});
}

export function addSurfaceDetail(material, detail, anchor, kind,
  {frame=anchor,district,cover,scans,courts,sky,parking,trees}={}) {
  const sport = cover && courts;
  const road = kind === 'road' || kind === 'district-road';
  const earthBank = kind === 'shore-earth';
  const retaining = kind === 'retaining-wall';
  const shore = kind === 'shore-wall' || earthBank;
  const street = (road || kind==='ground' || district) && sky?.uniforms?.zeranaFieldFrame;
  const wetRoad = road && sky;
  const hardSurface = road ? 'asphalt ? 1. : concrete ? .52 : 0.' :
    district ? '.52*max(pavement,frontage.r)' :
    cover ? `(coverId==${id('ASPHALT')} || coverId==${id('HARDSCAPE')}) ? .92 :
      (coverId==${id('CONCRETE')} || coverId==${id('PAVERS')}) ? .50 : 0.` : '0.';
  const scanned = scans && (road || cover || district || shore || retaining);
  const scanSample = cover ? sampleGroundScan : district ? sampleDistrictScan :
    shore ? sampleScan.replace('if(scanWeight>0.)','scanWeight*=.42; if(scanWeight>0.)') : sampleScan;
  const scanColor = scanned ? /* glsl */`
    // Whole numbers of repeats per origin wrap, even for roads and gravel.
    float scanLayer=${SCAN.asphalt}., scanPeriod=${road ? '128./48.' : '4.'};
    ${road ? `
      if(concrete){scanLayer=${SCAN.concrete}.; scanPeriod=2.;}
      if(stoneSetts||settFrontage){scanLayer=${SCAN.pavers}.; scanPeriod=128./86.;}
      if(earth||ballast){scanLayer=${SCAN.gravel}.; scanPeriod=128./43.;}
      if(stoneWall){scanLayer=${SCAN.stone}.; scanPeriod=4.;}
    ` : shore || retaining ? `
      scanLayer=${retaining?SCAN.concrete:earthBank?SCAN.forestFloor:SCAN.stone}.; scanPeriod=${earthBank||retaining?'2.':'4.'};
    ` : district ? `
      scanLayer=${SCAN.grass}.; scanPeriod=2.;
      if(soil>.40) scanLayer=${SCAN.forestFloor}.;
      if(max(pavement,frontage.r)>.54) scanLayer=${SCAN.concrete}.;
      if(frontage.g>.55) scanLayer=${SCAN.concrete}.;
    ` : `
      bool bareBank=coverId==${id('UNKNOWN')}&&coverMoisture>0.;
      vec2 scan=zeranaCoverScan(bareBank?${id('DIRT')}:coverId);
      scanLayer=scan.x;
      scanPeriod=scan.y;
      float wood=coverId==${id('WOOD')}?mix(coverInfluence,1.-coverBlend.y,coverBlend.z):
        coverBlend.x==${id('WOOD')}?coverBlend.y*coverBlend.z:0.;
      diffuseColor.rgb*=mix(vec3(1.),vec3(1.20,.84,.66),wood);
    `}
    vec2 scanUv=projected/scanPeriod;
    ${scanSample}` : '';
  const paths = district?.paths;
  const tileUv = district || cover || shore;
  const appearance = road ? ROAD(kind === 'district-road') : kind === 'imagery' ? IMAGERY :
    retaining ? RETAINING_WALL : earthBank ? EARTH_BANK : shore ? SHORE_WALL : district ? DISTRICT_GROUND(paths) : cover ? COVER_GROUND : GROUND;
  const {rotation,translationMeters} = frameTransform(anchor,frame);
  const basis = new THREE.Matrix3().set(...rotation);
  const offset = new THREE.Vector3(...translationMeters.map(value=>wrap(value,128)));

  material.customProgramCacheKey = () => `zerana-surface-detail-v23/${!!scanned}/${kind}/${paths ? 'paths' : ''}/${cover ? 'cover' : ''}/${!!sport}/${!!wetRoad}/${!!parking}/${!!trees}/${!!street}`;
  material.onBeforeCompile = shader => {
    if(scanned)Object.assign(shader.uniforms,scans.uniforms);
    if(wetRoad||street)Object.assign(shader.uniforms,sky.uniforms);
    shader.uniforms.zeranaDetailMap = { value: detail };
    shader.uniforms.zeranaBasis = { value: basis };
    shader.uniforms.zeranaOffset = { value: offset };
    if (cover) shader.uniforms.zeranaCover = { value: cover };
    if (trees) {
      shader.uniforms.zeranaTrunks = trees.trunks;
      shader.uniforms.zeranaHasTrunks = trees.hasTrunks;
    }
    if (sport) Object.assign(shader.uniforms, sport);
    if (parking) Object.assign(shader.uniforms, parking);
    if (district) {
      shader.uniforms.zeranaGridOrigin = { value: district.origin };
      shader.uniforms.zeranaGridScale = { value: district.gridScale };
      shader.uniforms.zeranaMetricNorth = { value: district.metricNorth };
      shader.uniforms.zeranaMetricSouth = { value: district.metricSouth };
      shader.uniforms.zeranaArterialEvery = { value: district.arterialEvery };
      shader.uniforms.zeranaHalfWidths = { value: district.halfWidths };
      shader.uniforms.zeranaSidewalkWidth = { value: district.sidewalkWidth };
      if (paths) shader.uniforms.zeranaPathMap = { value: paths };
    }
    shader.vertexShader = /* glsl */`
      varying vec3 vZeranaPosition;
      varying vec3 vZeranaNormal;
      ${cover ? 'varying float vZeranaSlope;' : ''}
      uniform mat3 zeranaBasis;
      uniform vec3 zeranaOffset;
      ${road ? 'attribute vec3 roadPaint; varying vec3 vZeranaRoad; varying float vZeranaRoadUp;' : ''}
      ${tileUv ? 'varying vec2 vZeranaTileUv;' : ''}
      ${shader.vertexShader}
    `.replace('#include <begin_vertex>', /* glsl */`
      #include <begin_vertex>
      vZeranaPosition = zeranaBasis * position + zeranaOffset;
      vZeranaNormal = zeranaBasis * normal;
      ${cover ? 'vZeranaSlope=normal.y;' : ''}
      ${road ? 'vZeranaRoad = roadPaint; vZeranaRoadUp = normal.y;' : ''}
      ${tileUv ? 'vZeranaTileUv = uv;' : ''}
    `);
    if(paths)shader.fragmentShader=shader.fragmentShader.replace('#include <aomap_fragment>',`
      #include <aomap_fragment>
      reflectedLight.indirectDiffuse *= 1. - .48 * frontage.b;
      reflectedLight.indirectSpecular *= 1. - .55 * frontage.b;
    `);
    shader.fragmentShader = /* glsl */`
      ${scanned ? scanUniforms : ''}
      ${wetRoad||street ? skySampling : ''}
      ${street ? groundLightingFunctions(wetRoad) : ''}
      ${road||shore ? bankWeathering : ''}
      uniform sampler2D zeranaDetailMap;
      varying vec3 vZeranaPosition;
      varying vec3 vZeranaNormal;
      ${cover ? 'varying float vZeranaSlope;' : ''}
      ${road ? 'varying vec3 vZeranaRoad; varying float vZeranaRoadUp;' : ''}
      ${tileUv ? 'varying vec2 vZeranaTileUv;' : ''}
      ${cover||district||road ? PAVING : ''}
      ${cover ? COVER_FUNCTIONS : ''}
      ${trees ? 'uniform bool zeranaHasTrunks; uniform sampler2D zeranaTrunks;' : ''}
      ${cover && scanned ? COVER_SCAN : ''}
      ${sport ? sportPaintFunctions : ''}
      ${parking ? parkingPaintFunctions : ''}
      ${district ? `
        uniform vec2 zeranaGridOrigin, zeranaMetricNorth, zeranaMetricSouth, zeranaHalfWidths;
        uniform float zeranaGridScale, zeranaArterialEvery, zeranaSidewalkWidth;
        ${paths ? 'uniform sampler2D zeranaPathMap;' : ''}
      ` : ''}
      ${shader.fragmentShader}
    `.replace('#include <map_fragment>',cover?'':'#include <map_fragment>').replace('#include <color_fragment>', /* glsl */`
      #include <color_fragment>
      vec3 surfacePosition = vZeranaPosition * ${1 / PERIOD_METERS};
      vec3 plane = abs(vZeranaNormal);
      vec2 projected = plane.y>=max(plane.x,plane.z) ? vZeranaPosition.xz :
        plane.x>plane.z ? vZeranaPosition.yz : vZeranaPosition.xy;
      vec2 metricPixel = fwidth(projected);
      vec2 slabSlope=vec2(0.);
      mat2 slabJacobian=mat2(dFdx(projected),dFdy(projected));
      ${road?'mat2 roadJacobian=mat2(dFdx(vZeranaRoad.xy),dFdy(vZeranaRoad.xy));':''}
      float distanceMeters = length(vViewPosition);
      vec4 zeranaDetail = texture2D(zeranaDetailMap,projected*${1/PERIOD_METERS});
      // One shared mip chain, two scales. Rotate the fine pass to separate
      // aggregate from stains. Its coefficients also tile every 128 m.
      vec2 fineUv = mat2(.625,.375,-.375,.625)*projected;
      vec3 pores = texture2D(zeranaDetailMap,fineUv).rgb-.5;
      float fineFade = 1.-smoothstep(4.,22.,distanceMeters);
      float fineGrain = pores.g+.38*pores.r;
      float relief = 0.;
      // Only differentiate continuous fields, never a material ID or a decal.
      vec2 fineSlope = vec2(dFdx(fineGrain),dFdy(fineGrain));
      vec2 broadSlope = vec2(dFdx(zeranaDetail.g),dFdy(zeranaDetail.g));
      ${cover ? `float coverId,coverInfluence,coverMoisture;
        vec3 coverBlend;
        diffuseColor.rgb*=zeranaGroundCover(vZeranaTileUv,zeranaDetail.rg,1.-smoothstep(17.,66.,distanceMeters),coverId,coverInfluence,coverMoisture,coverBlend);` : ''}
      ${road ? ROAD_CLASSIFICATION(kind==='district-road') : ''}
      ${district ? '' : scanColor}
      ${appearance}
      ${district ? scanColor : ''}
      ${trees ? `if(zeranaHasTrunks && distanceMeters<42. && !zeranaHardEdge(coverId)) {
        float contact=textureLod(zeranaTrunks,vZeranaTileUv,0.).r;
        float range=1.-smoothstep(24.,42.,distanceMeters);
        float pit=smoothstep(.32,.43,contact+.12*pores.r+.08*(zeranaDetail.g-.5));
        float rim=smoothstep(.23,.32,contact)-smoothstep(.34,.44,contact);
        bool paved=coverId==${id('CONCRETE')} || coverId==${id('PAVERS')} || coverId==${id('HARDSCAPE')};
        vec3 mulch=vec3(.113,.066,.032)*(.46+.83*zeranaDetail.g+.32*zeranaDetail.r+.7*pores.g);
        if(paved) diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.18,.16,.13),rim*range);
        diffuseColor.rgb=mix(diffuseColor.rgb,mulch,pit*range*(paved ? 1. : .55));
        diffuseColor.rgb*=1.-.73*smoothstep(.28,.92,contact)*range;
      }` : ''}
      float grit = (${road ? 'steelRail ? .08 : earth||ballast ? .72 : asphalt ? .57 : .32'
        : cover ? `coverId==${id('WATER')} ? 0. : clamp(relief*22.+.19,.25,.78)`
        : district ? 'mix(.62,.32,max(pavement,frontage.r))' : '.37'}) * fineFade;
      vec2 grainDerivative = broadSlope*relief+fineSlope*(.0038*grit)+slabSlope*slabJacobian;
      ${scanned&&(cover||district) ? 'grainDerivative+=.004*vec2(dFdx(turfFibre),dFdy(turfFibre));' : ''}
      diffuseColor.rgb *= 1.+fineGrain*grit;
      ${sport ? sportPaint : ''}
      ${parking ? parkingPaint : ''}
      ${road ? roadWear : ''}
      ${wetRoad ? roadWetness : ''}
      ${street&&!road ? `
        if(plane.y>.65){
          float wet=districtWeather.x*(.52+.25*zeranaDetail.r);
          diffuseColor.rgb*=1.-wet*.37;
          if(districtWeather.y>.001){
            float dust=smoothstep(.15,.64,zeranaDetail.b+.21*districtWeather.y+.24*(zeranaDetail.r-.5));
            diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.65,.71,.76),dust*districtWeather.y*.86);
          }
        }` : ''}
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', /* glsl */`
      #include <roughnessmap_fragment>
      ${cover ? 'roughnessFactor *= coverRoughness;' : ''}
      ${scanned ? 'roughnessFactor=mix(roughnessFactor,max(.45,scanSurface.b),scanWeight*.8);' : ''}
      roughnessFactor = clamp(roughnessFactor + grit*(.27*pores.g-.18*pores.b),.08,1.);
    `).replace('#include <normal_fragment_maps>', /* glsl */`
      #include <normal_fragment_maps>
      ${GRAIN_NORMAL}
      ${scanned ? scanNormal : ''}
      ${wetRoad ? 'normal = normalize(mix(normal,nonPerturbedNormal,pooling*.67));' : ''}
    `);
    if(shore||road)shader.fragmentShader=shader.fragmentShader.replace('#include <metalnessmap_fragment>',`
      #include <metalnessmap_fragment>
      roughnessFactor=mix(roughnessFactor,.53,${shore?'weathering.x':'quayFilm'}*.68);
      ${road?'if(steelRail) roughnessFactor=.43;':''}
    `);
    if(wetRoad){
      shader.fragmentShader=shader.fragmentShader.replace('#include <metalnessmap_fragment>',`#include <metalnessmap_fragment>
        roughnessFactor = mix(roughnessFactor,.23,pooling*.88+damp*.10);
      `);
    }
    if(street)shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
      ${groundLighting(wetRoad,hardSurface)}
      #include <opaque_fragment>
    `);
  };
  return material;
}
