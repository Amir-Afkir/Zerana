import test from 'node:test';
import assert from 'node:assert/strict';
import { MercatorCellScheme } from '../dist/geo/mercator-cell-scheme.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { syntheticBuildingFootprints } from '../dist/generation/buildings/synthetic.js';
import { buildBuildingPacket } from '../dist/generation/buildings/generator.js';
import { threeLocalToEcef } from '../dist/geo/three-frame.js';
import { ecefToGeodetic } from '../dist/geo/ecef.js';
import { projectMercator } from '../dist/geo/mercator.js';
import { parcelFenceSolids, parcelFenceArrival } from '../dist/physics/parcel-fence.js';
import { BUILDING_VERSION } from '../dist/generation/buildings/model.js';
import { buildBuildingWallIndex } from '../dist/physics/building-walls.js';
import { TerrainPhysics } from '../dist/physics/terrain-physics.js';
import { canonicalizeEnvironmentTile, clipEnvironmentCell } from '../dist/generation/environment/kernel.js';
import { LAND_COVER_TEXEL, LAND_SURFACE_IDS } from '../dist/generation/environment/land-cover.js';
import { normalizeMapboxEnvironment } from '../dist/providers/vectors/mapbox-environment.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { fraction } from '../dist/generation/roads/exact.js';
import { metricAt } from '../dist/generation/roads/footprint.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';
import { districtStreetDressing, groundPlantPlots, realStreetDressing, validateStreetDressingPacket } from '../dist/generation/dressing/street-greenery.js';
import { position } from './helpers.mjs';

test('low plants follow the vegetation mask and keep paving, footprints and entrances clear', () => {
  const id=new MercatorCellScheme().getCellAt(position([1.949,47.932,0]),19);
  const terrain=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),8);
  const cover={cellKey:`web-mercator/${id.level}/${id.x}/${id.y}`,size:64,materialIds:new Uint8Array(64*64)};
  for (let i=0;i<cover.materialIds.length;i++) cover.materialIds[i]=i%64<32 ? LAND_SURFACE_IDS.GRASS : LAND_SURFACE_IDS.PAVERS;
  const plants=groundPlantPlots(terrain,cover,null,[],()=>true);
  assert.ok(plants.length>=6000 && plants.length<16384);
  assert.deepEqual(plants,groundPlantPlots(terrain,cover,null,[],()=>true));
  const [x,y,z]=plants;
  const rectangle=(cx,cz)=>[[cx-2,y,cz-2],[cx+2,y,cz-2],[cx+2,y,cz+2],[cx-2,y,cz+2]];
  const second=380;
  const sx=plants[second], sz=plants[second+2];
  const paving={positions:Float32Array.from(rectangle(sx,sz).flat()),indices:new Uint16Array([0,1,2,0,2,3])};
  const buildings={buildings:[{outer:rectangle(x,z),holes:[]}]};
  const placed=groundPlantPlots(terrain,cover,buildings,[paving],p=>p[2]<z+30);
  assert.ok(placed.length>0&&placed.length<plants.length);
  for (let i=0;i<placed.length;i+=4) {
    assert.ok(placed[i]<.002 && placed[i+2]<z+30);
    assert.ok(Math.abs(placed[i]-x)>1.99 || Math.abs(placed[i+2]-z)>1.99);
    assert.ok(Math.abs(placed[i]-sx)>1.99 || Math.abs(placed[i+2]-sz)>1.99);
  }
});

test('samples select their exact cover texel on both sides of the lattice resolution',()=>{
  const sampler=new TerrainSampler(syntheticElevation('district'));
  const scheme=new MercatorCellScheme();
  for(const level of [19,20,21,24]){
    const id=scheme.getCellAt(position([1.949,47.932,0]),level);
    const terrain=buildTerrainCell(id,sampler,8);
    const size=64,materialIds=new Uint8Array(size**2).fill(LAND_SURFACE_IDS.GRASS);
    const cover={cellKey:`web-mercator/${id.level}/${id.x}/${id.y}`,size,materialIds};
    const base=groundPlantPlots(terrain,null,null,[],()=>true);
    assert.deepEqual(groundPlantPlots(terrain,cover,null,[],()=>true),base);
    for(let i=0;i<materialIds.length;i++)if(i%size>=size/2)materialIds[i]=LAND_SURFACE_IDS.PAVERS;
    const expected=[];
    for(let i=0;i<base.length;i+=4)if(base[i]<0)expected.push(...base.subarray(i,i+4));
    assert.ok(expected.length&&expected.length<base.length);
    assert.deepEqual(groundPlantPlots(terrain,cover,null,[],()=>true),new Float32Array(expected));
  }
});

