import { SCAN, scanUniforms, sampleGroundScan, sampleScan, scanNormal } from './scanned-materials.mjs';
import * as THREE from 'three';
import { LAND_COVER_TEXEL, LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';
import { skySampling } from './day-sky.mjs';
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

  float zeranaJoint(vec2 p, vec2 repeat, vec2 aa, float stagger, float width) {
    vec2 course = p * repeat;
    course.x += mod(floor(course.y), 2.0) * stagger;
    vec2 edge = abs(fract(course + .5) - .5);
    vec2 pixel = clamp(aa * repeat, vec2(.002), vec2(.23));
    vec2 gap = 1.0 - smoothstep(vec2(width), vec2(width) + pixel, edge);
    vec2 visible = 1.0 - smoothstep(vec2(.13), vec2(.46), aa * repeat);
    return max(gap.x * visible.x, gap.y * visible.y);
  }

  float zeranaPavedJoints(vec3 position, vec3 aa, vec3 weights, vec2 repeat, float stagger, float width) {
    return zeranaJoint(position.yz, repeat, aa.yz, stagger, width) * weights.x
      + zeranaJoint(position.xz, repeat, aa.xz, stagger, width) * weights.y
      + zeranaJoint(position.xy, repeat, aa.xy, stagger, width) * weights.z;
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
    if(mapped==${id('WOOD')}||mapped==${id('DIRT')})return vec2(${SCAN.forestFloor}.,2.);
    if(mapped==${id('GRASS')}||mapped==${id('SCRUB')}||mapped==${id('WETLAND')}||mapped==${id('FOOTBALL')})return vec2(${SCAN.grass}.,2.);
    return vec2(-1.,2.);
  }
`;
const COVER_GROUND = /* glsl */`
  float closeDetail = 1.0 - smoothstep(17.0, 66.0, distanceMeters);
  float macroGrain = zeranaDetail.r - .5;
  float microGrain = zeranaDetail.g - .5;
  vec3 phaseWidth = fwidth(surfacePosition);
  // Take derivatives of the continuous grain, never of the categorical mask.
  vec2 grainDerivative = vec2(dFdx(microGrain), dFdy(microGrain));
  vec3 tint = vec3(1.0 + .25 * macroGrain + .19 * microGrain);
  float coverRoughness = .95;
  float relief = .012;
  if (coverId == ${id('WOOD')}) {
    vec2 forestFloor=texture2D(zeranaDetailMap,surfacePosition.xz*.78+vec2(.31,.17)).rg;
    float moss=smoothstep(.43,.64,.65*forestFloor.r+.35*zeranaDetail.r+.09*microGrain);
    float litter=smoothstep(.39,.66,zeranaDetail.r+.21*macroGrain);
    vec3 leaves=mix(vec3(.82,.74,.66),vec3(1.25,1.02,.76),litter);
    tint=mix(leaves,vec3(.69,1.12,.70),moss) * (.88+.27*zeranaDetail.g);
    coverRoughness=mix(.98,.85,moss);
    relief=mix(.025,.037,litter);
  } else if (coverId == ${id('GRASS')} || coverId == ${id('SCRUB')}) {
    tint += macroGrain * vec3(.34, .49, .15) + microGrain * vec3(.10, .15, .08);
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
    // Repeat counts divide the ECEF origin wrap. Even counts keep the running
    // bond identical on both sides of a cell boundary and after rebasing.
    vec2 repeat = pavers ? vec2(32.0,64.0) : vec2(8.0);
    vec3 pavingWeights = weights * weights;
    pavingWeights /= pavingWeights.x + pavingWeights.y + pavingWeights.z;
    float joint = zeranaPavedJoints(surfacePosition, phaseWidth, pavingWeights,
      repeat, pavers ? .5 : 0.0, pavers ? .025 : .011);
    tint = vec3(1.0 + .17 * macroGrain + .12 * microGrain - (pavers ? .42 : .33) * joint);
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
const COVER_NORMAL = /* glsl */`
  vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
  vec3 rx = cross(dy, normal), ry = cross(normal, dx);
  float zeranaDet = dot(dx, rx);
  if (abs(zeranaDet) > 1e-12) {
    vec3 slope = (grainDerivative.x * rx + grainDerivative.y * ry) * relief;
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
  } else if (mode == 8.) {
    vec2 slab = vZeranaRoad.xy / vec2(.67, .42);
    vec2 distanceToJoint = abs(fract(slab + .5) - .5);
    vec2 slabAA = clamp(fwidth(slab), vec2(.002), vec2(.18));
    vec2 limits = smoothstep(vec2(.013), vec2(.013) + slabAA, distanceToJoint);
    float nearby = 1.0 - smoothstep(20.0, 45.0, distanceMeters);
    float stoneTint=.89+.20*fract(sin(dot(floor(slab+.5),vec2(23.37,7.37)))*1291.317);
    diffuseColor.rgb *= mix(1.0, (.72 + .28 * min(limits.x, limits.y))*stoneTint, nearby);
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

  // Square slabs on the sidewalk, a lighter border at the asphalt seam.
  vec2 slabs = grid * axisMetric * 1.75;
  vec2 mortarDistance = abs(fract(slabs + .5) - .5);
  vec2 mortarAA = clamp(fwidth(slabs), vec2(.005), vec2(.23));
  vec2 joint = smoothstep(vec2(.017), vec2(.017) + mortarAA, mortarDistance);
  float curb = 1.0 - smoothstep(.13 - edgeAA, .20 + edgeAA, abs(edge));
  vec3 slab = vec3(.37, .36, .327) * (.85 + .30 * zeranaDetail.r + .13 * zeranaDetail.g);
  slab *= mix(.72, 1.0, min(joint.x, joint.y));
  slab = mix(slab, vec3(.52, .49, .42), curb * .72);
  diffuseColor.rgb = mix(diffuseColor.rgb, slab, max(pavement, frontage.r));
  vec3 driveway = vec3(.245,.224,.194) * (.81 + .26 * zeranaDetail.r + .18 * zeranaDetail.g);
  diffuseColor.rgb = mix(diffuseColor.rgb, driveway, frontage.g);
`;

/** Project in ECEF for stable depth and phase at boundaries and floating-origin
 * rebases. The anchor translation is reduced modulo the texture repeat before
 * conversion to Float32. No Earth-size position enters the shader. */
export function addSurfaceDetail(material, detail, anchor, kind, district = null, cover = null, scans = null, courts = null, sky = null, parking = null) {
  const sport = cover && courts;
  const road = kind === 'road' || kind === 'district-road';
  const earthBank = kind === 'shore-earth';
  const retaining = kind === 'retaining-wall';
  const shore = kind === 'shore-wall' || earthBank;
  const wetRoad = road && sky;
  const scanned = scans && (road || cover || district || shore || retaining);
  const scanSample = cover ? sampleGroundScan :
    shore ? sampleScan.replace('if(scanWeight>0.)','scanWeight*=.42; if(scanWeight>0.)') : sampleScan;
  const scanColor = scanned ? /* glsl */`
    // ECEF phase is shared across cells. Sample the dominant plane at metre scale.
    vec2 projected = weights.x > max(weights.y,weights.z) ? vZeranaPosition.yz :
      weights.y > weights.z ? vZeranaPosition.xz : vZeranaPosition.xy;
    float scanLayer=${SCAN.asphalt}., scanPeriod=${road ? '2.7' : '4.'};
    ${road ? `
      if(concrete){scanLayer=${SCAN.concrete}.; scanPeriod=2.;}
      if(stoneSetts||settFrontage){scanLayer=${SCAN.pavers}.; scanPeriod=1.48;}
      if(earth||ballast){scanLayer=${SCAN.gravel}.; scanPeriod=3.;}
      if(stoneWall){scanLayer=${SCAN.stone}.; scanPeriod=4.;}
    ` : shore || retaining ? `
      scanLayer=${retaining?SCAN.concrete:earthBank?SCAN.forestFloor:SCAN.stone}.; scanPeriod=${earthBank||retaining?'2.':'4.'};
    ` : district ? `
      scanLayer=${SCAN.grass}.; scanPeriod=2.;
      if(soil>.40) scanLayer=${SCAN.forestFloor}.;
      if(max(pavement,frontage.r)>.54) scanLayer=${SCAN.pavers}.;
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
  const { ecefToEnu: r, ecef } = anchor;
  const basis = new THREE.Matrix3().set(r[0], r[6], -r[3], r[1], r[7], -r[4], r[2], r[8], -r[5]);
  const offset = new THREE.Vector3(
    wrap(ecef.xMeters, PERIOD_METERS), wrap(ecef.yMeters, PERIOD_METERS), wrap(ecef.zMeters, PERIOD_METERS));
  const roadOffset=road ? new THREE.Vector3(
    wrap(ecef.xMeters,128)-offset.x,wrap(ecef.yMeters,128)-offset.y,wrap(ecef.zMeters,128)-offset.z) : null;

  material.customProgramCacheKey = () => `zerana-surface-detail-v20/${!!scanned}/${kind}/${paths ? 'paths' : ''}/${cover ? 'cover' : ''}/${!!sport}/${!!wetRoad}/${!!parking}`;
  material.onBeforeCompile = shader => {
    if(scanned)Object.assign(shader.uniforms,scans.uniforms);
    if(wetRoad)Object.assign(shader.uniforms,sky.uniforms);
    if(road)shader.uniforms.zeranaRoadOffset={value:roadOffset};
    shader.uniforms.zeranaDetailMap = { value: detail };
    shader.uniforms.zeranaBasis = { value: basis };
    shader.uniforms.zeranaOffset = { value: offset };
    if (cover) shader.uniforms.zeranaCover = { value: cover };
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
      ${wetRoad ? skySampling : ''}
      ${road||shore ? bankWeathering : ''}
      uniform sampler2D zeranaDetailMap;
      varying vec3 vZeranaPosition;
      varying vec3 vZeranaNormal;
      ${cover ? 'varying float vZeranaSlope;' : ''}
      ${road ? 'varying vec3 vZeranaRoad; varying float vZeranaRoadUp; uniform vec3 zeranaRoadOffset;' : ''}
      ${tileUv ? 'varying vec2 vZeranaTileUv;' : ''}
      ${cover ? COVER_FUNCTIONS : ''}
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
      vec3 weights = pow(abs(normalize(vZeranaNormal)), vec3(4.0));
      weights /= weights.x + weights.y + weights.z;
      ${road?'vec4':'vec3'} zeranaDetail = texture2D(zeranaDetailMap, surfacePosition.yz)${road?'':'.rgb'} * weights.x;
      zeranaDetail += texture2D(zeranaDetailMap, surfacePosition.xz)${road?'':'.rgb'} * weights.y;
      zeranaDetail += texture2D(zeranaDetailMap, surfacePosition.xy)${road?'':'.rgb'} * weights.z;
      float distanceMeters = length(vViewPosition);
      ${cover ? `float coverId,coverInfluence,coverMoisture;
        vec3 coverBlend;
        diffuseColor.rgb*=zeranaGroundCover(vZeranaTileUv,zeranaDetail.rg,1.-smoothstep(17.,66.,distanceMeters),coverId,coverInfluence,coverMoisture,coverBlend);` : ''}
      ${road ? ROAD_CLASSIFICATION(kind==='district-road') : ''}
      ${district ? '' : scanColor}
      ${appearance}
      ${district ? scanColor : ''}
      ${sport ? sportPaint : ''}
      ${parking ? parkingPaint : ''}
      ${road ? roadWear : ''}
      ${wetRoad ? roadWetness : ''}
    `);
    if (cover) shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', /* glsl */`
      #include <roughnessmap_fragment>
      roughnessFactor *= coverRoughness;
    `).replace('#include <normal_fragment_maps>', /* glsl */`
      #include <normal_fragment_maps>
      ${COVER_NORMAL}
    `);
    if(scanned){
      // Append after the existing cover roughness and normal adjustments.
      const rough = cover ? 'roughnessFactor *= coverRoughness;' : '#include <roughnessmap_fragment>';
      const normals = cover ? COVER_NORMAL : '#include <normal_fragment_maps>';
      shader.fragmentShader=shader.fragmentShader.replace(rough,rough+'\nroughnessFactor=mix(roughnessFactor,max(.45,scanSurface.b),scanWeight*.8);')
        .replace(normals,normals+'\n'+scanNormal);
    }
    if(shore||road)shader.fragmentShader=shader.fragmentShader.replace('#include <metalnessmap_fragment>',`
      #include <metalnessmap_fragment>
      roughnessFactor=mix(roughnessFactor,.53,${shore?'weathering.x':'quayFilm'}*.68);
      ${road?'if(steelRail) roughnessFactor=.43;':''}
    `);
    if(wetRoad){
      const currentNormals=scanned ? scanNormal : '#include <normal_fragment_maps>';
      shader.fragmentShader=shader.fragmentShader.replace(currentNormals,`${currentNormals}
        normal = normalize(mix(normal,nonPerturbedNormal,pooling*.67));
      `).replace('#include <metalnessmap_fragment>',`#include <metalnessmap_fragment>
        roughnessFactor = mix(roughnessFactor,.23,pooling*.88+damp*.10);
      `).replace('#include <opaque_fragment>',`
        if (pooling>.03 || damp>.15){
          vec3 eye=normalize(vViewPosition);
          vec3 waterNormal=normalize(mix(nonPerturbedNormal,normal,.25));
          vec3 ray=inverseTransformDirection(reflect(-eye,waterNormal),viewMatrix);
          vec3 reflected=sampleStreetSky(ray);
          float grazing=pow(1.-clamp(dot(waterNormal,eye),0.,1.),5.);
          float exposure=1.-.52*districtSkyNight;
          float sheen=pooling*(.048+.34*grazing)+damp*(.015+.043*grazing);
          outgoingLight=mix(outgoingLight,reflected,exposure*sheen);
        }
        #include <opaque_fragment>
      `);
    }
  };
  return material;
}
