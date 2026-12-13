import test from 'node:test';
import assert from 'node:assert/strict';
import Pbf from 'pbf';
import {VectorTile} from '@mapbox/vector-tile';
import {decodeVectorSnapshot,environmentPaths} from '../../demo/environment/vector-snapshot.mjs';
import {RoadSource} from '../../demo/roads/road-source.mjs';
import {buildRoadGraph} from '../../src/generation/roads/kernel.ts';
import {LAND_COVER_TEXEL,LAND_SURFACE_IDS as S} from '../../src/generation/environment/land-cover.ts';
import {COVER_EDGE_BIT,COVER_ID_MASK,groundCover,groundCoverTexture,stitchGroundCover,stitchGroundSide} from '../../demo/render/ground-cover.mjs';
const id={z:16,x:32768,y:32768},meta={providerId:'fixture',version:'1',digest:'0'.repeat(64)};
const cell={scheme:'web-mercator',level:19,x:262147,y:262147};
const ring=[[100,100],[3900,100],[3900,3900],[100,3900]],hole=[[1000,1000],[1000,2000],[2000,2000],[2000,1000]];
function encode({bad=null,noEnvironment=false,extra=false,controls=[],areas=[]}={}){
 const pbf=new Pbf();
 const layers=[['road',2,[[[0,1024],[4096,1024]]],{class:'street',type:'residential',structure:'none',layer:0,oneway:'false'}]];
 if(!noEnvironment)layers.push(['water',3,[ring,hole],{}],['waterway',2,[[[0,2048],[4096,2048]]],{class:'stream'}],['landuse',3,[ring],{class:'wood'}],['landuse_overlay',3,[ring],{class:'wetland'}]);
 if(extra)layers.push(['poi_label',1,[[[100,100]]],{}]);
 for(const [name,type,paths,props] of layers)pbf.writeMessage(3,(_,p)=>{
  p.writeStringField(1,name);p.writeVarintField(15,2);p.writeVarintField(5,4096);
  const entries=Object.entries(props);
  const roadExtras=[...controls.map(entry=>({...entry,type:1})),...areas.map(entry=>({...entry,type:3}))];
  const extraTags=roadExtras.map(entry=>Object.entries(entry.props));
  let tagIndex=0;
  for(const [k,v] of [...entries,...(name==='road'?extraTags.flat():[])]){
    p.writeStringField(3,k);p.writeMessage(4,(_,q)=>typeof v==='number'?q.writeVarintField(5,v):q.writeStringField(1,v),null);
  }
  const geom=[];let x=0,y=0;
  for(const path of paths){geom.push(9);for(let i=0;i<path.length;i++){if(i===1)geom.push((path.length-1)*8+2);const [xx,yy]=path[i],dx=xx-x,dy=yy-y;geom.push(dx<0?-2*dx-1:2*dx,dy<0?-2*dy-1:2*dy);x=xx;y=yy;}if(type===3)geom.push(15);}
  p.writeMessage(2,(_,q)=>{q.writeVarintField(1,0);q.writePackedVarint(2,entries.flatMap((_,i)=>[i,i]));q.writeVarintField(3,type);q.writePackedVarint(4,name==='water'&&bad?bad:geom);},null);
  tagIndex=entries.length;
  if(name==='road')for(const [i,entry] of roadExtras.entries()){
    const tags=extraTags[i].flatMap(()=>{const index=tagIndex++;return [index,index];});
    p.writeMessage(2,(_,q)=>{q.writePackedVarint(2,tags);q.writeVarintField(3,entry.type);q.writePackedVarint(4,entry.geometry);},null);
  }
 },null);return pbf.finish();
}
const metadata={scheme:'xyz',maxzoom:16,modified:123,attribution:'© Mapbox · OpenStreetMap',vector_layers:['road','water','waterway','landuse','landuse_overlay'].map(id=>({id}))};
test('environment MVT: one snapshot exposes road, polygon holes, waterway and independent land meanings',()=>{
 const t=decodeVectorSnapshot(encode(),id,meta);assert.equal(t.environmentError,null);assert.ok(buildRoadGraph([t]).edges.length);
 assert.equal(t.environment.features.length,4);assert.equal(t.environment.features.find(f=>f.attributes.layer==='water').polygons[0].length,2);
});
test('environment MVT: bounded paths agree with the locked decoder without allocating closing duplicates',()=>{
 const bytes=encode(),tile=new VectorTile(new Pbf(bytes)),f=tile.layers.water.feature(0);
 const expected=f.loadGeometry().map(path=>path.slice(0,-1).map(p=>[p.x,p.y]));assert.deepEqual(environmentPaths(f,100).paths,expected);
});
test('environment MVT: malformed ClosePath is isolated, valid roads are not disabled',()=>{
 for(const bad of [[9,0,0,10,2,2],[15],[9,0,0,18,2,0,0,2,23]]){const t=decodeVectorSnapshot(encode({bad}),id,meta);assert.equal(t.environment,null);assert.match(t.environmentError,/^ENV_/);assert.ok(t.features.length);}
});
test('environment MVT: point budgets are enforced before huge command allocation',()=>{
 const t=decodeVectorSnapshot(encode({bad:[9,0,0,8000002]}),id,meta);assert.equal(t.environmentError,'ENV_POINT_BUDGET');
});
test('environment MVT: missing layers are explicit and unrelated layers are ignored',()=>{
 const t=decodeVectorSnapshot(encode({noEnvironment:true,extra:true}),id,meta);assert.equal(t.environment.features.length,0);assert.equal(t.environment.absentLayers.length,4);
});
test('road control points keep mapped type and country without changing the route graph',()=>{
 const bytes=encode({controls:[
   {props:{class:'traffic_signals',type:'street',iso_3166_1:'JP'},geometry:[9,2000,2048]},
   {props:{class:'stop_sign',type:'stop_sign',iso_3166_1:'FR'},geometry:[9,4101,2050]},
   {props:{class:'traffic_signals',structure:'bridge'},geometry:[9,2100,2100]},
   {props:{class:'traffic_signals'},geometry:[17,2200,2200,15,20]},
 ]});
 const enhanced=decodeVectorSnapshot(bytes,id,meta,true), plain=decodeVectorSnapshot(bytes,id,meta);
 assert.deepEqual(enhanced.controls.map(({kind,country})=>[kind,country]),[['signal','JP'],['stop','FR']]);
 assert.ok(enhanced.controls[1].point[0]<(id.x+1)/2**id.z);
 assert.equal(plain.controls,undefined);
 assert.deepEqual(buildRoadGraph([enhanced]),buildRoadGraph([plain]));
});
test('mapped pedestrian areas retain their material and cutouts without adding road edges',()=>{
 const geometry=[9,200,200,26,7600,0,0,7600,7599,0,15,9,1800,5799,26,0,2000,2000,0,0,1999,15];
 const plaza={class:'pedestrian',type:'pedestrian',structure:'none'};
 const sidewalk={class:'path',type:'sidewalk',structure:'none'};
 const bytes=encode({noEnvironment:true,areas:[
   {props:{...plaza,surface:'paved'},geometry},
   {props:{...sidewalk,surface:'paving_stones'},geometry},
   {props:sidewalk,geometry},
   {props:{...sidewalk,type:'footway',surface:'fine_gravel'},geometry},
   {props:{...plaza,surface:'paved',access:'restricted'},geometry},
   {props:{...plaza,surface:'paved',foot:'no'},geometry},
   {props:{...plaza,surface:'grass'},geometry},
   {props:{...sidewalk,type:'footway'},geometry},
   {props:{...plaza,surface:'unpaved'},geometry},
   {props:{...plaza,structure:'bridge',surface:'paved'},geometry},
   {props:{...plaza,layer:-1,surface:'paved'},geometry},
   {props:{...plaza,type:'platform',surface:'paved'},geometry},
 ]});
 const enhanced=decodeVectorSnapshot(bytes,id,meta,true), plain=decodeVectorSnapshot(bytes,id,meta);
 assert.deepEqual(enhanced.streetGround.map(({cover,rings,pavementAuthority,pedestrianPlaza})=>[cover,rings.length,pavementAuthority,!!pedestrianPlaza]),[
   ['PAVERS',2,'surface-tag',true],['PAVERS',2,'surface-tag',false],['CONCRETE',2,'mapped-footprint',false],['GRAVEL',2,'surface-tag',false],
   ['PAVERS',2,'surface-tag',false],['PAVERS',2,'surface-tag',false],['GRASS',2,'surface-tag',false],
 ]);
 assert.deepEqual(enhanced.streetGround[0].rings.map(r=>r.map(([x,y])=>[(x*2**id.z-id.x)*4096,(y*2**id.z-id.y)*4096])),[ring,hole]);
 assert.equal(plain.streetGround,undefined);
 assert.deepEqual(buildRoadGraph([enhanced]),buildRoadGraph([plain]));
});
test('environment shared source: nine tiles are requested and decoded once for both road and environment',async()=>{
 const paths=[];const source=new RoadSource(async url=>{paths.push(url.split('?')[0]);return new Response(url.includes('.json?')?JSON.stringify(metadata):encode());});
 const a=await source.load([cell],'pk.fixture',new AbortController().signal,32);
 assert.equal(paths.length,10);assert.equal(a.decodedSnapshots,9);assert.ok(a.tiles.every(t=>t.environment.features.length===4));
 const b=await source.load([cell],'pk.fixture',new AbortController().signal,0);assert.equal(paths.length,10);assert.equal(b.attempts,0);assert.equal(b.decodedSnapshots,9);assert.strictEqual(a.tiles[0].environment,b.tiles[0].environment);
});
test('environment shared source: reused source snapshots also serve neighbouring WorldCells without new HTTP',async()=>{
 let calls=0;const source=new RoadSource(async url=>{calls++;return new Response(url.includes('.json?')?JSON.stringify(metadata):encode());});
 await source.load([cell],'pk.fixture',new AbortController().signal,32);const result=await source.load([{...cell,x:cell.x+1}],'pk.fixture',new AbortController().signal,0);
 assert.equal(calls,10);assert.equal(result.decodedSnapshots,9);assert.equal(result.sourceZoom,16);
});
test('environment shared source: credential changes reset every decoded layer together',async()=>{
 const source=new RoadSource(async url=>new Response(url.includes('.json?')?JSON.stringify(metadata):encode()));
 const a=await source.load([cell],'pk.a',new AbortController().signal,32);const b=await source.load([cell],'pk.b',new AbortController().signal,32);
 assert.equal(b.attempts,10);assert.notStrictEqual(a.tiles[0].environment,b.tiles[0].environment);assert.equal(b.decodedSnapshots,9);
});
test('environment shared source: batch pressure drops optional environmental views, not valid road data',async()=>{
 const source=new RoadSource(()=>{throw Error('unexpected HTTP');});source.token='pk.fixture';source.metadata={maxzoom:16,attribution:'fixture',version:'1'};
 source.cache.get=key=>({decodedBytes:12*1048576,roadDecodedBytes:128,environment:{key},features:[],digest:'0'.repeat(64)});
 const r=await source.load([cell],'pk.fixture',new AbortController().signal,0);
 assert.equal(r.attempts,0);assert.equal(r.tiles.length,9);assert.ok(r.tiles.every(t=>t.environment===null&&t.environmentError==='ENV_BATCH_BUDGET'));
});