test('bank plants form stands on damp ground and keep water and paths clear',()=>{
  const id=new MercatorCellScheme().getCellAt(position([1.9885,47.89875,0]),19);
  const terrain=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),8);
  const {min,max}=terrain.bounds;
  const materials=LAND_SURFACE_IDS;
  const cover={cellKey:`web-mercator/${id.level}/${id.x}/${id.y}`,size:64,materialIds:new Uint8Array(64**2),rgba:new Uint8Array(64**2*4)};
  for(let i=0;i<cover.materialIds.length;i++){
    const col=i%64;
    const material=col<16?materials.WATER:col===16||col===31?materials.UNKNOWN:
      col===30?materials.PAVERS:col>=48?materials.WETLAND:materials.GRASS;
    cover.materialIds[i]=material;
    cover.rgba[i*4+3]=col>=16&&col<=31?material|(3<<LAND_COVER_TEXEL.moistureShift):LAND_COVER_TEXEL.opaque;
  }
  const band=(left,right)=>({positions:new Float32Array([left,0,min[2],right,0,min[2],right,0,max[2],left,0,max[2]]),
    indices:new Uint16Array([0,1,2,0,2,3])});
  const laneWest=min[0]+(max[0]-min[0])*.34,laneEast=laneWest+2.6;
  const waterEdge=min[0]+(max[0]-min[0])*.263;
  const blocked=[band(laneWest,laneEast),band(min[0],waterEdge)];
  const plots=groundPlantPlots(terrain,cover,null,blocked,()=>true);
  assert.deepEqual(plots,groundPlantPlots(terrain,cover,null,blocked,()=>true));
  let damp=0,marsh=0,short=0;
  for(let i=0;i<plots.length;i+=4){
    const root=Array.from(plots.subarray(i,i+3)),type=Math.floor(plots[i+3]);
    const geodetic=ecefToGeodetic(threeLocalToEcef(root,terrain.anchor));
    const {u}=projectMercator(geodetic.longitudeRad,geodetic.latitudeRad);
    const col=Math.floor((u*2**id.level-id.x)*64);
    assert.ok(col>=16&&col!==30&&col!==31);
    const margin=type===3?.34:.17;
    assert.ok(root[0]>=waterEdge+margin-.001);
    assert.ok(root[0]<=laneWest-margin+.001||root[0]>=laneEast+margin-.001);
    if(type===3){
      assert.ok(col<30||col>=48);
      if(col>=48)marsh++;else damp++;
    }else if(col>=32&&col<48)short++;
  }
  assert.ok(damp>100&&marsh>400&&short>400);
  // The new silhouettes replace plants in their existing streaming batch.
  assert.ok(plots.length/4<4800);
});

test('natural wooded banks add broadleaf herbs on the damp fringe without planting in the channel',()=>{
  const id=new MercatorCellScheme().getCellAt(position([1.9925,47.90535,0]),19);
  const original=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),8);
  const terrain={...original,shoreMaterial:'earth'};
  const cover={cellKey:`web-mercator/${id.level}/${id.x}/${id.y}`,size:64,materialIds:new Uint8Array(64**2),rgba:new Uint8Array(64**2*4)};
  for(let i=0;i<cover.materialIds.length;i++){
    const col=i%64;
    const material=col<24?LAND_SURFACE_IDS.WATER:col===32?LAND_SURFACE_IDS.GRAVEL:LAND_SURFACE_IDS.WOOD;
    cover.materialIds[i]=material;
    cover.rgba[i*4+3]=col>=24&&col<=32?material|(3<<LAND_COVER_TEXEL.moistureShift):LAND_COVER_TEXEL.opaque;
  }
  const before=groundPlantPlots(original,cover,null,[],()=>true);
  const after=groundPlantPlots(terrain,cover,null,[],()=>true);
  const column=root=>{
    const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(root,terrain.anchor));
    return Math.floor((projectMercator(longitudeRad,latitudeRad).u*2**id.level-id.x)*64);
  };
  const dryRoots=plots=>Array.from({length:plots.length/4},(_,i)=>Array.from(plots.subarray(i*4,i*4+4)))
    .filter(([x,y,z])=>column([x,y,z])>32);
  let herbs=0;
  for(let i=0;i<after.length;i+=4){
    const root=Array.from(after.subarray(i,i+3)),type=Math.floor(after[i+3]);
    const col=column(root);
    assert.ok(col>=24&&col!==32);
    if(type<3)continue;
    assert.ok(col<32);
    if(type===4)herbs++;
  }
  assert.ok(herbs>100);
  assert.deepEqual(dryRoots(after),dryRoots(before));
});

