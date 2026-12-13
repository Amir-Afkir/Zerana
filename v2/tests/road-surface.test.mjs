import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { buildRoadSurface, validateRoadSurface, roadSurfaceBytes, ROAD_SURFACE_LIMITS } from '../dist/generation/roads/surface.js';
import { collectRoadCrossings, roadFootprints, metricAt } from '../dist/generation/roads/footprint.js';
import { resolveRoadSurfaceStyle, ROAD_MATERIAL_MODE } from '../dist/generation/roads/surface-style.js';
import { cross2, intersectConvex, partitionConvex, signedArea } from '../dist/generation/roads/convex.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { geodeticToEcef } from '../dist/geo/ecef.js';
import { geodeticRadians } from '../dist/geo/geodetic.js';
import { unprojectMercator } from '../dist/geo/mercator.js';
import { meters } from '../dist/geo/units.js';
import { threeLocalToEcef } from '../dist/geo/three-frame.js';
import { MAKKAH_CLOCK_SITE, MAKKAH_HARAM, MAKKAH_HARAM_SITE, siteLocal, siteMercator } from '../dist/generation/landmarks/catalog.js';
const props = p => normalizeMapboxRoad({class:'street',type:'residential',structure:'none',layer:0,oneway:'false',surface:'paved',...p});
const tile=(lines,options={})=>({providerId:'fixture',version:'1',digest:'0'.repeat(64),z:16,x:32768,y:32768,extent:4096,
 features:[{attributes:props(options.props),lines}],...options});
