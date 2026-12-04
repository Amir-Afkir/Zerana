import * as THREE from 'three';
import { mirrorRipplePadding, WATER_RIPPLE_SCALE } from './water-ripples.mjs';

const REACH=92;
const PLANE_MATCH=.045;
const REFLECTION_INTERVAL=70;
const RESOLUTION=400;
const MAX_RIPPLE_PADDING=mirrorRipplePadding(Math.SQRT2*(WATER_RIPPLE_SCALE.broad+WATER_RIPPLE_SCALE.fine)*256/255);

export const reflectionVertex=`
  varying vec3 waterWorldPosition;
`;

export const reflectionFragment=`
  varying vec3 waterWorldPosition;
  uniform sampler2D waterMirrorImage0, waterMirrorImage1;
  uniform mat4 waterMirrorView0, waterMirrorView1;
  uniform vec3 waterMirrorLevel0, waterMirrorLevel1;
  uniform vec4 waterMirrorCrop0, waterMirrorCrop1;

  vec4 waterMirrorSample(sampler2D image,mat4 camera,vec3 level,vec4 crop,float distanceToPlane,vec2 ripples){
    if(level.z<=0.0 || distanceToPlane>=1.0)return vec4(0.0);
    vec3 surface=vec3(waterWorldPosition.x,level.x,waterWorldPosition.z);
    vec4 projected=camera*vec4(surface,1.0);
    if(projected.w<=0.0)return vec4(0.0);
    vec2 uv=projected.xy/projected.w*.5+.5+ripples;
    vec2 edge=min(uv,1.0-uv);
    float visibility=smoothstep(.005,.055,min(edge.x,edge.y));
    vec2 sampleUv=uv-crop.xy;
    if(visibility<=0.0||any(lessThan(sampleUv,vec2(0.)))||any(greaterThan(sampleUv,crop.zw)))return vec4(0.0);
    vec4 reflected=texture2D(image,sampleUv);
    // The target starts transparent. Coverage at a filtered silhouette is
    // stored premultiplied and softens into the analytic sky underneath.
    vec3 srgb=clamp(reflected.rgb/max(.01,reflected.a),.0,1.0);
    reflected.rgb=mix(srgb/12.92,pow((srgb+.055)/1.055,vec3(2.4)),step(vec3(.04045),srgb));
    reflected.a*=visibility*level.z*(1.0-smoothstep(.30,1.0,distanceToPlane));
    return reflected;
  }
  vec4 waterSceneReflection(vec2 ripples,float flow){
    // Flowing surfaces can tilt gently from one bank to the next.
    float slopeAllowance=.23*flow;
    float a=waterMirrorLevel0.z>0.0 ? abs(waterWorldPosition.y-waterMirrorLevel0.x)/(waterMirrorLevel0.y+slopeAllowance) : 2.0;
    float b=waterMirrorLevel1.z>0.0 ? abs(waterWorldPosition.y-waterMirrorLevel1.x)/(waterMirrorLevel1.y+slopeAllowance) : 2.0;
    if(a<=b)return waterMirrorSample(waterMirrorImage0,waterMirrorView0,waterMirrorLevel0,waterMirrorCrop0,a,ripples);
    return waterMirrorSample(waterMirrorImage1,waterMirrorView1,waterMirrorLevel1,waterMirrorCrop1,b,ripples);
  }
`;

// A cell can contain pieces of several basins at different elevations. Group
// the surface triangles by actual height, ignoring slivers and steeper faces.
export function waterReflectionPlanes(geometry){
  const points=geometry.attributes.position.array,indices=geometry.index.array,groups=new Map();
  for(let i=0;i<indices.length;i+=3){
    const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3;
    const ay=points[a+1],by=points[b+1],cy=points[c+1];
    if(Math.max(ay,by,cy)-Math.min(ay,by,cy)>.072)continue;
    const abx=points[b]-points[a],abz=points[b+2]-points[a+2];
    const acx=points[c]-points[a],acz=points[c+2]-points[a+2];
    const area=Math.abs(abx*acz-abz*acx)*.5;
    if(area<.002)continue;
    const height=(ay+by+cy)/3,key=Math.round(height/.04);
    const group=groups.get(key)??{area:0,center:new THREE.Vector3()};
    group.area+=area;
    group.center.x+=(points[a]+points[b]+points[c])*area/3;
    group.center.y+=height*area;
    group.center.z+=(points[a+2]+points[b+2]+points[c+2])*area/3;
    groups.set(key,group);
  }
  return [...groups.values()].filter(group=>group.area>=.4)
    .sort((a,b)=>b.area-a.area).slice(0,5).map(group=>{
      group.center.divideScalar(group.area);
      return group;
    });
}

