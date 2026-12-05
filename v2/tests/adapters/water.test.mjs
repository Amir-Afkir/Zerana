import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { canonicalizeEnvironmentTile, pointInRing } from '../../src/generation/environment/kernel.ts';
import { normalizeMapboxEnvironment } from '../../src/providers/vectors/mapbox-environment.ts';
import { WaterSource } from '../../demo/water/source.mjs';
import { WaterLayer } from '../../demo/water/layer.mjs';
import { prepareHydroWaterGeometries, prepareWaterGeometry } from '../../demo/water/prepare.mjs';
import { applyCombleuxWater } from '../../demo/hydro/combleux-water-survey.mjs';
import { regionalMercator } from '../../demo/regional/contract.mjs';
import { buildHydroRegion } from '../../src/generation/water/hydro.ts';
import { buildWaterSurface } from '../../src/generation/water/surface.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { syntheticElevation } from '../../src/generation/terrain/synthetic-elevation.ts';
import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { area2 } from '../../src/generation/water/geometry.ts';
import { fraction, value } from '../../src/generation/roads/exact.ts';
import { WaterReflections, waterReflectionCrop, waterReflectionPlanes } from '../../demo/render/water-reflections.mjs';
import { createWaterRippleTexture, WATER_RIPPLE_SCALE } from '../../demo/render/water-ripples.mjs';
import { groundCover, groundCoverTexture } from '../../demo/render/ground-cover.mjs';
import { updateWaterMaterial, waterMaterial } from '../../demo/render/water-surface-view.mjs';
const ring=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
function tile(x=32768,y=32768,{empty=false,line=false,intermittent=false}={}){
 return canonicalizeEnvironmentTile({z:16,x,y,providerId:'fixture',version:'1',digest:'a'.repeat(64),layers:[
  {name:'water',extent:4096,state:'present',features:empty?[]:[{sourceIndex:0,geometry:'polygon',attributes:normalizeMapboxEnvironment('water',{}),paths:[ring(128,128,3840,3840),ring(1000,1000,600,600).reverse()]}]},
  {name:'waterway',extent:4096,state:'present',features:line?[{sourceIndex:0,geometry:'line',attributes:normalizeMapboxEnvironment('waterway',{class:intermittent?'stream_intermittent':'stream'}),paths:[[[0,2048],[4096,2048]]]}]:[]}
 ]});
}
function context(options={}){return Array.from({length:9},(_,i)=>tile(32767+i%3,32767+Math.floor(i/3),options));}
const t=id=>buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),32);
const terrain=t(cellId(19,262148,262148));
const sig=()=>new AbortController().signal;
function input(extra={}){return {tiles:context(),terrain,source:'mapbox',profile:'flat',token:'pk.fixture',signal:sig(),...extra};}
const heights={id:'fixture/dem',verticalReference:'UNRESOLVED_DATUM_PREVIEW',provenance:'estimated',heightAt:()=>11};
const preview={...terrain,verticalReference:'UNRESOLVED_DATUM_PREVIEW',altitudeAuthority:'preview-only',sourceId:'mapbox.terrain-rgb/fixture/unresolved-preview-v1'};

test('new terrain revisions still reject conflicting independently streamed water',()=>{
 const terrainRead={layer:'elevation',tile:'15/16384/16384',sha256:'a'.repeat(64)};
 const integrated={hydro:{readSet:[terrainRead]},evidence:[terrainRead],packet:{id:{}}};
 const independent={evidence:[terrainRead],packet:{id:{}}};
 const loaded=new Map([['integrated',integrated],['independent',independent]]);
 const cell={root:{visible:true}};
 const records=new Map([
  ['integrated',{key:'integrated',bundle:integrated,cell,bytes:4,packet:{readSet:[terrainRead]}}],
  ['independent',{key:'independent',bundle:independent,cell,bytes:4,packet:{readSet:[{...terrainRead,sha256:'b'.repeat(64)}]}}],
 ]);
 const layer=Object.assign(Object.create(WaterLayer.prototype),{stream:{loaded,installed:2,epoch:1,evicted:0},
  view:{findCell:()=>cell},records,failures:new Map(),groundRevision:'',bytes:8,evicted:0,nextReport:Infinity});
 layer.update(Infinity,false);
 assert.ok(layer.records.has('integrated'));
 assert.equal(layer.records.has('independent'),false);
 assert.equal(layer.failures.get('independent'),independent);
 assert.equal(layer.error,'WATER_SOURCE_REVISION_CONFLICT');
});