const graph=lines=>buildRoadGraph([tile(lines)]);
const terrain=(x=65536,y=65536,level=17,n=16)=>buildTerrainCell(cellId(level,x,y),new TerrainSampler(syntheticElevation('flat')),n);
const uvTriangles=p=>Array.from({length:p.triangleCount},(_,i)=>Array.from({length:3},(_,j)=>[p.uvs[p.indices[i*3+j]*2],1-p.uvs[p.indices[i*3+j]*2+1]]).reverse());
const uvArea=p=>uvTriangles(p).reduce((s,t)=>s+Math.abs(signedArea(t)),0);
const mesh=(lines,t=terrain())=>buildRoadSurface(graph(lines),t);
for(const [category,width] of [['STREET',5.5],['FOOTWAY',1.8],['TRACK',3],['CYCLEWAY',2.5],['TRAIL',1.2]]) {
 test(`surface width ${category} is explicitly estimated`,()=>{
  const style=resolveRoadSurfaceStyle({...props({}),category});assert.equal(style.widthMeters,width);assert.equal(style.widthProvenance,'estimated');
 });
}
test('ramp width and one-way street do not infer a lane count',()=>{
 assert.equal(resolveRoadSurfaceStyle(props({class:'motorway_link'})).widthMeters,4);
 assert.equal(resolveRoadSurfaceStyle(props({oneway:'true'})).widthMeters,3.5);
 assert.equal(resolveRoadSurfaceStyle(props({surface:'unpaved'})).material,'earth');
});
for(const p of [{structure:'bridge'},{structure:'tunnel'},{structure:null},{layer:1},{class:'path',type:'steps'},{class:'future'},{class:'construction'}]) {
 test(`deferred road ${JSON.stringify(p)} is not draped`,()=>assert.equal(resolveRoadSurfaceStyle(props(p)),null));
}
test('convex partition preserves area, including an enclosed hole',()=>{
 const a=[[0,0],[10,0],[10,10],[0,10]],b=[[3,3],[7,3],[7,7],[3,7]];
 const parts=partitionConvex(a,b);assert.equal(signedArea(parts.inside),16);
 assert.equal(parts.outside.reduce((s,p)=>s+signedArea(p),0),84);
 for(let i=0;i<parts.outside.length;i++)for(let j=i+1;j<parts.outside.length;j++)assert.ok(Math.abs(signedArea(intersectConvex(parts.outside[i],parts.outside[j])))<1e-12);
});
test('complementary clipping uses shared crossing coordinates',()=>{
 const s=[[0,0],[2,0],[2,2],[0,2]],c=[[1,-1],[3,1],[1,3],[-1,1]],p=partitionConvex(s,c);
 assert.ok(Math.abs(signedArea(p.inside)+p.outside.reduce((n,a)=>n+signedArea(a),0)-4)<1e-12);
});
test('straight corridor has the correct horizontal metric width, not Mercator width',()=>{
 const t=terrain(),p=mesh([[[-100,1024],[4200,1024]]],t),m=metricAt([.5,.5]);
 const width=uvArea(p)*m[1]/2**17;
 assert.ok(Math.abs(width-5.5)<.002,`${width}`);assert.ok(p.triangleCount>0);validateRoadSurface(p,t);
});
test('a dense street can abandon detail generation before it exceeds the admission budget',()=>{
 const t=terrain(),g=graph([[[100,1024],[4000,1024]]]);
 const detailed=buildRoadSurface(g,t,undefined,{streetDetails:true,denseSidewalks:true});
 assert.ok(detailed.walkableIndices.length>0);
 const budget=roadSurfaceBytes(detailed)+detailed.walkableIndices.length*20;
 assert.throws(()=>buildRoadSurface(g,t,undefined,{streetDetails:true,denseSidewalks:true,
  roadAndColliderBudgetBytes:budget-2048}),/ROAD_SURFACE_BYTES_BUDGET/);
 const accepted=buildRoadSurface(g,t,undefined,{streetDetails:true,denseSidewalks:true,
  roadAndColliderBudgetBytes:budget+1});
 assert.deepEqual(accepted,detailed);
 const painted=buildRoadSurface(g,t,undefined,{streetDetails:true,paintOnly:true});
 assert.ok(painted.triangleCount>0&&painted.walkableIndices.length===0);
});
test('ribbon whose centerline is exactly at the cell border covers BOTH cells',()=>{
 const g=graph([[[2048,-100],[2048,4200]]]);
 const a=buildRoadSurface(g,terrain()),b=buildRoadSurface(g,terrain(65537));
 assert.ok(a.triangleCount>0&&b.triangleCount>0);assert.ok(Math.abs(uvArea(a)-uvArea(b))<1e-7);
});
test('a centerline outside a cell can still contribute its road edge inside',()=>{
 const g=graph([[[2050,-100],[2050,4200]]]);assert.ok(buildRoadSurface(g,terrain()).triangleCount>0);
});
test('sett frontage reaches the wall on the terrain without overlapping the roadway',()=>{
 const t=terrain(), g=buildRoadGraph([tile([[[-100,1024],[4200,1024]]],
   {props:{class:'pedestrian',type:'pedestrian',surface:'sett'}})]);
 const [mx,my]=metricAt([.5,.5]);
 const center=.5+1024/(4096*2**16);
 const wall=center+4/my,oppositeWall=center-4/my;
 const x=.5+10/mx,right=.5+50/mx, overlap=center+1/my;
 const oppositeOverlap=center-1/my;
 const p=buildRoadSurface(g,t,undefined,{streetDetails:true,paintOnly:true,
   settFrontages:[[[x,overlap],[right,overlap],[right,wall],[x,wall]],
     [[x,oppositeOverlap],[right,oppositeOverlap],[right,oppositeWall],[x,oppositeWall]]]});
 validateRoadSurface(p,t);
 const modes=new Set(p.paintCoordinates.filter((_,i)=>i%3===2));
 assert.ok(modes.has(ROAD_MATERIAL_MODE.stoneSetts)&&modes.has(ROAD_MATERIAL_MODE.settFrontage));
 const triangles=uvTriangles(p);
 const frontageArea=triangles.reduce((area,triangle,i)=>p.paintCoordinates[p.indices[i*3]*3+2]===ROAD_MATERIAL_MODE.settFrontage?
   area+Math.abs(signedArea(triangle)):area,0)/(2**34)*mx*my;
 assert.ok(Math.abs(frontageArea-2*40*(4-1.5))<.05,`frontage area ${frontageArea}`);
 assert.equal(p.walkableIndices.length,0);
});
for(const [roadClass,mode] of [['primary',2],['street',0]])test(`${roadClass} uses the same road metric and phase across WorldCell seams`,()=>{
 const g=buildRoadGraph([tile([[[-100,1024],[4200,1024]]],{props:{class:roadClass}})]);
 const details={streetDetails:true};
 const a=buildRoadSurface(g,terrain(),undefined,details),b=buildRoadSurface(g,terrain(65537),undefined,details);
 const boundary=(packet,u)=>{
  const values=[];
  for(let i=0;i<packet.uvs.length/2;i++)if(Math.abs(packet.uvs[i*2]-u)<1e-7){
   const coordinate=[...packet.paintCoordinates.slice(i*3,i*3+3)];
   if(coordinate[2]===mode)values.push(coordinate);
  }
  return values;
 };
 const west=boundary(a,1),east=boundary(b,0);
 assert.ok(west.length>=2&&east.length>=2);
 assert.ok(west.some(([along,across])=>along>1&&Math.abs(across)>.9));
 for(const [along,across] of west)assert.ok(east.some(p=>Math.abs(p[0]-along)<.001&&Math.abs(p[1]-across)<.001));
 const t=terrain();
 assert.throws(()=>validateRoadSurface({...a,paintCoordinates:new Float32Array(a.paintCoordinates.length).fill(ROAD_MATERIAL_MODE.settFrontage+1)},t),/CONTRACT/);
});
test('ground railway rails cross asphalt while ballast stops at the road',()=>{
 const railway={attributes:props({class:'major_rail',type:'rail',surface:undefined,layer:undefined}),lines:[[[300,1024],[1700,1024]]]};
 const road={attributes:props({class:'primary'}),lines:[[[1024,300],[1024,1700]]]};
 const g=buildRoadGraph([tile(undefined,{features:[railway,road]})]);
 const packet=buildRoadSurface(g,terrain());
 const triangles=uvTriangles(packet);
 const modes=triangles.map((_,i)=>packet.paintCoordinates[packet.indices[i*3]*3+2]);
 const coverage=(mode,area)=>triangles.filter((_,i)=>modes[i]===mode)
   .reduce((sum,polygon)=>sum+Math.abs(signedArea(intersectConvex(polygon,area))),0);
 const crossroad=[[.497,.49],[.503,.49],[.503,.51],[.497,.51]];
 const verge=[[.39,.49],[.41,.49],[.41,.51],[.39,.51]];
 assert.ok(coverage(ROAD_MATERIAL_MODE.steelRail,crossroad)>0);
 assert.ok(coverage(2,crossroad)>0);
 assert.equal(coverage(ROAD_MATERIAL_MODE.ballast,crossroad),0);
 assert.ok(coverage(ROAD_MATERIAL_MODE.ballast,verge)>0);
 assert.equal(packet.walkableIndices.length,0);
});
test('tram rails match at a cell border and tunnel and elevated axes stay out of the ground mesh',()=>{
 const line=[[300,1024],[3200,1024]];
 const feature=(structure,layer,points=line)=>({attributes:props({class:'minor_rail',type:'tram',structure,layer}),lines:[points]});
 const opposite={attributes:props({class:'minor_rail',type:'tram',oneway:'true'}),lines:[[...line].reverse()]};
 const g=buildRoadGraph([tile(undefined,{features:[feature('none',undefined),opposite,
   feature('tunnel',-1,[[400,1600],[3100,1600]]),feature('bridge',1,[[400,1400],[3100,1400]])]})]);
 const sides=[buildRoadSurface(g,terrain()),buildRoadSurface(g,terrain(65537))];
 const seam=(packet,border)=>Array.from(packet.uvs).filter((_,i)=>i%2===0).flatMap((u,i)=>
  Math.abs(u-border)<1e-7 ? [packet.uvs[i*2+1]] : []).sort((a,b)=>a-b);
 for(const p of sides){
  assert.ok(p.triangleCount>0);
  assert.ok(p.paintCoordinates.every((n,i)=>i%3!==2||n===ROAD_MATERIAL_MODE.steelRail));
  assert.ok(p.uvs.every((n,i)=>i%2===0||Math.abs(n-.5)<.004));
  assert.equal(p.walkableIndices.length,0);
  assert.equal(p.primitiveCount,2);
 }
 const west=seam(sides[0],1),east=seam(sides[1],0);
 assert.ok(west.length>=4);
 assert.deepEqual(west,east);
});
test('unpaved routes keep the same feathering coordinates across cells and around endpoints',()=>{
 const g=buildRoadGraph([tile([[[300,1024],[3200,1024]]],{props:{class:'track',type:'track',surface:'unpaved'}})]);
 const collect=(packet,mode,edge)=>Array.from(packet.uvs).flatMap((u,i)=>
  i%2===0 && (edge===undefined||Math.abs(u-edge)<1e-7) &&
  packet.paintCoordinates[i/2*3+2]===mode ? [[...packet.paintCoordinates.slice(i/2*3,i/2*3+2)]] : []);
 const left=terrain(), right=terrain(65537);
 const a=buildRoadSurface(g,left), b=buildRoadSurface(g,right);
 validateRoadSurface(a,left);validateRoadSurface(b,right);
 for(const [x,y] of [[a,1],[b,0]]){
  const across=collect(x,ROAD_MATERIAL_MODE.earth,y).map(point=>point[1]);
  assert.ok(across.some(v=>v>.99)&&across.some(v=>v<-.99));
  assert.ok(collect(x,ROAD_MATERIAL_MODE.earthJoin).some(([east,south])=>Math.abs(east)>.5&&Math.abs(south)>.35));
  assert.equal(x.walkableIndices.length,0);
 }
});
for(const [name,lines] of [
 ['right turn',[[[300,900],[1000,900],[1000,1600]]]],
 ['acute turn',[[[200,900],[1700,900],[210,915]]]],
 ['T junction',[[[-100,1024],[1024,1024],[4200,1024]],[[1024,1024],[1024,4200]]]],
 ['X junction',[[[-100,1024],[1024,1024],[4200,1024]],[[1024,-100],[1024,1024],[1024,4200]]]],
 ['roundabout',[[[700,700],[1400,700],[1400,1400],[700,1400],[700,700]]]],
 ]) {
 test(`${name}: finite, bounded, nonoverlapping surface triangles`,()=>{
  const p=mesh(lines),triangles=uvTriangles(p);assert.ok(p.triangleCount>0);
  for(let i=0;i<triangles.length;i++)for(let j=i+1;j<triangles.length;j++) {
   const area=Math.abs(signedArea(intersectConvex(triangles[i],triangles[j])));
   assert.ok(area<1e-8,`overlap ${i}/${j}: ${area}`);
  }
  assert.ok(roadSurfaceBytes(p)<ROAD_SURFACE_LIMITS.maxBytes);
  if(name==='roundabout')assert.ok(!triangles.some(t=>Math.abs(signedArea(intersectConvex(t,[[.24,.24],[.26,.24],[.26,.26],[.24,.26]])))>1e-12));
 });
}
test('ground crossings do not modify cartographic topology',()=>{
 const g=graph([[[0,1024],[4096,1024]],[[1024,0],[1024,4096]]]);
 const before=JSON.stringify(g,(_,v)=>typeof v==='bigint'?String(v):v);buildRoadSurface(g,terrain());
 assert.equal(JSON.stringify(g,(_,v)=>typeof v==='bigint'?String(v):v),before);assert.equal(g.nodes.length,4);
});