/** Only rays rising from the mirrored eye can hit its horizontal water plane.
 * Bound those rays in the original projection, including the shader's UV warp. */
export function waterReflectionCrop(clipToWorld,eyeHeight,width,height,padding=MAX_RIPPLE_PADDING){
  const m=clipToWorld.elements;
  const riseX=m[1]-eyeHeight*m[3],riseY=m[5]-eyeHeight*m[7];
  const riseCenter=m[9]+m[13]-eyeHeight*(m[11]+m[15]);
  const limit=1+2*padding;
  const corners=[[-limit,-limit],[limit,-limit],[limit,limit],[-limit,limit]].map(([x,y])=>
    [x,y,riseX*x+riseY*y+riseCenter]);
  let left=Infinity,bottom=Infinity,right=-Infinity,top=-Infinity;
  const include=(x,y)=>{
    left=Math.min(left,x);bottom=Math.min(bottom,y);
    right=Math.max(right,x);top=Math.max(top,y);
  };
  for(let i=0;i<corners.length;i++){
    const [x,y,rise]=corners[i],[nextX,nextY,nextRise]=corners[(i+1)%corners.length];
    if(rise>=0)include(x,y);
    if((rise>=0)!==(nextRise>=0)){
      const t=rise/(rise-nextRise);
      include(x+(nextX-x)*t,y+(nextY-y)*t);
    }
  }
  // Keep the same texel grid, with an extra texel on either side for filtering.
  const lower=(ndc,size)=>Math.max(0,Math.floor((ndc*.5+.5-padding)*size)-1);
  const upper=(ndc,size)=>Math.min(size,Math.ceil((ndc*.5+.5+padding)*size)+1);
  const x=lower(left,width),y=lower(bottom,height);
  const w=upper(right,width)-x,h=upper(top,height)-y;
  return w>0&&h>0?{x,y,width:w,height:h}:{x:0,y:0,width,height};
}

function mirrorCamera(camera,mirror,level){
  const flipY=new THREE.Vector3(1,-1,1);
  camera.updateMatrixWorld();
  mirror.position.setFromMatrixPosition(camera.matrixWorld);
  mirror.position.y=2*level-mirror.position.y;
  const direction=camera.getWorldDirection(new THREE.Vector3()).multiply(flipY);
  mirror.up.setFromMatrixColumn(camera.matrixWorld,1).multiply(flipY);
  mirror.lookAt(direction.add(mirror.position));
  mirror.updateMatrixWorld();
  const projection=mirror.projectionMatrix.copy(camera.projectionMatrix);
  const textureView=new THREE.Matrix4().multiplyMatrices(projection,mirror.matrixWorldInverse);
  // Oblique near plane at the water's surface keeps the ground below it
  // out of the capture while retaining the shore above the waterline.
  const plane=new THREE.Plane(new THREE.Vector3(0,1,0),-level+.028).applyMatrix4(mirror.matrixWorldInverse);
  const clip=new THREE.Vector4(...plane.normal,plane.constant),p=projection.elements;
  const corner=new THREE.Vector4((Math.sign(clip.x)+p[8])/p[0],(Math.sign(clip.y)+p[9])/p[5],-1,(1+p[10])/p[14]);
  const scale=clip.dot(corner);
  if(scale<=.0001)return null;
  clip.multiplyScalar(2/scale);
  p[2]=clip.x;p[6]=clip.y;p[10]=clip.z+1;p[14]=clip.w;
  mirror.projectionMatrixInverse.copy(projection).invert();
  return textureView;
}

