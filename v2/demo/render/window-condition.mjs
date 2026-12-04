export const DAMAGE_SLOT_STRIDE=16;
export const DAMAGE_GRID_FLAG=64;
export const PLAIN_WINDOW_SLOT=9;

function conditionHash(value){
  value=Math.imul(value^(value>>>16),0x7feb352d);
  value=Math.imul(value^(value>>>15),0x846ca68b);
  return (value^(value>>>16))>>>0;
}

export function windowConditionPhase(seed,edge,commercial){
  if(conditionHash(seed)%100>=(commercial?58:42))return undefined;
  return (conditionHash(seed^Math.imul(edge+1,0x9e3779b9))&7)+(commercial?8:0);
}

/** Use the same hash for a modeled opening and a window painted on the wall. */
export function windowCondition(phase,bay){
  if(phase===undefined)return 0;
  const hash=conditionHash((phase+1)*12117+bay*17311);
  const draw=hash&31;
  const damage=draw<6?1:draw<11?2:draw<17&&phase>=8?3:0;
  return damage ? damage*DAMAGE_SLOT_STRIDE+((hash>>>8)&7)/8 : 0;
}

export const windowConditionFunctions=/* glsl */`
  float zeranaWindowCondition(float phase,float bay){
    uint hash=uint(phase+1.)*12117u+uint(max(bay,0.))*17311u;
    hash=(hash^(hash>>16u))*0x7feb352du;
    hash=(hash^(hash>>15u))*0x846ca68bu;
    hash=hash^(hash>>16u);
    uint draw=hash&31u;
    float damage=draw<6u?1.:draw<11u?2.:draw<17u&&phase>=8.?3.:0.;
    return damage>0.?damage*${DAMAGE_SLOT_STRIDE}.+float((hash>>8u)&7u)/8.:0.;
  }

  float zeranaCrackDistance(vec2 p,vec2 a,vec2 b){
    vec2 axis=b-a;
    vec2 gap=p-a-axis*clamp(dot(p-a,axis)/dot(axis,axis),0.,1.);
    return dot(gap,gap);
  }

  // First component is a fracture edge, the second is absent glass or timber.
  vec2 zeranaWindowDamage(vec2 uv,vec2 aa,float encoding,vec2 meters,vec2 metricPixel,out vec3 timber){
    timber=vec3(0.);
    float kind=floor(encoding/${DAMAGE_SLOT_STRIDE}.), variant=fract(encoding)*8.;
    float pixel=clamp(max(aa.x,aa.y),.002,.08);
    if(kind>2.5){
      vec2 margin=vec2(.045,.065);
      vec2 coverage=smoothstep(margin-aa,margin+aa,min(uv,1.-uv));
      float plank=(meters.y+uv.x*(.025-.012*mod(variant,5.)))/.196;
      float joint=1.-smoothstep(.007,.025+metricPixel.y/.196,abs(fract(plank+.5)-.5));
      vec2 grainScale=vec2(.42,3.8);
      vec2 grainPixel=metricPixel*grainScale*256.;
      float mip=log2(max(1.,max(grainPixel.x,grainPixel.y)));
      vec2 grain=textureLod(zeranaBuildingGrain,meters*grainScale,mip).rg;
      float boardTone=fract((floor(plank)+variant)*.61803);
      float shade=.71+.27*grain.r+.14*grain.g+.24*boardTone;
      float span=clamp(metricPixel.x/max(.001,aa.x),.35,4.2);
      vec2 pin=vec2(min(abs(uv.x*span-.11),abs((1.-uv.x)*span-.12)),abs(fract(plank)-.49)*.196);
      float pinPixel=max(metricPixel.x,metricPixel.y);
      float nail=(1.-smoothstep(.004,.009+pinPixel,length(pin)))*(1.-smoothstep(.007,.045,pinPixel));
      timber=vec3(.255,.169,.103)*shade*mix(1.,.42,max(joint*.80,nail));
      return vec2(0.,coverage.x*coverage.y);
    }
    float signX=1.-2.*mod(variant,2.);
    vec2 p=(uv-vec2(.25+.135*mod(variant,4.),.42+.14*floor(variant/4.)))*vec2(signX,1.);
    float crack=zeranaCrackDistance(p,vec2(0.),vec2(.23,.105));
    crack=min(crack,zeranaCrackDistance(p,vec2(.23,.105),vec2(.64,.07)));
    crack=min(crack,zeranaCrackDistance(p,vec2(0.),vec2(-.21,.34)));
    crack=min(crack,zeranaCrackDistance(p,vec2(-.12,.195),vec2(-.49,.18)));
    crack=min(crack,zeranaCrackDistance(p,vec2(0.),vec2(-.13,-.39)));
    crack=min(crack,zeranaCrackDistance(p,vec2(0.),vec2(.51,-.26)));
    float edge=(1.-smoothstep(.000004,(.002+pixel)*(.002+pixel),crack))*(1.-smoothstep(.011,.062,pixel));
    if(kind<1.5)return vec2(edge,0.);
    float shape=max(max(abs(p.x+.31*p.y)-.194,abs(p.y-.20*p.x)-.24),max(
      abs(dot(p,vec2(.82,.71)))-.212,abs(dot(p,vec2(.63,-.9)))-.247));
    // Narrow alternating tips at the perimeter resemble glass left on the frame.
    float tooth=abs(fract((p.x+p.y*.41)*13.+.09*variant)-.5);
    shape+=.024*tooth;
    float missing=1.-smoothstep(-pixel,pixel,shape);
    float rim=1.-smoothstep(.0018,.005+pixel,abs(shape));
    return vec2(max(edge*(1.-missing)*.8,rim*.92),missing);
  }
`;
