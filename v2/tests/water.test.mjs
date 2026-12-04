import test from 'node:test';
import assert from 'node:assert/strict';
import { fraction,value,box } from '../dist/generation/roads/exact.js';
import { rectangle,area2,partition,intersect,bounds } from '../dist/generation/water/geometry.js';
import { buildHydroRegion,hydroLevel } from '../dist/generation/water/hydro.js';
import { buildWaterSurface,validateWaterPacket,waterPacketBytes,assertWaterReadSets } from '../dist/generation/water/surface.js';
import { WATER_LIMITS as L } from '../dist/generation/water/model.js';
import { canonicalizeEnvironmentTile } from '../dist/generation/environment/kernel.js';
import { normalizeMapboxEnvironment } from '../dist/providers/vectors/mapbox-environment.js';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { threeLocalToEcef } from '../dist/geo/three-frame.js';
import { ecefToGeodetic } from '../dist/geo/ecef.js';
import { projectMercator } from '../dist/geo/mercator.js';
import { certifyHydroTriangles } from '../dist/generation/hydro/certificate.js';
const z=16,x=32768,y=32768;
const rect=(w,n,e,s)=>rectangle({west:fraction(w),north:fraction(n),east:fraction(e),south:fraction(s)});
function geometry(xx=x,yy=y){const core=box(z,xx,yy),p=rectangle(core);return {z,x:xx,y:yy,core,sourceKey:`16/${xx}/${yy}@${'a'.repeat(64)}`,primitives:[{polygon:p,bounds:core,key:'area',kind:'area',basinKey:null}],basins:[],deferredWaterways:0};}
function tiles(xx=x,yy=y){return Array.from({length:9},(_,i)=>{
 const tx=(xx+i%3-1+65536)%65536,ty=yy+Math.floor(i/3)-1;
 return canonicalizeEnvironmentTile({z,x:tx,y:ty,providerId:'fixture',version:'1',digest:'a'.repeat(64),layers:[{name:'water',extent:4096,state:'present',features:[{sourceIndex:0,geometry:'polygon',attributes:normalizeMapboxEnvironment('water',{}),paths:[[[0,0],[4096,0],[4096,4096],[0,4096]]]}]}]});
});}
const source={id:'synthetic-water-height',verticalReference:'ELLIPSOIDAL_WGS84',provenance:'synthetic',heightAt:p=>{
 const uv=projectMercator(p.longitudeRad,p.latitudeRad);return 12+Math.sin(uv.u*400)*2+Math.cos(uv.v*200);}};
const terrain=id=>buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),32);
const region=(g=geometry())=>buildHydroRegion(g,tiles(g.x,g.y),source);
const serial=p=>JSON.stringify(p,(_,v)=>typeof v==='bigint'?v.toString():v);

