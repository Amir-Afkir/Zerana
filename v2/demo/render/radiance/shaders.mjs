import { SIZE, VOXEL } from './voxels.mjs';

export const LEVELS=[
  {size:[16,8,16],azimuth:4,elevation:2,range:[0,4.2]},
  {size:[8,4,8],azimuth:8,elevation:4,range:[4.2,12]},
  {size:[4,2,4],azimuth:16,elevation:8,range:[12,36]},
];
export const PROBE_WIDTH=256;
export const LIGHT_LIMIT=6;
export const FIELD_TILES=4;
export const VOXEL_TILES=8;
export const FIELD_WIDTH=LEVELS[0].size[0]*FIELD_TILES;
export const FIELD_BAND=LEVELS[0].size[1]*LEVELS[0].size[2]/FIELD_TILES;
export const MEDIUM_SLICES=9;
const vec=(type,array)=>type+'('+array.join(',')+')';

export const fullscreenVertex=/* glsl */`
  void main() { gl_Position=vec4(position.xy,0.,1.); }
`;

const grid=/* glsl */`
  const ivec3 rcVoxelSize=${vec('ivec3',SIZE)};
  const vec3 rcExtent=vec3(rcVoxelSize)*${VOXEL};
  const float rcCell=${VOXEL};
  uniform vec3 rcOrigin;
  uniform highp sampler3D rcNormals;
  bool rcInside(ivec3 p) {
    return all(greaterThanEqual(p,ivec3(0))) && all(lessThan(p,rcVoxelSize));
  }
  ivec2 rcVoxelPixel(ivec3 p){
    return ivec2(p.x+(p.z%${VOXEL_TILES})*rcVoxelSize.x,p.y+(p.z/${VOXEL_TILES})*rcVoxelSize.y);
  }
  vec2 rcBoxInterval(vec3 p,vec3 d){
    vec3 divisor=mix(vec3(-1.),vec3(1.),step(vec3(0.),d))*max(abs(d),vec3(.00001));
    vec3 a=(rcOrigin-p)/divisor, b=(rcOrigin+rcExtent-p)/divisor;
    vec3 mn=min(a,b), mx=max(a,b);
    return vec2(max(max(mn.x,mn.y),mn.z), min(min(mx.x,mx.y),mx.z));
  }
  // Amanatides-Woo traversal, clipped to one interval owned by this cascade.
  bool rcTrace(vec3 p,vec3 d,float start,float end,int skip,out ivec3 hit){
    vec2 span=rcBoxInterval(p,d);
    float t=max(start,span.x)+.001, limit=min(end,span.y);
    if(t>=limit)return false;
    vec3 voxel=(p+d*t-rcOrigin)/rcCell;
    ivec3 cell=clamp(ivec3(floor(voxel)),ivec3(0),rcVoxelSize-1);
    ivec3 stepAxis=ivec3(mix(vec3(-1.),vec3(1.),step(vec3(0.),d)));
    vec3 delta=rcCell/max(abs(d),vec3(.00001));
    vec3 edge=mix(vec3(cell),vec3(cell+1),step(vec3(0.),d));
    vec3 next=t+abs(edge-voxel)*delta;
    for(int i=0;i<80;i++){
      if(!rcInside(cell)||t>=limit)break;
      if(i>=skip && texelFetch(rcNormals,cell,0).a>.1){hit=cell;return true;}
      t=min(next.x,min(next.y,next.z));
      ivec3 mask=ivec3(lessThanEqual(next,vec3(t+.00002)));
      cell+=stepAxis*mask;
      next+=vec3(mask)*delta;
    }
    return false;
  }
`;

const field=/* glsl */`
  const ivec3 rcFineSize=${vec('ivec3',LEVELS[0].size)};
  vec3 rcProbeCoordinates(vec3 p,ivec3 size){
    return (p-rcOrigin)/rcExtent*vec3(size)-.5;
  }
  vec3 rcFieldPlane(sampler2D image, vec2 xy,int z,int coeff){
    float tileX=float((z%${FIELD_TILES})*rcFineSize.x);
    float tileY=float((z/${FIELD_TILES})*rcFineSize.y+coeff*${FIELD_BAND});
    vec2 uv=(vec2(tileX,tileY)+xy+.5)/vec2(float(${FIELD_WIDTH}),float(${FIELD_BAND*5}));
    return texture(image,uv).rgb;
  }
  vec3 rcField(sampler2D image,vec3 p,int coeff){
    vec3 c=clamp(rcProbeCoordinates(p,rcFineSize),vec3(0.),vec3(rcFineSize-1));
    int z=int(c.z);
    return mix(rcFieldPlane(image,c.xy,z,coeff),rcFieldPlane(image,c.xy,min(z+1,rcFineSize.z-1),coeff),fract(c.z));
  }
  vec3 rcIncident(sampler2D image,vec3 p,vec3 direction,float lobe) {
    vec3 moment=rcField(image,p,1)*direction.x+rcField(image,p,2)*direction.y+rcField(image,p,3)*direction.z;
    return max(vec3(0.),rcField(image,p,0)+lobe*moment);
  }
`;