// This adapter contract needs no browser/GPU, and catches the first CI failure.
import * as THREE from 'three';
import {TerrainView} from '../../demo/render/terrain-view.mjs';
import {StreetHaze} from '../../demo/render/street-haze.mjs';
import {createGeoAnchor} from '../../src/geo/enu.ts';
import {geodeticDegrees} from '../../src/geo/geodetic.ts';
test('the sunlight shadow fades at its coverage edge while the flashlight keeps its full beam',()=>{
 const view={haze:new StreetHaze(),resources:new Set(),surfaceDetail:null};
 const packet={anchor:createGeoAnchor(geodeticDegrees(2.34,48.86,42)),sourceId:'real'};
 const own=resource=>TerrainView.prototype.own.call(view,resource);
 const material=TerrainView.prototype.makeGroundMaterial.call(view,packet,null,own);
 const shader={uniforms:{},vertexShader:'',fragmentShader:'#include <shadowmap_pars_fragment>\n#include <lights_fragment_begin>'};
 material.onBeforeCompile(shader);
 assert.ok(shader.uniforms.zeranaDetailMap,'the ground keeps its surface-detail shader');
 assert.match(shader.fragmentShader,/directionalLightShadow\.shadowIntensity\*sunShadowBorder\(vDirectionalShadowCoord\[ i \]\)/);
 assert.match(shader.fragmentShader,/spotLightShadow\.shadowIntensity, spotLightShadow\.shadowBias/);
 assert.match(shader.fragmentShader,/return smoothstep\(/);
 material.dispose();
});
test('environment buffer upload keeps line primitives out of the shader and draw list',()=>{
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,10,2,0],3));
 const material=new THREE.LineBasicMaterial(),line=new THREE.LineSegments(geometry,material),parent=new THREE.Group();parent.add(line);
 line.receiveShadow=true;
 geometry.setDrawRange(1,1);
 const originalTarget={},targetCalls=[];let passes=0;
 const shadowMap={enabled:true,autoUpdate:true,needsUpdate:true};
 const scene=new THREE.Scene(),sun=new THREE.DirectionalLight();scene.fog=new THREE.Fog(0x0f0f0f,10,200);sun.castShadow=true;scene.add(sun);
 const view=Object.assign(Object.create(TerrainView.prototype),{scene,renderer:{
  shadowMap,getRenderTarget:()=>originalTarget,setRenderTarget:t=>targetCalls.push(t),render:warmScene=>{
   passes++;const [mesh]=warmScene.children;assert.equal(mesh.isLineSegments,true);assert.strictEqual(mesh.geometry,geometry);
   assert.equal(mesh.visible,true);assert.equal(mesh.material.visible,false);assert.equal(mesh.frustumCulled,false);
   assert.deepEqual(geometry.drawRange,{start:1,count:1});assert.deepEqual(shadowMap,{enabled:true,autoUpdate:false,needsUpdate:false});
   assert.deepEqual(warmScene.children,[mesh]);assert.equal(warmScene.fog,null);
  }
 }});
 view.warmMesh(line);
 assert.equal(passes,1);assert.deepEqual(targetCalls,[view.warmTarget,originalTarget]);
 assert.deepEqual(geometry.drawRange,{start:1,count:1});assert.deepEqual(shadowMap,{enabled:true,autoUpdate:true,needsUpdate:true});
 assert.deepEqual(view.warmScene.children,[]);assert.strictEqual(line.parent,parent);
 view.renderer.render=()=>{throw Error('draw failure');};assert.throws(()=>view.warmMesh(line),/draw failure/);
 assert.strictEqual(targetCalls.at(-1),originalTarget);assert.deepEqual(view.warmScene.children,[]);
 assert.deepEqual(geometry.drawRange,{start:1,count:1});assert.deepEqual(shadowMap,{enabled:true,autoUpdate:true,needsUpdate:true});
 view.warmTarget.dispose();view.warmMaterial.dispose();
 geometry.dispose();material.dispose();
});