function roadThroughLandmark(site,start,end,crossings=[]) {
 const path=[start,end].map(([x,z])=>siteMercator(site,x,z));
 const tilesAt=level=>{
  const n=2**level, result=[];
  const xs=path.map(p=>Math.floor(p.u*n)),ys=path.map(p=>Math.floor(p.v*n));
  for(let x=Math.min(...xs);x<=Math.max(...xs);x++)for(let y=Math.min(...ys);y<=Math.max(...ys);y++)result.push([x,y]);
  return result;
 };
 const graph=buildRoadGraph(tilesAt(16).map(([x,y])=>tile([path.map(({u,v})=>
  [Math.round((u*2**16-x)*4096),Math.round((v*2**16-y)*4096)])],{x,y})));
 const detail={streetDetails:true,crossingPoints:crossings.map(([x,z])=>siteMercator(site,x,z))};
 return tilesAt(19).map(([x,y])=>{
  const t=terrain(x,y,19,32), preview={...t,altitudeAuthority:'preview-only',verticalReference:'UNRESOLVED_DATUM_PREVIEW'};
  return {before:buildRoadSurface(graph,t,undefined,detail),after:buildRoadSurface(graph,preview,undefined,detail),local:(packet,i)=>
   siteLocal(site,(x+packet.uvs[i*2])/2**19,(y+1-packet.uvs[i*2+1])/2**19)};
 });
}

