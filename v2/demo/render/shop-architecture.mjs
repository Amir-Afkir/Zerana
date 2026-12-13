const PAINTED_JOINERY = [0x47695a, 0x4b6175, 0x75483e, 0x676044];
const METAL_JOINERY = [0x42494b, 0x455257, 0x565249];

/** One construction and palette for the public faces of a shop, including corners. */
export function shopArchitecture(building, seed) {
  if (building.storefrontLocale !== 'fr' || !['loire','masonry'].includes(building.profile)) return undefined;
  const { storefrontCategory: category, constructionYear } = building;
  if (category === 'bakery') return { family:'timber', frame:0x386553, fascia:0x386553 };
  if (category === 'cafe') return { family:'aluminium', frame:0x424b47, fascia:0x373f3d, awning:0x8c5452 };
  if (category !== 'books' && (seed >>> 6) % 5 === 0)
    return { family:'shutter', frame:0x575955, fascia:0x494941 };
  if (category === 'books' || constructionYear < 1948 || (seed >>> 8) % 3 !== 0) {
    const frame = PAINTED_JOINERY[(seed >>> 11) % PAINTED_JOINERY.length];
    return { family:'timber', frame, fascia:frame };
  }
  const frame = METAL_JOINERY[(seed >>> 11) % METAL_JOINERY.length];
  return { family:'aluminium', frame, fascia:frame };
}

// A shallow display volume behind the pane. Intersect its walls, floor and
// back so the shelves stay behind the glass as the player walks past.
export const shopRoomFunctions = /* glsl */`
  // The display stays readable head-on, then reflects the street in passing.
  vec2 shopGlassReflection() {
    return vec2(.14,.46);
  }

  vec3 shopDisplayRoom(vec2 aperture, vec3 eye, vec3 surfaceNormal, bool timber) {
    mat3 toWorld=transpose(mat3(viewMatrix));
    vec3 n=toWorld*surfaceNormal, intoRoom=toWorld*(-eye);
    vec3 across=normalize(cross(n,vec3(0.,1.,0.)));
    vec3 ray=vec3(dot(intoRoom,across),intoRoom.y,max(.22,-dot(intoRoom,n)));
    vec2 side=mix(vec2(-.32,-.29),vec2(1.32,1.32),step(vec2(0.),ray.xy));
    vec2 travel=abs(side-aperture)/max(abs(ray.xy),vec2(.001));
    float back=1.30/ray.z;
    float distance=min(back,min(travel.x,travel.y));
    vec2 p=aperture+ray.xy*distance;
    bool rear=back<=min(travel.x,travel.y);
    bool floorHit=travel.y<min(back,travel.x)&&ray.y<0.;
    vec3 room=rear?vec3(.175,.145,.105):vec3(.109,.095,.075);
    float light=.69+.31*smoothstep(-.25,1.30,p.y);
    // The top rail shades the recess. The sides of the reveal dim the
    // display as it turns away, without obscuring it behind the reflection.
    vec2 inset=min(aperture,1.-aperture);
    light*=.66+.34*smoothstep(.0,.13,min(inset.x,inset.y*.73));
    if(floorHit)room=vec3(.132,.095,.061)*(1.-.24*smoothstep(.43,.49,abs(fract(p.x*5.)-.5)));
    if(rear){
      vec2 edge=smoothstep(vec2(.04,-.11),vec2(.13,-.01),p);
      float stand=edge.x*edge.y*(1.-smoothstep(.88,.95,p.x))*(1.-smoothstep(timber?.77:.52,timber?.84:.62,p.y));
      float shelf=fract(p.y*(timber?3.5:2.6));
      float rail=smoothstep(.34,.48,abs(shelf-.5));
      float objects=(1.-smoothstep(.29,.43,abs(fract(p.x*7.+floor(p.y*3.5)*.24)-.5)))*
        smoothstep(.16,.27,fract(p.y*3.5))*(1.-smoothstep(.57,.74,fract(p.y*3.5)));
      float shelfShadow=1.-smoothstep(.06,.22,shelf);
      float productTint=fract(sin(floor(p.x*7.+floor(p.y*3.5)*.24)*53.17)*198.3);
      room=mix(room,vec3(.067,.045,.029),stand*(.77+.16*shelfShadow));
      room+=stand*(rail*vec3(.123,.078,.042)+objects*mix(vec3(.107,.070,.042),vec3(.181,.153,.102),productTint));
      room*=1.-.48*stand*smoothstep(.54,.89,shelf);
    }
    float displayDistance=.21/ray.z;
    vec2 display=aperture+ray.xy*displayDistance;
    if(displayDistance<distance&&display.x>.035&&display.x<.965){
      float edge=(1.-smoothstep(.41,.46,abs(display.x-.5)));
      float counter=(1.-smoothstep(.018,.028,abs(display.y-.30)))*edge;
      float itemRow=fract(display.x*6.);
      float itemSeed=fract(sin(floor(display.x*6.)*26.35)*197.2);
      float base=.324,top=base+mix(.11,.29,itemSeed);
      float neck=smoothstep(.57,.84,(display.y-base)/(top-base));
      float item=(1.-smoothstep(.30-.15*neck,.34-.15*neck,abs(itemRow-.5)))*
        smoothstep(base-.015,base,display.y)*(1.-smoothstep(top,top+.018,display.y))*edge;
      vec3 bottle=mix(vec3(.09,.12,.076),vec3(.27,.128,.052),itemSeed);
      float label=smoothstep(.345,.36,display.y)*(1.-smoothstep(.41,.43,display.y));
      room=mix(room,vec3(.22,.133,.067),counter);
      float curve=(itemRow-.5)/(.34-.15*neck);
      float glint=1.-smoothstep(.04,.26,abs(curve+.53));
      vec3 product=mix(bottle,vec3(.37,.267,.143),label*.72);
      product*=1.-.52*min(1.,curve*curve);
      product+=vec3(.14,.125,.095)*glint*(1.-.74*label);
      room=mix(room,product,item*.94);
    }
    return room*light*(1.-.21*smoothstep(0.,4.,distance));
  }
`;
