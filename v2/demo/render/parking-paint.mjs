import { LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { PARKING_PAINT } from '../../src/generation/environment/parking-layout.ts';

const { maxRowsPerCell, valuesPerRow, bayWidth } = PARKING_PAINT;

export function parkingPaintUniforms(rows) {
  const transforms = new Float32Array(maxRowsPerCell * valuesPerRow);
  transforms.set(rows);
  return { zeranaParkingCount: { value: rows.length / valuesPerRow }, zeranaParkingRows: { value: transforms } };
}

export const parkingPaintFunctions = /* glsl */`
  uniform int zeranaParkingCount;
  uniform vec4 zeranaParkingRows[${maxRowsPerCell * valuesPerRow / 4}];

  float zeranaParkingStroke(float distance, float pixel) {
    const float halfStroke = .052;
    return clamp((halfStroke + pixel - distance) / (2. * pixel), 0., 1.)
      - clamp((pixel - halfStroke - distance) / (2. * pixel), 0., 1.);
  }
`;

export const parkingPaint = /* glsl */`
  vec2 parkingDx = dFdx(vZeranaTileUv), parkingDy = dFdy(vZeranaTileUv);
  if (distanceMeters < 85. && vZeranaSlope > .68 &&
      (coverId == ${LAND_SURFACE_IDS.ASPHALT}. || coverId == ${LAND_SURFACE_IDS.CONCRETE}. || coverId == ${LAND_SURFACE_IDS.PAVERS}.)) {
    float paint = 0.;
    vec3 uv = vec3(1., vZeranaTileUv);
    for (int i = 0; i < ${maxRowsPerCell}; ++i) {
      if (i >= zeranaParkingCount) break;
      vec4 along = zeranaParkingRows[2 * i], across = zeranaParkingRows[2 * i + 1];
      vec2 p = vec2(dot(along.xyz, uv), dot(across.xyz, uv));
      vec2 size = vec2(along.w, across.w);
      if (any(lessThan(p, vec2(-.45))) || any(greaterThan(p, size + .45))) continue;
      vec2 dx = vec2(dot(along.yz, parkingDx), dot(across.yz, parkingDx));
      vec2 dy = vec2(dot(along.yz, parkingDy), dot(across.yz, parkingDy));
      vec2 pixel = clamp(.5 * (abs(dx) + abs(dy)), vec2(.004), vec2(.39));
      float separator = clamp(floor(p.x / ${bayWidth} + .5) * ${bayWidth}, 0., size.x);
      float divider = zeranaParkingStroke(abs(p.x - separator), pixel.x)
        * smoothstep(-pixel.y, pixel.y, p.y) * (1. - smoothstep(size.y - pixel.y, size.y + pixel.y, p.y));
      float back = zeranaParkingStroke(abs(p.y - size.y), pixel.y)
        * smoothstep(-pixel.x, pixel.x, p.x) * (1. - smoothstep(size.x - pixel.x, size.x + pixel.x, p.x));
      paint = max(paint, max(divider, back));
    }
    paint *= (1. - smoothstep(48., 85., distanceMeters)) * smoothstep(.68, .87, vZeranaSlope);
    float wear = smoothstep(.18, .64, .62 * zeranaDetail.g + .38 * zeranaDetail.r);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.79, .76, .68), paint * mix(.43, .86, wear));
  }
`;