test('generic street, curb and paint stop at the Haram apron while the exterior survives',()=>{
 const {gate,apron}=MAKKAH_HARAM, south=apron[3];
 const patches=roadThroughLandmark(MAKKAH_HARAM_SITE,[gate.x,south-24],[gate.x,south+24],[[gate.x,south-10],[gate.x,south+10]]);
 const roadVertices=(kind,index)=>patches.flatMap(p=>Array.from(p[kind][index],i=>p.local(p[kind],i)));
 assert.ok(roadVertices('before','indices').some(([,z])=>z<south-10));
 const exterior=roadVertices('after','indices'), curbs=roadVertices('after','walkableIndices');
 assert.ok(exterior.some(([,z])=>z>south+10));
 assert.ok(curbs.length>0,'the exterior curb still has a collider');
 assert.ok([...exterior,...curbs].every(([,z])=>z>=south-.001));
 const paint=patches.flatMap(({after,local})=>Array.from(after.indices).filter(i=>after.paintCoordinates[i*3+2]===4).map(i=>local(after,i)));
 assert.ok(paint.length>0&&paint.every(([,z])=>z>=south-.001));
});

test('road surface survives the actual gap between Abraj towers',()=>{
 const patches=roadThroughLandmark(MAKKAH_CLOCK_SITE,[20,0],[72,0]);
 const exterior=patches.flatMap(({after,local})=>Array.from(after.indices,i=>local(after,i)));
 assert.ok(exterior.some(([x])=>x>40&&x<50));
 assert.ok(exterior.every(([x])=>x>=37-.001&&x<=53+.001));
});
test('input arrival order does not change surface byte buffers',()=>{
 const t=terrain(),a=tile([[[0,1024],[1024,1024],[4096,1024]],[[1024,0],[1024,1024],[1024,4096]]]);
 const b={...a,features:[{...a.features[0],lines:[...a.features[0].lines].reverse()}]};
 const p=buildRoadSurface(buildRoadGraph([a]),t),q=buildRoadSurface(buildRoadGraph([b]),t);
 assert.deepEqual(p,q);
});
test('drape subdivides at EVERY terrain triangle, including a steep ridge',()=>{
 const t=terrain();for(let i=0;i<t.positions.length/3;i++)t.positions[i*3+1]=(i%17===8?20:0);
 const p=mesh([[[0,700],[4096,1800]]],t);
 for(let i=0;i<p.positions.length/3;i++){
  const x=p.uvs[i*2]*16,y=(1-p.uvs[i*2+1])*16,c=Math.min(15,Math.floor(x)),r=Math.min(15,Math.floor(y));
  const dx=x-c,dy=y-r,a=r*17+c,ids=dx+dy<=1?[a,a+17,a+1]:[a+1,a+17,a+18];
  const w=dx+dy<=1?[1-dx-dy,dy,dx]:[1-dy,1-dx,dx+dy-1];
  for(let k=0;k<3;k++)assert.ok(Math.abs(w.reduce((s,w,j)=>s+w*t.positions[ids[j]*3+k],0)-p.positions[i*3+k])<.0003);
 }
});
for(const y of [0,14000,32768,52000,65535]) {
 test(`metric footprint at source latitude row ${y} remains metre-sized`,()=>{
  const g=buildRoadGraph([tile([[[0,1024],[4096,1024]]],{y})]);
  const f=roadFootprints(g,cellId(17,65536,y*2)).find(p=>!p.key.startsWith('node/'));
  const a=f.polygon[0],b=f.polygon.at(-1),m=metricAt([(a[0]+b[0])/2,(a[1]+b[1])/2]);
  assert.ok(Math.abs(Math.hypot((b[0]-a[0])*m[0],(b[1]-a[1])*m[1])-5.5)<.0001);
 });
}
test('antimeridian surface pieces remain in their cell and match after ECEF transform',()=>{
 const g=buildRoadGraph([tile([[[0,1024],[4096,1024]]],{x:65535}),tile([[[0,1024],[4096,1024]]],{x:0})]);
 const a=terrain(131071),b=terrain(0),p=buildRoadSurface(g,a),q=buildRoadSurface(g,b);
 const boundary=(p,t,u)=>{const out=[];for(let i=0;i<p.positions.length/3;i++)if(Math.abs(p.uvs[i*2]-u)<1e-7)out.push(threeLocalToEcef([...p.positions.slice(i*3,i*3+3)],t.anchor));return out;};
 const aa=boundary(p,a,1),bb=boundary(q,b,0);assert.ok(aa.length&&bb.length);
 for(const v of aa)assert.ok(bb.some(w=>Math.hypot(v.xMeters-w.xMeters,v.yMeters-w.yMeters,v.zMeters-w.zMeters)<.001));
});
test('surface packet rejects wrong terrain, stale policy, NaNs and oversized data',()=>{
 const t=terrain(),p=mesh([[[0,1024],[4096,1024]]],t);
 for(const change of [{terrainSourceId:'other'},{styleVersion:'other'},{cellKey:'other'},{positions:new Float32Array([NaN])},{primitiveCount:NaN},{junctionCount:1e9},{estimatedWidthCount:-1},{colors:new Float32Array(p.colors.length).fill(2)}])assert.throws(()=>validateRoadSurface({...p,...change},t),/CONTRACT/);
});
test('empty road coverage is a valid terminal ready packet',()=>{
 const p=buildRoadSurface(buildRoadGraph([]),terrain());assert.equal(p.triangleCount,0);assert.equal(p.widthAuthority,'estimated-horizontal-meters');
});