const lights=/* glsl */`
  const int rcMaxLights=${LIGHT_LIMIT};
  uniform int rcLightCount;
  uniform vec4 rcLightPosition[rcMaxLights],rcLightDirection[rcMaxLights],rcLightColor[rcMaxLights],rcLightFalloff[rcMaxLights];
  vec3 rcDirect(vec3 p,vec3 n,bool twoSided,bool volume) {
    vec3 sum=vec3(0.);
    for(int i=0;i<rcMaxLights;i++){
      if(i>=rcLightCount)break;
      vec4 source=rcLightPosition[i],axis=rcLightDirection[i],falloff=rcLightFalloff[i];
      vec3 delta=source.xyz-p;
      float distance=max(length(delta),.001), reach=falloff.x, intensity=axis.w;
      vec3 L=delta/distance;
      if(source.w<.5){L=-axis.xyz;distance=32.;}
      else{
        intensity/=pow(max(distance,.45),falloff.y);
        if(reach>0.)intensity*=pow(max(1.-pow(distance/reach,4.),0.),2.);
        if(source.w>1.5){
          float cosTheta=dot(-L,axis.xyz);
          intensity*=smoothstep(falloff.z,max(falloff.z+.0001,falloff.w),cosTheta);
        }
      }
      float cosine=volume?1.:(twoSided?abs(dot(n,L)):max(0.,dot(n,L)));
      float weight=intensity*cosine;
      if(weight<.003)continue;
      ivec3 hit;
      if(rcTrace(p,L,volume?.01:rcCell*.51,distance-rcCell*.32,volume?0:1,hit))continue;
      sum+=rcLightColor[i].rgb*min(weight,18.);
    }
    return sum;
  }
`;

const directions=/* glsl */`
  const float rcTau=6.28318530718;
  vec3 rcDirection(ivec2 d,int azimuth,int elevation){
    float a=rcTau*(float(d.x)+.5)/float(azimuth);
    float y=(float(d.y)+.5)*2./float(elevation)-1.;
    float r=sqrt(1.-y*y);
    return vec3(r*cos(a),y,r*sin(a));
  }
  ivec2 rcAddress(ivec3 p,ivec3 size,ivec2 d,int azimuth,int elevation){
    int i=d.x+azimuth*d.y+azimuth*elevation*(p.x+size.x*(p.y+size.y*p.z));
    return ivec2(i%${PROBE_WIDTH},i/${PROBE_WIDTH});
  }
  vec4 rcReadProbe(sampler2D image,vec3 p,ivec3 size,ivec2 d,int azimuth,int elevation){
    vec3 c=clamp(rcProbeCoordinates(p,size),vec3(0.),vec3(size-1));
    ivec3 a=ivec3(floor(c)),b=min(a+1,size-1);
    vec3 k=fract(c);
    vec4 result=vec4(0.);
    for(int z=0;z<2;z++)for(int y=0;y<2;y++)for(int x=0;x<2;x++){
      ivec3 corner=ivec3(x==0?a.x:b.x,y==0?a.y:b.y,z==0?a.z:b.z);
      float w=(x==0?1.-k.x:k.x)*(y==0?1.-k.y:k.y)*(z==0?1.-k.z:k.z);
      result+=w*texelFetch(image,rcAddress(corner,size,d,azimuth,elevation),0);
    }
    return result;
  }
`;

export const injectFragment=/* glsl */`
  ${grid}${field}${lights}
  uniform highp sampler3D rcAlbedo,rcEmission;
  uniform sampler2D rcPrevious;
  uniform bool rcHasHistory;
  out vec4 result;
  void main(){
    ivec2 px=ivec2(gl_FragCoord.xy);
    ivec3 cell=ivec3(px.x%rcVoxelSize.x,px.y%rcVoxelSize.y,px.x/rcVoxelSize.x+${VOXEL_TILES}*(px.y/rcVoxelSize.y));
    vec4 surface=texelFetch(rcNormals,cell,0);
    if(surface.a<.1){result=vec4(0.);return;}
    vec3 p=rcOrigin+(vec3(cell)+.5)*rcCell;
    vec3 n=normalize(surface.rgb*2.-1.);
    vec4 albedo=texelFetch(rcAlbedo,cell,0);
    vec3 emitter=texelFetch(rcEmission,cell,0).rgb;
    vec3 direct=rcDirect(p,n,surface.a>.9,false)*.31831;
    vec3 indirect=vec3(0.);
    if(rcHasHistory){
      indirect=rcIncident(rcPrevious,p+n*rcCell,n,2.);
      if(surface.a>.9)indirect=.5*(indirect+rcIncident(rcPrevious,p-n*rcCell,-n,2.));
    }
    result=vec4(emitter*emitter*16.+albedo.rgb*(1.-albedo.a)*(direct+.65*indirect),1.);
  }
`;