test('court-mask texture follows its ground finish through imagery toggles and replacement',()=>{
 const resources=new Set(), id=cell, view=Object.assign(Object.create(TerrainView.prototype),{
  resources,renderer:{initTexture(){}},surfaceDetail:null,scans:null,cellIndex:new Map(),
 });
 const entry={packet:{id,anchor:createGeoAnchor(geodeticDegrees(2.3,48.8,0))},mesh:{},wallMaterials:[],resources:new Set()};
 view.cellIndex.set(`web-mercator/${id.level}/${id.x}/${id.y}`,entry);
 const own=resource=>{view.own(resource);entry.resources.add(resource);return resource;};
 const cover={size:64,rgba:new Uint8Array(64**2*4).fill(255),materialIds:new Uint8Array(64**2).fill(11),
  sportCourts:{mask:new Uint8Array(64**2).fill(1),layouts:new Float32Array(12)}};
 entry.groundMaterial=view.makeGroundMaterial(entry.packet,cover,own);
 const first=entry.groundMaterial, mask=[...resources].find(resource=>resource.name==='terrain-sport-court-ownership');
 let released=0;mask.addEventListener('dispose',()=>released++);
 const photo={rgba:new Uint8Array(16),width:2,uvScale:1,uvOffset:0};
 view.applyTexture(id, photo);
 assert.equal(entry.mesh.material,entry.photoMaterial);
 assert.ok(resources.has(mask));
 view.applyLandCover(id,cover);
 assert.notEqual(entry.groundMaterial,first);
 assert.equal(released,1);
 assert.ok(!resources.has(mask));
 assert.equal(entry.mesh.material,entry.photoMaterial);
 view.clearTexture(id);
 assert.equal(entry.mesh.material,entry.groundMaterial);
 view.releaseMaterial(entry,entry.groundMaterial);
 assert.equal(resources.size,0);
});