test('explicit ground with missing drawing layer can render without inventing a graph stratum',()=>assert.ok(resolveRoadSurfaceStyle(props({layer:null}))));

// Independent measurement: ECEF endpoint distance, not inversion of metricAt.
test('horizontal widths measured in ECEF across 36 latitude/direction cases',()=>{
 const ecef=p=>{const g=unprojectMercator({u:p[0],v:p[1]});return geodeticToEcef(geodeticRadians(g.longitudeRad,g.latitudeRad,meters(0)));};
 for(const y of [0,4000,14000,25000,32768,43000,52000,62000,65535])for(const slope of [0,.5,1,2]){
  const g=buildRoadGraph([tile([[[0,1200],[600,1200+600*slope]]],{y})]);
  const f=roadFootprints(g,cellId(17,65536,y*2)).find(p=>!p.key.startsWith('node/'));
  const a=ecef(f.polygon[0]),b=ecef(f.polygon.at(-1));
  const width=Math.hypot(b.xMeters-a.xMeters,b.yMeters-a.yMeters,b.zMeters-a.zMeters);
  assert.ok(Math.abs(width-5.5)<.00001,`${y}/${slope}: ${width}`);
 }
});

test('indexed surfaces preserve every expanded GPU attribute from the pinned PR10 baseline',async()=>{
 const fs=await import('node:fs'),crypto=await import('node:crypto');
 const f=JSON.parse(fs.readFileSync(new URL('fixtures/road-surface-expanded-v1.json',import.meta.url)));
 for(const item of f.cases){
  const p=mesh(item.lines),h=crypto.createHash('sha256');assert.equal(p.triangleCount,item.triangles);
  for(const [name,size] of [['positions',3],['normals',3],['colors',3],['uvs',2]]){
   const expanded=new Float32Array(p.indices.length*size);
   p.indices.forEach((index,i)=>expanded.set(p[name].subarray(index*size,index*size+size),i*size));h.update(Buffer.from(expanded.buffer));
  }
  assert.equal(h.digest('hex'),item.sha256);
 }
});
test('dense street fixture exceeds the old expanded-vertex ceiling without increasing the payload budget',()=>{
 const qs=Array.from({length:22},(_,i)=>Math.round(100+i*1800/21)),lines=[];
 for(const q of qs){lines.push(qs.map(p=>[p,q]));lines.push(qs.map(p=>[q,p]));}
 const p=mesh(lines,terrain(65536,65536,17,32));assert.ok(p.indices.length>24000);
 assert.ok(p.positions.length/3<=24000);assert.ok(roadSurfaceBytes(p)<=2*1024*1024);
});
test('surface packet indices are validated before renderer adoption',()=>{
 const t=terrain(),p=mesh([[[0,1024],[4096,1024]]],t);
 for(const indices of [new Uint16Array([65535,0,0]),new Uint16Array(2),new Uint32Array(p.indices)])
  assert.throws(()=>validateRoadSurface({...p,indices},t),/CONTRACT/);
});