test('district trees and lamps keep stable ownership and respect known obstacles', () => {
  const scheme = new MercatorCellScheme();
  const center = scheme.getCellAt(position([2.35, 48.86, 0]), 19);
  const sampler = new TerrainSampler(syntheticElevation('district'));
  const terrains = [center, ...scheme.getNeighbors(center)].map(id => buildTerrainCell(id, sampler, 16));
  const empty = terrain => ({ terrainSourceId: terrain.sourceId, buildings: [] });
  const groups = terrains.map(terrain => districtStreetDressing(terrain, empty(terrain)));
  const ids = groups.flatMap(({ trees, lamps }) => [...trees, ...lamps].map(detail => detail.id));
  assert.ok(ids.length >= 5);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(groups.some(group => group.lamps.length > 0));

  const index = groups.findIndex(group => group.trees.length >= 2 && group.lamps.length);
  assert.notEqual(index, -1);
  const terrain = terrains[index];
  const { trees: [first, second], lamps: [lamp] } = groups[index];
  assert.deepEqual(districtStreetDressing(terrain, empty(terrain)), groups[index]);

  const [x, y, z] = first.position;
  const building = { outer: [[x - 1, y, z - 1], [x + 1, y, z - 1], [x + 1, y, z + 1], [x - 1, y, z + 1]] };
  const surfaces = [second, lamp].map(({ position: [sx, sy, sz] }) => ({
    positions: new Float32Array([sx - 1, sy, sz - 1, sx + 1, sy, sz - 1, sx, sy, sz + 1]),
    indices: new Uint16Array([0, 1, 2]),
  }));
  const permitted = districtStreetDressing(terrain, { ...empty(terrain), buildings: [building] }, surfaces);
  assert.ok(!permitted.trees.some(tree => [first.id, second.id].includes(tree.id)));
  assert.ok(!permitted.lamps.some(item => item.id === lamp.id));
});

const sampler = new TerrainSampler(syntheticElevation('flat'));

test('district trees grow in back yards and vacant parcels with stable ownership', () => {
  const scheme=new MercatorCellScheme();
  const center=scheme.getCellAt(position([1.949214,47.932406,0]),19);
  const district=new TerrainSampler(syntheticElevation('district'));
  const trees=[],ferns=[];
  for(const id of [center,...scheme.getNeighbors(center)]) {
    const terrain=buildTerrainCell(id,district,32);
    const buildings=buildBuildingPacket(terrain,syntheticBuildingFootprints(id));
    const dressing=districtStreetDressing(terrain,buildings);
    assert.deepEqual(dressing,districtStreetDressing(terrain,buildings));
    for (const plant of [...dressing.trees,...dressing.ferns]) {
      const [x,,z]=plant.position;
      assert.ok(x>=terrain.bounds.min[0]&&x<=terrain.bounds.max[0]);
      assert.ok(z>=terrain.bounds.min[2]&&z<=terrain.bounds.max[2]);
    }
    trees.push(...dressing.trees);
    ferns.push(...dressing.ferns);
  }
  assert.equal(new Set(trees.map(tree=>tree.id)).size,trees.length);
  assert.equal(new Set(ferns.map(fern=>fern.id)).size,ferns.length);
  assert.ok(trees.some(tree=>tree.id.endsWith('/garden-tree')));
  assert.ok(trees.some(tree=>tree.id.startsWith('district-grove-v1/')&&tree.heightMeters>12));
  assert.ok(ferns.length>20);
});
const fixtureTile = { providerId: 'fixture', version: '1', digest: '0'.repeat(64), z: 18, x: 131072, y: 131072 };
const square = (x, y, span) => [[x, y], [x + span, y], [x + span, y + span], [x, y + span]];
const environmentLayer = (name, sourceClass, ring) => ({
  name, extent: 4096, state: 'present', features: [{
    sourceIndex: 0, attributes: normalizeMapboxEnvironment(name, { class: sourceClass }),
    geometry: 'polygon', paths: [ring],
  }],
});

test('real trees use observed cover, exclude water, and leave room for buildings and roads', () => {
  const terrain = buildTerrainCell(cellId(18, fixtureTile.x, fixtureTile.y), sampler, 16);
  const water = environmentLayer('water', '', square(2048, 0, 4096));
  const wood = environmentLayer('landuse', 'wood', square(0, 0, 4096));
  const environment = clipEnvironmentCell([canonicalizeEnvironmentTile({ ...fixtureTile, layers: [water, wood] })], terrain.id);
  const dressing = realStreetDressing(terrain, null, { environment });
  const canopy = dressing.trees.filter(tree => tree.variant === 'woodland');
  assert.ok(canopy.length >= 12);
  assert.ok(dressing.trees.every(tree => tree.origin === 'inferred' &&
    ['woodland','scrub'].includes(tree.variant) && tree.position[0] < 0));
  assert.deepEqual(realStreetDressing(terrain, null, { environment }), dressing);

  const [first, second] = canopy;
  const [x, y, z] = first.position;
  const outer = [[x - 1, y, z - 1], [x + 1, y, z - 1], [x + 1, y, z + 1], [x - 1, y, z + 1]];
  const [sx, sy, sz] = second.position;
  const road = {
    positions: new Float32Array([sx - 1, sy, sz - 1, sx + 1, sy, sz - 1, sx, sy, sz + 1]),
    indices: new Uint16Array([0, 1, 2]),
  };
  const cleaned = realStreetDressing(terrain, { terrainSourceId: terrain.sourceId, buildings: [{ outer, holes: [] }] },
    { environment, exclusions: [road] });
  assert.ok(!cleaned.trees.some(tree => [first.id, second.id].includes(tree.id)));
  assert.throws(() => validateStreetDressingPacket({ ...dressing, cellKey: 'wrong' }, terrain), /DRESSING_PACKET_CONTRACT/);
});