/** Reuse two small planar captures across the streamed water fragments. */
export class WaterReflections {
  constructor(){
    this.uniforms={};
    this.slots=[0,1].map(index=>{
      const sampler={value:null},matrix={value:new THREE.Matrix4()},plane={value:new THREE.Vector3(0,1,0)};
      const crop={value:new THREE.Vector4(0,0,1,1)};
      this.uniforms['waterMirrorImage'+index]=sampler;
      this.uniforms['waterMirrorView'+index]=matrix;
      this.uniforms['waterMirrorLevel'+index]=plane;
      this.uniforms['waterMirrorCrop'+index]=crop;
      return {sampler,matrix,plane,crop,last:-Infinity,first:-Infinity,eye:new THREE.Vector3(),direction:new THREE.Vector3()};
    });
    this.meshPlanes=new WeakMap();
    this.mirror=new THREE.PerspectiveCamera();
    this.frustum=new THREE.Frustum();
    this.clipToWorld=new THREE.Matrix4();
    this.cropProjection=new THREE.Matrix4();
    this.box=new THREE.Box3();
    this.position=new THREE.Vector3();
    this.size=new THREE.Vector2();
    this.viewport=new THREE.Vector4();
    this.scissor=new THREE.Vector4();
    this.nextCapture=0;
    this.captures=0;
    this.renderedPixels=0;
    this.fullCapturePixels=0;
    this.cpuMs=0;
    this.peakCpuMs=0;
  }
  reset(){
    for(const slot of this.slots){
      slot.plane.value.z=0;
      slot.last=-Infinity;
    }
    this.nextCapture=0;
  }
  dispose(){
    for(const slot of this.slots)slot.texture?.dispose();
  }
  report(){
    return {levels:this.slots.filter(slot=>slot.plane.value.z>0).map(slot=>slot.plane.value.x),
      captures:this.captures,lastCpuMs:this.cpuMs,maxCpuMs:this.peakCpuMs,drawCalls:this.drawCalls??0,
      renderedPixels:this.renderedPixels,fullCapturePixels:this.fullCapturePixels,
      width:this.slots.find(slot=>slot.texture)?.texture.image.width??0};
  }
  candidates(cells,camera,eye){
    this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
    const levels=[];
    for(const cell of cells){
      if(!cell.root.visible)continue;
      const mesh=cell.waterSurface?.mesh??cell.root.children.find(child=>child.name==='water-surface-preview');
      if(!mesh?.visible)continue;
      cell.root.updateWorldMatrix(true,false);
      this.box.copy(mesh.geometry.boundingBox).applyMatrix4(cell.root.matrixWorld);
      if(this.box.distanceToPoint(eye)>REACH||!this.frustum.intersectsBox(this.box))continue;
      let planes=this.meshPlanes.get(mesh.geometry);
      if(!planes){
        planes=waterReflectionPlanes(mesh.geometry);
        this.meshPlanes.set(mesh.geometry,planes);
      }
      for(const {center,area} of planes){
        const {x,y,z}=this.position.copy(center).applyMatrix4(cell.root.matrixWorld);
        if(eye.y-y<.22||eye.y-y>20)continue;
        const distance=Math.hypot(x-eye.x,z-eye.z);
        if(distance>REACH)continue;
        const score=Math.min(area,220)/(25+distance*distance);
        const similar=levels.find(level=>Math.abs(level.height-y)<PLANE_MATCH);
        if(!similar)levels.push({height:y,score,weight:score});
        else{
          similar.height=(similar.height*similar.weight+y*score)/(similar.weight+score);
          similar.weight+=score;
          similar.score=Math.max(similar.score,score);
        }
      }
    }
    levels.sort((a,b)=>b.score-a.score);
    const wanted=[];
    for(const level of levels){
      if(wanted.every(other=>Math.abs(other.height-level.height)>.09))wanted.push(level);
      if(wanted.length===this.slots.length)break;
    }
    return wanted;
  }
  /** While the loading screen owns the view, prime each visible level once.
   * Capture at most one level per rendered frame in both modes. */
  update(view,now=performance.now(),preparing=false){
    if(this.failed)return true;
    if(view.world!==this.world){this.world=view.world;this.reset();}
    if(!view.world||!view.atmosphereLighting||view.aerialDepth&&view.controls?.enabled){
      this.reset();
      return true;
    }
    for(const slot of this.slots){
      if(Number.isFinite(slot.last))slot.plane.value.z=.95*THREE.MathUtils.smoothstep(now-slot.first,-36,150);
    }
    if(!preparing&&now<this.nextCapture)return true;
    this.nextCapture=now+REFLECTION_INTERVAL;
    const {scene,camera,renderer}=view;
    camera.updateMatrixWorld();
    const eye=camera.getWorldPosition(new THREE.Vector3());
    const wanted=this.candidates(view.cellViews,camera,eye);
    const matched=new Map();
    for(const slot of this.slots){
      const level=wanted.find(candidate=>!matched.has(candidate)&&Math.abs(slot.plane.value.x-candidate.height)<PLANE_MATCH);
      if(level && Number.isFinite(slot.last))matched.set(level,slot);
      else {slot.last=-Infinity;slot.plane.value.z=0;}
    }
    const assigned=new Set(matched.values());
    for(const level of wanted){
      if(matched.has(level))continue;
      const slot=this.slots.find(other=>!assigned.has(other));
      matched.set(level,slot);
      assigned.add(slot);
    }
    const direction=camera.getWorldDirection(new THREE.Vector3());
    const entry=[...matched].filter(([,slot])=>preparing?!Number.isFinite(slot.last):now-slot.last>=220||
      slot.eye.distanceToSquared(eye)>.13**2||slot.direction.dot(direction)<.9996)
      .sort((a,b)=>a[1].last-b[1].last)[0];
    if(!entry)return true;
    const [level,slot]=entry;
    const started=performance.now();
    const matrix=mirrorCamera(camera,this.mirror,level.height);
    if(!matrix||renderer.getRenderTarget())return true;
    const size=renderer.getDrawingBufferSize(this.size);
    const height=Math.max(1,Math.floor(Math.min(RESOLUTION,size.y,size.x/camera.aspect)));
    const width=Math.max(1,Math.floor(height*camera.aspect));
    if(!slot.texture||slot.texture.image.width!==width||slot.texture.image.height!==height){
      slot.texture?.dispose();
      slot.texture=new THREE.FramebufferTexture(width,height);
      slot.texture.magFilter=THREE.LinearFilter;
      slot.texture.minFilter=THREE.LinearFilter;
    }
    const crop=waterReflectionCrop(this.clipToWorld.copy(matrix).invert(),this.mirror.position.y,width,height,
      view.waterRipples?.userData?.mirrorRipplePadding);
    if(crop.width!==width||crop.height!==height){
      this.cropProjection.set(width/crop.width,0,0,(width-crop.width-2*crop.x)/crop.width,
        0,height/crop.height,0,(height-crop.height-2*crop.y)/crop.height,
        0,0,1,0, 0,0,0,1);
      this.mirror.projectionMatrix.premultiply(this.cropProjection);
      this.mirror.projectionMatrixInverse.copy(this.mirror.projectionMatrix).invert();
    }
    try {this.capture(renderer,scene,view.cellViews,slot.texture,eye,crop);}
    catch(error){
      this.failed=true;this.reset();
      console.warn('Reflets locaux indisponibles',error);
      return true;
    }
    slot.sampler.value=slot.texture;
    slot.matrix.value.copy(matrix);
    slot.crop.value.set(crop.x/width,crop.y/height,crop.width/width,crop.height/height);
    const firstCapture=!Number.isFinite(slot.last);
    if(firstCapture)slot.first=now;
    slot.plane.value.set(level.height,.10,firstCapture ? .096 : slot.plane.value.z);
    slot.last=now;
    slot.eye.copy(eye);
    slot.direction.copy(direction);
    this.captures++;
    this.renderedPixels+=crop.width*crop.height;
    this.fullCapturePixels+=width*height;
    this.cpuMs=performance.now()-started;
    this.peakCpuMs=Math.max(this.peakCpuMs,this.cpuMs);
    // Let streaming and the main view use the following frames on busy devices.
    this.nextCapture=now+Math.max(REFLECTION_INTERVAL,Math.min(280,this.cpuMs*12));
    return !preparing||[...matched.values()].every(slot=>Number.isFinite(slot.last));
  }
  capture(renderer,scene,cells,texture,eye,crop){
    const hidden=[];
    for(const {root} of cells){
      if(root.visible&&eye.distanceToSquared(this.position.setFromMatrixPosition(root.matrixWorld))>144**2){
        root.visible=false;
        hidden.push(root);
      }
    }
    const hideFromMirror=object=>{
      if(!object.visible)return;
      if(object.name==='water-surface-preview'||object.name==='district-sky'||object.name==='relief-horizon'||
        object.name==='scenery-horizon'||object.isLine||object.isHelper){
        object.visible=false;
        hidden.push(object);
        return;
      }
      for(const child of object.children)hideFromMirror(child);
    };
    hideFromMirror(scene);
    const background=scene.background,alpha=renderer.getClearAlpha(),scissorTest=renderer.getScissorTest();
    const viewport=renderer.getViewport(this.viewport),scissor=renderer.getScissor(this.scissor);
    const ratio=renderer.getPixelRatio(),width=crop.width/ratio,height=crop.height/ratio;
    const shadow=renderer.shadowMap,autoUpdate=shadow.autoUpdate,needsUpdate=shadow.needsUpdate;
    try{
      scene.background=null;
      shadow.autoUpdate=false;
      shadow.needsUpdate=false;
      // Draw the aperture into the lower-left of the back buffer. The fixed
      // texture keeps its texel size and avoids reallocating during camera pitch changes.
      renderer.setViewport(0,0,width,height);
      renderer.setScissor(0,0,width,height);
      renderer.setScissorTest(true);
      renderer.setClearAlpha(0);
      if(!renderer.autoClear)renderer.clear();
      renderer.render(scene,this.mirror);
      renderer.copyFramebufferToTexture(texture);
      this.drawCalls=renderer.info.render.calls;
    }finally{
      renderer.setClearAlpha(alpha);
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
      shadow.autoUpdate=autoUpdate;
      shadow.needsUpdate=needsUpdate;
      scene.background=background;
      for(const object of hidden)object.visible=true;
    }
  }
}