test('raised pavement, bevels and relief collider follow the same wet-clipped road surface',()=>{
 const t=terrain(),g=graph([[[100,1024],[4000,1024]]]);
 const details={streetDetails:true};
 const road=buildRoadSurface(g,t,undefined,details);
 assert.ok(road.walkableIndices.length>0);
 assert.ok(Math.max(...Array.from(road.walkableIndices,i=>road.positions[i*3+1]))>=.119);
 const wets=new Map(Array.from({length:2*t.subdivisions**2},(_,i)=>[i,[]]));
 const wet=buildRoadSurface(g,t,wets,details);
 assert.equal(wet.triangleCount,0);assert.equal(wet.walkableIndices.length,0);
 assert.throws(()=>validateRoadSurface({...road,walkableIndices:new Uint16Array([0,0,0])},t),/CONTRACT/);
});

test('mapped sidewalk semantics and a crossing point create disjoint raised approaches and zebra paint',()=>{
 const t=terrain(),street=props({bike_lane:'left'}),sidewalk=props({class:'path',type:'sidewalk'});
 const point={u:.5+1024/(4096*2**16),v:.5+1024/(4096*2**16)};
 assert.equal(sidewalk.pedestrianRole,'sidewalk');
 assert.equal(props({class:'path',type:'crossing'}).pedestrianRole,'crossing');
 assert.equal(street.bikeLane,'left');
 const source=tile([],{features:[{attributes:street,lines:[[[100,1024],[4000,1024]]]},
  {attributes:sidewalk,lines:[[[100,1048],[4000,1048]]]}]});
 const road=buildRoadSurface(buildRoadGraph([source]),t,undefined,{streetDetails:true,crossingPoints:[point]});
 const modes=road.paintCoordinates.filter((_,i)=>i%3===2);
 assert.ok(modes.includes(4));assert.ok(modes.includes(5));
 assert.ok(modes.includes(8));assert.ok(modes.includes(ROAD_MATERIAL_MODE.curb));
 const curbClearance=[...road.walkableIndices].map(i=>[road.uvs[i*2],road.positions[i*3+1]]);
 assert.ok(curbClearance.some(([u,y])=>Math.abs(u-.5)<.006&&y<.04),'raised approach lowers at crossing');
 assert.ok(curbClearance.some(([u,y])=>Math.abs(u-.5)>.02&&y>.11),'same sidewalk is raised clear of crossing');
});