test('adjacent ground textures share the same samples across their edge',()=>{
 const side=4, padded=side+2;
 const tile=(color,id)=>groundCoverTexture({size:side,rgba:Uint8Array.from({length:side**2*4},(_,i)=>i%4===3?255:color+i),
  materialIds:new Uint8Array(side**2).fill(id)});
 const west=tile(32,1),east=tile(88,24),northEast=tile(120,14);
 const pixel=(tile,x,y)=>Array.from(tile.texture.image.data.subarray(4*(y*padded+x),4*(y*padded+x+1)));
 assert.deepEqual(pixel(west,side+1,2),pixel(west,side,2));
 assert.equal(pixel(west,side,2)[3],1);
 stitchGroundCover(west,(x,y)=>x===1?(y===1?northEast.source:y===0?east.source:null):null);
 stitchGroundCover(east,(x,y)=>x===-1&&y===0?west.source:x===0&&y===1?northEast.source:null);
 for(let row=1;row<=side;row++) {
  const [a,b]=[pixel(west,side,row),pixel(west,side+1,row)];
  assert.deepEqual(a,pixel(east,0,row));
  assert.deepEqual(b,pixel(east,1,row));
  assert.equal(a[3],1|COVER_EDGE_BIT);
  assert.equal(b[3],24|COVER_EDGE_BIT);
 }
 assert.equal(pixel(west,side+1,side+1)[3]&COVER_ID_MASK,14);
 assert.equal(pixel(west,2,2)[3],1);
 const previousVersion=west.texture.version;
 stitchGroundCover(west,(x,y)=>x===1?(y===1?northEast.source:y===0?east.source:null):null);
 assert.equal(west.texture.version,previousVersion);
 for(const {texture} of [west,east,northEast])texture.dispose();
});

