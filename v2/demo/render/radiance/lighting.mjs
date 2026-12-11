import * as THREE from 'three';
import { captureVoxelScene, SIZE, VoxelBuild, VOXEL, voxelOrigin, VoxelTextureCache } from './voxels.mjs';
import { cascadeFragment, FIELD_BAND, FIELD_WIDTH, fullscreenVertex, injectFragment, LEVELS, LIGHT_LIMIT,
  MEDIUM_SLICES, mediumFragment, PROBE_WIDTH, resolveFragment,
  screenCommon, surfaceLighting, VOXEL_TILES } from './shaders.mjs';
import { RadianceQuality } from './quality.mjs';

const POLL_MS=680;
const BUILD_BUDGET_MS=1.6;
const BOUNCES=3;
const midpoint=new THREE.Vector3(SIZE[0],SIZE[1],SIZE[2]).multiplyScalar(VOXEL*.5);

function target(width,height,filter=THREE.NearestFilter){
  return new THREE.WebGLRenderTarget(width,height,{minFilter:filter,magFilter:filter,generateMipmaps:false,
    type:THREE.HalfFloatType,depthBuffer:false,stencilBuffer:false});
}

function atlas(level){
  const {size,azimuth,elevation}=LEVELS[level];
  return target(PROBE_WIDTH,Math.ceil(size.reduce((a,b)=>a*b)*azimuth*elevation/PROBE_WIDTH));
}

function texture(data){
  const image=new THREE.Data3DTexture(data,...SIZE);
  image.format=THREE.RGBAFormat;
  image.needsUpdate=true;
  return image;
}

function voxelTextures(build){
  return {origin:build.origin,normal:texture(build.normal),albedo:texture(build.albedo),emission:texture(build.emission)};
}

function disposeVoxels(voxels){
  voxels?.normal.dispose();voxels?.albedo.dispose();voxels?.emission.dispose();
}

function packedLight(light,position,direction){
  const type=light.isDirectionalLight?0:light.isSpotLight?2:1;
  return [
    new THREE.Vector4(position.x,position.y,position.z,type),
    new THREE.Vector4(direction.x,direction.y,direction.z,light.intensity),
    new THREE.Vector4(light.color.r,light.color.g,light.color.b,0),
    new THREE.Vector4(light.distance??0,light.decay??0,type===2?Math.cos(light.angle):0,
      type===2?Math.cos(light.angle*(1-light.penumbra)):0),
  ];
}

function captureLights(scene,origin){
  const centre=origin.clone().add(midpoint), halfDiagonal=midpoint.length(), lights=[];
  scene.traverseVisible(light=>{
    if(!light.isLight||!(light.intensity>0)||light.userData.radiance===false||
        !(light.isDirectionalLight||light.isSpotLight||light.isPointLight))return;
    const position=light.getWorldPosition(new THREE.Vector3());
    const direction=new THREE.Vector3(0,-1,0);
    if(light.target)light.target.getWorldPosition(direction).sub(position).normalize();
    const distance=position.distanceTo(centre);
    if(light.distance>0&&distance>halfDiagonal+light.distance)return;
    const score=light.isDirectionalLight?Infinity:light.intensity/(1+Math.max(0,distance-halfDiagonal*.75)**2);
    // Directional-light positions track the moving shadow camera. Only the direction matters here.
    if(light.isDirectionalLight)position.set(0,0,0);
    lights.push({score,values:packedLight(light,position,direction)});
  });
  const selected=lights.sort((a,b)=>b.score-a.score).slice(0,LIGHT_LIMIT);
  const vectors=Array.from({length:4},(_,j)=>Array.from({length:LIGHT_LIMIT},(_,i)=>selected[i]?.values[j]??new THREE.Vector4()));
  const signature=selected.flatMap(({values})=>values.flatMap((v,i)=>
    v.toArray().map(n=>Math.round(n*(i===0?8:128))))).join('|');
  return {count:selected.length,vectors,signature};
}

function materialPass(fragmentShader,uniforms){
  return new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,vertexShader:fullscreenVertex,fragmentShader,uniforms,
    toneMapped:false,depthTest:false,depthWrite:false,blending:THREE.NoBlending});
}

/** One camera-local lighting volume. A 3D voxel scene supplies visibility and
 * surface attributes; three increasingly directional probe grids merge
 * adjacent ray intervals. Previous solutions feed the following light bounce. */