test('a crossing trace paints the carriageway without adding pavement over open ground',()=>{
 const t=terrain(), source=tile([],{features:[
  {attributes:props(),lines:[[[100,1024],[4000,1024]]]},
  {attributes:props({class:'path',type:'crossing'}),lines:[[[1024,940],[1024,1108]]]},
 ]});
 const g=buildRoadGraph([source]),plain=buildRoadSurface(g,t);
 const painted=buildRoadSurface(g,t,undefined,{streetDetails:true,paintOnly:true});
 assert.ok(Math.abs(uvArea(plain)-uvArea(painted))<1e-8);
 const zebra=Array.from({length:painted.positions.length/3},(_,i)=>i)
  .filter(i=>painted.paintCoordinates[3*i+2]===4);
 assert.ok(zebra.length>0);
 assert.ok(zebra.every(i=>Math.abs(painted.positions[3*i+2])<2.76));
});

test('a surveyed crossing replaces source fragments and keeps the paint phase across a cell seam',()=>{
 const coord=(x,y)=>[.5+x/(4096*2**16),.5+y/(4096*2**16)];
 const source=tile([],{features:[
  {attributes:props(),lines:[[[2048,200],[2048,1800]]]},
  {attributes:props({class:'path',type:'crossing'}),lines:[[[2000,1024],[2048,1024],[2100,1025]]]},
 ]});
 const g=buildRoadGraph([source]);
 const crossing={key:'survey',a:coord(2000,1024),b:coord(2100,1025)};
 const [u,v]=coord(2048,1024);
 const seam=(t,x)=>{
  const crossings=collectRoadCrossings(g,t.id,[{u,v}], [crossing]);
  assert.deepEqual(crossings.map(mark=>mark.key),['survey']);
  const packet=buildRoadSurface(g,t,undefined,{streetDetails:true,crossings});
  return [...packet.uvs.keys()].filter(i=>i%2===0&&Math.abs(packet.uvs[i]-x)<1e-7&&packet.paintCoordinates[i/2*3+2]===4)
    .map(i=>[...packet.paintCoordinates.slice(i/2*3,i/2*3+2)]);
 };
 const west=seam(terrain(),1),east=seam(terrain(65537),0);
 assert.ok(west.length>=2&&east.length>=2);
 for(const [along,across] of west)assert.ok(east.some(([a,b])=>Math.abs(a-along)<.001&&Math.abs(b-across)<.001));
});

test('a mapped level platform excludes inferred curbs while the outer sidewalk stays raised',()=>{
 const t=terrain(), g=graph([[[100,1024],[1950,1024]]]);
 const coord=(x,y)=>[.5+x/(4096*2**16),.5+y/(4096*2**16)];
 const levelRoadAreas=[[[90,1040],[1960,1040],[1960,1065],[90,1065]].map(([x,y])=>coord(x,y))];
 const packet=buildRoadSurface(g,t,undefined,{streetDetails:true,levelRoadAreas});
 assert.ok(packet.walkableIndices.length>0);
 assert.ok(packet.walkableIndices.every(index=>packet.uvs[index*2+1]>.5));
});