test('a water texel shares the underlying sand and moisture with the dry cell beside it',()=>{
 const side=4,stride=side+2;
 const tile=(material,alpha)=>groundCoverTexture({size:side,
  rgba:Uint8Array.from({length:side**2*4},(_,i)=>i%4===3?alpha:165),
  materialIds:new Uint8Array(side**2).fill(material)});
 const wetSand=S.SAND|(2<<LAND_COVER_TEXEL.moistureShift);
 const west=tile(S.SAND,LAND_COVER_TEXEL.opaque),east=tile(S.WATER,wetSand);
 const sample=(tile,x,y)=>tile.texture.image.data[4*(y*stride+x)+3];
 assert.equal(sample(east,2,2),wetSand);
 stitchGroundCover(west,(x,y)=>x===1&&y===0?east.source:null);
 stitchGroundCover(east,(x,y)=>x===-1&&y===0?west.source:null);
 assert.equal(sample(west,side,2),S.SAND|COVER_EDGE_BIT);
 assert.equal(sample(west,side+1,2),wetSand|COVER_EDGE_BIT);
 assert.equal(sample(east,1,2),wetSand|COVER_EDGE_BIT);
 assert.equal(east.source.materialIds[0],S.WATER);
 for(const {texture} of [west,east])texture.dispose();
});

