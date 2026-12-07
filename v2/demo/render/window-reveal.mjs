export const windowRevealFunctions = /* glsl */`
  // Trace from the wall opening towards the sash, in bay and storey units.
  vec2 windowRecessOffset(vec3 normal, vec3 eye, vec2 baysPerMeter, float depth) {
    vec3 up = viewMatrix[1].xyz;
    vec3 along = cross(normal, up);
    vec2 shift = -depth * vec2(dot(eye, along), dot(eye, up)) / max(.09, dot(eye, normal));
    return clamp(shift * baysPerMeter, vec2(-.45), vec2(.45));
  }

  float windowOpeningMask(vec2 point, vec2 halfSize, vec2 aa) {
    vec2 axis = smoothstep(-aa, aa, halfSize - abs(point));
    return axis.x * axis.y;
  }

  vec3 windowJambColor(vec3 wall, vec2 rear, vec2 halfSize) {
    vec2 edge = abs(rear) / max(halfSize, vec2(.01));
    // The sill catches light while the lintel shades the top of the recess.
    float sill = step(edge.x, edge.y) * float(rear.y < 0.);
    return wall * mix(.37, .82, sill);
  }
`;