test('a secondary road gains a walkable curb only where the frontage reaches the full sidewalk width',()=>{
 const t=terrain(), g=buildRoadGraph([tile([[[100,1024],[3900,1024]]],
   {props:{class:'secondary',type:'secondary'}})]);
 const coord=(x,y)=>[.5+x/(4096*2**16),.5+y/(4096*2**16)];
 const area=[[400,1045],[1250,1045],[1250,1070],[400,1070]].map(([x,y])=>coord(x,y));
 const plain=buildRoadSurface(g,t,undefined,{streetDetails:true});
 assert.equal(plain.walkableIndices.length,0);
 const road=buildRoadSurface(g,t,undefined,{streetDetails:true,frontageAreas:[area]});
 validateRoadSurface(road,t);
 assert.ok(road.walkableIndices.length>0);
 for(const i of road.walkableIndices){
  assert.ok(road.uvs[i*2]>=400/2048-1e-6&&road.uvs[i*2]<=1250/2048+1e-6);
  assert.ok(1-road.uvs[i*2+1]>.5);
 }
 const narrow=area.map(([u,v])=>[u,Math.min(v,coord(0,1051)[1])]);
 assert.equal(buildRoadSurface(g,t,undefined,{streetDetails:true,frontageAreas:[narrow]}).walkableIndices.length,0);
});

test('a mapped crossing landing connects to a nearby supported walk and lowers the curb',()=>{
 const t=terrain(),coord=(x,y)=>[.5+x/(4096*2**16),.5+y/(4096*2**16)];
 const feature=(line,attributes)=>({attributes:props(attributes),lines:[line]});
 const street=feature([[100,1024],[3900,1024]],{class:'service',type:'service'});
 const walk=feature([[915,950],[915,994]],{class:'path',type:'sidewalk'});
 const crossing=feature([[915,994],[915,1060]],{class:'path',type:'crossing'});
 const g=buildRoadGraph([tile([],{features:[street,walk,crossing]})]);
 const area=[[400,996],[900,996],[900,1014],[400,1014]].map(([x,y])=>coord(x,y));
 const options={streetDetails:true,frontageAreas:[area]};
 const landings=primitives=>primitives.filter(f=>f.key.startsWith('walk/landing/'));
 const footprints=roadFootprints(g,t.id,options), joins=landings(footprints);
 assert.equal(joins.length,6);
 assert.ok(joins.some(join=>join.heightAt));
 const mouth=coord(915,994);
 for(const f of footprints.filter(f=>f.key.startsWith('walk/')&&!f.key.startsWith('walk/landing/')&&f.style.priority===1.45)){
  if(f.polygon.some(point=>Math.abs(point[1]-mouth[1])<1e-12))assert.equal(f.heightAt?.(mouth)??0,0);
 }
 assert.equal(landings(roadFootprints(g,t.id,{streetDetails:true})).length,0);
 const unmapped=buildRoadGraph([tile([],{features:[street,walk]})]);
 assert.equal(landings(roadFootprints(unmapped,t.id,options)).length,0);
 const wrongWay=buildRoadGraph([tile([],{features:[street,crossing,feature([[915,994],[875,994]],{class:'path',type:'sidewalk'})]})]);
 assert.equal(landings(roadFootprints(wrongWay,t.id,options)).length,0);
 const road=buildRoadSurface(g,t,undefined,options);
 validateRoadSurface(road,t);
 assert.ok(road.walkableIndices.length>0);
});

test('raised sidewalk joins its outer bend and keeps a matched curb through a cell boundary',()=>{
 const details={streetDetails:true},west=terrain(),east=terrain(65537);
 const turn=buildRoadSurface(graph([[[100,1024],[1024,1024],[1024,1800]]]),west,undefined,details);
 const corner=[1041/2048,1007/2048];
 const raisedCorner=Array.from({length:turn.walkableIndices.length/3},(_,i)=>
  Array.from(turn.walkableIndices.subarray(3*i,3*i+3),j=>[turn.uvs[2*j],1-turn.uvs[2*j+1]])).some(triangle=>{
  const checks=triangle.map((p,i)=>cross2(p,triangle[(i+1)%3],corner));
  return checks.every(s=>s>=-1e-10)||checks.every(s=>s<=1e-10);
 });
 assert.ok(raisedCorner,'outside of the bend has a continuous raised sidewalk');
 const g=graph([[[100,1024],[4000,1024]]]);
 const edge=(t,u)=>{
  const road=buildRoadSurface(g,t,undefined,details);
  return [...new Set(road.walkableIndices)].filter(i=>Math.abs(road.uvs[2*i]-u)<1e-7)
   .map(i=>threeLocalToEcef([...road.positions.slice(3*i,3*i+3)],t.anchor));
 };
 const left=edge(west,1),right=edge(east,0);
 assert.ok(left.length>=8&&right.length>=8);
 for(const p of left) assert.ok(right.some(q=>Math.hypot(p.xMeters-q.xMeters,p.yMeters-q.yMeters,p.zMeters-q.zMeters)<.002));
});