test('the surveyed canal keeps the lock bank dry and meets the same open channel on either tile',async()=>{
 const y=22808,west=33129,east=33130;
 const line=coordinate=>regionalMercator(coordinate).map((v,i)=>Math.round((v*2**16-[west,y][i])*4096));
 const atlas=(x,axes=[])=>canonicalizeEnvironmentTile({z:16,x,y,providerId:'fixture',version:'1',digest:'b'.repeat(64),layers:[
  {name:'water',extent:4096,state:'present',features:[{sourceIndex:0,attributes:normalizeMapboxEnvironment('water',{}),
    geometry:'polygon',paths:[ring(0,0,4096,4096)]}]},
  {name:'waterway',extent:4096,state:'present',features:axes},
 ]});
 const guess={sourceIndex:0,attributes:normalizeMapboxEnvironment('waterway',{class:'canal'}),geometry:'line',
  paths:[[[1.98569,47.898921],[1.98592,47.898921]].map(line)]};
 const raw=atlas(west,[guess]);
 const [a,b]=await Promise.all([applyCombleuxWater(raw),applyCombleuxWater(atlas(east))]);
 assert.equal(await applyCombleuxWater(raw),a);
 const far=atlas(west-2);
 assert.equal(await applyCombleuxWater(far),far);
 const [left,right]=prepareHydroWaterGeometries([a,b]);
 const hit=(geometry,coordinate)=>{
  const [u,v]=regionalMercator(coordinate),scale=2**47;
  const p={u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
  return geometry.primitives.some(face=>pointInRing(p,face.polygon)!=='outside');
 };
 assert.equal(hit(left,[1.9858,47.898921]),false);
 assert.equal(hit(left,[1.9858,47.898953]),true);
 const boundary=east/2**16*360-180;
 for(const [latitude,wet] of [[47.89865,true],[47.89900,false]]){
  assert.equal(hit(left,[boundary-1e-8,latitude]),wet);
  assert.equal(hit(right,[boundary+1e-8,latitude]),wet);
 }
 assert.equal(left.basins.length+right.basins.length,0);
});

test('water slope texture has no directional bias or hard wrap across either axis',()=>{
 const texture=createWaterRippleTexture(8);
 try{
  const {data,width,height}=texture.image;
  assert.equal(texture.wrapS,THREE.RepeatWrapping);
  assert.equal(texture.wrapT,THREE.RepeatWrapping);
  assert.equal(texture.generateMipmaps,true);
  const {broad,fine,axisStretch,mirror}=WATER_RIPPLE_SCALE;
  let maxWarp=0;
  for(let i=0;i<data.length;i+=4){
   const x=(data[i]-128)*broad,y=(data[i+1]-128)*broad;
   const withFineX=x+(data[i+2]-128)*fine,withFineY=y+(data[i+3]-128)*fine;
   const warp=(x,y)=>(Math.max(Math.abs(x),Math.abs(y))+axisStretch*(Math.abs(x)+Math.abs(y)))*2/255*mirror;
   maxWarp=Math.max(maxWarp,warp(x,y),warp(withFineX,withFineY));
  }
  assert.ok(texture.userData.mirrorRipplePadding>=maxWarp);
  for(let channel=0;channel<4;channel++){
   let mean=0,deltaX=0,deltaY=0,seamX=0,seamY=0;
   const slope=(x,y)=>data[(y*width+x)*4+channel]-128;
   for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const value=slope(x,y);
    const dx=Math.abs(value-slope((x+1)%width,y));
    const dy=Math.abs(value-slope(x,(y+1)%height));
    mean+=value;deltaX+=dx;deltaY+=dy;
    if(x===width-1)seamX+=dx;
    if(y===height-1)seamY+=dy;
   }
   assert(Math.abs(mean)/(width*height)<.1);
   assert(deltaX>width*height && deltaY>width*height);
   assert(seamX*width<1.5*deltaX && seamY*height<1.5*deltaY);
  }
 }finally{texture.dispose();}
});