test('real furniture and observed tree rows preserve a single owner across the cell seam', () => {
  const n = 2 ** 19;
  const west = buildTerrainCell(cellId(19, n / 2, n / 2), sampler, 16);
  const east = buildTerrainCell(cellId(19, n / 2 + 1, n / 2), sampler, 16);
  const seam = (west.id.x + 1) / n;
  const north = west.id.y / n;
  const features = [
    { id: 'mapped-tree', kind: 'tree', heightMeters: 13, radiusMeters: 2, coordinates: [[seam, north + .15 / n]] },
    { id: 'mapped-lamp', kind: 'lamp', coordinates: [[seam - .16 / n, north + .49 / n]] },
    { id: 'mapped-bench', kind: 'bench', coordinates: [[seam + .24 / n, north + .76 / n]] },
    { id: 'hedge', kind: 'hedge', coordinates: [[seam - .37 / n, north + .25 / n], [seam + .41 / n, north + .25 / n]] },
    { id: 'row', kind: 'tree_row', coordinates: [[seam - .52 / n, north + .65 / n], [seam + .52 / n, north + .65 / n]] },
  ];
  const left = realStreetDressing(west, null, { features });
  const right = realStreetDressing(east, null, { features });
  assert.ok(left.furnishings.some(item => item.kind === 'hedge') && right.furnishings.some(item => item.kind === 'hedge'));
  assert.ok(left.trees.some(item => item.id.startsWith('mapped/tree_row/')) && right.trees.some(item => item.id.startsWith('mapped/tree_row/')));
  assert.equal(left.trees.find(item => item.id === 'mapped/tree/mapped-tree'), undefined);
  assert.equal(right.trees.find(item => item.id === 'mapped/tree/mapped-tree').heightMeters, 13);
  assert.equal(right.furnishings.filter(item => item.kind === 'bench').length, 1);
  assert.equal(left.lamps.length, 1);
  const ids = [left, right].flatMap(p => [...p.trees, ...p.lamps, ...p.furnishings].map(item => item.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(realStreetDressing(east, null, { features: features.toReversed() }), right);
});

test('surveyed crowns supplement mapped trees and replace estimated forest cover', () => {
  const terrain=buildTerrainCell(cellId(18,fixtureTile.x,fixtureTile.y),sampler,16);
  const wood=environmentLayer('landuse','wood',square(0,0,4096));
  const environment=clipEnvironmentCell([canonicalizeEnvironmentTile({...fixtureTile,layers:[wood]})],terrain.id);
  const point=(x,y)=>[(terrain.id.x+x)/2**terrain.id.level,(terrain.id.y+y)/2**terrain.id.level];
  const mapped={id:'mapped',kind:'tree',coordinates:[point(.25,.25)],heightMeters:9,radiusMeters:2};
  const survey={id:'survey',kind:'tree',coordinates:[point(.75,.75)],heightMeters:12,radiusMeters:3,surveyed:true,variant:'conifer'};
  const duplicate={...survey,id:'duplicate',coordinates:mapped.coordinates};
  const {trees}=realStreetDressing(terrain,null,{features:[survey,duplicate,mapped],environment,vegetationObserved:()=>true});
  assert.deepEqual(trees.map(tree=>[tree.id,tree.variant,tree.heightMeters]),[
    ['mapped/tree/mapped','street',9],['mapped/tree/survey','conifer',12],
  ]);
});

test('estimated hedges preserve mapped ones and leave paved openings free',()=>{
  const terrain=buildTerrainCell(cellId(18,fixtureTile.x,fixtureTile.y),sampler,16);
  const point=(x,y)=>[(terrain.id.x+x)/2**terrain.id.level,(terrain.id.y+y)/2**terrain.id.level];
  const mapped={id:'known',kind:'hedge',coordinates:[point(.18,.22),point(.44,.22)]};
  const estimate=(id,y)=>({id,kind:'hedge',coordinates:[point(.18,y),point(.44,y)],surveyed:true});
  const landCover={cellKey:`web-mercator/${terrain.id.level}/${terrain.id.x}/${terrain.id.y}`,size:64,
    materialIds:Uint8Array.from({length:64**2},(_,index)=>index<64*24?LAND_SURFACE_IDS.HARDSCAPE:0)};
  const {furnishings}=realStreetDressing(terrain,null,{features:[estimate('copy',.22),estimate('dry',.42),
    estimate('paved',.8),mapped],landCover});
  assert.ok(furnishings.some(item=>item.id.startsWith('mapped/hedge/known/')&&item.origin==='mapped'));
  assert.ok(furnishings.some(item=>item.id.startsWith('mapped/hedge/dry/')&&item.origin==='inferred'));
  assert.ok(!furnishings.some(item=>item.id.startsWith('mapped/hedge/paved/')||item.id.startsWith('mapped/hedge/copy/')));
});

test('football goals face each other on the shared pitch baseline across cells', () => {
  const land=environmentLayer('landuse','pitch', [[535,880],[3550,880],[3550,2790],[535,2790]]);
  land.features[0].attributes=normalizeMapboxEnvironment('landuse',{class:'pitch',sport:'soccer',surface:'grass'});
  const tile=canonicalizeEnvironmentTile({...fixtureTile,layers:[land]});
  const cells=[0,1].map(dx=>buildTerrainCell(cellId(19,fixtureTile.x*2+dx,fixtureTile.y*2),sampler,16));
  const goals=cells.flatMap(terrain=>{
    const environment=clipEnvironmentCell([tile],terrain.id);
    const packet=realStreetDressing(terrain,null,{environment});
    validateStreetDressingPacket(packet,terrain);
    return packet.furnishings.filter(item=>item.kind==='soccer_goal').map(item=>({
      ...item,ecef:threeLocalToEcef(item.position,terrain.anchor),
    }));
  });
  assert.equal(goals.length,2);
  const [left,right]=goals;
  assert.notEqual(left.id,right.id);
  assert.ok(goals.every(goal=>goal.widthMeters===7.32 && goal.heightMeters===2.44));
  assert.ok(Math.cos(left.bearingRad-right.bearingRad)<-.999);
  const distance=Math.hypot(left.ecef.xMeters-right.ecef.xMeters,left.ecef.yMeters-right.ecef.yMeters,
    left.ecef.zMeters-right.ecef.zMeters);
  assert.ok(Math.abs(distance-.45*(left.lengthMeters+right.lengthMeters)-105)<.005);
});

test('garden planting stays near low houses on residential ground', () => {
  const terrain = buildTerrainCell(cellId(18, fixtureTile.x, fixtureTile.y), sampler, 16);
  const district = environmentLayer('landuse', 'residential', square(0, 0, 4096));
  const terrainEnvironment = layers => clipEnvironmentCell([canonicalizeEnvironmentTile({ ...fixtureTile, layers })], terrain.id);
  const environment = terrainEnvironment([district]);
  const footprint = [[-16,0,-56],[16,0,-56],[16,0,56],[-16,0,56]];
  const packet = kind => ({ terrainSourceId: terrain.sourceId,
    buildings: [{ kind, floors: 1, outer: footprint, holes: [] }] });
  const generated = realStreetDressing(terrain, packet('residential'), { environment }).trees;
  assert.ok(generated.length > 0);
  for (const { position: [x,,z], origin } of generated) {
    assert.equal(origin, 'inferred');
    const distance = Math.hypot(Math.max(0,Math.abs(x)-16), Math.max(0,Math.abs(z)-56));
    assert.ok(distance > 0 && distance <= 12);
  }
  assert.equal(realStreetDressing(terrain, packet('industrial'), { environment }).trees.length, 0);
  const paved = terrainEnvironment([district, environmentLayer('landuse_overlay', 'parking', square(0, 0, 4096))]);
  assert.equal(realStreetDressing(terrain, packet('residential'), { environment: paved }).trees.length, 0);

  const toMap=point=>{
    const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(point,terrain.anchor));
    const {u,v}=projectMercator(longitudeRad,latitudeRad);
    return [u,v];
  };
  const lot=(west,east)=>[[[west,0,-66],[east,0,-66],[east,0,66],[west,0,66]].map(toMap)];
  const parcels=[lot(-32,20),lot(20,34)];
  assert.ok(generated.some(tree=>tree.position[0]>20),'the unwatched layout uses nearby ground');
  const separated=realStreetDressing(terrain,packet('residential'),{environment,parcels});
  assert.ok(separated.trees.length>0);
  assert.ok(separated.trees.every(tree=>tree.position[0]<20),'the house does not plant in its neighbour’s lot');
  const fences=separated.furnishings.filter(item=>item.parcelBoundary);
  assert.ok(fences.length>0&&fences.every(item=>item.origin==='inferred'&&Math.abs(item.position[0]-20)<.04));
  assert.ok(!realStreetDressing(terrain,packet('residential'),{environment,parcels:[parcels[0]]})
    .furnishings.some(item=>item.parcelBoundary),'an isolated lot gets no perimeter fence');
  const {position:[x,y,z]}=fences[Math.floor(fences.length/2)];
  const road={positions:new Float32Array([x-6,y,z-2,x+6,y,z-2,x+6,y,z+2,x-6,y,z+2]),indices:new Uint16Array([0,2,1,0,3,2])};
  const gaps=realStreetDressing(terrain,packet('residential'),{environment,parcels,exclusions:[road]});
  assert.ok(gaps.furnishings.some(item=>item.parcelBoundary));
  assert.ok(gaps.furnishings.every(item=>!item.parcelBoundary||Math.abs(item.position[2]-z)>2.1));
  assert.equal(parcelFenceSolids(fences).length,fences.length*8*3);
  assert.ok(parcelFenceArrival(fences,[x,y,z]).every(([arrival])=>Math.abs(arrival-x)>.55));
  const walls=buildBuildingWallIndex(terrain,{schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings:[]},
    undefined,undefined,undefined,[],undefined,parcelFenceSolids(gaps.furnishings));
  const physics=new TerrainPhysics([terrain],terrain.anchor);
  assert.ok(physics.setBuildingWalls(terrain,walls));
  const across=(x,y,z)=>physics.move({foot:[x-1,y+.02,z],up:[0,1,0],height:1.75,radius:.28},[2,0,0]).position[0];
  assert.ok(across(x,y,z)>x+.95,'the opening is traversable');
  const {position:[fx,fy,fz]}=gaps.furnishings.find(item=>item.parcelBoundary);
  assert.ok(across(fx,fy,fz)<fx-.25,'the fence stops the player');
  physics.dispose();
  validateStreetDressingPacket(separated,terrain);
});

test('cadastral enclosures cover the back garden while leaving a paved driveway through the frontage',()=>{
  const terrain=buildTerrainCell(cellId(18,fixtureTile.x,fixtureTile.y),sampler,16);
  const toMap=point=>{
    const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(point,terrain.anchor));
    const {u,v}=projectMercator(longitudeRad,latitudeRad);
    return [u,v];
  };
  const ring=(x0,z0,x1,z1)=>[[x0,0,z0],[x1,0,z0],[x1,0,z1],[x0,0,z1]];
  const lot=[ring(-14,-8,14,16).map(toMap)];
  const roadParcel=[ring(-23,-17,23,-8).map(toMap)];
  const house={kind:'residential',typology:'house',floors:2,outer:ring(-11,-1,-5,9),holes:[],entryEdge:3};
  const buildings={terrainSourceId:terrain.sourceId,buildings:[house]};
  const asRoadPoint=point=>{
    const [u,v]=toMap(point),scale=2**48;
    return {u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
  };
  const a=asRoadPoint([-25,0,-12]),b=asRoadPoint([25,0,-12]);
  const roadGraph={nodes:[],edges:[{a,b,key:'public-street',
    attributes:{category:'STREET',sourceClass:'street',sourceType:'residential',structure:'ground',layer:0,access:'unknown'}}]};
  const [left,north]=toMap([4,0,-9]),[right,south]=toMap([8,0,3]);
  const observedSurfaceAt=(u,v)=>u>=left&&u<=right&&v>=north&&v<=south ? LAND_SURFACE_IDS.ASPHALT : LAND_SURFACE_IDS.GRASS;
  const packet=realStreetDressing(terrain,buildings,{parcels:[lot,roadParcel],roadGraph,observedSurfaceAt});
  validateStreetDressingPacket(packet,terrain);
  const fences=packet.furnishings.filter(item=>item.parcelBoundary);
  const fronts=fences.filter(item=>item.kind==='garden_fence');
  assert.ok(fronts.some(item=>item.position[0]<0)&&fronts.some(item=>item.position[0]>9));
  assert.ok(fronts.every(item=>item.position[0]+item.lengthMeters*.5<4.05||item.position[0]-item.lengthMeters*.5>7.95));
  assert.ok(fences.some(item=>item.position[2]>15.8),'the rear parcel edge is enclosed');
  assert.ok(fences.every(item=>item.position[2]>-8),'the separate public lot remains open');
});

test('a panel straddling a cell seam keeps its owner without sampling the next terrain packet',()=>{
  const id=cellId(18,fixtureTile.x,fixtureTile.y),n=2**id.level;
  const cells=[id,cellId(id.level,id.x+1,id.y)].map(id=>buildTerrainCell(id,sampler,16));
  const east=(id.x+1)/n,center=(id.y+.5)/n;
  const [mx,mz]=metricAt([east,center]);
  const point=(x,z)=>[east+x/mx,center+z/mz];
  const lots=[
    [[point(-8,-10),point(9,-10),point(9,0),point(-8,0)]],
    [[point(-8,0),point(9,0),point(9,13),point(-8,13)]],
  ];
  const district=environmentLayer('landuse','residential',square(-1024,-1024,5120));
  const panels=cells.flatMap(terrain=>{
    const tile=canonicalizeEnvironmentTile({...fixtureTile,x:terrain.id.x,layers:[district]});
    const environment=clipEnvironmentCell([tile],terrain.id);
    const packet=realStreetDressing(terrain,null,{environment,parcels:lots});
    validateStreetDressingPacket(packet,terrain);
    return packet.furnishings.filter(item=>item.parcelBoundary);
  });
  assert.equal(panels.length,Math.ceil(17/2.1));
  assert.equal(new Set(panels.map(item=>item.id)).size,panels.length);
});

test('mapped and inferred fence panels keep the full span clear of a shop owned by the next cell',()=>{
  const id=cellId(18,fixtureTile.x,fixtureTile.y),n=2**id.level;
  const terrain=buildTerrainCell(id,sampler,16), east=(id.x+1)/n,center=(id.y+.5)/n;
  const [mx,mz]=metricAt([east,center]);
  const point=(x,z)=>[east+x/mx,center+z/mz];
  const area=(w,t,e,b)=>[[point(w,t),point(e,t),point(e,b),point(w,b)]];
  const lots=[area(-9,-7,8,0),area(-9,0,8,10)];
  const [outer]=area(-.78,-2,7,3);
  const shop={id:'shop-in-neighbour-cell',outer,holes:[]};
  const district=environmentLayer('landuse','residential',square(-1024,-1024,5120));
  const environment=clipEnvironmentCell([canonicalizeEnvironmentTile({...fixtureTile,layers:[district]})],id);
  const mapped={id:'mapped-divider',kind:'wood_fence',coordinates:[point(-9,0),point(8,0)],parcelBoundary:true};
  for(const options of [{environment,parcels:lots},{features:[mapped]}]){
    const baseline=realStreetDressing(terrain,null,options).furnishings;
    const filtered=realStreetDressing(terrain,null,{...options,fenceNeighbours:[shop]}).furnishings;
    assert.ok(filtered.length>0&&filtered.length<baseline.length);
    for(const panel of filtered){
      const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(panel.position,terrain.anchor));
      const {u}=projectMercator(longitudeRad,latitudeRad);
      assert.ok((u-east)*mx+panel.lengthMeters*.5<-.77);
    }
  }
});

