import test from 'node:test';
import assert from 'node:assert/strict';
import { HydroSource } from '../../demo/hydro/source.mjs';
import { validateHydroCohort,admitHydroCohort } from '../../demo/hydro/cohort.mjs';
import { validatePacket,packetBytes } from '../../demo/streaming/packet.mjs';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';
import { canonicalizeEnvironmentTile } from '../../src/generation/environment/kernel.ts';
import { normalizeMapboxEnvironment } from '../../src/providers/vectors/mapbox-environment.ts';
import { normalizeMapboxRoad } from '../../src/providers/vectors/mapbox-roads.ts';
import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { buildWaterSurfaceProfile,regionFromProfile } from '../../src/generation/hydro/profiles.ts';
import { prepareHydroWaterGeometries,prepareWaterGeometry } from '../../demo/water/prepare.mjs';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { HydroConditionedElevationSource,metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';
import { buildWaterSurface } from '../../src/generation/water/surface.ts';
import { certifyHydroTriangles } from '../../src/generation/hydro/certificate.ts';
import { projectMercator,unprojectMercator } from '../../src/geo/mercator.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { geodeticDegrees,geodeticRadians } from '../../src/geo/geodetic.ts';
import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { meters } from '../../src/geo/units.ts';
import { TerrainPhysics } from '../../src/physics/terrain-physics.ts';
import { LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { surveyedStoneBankGrade } from '../../demo/hydro/stone-bank-grade.mjs';
import { applyBionneStreams, BIONNE_STREAM_REVISION } from '../../demo/hydro/bionne-stream-survey.mjs';
import { appendLargeBuildingShells, prepareLargeBuildingShells } from '../../demo/buildings/large-building-shells.mjs';
import { buildRoadGraph } from '../../src/generation/roads/kernel.ts';
import { buildRoadSurface } from '../../src/generation/roads/surface.ts';
import { fraction } from '../../src/generation/roads/exact.ts';
const token='pk.hydro-fixture',z=16,x=32768,y=32768;
const signal=()=>new AbortController().signal;
const sourceHeight={id:'mapbox.terrain-rgb/fixture',verticalReference:'UNRESOLVED_DATUM_PREVIEW',provenance:'estimated',heightAt:()=>10,heightBounds:()=>({minimumMeters:10,maximumMeters:10})};
function context(){return Array.from({length:9},(_,i)=>{
 const xx=x+i%3-1,yy=y+Math.floor(i/3)-1;
 const environment=canonicalizeEnvironmentTile({z,x:xx,y:yy,providerId:'fixture',version:'1',digest:'a'.repeat(64),layers:[
  {name:'water',extent:4096,state:'present',features:[{sourceIndex:0,geometry:'polygon',attributes:normalizeMapboxEnvironment('water',{}),paths:[[[0,0],[4096,0],[4096,4096],[0,4096]]]}]},
  {name:'waterway',extent:4096,state:'present',features:[]}]});
 return {z,x:xx,y:yy,extent:4096,providerId:'fixture',version:'1',digest:'a'.repeat(64),features:[],environment};
 });}
function fixture(options={}){
 const calls={vector:0,raster:0};const cache=new WeightedLru(16*1048576,128);
 const roads={cache:{bytes:0},load:async(_ids,_token,sig,_grant,consume)=>{if(sig.aborted)throw new DOMException('Cancelled','AbortError');consume();calls.vector++;return {sourceZoom:16,tiles:options.tiles??context(),attribution:'fixture'};}};
 const raster=async opts=>{opts.onHttpAttempt();calls.raster++;if(options.cancel)options.cancel.abort();return {source:options.elevation??sourceHeight,evidence:[{layer:'elevation',tile:'15/16384/16384',sha256:'b'.repeat(64)}],attributions:[],decodedHeightBytes:options.oversize?17*1048576:262144};};
 return {source:new HydroSource(cache,{roads,raster}),calls};
}
const job=(dx=3)=>({source:'mapbox',profile:'flat',allowPreview:true,token,hydro:true,engineering:false,id:cellId(19,x*8+dx,y*8+3),subdivisions:32});
async function build(f,dx=3,sig=signal(),consume=()=>{}){const b=await f.source.build(job(dx),sig,consume);b.collider=new TriangleIndex(b.packet.positions,b.packet.indices).snapshot();return b;}

test('a large mapped building shares its roof across cells and preserves a mapped tunnel mouth',()=>{
 const level=19,scale=2**level;
 const point=(u,v)=>[(x*8+u)/scale,(y*8+v)/scale];
 const region=cellId(z,x,y);
 const outer=[[.5,1.3],[5.3,1.3],[5.3,4.7],[.5,4.7]].map(p=>point(...p));
 const building={id:'large-retail',sourceKey:'fixture',kind:'commercial',heightMeters:12,outer,holes:[]};
 const tile={z,x,y,buildings:[building]};
 const exact=([u,v])=>({u:fraction(Math.round(u*scale*100),scale*100),v:fraction(Math.round(v*scale*100),scale*100)});
 const through=structure=>({edges:[{a:exact(point(.1,2.6)),b:exact(point(5.8,2.6)),
   attributes:{structure,category:'STREET',sourceClass:'street',sourceType:'residential',layer:structure==='tunnel'?-1:null}}]});
 const cut=prepareLargeBuildingShells([tile],region,through('ground'),sourceHeight,[]);
 assert.equal(cut[0].roof.length,2);
 const shells=prepareLargeBuildingShells([tile],region,through('tunnel'),sourceHeight,[]);
 assert.equal(shells.length,1);
 const cell=(dx,volume=shells)=>{
   const terrain=buildTerrainCell(cellId(level,x*8+dx,y*8+2),new TerrainSampler(sourceHeight,undefined,{allowUnresolvedDatumPreview:true}),32);
   const road=appendLargeBuildingShells(buildRoadSurface(buildRoadGraph([]),terrain),terrain,volume);
   assert.ok(road.buildingShellTriangles>0);
   assert.deepEqual(road.walkableIndices,road.indices);
   const pack=(u,v,h)=>{
     const [a,b]=point(u,v),{longitudeRad,latitudeRad}=unprojectMercator({u:a,v:b});
     return ecefToThreeLocal(geodeticToEcef(geodeticRadians(longitudeRad,latitudeRad,meters(h))),terrain.anchor);
   };
   return {index:new TriangleIndex(road.positions,road.walkableIndices),pack};
 };
 const west=cell(0),east=cell(1);
 assert.equal(west.index.raycast(west.pack(.3,2.6,12),[1,0,0],25),null);
 assert.ok(west.index.raycast(west.pack(.3,2.6,16),[1,0,0],25));
 assert.ok(west.index.raycast(west.pack(.3,2.3,12),[1,0,0],25));
 assert.equal(east.index.raycast(east.pack(1.001,2.6,16),[1,0,0],50),null);
 const hWest=west.index.raycast(west.pack(.999,2.6,30),[0,-1,0],20).distance;
 const hEast=east.index.raycast(east.pack(1.001,2.6,30),[0,-1,0],20).distance;
 assert.ok(Math.abs(hWest-8)<.001&&Math.abs(hEast-8)<.001);
 const open=cell(0,cut);
 assert.equal(open.index.raycast(open.pack(.3,2.6,16),[1,0,0],25),null);
 assert.equal(open.index.raycast(open.pack(.8,2.6,30),[0,-1,0],20),null);
 assert.ok(open.index.raycast(open.pack(.8,2.3,30),[0,-1,0],20));
});

test('the surveyed perré restores the dry towpath across cells and keeps the channel open',()=>{
 const site=(lon,lat)=>{
   const {longitudeRad,latitudeRad}=geodeticDegrees(lon,lat,0);
   return projectMercator(longitudeRad,latitudeRad);
 };
 const level=19,n=2**level,path=site(1.987236107,47.899269994);
 const x=Math.floor(path.u*n),y=Math.floor(path.v*n);
 const own=surveyedStoneBankGrade(cellId(level,x,y));
 const north=surveyedStoneBankGrade(cellId(level,x,y-1));
 assert.ok(own&&north);
 const raised=own(path.u,path.v,96,98);
 assert.ok(raised>97.8&&raised<=98);
 const seam=own(path.u,y/n,96,98);
 assert.ok(seam>96);
 assert.equal(north(path.u,y/n,96,98),seam);
 const wet=site(1.986672294,47.899428037);
 const midstream=surveyedStoneBankGrade(cellId(level,Math.floor(wet.u*n),Math.floor(wet.v*n)));
 assert.equal(midstream(wet.u,wet.v,96,98),96);
 assert.equal(own(path.u,path.v,98,96),98);
 assert.equal(surveyedStoneBankGrade(cellId(level,2**18,2**18)),null);
});

test('the surveyed Ivoirie keeps its open contour and directed current across source tiles',()=>{
 const location=geodeticDegrees(1.99282274,47.90564575,0);
 const {u,v}=projectMercator(location.longitudeRad,location.latitudeRad);
 const n=2**16,x=Math.floor(u*n),y=Math.floor(v*n);
 const tile=(x,y)=>canonicalizeEnvironmentTile({z:16,x,y,providerId:'fixture',version:'1',digest:'a'.repeat(64),layers:[]});
 const local=applyBionneStreams(tile(x,y));
 const neighbor=applyBionneStreams(tile(x+1,y));
 const distant=tile(x+4,y);
 assert.equal(applyBionneStreams(distant),distant);
 assert.equal(local.bionneStreamRevision,BIONNE_STREAM_REVISION);
 const channel=geometry=>geometry.primitives.filter(p=>p.key.startsWith('ign/ivoirie/channel/'));
 const prepared=prepareHydroWaterGeometries([local,neighbor]);
 assert.ok(channel(prepared[0]).length>0);
 assert.ok(channel(prepared[1]).length>0);
 for(const geometry of prepared){
  assert.equal(geometry.basins.length,0);
  assert.ok(geometry.primitives.every(p=>p.kind==='area'));
  const downstream=geometry.visualAxes.filter(axis=>axis[4]===5&&axis[6]);
  assert.ok(downstream.length>20);
  assert.equal(new Set(downstream.map(axis=>axis.join('/'))).size,downstream.length);
  assert.ok(downstream[0][0]>downstream.at(-1)[2]);
  assert.ok(downstream[0][1]<downstream.at(-1)[3]);
 }
});

test('the Ivoirie survey replaces the false perennial detour while preserving external streams',()=>{
 const x=33130,y=22806,z=16,extent=4096,n=2**z;
 const grid=([lon,lat])=>{
  const p=geodeticDegrees(lon,lat,0),{u,v}=projectMercator(p.longitudeRad,p.latitudeRad);
  return [Math.round((u*n-x)*extent),Math.round((v*n-y)*extent)];
 };
 const line=(sourceIndex,points)=>({sourceIndex,geometry:'line',attributes:normalizeMapboxEnvironment('waterway',{class:'stream'}),
  paths:[points.map(grid)]});
 const tile=canonicalizeEnvironmentTile({z,x,y,providerId:'fixture',version:'1',digest:'a'.repeat(64),layers:[
  {name:'waterway',extent,state:'present',features:[
   line(0,[[1.99434,47.90720],[1.99390,47.90629],[1.992466,47.905426],[1.99111,47.90495]]),
   line(1,[[1.99410,47.90829],[1.99398,47.90854]])]},
 ]});
 const surveyed=applyBionneStreams(tile);
 const tails=surveyed.features.filter(feature=>feature.key.startsWith(`${tile.features[0].key}/outside-ivoirie/`));
 assert.equal(tails.length,2);
 assert.deepEqual(tails[0].paths[0][0],tile.features[0].paths[0][0]);
 assert.deepEqual(tails[1].paths[0].at(-1),tile.features[0].paths[0].at(-1));
 assert.ok(surveyed.features.includes(tile.features[1]));
 assert.ok(surveyed.features.some(feature=>feature.key.endsWith('6028453')&&feature.attributes.intermittent));
 assert.equal(prepareWaterGeometry(surveyed).deferredWaterways,1);
});

test('hydro adapter: a complete ground/water/collider cohort is constructed before admission',async()=>{
 const f=fixture(),b=await build(f);validatePacket(b,job());validateHydroCohort(b);
 assert.ok(b.hydro.modifiedSamples>0);assert.ok(b.hydro.certificate.maxTerrainAboveWaterMeters<-.49);
 assert.ok(b.hydro.maxWaterAboveRawTerrainMeters<-.09);
 assert.equal(b.hydro.maxOpenWaterAboveRawTerrainMeters,b.hydro.maxWaterAboveRawTerrainMeters);
 assert.equal(b.hydro.openWaterTriangleCount,b.water.triangleCount);
 assert.ok(b.hydro.certificate.maxWaterAboveTerrainMeters<.501);
 assert.equal(b.water.terrainSourceId,b.packet.sourceId);assert.equal(b.water.renderLiftMeters,0);assert.ok(packetBytes(b)<=1048576);
 assert.ok(b.rawHeightsMeters.every(h=>h===10));assert.ok(b.packet.heightsMeters.every(h=>Math.abs(h-9.4)<1e-12));
 const snapshot=new TriangleIndex(b.packet.positions,b.packet.indices).snapshot();assert.deepEqual(snapshot,b.collider);
 const materialIds=b.landCover.materialIds.slice();
 materialIds[0]=LAND_SURFACE_IDS.HARDSCAPE;
 const surveyed={...b,landCover:{...b.landCover,materialIds}};
 validatePacket(surveyed,job());
 materialIds[0]=255;
 assert.throws(()=>validatePacket(surveyed,job()),/INVALID_STREAM_LAND_COVER/);
 const rgba=b.landCover.rgba.slice();
 rgba[3]=128;
 assert.throws(()=>validatePacket({...b,landCover:{...b.landCover,rgba}},job()),/INVALID_STREAM_LAND_COVER/);
});
test('hydro adapter: adjacent cells and recycling share the source and water revision with no HTTP',async()=>{
 const f=fixture();let attempts=0;const a=await build(f,3,signal(),()=>attempts++),b=await build(f,4,signal(),()=>attempts++),c=await build(f,3,signal(),()=>attempts++);
 assert.equal(f.calls.vector,1);assert.equal(f.calls.raster,1);assert.equal(attempts,2);assert.equal(a.hydro.revision,b.hydro.revision);
 assert.deepEqual(a.packet.positions,c.packet.positions);assert.deepEqual(a.water.positions,c.water.positions);admitHydroCohort(b,[a]);
});
test('hydro adapter: an island crossing a cell seam keeps its dry height and wet rim',async()=>{
 const island=[[2009,1803],[2009,1893],[2088,1893],[2088,1803]];
 const tiles=context().map(tile=>{
  if(tile.x!==x||tile.y!==y)return tile;
  const environment=canonicalizeEnvironmentTile({z,x,y,providerId:'fixture',version:'1',digest:'a'.repeat(64),layers:[
   {name:'water',extent:4096,state:'present',features:[{sourceIndex:0,geometry:'polygon',
    attributes:normalizeMapboxEnvironment('water',{}),
    paths:[[[0,0],[4096,0],[4096,4096],[0,4096]],island]}]},
   {name:'waterway',extent:4096,state:'present',features:[]}]});
  return {...tile,environment};
 });
 const f=fixture({tiles}),west=await build(f,3),east=await build(f,4);
 for(const [offset,bundle] of [[3,west],[4,east]]){
  validatePacket(bundle,job(offset));
  assert.ok(bundle.hydro.certificate.passed);
  assert.ok(bundle.packet.wallStart<bundle.packet.indices.length);
  assert.ok(bundle.water.triangleCount>0);
 }
 admitHydroCohort(east,[west]);
 const n=2**z,v=(y+1848/4096)/n,g=unprojectMercator({u:(x+.5)/n,v});
 const bank=45*metricFactors(v)[1]/(4096*n);
 const frame=createGeoAnchor(geodeticRadians(g.longitudeRad,g.latitudeRad,meters(10)));
 const physics=new TerrainPhysics([west.packet,east.packet],frame,{allowPreview:true});
 try{
  for(const side of [-.01,.01]){
   for(const [south,depth] of [[0,0],[bank-.07,0],[bank+.07,.6],[10,.6]]){
    const hit=physics.raycast([side,3,south],[0,-1,0],5);
    assert.ok(hit,JSON.stringify({side,south}));
    assert.ok(Math.abs(hit.distance-3-depth)<.01,JSON.stringify({side,south,depth,distance:hit.distance}));
   }
  }
 }finally{physics.dispose();}
});
test('hydro adapter: relief arrives while vectors are pending and is reused for adjacent cells',async()=>{
 const f=fixture(),load=f.source.roads.load;
 let finishVectors;
 const waitVectors=new Promise(resolve=>{finishVectors=resolve;});
 f.source.roads.load=async(...args)=>{await waitVectors;return load(...args);};
 const seen=[];
 const receive=relief=>seen.push(relief);
 const pending=f.source.build(job(),signal(),()=>{},receive);
 try{
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.calls.raster,1);assert.equal(f.calls.vector,0);assert.equal(f.source.regions.size,0);
  assert.equal(seen.length,1);
  assert.equal(seen[0].key,'16/32768/32768');assert.equal(seen[0].source,sourceHeight);
 }finally{finishVectors();}
 const a=await pending;
 const b=await f.source.build(job(4),signal(),()=>{throw Error('Unexpected HTTP');},receive);
 assert.equal(seen.length,2);assert.equal(seen[1],seen[0]);
 assert.equal(b.hydro.revision,a.hydro.revision);
});
test('hydro adapter: invalid vector context stops the relief downloader before returning',async()=>{
 const f=fixture({tiles:context().slice(1)});
 let stopped=false;
 f.source.raster=({signal})=>new Promise((_,reject)=>{
  signal.addEventListener('abort',()=>{stopped=true;reject(new DOMException('Cancelled','AbortError'));},{once:true});
 });
 await assert.rejects(build(f),/HYDRO_CONTEXT_INCOMPLETE/);
 assert.equal(stopped,true);assert.equal(f.source.regions.size,0);
});
test('hydro adapter: a mapped deck joins both cells above the same water and enters their street colliders',async()=>{
 const road=(structure,points)=>({attributes:normalizeMapboxRoad({class:'tertiary',type:'tertiary',structure,
   layer:structure==='bridge'?1:0,oneway:'false',surface:'paved'}),lines:[points]});
 const tiles=context().map(tile=>{
  const owner=tile.x===x&&tile.y===y;
  return {...tile,environment:topologyTile(tile.x,tile.y,owner?topologyRing(1850,1300,2375,2150):undefined),
   features:owner?[road('none',[[1420,1800],[1660,1800]]),road('bridge',[[1660,1800],[2510,1800]]),
    road('none',[[2510,1800],[2780,1800]])]:[]};
 });
 const f=fixture({tiles}),west=await build(f,3),east=await build(f,4);
 const n=2**z,g=unprojectMercator({u:(x+.5)/n,v:(y+1800/4096)/n});
 const frame=createGeoAnchor(geodeticRadians(g.longitudeRad,g.latitudeRad,meters(10)));
 const heights=[];
 for(const [offset,bundle] of [[3,west],[4,east]]){
  const roadSurface=bundle.roadSurface;
  assert.ok(roadSurface.bridges.triangleCount>0&&roadSurface.walkableIndices.length>0);
  const index=new TriangleIndex(roadSurface.positions,roadSurface.walkableIndices);
  bundle.streetCollider=index.snapshot();
  validatePacket(bundle,job(offset));
  const physics=new TerrainPhysics([bundle.packet],frame,{allowPreview:true,walkable:new Map([[bundle.packet,index]])});
  const hit=physics.raycast([offset===3?-.001:.001,20,0],[0,-1,0],30);
  assert.ok(hit&&hit.normal[1]>.9);
  heights.push(30-hit.distance);
  assert.ok(bundle.water.triangleCount>0&&bundle.hydro.certificate.passed);
  assert.ok(heights.at(-1)>bundle.water.maxLevelMeters+1.5);
  physics.dispose();
 }
 assert.deepEqual(west.roadSurface.bridges.keys,east.roadSurface.bridges.keys);
 assert.ok(Math.abs(heights[0]-heights[1])<.001);
 admitHydroCohort(east,[west]);
});
test('hydro scenery can render a neighboring bridge from the warm map context',async()=>{
 const road=(structure,points)=>({attributes:normalizeMapboxRoad({class:'tertiary',type:'tertiary',structure,
   layer:structure==='bridge'?1:0,oneway:'false',surface:'paved'}),lines:[points]});
 const tiles=context().map(tile=>{
  const neighbor=tile.x===x+1&&tile.y===y;
  return {...tile,digest:'d'.repeat(64),environment:topologyTile(tile.x,tile.y,neighbor?topologyRing(1850,1300,2375,2150):undefined),
   features:neighbor?[road('none',[[1420,1800],[1660,1800]]),road('bridge',[[1660,1800],[2510,1800]]),
    road('none',[[2510,1800],[2780,1800]])]:[]};
 });
 const f=fixture({tiles});
 f.source.roads.cache=new WeightedLru(1024,12);
 for(const tile of tiles)f.source.roads.cache.set(`${tile.z}/${tile.x}/${tile.y}:0`,tile,1);
 await build(f);
 const scenery=f.source.sceneryContext(job()), [bridge,...extra]=scenery.bridges();
 assert.equal(extra.length,0);
 assert.ok(bridge.stations.length>=3);
 assert.ok(bridge.stations.every(station=>station.u>(x+1)/2**z));
 assert.equal(bridge,scenery.bridges()[0]);
 assert.deepEqual(f.calls,{vector:1,raster:1});
});
test('an unchanged survey grid is sampled once, including the halo, with independent transfer buffers',async()=>{
 let reads=0;
 const tiles=context().map(tile=>({...tile,environment:topologyTile(tile.x,tile.y)}));
 const elevation={...sourceHeight,heightAt:p=>{reads++;return 10+p.longitudeRad*2-p.latitudeRad;}};
 const f=fixture({tiles,elevation});
 // Count the cell alone, independent of the region's water profile samples.
 const region=await f.source.region(job().id,token,signal(),()=>{});
 f.source.region=async()=>region;
 reads=0;
 const bundle=await build(f);
 assert.equal(reads,33**2+4*33);
 assert.notEqual(bundle.rawHeightsMeters.buffer,bundle.packet.heightsMeters.buffer);
 assert.deepEqual(bundle.rawHeightsMeters,bundle.packet.heightsMeters);
 assert.equal(bundle.hydro.modifiedSamples,0);
 assert.ok(bundle.hydro.certificate.passed);
 validatePacket(bundle,job());
});
test('hydro adapter: a dry mapped overpass leaves a separate and clear lower route',async()=>{
 const road=(structure,points)=>({attributes:normalizeMapboxRoad({class:'tertiary',type:'tertiary',structure,
   layer:structure==='bridge'?1:0}),lines:[points]});
 const span=road('bridge',[[1480,1800],[2520,1800]]);
 const tiles=context().map(tile=>({...tile,environment:topologyTile(tile.x,tile.y),
  features:tile.x===x&&tile.y===y?[road('none',[[900,1800],[1480,1800]]),span,
   road('none',[[2520,1800],[3200,1800]]),road('none',[[2000,1400],[2000,2450]])]:[]}));
 const f=fixture({tiles}),bundle=await build(f),roadSurface=bundle.roadSurface;
 const ground=bundle.packet;
 const geographic=unprojectMercator({u:(x+2000/4096)/2**z,v:(y+1800/4096)/2**z});
 const anchor=createGeoAnchor(geodeticRadians(geographic.longitudeRad,geographic.latitudeRad,meters(10)));
 const index=new TriangleIndex(roadSurface.positions,roadSurface.walkableIndices);
 bundle.streetCollider=index.snapshot();
 validatePacket(bundle,job());
 assert.equal(bundle.water.triangleCount,0);
 assert.equal(roadSurface.bridges.keys.length,1);
 const physics=new TerrainPhysics([ground],anchor,{allowPreview:true,walkable:new Map([[ground,index]])});
 const below=physics.raycast([0,1,0],[0,-1,0],2);
 const overhead=physics.raycast([0,.2,0],[0,1,0],10);
 const above=physics.raycast([0,15,0],[0,-1,0],16);
 assert.ok(below&&below.normal[1]>.95);
 assert.ok(overhead&&overhead.normal[1]<-.95&&overhead.distance>=4.59);
 assert.ok(above&&above.normal[1]>.95&&above.distance<9.55);
 assert.ok(Math.abs(15-above.distance-(.2+overhead.distance)-.7)<.001);
 physics.dispose();
});
test('hydro adapter: a two-level interchange depresses its paired highway instead of lifting the local street',async t=>{
 const road=(kind,points,structure='none',oneway='false')=>({attributes:normalizeMapboxRoad({class:kind,type:kind,
  structure,layer:structure==='bridge'?1:0,oneway,surface:'paved'}),lines:[points]});
 const tiles=context().map(tile=>({...tile,environment:topologyTile(tile.x,tile.y),
  features:tile.x===x&&tile.y===y?[
   road('secondary',[[1250,1800],[1790,1800],[1860,1800],[1900,1800]]),
   road('secondary',[[1900,1800],[2100,1800]],'bridge'),
   road('secondary',[[2100,1800],[2140,1800],[2210,1800],[2750,1800]]),
   road('primary',[[1968,400],[1968,1300],[1968,1500],[1968,2500],[1968,3200]],'none','true'),
   road('primary',[[2032,3200],[2032,2500],[2032,1500],[2032,1300],[2032,400]],'none','true'),
   road('primary_link',[[1860,1800],[1860,1560],[1968,1500]],'none','true'),
   road('primary_link',[[2032,2500],[2140,2180],[2140,1800]],'none','true'),
  ]:[]}));
 const f=fixture({tiles}),bundle=await build(f),region=await f.source.region(job().id,token,signal(),()=>{});
 assert.equal(region.roadCut?.cutCount,1);
 assert.ok(region.retainingWalls.length>=2);
 assert.ok(bundle.rawHeightsMeters.every(h=>h===10));
 assert.ok(Math.min(...bundle.packet.heightsMeters)<5.3);
 assert.equal(bundle.water.triangleCount,0);
 const geographic=unprojectMercator({u:(x+1968/4096)/2**z,v:(y+1800/4096)/2**z});
 const anchor=createGeoAnchor(geodeticRadians(geographic.longitudeRad,geographic.latitudeRad,meters(10)));
 const index=new TriangleIndex(bundle.roadSurface.positions,bundle.roadSurface.walkableIndices);
 bundle.streetCollider=index.snapshot();validatePacket(bundle,job());
 const physics=new TerrainPhysics([bundle.packet],anchor,{allowPreview:true,walkable:new Map([[bundle.packet,index]])});
 const deck=physics.raycast([0,5,0],[0,-1,0],6);
 const ground=physics.raycast([0,-2,0],[0,-1,0],6);
 const soffit=physics.raycast([0,-2,0],[0,1,0],6);
 assert.ok(deck&&deck.distance>4.35);
 assert.ok(ground&&soffit&&ground.distance+soffit.distance>=4.75);
 physics.dispose();
 const visualJob={...job(),visuals:true,streetDetails:true};
 const simplified=await f.source.build(visualJob,signal(),()=>{},undefined,(detailed,simplify)=>{
  const fallback=simplify();
  assert.equal(fallback.packet,detailed.packet);
  assert.equal(fallback.water,detailed.water);
  assert.equal(fallback.buildings,detailed.buildings);
  assert.ok(fallback.roadSurface.triangleCount>0);
  return fallback;
 });
 const rebuilt=await f.source.build({...visualJob,streetDetails:false},signal(),()=>assert.fail('warm region made a request'));
 const compare=result=>({...result,hydro:{...result.hydro,generationMs:0}});
 assert.deepEqual(compare(simplified),compare(rebuilt));

 await t.test('a missing shoulder sample skips the excavation and keeps the cell playable',async()=>{
  const shoulders=region.roadCut.shoulders[0].sides.map(side=>side[0]);
  let missingSamples=0;
  const elevation={...sourceHeight,heightAt(position){
   const {u,v}=projectMercator(position.longitudeRad,position.latitudeRad);
   if(shoulders.some(shoulder=>Math.hypot(u-shoulder.u,v-shoulder.v)<1e-12)){
    missingSamples++;
    throw new RangeError('Missing raster coverage: 15/16384/16384');
   }
   return sourceHeight.heightAt(position);
  }};
  const incomplete=fixture({tiles,elevation}),result=await build(incomplete);
  const recovered=await incomplete.source.region(job().id,token,signal(),()=>{});
  assert.ok(missingSamples>0);
  assert.equal(recovered.roadCut,null);
  assert.ok(recovered.bridgeProfiles.length>0);
  assert.ok(result.packet.heightsMeters.every(h=>h===10));
  result.streetCollider=result.roadSurface.walkableIndices.length
   ?new TriangleIndex(result.roadSurface.positions,result.roadSurface.walkableIndices).snapshot():undefined;
  validatePacket(result,job());
 });
});
test('hydro adapter: regional bridge structure follows an aligned axis and can be opened without moving the river',async()=>{
 const road=(structure,points)=>({attributes:normalizeMapboxRoad({class:'tertiary',type:'tertiary',structure,
   layer:structure==='bridge'?1:0}),lines:[points]});
 const [left,right]=[[1660,1800],[2510,1800]];
 const tiles=context().map(tile=>{
  const owner=tile.x===x&&tile.y===y;
  return {...tile,environment:topologyTile(tile.x,tile.y,owner?topologyRing(1850,1300,2375,2150):undefined),
   features:owner?[road('none',[[1420,1800],left]),road('bridge',[left,right]),road('none',[right,[2780,1800]])]:[]};
 });
 const toDegrees=([u,v])=>{
  const p=unprojectMercator({u:(x+u/4096)/2**z,v:(y+v/4096)/2**z});
  return [p.longitudeRad*180/Math.PI,p.latitudeRad*180/Math.PI];
 };
 const line=(kind,points)=>({id:kind,properties:{kind},geometry:{type:'LineString',coordinates:points.map(toDegrees)}});
 const f=fixture({tiles});
 f.source.regional={base:true,load:async()=>({sources:[{collection:'bridges',attribution:'Fixture bridges'}],
  bridges:{features:[line('lift',[left,right]),line('bascule',[[2050,1300],[2050,2150]])]}})};
 const closed=await build(f),open=await f.source.build({...job(),bridgeOpen:true},signal(),()=>{});
 assert.equal(closed.roadSurface.bridges.structures[0].kind,'lift');
 assert.equal(closed.roadSurface.bridges.structures[0].openFraction,0);
 assert.equal(open.roadSurface.bridges.structures[0].openFraction,1);
 assert.ok(open.attributions.includes('Fixture bridges'));
 assert.notEqual(closed.snapshotId,open.snapshotId);
 assert.deepEqual(closed.water.positions,open.water.positions);
 assert.deepEqual(closed.packet.positions,open.packet.positions);
});
test('hydro adapter: combined engineering shares evidence and preserves the wet envelope',async()=>{
 const f=fixture(),plain=await build(f);
 const combined={...job(),engineering:true,visuals:true,streetDetails:true};
 const b=await f.source.build(combined,signal(),()=>{});
 b.collider=new TriangleIndex(b.packet.positions,b.packet.indices).snapshot();
 validatePacket(b,combined);admitHydroCohort(b,[]);
 assert.deepEqual(b.water.positions,plain.water.positions);
 assert.equal(b.hydro.certificate.maxTerrainAboveWaterMeters,plain.hydro.certificate.maxTerrainAboveWaterMeters);
 assert.notEqual(b.hydro.revision,plain.hydro.revision);
 assert.equal(b.engineering.regions[0].sourceRevision,b.hydro.revision);
 const readSet=b.engineering.readSet.map((row,i)=>i?row:{...row,sha256:'8'.repeat(64)});
 assert.throws(()=>validatePacket({...b,engineering:{...b.engineering,readSet}},combined),/COHORT_READSET/);
});
test('hydro adapter: abort after provider completion cannot publish a partial cohort',async()=>{
 const controller=new AbortController(),f=fixture({cancel:controller});await assert.rejects(build(f,3,controller.signal),e=>e.name==='AbortError');assert.equal(f.source.regions.size,0);
});
test('hydro adapter: pre-aborted and unconsented jobs do not contact providers',async()=>{
 const f=fixture(),c=new AbortController();c.abort();await assert.rejects(build(f,3,c.signal));assert.equal(f.calls.vector,0);
 await assert.rejects(f.source.build({...job(),allowPreview:false},signal(),()=>{}),/CONTRACT/);assert.equal(f.calls.vector,0);
});
test('hydro adapter: quota applies before vector and DEM calls',async()=>{
 const f=fixture();await assert.rejects(build(f,3,signal(),()=>{throw Error('STREAM_HTTP_BUDGET');}),/BUDGET/);assert.equal(f.source.regions.size,0);assert.deepEqual(f.calls,{vector:0,raster:0});
});
test('hydro adapter: one region cannot exceed the existing 16 MiB cache ceiling',async()=>{
 const f=fixture({oversize:true});await assert.rejects(build(f),/REGION_BUDGET/);assert.equal(f.source.regions.size,0);
});
test('hydro adapter: modified metadata or incompatible resident source revisions are rejected',async()=>{
 const f=fixture(),a=await build(f),b=await build(f,4);
 assert.throws(()=>validateHydroCohort({...a,hydro:{...a.hydro,revision:'f'.repeat(64)}}),/CONTRACT/);
 const conflict={...a,evidence:[{layer:'elevation',tile:'15/16384/16384',sha256:'c'.repeat(64)}],hydro:null};
 assert.throws(()=>admitHydroCohort(b,[conflict]),/CONFLICT/);
 assert.throws(()=>validateHydroCohort({...a,hydro:{...a.hydro,certificate:{...a.hydro.certificate,passed:false}}}),/CONTRACT/);
 const water={...a.water,enclosedLevels:1};
 const mixed={...a,water,hydro:{...a.hydro,maxWaterAboveRawTerrainMeters:3,openWaterTriangleCount:water.triangleCount-1}};
 validateHydroCohort(mixed);
 assert.throws(()=>validateHydroCohort({...mixed,hydro:{...mixed.hydro,maxOpenWaterAboveRawTerrainMeters:.25}}),/ELEVATION_ENVELOPE/);
});
test('hydro adapter: token replacement drops all derived and raw session caches',async()=>{
 const f=fixture();await build(f);await f.source.build({...job(),token:'pk.new-fixture'},signal(),()=>{});assert.equal(f.calls.raster,2);assert.equal(f.calls.vector,2);
});
test('hydro profiles: closed lake levels use banks, not a raised DEM interior',()=>{
 const tiles=context().map(t=>t.environment);const center=tiles.find(t=>t.x===x&&t.y===y);
 const modified=canonicalizeEnvironmentTile({z,x,y,providerId:'fixture',version:'1',digest:'a'.repeat(64),layers:[{name:'water',extent:4096,state:'present',features:[{sourceIndex:0,geometry:'polygon',attributes:normalizeMapboxEnvironment('water',{}),paths:[[[512,512],[3584,512],[3584,3584],[512,3584]]]}]}]});
 const all=tiles.map(t=>t===center?modified:{...t,features:[]});const p=buildWaterSurfaceProfile(all,all.map(prepareWaterGeometry),sourceHeight,'a'.repeat(64));
 assert.equal(p.footprints.filter(f=>f.kind==='CLOSED_STANDING_WATER').length,1);assert.equal(p.footprints[0].level,9.9);
});

test('hydro cache: pruning far road context preserves all 64 child-cell footprints including border joins',async()=>{
 const {retainHydroRoadContext}=await import('../../demo/hydro/source.mjs');
 const {roadFootprints}=await import('../../src/generation/roads/footprint.ts');
 const {fraction}=await import('../../src/generation/roads/exact.ts');
 const p=(u,v)=>({u:fraction(Math.round((x+u)*4096),2**z*4096),v:fraction(Math.round((y+v)*4096),2**z*4096)});
 const attrs={category:'STREET',sourceClass:'street',sourceType:'residential',structure:'ground',layer:0,oneway:'both',surface:'paved',access:'unknown',widthMeters:null,widthProvenance:'unknown'};
 const ends=[[p(-.2,.5),p(1.2,.5)],[p(.5,.5),p(.5,1.2)],[p(-.005,0),p(-.005,1)],[p(5,5),p(6,6)]];
 const edges=ends.map(([a,b],i)=>({key:`test/${i}`,a,b,context:[a,b],attributes:attrs,evidence:['fixture']}));
 const graph={schema:'zerana-road-kernel-v1',topologyAuthority:'cartographic-not-routable',edges,nodes:[{key:'junction',point:p(.5,.5),edges:['test/0','test/1'],sourceBoundary:false}],sourceTiles:['fixture'],duplicateSegments:0,unresolvedSourcePorts:0};
 const slim=retainHydroRoadContext(graph,cellId(z,x,y));assert.equal(slim.edges.length,3);assert.equal(graph.edges.length,4);
 for(let dy=0;dy<8;dy++)for(let dx=0;dx<8;dx++){
  const id=cellId(19,x*8+dx,y*8+dy);assert.deepEqual(roadFootprints(slim,id),roadFootprints(graph,id));
 }
});


test('hydro profile refuses missing or invalid raw bounds instead of lifting water',()=>{
 const all=context().map(t=>t.environment),gs=all.map(prepareWaterGeometry);
 assert.throws(()=>buildWaterSurfaceProfile(all,gs,{...sourceHeight,heightBounds:undefined},'a'.repeat(64)),/ENVELOPE_REQUIRED/);
 const p=buildWaterSurfaceProfile(all,gs,{...sourceHeight,heightBounds:()=>({minimumMeters:NaN,maximumMeters:10})},'a'.repeat(64));
 assert.throws(()=>p.levelAt((x+.5)/2**z,(y+.5)/2**z),/ENVELOPE_INVALID/);
});
test('hydro profile caps a raised median using the full raw interpolation support',()=>{
 const all=context().map(t=>t.environment),gs=all.map(prepareWaterGeometry);
 // Point taps alone see the high value. The source certifies that its
 // interpolation support ALSO contains a lower depression between those taps.
 const raw={...sourceHeight,heightAt:()=>20,heightBounds:()=>({minimumMeters:10,maximumMeters:20})};
 const p=buildWaterSurfaceProfile(all,gs,raw,'a'.repeat(64));
 for(const [dx,dy] of [[.1,.4],[.5,.5],[.99,.88]])assert.ok(Math.abs(p.levelAt((x+dx)/2**z,(y+dy)/2**z)-9.9)<1e-12);
});
test('hydro capped profile stays identical at region borders in reversed load order',()=>{
 const all=context().map(t=>t.environment),gs=all.map(prepareWaterGeometry);
 const a=buildWaterSurfaceProfile(all,gs,sourceHeight,'a'.repeat(64));
 const b=buildWaterSurfaceProfile([...all].reverse(),[...gs].reverse(),sourceHeight,'a'.repeat(64));
 for(const u of [x/2**z,(x+1)/2**z])for(let j=0;j<=16;j++)assert.equal(a.levelAt(u,(y+j/16)/2**z),b.levelAt(u,(y+j/16)/2**z));
});

test('hydro fine-star bound confines a local depression instead of dragging distant banks down',()=>{
 const all=context().map(t=>t.environment),gs=all.map(prepareWaterGeometry),s=2**z;
 const hole=[(x+.5)/s,(y+.5)/s];
 const raw={...sourceHeight,heightAt:()=>30,heightBounds:(w,n,e,so)=>({minimumMeters:w<=hole[0]&&e>=hole[0]&&n<=hole[1]&&so>=hole[1]?20:30,maximumMeters:30})};
 const p=buildWaterSurfaceProfile(all,gs,raw,'a'.repeat(64));
 assert.ok(p.levelAt(...hole)<20);
 assert.ok(p.levelAt((x+.6)/s,(y+.5)/s)>29.8);
 const first=p.levelAt((x+.05)/s,(y+.05)/s);
 for(let j=0;j<64;j++)for(let i=0;i<64;i++)p.levelAt((x+i/64)/s,(y+j/64)/s);
 assert.equal(p.levelAt((x+.05)/s,(y+.05)/s),first,'bounded memo eviction cannot alter the function');
});

const topologyRing=(west,north,east,south)=>[[west,north],[east,north],[east,south],[west,south]];
function topologyTile(xx,yy,ring,line,kind='stream') {
 const attributes=(layer)=>normalizeMapboxEnvironment(layer,layer==='waterway'?{class:kind}:{});
 return canonicalizeEnvironmentTile({z,x:xx,y:yy,providerId:'fixture',version:'1',digest:'d'.repeat(64),layers:[
  {name:'water',extent:4096,state:'present',features:ring?[{sourceIndex:0,geometry:'polygon',attributes:attributes('water'),paths:[ring]}]:[]},
  {name:'waterway',extent:4096,state:'present',features:line?[{sourceIndex:0,geometry:'line',attributes:attributes('waterway'),paths:[line]}]:[]}
 ]});
}
function pondTile(xx,yy,shapes) {
 return canonicalizeEnvironmentTile({z,x:xx,y:yy,providerId:'fixture',version:'1',digest:'d'.repeat(64),layers:[
  {name:'water',extent:4096,state:'present',features:shapes.map((paths,sourceIndex)=>({
   sourceIndex,geometry:'polygon',attributes:normalizeMapboxEnvironment('water',{}),paths
  }))},
  {name:'waterway',extent:4096,state:'present',features:[]}
 ]});
}

test('hydro adapter: a small fountain restores dry ground across a cell edge',async()=>{
 const basin=topologyRing(476,742,501,769);
 const tiles=context().map(tile=>({...tile,environment:topologyTile(tile.x,tile.y,tile.x===x&&tile.y===y?basin:undefined)}));
 const {source}=fixture({tiles});
 const point=(u,v)=>{
  const {longitudeRad,latitudeRad}=unprojectMercator({u:(x+u/4096)/2**z,v:(y+v/4096)/2**z});
  return geodeticRadians(longitudeRad,latitudeRad,meters(0));
 };
 const westJob={...job(),id:cellId(19,x*8,y*8+1),probe:point(505,755)};
 const eastJob={...job(),id:cellId(19,x*8+1,y*8+1),probe:point(519,755)};
 const buildCell=async cellJob=>{
  const result=await source.build(cellJob,signal(),()=>{});
  result.collider=new TriangleIndex(result.packet.positions,result.packet.indices).snapshot();
  validatePacket(result,cellJob);
  return result;
 };
 const west=await buildCell(westJob),east=await buildCell(eastJob);
 admitHydroCohort(east,[west]);
 assert.ok(west.water.triangleCount>0);
 assert.ok(west.hydro.shoreWalls>0);
 assert.equal(east.water.triangleCount,0);
 assert.equal(west.probeHeight,10);
 assert.equal(east.probeHeight,10);

 const heightAt=(sample,...cells)=>{
  const physics=new TerrainPhysics(cells.map(cell=>cell.packet),createGeoAnchor(sample),{allowPreview:true});
  const hit=physics.raycast([0,20,0],[0,-1,0],20);
  physics.dispose();
  assert.ok(hit);
  return 20-hit.distance;
 };
 for (const [tileX,cell] of [[505,west],[512,west],[512,east],[519,east]]) {
  assert.ok(Math.abs(heightAt(point(tileX,755),cell)-10)<.002);
 }
 assert.ok(Math.abs(heightAt(point(488,755),west)-9.4)<.002);
});

test('hydro shoreline overlap keeps a mapped paved route open across both cells', async () => {
 const xx=33121,yy=22801,n=2**z;
 // This fixture is at the reported coordinates. The basin and road geometry
 // are deliberately synthetic so we can reproduce the partial source overlap.
 const pond=topologyRing(516,240,980,780);
 const road=(line)=>({attributes:normalizeMapboxRoad({class:'secondary',type:'secondary',
  structure:'none',layer:0,surface:'paved'}),lines:[line]});
 const tiles=[...Array(9)].map((_,i)=>{
  const tx=xx+i%3-1,ty=yy+Math.floor(i/3)-1,owner=tx===xx&&ty===yy;
  return {z,x:tx,y:ty,extent:4096,providerId:'fixture',version:'1',digest:'d'.repeat(64),
   environment:topologyTile(tx,ty,owner?pond:undefined),
   features:owner?[road([[509,110],[509,950]]),road([[650,190],[650,910]])]:[]};
 });
 const position=(u,v)=>{
  const {longitudeRad,latitudeRad}=unprojectMercator({u:(xx+u/4096)/n,v:(yy+v/4096)/n});
  return geodeticRadians(longitudeRad,latitudeRad,meters(0));
 };
 const {source}=fixture({tiles});
 const options={...job(),id:cellId(19,xx*8+1,yy*8),probe:position(530,487)};
 const east=await source.build(options,signal(),()=>{});
 const west=await source.build({...options,id:cellId(19,xx*8,yy*8)},signal(),()=>{});
 for(const [bundle,id] of [[west,west.packet.id],[east,east.packet.id]]){
  bundle.collider=new TriangleIndex(bundle.packet.positions,bundle.packet.indices).snapshot();
  validatePacket(bundle,{...options,id});
 }
 admitHydroCohort(east,[west]);
 assert.ok(east.water.triangleCount>0);
 assert.ok(east.hydro.deferredStructures>0,'a centreline across the wet basin still requires a crossing');
 assert.ok(Math.abs(east.probeHeight-10)<.002);
 assert.ok(west.roadSurface.triangleCount>0&&east.roadSurface.triangleCount>0);
 const physics=new TerrainPhysics([west.packet,east.packet],createGeoAnchor(position(509,487)),{allowPreview:true});
 try{
  for(const offset of [-2.6,-1.2,.5,1.7,2.7]){
   const hit=physics.raycast([offset,20,0],[0,-1,0],20);
   assert.ok(hit&&Math.abs(20-hit.distance-10)<.03,`continuous dry pavement at offset ${offset} m`);
  }
  assert.equal(physics.raycast([-3,9.8,0],[1,0,0],6),null,'no bank wall crosses the paved route');
  const bank=physics.raycast([0,9.8,0],[1,0,0],7);
  assert.ok(bank&&bank.distance>3,'the actual bank begins outside the road corridor');
  const bed=physics.raycast([6,20,0],[0,-1,0],20);
  assert.ok(bed&&20-bed.distance<9.7,'a wet bed remains past the road edge');
 }finally{physics.dispose();}
});

test('hydro topology: a clipped compact pond shares one level and its stitched territory across both source cores',()=>{
 const n=2**z;
 const first=topologyTile(x,y-1,topologyRing(1700,3650,2250,4200));
 const second=topologyTile(x,y,topologyRing(1701,-104,2251,450));
 const slope={...sourceHeight,
  heightAt:p=>100+5*(projectMercator(p.longitudeRad,p.latitudeRad).v*n-y),
  heightBounds:(_w,no,_e,so)=>({minimumMeters:100+5*(no*n-y),maximumMeters:100+5*(so*n-y)})};
 const halo=[];
 for(let yy=y-2;yy<=y+1;yy++)for(let xx=x-1;xx<=x+1;xx++) {
  if(xx!==x||yy!==y-1&&yy!==y)halo.push(topologyTile(xx,yy));
 }
 const tiles=[first,...halo,second],geometries=prepareHydroWaterGeometries(tiles);
 assert.deepEqual(geometries.filter(g=>g.basins.length).map(g=>g.basins.length),[1,1]);
 assert.deepEqual(geometries[0].basins[0].rings,geometries.at(-1).basins[0].rings);
 const revision='d'.repeat(64);
 const waterPackets=[];
 // Independent region builds can read the same pond from opposite tile orders.
 for(const ordered of [tiles,[...tiles].reverse()]){
  const gs=prepareHydroWaterGeometries(ordered);
  const profile=buildWaterSurfaceProfile(ordered,gs,slope,revision);
  const owner=gs[0];
  const region=regionFromProfile(owner,profile,ordered.map(t=>t.sourceKey));
  const sampler=new TerrainSampler(new HydroConditionedElevationSource(slope,profile),undefined,{allowUnresolvedDatumPreview:true});
  const terrain=buildTerrainCell(cellId(19,x*8+3,y*8+(owner.y<y?-1:0)),sampler,32);
  const water=buildWaterSurface(region,terrain,[],{hydroRevision:revision});
  assert.ok(water.triangleCount>0);
  assert.ok(certifyHydroTriangles(terrain,water).passed);
  waterPackets.push(water);
 }
 assert.equal(waterPackets[0].minLevelMeters,waterPackets[1].minLevelMeters);
 assert.equal(waterPackets[0].maxLevelMeters,waterPackets[1].maxLevelMeters);
 assert.equal(waterPackets[0].minLevelMeters,waterPackets[0].maxLevelMeters);
});

test('hydro merges overlapping pond levels while keeping a mapped road dry across the disputed bank',async()=>{
 const xx=33121,yy=22801,n=2**z;
 // Relative to the second screenshot (x≈533, y≈415 in the source tile).
 // This is a synthetic reproduction of the two overlapping contours.
 const primary=topologyRing(542,240,962,780), buffered=topologyRing(522,240,901,780);
 const road=(u)=>({attributes:normalizeMapboxRoad({class:'secondary',type:'secondary',structure:'none',
  layer:0,surface:'paved'}),lines:[[[u,150],[u,950]]]});
 const gridX=u=>(u*n-xx)*4096;
 const height=u=>10-Math.max(0,gridX(u)-800)*.008;
 const elevation={...sourceHeight,heightAt:p=>height(projectMercator(p.longitudeRad,p.latitudeRad).u),
  heightBounds:(w,_n,e)=>({minimumMeters:height(e),maximumMeters:height(w)})};
 const tiles=Array.from({length:9},(_,i)=>{
  const tx=xx+i%3-1,ty=yy+Math.floor(i/3)-1,owner=tx===xx&&ty===yy;
  return {z,x:tx,y:ty,extent:4096,providerId:'fixture',version:'1',digest:'d'.repeat(64),
   environment:pondTile(tx,ty,owner?[[primary],[buffered]]:[]),
   features:owner?[road(533),road(650)]:[]};
 });
 const {source}=fixture({tiles,elevation});
 const position=(u,v)=>{
  const point=unprojectMercator({u:(xx+u/4096)/n,v:(yy+v/4096)/n});
  return geodeticRadians(point.longitudeRad,point.latitudeRad,meters(0));
 };
 const id=cellId(19,xx*8+1,yy*8),options={...job(),id,probe:position(533,415)};
 const east=await source.build(options,signal(),()=>{});
 const west=await source.build({...options,id:cellId(19,xx*8,yy*8)},signal(),()=>{});
 for(const bundle of [west,east]){
  bundle.collider=new TriangleIndex(bundle.packet.positions,bundle.packet.indices).snapshot();
  validatePacket(bundle,{...options,id:bundle.packet.id});
 }
 admitHydroCohort(east,[west]);
 assert.equal(east.water.enclosedLevels,1);
 assert.equal(east.water.minLevelMeters,east.water.maxLevelMeters);
 assert.ok(Math.abs(east.water.minLevelMeters-8.604)<.001);
 assert.equal(east.hydro.deferredStructures,1,'only the genuinely immersed axis is deferred');
 assert.ok(east.roadSurface.triangleCount>0&&west.roadSurface.triangleCount>0);
 assert.ok(Math.abs(east.probeHeight-10)<.002);
 const {size,materialIds}=east.landCover;
 const coverAt=(u,v)=>materialIds[(size-1-Math.floor(v/512*size))*size+Math.floor((u-512)/512*size)];
 assert.notEqual(coverAt(533,415),LAND_SURFACE_IDS.WATER);
 assert.equal(coverAt(650,415),LAND_SURFACE_IDS.WATER);
 const physics=new TerrainPhysics([west.packet,east.packet],createGeoAnchor(position(533,415)),{allowPreview:true});
 try{
  for(const offset of [-2.7,-1.3,0,1.3,2.7]){
   const hit=physics.raycast([offset,20,0],[0,-1,0],20);
   assert.ok(hit&&Math.abs(20-hit.distance-10)<.03,`dry support at offset ${offset} m`);
  }
  assert.equal(physics.raycast([-3,9.6,0],[1,0,0],6),null);
  const bank=physics.raycast([0,9.6,0],[1,0,0],7);
  assert.ok(bank&&bank.distance>3);
 }finally{physics.dispose();}
});

test('hydro only unifies overlapping water; independent banks and an island survive source order changes',()=>{
 const island=[...topologyRing(525,310,675,420)].reverse();
 const first=topologyRing(300,240,900,730), copy=topologyRing(290,250,875,740);
 for (const westBank of [840,920]) {
  // A small cartographic overlap or a genuinely dry gap is insufficient
  // evidence to merge the neighbouring basin.
  const independent=topologyRing(westBank,240,1300,730);
  const orders=[[[first,island],[copy,island],[independent]],[[independent],[copy,island],[first,island]]];
  const profiles=orders.map(shapes=>{
   const tile=pondTile(x,y,shapes), geometry=prepareHydroWaterGeometries([tile])[0];
   assert.equal(geometry.basins.length,2);
   assert.deepEqual(geometry.basins.map(b=>b.rings.length).sort(),[1,2]);
   const profile=buildWaterSurfaceProfile([tile],[geometry],sourceHeight,'d'.repeat(64));
   assert.equal(profile.footprints.length,2);
   return profile.footprints.map(f=>JSON.stringify(f.rings)).sort();
  });
  assert.deepEqual(profiles[0],profiles[1]);
 }
});

test('hydro topology: complete buffered copies share one exact basin while mismatched cuts stay unresolved',()=>{
 const a=topologyTile(x,y-1,topologyRing(1700,3650,2250,4550));
 const ring=topologyRing(1700,-446,2250,454);
 const b=topologyTile(x,y,[...ring.slice(2),...ring.slice(0,2)]);
 const gs=prepareHydroWaterGeometries([a,b]);
 assert.deepEqual(gs.map(g=>g.basins.length),[1,1]);
 assert.deepEqual(gs[0].basins[0].rings,gs[1].basins[0].rings);
 const unsafe=topologyTile(x,y,topologyRing(1706,-100,2256,454));
 assert.deepEqual(prepareHydroWaterGeometries([a,unsafe]).map(g=>g.basins.length),[0,0]);
});

test('hydro topology: shoreline contact and short outfalls differ from true channel through-flow',()=>{
 const compact=topologyRing(1500,1500,2000,2000);
 const outlet=topologyTile(x,y,compact,[[1760,1970],[1760,2150]],'canal');
 assert.equal(prepareHydroWaterGeometries([outlet])[0].basins.length,1);
 const through=topologyTile(x,y,compact,[[1300,1750],[2200,1750]],'canal');
 assert.equal(prepareHydroWaterGeometries([through])[0].basins.length,0);
 const impoundment=topologyTile(x,y,compact,[[1300,1750],[2200,1750]]);
 assert.equal(prepareHydroWaterGeometries([impoundment])[0].basins.length,1);
 const elongated=topologyRing(900,1500,2380,1750);
 const stream=topologyTile(x,y,elongated,[[800,1600],[2450,1600]]);
 assert.equal(prepareHydroWaterGeometries([stream])[0].basins.length,0);
 const tangent=topologyTile(x,y,compact,[[1300,1500],[2200,1500]],'canal');
 assert.equal(prepareHydroWaterGeometries([tangent])[0].basins.length,1);
});

test('hydro topology: an unrelated dry ditch eight metres outside the shoreline cannot lower a basin',()=>{
 const n=2**z, west=(x+1500/4096)/n, middle=(y+1750/4096)/n;
 const ditch=west-8/metricFactors(middle)[0];
 const raw={...sourceHeight,heightAt:()=>20,
  heightBounds:(w,no,e,so)=>({minimumMeters:w<=ditch&&e>=ditch&&no<=middle&&so>=middle?10:20,maximumMeters:20})};
 const t=topologyTile(x,y,topologyRing(1500,1500,2000,2000));
 const p=buildWaterSurfaceProfile([t],prepareHydroWaterGeometries([t]),raw,'d'.repeat(64));
 assert.equal(p.footprints[0].level,19.9);
});

test('a surveyed quay restores a narrow dry shoulder across a cell seam',async()=>{
  const {surveyedQuayShoulder}=await import('../../demo/hydro/quay-shoulder.mjs');
  const level=19,n=2**level,x=265035,y=182469;
  const origin=[(x+1)/n,(y+.5)/n],metric=metricFactors(origin[1]);
  const world=(east,south)=>[origin[0]+east/metric[0],origin[1]+south/metric[1]];
  const wall={material:'stone',stations:[-8,8].map(east=>{
    const [u,v]=world(east,0);
    return {u,v,topMeters:98,leftWaterlineMeters:93};
  })};
  const west=surveyedQuayShoulder(cellId(level,x,y),32,[wall]);
  const east=surveyedQuayShoulder(cellId(level,x+1,y),32,[wall]);
  assert.ok(west(...world(0,.3),95)>97.7);
  assert.ok(west(...world(0,1.8),95)>95.4);
  assert.equal(west(...world(0,3.2),95),95);
  assert.equal(west(...world(0,-2.1),95),95);
  assert.equal(west(...world(8,.3),95),95);
  assert.equal(west(...world(0,.3),99),99);
  assert.equal(west(...world(0,4.0),93,98.5),98.5);
  assert.ok(west(...world(0,8.0),93,98.5)>94);
  assert.equal(west(...world(0,11.0),93,98.5),93);
  assert.equal(west(...world(0,-2.1),93,98.5),93);
  assert.ok(Math.abs(west(...world(0,1.3),95)-east(...world(0,1.3),95))<1e-8);
});

test('restored bank normals share a halo gradient across cells',async()=>{
  const {restoredShoreNormals}=await import('../../demo/hydro/shore-mesh.mjs');
  const point=(x,y)=>[x,1+.2*x*x+.1*y,y];
  const patch=offset=>{
    const nodes=Array.from({length:9},(_,i)=>[i%3,Math.floor(i/3)]);
    const surface=new Float32Array(nodes.flatMap(([x,y])=>point(x+offset,y)));
    const positions=new Float32Array(nodes.flatMap(([x,y])=>[x,0,y]));
    const normals=new Float32Array(nodes.flatMap(()=>[0,1,0]));
    return restoredShoreNormals({positions,normals,subdivisions:2},surface,(x,y)=>point(x+offset,y));
  };
  const west=patch(0),east=patch(2);
  const a=west.subarray(15,18),b=east.subarray(9,12);
  assert.ok(a[0]<-.5&&a[1]>.6);
  assert.ok(a.every((value,i)=>Math.abs(value-b[i])<1e-6));
});

test('hydro bank cut: the mapped wall joins the rendered water and the dry deck in the collider', async()=>{
  const {cutShore}=await import('../../demo/hydro/shore-mesh.mjs');
  const {rayTriangle}=await import('../../src/physics/geometry.ts');
  const t={subdivisions:1,sourceId:'cut-fixture',
    positions:new Float32Array([0,-1,0,1,-1,0,0,-1,1,1,-1,1]),
    normals:new Float32Array([0,1,0,0,1,0,0,1,0,0,1,0]),
    uvs:new Float32Array([0,1,1,1,0,0,1,0]),
    indices:new Uint16Array([0,2,1,1,2,3]),bounds:{min:[0,-1,0],max:[1,-1,1]}};
  const dryPositions=new Float32Array([0,2,0,1,2,0,0,2,1,1,2,1]);
  const points=[[.5,0],[1,0],[1,1],[.5,1]];
  const water={positions:new Float32Array(points.flatMap(([x,z])=>[x,0,z])),
    indices:new Uint16Array([0,2,1,0,3,2]),triangleCount:2,terrainSourceId:t.sourceId};
  const faces=[[0,1,2],[0,2,3]].map(ids=>({ids,points:ids.map(i=>points[i])}));
  const normal=[-.6,.8,0],dryNormals=Float32Array.from([...normal,...normal,...normal,...normal]);
  const cut=cutShore(t,water,faces,dryPositions,[[points[3],points[0]]],t.positions,null,dryNormals);
  assert.equal(cut.wallSegments,2);
  assert.equal(cut.contactGapMeters,0);
  const indices=cut.packet.indices;
  assert.ok(indices.length>cut.packet.wallStart);
  for(const index of indices.subarray(0,cut.packet.wallStart))if(cut.packet.positions[index*3+1]===2){
    assert.ok(normal.every((value,axis)=>Math.abs(cut.packet.normals[index*3+axis]-value)<1e-6));
  }
  for(const index of indices.subarray(cut.packet.wallStart))assert.equal(cut.packet.normals[index*3+1],0);
  const collider=new TriangleIndex(cut.packet.positions,indices);
  assert.equal(collider.triangleCount,indices.length/3);
  const ray=(origin,direction,start=0)=>{
    const read=i=>[...cut.packet.positions.subarray(i*3,i*3+3)];
    const distances=[];
    for(let i=start;i<indices.length;i+=3){
      const [a,b,c]=[...indices.subarray(i,i+3)].map(read);
      const d=rayTriangle(origin,direction,{a,b,c});
      if(d!==null)distances.push(d);
    }
    return Math.min(...distances);
  };
  assert.ok(Math.abs(ray([.25,3,.25],[0,-1,0])-1)<1e-6);
  assert.ok(Math.abs(ray([.75,3,.25],[0,-1,0])-4)<1e-6);
  assert.ok(Math.abs(ray([.75,1,.5],[-1,0,0],cut.packet.wallStart)-.25)<1e-6);
  const finalGround={...cut.packet,indices:indices.subarray(0,cut.packet.wallStart)};
  assert.ok(certifyHydroTriangles(finalGround,water,undefined,cut.contacts).passed);
  const uncharted=cutShore(t,water,faces,dryPositions,[]);
  assert.equal(uncharted.wallSegments,0);
});

test('hydro bank cut closes a wall on a shared grid edge with a shifted water projection',async()=>{
  const {cutShore}=await import('../../demo/hydro/shore-mesh.mjs');
  const {rayTriangle}=await import('../../src/physics/geometry.ts');
  const t={subdivisions:1,sourceId:'shore-border',
    positions:new Float32Array([0,-.5,0,1,-.5,0,0,-.5,1,1,-.5,1]),
    normals:new Float32Array([0,1,0,0,1,0,0,1,0,0,1,0]),
    uvs:new Float32Array([0,1,1,1,0,0,1,0]),
    indices:new Uint16Array([0,2,1,1,2,3]),bounds:{min:[0,-.5,0],max:[1,-.5,1]}};
  const dry=new Float32Array([0,2,0,1,-.5,0,0,2,1,1,-.5,1]);
  // A water face on the far side of the grid edge is slightly tilted in XZ
  // by its independent elevation. Its contact must span the dry bank.
  const faces=[{ids:[0,1,2],points:[[1,1],[1,1.25],[.4,1]]}];
  const water={positions:new Float32Array([1,0,.999991,1,0,1.25,.4,0,1.000009])};
  const {packet}=cutShore(t,water,faces,dry,[]);
  const {positions,indices,wallStart,uvs}=packet;
  const sample=i=>Array.from(positions.subarray(i*3,i*3+3));
  const hits=[];
  for(let i=wallStart;i<indices.length;i+=3){
    const [a,b,c]=Array.from(indices.subarray(i,i+3)).map(sample);
    const distance=rayTriangle([.65,.1,1.08],[0,0,-1],{a,b,c});
    if(distance!==null)hits.push(distance);
  }
  assert.ok(hits.some(distance=>Math.abs(distance-.08)<1e-5),'the collider closes the full-height opening');
  for(const id of indices.subarray(wallStart))assert.equal(uvs[id*2+1],positions[id*3+1],
    'wall UV height is relative to the rendered water level');
});

test('surveyed park pools replace the fused provider outline and keep the mapped stepping-stone passage dry',async()=>{
  const {applyBasinSurvey,surveyBasinCrossing,surveyedBasin}=await import('../../demo/hydro/basin-survey.mjs');
  const {isOnWaterGeometry}=await import('../../demo/hydro/pond-roads.mjs');
  const {buildRoadGraph}=await import('../../src/generation/roads/kernel.ts');
  const {deferHydroCrossings}=await import('../../src/generation/hydro/crossings.ts');
  const {resolveRoadSurfaceStyle,ROAD_MATERIAL_MODE}=await import('../../src/generation/roads/surface-style.ts');
  const xx=33116,yy=22806,extent=4096,n=2**z;
  const position=(longitude,latitude)=>{
    const p=geodeticDegrees(longitude,latitude,0),{u,v}=projectMercator(p.longitudeRad,p.latitudeRad);
    return [u,v];
  };
  const local=(longitude,latitude)=>position(longitude,latitude)
    .map((coordinate,i)=>Math.round((coordinate*n-[xx,yy][i])*extent));
  const [west,north]=local(1.91171,47.90788),[east,south]=local(1.91202,47.90752);
  const original=topologyTile(xx,yy,topologyRing(west,north,east,south));
  const corrected=applyBasinSurvey(original);
  const geometries=prepareHydroWaterGeometries([corrected]);
  const profile=buildWaterSurfaceProfile([corrected],geometries,sourceHeight,'a'.repeat(64),surveyedBasin);
  assert.equal(profile.footprints.length,2);
  assert.ok(profile.footprints.every(footprint=>footprint.kind==='COMPACT_STANDING_WATER'));
  const [geometry]=geometries;
  assert.ok(isOnWaterGeometry(geometry,...position(1.91182,47.90765)));
  assert.ok(isOnWaterGeometry(geometry,...position(1.91185,47.90780)));
  assert.equal(isOnWaterGeometry(geometry,...position(1.91184,47.90772556)),false);
  const crossing=normalizeMapboxRoad({class:'path',type:'footway',structure:'bridge',layer:1});
  const graph=buildRoadGraph([{z,x:xx,y:yy,extent,providerId:'fixture',version:'1',digest:'a'.repeat(64),
    features:[{attributes:crossing,lines:[[local(1.91177532,47.90773504),local(1.91190675,47.90771616)]]}]}]);
  const {graph:routes,deferredStructures}=deferHydroCrossings(surveyBasinCrossing(graph),geometries);
  assert.equal(deferredStructures,0);
  assert.equal(resolveRoadSurfaceStyle(routes.edges[0].attributes).paintMode,ROAD_MATERIAL_MODE.steppingStones);
});

test('park elevation uses the same fit in adjacent raster contexts and bounds the feathered terrain',async()=>{
  const {applyPasteurElevation,pasteurReliefTouches}=await import('../../demo/hydro/pasteur-elevation.mjs');
  const evidence=[
    {layer:'elevation',tile:'15/16557/11403',sha256:'a'.repeat(64)},
    {layer:'elevation',tile:'15/16558/11403',sha256:'b'.repeat(64)},
  ];
  assert.equal(pasteurReliefTouches([evidence[0]]),true);
  assert.equal(applyPasteurElevation(sourceHeight,[evidence[0]]),sourceHeight);
  const fit=applyPasteurElevation(sourceHeight,evidence);
  const other=applyPasteurElevation(sourceHeight,[...evidence].reverse());
  assert.equal(fit.evidenceId,other.evidenceId);
  assert.equal(fit.verticalReference,sourceHeight.verticalReference);

  const position=(longitude,latitude)=>geodeticDegrees(longitude,latitude,0);
  const boundary=position(1.91128,47.90762);
  assert.equal(fit.heightAt(boundary),sourceHeight.heightAt(boundary));
  assert.ok(Math.abs(fit.heightAt(position(1.9112801,47.90762))-10)<1e-8);
  const pool=position(1.91184,47.90772);
  assert.equal(fit.heightAt(pool),other.heightAt(pool));
  assert.ok(Math.abs(fit.heightAt(pool)-sourceHeight.heightAt(pool))>.1);

  for(const [w,s,e,n] of [[1.91173,47.90754,1.91193,47.90782],[1.91124,47.90748,1.91163,47.90773]]){
    const project=p=>projectMercator(p.longitudeRad,p.latitudeRad);
    const a=project(position(w,n)),b=project(position(e,s));
    const {minimumMeters,maximumMeters}=fit.heightBounds(a.u,a.v,b.u,b.v);
    for(let i=0;i<=10;i++)for(let j=0;j<=10;j++){
      const height=fit.heightAt(position(w+(e-w)*i/10,s+(n-s)*j/10));
      assert.ok(height>=minimumMeters-1e-8&&height<=maximumMeters+1e-8);
    }
  }
});

test('Loire terrain corrects a high river ramp with the same datum fit in neighbouring tiles',async t=>{
  const {applyLoireElevation,loireQuaysInCell,loireReliefTouches}=await import('../../demo/hydro/loire-elevation.mjs');
  const {default:loire}=await import('../../demo/regional/catalog/loire-elevation.json');
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json(loire));
  const tile=(x,y)=>({layer:'elevation',tile:`15/${x}/${y}`,sha256:'c'.repeat(64)});
  const calibration=tile(16557,11404),west=tile(16556,11404),south=tile(16557,11405);
  const raw={...sourceHeight,heightAt:p=>p.latitudeRad*180/Math.PI<47.8971?103:96,
    heightBounds:()=>({minimumMeters:96,maximumMeters:103})};
  assert.equal(loireReliefTouches([tile(16555,11402)]),false);
  assert.equal(await applyLoireElevation(raw,[tile(16555,11402)]),raw);
  assert.equal(await applyLoireElevation(raw,[west]),raw);
  const [a,b]=await Promise.all([applyLoireElevation(raw,[west,calibration]),applyLoireElevation(raw,[calibration,south])]);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(a.evidenceId,b.evidenceId);
  assert.equal(a.verticalReference,raw.verticalReference);
  const ramp=geodeticDegrees(1.9061,47.8963,0);
  assert.equal(raw.heightAt(ramp),103);
  assert.equal(a.heightAt(ramp),b.heightAt(ramp));
  assert.ok(a.heightAt(ramp)>85&&a.heightAt(ramp)<94);
  const southernQuay=geodeticDegrees(1.906,47.8931,0);
  assert.ok(a.heightAt(southernQuay)>94&&a.heightAt(southernQuay)<100);
  assert.equal(a.heightAt(southernQuay),b.heightAt(southernQuay));
  assert.equal(a.heightAt(geodeticDegrees(1.897,47.8963,0)),103);
  assert.ok(a.refinedReliefTiles.has(south.tile));
  const resurveyed=loireQuaysInCell(a,{level:16,x:33114,y:22809});
  assert.ok(resurveyed.length>0&&resurveyed.some(wall=>wall.stations.some(station=>station.topMeters-station.bottomMeters>3)));
  assert.deepEqual(resurveyed,loireQuaysInCell(b,{level:16,x:33114,y:22809}));
  assert.equal(loireQuaysInCell(raw,{level:16,x:33114,y:22809}).length,0);
  assert.equal(loireQuaysInCell(a,{level:16,x:33114,y:22818}).length,0);
  const mercator=(lon,lat)=>{
    const p=geodeticDegrees(lon,lat,0);
    return projectMercator(p.longitudeRad,p.latitudeRad);
  };
  for(const [w,s,e,n] of [[1.905,47.8954,1.9061,47.8964],[1.8975,47.8956,1.8982,47.8961]]){
    const from=mercator(w,n),to=mercator(e,s);
    const limits=a.heightBounds(from.u,from.v,to.u,to.v);
    for(let i=0;i<8;i++)for(let j=0;j<8;j++){
      const observed=a.heightAt(geodeticDegrees(w+(e-w)*i/7,s+(n-s)*j/7,0));
      assert.ok(observed>=limits.minimumMeters-1e-8&&observed<=limits.maximumMeters+1e-8);
    }
  }
});