export function cascadeFragment(level){
  const {size,azimuth,elevation,range}=LEVELS[level], upper=LEVELS[level+1];
  return /* glsl */`
    ${grid}${field}${directions}
    uniform sampler2D rcUpper,rcInjected,rcPrevious;
    uniform highp sampler3D rcAlbedo,rcEmission;
    uniform bool rcHasHistory;
    out vec4 result;
    void main(){
      const ivec3 size=${vec('ivec3',size)};
      const int az=${azimuth},el=${elevation};
      ivec2 px=ivec2(gl_FragCoord.xy);
      int i=px.x+px.y*${PROBE_WIDTH};
      ivec2 d=ivec2(i%az,(i/az)%el);
      i/=az*el;
      if(i>=size.x*size.y*size.z){result=vec4(0.);return;}
      ivec3 p=ivec3(i%size.x,(i/size.x)%size.y,i/(size.x*size.y));
      vec3 origin=rcOrigin+(vec3(p)+.5)*rcExtent/vec3(size);
      vec3 direction=rcDirection(d,az,el);
      ivec3 hit;
      bool found=rcTrace(origin,direction,${range[0].toFixed(2)},${range[1].toFixed(2)},0,hit);
      if(found){
        vec3 radiance=texelFetch(rcInjected,rcVoxelPixel(hit),0).rgb;
        if(rcHasHistory){
          vec3 n=normalize(texelFetch(rcNormals,hit,0).rgb*2.-1.);
          n=dot(direction,n)>0.?-n:n;
          vec3 world=rcOrigin+(vec3(hit)+.5)*rcCell+n*rcCell;
          vec4 material=texelFetch(rcAlbedo,hit,0);
          float rough=texelFetch(rcEmission,hit,0).a;
          vec3 F0=mix(vec3(.04),material.rgb,material.a);
          radiance+=.6*F0*rcIncident(rcPrevious,world,reflect(direction,n),mix(2.8,1.4,rough));
        }
        result=vec4(radiance,0.);
        return;
      }
      ${upper?/* glsl */`
        vec4 farther=vec4(0.);
        const ivec3 upperSize=${vec('ivec3',upper.size)};
        for(int y=0;y<2;y++)for(int x=0;x<2;x++)
          farther+=rcReadProbe(rcUpper,origin,upperSize,2*d+ivec2(x,y),${upper.azimuth},${upper.elevation});
        result=farther*.25;
      `:'result=vec4(0.,0.,0.,1.);'}
    }
  `;
}

export const resolveFragment=/* glsl */`
  ${grid}${field}${lights}${directions}
  uniform sampler2D rcNear;
  out vec4 result;
  void main(){
    ivec2 px=ivec2(gl_FragCoord.xy);
    int band=px.y/${FIELD_BAND}, row=px.y%${FIELD_BAND};
    ivec3 probe=ivec3(px.x%rcFineSize.x,row%rcFineSize.y,
      px.x/rcFineSize.x+${FIELD_TILES}*(row/rcFineSize.y));
    vec3 sum=vec3(0.);
    for(int y=0;y<2;y++)for(int x=0;x<4;x++){
      vec3 direction=rcDirection(ivec2(x,y),4,2);
      float weight=band>=1&&band<=3?direction[band-1]:1.;
      sum+=weight*texelFetch(rcNear,rcAddress(probe,rcFineSize,ivec2(x,y),4,2),0).rgb;
    }
    sum*=.125;
    if(band==4){
      vec3 p=rcOrigin+(vec3(probe)+.5)*rcExtent/vec3(rcFineSize);
      sum+=.24*rcDirect(p,vec3(0.),false,true);
    }
    result=vec4(sum,1.);
  }
`;

const coverage=/* glsl */`
  float rcCoverage(vec3 p){
    vec3 rel=p-rcOrigin, edge=min(rel,rcExtent-rel);
    return smoothstep(.10,3.,min(edge.x,min(edge.y,edge.z)));
  }
`;