test('water reflections retain both basin heights and discard steep triangles',()=>{
 const geometry=new THREE.BufferGeometry();
 geometry.setAttribute('position',new THREE.Float32BufferAttribute([
  -4,0,-12,-4,0,-8,0,0,-8,
  0,.15,-12,0,.15,-8,4,.15,-8,
  4,.15,-10,8,.35,-10,4,.15,-6,
 ],3));
 geometry.setIndex([0,2,1,3,5,4,6,8,7]);
 const planes=waterReflectionPlanes(geometry);
 assert.deepEqual(planes.map(plane=>Number(plane.center.y.toFixed(2))),[0,.15]);
 assert.deepEqual(planes.map(plane=>plane.area),[8,8]);
});

test('the reflection crop covers every horizontal-plane sample with the ripple margin and tilted cameras',()=>{
 const width=641,height=400,margin=.07;
 const camera=new THREE.PerspectiveCamera(50,1.6025,.05,1600);
 camera.position.set(1,-2,3);
 const projection=new THREE.Matrix4();
 for(const [target,up] of [
  [[1,-2,-18],[0,-1,0]],
  [[-4,-6,-19],[.62,-.79,0]],
  [[1,5,-18],[-.83,-.55,0]],
 ]){
  camera.up.set(...up).normalize();
  camera.lookAt(...target);
  camera.updateMatrixWorld();
  projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  const crop=waterReflectionCrop(projection.clone().invert(),camera.position.y,width,height,margin);
  if(target[0]===1&&target[1]===-2){
   assert.equal(crop.width,width);
   assert.ok(crop.height<height*.60);
  }
  let samples=0;
  for(let x=-70;x<=70;x+=3)for(let z=-145;z<=5;z+=3){
   const point=new THREE.Vector4(x,0,z,1).applyMatrix4(projection);
   if(point.w<=0)continue;
   for(const du of [-margin,0,margin])for(const dv of [-margin,0,margin]){
    const u=(point.x/point.w*.5+.5+du)*width,v=(point.y/point.w*.5+.5+dv)*height;
    if(u<0||u>width||v<0||v>height)continue;
    assert.ok(u>=crop.x&&u<=crop.x+crop.width);
    assert.ok(v>=crop.y&&v<=crop.y+crop.height);
    samples++;
   }
  }
  assert.ok(samples>30);
 }
});