test('one neighbour entering or leaving only affects its halo and dependent edge flags',()=>{
 const size=6, stride=size+2, mask=LAND_COVER_TEXEL.sampleMask;
 const source=seed=>{
  const rgba=new Uint8Array(size*size*4), materialIds=new Uint8Array(size*size);
  for(let i=0;i<materialIds.length;i++){
   const x=i%size,y=Math.floor(i/size);
   materialIds[i]=x===1&&y>2?S.GRAVEL:S.GRASS;
   rgba.set([seed,x,y,seed===0?255:S.GRASS|(2<<LAND_COVER_TEXEL.moistureShift)],i*4);
  }
  return {size,rgba,materialIds};
 };
 const home=source(0), tile=groundCoverTexture(home), before=tile.texture.image.data.slice();
 const neighbours=new Map(), directions=[[-1,0],[1,1],[0,1],[1,0],[-1,-1],[0,-1],[-1,1],[1,-1]];
 // Reference each texel against the raw source and a full 3x3 neighbourhood.
 const pixel=(x,y)=>{
  const dx=x===0?-1:x===stride-1?1:0, dy=y===0?-1:y===stride-1?1:0;
  const other=neighbours.get(dx+dy*3);
  const index=n=>other?(n-1+size)%size:Math.min(size-1,Math.max(0,n-1));
  const i=index(x)+size*index(y), src=other??home;
  const rgba=Array.from(src.rgba.subarray(i*4,i*4+4));
  if(rgba[3]===255)rgba[3]=src.materialIds[i];
  return rgba;
 };
 const check=()=>{
  const data=tile.texture.image.data;
  for(let y=0;y<stride;y++)for(let x=0;x<stride;x++){
   const expected=pixel(x,y);
   for(let v=Math.max(y-1,0);v<=Math.min(y+1,stride-1);v++)
    for(let u=Math.max(x-1,0);u<=Math.min(x+1,stride-1);u++)
     if(pixel(u,v)[3] !== (expected[3]&mask))expected[3]|=COVER_EDGE_BIT;
   const at=(y*stride+x)*4;
   assert.deepEqual(Array.from(data.subarray(at,at+4)),expected,`at ${x},${y}`);
  }
 };
 check();
 for(const pass of [1,2,0])for(const [dx,dy] of directions){
  const key=dx+dy*3, other=pass?source(pass*10+key):undefined;
  neighbours.set(key,other);
  const version=tile.texture.version;
  stitchGroundSide(tile,dx,dy,other);
  assert.equal(tile.texture.version,version+1);
  check();
  stitchGroundSide(tile,dx,dy,other);
  assert.equal(tile.texture.version,version+1,'unchanged neighbour avoids a GPU upload');
 }
 assert.deepEqual(tile.texture.image.data,before);
 tile.texture.dispose();
});

test('a streamed cell updates both sides of the world seam and restores the surviving edge on eviction',()=>{
 const view=Object.assign(Object.create(TerrainView.prototype),{cellIndex:new Map(),cellViews:[],resources:new Set()});
 const insert=(x,id)=>{
  const key={...cell,x}, tile=groundCoverTexture({size:4,rgba:new Uint8Array(64).fill(255),materialIds:new Uint8Array(16).fill(id)});
  const entry={root:new THREE.Group(),groundMaterial:{[groundCover]:tile},resources:new Set([tile.texture])};
  view.cellViews.push(entry);
  view.cellIndex.set(`web-mercator/${key.level}/${x}/${key.y}`,entry);
  view.resources.add(tile.texture);
  view.stitchGround(key);
  return tile.texture.image.data;
 };
 const west=insert(2**cell.level-1,S.GRASS), initial=west.slice();
 const east=insert(0,S.GRAVEL);
 assert.equal(west[4*(2*6+5)+3],S.GRAVEL|COVER_EDGE_BIT);
 assert.equal(east[4*(2*6)+3],S.GRASS|COVER_EDGE_BIT);
 view.removeCell({...cell,x:0});
 assert.deepEqual(west,initial);
 view.removeCell({...cell,x:2**cell.level-1});
 assert.equal(view.resources.size,0);
});