export const mediumFragment=/* glsl */`
  ${grid}${field}${coverage}
  uniform sampler2D rcSolution;
  uniform mat4 rcClipToWorld;
  uniform vec3 rcVolumeEye;
  uniform vec2 rcMediumSize;
  uniform int rcMediumSteps;
  uniform float rcGround,rcMedium;
  out vec4 result;
  void main(){
    float rows=rcMediumSize.y;
    vec2 uv=vec2(gl_FragCoord.x/rcMediumSize.x,mod(gl_FragCoord.y,rows)/rows);
    float index=floor(gl_FragCoord.y/rows);
    float depth=3.75*(pow(9.,index/float(${MEDIUM_SLICES-1}))-1.);
    vec4 far=rcClipToWorld*vec4(uv*2.-1.,1.,1.);
    vec3 eye=rcVolumeEye, direction=normalize(far.xyz/far.w-eye);
    vec2 span=rcBoxInterval(eye,direction);
    float a=max(0.,span.x), b=min(depth,span.y);
    if(b<=a){result=vec4(0.,0.,0.,1.);return;}
    float ds=(b-a)/float(rcMediumSteps), visibility=1.;
    vec3 scatter=vec3(0.);
    for(int i=0;i<4;i++){
      if(i>=rcMediumSteps)break;
      vec3 p=eye+direction*(a+ds*(float(i)+.5));
      float density=rcMedium*exp(-max(0.,p.y-rcGround)*.29)*rcCoverage(p);
      float absorbed=1.-exp(-density*ds);
      scatter+=visibility*absorbed*rcField(rcSolution,p,4);
      visibility*=1.-absorbed;
    }
    result=vec4(scatter,visibility);
  }
`;

export const screenCommon=/* glsl */`
  uniform sampler2D rcVolumeAtlas;
  uniform mat4 rcVolumeProjection;
  uniform vec3 rcVolumeEye;
  uniform vec2 rcMediumSize;
  uniform float rcWeight,rcVolumeReady;
  vec4 rcVolumeSlice(vec2 uv,float index){
    vec2 size=rcMediumSize;
    vec2 pixel=clamp(uv*size,vec2(.5),size-.5)+vec2(0.,index*size.y);
    return texture(rcVolumeAtlas,pixel/vec2(size.x,size.y*float(${MEDIUM_SLICES})));
  }
  vec3 rcVolume(vec3 color,vec3 eye,vec3 direction,float depth){
    if(rcWeight<=0.||rcVolumeReady<=0.||distance(eye,rcVolumeEye)>.01)return color;
    vec4 clip=rcVolumeProjection*vec4(direction,0.);
    if(clip.w<=0.)return color;
    vec2 uv=clip.xy/clip.w*.5+.5;
    float slice=log(1.+clamp(depth,0.,30.)/3.75)*float(${MEDIUM_SLICES-1})/log(9.);
    float low=floor(slice),high=min(low+1.,float(${MEDIUM_SLICES-1}));
    vec4 fog=mix(rcVolumeSlice(uv,low),rcVolumeSlice(uv,high),fract(slice));
    return mix(color,color*fog.a+fog.rgb,rcWeight);
  }
`;

export const surfaceLighting=/* glsl */`
  ${grid}${field}${coverage}${screenCommon}
  uniform sampler2D rcSolution,rcSurfaceRadiance;
  void rcIndirect(vec3 p,vec3 n,vec3 eye,vec3 diffuseColor,vec3 f0,float f90,float rough,
      inout vec3 diffuseLight,inout vec3 specularLight){
    if(rcWeight<=0.)return;
    float coverage=rcCoverage(p)*rcWeight;
    if(coverage<=0.)return;
    vec3 sampleAt=p+n*rcCell*.87;
    vec3 viewDir=normalize(eye-p);
    vec3 reflected=reflect(-viewDir,n);
    vec3 mean=rcField(rcSolution,sampleAt,0);
    mat3 moment=mat3(rcField(rcSolution,sampleAt,1),rcField(rcSolution,sampleAt,2),rcField(rcSolution,sampleAt,3));
    vec3 diffuse=max(vec3(0.),mean+2.*(moment*n));
    vec3 glossy=max(vec3(0.),mean+mix(2.8,.7,rough)*(moment*reflected));
    if(rough<.48){
      ivec3 hit;
      vec3 q=p+n*rcCell*.67;
      if(rcTrace(q,reflected,rcCell*.47,9.,1,hit))
        glossy=mix(texelFetch(rcSurfaceRadiance,rcVoxelPixel(hit),0).rgb,glossy,.27+.73*smoothstep(.15,.48,rough));
    }
    vec3 fresnel=mix(f0,vec3(f90),pow(1.-clamp(dot(n,viewDir),0.,1.),5.));
    diffuseLight+=coverage*diffuseColor*diffuse*.64;
    specularLight+=coverage*fresnel*glossy*mix(.72,.26,rough);
  }
`;