test('Combleux shares the measured embankment, quays and bridge deck across nearby regions',async t=>{
  const {applyLoireBridgeSurvey,applyLoireElevation,loireQuaysInCell,loireReliefTouches,preloadLoireElevation}=await import('../../demo/hydro/loire-elevation.mjs');
  const {fraction}=await import('../../src/generation/roads/exact.ts');
  const {default:combleux}=await import('../../demo/regional/catalog/combleux-elevation.json');
  let attempts=0;
  const fetch=t.mock.method(globalThis,'fetch',async asset=>{
    assert.match(String(asset),/combleux-elevation\.json$/);
    if(attempts++===0)return new Response(null,{status:503});
    return Response.json(combleux);
  });
  const elevation=(x,y)=>({layer:'elevation',tile:`15/${x}/${y}`,sha256:'c'.repeat(64)});
  const center=elevation(16564,11404),east=elevation(16565,11404),north=elevation(16564,11403);
  const raw={...sourceHeight,heightAt:()=>98,heightBounds:()=>({minimumMeters:98,maximumMeters:98})};
  assert.equal(loireReliefTouches([east]),true);
  preloadLoireElevation([{z:16,x:33129,y:22808}]);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(await applyLoireElevation(raw,[east]),raw);
  const [a,b]=await Promise.all([applyLoireElevation(raw,[center,east]),applyLoireElevation(raw,[center,north])]);
  assert.equal(fetch.mock.callCount(),2);
  assert.equal(a.evidenceId,b.evidenceId);
  assert.match(a.evidenceId,/combleux-lidar/);
  assert.ok(a.refinedReliefTiles.has(center.tile));
  const high=geodeticDegrees(1.9869,47.89870,0), low=geodeticDegrees(1.9869,47.89890,0);
  assert.ok(a.heightAt(high)-a.heightAt(low)>1.5);
  assert.equal(a.heightAt(high),b.heightAt(high));
  assert.equal(a.heightAt(geodeticDegrees(1.9822,47.89870,0)),98);
  const quayCell={level:16,x:33129,y:22808};
  const quays=loireQuaysInCell(a,quayCell);
  assert.equal(quays.length,4);
  assert.deepEqual(quays,loireQuaysInCell(b,quayCell));
  assert.ok(quays.every(wall=>wall.stations.length>=4&&wall.stations.every(station=>station.topMeters-station.bottomMeters>2)));
  assert.equal(loireQuaysInCell(a,{level:16,x:33128,y:22808}).length,0);
  const point=(lon,lat)=>{
    const p=geodeticDegrees(lon,lat,0),{u,v}=projectMercator(p.longitudeRad,p.latitudeRad);
    const scale=2**42;
    return {u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
  };
  const mapped={key:'patache',attributes:{structure:'bridge'},a:point(1.98540732,47.89889284),b:point(1.98541135,47.89902052)};
  const ground={...mapped,key:'ground',attributes:{structure:'ground'}};
  const graph={edges:[mapped,ground]};
  const surveyed=applyLoireBridgeSurvey(a,graph);
  assert.deepEqual(surveyed.graph.edges,[ground]);
  assert.equal(surveyed.profiles.length,1);
  assert.deepEqual(surveyed.profiles,applyLoireBridgeSurvey(b,graph).profiles);
  const [deck]=surveyed.profiles;
  assert.ok(deck.spanStartMeters>0&&deck.spanEndMeters>deck.spanStartMeters);
  assert.ok(deck.stations.at(-1).distanceMeters>deck.spanEndMeters);
  assert.equal(applyLoireBridgeSurvey(raw,graph).graph,graph);
  assert.deepEqual(applyLoireBridgeSurvey(a,{edges:[mapped,{...mapped,key:'duplicate'}]}).profiles,[]);
});

test('George V replaces the parallel bridge fragments with one shared surveyed deck',async()=>{
  const {applyLoireBridgeSurvey}=await import('../../demo/hydro/loire-elevation.mjs');
  const {georgeVDeck,georgeVRoadEnds}=await import('../../demo/regional/sites/orleans/george-v.mjs');
  const {fraction}=await import('../../src/generation/roads/exact.ts');
  const scale=2**42;
  const point=([u,v])=>({u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)});
  const [a,b]=georgeVRoadEnds;
  const road={key:'road',attributes:{structure:'bridge',category:'TERTIARY',layer:1},a:point(b),b:point(a)};
  const rail={key:'rail',attributes:{structure:'bridge',category:'RAILWAY',layer:1},
    a:point([a[0]-1.7e-7,a[1]]),b:point([(a[0]+b[0])/2-1.7e-7,(a[1]+b[1])/2])};
  const crossing={...road,key:'separate',a:point([a[0]+1e-6,a[1]]),b:point([b[0]+1e-6,b[1]])};
  const ford={...road,key:'approach',attributes:{...road.attributes,structure:'ford'}};
  const graph={edges:[crossing,rail,road,ford]};
  const source={surveyedBridges:[georgeVDeck]};
  const {profiles,graph:remaining}=applyLoireBridgeSurvey(source,graph);
  assert.deepEqual(remaining.edges,[crossing,ford]);
  assert.equal(profiles.length,1);
  assert.equal(profiles[0].key,'loire-bridge/george-v');
  assert.equal(profiles[0].masonryVault.openingsMeters.length,9);
  assert.equal(profiles[0].railOffsetsMeters.length,2);
  assert.ok(profiles[0].stations.at(-1).distanceMeters>profiles[0].spanEndMeters);
  assert.deepEqual(applyLoireBridgeSurvey(source,{edges:[rail,crossing]}).profiles,[]);
});