test('a surveyed parcel fence supplies collision panels along the observed line',()=>{
  const terrain=buildTerrainCell(cellId(18,fixtureTile.x,fixtureTile.y),sampler,16);
  const n=2**terrain.id.level;
  const point=(x,y)=>[(terrain.id.x+x)/n,(terrain.id.y+y)/n];
  const feature={id:'observed-divider',kind:'wood_fence',coordinates:[point(.48,.45),point(.57,.45)],
    heightMeters:1.1,radiusMeters:.07,parcelBoundary:true};
  const packet=realStreetDressing(terrain,null,{features:[feature]});
  validateStreetDressingPacket(packet,terrain);
  const panels=packet.furnishings.filter(item=>item.parcelBoundary);
  assert.ok(panels.length>1&&panels.every(item=>item.origin==='mapped'));
  assert.equal(parcelFenceSolids(panels).length,panels.length*8*3);

  const water=environmentLayer('water','',square(0,0,4096));
  const land=environmentLayer('landuse','residential',square(0,0,4096));
  const garden=()=>clipEnvironmentCell([canonicalizeEnvironmentTile({...fixtureTile,layers:[land,water]})],terrain.id);
  const onSite=()=>realStreetDressing(terrain,null,{features:[feature],environment:garden()})
    .furnishings.filter(item=>item.parcelBoundary);
  assert.equal(onSite().length,0,'water overrides residential ground');
  water.features[0].paths.push(square(1500,1500,1100).reverse());
  assert.deepEqual(onSite(),panels,'dry island remains usable');
});