test('water exact partition conserves area and does not split disjoint or touching shapes',()=>{
 const a=rect(0,0,10,10);
 for(const b of [rect(20,20,30,30),rect(10,0,20,10)]){const p=partition(a,b);assert.equal(p.inside.length,0);assert.equal(p.outside.length,1);assert.equal(serial(p.outside[0]),serial(a));}
 const cut=partition(a,rect(2,3,7,8));assert.equal(value(area2(a)),value(area2(cut.inside))+cut.outside.reduce((s,p)=>s+value(area2(p)),0));
});
test('water exact rational cuts agree regardless of fragment and clipping order',()=>{
 const triangle=[{u:fraction(1,3),v:fraction(-2,5)},{u:fraction(7,3),v:fraction(2,7)},{u:fraction(-1,5),v:fraction(9,4)}];
 const a=rect(0,0,1,1),b=rect(0,0,2,2);
 assert.equal(value(area2(intersect(intersect(triangle,a),b))),value(area2(intersect(intersect(triangle,b),a))));
});
test('water regional nodes agree across source boundaries and reversed request order',()=>{
 const a=region(),b=region(geometry(x+1,y));
 for(let i=0;i<=L.gridDivisions;i++)assert.equal(a.levels[i*17+16],b.levels[i*17]);
 const reversed=buildHydroRegion(geometry(),tiles().reverse(),source);assert.deepEqual(a.levels,reversed.levels);
});
test('water region refuses missing coverage and nodata instead of inventing zero metres',()=>{
 assert.throws(()=>buildHydroRegion(geometry(),tiles().slice(1),source),/CONTEXT/);
 assert.throws(()=>buildHydroRegion(geometry(),tiles(),{...source,heightAt:()=>NaN}),/UNRESOLVED/);
});
test('water antimeridian nodes use the same wrapped source samples',()=>{
 const a=region(geometry(65535,y)),b=region(geometry(0,y));
 for(let i=0;i<=16;i++)assert.equal(a.levels[i*17+16],b.levels[i*17]);
});
test('water interpolated profiles preserve node heights and affine source gradients',()=>{
 const r=region();assert.equal(hydroLevel(r,x/65536,y/65536),r.levels[0]);
 assert.equal(hydroLevel(r,(x+1)/65536,(y+1)/65536),r.levels.at(-1));
 assert.throws(()=>hydroLevel(r,(x+2)/65536,y/65536),/OUTSIDE/);
});
test('water shared enclosed level stays constant across all four WorldCells',()=>{
 const g=geometry();g.primitives=g.primitives.map(p=>({...p,basinKey:'pond'}));
 const r={...region(g),basinLevels:new Map([['pond',17.5]])};
 for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
  const t=terrain(cellId(17,x*2+dx,y*2+dy)),before=t.positions.slice(),p=buildWaterSurface(r,t);
  assert.ok(p.triangleCount>0);assert.equal(p.minLevelMeters,17.5);assert.equal(p.maxLevelMeters,17.5);assert.deepEqual(before,t.positions);
  assert.equal(p.terrainModified,false);assert.equal(p.collidersAdded,0);assert.equal(p.swimming,false);
 }
});

const localRing=(w,n,e,s)=>rectangle({west:fraction(x*256+w,2**z*256),north:fraction(y*256+n,2**z*256),
 east:fraction(x*256+e,2**z*256),south:fraction(y*256+s,2**z*256)});
function standingRegion(g,rings,polygons,open=[]) {
 const key=`pond/${g.x}/${g.y}`;
 g.basins=[{key,rings,samples:[]}];
 g.primitives=[...polygons.map(p=>[p,key]),...open.map(p=>[p,null])].map(([polygon,basinKey],i)=>({
  polygon,bounds:bounds(polygon),key:`area/${i}`,kind:'area',basinKey}));
 return {...region(g),basinLevels:new Map([[key,17.5]])};
}

function visualSamples(packet,ownerX=x) {
 const offsetU=Math.floor(ownerX*16/256)*256,offsetV=Math.floor(y*16/256)*256;
 return Array.from(packet.shoreInfluence,(shore,i)=>({
  u:(packet.uvs[i*2]+offsetU-ownerX*16)*16,
  v:(packet.uvs[i*2+1]+offsetV-y*16)*16,
  shore,
 }));
}

test('water shoreline tint follows mapped shores and islands with an eight-metre reach',()=>{
 const outer=localRing(15,16,224,224),island=localRing(84,84,172,172),outside=localRing(240,16,252,64);
 const filled=[localRing(15,16,224,84),localRing(15,172,224,224),localRing(15,84,84,172),localRing(172,84,224,172)];
 const packet=buildWaterSurface(standingRegion(geometry(),[outer,island],filled,[outside]),terrain(cellId(z,x,y)));
 const samples=visualSamples(packet);
 const at=(u,v)=>samples.find(p=>p.u===u&&p.v===v)?.shore;
 assert.equal(at(15,64),255,'outer bank');
 assert.equal(at(84,96),255,'island bank');
 assert.ok(Math.abs(at(16,64)-179)<=1,'about 2.4 metres from west bank');
 assert.equal(at(48,48),0,'water more than eight metres from any bank');
 assert.ok(samples.filter(p=>p.u>=240).length>0);
 assert.ok(samples.filter(p=>p.u>=240).every(p=>p.shore===0),'open water has no enclosed-bank effect');
});