test('the Ivoirie keeps its surveyed dry banks and a certified bed beneath the same waterline',async t=>{
  const {default:ivoirie}=await import('../../demo/regional/catalog/ivoirie-elevation.json');
  const {applyIvoirieElevation}=await import('../../demo/hydro/ivoirie-elevation.mjs');
  const {compileElevationSurvey}=await import('../../demo/hydro/elevation-survey.mjs');
  assert.throws(()=>compileElevationSurvey({...ivoirie,predictiveCentimeters:'gA=='},
    {key:'truncated',featherMeters:24}),/ELEVATION_SURVEY_FORMAT/);
  const fetch=t.mock.method(globalThis,'fetch',async asset=>{
    assert.match(String(asset),/ivoirie-elevation\.json$/);
    return Response.json(ivoirie);
  });
  const evidence=[{layer:'elevation',tile:'15/16565/11403',sha256:'c'.repeat(64)}];
  const raw={...sourceHeight,heightAt:()=>96,heightBounds:()=>({minimumMeters:96,maximumMeters:96})};
  const location=(lon,lat)=>geodeticDegrees(lon,lat,0);
  const channel=location(1.992503,47.905347),bank=location(1.992451,47.905388);
  assert.equal(await applyIvoirieElevation(raw,[]),raw);
  const first=await applyIvoirieElevation(raw,evidence);
  const neighboring=await applyIvoirieElevation(raw,[...evidence,{...evidence[0],tile:'15/16564/11403'}]);
  assert.equal(first.evidenceId,neighboring.evidenceId);
  assert.equal(first.heightAt(bank),neighboring.heightAt(bank));
  assert.ok(Math.abs((first.heightAt(bank)-first.heightAt(channel))-.95)<.02);
  assert.equal(first.heightAt(location(1.98713,47.89949)),96);

  const {u,v}=projectMercator(channel.longitudeRad,channel.latitudeRad),n=2**16;
  const x=Math.floor(u*n),y=Math.floor(v*n),digest='a'.repeat(64);
  const tiles=Array.from({length:9},(_,i)=>{
    const tx=x+i%3-1,ty=y+Math.floor(i/3)-1;
    const environment=canonicalizeEnvironmentTile({z:16,x:tx,y:ty,providerId:'fixture',version:'1',digest,layers:[]});
    return {z:16,x:tx,y:ty,extent:4096,providerId:'fixture',version:'1',digest,features:[],environment};
  });
  const {source}=fixture({tiles});
  source.raster=async()=>({source:raw,evidence,attributions:[],decodedHeightBytes:262144});
  const request={...job(),id:cellId(19,Math.floor(u*2**19),Math.floor(v*2**19))};
  const bundle=await source.build(request,signal(),()=>{});
  validatePacket(bundle,request);
  assert.equal(fetch.mock.callCount(),1);
  assert.ok(bundle.hydro.certificate.passed);
  assert.ok(bundle.hydro.openWaterTriangleCount>0);
  assert.ok(bundle.packet.wallStart<bundle.packet.indices.length);
  assert.equal(bundle.packet.shoreMaterial,'earth');
  const physics=new TerrainPhysics([bundle.packet],bundle.packet.anchor,{allowPreview:true});
  const elevation=p=>{
    const high=geodeticRadians(p.longitudeRad,p.latitudeRad,meters(104));
    const origin=ecefToThreeLocal(geodeticToEcef(high),bundle.packet.anchor);
    const hit=physics.raycast(origin,[0,-1,0],16);
    assert.ok(hit);
    return 104-hit.distance;
  };
  try{
    assert.ok(Math.abs(elevation(bank)-first.heightAt(bank))<.17);
    assert.ok(elevation(bank)-elevation(channel)>1);
  }finally{physics.dispose();}
});