test('real residential road generates lamps outside the carriageway with stable ownership', () => {
  const roadTile = {
    ...fixtureTile, extent: 4096, features: [{
      attributes: normalizeMapboxRoad({ class: 'street', type: 'residential', structure: 'none', surface: 'paved' }),
      lines: [[[32, 1480], [4064, 1480]]],
    }],
  };
  const roadGraph = buildRoadGraph([roadTile]);
  const tiles = [0, 1].map(dx => buildTerrainCell(cellId(19, fixtureTile.x * 2 + dx, fixtureTile.y * 2), sampler, 16));
  const lamps = tiles.flatMap(terrain => realStreetDressing(terrain, null, { roadGraph }).lamps);
  assert.ok(lamps.length >= 3);
  assert.ok(lamps.every(lamp => lamp.origin === 'inferred'));
  assert.equal(new Set(lamps.map(item => item.id)).size, lamps.length);
});

test('real mapped scenery rests on the restored bank triangle at a cut shore', () => {
  const terrain = buildTerrainCell(cellId(18, fixtureTile.x, fixtureTile.y), sampler, 16);
  const vertices = terrain.positions.length / 3;
  const positions = new Float32Array(terrain.positions.length * 2), uvs = new Float32Array(terrain.uvs.length * 2);
  positions.set(terrain.positions);
  positions.set(terrain.positions.map((value, index) => index % 3 === 1 ? value + 3 : value), terrain.positions.length);
  uvs.set(terrain.uvs);
  uvs.set(terrain.uvs, terrain.uvs.length);
  const indices = terrain.indices.map(index => index + vertices);
  const shore = { ...terrain, positions, uvs, indices, wallStart: indices.length,
    bounds: { ...terrain.bounds, max: [terrain.bounds.max[0], terrain.bounds.max[1] + 3, terrain.bounds.max[2]] } };
  const size = 2 ** terrain.id.level;
  const features = [{ id: 'bank-tree', kind: 'tree', coordinates: [[(terrain.id.x + .33) / size, (terrain.id.y + .61) / size]] }];
  const original = realStreetDressing(terrain, null, { features }).trees[0];
  const bank = realStreetDressing(shore, null, { features }).trees[0];
  assert.ok(Math.abs(bank.position[1] - original.position[1] - 3) < 1e-6);
});