test('water shoreline tint does not treat a shared source core as a bank',()=>{
 const outline=localRing(192,62,320,192);
 const sides=[x,x+1].map(owner=>{
  const r=standingRegion(geometry(owner),[outline],[outline]);
  const packet=buildWaterSurface(r,terrain(cellId(z,owner,y)));
  return visualSamples(packet,owner).filter(p=>p.u===(owner===x?256:0)).map(p=>[p.v,p.shore]).sort((a,b)=>a[0]-b[0]);
 });
 assert.deepEqual(sides[0],sides[1]);
 const seam=new Map(sides[0]);
 assert.equal(seam.get(62),255,'mapped bank crosses the seam');
 assert.ok(seam.get(64)>0&&seam.get(64)<255,'same shallow bank influence on both sides');
 assert.equal(seam.get(128),0,'interior seam carries no bank influence');
});

test('mapped axes orient the optical profiles across cells while the enclosed basin stays calm',()=>{
 const u=(x+.5)/2**z, v=(y+.48)/2**z;
 const river=localRing(190,110,320,137), pond=localRing(236,156,250,169);
 const run=(reverse,directed=false,optics)=>[x,x+1].map(owner=>{
  const g=geometry(owner), edges=river.map(p=>[value(p.u),value(p.v)]);
  g.visualBanks=[edges[0].concat(edges[1]),edges[2].concat(edges[3])];
  const axis=reverse?[u+.6/2**z,v,u-.6/2**z,v,240,.86]:[u-.6/2**z,v,u+.6/2**z,v,240,.86];
  g.visualAxes=[[...axis,directed?true:undefined,optics]];
  const t=terrain(cellId(z,owner,y)), p=buildWaterSurface(standingRegion(g,[pond],[pond],[river]),t);
  const samples=visualSamples(p,owner).map((point,i)=>({...point,flow:Array.from(p.flowAxis.slice(i*2,i*2+2)),
    current:Array.from(p.flowCurrent?.slice(i*2,i*2+2)??[0,0]),optics:Array.from(p.opticalFlow?.slice(i*2,i*2+2)??[0,0])}));
  return samples;
 });
 const [west,east]=run(false);
 const seam=(samples,u)=>samples.filter(p=>p.u===u).map(p=>[p.v,p.shore,p.flow,p.current,p.optics]).sort((a,b)=>a[0]-b[0]);
 assert.deepEqual(seam(west,256),seam(east,0));
 assert.deepEqual(run(true),[west,east],'axis orientation is independent of source line winding');
 assert.ok(west.some(p=>p.v===110&&p.shore===255&&p.flow[0]>80&&p.flow[1]===0));
 assert.ok(west.some(p=>p.v===128&&p.shore===0&&p.flow[0]>80));
 assert.ok(west.some(p=>p.v===156&&p.shore===255&&p.flow.every(component=>component===0)));
 assert.deepEqual(west.find(p=>p.v===156).optics,[0,255]);
 for(const [kind,expected] of [['stream',[255,0]],['canal',[0,153]]]){
  const [a,b]=run(false,true,kind);
  assert.deepEqual(seam(a,256),seam(b,0));
  assert.deepEqual(a.find(p=>p.v===128).optics,expected);
  assert.deepEqual(a.find(p=>p.v===156).optics,[0,255]);
 }
 const [upstream,downstream]=run(true,true);
 assert.deepEqual(seam(upstream,256),seam(downstream,0),'advection keeps the same signed direction across the tile seam');
 assert.ok(upstream.some(p=>p.v===110&&p.flow[0]>80&&p.current[0]<-80&&p.current[1]===0));
 assert.ok(run(false,true)[0].some(p=>p.v===110&&p.current[0]>80));
 assert.ok(upstream.filter(p=>p.v>=156).every(p=>p.current.every(component=>component===0)));
});

test('adding a shallow appearance preserves the water mesh, level and certified terrain',()=>{
 const g=geometry();
 const level=2**z;
 const axis=[x/level,(y+.55)/level,(x+1)/level,(y+.55)/level,32,.92,true];
 const id=cellId(19,x*8+4,y*8+4),ground=terrain(id);
 const base=buildWaterSurface(region({...g,visualAxes:[axis]}),ground);
 const stream=buildWaterSurface(region({...g,visualAxes:[[...axis,'stream']]}),ground);
 assert.equal(base.opticalFlow,undefined);
 assert.ok(stream.opticalFlow.some(weight=>weight>0));
 assert.equal(waterPacketBytes(stream)-waterPacketBytes(base),stream.opticalFlow.byteLength);
 for(const field of ['positions','normals','uvs','indices','flowAxis','flowCurrent','minLevelMeters','maxLevelMeters'])
  assert.deepEqual(stream[field],base[field]);
 assert.deepEqual(certifyHydroTriangles(ground,stream),certifyHydroTriangles(ground,base));
 assert.throws(()=>validateWaterPacket({...stream,opticalFlow:new Uint8Array(2)},ground),/WATER_PACKET_CONTRACT/);
});