test('shallow water borrows the current terrain texture and keeps the distant surface independent',()=>{
 const side=64;
 const cover=groundCoverTexture({size:side,rgba:new Uint8Array(side*side*4),materialIds:new Uint8Array(side*side)});
 const cell={packet:{id:cellId(19,265043,182471)},groundMaterial:{[groundCover]:cover}};
 const scans={uniforms:{streetColor:{value:null},streetScansReady:{value:0}}};
 const near=waterMaterial(cell,null,{scans}),far=waterMaterial(cell,{value:cover.texture},{scans});
 try{
  assert.equal(near.uniforms.waterBedCover.value,cover.texture);
  assert.equal(near.uniforms.waterBedCoverSide.value,side);
  assert.equal(near.depthWrite,true);
  assert.equal(near.transparent,false);
  assert.equal(far.uniforms.waterBedCover,undefined);
  assert.equal(near.uniforms.waterBedScans,scans.uniforms.streetColor);
  assert.equal(far.uniforms.waterBedScans,undefined);
  cell.groundMaterial={};
  updateWaterMaterial(near,cell,1);
  assert.equal(near.uniforms.waterBedCover.value,null);
  assert.equal(near.uniforms.waterBedCoverSide.value,0);
 }finally{near.dispose();far.dispose();cover.texture.dispose();}
});
test('water reflections hide water and sky only during the mirrored draw and restore render state',()=>{
 const scene=new THREE.Scene();
 scene.background=new THREE.Color(.4,.6,.8);
 const sky=new THREE.Object3D();sky.name='district-sky';scene.add(sky);
 const root=new THREE.Group(),lake=new THREE.Mesh(new THREE.PlaneGeometry(10,12).rotateX(-Math.PI/2).translate(0,0,-12));
 lake.name='water-surface-preview';lake.geometry.computeBoundingBox();root.add(lake);scene.add(root);
 const camera=new THREE.PerspectiveCamera(50,1.67,.05,20000);
 camera.position.set(1,2,0);camera.lookAt(0,1.25,-8);
 const shadowMap={autoUpdate:true,needsUpdate:true},background=scene.background;
 let alpha=1,copies=0,scissorTest=false;
 const draws=[];
 const area=new THREE.Vector4(0,0,1240,750),viewport=area.clone(),scissor=area.clone();
 const setArea=(area,args)=>args.length===1?area.copy(args[0]):area.set(...args);
 const renderer={shadowMap,info:{render:{calls:1}},getRenderTarget:()=>null,
  getDrawingBufferSize:size=>size.set(1240,750),getPixelRatio:()=>1,
  getViewport:out=>out.copy(viewport),setViewport:(...args)=>setArea(viewport,args),
  getScissor:out=>out.copy(scissor),setScissor:(...args)=>setArea(scissor,args),
  getScissorTest:()=>scissorTest,setScissorTest:value=>{scissorTest=value;},
  getClearAlpha:()=>alpha,setClearAlpha:value=>{alpha=value;},clear(){},render(reflectedScene,mirror){
   assert.equal(reflectedScene,scene);
   assert.equal(shadowMap.needsUpdate,false);
   assert.equal(scene.background,null);
   assert.equal(alpha,0);
   assert.ok(scissorTest&&viewport.z<area.z&&viewport.w<area.w);
   assert.equal(sky.visible,false);assert.equal(lake.visible,false);
   draws.push(mirror.position.y);
  },copyFramebufferToTexture(texture){assert.ok(texture.isFramebufferTexture);copies++;}};
 const frame={camera,scene,renderer,world:{},atmosphereLighting:{},cellViews:[{root}]};
 const reflections=new WaterReflections();
 const startup=new WaterReflections();
 try{
  reflections.update(frame,100);
  reflections.update(frame,101);
  assert.deepEqual(draws,[-2]);
  assert.equal(copies,1);
  assert.equal(reflections.report().levels.length,1);
  assert.ok(reflections.report().renderedPixels<reflections.report().fullCapturePixels);
  startup.candidates=()=>[{height:0},{height:-1}];
  assert.equal(startup.update(frame,200,true),false);
  assert.equal(startup.update(frame,201,true),true);
  assert.equal(startup.update(frame,202,true),true);
  assert.deepEqual(startup.report().levels,[0,-1]);
  assert.deepEqual(draws,[-2,-2,-4]);
  assert.equal(copies,3);
  assert.equal(scene.background,background);
  assert.equal(alpha,1);
  assert.equal(scissorTest,false);
  assert.ok(viewport.equals(area)&&scissor.equals(area));
  assert.equal(shadowMap.needsUpdate,true);
  assert.ok(lake.visible&&sky.visible);
 }finally{reflections.dispose();startup.dispose();lake.geometry.dispose();lake.material.dispose();}
});