test('forest understory follows the surveyed wood polygon, clearing and paved paths', () => {
  const terrain=buildTerrainCell(cellId(18, fixtureTile.x, fixtureTile.y),sampler,16);
  const size=2**terrain.id.level, u=t=>(terrain.id.x+t)/size, v=t=>(terrain.id.y+t)/size;
  const ring=(w,n,e,s)=>[[u(w),v(n)],[u(e),v(n)],[u(e),v(s)],[u(w),v(s)]];
  const coverAreas=[{cover:'WOOD',rings:[ring(0,0,.76,1),ring(.20,.18,.58,.60)]}];
  const options={coverAreas};
  const forest=realStreetDressing(terrain,null,options);
  const shrubs=forest.trees.filter(tree=>tree.variant==='scrub');
  const clusters=Map.groupBy(shrubs,plant=>plant.id.split('/').slice(0,-1).join('/'));
  assert.ok([...clusters.values()].some(plants=>plants.length>1));
  assert.ok(forest.ferns.length>3 && forest.ferns.length<=72);
  assert.deepEqual(forest,realStreetDressing(terrain,null,options));
  const {min,max}=terrain.bounds;
  for (const plant of [...shrubs,...forest.ferns]) {
    const x=(plant.position[0]-min[0])/(max[0]-min[0]),z=(plant.position[2]-min[2])/(max[2]-min[2]);
    assert.ok(x<.761 && !(x>.201 && x<.579 && z>.181 && z<.599));
  }
  const ground={cellKey:forest.cellKey,size:64,materialIds:new Uint8Array(4096).fill(10)};
  const paved=realStreetDressing(terrain,null,{...options,landCover:ground});
  assert.equal(paved.ferns.length,0);
  assert.equal(paved.trees.length,0);
});