test('water raw-terrain proof retains open-triangle provenance beside a deep closed basin',()=>{
 const g=geometry(),q=(a,b,c,d)=>rectangle({west:fraction(x*8+a,65536*8),north:fraction(y*8+b,65536*8),east:fraction(x*8+c,65536*8),south:fraction(y*8+d,65536*8)});
 const basinKey='pond',standing=q(1,1,3,7),open=q(5,1,7,7),revision='b'.repeat(64);
 g.basins=[{key:basinKey,rings:[standing],samples:[]}];
 g.primitives=[{polygon:standing,bounds:bounds(standing),key:basinKey,kind:'area',basinKey},{polygon:open,bounds:bounds(open),key:'open',kind:'area',basinKey:null}];
 const r={...region(g),basinLevels:new Map([[basinKey,3]])},t0=terrain(cellId(16,x,y)),t={...t0,sourceId:`${t0.sourceId}/${revision}`};
 function proof(level){
  const openTriangles=[];
  const packet=buildWaterSurface({...r,levels:r.levels.map(()=>level)},t,[],{hydroRevision:revision,onTriangle:openWater=>openTriangles.push(openWater)});
  assert.equal(openTriangles.length,packet.triangleCount);
  assert.ok(openTriangles.some(Boolean)&&openTriangles.some(openWater=>!openWater));
  assert.throws(()=>certifyHydroTriangles(t,packet,[]),/PROOF_PROVENANCE/);
  return certifyHydroTriangles(t,packet,openTriangles);
 }
 const safe=proof(-1),floating=proof(.25);
 assert.ok(safe.maxWaterAboveTerrainMeters>2.99);
 assert.ok(safe.maxOpenWaterAboveTerrainMeters<-.99);
 assert.ok(floating.maxOpenWaterAboveTerrainMeters>.24);
});
test('water holes are never filled and duplicate area primitives do not double-fill',()=>{
 const g=geometry(),q=(a,b,c,d)=>rectangle({west:fraction(x*4+a,65536*4),north:fraction(y*4+b,65536*4),east:fraction(x*4+c,65536*4),south:fraction(y*4+d,65536*4)});
 const polys=[q(0,0,4,1),q(0,3,4,4),q(0,1,1,3),q(3,1,4,3)];
 g.primitives=polys.flatMap((p,i)=>[0,1].map(j=>({polygon:p,bounds:bounds(p),key:`${i}/${j}`,kind:'area',basinKey:null})));
 const r=region(g),t=terrain(cellId(16,x,y)),p=buildWaterSurface(r,t);assert.ok(p.triangleCount>0);
 for(let i=0;i<p.indices.length;i+=3){const center=[0,0,0];for(const idx of p.indices.slice(i,i+3))for(let j=0;j<3;j++)center[j]+=p.positions[idx*3+j]/3;
  const geo=ecefToGeodetic(threeLocalToEcef(center,t.anchor)),uv=projectMercator(geo.longitudeRad,geo.latitudeRad),u=uv.u*65536-x,v=uv.v*65536-y;
  assert.ok(!(u>.250001&&u<.749999&&v>.250001&&v<.749999));
 }
 g.primitives=g.primitives.filter((_,i)=>i%2===0);const single=buildWaterSurface(region(g),t);assert.equal(p.triangleCount,single.triangleCount);assert.equal(p.areaSquareMeters,single.areaSquareMeters);
});
test('water adjacent WorldCell border positions agree in ECEF under 1 mm',()=>{
 const r=region(),a=terrain(cellId(19,x*8+3,y*8+3)),b=terrain(cellId(19,x*8+4,y*8+3));
 const pa=buildWaterSurface(r,a),pb=buildWaterSurface(r,b),border=(x+0.5)/65536;
 const points=(p,t)=>Array.from({length:p.positions.length/3},(_,i)=>{
  const e=threeLocalToEcef([...p.positions.slice(i*3,i*3+3)],t.anchor),q=projectMercator(ecefToGeodetic(e).longitudeRad,ecefToGeodetic(e).latitudeRad);return {e,q};
 }).filter(p=>Math.abs(p.q.u-border)<1e-10);
 const aa=points(pa,a),bb=points(pb,b);assert.ok(aa.length&&bb.length);
 for(const p of aa)assert.ok(bb.some(q=>Math.hypot(p.e.xMeters-q.e.xMeters,p.e.yMeters-q.e.yMeters,p.e.zMeters-q.e.zMeters)<.001));
});
test('water packet validates bounds, datum and terrain revision without changing authority',()=>{
 const t=terrain(cellId(19,x*8+3,y*8+3)),p=buildWaterSurface(region(),t);validateWaterPacket(p,t);assert.ok(waterPacketBytes(p)<L.packetBytes);
 assert.ok(p.shoreInfluence.every(value=>value===0));
 assert.throws(()=>validateWaterPacket({...p,shoreInfluence:new Uint8Array(0)},t),/CONTRACT/);
 assert.throws(()=>validateWaterPacket({...p,shoreInfluence:new Float32Array(p.shoreInfluence.length)},t),/CONTRACT/);
 assert.throws(()=>validateWaterPacket({...p,flowAxis:new Int8Array(0)},t),/CONTRACT/);
 assert.throws(()=>validateWaterPacket({...p,flowAxis:new Uint8Array(p.flowAxis.length)},t),/CONTRACT/);
 assert.throws(()=>validateWaterPacket({...p,flowCurrent:new Int8Array(1)},t),/CONTRACT/);
 assert.throws(()=>validateWaterPacket({...p,terrainSourceId:'other'},t),/CONTRACT/);
 assert.throws(()=>validateWaterPacket({...p,verticalReference:'UNRESOLVED_DATUM_PREVIEW'},t),/CONTRACT/);
 assert.throws(()=>validateWaterPacket({...p,heightAuthority:'observed'},t),/CONTRACT/);
 const pos=p.positions.slice();pos[0]=NaN;assert.throws(()=>validateWaterPacket({...p,positions:pos},t),/CONTRACT/);
});
test('water readsets reject changed DEMs and vectors while allowing disjoint source footprints',()=>{
 const a={layer:'elevation',tile:'15/1/2',sha256:'a'.repeat(64)};
 assertWaterReadSets([a],[[a],[{...a,tile:'15/2/3',sha256:'b'.repeat(64)}]]);
 assert.throws(()=>assertWaterReadSets([a],[[{...a,sha256:'b'.repeat(64)}]]),/REVISION/);
 assert.throws(()=>assertWaterReadSets([{...a,tile:'15/999999/2'}],[]),/CONTRACT/);
});
test('water valid empty cells have no rendered geometry and no level claim',()=>{
 const g=geometry();g.primitives=[];const t=terrain(cellId(19,x*8,y*8)),p=buildWaterSurface(region(g),t);
 assert.equal(p.triangleCount,0);assert.equal(p.minLevelMeters,null);assert.equal(p.maxLevelMeters,null);
 assert.deepEqual(p.shoreInfluence,new Uint8Array(0));validateWaterPacket(p,t);
});
test('water empty optional source layers are distinguished from missing source tiles',()=>{
 const context=tiles().map(t=>({...t,features:[],absentLayers:['water','waterway']}));
 const r=buildHydroRegion(geometry(),context,source);assert.equal(r.levels.length,289);assert.ok(r.levels.every(Number.isFinite));
});
test('water malformed region cannot produce partially unqualified geometry',()=>{
 const t=terrain(cellId(19,x*8,y*8)),r=region();
 for(const changed of [{...r,levels:new Float64Array(1)},{...r,heightAuthority:'measured'},{...r,verticalReference:'UNRESOLVED_DATUM_PREVIEW'}])assert.throws(()=>buildWaterSurface(changed,t),/REGION_CONTRACT/);
});
