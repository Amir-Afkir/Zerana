import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReliefPreview } from '../../demo/hydro/relief-preview.mjs';
import { buildDistrictScenery, buildSceneryPreview, buildSkyline, sceneryTransfer } from '../../demo/hydro/scenery-preview.mjs';
import { paintSceneryBalconies } from '../../demo/hydro/scenery-balconies.mjs';
import { playableVolumes, sceneryVolumes } from '../../demo/buildings/scenery-envelopes.mjs';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { MercatorCellScheme,cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { buildBuildingPacket } from '../../src/generation/buildings/generator.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { syntheticElevation } from '../../src/generation/terrain/synthetic-elevation.ts';
import { planHouseFacades } from '../../demo/buildings/house-facades.mjs';
import { buildingRoofFaces } from '../../demo/buildings/roof-planes.mjs';
import { DISTRICT_SCENERY_LEVEL } from '../../src/generation/buildings/synthetic.ts';
import { facadeLevels } from '../../src/generation/buildings/storeys.ts';
import { BAY_SCALE, GROUND_SCALE, ROW_ORIGIN, ROW_SCALE, STYLE_SCALE, sceneryWindowGrid } from '../../demo/buildings/scenery-grid.mjs';
import { normalizeMapboxEnvironment } from '../../src/providers/vectors/mapbox-environment.ts';
import { canonicalizeEnvironmentTile } from '../../src/generation/environment/kernel.ts';
import { CANOPY_STRIDE, SECTOR_CANOPY_LIMIT } from '../../demo/hydro/canopy-preview.mjs';
import { loadLandscapeSurvey } from '../../demo/regional/landscape-survey.mjs';
import { regionalMercator } from '../../demo/regional/contract.mjs';
import { LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { buildRetainingWallGeometry } from '../../src/generation/bridges/retaining-wall-mesh.ts';
import { QUAY_WATERLINE_OFFSET, ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';
import { withQuayWaterlines } from '../../demo/hydro/loire-elevation.mjs';
import pasteur from '../../demo/regional/catalog/pasteur-landscape.json';
import loire from '../../demo/regional/catalog/loire-landscape.json';
import combleux from '../../demo/regional/catalog/combleux-landscape.json';
import bionne from '../../demo/regional/catalog/bionne-landscape.json';

const z = 16, scale = 2 ** z, x = 33196, y = 22545, extent = 4096;
const ll = ([u,v]) => [(u+x)/scale,(v+y)/scale];
const source = {id:'scenery-fixture',heightAt(p){
  const {u,v} = projectMercator(p.longitudeRad,p.latitudeRad);
  return 32+8*Math.cos((u*scale-x)*8)+3*Math.sin((v*scale-y)*5);
}};
const rectangle = (west,north,east,south) => [[west,north],[east,north],[east,south],[west,south]];
const ground = {category:'STREET',structure:'ground',sourceClass:'street',surface:'paved',layer:null};
const roadTile = (features, buildings = []) => ({z,x,y,extent,features,buildings});
const relief = buildReliefPreview(source,[{layer:'elevation',tile:`15/${Math.floor(x/2)}/${Math.floor(y/2)}`}]);
test('a building across a scenery-sector edge protects the same courtyard frontage in either input order',()=>{
  const outer=rectangle(.21,.96,.46,.998);
  const shell={id:'court',sourceKey:'fixture',outer,holes:[]};
  const neighbour={id:'other-sector',outer:rectangle(.21,1.005,.46,1.09)};
  const building={...shell,outer:outer.map(([u,v])=>[u*100,0,v*100]),
    baseY:0,height:12,floors:4,kind:'residential',typology:'apartment',wallMaterial:'stone',profile:'masonry',entryEdge:0};
  const frame={toUV:(u,v)=>[u,v],metric:[100,100]};
  const candidate={building,levels:facadeLevels(building,building.height,'residential'),publicFaces:new Set([0]),owner:[.33,.98]};
  const draw=footprints=>{
    const faces=[];
    const count=paintSceneryBalconies({room:()=>true,face:points=>faces.push(points)},frame,[candidate],footprints);
    return {count,faces};
  };
  const open=draw([shell]), blocked=draw([shell,neighbour]);
  assert.ok(open.count>blocked.count);
  assert.ok(open.faces.flat().some(([, ,z])=>z>99.9));
  assert.ok(blocked.faces.flat().every(([, ,z])=>z<=99.8));
  assert.deepEqual(draw([neighbour,shell]),blocked);
});

test('a mapped plaza reveals the commercial facade in the horizon mesh without adding triangles',()=>{
  const shell={id:'plaza-shop',sourceKey:'fixture',outer:rectangle(.27,.42,.31,.47).map(ll),holes:[],
    heightMeters:9,levels:2,kind:'commercial',groundFloorUse:'retail'};
  const plaza={cover:'PAVERS',pedestrianPlaza:true,bounds:[...ll([.26,.47]),...ll([.32,.54])],
    rings:[rectangle(.26,.47,.32,.54).map(ll)]};
  const layer=(streetGround)=>buildSceneryPreview({
    tiles:[{...roadTile([],[shell]),streetGround}],relief,source,revision:'plaza',
  })[0].layers.find(part=>part.kind==='buildings');
  const plain=layer([]), withPlaza=layer([plaza]);
  assert.deepEqual(withPlaza.positions,plain.positions);
  assert.deepEqual(withPlaza.indices,plain.indices);
  const windowTriangles=facades=>facades?.filter((value,i)=>i%3===2&&value!==0).length??0;
  assert.equal(windowTriangles(withPlaza.facades),4);
  const hole=rectangle(.28,.47,.30,.54).map(ll);
  assert.equal(windowTriangles(layer([{...plaza,rings:[...plaza.rings,hole]}]).facades),0);
});
test('refined relief retains a bank crest and meets the adjacent coarse tile',()=>{
  const parent={z:15,x:Math.floor(x/2),y:Math.floor(y/2)};
  const scale=2**parent.z;
  const marked=`${parent.z}/${parent.x}/${parent.y}`;
  const evidence=[marked,`${parent.z}/${parent.x+1}/${parent.y}`].map(tile=>({layer:'elevation',tile}));
  const terrain={id:'bank-crest',refinedReliefTiles:new Set([marked]),heightAt(p){
    const {v}=projectMercator(p.longitudeRad,p.latitudeRad);
    return 32+4*Math.sin((v*scale-parent.y)*32*Math.PI);
  }};
  const [detail,coarse]=buildReliefPreview(terrain,evidence);
  assert.equal(detail.subdivisions,64);
  assert.equal(coarse.subdivisions,16);
  const at=(tile,row,col)=>{
    const i=3*(row*(tile.subdivisions+1)+col);
    return threeLocalToEcef([...tile.positions.subarray(i,i+3)],tile.anchor);
  };
  for(let row=0;row<=64;row++){
    const step=row/4, i=Math.min(15,Math.floor(step)),t=step-i;
    const [edge,a,b]=[at(detail,row,64),at(coarse,i,0),at(coarse,i+1,0)];
    for(const axis of ['xMeters','yMeters','zMeters'])
      assert.ok(Math.abs(edge[axis]-(a[axis]+(b[axis]-a[axis])*t))<.001);
  }
  const position=(row,col)=>detail.positions[3*(row*65+col)+1];
  assert.ok(position(1,32)-position(0,32)>3.9);
  const sector={...tile,buildings:[],features:[]};
  // The cover and the initial background use the same refined lattice.
  const [distant]=buildSceneryPreview({tiles:[sector],relief:[detail],source:terrain,revision:'bank'});
  const cover=distant.layers.find(layer=>layer.kind==='cover');
  assert.equal(cover.positions.length/3,33**2);
  assert.equal(cover.complete,true);
});
const feature = (layer, paths, properties) => ({sourceIndex:0,geometry:'polygon',paths:[paths],
  attributes:normalizeMapboxEnvironment(layer,properties)});
const tile = {
  ...roadTile([{attributes:ground,lines:[[[0,3100],[1800,3250],[extent,3550]]]},
    {attributes:{...ground,structure:'tunnel'},lines:[[[100,100],[100,1200]]]}],
  [{id:'house',sourceKey:'fixture',outer:rectangle(.25,.43,.31,.49).map(ll),holes:[],heightMeters:8,
    levels:2,kind:'residential',roofHint:'gable'}]),
  environment:canonicalizeEnvironmentTile({providerId:'fixture',version:'1',digest:'0'.repeat(64),z,x,y,
    layers:[{name:'landuse',extent,state:'present',features:[feature('landuse',rectangle(0,1350,extent,extent),{class:'wood'})]},
      {name:'water',extent,state:'present',features:[feature('water',rectangle(0,0,extent,1000),{})]}]}),
};
const water = {core:[x/scale,y/scale,(x+1)/scale,(y+1)/scale],rings:[rectangle(0,0,1,1000/extent).map(ll)],level:32};
const stations = [[.5,.04],[.5,.35]].map(uv=>{const [u,v]=ll(uv);return {u,v,heightMeters:73};});

test('distant sector uses common terrain, real layers and one ownership UV per building', () => {
  const [sector] = buildSceneryPreview({tiles:[tile],source,relief,revision:'fixture',profile:{footprints:[water]},
    bridgeProfiles:[{stations,widthMeters:8,thicknessMeters:1}]});
  assert.deepEqual(sector.layers.map(({kind})=>kind),['cover','road','water','buildings','trees']);
  const [cover,roads,waterLayer,buildings,trees] = sector.layers;
  assert.equal(cover.complete,true);
  assert.equal(cover.map.rgba.length,64*64*4);
  assert.equal(cover.map.water,true);
  assert.deepEqual(Array.from(cover.map.rgba.slice(0,4)),[69,100,111,255], 'the north row represents the water polygon');
  assert.equal(cover.map.rgba.at(-1),0,'the southern woodland stays dry');
  assert.ok(roads.positions.some((v,i)=>i%3===1 && v>35),'the shared elevated deck remains above the raw ground');
  assert.ok(waterLayer.uvs.every((v,i)=>i%2===0 || v<=.25));
  for (let i=0; i<buildings.uvs.length; i+=2) assert.deepEqual(buildings.uvs.slice(i,i+2),buildings.uvs.slice(0,2));
  assert.ok(trees.canopies.length>0&&trees.canopies.length<=CANOPY_STRIDE*SECTOR_CANOPY_LIMIT);
  assert.ok(trees.canopies.every(Number.isFinite));
  assert.ok(trees.canopies[5]>2,'the tree rises above its anchor');
  for (const layer of sector.layers) {
    if (layer.kind==='trees') continue;
    assert.ok(layer.positions.every(Number.isFinite));
    assert.ok(layer.normals.every(Number.isFinite));
    assert.ok(layer.indices.every(i => i < layer.positions.length/3));
    assert.equal(layer.colors.length,layer.positions.length);
  }
  const transfer = sceneryTransfer([sector]);
  assert.equal(transfer.length,new Set(transfer).size);
  assert.ok(transfer.reduce((sum,buffer)=>sum+buffer.byteLength,0)<1024**2);
  const copy = structuredClone(sector,{transfer});
  assert.ok(copy.layers.every(layer=>(layer.canopies??layer.positions).byteLength>0));
  assert.ok(relief[0].positions.byteLength>0,'moving scenery buffers does not detach the relief');
});

test('a vaulted bridge keeps its masonry silhouette in the distant road layer',()=>{
  const deck={stations:stations.map((station,index)=>({...station,distanceMeters:120*index})),
    widthMeters:8,thicknessMeters:1,spanStartMeters:5,spanEndMeters:115};
  const layer=bridge=>buildSceneryPreview({tiles:[roadTile([])],source,relief,revision:'vault',
    bridgeProfiles:[bridge]})[0].layers.find(part=>part.kind==='road');
  const slab=layer(deck);
  const vault=layer({...deck,masonryVault:{openingsMeters:[50,50],springingDepthMeters:8,crownDepthMeters:2,
    foundationDepthMeters:12}});
  const heights=part=>part.positions.filter((_,index)=>index%3===1);
  assert.equal(Math.max(...heights(vault)),Math.max(...heights(slab)));
  assert.ok(Math.min(...heights(vault))<Math.min(...heights(slab))-10);
  assert.ok(vault.indices.length>slab.indices.length+24);
});

test('a surveyed quay shares wall geometry with the street layer and the road coverage mask', () => {
  const wall={key:'quay',thicknessMeters:.55,material:'stone',stations:[[-.03,.5],[1.1,.5]].map(uv=>{
    const [u,v]=ll(uv);
    return {u,v,bottomMeters:31,topMeters:35,guardHeightMeters:0};
  })};
  const fitted=withQuayWaterlines({...source,quayWalls:[wall]},{sampleUV(_u,v){
    return v<wall.stations[0].v?{waterHeightMeters:32,distanceToShoreMeters:.1,kind:'FLOWING_WATER'}:
      {waterHeightMeters:32,distanceToShoreMeters:-2.3,kind:'FLOWING_WATER'};
  }});
  assert.ok(fitted.quayWalls[0].stations.every(point=>point.leftWaterlineMeters===32&&point.rightWaterlineMeters===undefined));
  const [sector]=buildSceneryPreview({tiles:[roadTile([])],revision:'quay',source:fitted,relief});
  const [layer]=sector.layers;
  assert.equal(layer.kind,'road');
  const shared=buildRetainingWallGeometry(sector,fitted.quayWalls);
  assert.ok(shared.indices.length>0);
  assert.deepEqual(layer.positions,Float32Array.from(shared.positions));
  assert.deepEqual(layer.indices,Uint16Array.from(shared.indices));
  assert.ok(layer.uvs.every((v,i)=>Math.abs(v-(i%2===0?shared.uvs[i]:1-shared.uvs[i]))<1e-6));
  assert.ok(layer.quay.some((v,i)=>i%2===0&&v>0));
  const waterline=shared.paintCoordinates.flatMap((mode,i)=>i%3===2&&mode===ROAD_MATERIAL_MODE.wetQuay?[Math.floor(i/3)]:[]);
  assert.ok(waterline.length>0&&waterline.length<shared.positions.length/3);
  for(const i of waterline)assert.equal(layer.quay[i*2+1],Math.fround(QUAY_WATERLINE_OFFSET+shared.paintCoordinates[i*3+1]));
  assert.ok(sceneryTransfer([sector]).includes(layer.quay.buffer));
});

test('wide mapped rivers use the continuous cover and narrow channels keep an outline', () => {
  const river = {...water,level:null,kind:'FLOWING_WATER'};
  const narrow = {...river,rings:[[[.07,.3],[.08,.3],[.78,.9],[.77,.9]].map(ll)]};
  const packet = {tiles:[tile],source,relief,revision:'fixture'};
  const [wide] = buildSceneryPreview({...packet,profile:{footprints:[river]}});
  assert.ok(wide.layers[0].map.water);
  assert.ok(!wide.layers.some(layer=>layer.kind==='water'));
  const [both] = buildSceneryPreview({...packet,profile:{footprints:[river,narrow]}});
  const channel = both.layers.find(layer=>layer.kind==='water');
  assert.ok(channel.uvs.every((v,i)=>i%2===0 || v>=.3-1e-6));
  const [unmapped] = buildSceneryPreview({...packet,tiles:[roadTile([])],profile:{footprints:[river]}});
  assert.ok(unmapped.layers.some(layer=>layer.kind==='water'));
});

test('sectors without DEM and tunnels without supported profiles emit no route', () => {
  const tunnel = roadTile([{attributes:{...ground,structure:'tunnel'},lines:[[[0,3000],[extent,3000]]]}]);
  assert.deepEqual(buildSceneryPreview({tiles:[tunnel],relief:[],revision:'fixture'}),[]);
  assert.deepEqual(buildSceneryPreview({tiles:[tunnel],relief,revision:'fixture'}),[]);
});

test('distant measured trees and shrubs retain garden placement without duplicating mapped trees', () => {
  const garden={...tile,environment:canonicalizeEnvironmentTile({providerId:'fixture',version:'1',digest:'0'.repeat(64),z,x,y,
    layers:[{name:'landuse',extent,state:'present',features:[feature('landuse',rectangle(0,0,extent,extent),{class:'grass'})]}]})};
  const crown={id:'measured',kind:'tree',coordinates:[ll([.75,.65])],heightMeters:14,radiusMeters:5};
  const landscape={intersects:()=>true,surfaces:()=>0,vegetationObserved:()=>true,featuresAt:()=>[crown]};
  const [unobserved]=buildSceneryPreview({tiles:[garden],relief,revision:'fixture'});
  const shrub={...crown,id:'shrubs',variant:'scrub',coordinates:[ll([.4,.6])],heightMeters:2.5,radiusMeters:2};
  const duplicate={...crown,id:'from-street-data'};
  const survey={...landscape,featuresAt:()=>[crown,shrub]};
  const [observed]=buildSceneryPreview({tiles:[{...garden,dressingFeatures:[duplicate]}],relief,revision:'fixture',landscape:survey});
  assert.ok(!unobserved.layers.some(layer=>layer.kind==='trees'));
  const trees=observed.layers.find(layer=>layer.kind==='trees');
  assert.equal(trees.canopies.length,2*CANOPY_STRIDE);
  const rows=[trees.canopies.slice(0,CANOPY_STRIDE),trees.canopies.slice(CANOPY_STRIDE)];
  const [body]=rows.filter(row=>row[9]===0),[low]=rows.filter(row=>row[9]===3);
  assert.ok(body.slice(3,5).every((value,i)=>Math.abs(value-[.75,.65][i])<1e-6));
  assert.deepEqual(Array.from(body.slice(5,7)),[14,5]);
  assert.deepEqual(Array.from(low.slice(5,7)),[2.5,2]);
});

test('Parc Pasteur shares one cached survey across source tiles without loading it beyond the park', async t => {
  const fetch=t.mock.method(globalThis,'fetch',async url=>{
    assert.ok(url.pathname.endsWith('/pasteur-landscape.json'));
    return Response.json(pasteur);
  });
  assert.equal(loadLandscapeSurvey({z:16,x:33116,y:22815}),null);
  const west=loadLandscapeSurvey({z:16,x:33115,y:22806});
  const east=loadLandscapeSurvey({z:16,x:33116,y:22806});
  assert.equal(west,east);
  const landscape=await west;
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(landscape.revision,'ign-pasteur-landscape-v1');
  const plants=[33115,33116].flatMap(x=>landscape.featuresAt({level:16,x,y:22806}));
  assert.ok(plants.some(plant=>plant.heightMeters>20&&plant.radiusMeters>5));
  assert.ok(plants.some(plant=>plant.variant==='scrub'));
  assert.equal(new Set(plants.map(plant=>plant.id)).size,plants.length);
});

test('Loire sand and woodland survive the handoff between a neighbouring sector and the river itself', async t => {
  const fetch=t.mock.method(globalThis,'fetch',async url=>{
    if(url.pathname.endsWith('/pasteur-landscape.json'))return Response.json(pasteur);
    assert.ok(url.pathname.endsWith('/loire-landscape.json'));
    return Response.json(loire);
  });
  const [approach,river]=await Promise.all([
    loadLandscapeSurvey({z:16,x:33115,y:22807}),
    loadLandscapeSurvey({z:16,x:33115,y:22809}),
  ]);
  const riverTile={level:16,x:33115,y:22809},parkTile={level:16,x:33115,y:22806};
  assert.equal(approach.revisionAt(riverTile),river.revisionAt(riverTile));
  assert.equal(approach.revisionAt(parkTile),'ign-pasteur-landscape-v1');
  assert.equal(river.revisionAt(parkTile),null);
  const sand=regionalMercator([1.9075,47.8962]);
  assert.equal(approach.surfaces(...sand),LAND_SURFACE_IDS.SAND);
  assert.equal(river.surfaces(...regionalMercator([1.9058,47.8966])),LAND_SURFACE_IDS.WOOD);
  const crowns=river.featuresAt(riverTile);
  assert.ok(crowns.some(plant=>plant.variant==='woodland'&&plant.heightMeters>10));
  assert.ok(crowns.some(plant=>plant.variant==='scrub'));
  assert.deepEqual(approach.featuresAt(riverTile),crowns);
  assert.equal(fetch.mock.calls.filter(call=>call.arguments[0].pathname.endsWith('/loire-landscape.json')).length,1);
});

test('Combleux shares surveyed river plants across tiles and retries transient delivery errors', async t => {
  let combleuxRequests=0;
  const fetch=t.mock.method(globalThis,'fetch',async url=>{
    if(url.pathname.endsWith('/bionne-landscape.json'))return Response.json(bionne);
    assert.ok(url.pathname.endsWith('/combleux-landscape.json'));
    return combleuxRequests++===0?new Response(null,{status:503}):Response.json(combleux);
  });
  const west=loadLandscapeSurvey({z:16,x:33129,y:22808});
  const east=loadLandscapeSurvey({z:16,x:33130,y:22808});
  assert.equal(west,east);
  const landscape=await west;
  assert.equal(combleuxRequests,2);
  assert.equal(fetch.mock.calls.filter(call=>call.arguments[0].pathname.endsWith('/bionne-landscape.json')).length,1);
  assert.equal(landscape.revisionAt({level:16,x:33129,y:22808}),'ign-combleux-landscape-v1');
  const tiles=[33129,33130].map(x=>landscape.featuresAt({level:16,x,y:22808}).filter(plant=>plant.kind==='tree'));
  for(const plants of tiles){
    assert.ok(plants.some(plant=>plant.variant==='scrub'));
    const tree=plants.find(plant=>plant.heightMeters>8);
    assert.ok(tree);
    const [u,v]=tree.coordinates[0];
    const fromStreet=landscape.featuresAt({level:19,x:Math.floor(u*2**19),y:Math.floor(v*2**19)});
    assert.ok(fromStreet.includes(tree));
  }
  assert.equal(new Set(tiles.flat().map(plant=>plant.id)).size,tiles.flat().length);
  const riverTile={level:16,x:33130,y:22806};
  const river=await loadLandscapeSurvey({...riverTile,z:16});
  assert.equal(river.revisionAt(riverTile),'ign-bionne-landscape-v1');
  const banks=river.featuresAt(riverTile);
  assert.ok(banks.some(plant=>plant.variant==='woodland'&&plant.heightMeters>10));
  assert.deepEqual(landscape.featuresAt(riverTile),banks);
  const all=river.featuresAt({level:0,x:0,y:0});
  for(const id of [riverTile,{level:19,x:riverTile.x*8+5,y:riverTile.y*8+6}]){
    const n=2**id.level;
    const expected=all.filter(({coordinates})=>{
      const u=coordinates.map(point=>point[0]*n),v=coordinates.map(point=>point[1]*n);
      return Math.min(...u)<id.x+1&&Math.max(...u)>=id.x&&Math.min(...v)<id.y+1&&Math.max(...v)>=id.y;
    });
    assert.deepEqual(river.featuresAt(id),expected);
  }
});

test('district horizon continues the ground, roads and settled vegetation between sectors', () => {
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(1.949214,47.932406,0),DISTRICT_SCENERY_LEVEL);
  const west=buildDistrictScenery(id),east=buildDistrictScenery(cellId(id.level,id.x+1,id.y));
  for(const sector of [west,east]){
    assert.deepEqual(sector.layers.map(layer=>layer.kind),['cover','road','buildings','trees']);
    assert.ok(sector.layers[0].complete);
    for (const layer of sector.layers){
      if (layer.kind==='trees') continue;
      assert.ok(layer.indices.every(index=>index<layer.positions.length/3));
      assert.ok(layer.positions.every(Number.isFinite));
    }
    const walls=sector.layers.find(layer=>layer.kind==='buildings');
    assert.equal(walls.facades.length,walls.positions.length);
    assert.ok(walls.facades instanceof Uint16Array);
    assert.ok(walls.facades.some((enabled,i)=>i%3===2&&Math.floor(enabled/STYLE_SCALE)===1));
    assert.ok(sceneryTransfer([sector]).reduce((total,buffer)=>total+buffer.byteLength,0)<700*1024);
  }
  const edge=(sector,side)=>{
    const {uvs,positions}=sector.layers[0], points=[];
    for(let i=0;i<uvs.length/2;i++)if(uvs[i*2]===side)
      points.push(threeLocalToEcef([...positions.subarray(i*3,i*3+3)],sector.anchor));
    return points;
  };
  const a=edge(west,1),b=edge(east,0);
  assert.equal(a.length,9);
  for(let i=0;i<a.length;i++)assert.ok(Math.hypot(a[i].xMeters-b[i].xMeters,a[i].yMeters-b[i].yMeters,a[i].zMeters-b[i].zMeters)<.001);
});

test('dense blocks tint only adjacent unknown ground, preserving mapped wood and remote ground', () => {
  const buildings=Array.from({length:6},(_,i)=>{
    const west=.47+(i%3)*.021,north=.46+Math.floor(i/3)*.026;
    return {id:`house-${i}`,sourceKey:'fixture',outer:rectangle(west,north,west+.016,north+.018).map(ll),
      holes:[],heightMeters:8,levels:2,kind:'residential'};
  });
  const pixel=(map,x,y)=>Array.from(map.rgba.slice((y*map.size+x)*4,(y*map.size+x)*4+3));
  const [sector]=buildSceneryPreview({tiles:[roadTile([],buildings)],relief,revision:'fixture'});
  assert.ok(pixel(sector.layers[0].map,31,31)[0]>115);
  assert.deepEqual(pixel(sector.layers[0].map,60,60),[115,120,80]);
  const [surveyed]=buildSceneryPreview({tiles:[{...tile,features:[],buildings}],relief,revision:'fixture'});
  assert.deepEqual(pixel(surveyed.layers[0].map,31,31),[78,101,65]);
});

test('the distant ground uses the same street paving and mapped green gap as the near cover',()=>{
  const polygon=rectangle(.25,.25,.75,.75).map(ll);
  const streetGround=[{cover:'PAVERS',rings:[polygon],bounds:[...polygon[0],...polygon[2]]}];
  const park=feature('landuse',rectangle(1843,819,2253,3277),{class:'park'});
  const dry={...roadTile([]),streetGround,environment:canonicalizeEnvironmentTile({z,x,y,providerId:'fixture',version:'1',
    digest:'0'.repeat(64),layers:[{name:'landuse',extent,state:'present',features:[park]}]})};
  const [sector]=buildSceneryPreview({tiles:[dry],relief,revision:'street-ground'});
  const {size,rgba}=sector.layers[0].map;
  const pixel=(x,y)=>Array.from(rgba.slice((y*size+x)*4,(y*size+x)*4+3));
  assert.deepEqual(pixel(22,32),[171,156,138]);
  assert.deepEqual(pixel(32,32),[115,120,80]);
  assert.deepEqual(pixel(5,32),[115,120,80]);
});

test('distant houses inherit the resolved storeys on the wall facing a mapped street',()=>{
  const house={id:'quay-house',sourceKey:'fixture',outer:rectangle(.44,.44,.49,.5).map(ll),holes:[],
    heightMeters:7,levels:6,roofHint:'flat',kind:'residential',use:'residential'};
  const line=[[1600,2165],[2200,2165]];
  const south=roadTile([{attributes:ground,lines:[line]}],[house]);
  const [sector]=buildSceneryPreview({tiles:[south],relief,revision:'fixture'});
  const walls=sector.layers.find(layer=>layer.kind==='buildings');
  const painted=Array.from(walls.facades.keys()).filter(i=>i%3===0&&walls.facades[i+2]>0);
  assert.equal(painted.length,4,'a single street-facing wall receives windows');
  const levels=facadeLevels({floors:house.levels},house.heightMeters,'residential');
  assert.equal(levels.rows,3);
  for(const i of painted){
    assert.equal(Math.floor(walls.facades[i]/BAY_SCALE),levels.rows);
    const first=(walls.facades[i+2]%STYLE_SCALE)/GROUND_SCALE*house.heightMeters/levels.rows;
    assert.ok(Math.abs(first-levels.first)<.001);
  }
  assert.ok(painted.some(i=>walls.facades[i+1]<ROW_ORIGIN),'foundations stay below the window grid');
  const restricted=roadTile([{attributes:{...ground,access:'restricted'},lines:[line]}],[house]);
  const [plain]=buildSceneryPreview({tiles:[restricted],relief,revision:'fixture'});
  assert.equal(plain.layers.find(layer=>layer.kind==='buildings').facades,undefined);
});

test('distant raised volumes retain both mapped elevations and a downward-facing soffit',()=>{
  const outer=rectangle(.44,.44,.49,.5).map(ll);
  const shell={id:'volume',sourceKey:'fixture',outer,holes:[],heightMeters:10,levels:null,roofHint:'flat',kind:'civic'};
  const make=building=>buildSceneryPreview({tiles:[roadTile([],[building])],relief,revision:'fixture'})[0]
    .layers.find(layer=>layer.kind==='buildings');
  const raised=make({...shell,minHeightMeters:3}), grounded=make(shell);
  const elevations=layer=>Array.from(layer.positions).filter((_,i)=>i%3===1);
  const top=Math.max(...elevations(grounded));
  assert.ok(Math.abs(Math.max(...elevations(raised))-top)<.0001);
  assert.ok(Math.abs(Math.min(...elevations(raised))-(top-7))<.0001);
  assert.equal(raised.elevatedBuildings,1);
  assert.ok(raised.normals.some((v,i)=>i%3===1&&v<-.99));
});

test('a surveyed street frontage keeps its apertures when its house transitions to scenery',()=>{
  const elevation=syntheticElevation('flat');
  const footprint={id:'row-house',sourceKey:'fixture',kind:'residential',typology:'terraced',
    heightMeters:6.4,levels:2,roofHint:'flat',entryEdge:0,
    outer:rectangle(.425,.425,.449,.443).map(ll),holes:[]};
  const neighbour={...footprint,id:'row-neighbour',outer:rectangle(.406,.425,.425,.443).map(ll)};
  const footprints=[footprint,neighbour];
  const address=cellId(19,x*8+3,y*8+3);
  const terrain=buildTerrainCell(address,new TerrainSampler(elevation),32);
  const building=buildBuildingPacket(terrain,footprints,elevation).buildings.find(b=>b.id===footprint.id);
  const plan=planHouseFacades(building);
  assert.equal(plan.walls[3].length,0);
  const tile={...roadTile([],footprints),facadeContext:{footprints}};
  const localRelief=buildReliefPreview(elevation,[{layer:'elevation',tile:`15/${Math.floor(x/2)}/${Math.floor(y/2)}`}]);
  const [sector]=buildSceneryPreview({tiles:[tile],relief:localRelief,source:elevation,revision:'shared-facades'});
  const layer=sector.layers.find(item=>item.kind==='buildings');
  const owner=[.437,.434];
  const panes=new Map();
  for(let i=0;i<layer.positions.length/3;i++){
    if(Math.hypot(layer.uvs[i*2]-owner[0],layer.uvs[i*2+1]-owner[1])>1e-5)continue;
    const color=Array.from(layer.colors.slice(i*3,i*3+3)).join(',');
    const row=panes.get(color)??[];
    row.push(layer.positions.slice(i*3,i*3+3));
    panes.set(color,row);
  }
  const apertureColor=(r,g,b)=>[r,g,b].map(c=>Math.round(255*(c/255<=.04045?c/3294.6:((c/255+.055)/1.055)**2.4))).join(',');
  for(const [kind,color] of [['window',apertureColor(0x56,0x63,0x67)],['entry',apertureColor(0x49,0x3d,0x32)]]){
    const points=panes.get(color);
    const openings=plan.walls.flatMap((entries,edge)=>entries.filter(o=>o.kind===kind).map(o=>({edge,...o})));
    assert.ok(openings.length>0&&points?.length===openings.length*4);
    for(const {edge,left,bottom} of openings){
      const a=building.outer[edge],b=building.outer[(edge+1)%building.outer.length];
      const size=Math.hypot(b[0]-a[0],b[2]-a[2]);
      const local=[a[0]+(b[0]-a[0])*left/size,building.baseY+bottom,a[2]+(b[2]-a[2])*left/size];
      const expected=ecefToThreeLocal(threeLocalToEcef(local,terrain.anchor),sector.anchor);
      assert.ok(points.some(p=>Math.hypot(p[0]-expected[0],p[1]-expected[1],p[2]-expected[2])<.10));
    }
  }
});

test('a surveyed gable and appentis keep their contours in both terrain frames',()=>{
  const [u,v]=ll([.42,.42]),[mx,mz]=metricAt([u,v]);
  const meters=([east,south])=>[u+east/mx,v+south/mz];
  const columns=25,rows=17;
  const heights=Uint8Array.from({length:columns*rows},(_,i)=>{
    const east=(i%columns)*.96+.12,south=Math.floor(i/columns)*.94+.23;
    if(south>=9&&east>=9)return 0;
    return Math.round(10*(south<9 ? 4.2+2.6*(1-Math.abs(south-4.5)/4.5) : 2.64+.57*(16-south)/7));
  });
  const building={id:'measured-appentis',sourceKey:'fixture',kind:'residential',typology:'house',heightMeters:3.4,levels:1,
    outer:[[0,0],[24,0],[24,9],[9,9],[9,16],[0,16]].map(meters),holes:[],
    surveyedRoofHeights:{bounds:[...meters([.12,.23]),...meters([.12+24*.96,.23+16*.94])],columns,rows,heights}};
  const elevation=syntheticElevation('flat');
  const terrain=buildTerrainCell(cellId(19,x*8+3,y*8+3),new TerrainSampler(elevation),32);
  const [near]=buildBuildingPacket(terrain,[building],elevation).buildings;
  assert.ok(near.roofWings.wings.some(wing=>wing.style==='shed'));
  const localRelief=buildReliefPreview(elevation,[{layer:'elevation',tile:`15/${Math.floor(x/2)}/${Math.floor(y/2)}`}]);
  const [sector]=buildSceneryPreview({tiles:[roadTile([],[building])],source:elevation,relief:localRelief,revision:'shared-roof'});
  const {positions,normals}=sector.layers.find(layer=>layer.kind==='buildings');
  const distantRoof=Array.from({length:positions.length/3},(_,i)=>i)
    .filter(i=>normals[i*3+1]>.22).map(i=>positions.slice(i*3,i*3+3));
  for(const {surface} of buildingRoofFaces(near,near.baseY+near.height)){
    const roofCorners=surface.flat().map(p=>ecefToThreeLocal(threeLocalToEcef(p,terrain.anchor),sector.anchor));
    assert.ok(roofCorners.every(([x,y,z])=>distantRoof.some(point=>Math.hypot(x-point[0],y-point[1],z-point[2])<.10)));
  }
});

test('a skyline tower retains its rows on every open side without increasing the vertex stride',()=>{
  const tower={id:'tower',sourceKey:'fixture',outer:rectangle(.44,.44,.49,.5).map(ll),holes:[],
    heightMeters:420,levels:120,kind:'commercial',typology:'office'};
  const [sector]=buildSceneryPreview({tiles:[roadTile([],[tower])],relief,revision:'fixture'});
  const layer=sector.layers.find(item=>item.kind==='buildings');
  const walls=Array.from(layer.facades.keys()).filter(i=>i%3===0&&layer.facades[i+2]>0);
  assert.equal(walls.length,16);
  assert.equal(layer.facades.byteLength,layer.positions.length/3*6);
  assert.ok(walls.every(i=>Math.floor(layer.facades[i]/BAY_SCALE)===120));
  assert.ok(walls.some(i=>(layer.facades[i+1]-ROW_ORIGIN)/ROW_SCALE===120));
  const full=sceneryWindowGrid(102,-13,4,{rows:480,first:2.4},1024).flat();
  assert.deepEqual(Array.from(Uint16Array.from(full)),full);
});

test('spawn skyline reuses full-sector building ownership and never projects approximate roads',()=>{
  const args={tiles:[tile],source,relief,revision:'initial',profile:{footprints:[water]},
    position:unprojectMercator({u:(x+.45)/scale,v:(y+.45)/scale})};
  const [early]=buildSkyline(args),[complete]=buildSceneryPreview(args);
  assert.equal(early.skyline,true);
  assert.notEqual(early.revision,complete.revision);
  assert.deepEqual(early.id,complete.id);
  assert.deepEqual(early.anchor,complete.anchor);
  assert.deepEqual(early.layers,[complete.layers.find(layer=>layer.kind==='buildings')]);
  assert.deepEqual(buildSkyline({...args,relief:[]}),[]);
  assert.deepEqual(buildSkyline({...args,position:unprojectMercator({u:(x+3)/scale,v:y/scale})}),[]);
});

test('overlapping ground parts supersede generic shells but retain podiums, courtyards and entrances',()=>{
  const frame={metric:[100,100],toUV:(u,v)=>[u,v]};
  const shell={id:'shell',heightMeters:24,outer:rectangle(.1,.1,.9,.9),holes:[],use:'unknown',typology:'unknown'};
  const a={...shell,id:'a',heightMeters:40,parentFeatureId:'block',outer:rectangle(.1,.1,.5,.9)};
  const b={...a,id:'b',outer:rectangle(.5,.1,.9,.9)};
  assert.deepEqual(sceneryVolumes([shell,a,b],frame),[a,b]);
  assert.deepEqual(sceneryVolumes([b,shell,a],frame),[b,a]);
  for(const rows of [[shell,a],[shell,a,{...b,holes:[rectangle(.65,.2,.86,.54)]}],
    [shell,a,{...b,minHeightMeters:4}],[shell,a,{...b,heightMeters:12}],
    [{...shell,mappedEntrances:[{}]},a,b],[{...shell,levels:4},a,b]]){
    assert.deepEqual(sceneryVolumes(rows,frame),rows);
  }
});

test('interactive volumes reject only a fully covered low anonymous envelope before planning doors',()=>{
  const shell={id:'shell',heightMeters:3.1,outer:rectangle(.3,.4,.45,.52).map(ll),holes:[],use:'unknown',typology:'unknown'};
  const a={...shell,id:'a',heightMeters:25,outer:rectangle(.3,.4,.35,.52).map(ll)};
  const b={...shell,id:'b',heightMeters:28,outer:rectangle(.35,.4,.45,.52).map(ll)};
  const frame={metric:[400,400],toUV:(u,v)=>[u*scale-x,v*scale-y]};
  const tile=rows=>playableVolumes(roadTile([],rows));
  for(const rows of [[shell,a,b],[b,shell,a],[a,b,{...shell,heightMeters:null}]]){
    assert.deepEqual(tile(rows),rows.filter(r=>r.id!=='shell'));
    assert.deepEqual(sceneryVolumes(rows,frame),tile(rows));
  }
  for(const patch of [{mappedEntrances:[{}]},{entryEdge:1},{levels:1},{heightMeters:8},{roofSurveyed:true},
    {holes:[rectangle(.31,.41,.32,.42).map(ll)]},{groundFloorUse:'retail'},{venue:'school'},{roofHint:'gable'}]){
    const rows=[{...shell,...patch},a,b];
    assert.equal(tile(rows),rows);
  }
  for(const patch of [{minHeightMeters:4},{heightMeters:1.9},{holes:[rectangle(.38,.41,.42,.49).map(ll)]},
    {outer:rectangle(.34,.4,.44,.52).map(ll)}]){
    const rows=[shell,a,{...b,...patch}];
    assert.equal(tile(rows),rows);
  }
});