test('forest stands vary in age and density for tagged conifers and unclassified woodland', () => {
  const cells=[0,1,2,3].map(index=>buildTerrainCell(cellId(19,
    fixtureTile.x*2+index%2,fixtureTile.y*2+Math.floor(index/2)),sampler,16));
  for (const [leafType,variant] of [[undefined,'woodland'],['needleleaved','conifer']]) {
    const land=environmentLayer('landuse','wood',square(0,0,4096));
    land.features[0].attributes=normalizeMapboxEnvironment('landuse',{class:'wood',leaf_type:leafType});
    const tile=canonicalizeEnvironmentTile({...fixtureTile,layers:[land]});
    const forest=cells.map(terrain=>realStreetDressing(terrain,null,{environment:clipEnvironmentCell([tile],terrain.id)}));
    const populations=forest.map(packet=>packet.trees.filter(tree=>tree.variant!=='scrub'));
    const canopy=populations.flat();
    assert.ok(canopy.every(tree=>tree.variant===variant));
    assert.ok(canopy.some(tree=>tree.heightMeters<8) && canopy.some(tree=>tree.heightMeters>20));
    const counts=populations.map(trees=>trees.length);
    assert.ok(Math.max(...counts)-Math.min(...counts)>=3);
    const trees=forest.flatMap(packet=>packet.trees);
    assert.equal(new Set(trees.map(tree=>tree.id)).size,trees.length);
  }
});