test('water Earcut triangulates the original polygon and island without filling its hole',()=>{
 const g=prepareWaterGeometry(tile()),area=g.primitives.reduce((s,p)=>s+value(area2(p.polygon)),0);
 assert.ok(Math.abs(area-(3840**2-600**2)*2/(4096*65536)**2)<1e-20);assert.equal(g.basins.length,1);
});
test('water closed footprint is shared at one level; flowing axes avoid false lake classification',()=>{
 const g=prepareWaterGeometry(tile()),r=buildHydroRegion(g,context(),syntheticElevation('flat'));
 assert.equal(r.basinLevels.size,1);assert.equal([...r.basinLevels.values()][0],0);
 assert.equal(prepareWaterGeometry(tile(32768,32768,{line:true})).basins.length,0);
});
test('water geometry clips source buffers without adding water outside the source core',()=>{
 const raw=tile();const g=prepareWaterGeometry(raw);
 for(const p of g.primitives)for(const q of p.polygon){assert.ok(value(q.u)>=32768/65536&&value(q.u)<=32769/65536);assert.ok(value(q.v)>=32768/65536&&value(q.v)<=32769/65536);}
});
test('water small waterway widths stay metric at equator and high latitude',()=>{
 for(const y of [32768,22000,10000]){
  const g=prepareWaterGeometry(tile(32768,y,{empty:true,line:true})),p=g.primitives.find(p=>p.kind==='waterway'&&!p.key.includes('/cap/'));
  const vv=(y+.5)/65536,lat=Math.atan(Math.sinh(Math.PI*(1-2*vv))),s=Math.sin(lat),q=1-.0066943799901413165*s*s;
  const metric=2*Math.PI*6378137*(1-.0066943799901413165)/q**1.5*Math.cos(lat);
  const width=(Math.max(...p.polygon.map(p=>value(p.v)))-Math.min(...p.polygon.map(p=>value(p.v))))*metric;
  assert.ok(Math.abs(width-1.5)<.0001,`${width}`);
 }
});
test('water intermittent streams remain explicitly deferred rather than always wet',()=>{
 const g=prepareWaterGeometry(tile(32768,32768,{empty:true,line:true,intermittent:true}));assert.equal(g.primitives.length,0);assert.equal(g.deferredWaterways,1);
});
test('water area and line overlap is a disjoint mesh union, not double transparency',()=>{
 const owner=tile(32768,32768,{line:true}),g=prepareWaterGeometry(owner),r=buildHydroRegion(g,context({line:true}),syntheticElevation('flat'));
 const p=buildWaterSurface(r,terrain);assert.ok(p.triangleCount>0);assert.ok(p.triangleCount<20000);assert.ok(p.areaSquareMeters>0);
});
test('water source prepares one geographic region and reuses it for neighbouring cells and returns',async()=>{
 let calls=0;const source=new WaterSource(async options=>{calls++;assert.equal(options.cells.length,9);assert.equal(options.layers,'terrain');options.onHttpAttempt();return {source:heights,evidence:[{layer:'elevation',tile:'15/16384/16384',sha256:'b'.repeat(64)}],attributions:[]};});
 let attempts=0;const a=await source.build(input({terrain:preview,onAttempt:()=>attempts++}));
 const b=await source.build(input({terrain:{...t(cellId(19,262149,262148)),sourceId:preview.sourceId,verticalReference:preview.verticalReference},onAttempt:()=>attempts++}));
 const c=await source.build(input({terrain:preview,onAttempt:()=>attempts++}));
 assert.equal(calls,1);assert.equal(attempts,1);assert.equal(source.built,1);assert.equal(a.packet.regionKey,b.packet.regionKey);assert.deepEqual(c.packet.positions,a.packet.positions);
});
test('water empty cells do not request elevation and have no asserted water level',async()=>{
 const s=new WaterSource(()=>{throw Error('HTTP not permitted');});const r=await s.build(input({tiles:context({empty:true})}));
 assert.equal(r.packet.triangleCount,0);assert.equal(r.packet.minLevelMeters,null);assert.equal(s.built,0);
});
test('water source rejects changed DEM evidence, cancellation and exhausted quota',async()=>{
 const s=new WaterSource(async options=>{options.onHttpAttempt();return {source:heights,evidence:[{layer:'elevation',tile:'15/16384/16384',sha256:'b'.repeat(64)}],attributions:[]};});
 await assert.rejects(s.build(input({terrain:preview,onAttempt:()=>{throw Error('WATER_HTTP_BUDGET');}})),/BUDGET/);
 assert.equal(s.built,0);
 await assert.rejects(s.build(input({terrain:preview,evidence:[{layer:'elevation',tile:'15/16384/16384',sha256:'c'.repeat(64)}]})),/REVISION/);
 const c=new AbortController();c.abort();await assert.rejects(s.build(input({signal:c.signal})),e=>e.name==='AbortError');
});
test('water credential changes clear derived regions as well as raw session cache',async()=>{
 let calls=0;const s=new WaterSource(async()=>{calls++;return {source:heights,evidence:[],attributions:[]};});
 await s.build(input({terrain:preview}));await s.build(input({terrain:preview,token:'pk.different'}));assert.equal(calls,2);assert.equal(s.built,1);
});
test('water fetched dry context tiles do not incorrectly invalidate a neighbouring mapped pond',async()=>{
 let calls=0;const s=new WaterSource(async()=>{calls++;return {source:heights,evidence:[],attributions:[]};});
 const tiles=context().map((t,i)=>i===4?t:{...t,features:[],absentLayers:['water','waterway']});
 const result=await s.build(input({terrain:preview,tiles}));assert.ok(result.packet.triangleCount>0);assert.equal(calls,1);
});
test('water empty geometry cache is bounded and reset with the source session',async()=>{
 const s=new WaterSource(()=>{throw Error('unexpected DEM');});await s.build(input({tiles:context({empty:true})}));
 const bytes=s.bytes;assert.ok(bytes>0);await s.build(input({tiles:context({empty:true})}));assert.equal(s.bytes,bytes);
});