export class RadianceLighting {
  constructor(renderer,quality){
    this.renderer=renderer;
    this.supported=renderer.extensions.has('EXT_color_buffer_float')&&renderer.capabilities.maxTextures>=16;
    this.quality=new RadianceQuality(quality);
    const {width,rows,samples}=this.quality.settings;
    this.uniforms={rcOrigin:{value:new THREE.Vector3()},rcNormals:{value:null},rcSolution:{value:null},
      rcSurfaceRadiance:{value:null},rcWeight:{value:0},rcGround:{value:0},rcMedium:{value:.021},
      rcVolumeAtlas:{value:null},rcVolumeReady:{value:0},rcVolumeEye:{value:new THREE.Vector3()},
      rcVolumeProjection:{value:new THREE.Matrix4()},rcMediumSize:{value:new THREE.Vector2(width,rows)},rcMediumSteps:{value:samples}};
    this.applied=new WeakSet();
    this.textureCache=new VoxelTextureCache();
    this.origin=new THREE.Vector3();
    this.prepared=false;
    this.enabled=false;
    this.lastPoll=-Infinity;
    this.passes=0;
    this.mediumPasses=0;
    this.updates=0;
  }
  setEnabled(enabled){
    this.enabled=Boolean(enabled)&&this.supported&&!this.failed;
    if(!this.enabled)this.reset();
    return this.enabled;
  }
  reset(){
    this.building=null;
    this.solving=null;
    this.uniforms.rcNormals.value=null;
    this.uniforms.rcSolution.value=null;
    this.uniforms.rcSurfaceRadiance.value=null;
    this.uniforms.rcWeight.value=0;
    this.uniforms.rcVolumeReady.value=0;
    this.mediumField=null;
    this.quality.clear();
    if(this.passUniforms)for(const name of ['rcNormals','rcAlbedo','rcEmission','rcPrevious','rcNear','rcInjected','rcUpper'])
      this.passUniforms[name].value=null;
    if(this.voxels!==this.display?.voxels)disposeVoxels(this.voxels);
    disposeVoxels(this.display?.voxels);
    this.voxels=null;
    this.display=null;
    this.lastPoll=-Infinity;
    this.geometrySignature=undefined;
    this.lightSignature=undefined;
    this.bounce=0;
  }
  init(){
    if(this.prepared)return;
    this.prepared=true;
    const shared=this.passUniforms={rcOrigin:{value:this.origin},rcNormals:{value:null},rcAlbedo:{value:null},
      rcEmission:{value:null},rcPrevious:{value:null},rcHasHistory:{value:false},rcNear:{value:null},
      rcUpper:{value:null},rcInjected:{value:null},rcLightCount:{value:0},rcLightPosition:{value:[]},
      rcLightDirection:{value:[]},rcLightColor:{value:[]},rcLightFalloff:{value:[]}};
    this.inject=materialPass(injectFragment,shared);
    this.cascade=LEVELS.map((_,i)=>materialPass(cascadeFragment(i),shared));
    this.resolve=materialPass(resolveFragment,shared);
    this.outputs=[0,1].map(()=>({
      field:target(FIELD_WIDTH,FIELD_BAND*5,THREE.LinearFilter), near:atlas(0),
      injected:target(SIZE[0]*VOXEL_TILES,SIZE[1]*SIZE[2]/VOXEL_TILES),
    }));
    this.coarse=[atlas(1),atlas(2)];
    const {width,rows}=this.quality.settings;
    this.mediumTarget=target(width,rows*MEDIUM_SLICES,THREE.LinearFilter);
    this.uniforms.rcVolumeAtlas.value=this.mediumTarget.texture;
    this.mediumMatrix=new THREE.Matrix4();
    this.mediumProjection=new THREE.Matrix4();
    this.clipToWorld=new THREE.Matrix4();
    this.medium=materialPass(mediumFragment,{...this.uniforms,rcClipToWorld:{value:this.clipToWorld}});
    this.passScene=new THREE.Scene();
    this.passCamera=new THREE.Camera();
    this.quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),this.inject);
    this.quad.frustumCulled=false;
    this.passScene.add(this.quad);
  }
  apply(material){
    if(!this.enabled||!material?.isMeshStandardMaterial||this.applied.has(material))return;
    this.applied.add(material);
    const compile=material.onBeforeCompile, key=material.customProgramCacheKey;
    const prior=key===THREE.Material.prototype.customProgramCacheKey?compile.toString():key.call(material);
    material.customProgramCacheKey=()=>prior+'/zerana-radiance-cascades-3d';
    material.onBeforeCompile=(shader,renderer)=>{
      compile.call(material,shader,renderer);
      Object.assign(shader.uniforms,this.uniforms);
      shader.fragmentShader=shader.fragmentShader
        .replace('#include <lights_physical_pars_fragment>',`#include <lights_physical_pars_fragment>\n${surfaceLighting}`)
        .replace('#include <lights_fragment_end>',`#include <lights_fragment_end>
          vec3 rcWorld=cameraPosition-(vec4(vViewPosition,0.)*viewMatrix).xyz;
          vec3 rcNormal=inverseTransformDirection(normal,viewMatrix);
          rcIndirect(rcWorld,rcNormal,cameraPosition,material.diffuseColor,material.specularColor,material.specularF90,material.roughness,
            reflectedLight.indirectDiffuse,reflectedLight.indirectSpecular);`)
        .replace('#include <opaque_fragment>',`#ifdef OPAQUE
            vec3 rcRay=rcWorld-cameraPosition;
            float rcDepth=length(rcRay);
            outgoingLight=rcVolume(outgoingLight,cameraPosition,rcRay/max(rcDepth,.001),rcDepth);
          #endif
          #include <opaque_fragment>`);
    };
    material.needsUpdate=true;
  }
  /** Used by the sky and opaque custom shaders that don't use Three's PBR chunks. */
  volumeChunk(){
    return screenCommon;
  }
  setAtmosphere(ground,inside){
    this.uniforms.rcGround.value=ground;
    this.uniforms.rcMedium.value=inside?.029:.018;
  }
  suspendFrame(){this.uniforms.rcWeight.value=0;}
  observeFrame(ms,now){
    if(!this.enabled||!this.display||!this.quality.observe(ms,now))return;
    const {width,rows,samples}=this.quality.settings;
    this.uniforms.rcVolumeReady.value=0;
    this.uniforms.rcMediumSize.value.set(width,rows);
    this.uniforms.rcMediumSteps.value=samples;
    this.mediumTarget.setSize(width,rows*MEDIUM_SLICES);
    this.mediumField=null;
  }
  update(scene,camera,now=performance.now()){
    if(!this.enabled)return;
    this.uniforms.rcWeight.value=this.display?Math.min(1,(now-this.display.since)/200):0;
    try{
      this.init();
      this.updateField(scene,camera,now);
      if(this.display)this.updateMedium(camera);
    }catch(error){
      this.failed=error.message;
      this.setEnabled(false);
      console.warn('Zerana: éclairage global indisponible.',error);
    }
  }
  updateField(scene,camera,now){
    if(this.building){
      if(!this.building.step(performance.now()+BUILD_BUDGET_MS))return;
      if(this.voxels!==this.display?.voxels)disposeVoxels(this.voxels);
      this.voxels=voxelTextures(this.building);
      this.geometrySignature=this.building.signature;
      this.stats={triangles:this.building.count,occupied:this.building.occupied,emitters:this.building.emitters};
      this.building=null;
      this.begin(captureLights(scene,this.voxels.origin));
    }
    if(this.solving){this.advance(now);return;}
    if(now-this.lastPoll<POLL_MS)return;
    this.lastPoll=now;
    scene.updateMatrixWorld(true);
    scene.traverseVisible(object=>{
      if(object.isMesh)for(const material of [object.material].flat())this.apply(material);
    });
    const origin=voxelOrigin(camera.position);
    const shifted=!this.voxels||this.voxels.origin.distanceToSquared(origin)>VOXEL*VOXEL*8;
    const snapshot=captureVoxelScene(scene,shifted?origin:this.voxels.origin);
    if(shifted||snapshot.signature!==this.geometrySignature){
      this.building=new VoxelBuild(snapshot,shifted?origin:this.voxels.origin,this.textureCache);
    }else{
      const lights=captureLights(scene,this.voxels.origin);
      if(lights.signature!==this.lightSignature)this.begin(lights);
    }
  }
  updateMedium(camera){
    const {rcVolumeEye,rcVolumeProjection,rcVolumeReady,rcGround,rcMedium}=this.uniforms;
    camera.updateMatrixWorld();
    if(this.mediumField===this.display&&this.mediumMatrix.equals(camera.matrixWorld)&&
        this.mediumProjection.equals(camera.projectionMatrix)&&
        Math.abs(this.mediumGround-rcGround.value)<.05&&this.mediumDensity===rcMedium.value)return;
    this.mediumField=this.display;
    this.mediumMatrix.copy(camera.matrixWorld);
    this.mediumProjection.copy(camera.projectionMatrix);
    this.mediumGround=rcGround.value;
    this.mediumDensity=rcMedium.value;
    rcVolumeEye.value.setFromMatrixPosition(camera.matrixWorld);
    rcVolumeProjection.value.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    this.clipToWorld.multiplyMatrices(camera.matrixWorld,camera.projectionMatrixInverse);
    this.draw(this.medium,this.mediumTarget);
    rcVolumeReady.value=1;
  }
  begin(lights){
    const uniforms=this.passUniforms, {origin,normal,albedo,emission}=this.voxels;
    this.origin.copy(origin);
    uniforms.rcNormals.value=normal;
    uniforms.rcAlbedo.value=albedo;
    uniforms.rcEmission.value=emission;
    uniforms.rcLightCount.value=lights.count;
    [uniforms.rcLightPosition.value,uniforms.rcLightDirection.value,uniforms.rcLightColor.value,
      uniforms.rcLightFalloff.value]=lights.vectors;
    this.solving={phase:0,iteration:0,next:this.display?.index===0?1:0};
    this.lightSignature=lights.signature;
    this.lightCount=lights.count;
  }
  advance(now){
    const next=this.solving, output=this.outputs[next.next], uniforms=this.passUniforms;
    const pass=next.phase++;
    if(pass===0){
      uniforms.rcHasHistory.value=next.iteration>0;
      uniforms.rcPrevious.value=this.display?.output.field.texture??null;
      this.draw(this.inject,output.injected);
      uniforms.rcInjected.value=output.injected.texture;
    }else if(pass<=LEVELS.length){
      const level=LEVELS.length-pass;
      uniforms.rcUpper.value=this.coarse[level]?.texture??null;
      this.draw(this.cascade[level],level===0?output.near:this.coarse[level-1]);
    }else{
      uniforms.rcNear.value=output.near.texture;
      this.draw(this.resolve,output.field);
      const previous=this.display;
      if(previous?.voxels!==this.voxels)disposeVoxels(previous?.voxels);
      this.display={index:next.next,output,voxels:this.voxels,since:previous?.since??now};
      this.uniforms.rcOrigin.value.copy(this.voxels.origin);
      this.uniforms.rcNormals.value=this.voxels.normal;
      this.uniforms.rcSolution.value=output.field.texture;
      this.uniforms.rcSurfaceRadiance.value=output.injected.texture;
      this.bounce=++next.iteration;
      if(next.iteration<BOUNCES){next.next=1-next.next;next.phase=0;}
      else {this.solving=null;this.updates++;}
    }
  }
  draw(material,destination){
    const renderer=this.renderer, before=renderer.getRenderTarget(), face=renderer.getActiveCubeFace(), mip=renderer.getActiveMipmapLevel();
    const debug=renderer.debug, oldHandler=debug.onShaderError;
    let failed=false;
    debug.onShaderError=(gl,program,vertex,fragment)=>{
      failed=gl.getProgramInfoLog(program)||gl.getShaderInfoLog(fragment)||gl.getShaderInfoLog(vertex)||'RADIANCE_SHADER_FAILED';
      oldHandler?.(gl,program,vertex,fragment);
    };
    this.quad.material=material;
    try{
      renderer.setRenderTarget(destination);
      renderer.render(this.passScene,this.passCamera);
      if(failed)throw new Error(failed);
      if(material===this.medium)this.mediumPasses++;
      else this.passes++;
    }finally{
      renderer.setRenderTarget(before,face,mip);
      debug.onShaderError=oldHandler;
    }
  }
  report(){
    return {enabled:this.enabled,supported:this.supported,state:this.failed?'error':!this.enabled?'off':
      this.display?'ready':this.building||this.solving?'building':'waiting',error:this.failed??null,
      bounces:this.bounce,updates:this.updates,passes:this.passes,mediumPasses:this.mediumPasses,
      mediumQuality:this.quality.settings.name,lights:this.lightCount??0,...this.stats,
      cascades:LEVELS.map(({size,azimuth,elevation,range})=>({size,rayCount:azimuth*elevation,range}))};
  }
  dispose(){
    this.reset();
    if(!this.prepared)return;
    for(const material of [this.inject,...this.cascade,this.resolve,this.medium])material.dispose();
    for(const output of this.outputs)for(const image of Object.values(output))image.dispose();
    for(const image of this.coarse)image.dispose();
    this.mediumTarget.dispose();
    this.quad.geometry.dispose();
  }
}
