import * as THREE from 'three';
import { SPORT_COURTS } from '../../src/generation/environment/sport-court.ts';

export function sportPaintUniforms({mask,layouts}, size, own) {
  const texture = new THREE.DataTexture(mask, size, size, THREE.RedFormat);
  texture.name = 'terrain-sport-court-ownership';
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  own(texture);
  const transforms = new Float32Array(SPORT_COURTS.maxPerCell * SPORT_COURTS.valuesPerCourt);
  transforms.set(layouts);
  return { zeranaCourtMask: {value:texture}, zeranaCourtData: {value:transforms} };
}

export const sportPaintFunctions = /* glsl */`
  uniform sampler2D zeranaCourtMask;
  uniform vec4 zeranaCourtData[${SPORT_COURTS.maxPerCell * SPORT_COURTS.valuesPerCourt / 4}];

  float zeranaCourtSegment(vec2 p, vec2 a, vec2 b) {
    vec2 ab = b - a;
    return length(p - a - clamp(dot(p-a, ab) / dot(ab, ab), 0., 1.) * ab);
  }

  float zeranaCourtBox(vec2 p, float depth, float halfWidth) {
    return min(zeranaCourtSegment(p, vec2(0.,halfWidth), vec2(depth,halfWidth)),
      zeranaCourtSegment(p, vec2(depth,0.), vec2(depth,halfWidth)));
  }

  // Distances to football lines in a standard 105 x 68 m reference layout.
  float zeranaFootballPaint(vec2 p, vec2 end, vec2 halfCourt) {
    float d = min(zeranaCourtBox(end,16.5,20.16), zeranaCourtBox(end,5.5,9.16));
    vec2 spot = end - vec2(11.,0.);
    d = min(d, max(0., length(spot) - .11));
    if (end.x >= 16.5) d = min(d, abs(length(spot) - 9.15));
    d = min(d, abs(length(vec2(end.x,halfCourt.y-p.y)) - 1.));
    return min(d, min(abs(length(p) - 9.15), max(0.,length(p) - .11)));
  }

  // The three-point arc joins the straight corners 0.90 m from each sideline.
  float zeranaBasketPaint(vec2 p, vec2 end) {
    float d = zeranaCourtBox(end,5.8,2.45);
    const float radius = 6.75;
    const float side = 6.6;
    const float join = 1.575 + sqrt(radius*radius-side*side);
    vec2 hoop = end - vec2(1.575,0.);
    if (end.x >= join) d = min(d, abs(length(hoop) - radius));
    d = min(d, zeranaCourtSegment(end,vec2(0.,side),vec2(join,side)));
    if (end.x >= 5.8) d = min(d, abs(length(end - vec2(5.8,0.)) - 1.8));
    if (hoop.x >= 0.) d = min(d, abs(length(hoop) - 1.30));
    return min(d, abs(length(p) - 1.8));
  }

  float zeranaTennisPaint(vec2 p, vec2 end, float halfLength) {
    float d = zeranaCourtSegment(p,vec2(0.,4.115),vec2(halfLength,4.115));
    d = min(d, zeranaCourtSegment(p,vec2(6.4,0.),vec2(6.4,4.115)));
    d = min(d, zeranaCourtSegment(p,vec2(0.),vec2(6.4,0.)));
    return min(d, zeranaCourtSegment(end,vec2(0.),vec2(.1,0.)));
  }
`;

export const sportPaint = /* glsl */`
  vec2 courtDx = dFdx(vZeranaTileUv), courtDy = dFdy(vZeranaTileUv);
  int courtId = int(floor(texture2D(zeranaCourtMask, vZeranaTileUv).r * 255. + .5));
  if (courtId > 0 && distanceMeters < 330. && vZeranaSlope > .68) {
    int index = (courtId - 1) * 3;
    vec4 along = zeranaCourtData[index], across = zeranaCourtData[index+1], courtSpec = zeranaCourtData[index+2];
    vec3 uv = vec3(1.,vZeranaTileUv);
    vec2 halfCourt = vec2(along.w, across.w);
    vec2 p = abs(vec2(dot(along.xyz,uv), dot(across.xyz,uv)) / courtSpec.y);
    if (all(lessThanEqual(p,halfCourt + .20))) {
      vec2 end = vec2(halfCourt.x-p.x,p.y);
      float border = min(zeranaCourtSegment(p,vec2(halfCourt.x,0.),halfCourt),
        zeranaCourtSegment(p,vec2(0.,halfCourt.y),halfCourt));
      float d = border;
      if (courtSpec.x < 2.5) {
        d = min(d, zeranaCourtSegment(p,vec2(0.),vec2(0.,halfCourt.y)));
        d = min(d, courtSpec.x < 1.5 ? zeranaFootballPaint(p,end,halfCourt) : zeranaBasketPaint(p,end));
      } else if (courtSpec.x < 3.5) {
        d = min(d, zeranaTennisPaint(p,end,halfCourt.x));
      } else {
        d = min(d, zeranaCourtSegment(p,vec2(0.),vec2(0.,halfCourt.y)));
        d = min(d, zeranaCourtSegment(p,vec2(3.,0.),vec2(3.,halfCourt.y)));
      }
      vec2 dx = vec2(dot(along.yz,courtDx), dot(across.yz,courtDx));
      vec2 dy = vec2(dot(along.yz,courtDy), dot(across.yz,courtDy));
      float pixel = max(.004,.5 * max(length(dx),length(dy)));
      float halfStroke = .5 * courtSpec.z, metres = max(d,max(p.x-halfCourt.x,p.y-halfCourt.y)) * courtSpec.y;
      // Integrate a thin paint stripe across a pixel instead of thickening
      // subpixel marks. This prevents sparkle and retains their real widths.
      float paint = clamp((halfStroke + pixel - metres) / (2.*pixel),0.,1.)
        - clamp((pixel - halfStroke - metres) / (2.*pixel),0.,1.);
      paint *= (1. - smoothstep(165.,330.,distanceMeters)) * smoothstep(.68,.87,vZeranaSlope);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.88,.86,.78) * (.92 + .08 * zeranaDetail.g), paint * .94);
    }
  }
`;
