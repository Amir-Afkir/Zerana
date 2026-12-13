import { createHash } from 'node:crypto';
import { plasterFinish } from '../../demo/render/refuge-wall.mjs';
import test from 'node:test';
import { StreetHaze } from '../../demo/render/street-haze.mjs';
import assert from 'node:assert/strict';
import Pbf from 'pbf';
import { AnimationClip, Color, Group, PerspectiveCamera, Raycaster, ShaderLib, Texture, Vector3 } from 'three';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { projectMercator } from '../../src/geo/mercator.ts';
import { fraction } from '../../src/generation/roads/exact.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { buildBuildingPacket, buildingVisualStyle, validateBuildingPacket } from '../../src/generation/buildings/generator.ts';
import { planPublicEntrances } from '../../src/generation/buildings/public-entrances.ts';
import { BUILDING_VERSION, buildingSeed } from '../../src/generation/buildings/model.ts';
import { balconyClearance } from '../../src/generation/buildings/balcony-frontage.ts';
import { balconyGeometry, balconyRailSpacing } from '../../demo/buildings/balcony-plan.mjs';
import { splitStoreyStep, wallStationPoint } from '../../src/generation/buildings/storey-step.ts';
import { minimumFacadeHeight } from '../../src/generation/buildings/storeys.ts';
import { residentialApproachNeighbours } from '../../src/generation/environment/street-frontages.ts';
import { LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { fitSurveyRoof } from '../../src/generation/buildings/roof.ts';
import { syntheticBuildingFootprints } from '../../src/generation/buildings/synthetic.ts';
import { sampleTerrainGrid, sampleTerrainPoint } from '../../src/generation/terrain/surface-query.ts';
import { syntheticElevation } from '../../src/generation/terrain/synthetic-elevation.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { buildBuildingWallIndex } from '../../src/physics/building-walls.ts';
import { TerrainPhysics } from '../../src/physics/terrain-physics.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { MetricPlayer } from '../../src/runtime/metric-player.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { normalizeBuildingProperties } from '../../demo/buildings/mapbox-buildings.mjs';
import { applyRoofSurvey,compileRoofSurvey,compileStationProfiles,loadRoofSurvey } from '../../demo/regional/roof-survey.mjs';
import {packRoofRows} from '../../demo/regional/roof-pack-builder.mjs';
import orleansStation from '../../demo/regional/sites/orleans/catalog/orleans-station.json';
import loireRoofs from '../../demo/regional/catalog/loire-roofs.json';
import combleuxRoofs from '../../demo/regional/catalog/combleux-roofs.json';
import semoyRoofs from '../../demo/regional/catalog/semoy-roofs.json';
import { regionalMercator } from '../../demo/regional/contract.mjs';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { applySemoyShopSurvey, semoyShopFrame, semoyShopSurvey, validSemoyShopSurvey } from '../../demo/regional/sites/semoy/shop-survey.mjs';
import { semoyShopRoof } from '../../demo/regional/sites/semoy/shop-roof.mjs';
import { jeanneDArcFrontage } from '../../demo/regional/sites/orleans/jeanne-d-arc.mjs';
import { houseWindowLight, paneReflectionFunctions } from '../../demo/render/facade-glazing.mjs';
import { DoorVisuals } from '../../demo/render/door-visuals.mjs';
import { createDaySky } from '../../demo/render/day-sky.mjs';
import { DistrictField } from '../../demo/render/district-field.mjs';
import { buildingRoofFaces,fittedRoofFaces,lowerStoreyRoof } from '../../demo/buildings/roof-planes.mjs';
import { decodeVectorSnapshot } from '../../demo/environment/vector-snapshot.mjs';
import { buildSceneryPreview } from '../../demo/hydro/scenery-preview.mjs';
import { buildReliefPreview } from '../../demo/hydro/relief-preview.mjs';
import { stitchBuildingTiles } from '../../demo/buildings/building-seams.mjs';
import { BuildingView, exportBuildingMeshes, prepareBuildingMeshes } from '../../demo/render/building-view.mjs';
import { HOUSE_GLASS, HOUSE_WINDOW_SLOT } from '../../demo/render/facade-glazing.mjs';
import { RUNOFF_DRAIN, RUNOFF_DROP_SCALE, RUNOFF_RANGE } from '../../demo/render/facade-weathering.mjs';
import { DAMAGE_GRID_FLAG, DAMAGE_SLOT_STRIDE, windowCondition, windowConditionPhase } from '../../demo/render/window-condition.mjs';
import { STOREFRONT_SLOT, storefrontSlot } from '../../demo/render/storefront-signs.mjs';
import { shopArchitecture } from '../../demo/render/shop-architecture.mjs';
import { DoorLayer } from '../../demo/buildings/door-layer.mjs';
import { DistrictDetails } from '../../demo/render/district-details.mjs';
import { facadeLevels, insideBuildingLevel, planInterior, portalDimensions } from '../../demo/buildings/portal-plan.mjs';
import { planHouseFacades } from '../../demo/buildings/house-facades.mjs';
import { entranceGround, entryCharacter, planEntryApproach, planEntryCover } from '../../demo/buildings/entry-approach.mjs';
import { chooseStairs } from '../../demo/buildings/interior-stairs.mjs';
import { ZombieEncounter } from '../../demo/game/zombie.mjs';
import { ShelterLayer } from '../../demo/game/shelter-layer.mjs';
import { newShelter } from '../../demo/game/shelter-state.mjs';
import { districtPaving, updateDistrictApproaches } from '../../demo/render/district-paving.mjs';
import { clearHedgeEntrances } from '../../demo/render/district-frontage.mjs';

const metadata={providerId:'fixture',version:'1',digest:'0'.repeat(64)};

test('house window lighting is stable at a given hour and can change over the day',()=>{
  assert.equal(houseWindowLight(655,2,2,3),houseWindowLight(655,2,2,3));
  assert.notEqual(houseWindowLight(655,2,2,3),houseWindowLight(655,2,2,6));
});

test('warming the pocket shader releases temporary instances even if compilation fails',async()=>{
  for(const fail of [false,true]){
    const disposed=[],resolved=[],seen=[];
    const program={isReady:()=>true,getUniforms(){resolved.push(1);}};
    const renderer={
      properties:{has:()=>true,get:()=>({currentProgram:program})},
      async compileAsync(group){
        for(const mesh of group.children){
          assert.equal(mesh.count,2);
          seen.push(mesh.name);
          mesh.addEventListener('dispose',()=>disposed.push(mesh.name));
        }
        if(fail)throw Error('interrupted');
      },
    };
    const doors=new DoorVisuals({renderer});
    if(fail)await assert.rejects(doors.warmPassage(),/interrupted/);
    else await doors.warmPassage();
    assert.deepEqual(seen,['door-pocket-0','door-pocket-1']);
    assert.deepEqual(disposed,seen);
    assert.equal(resolved.length,fail?0:seen.length);
    doors.dispose();
    await doors.warmPassage();
    assert.equal(seen.length,2);
  }
});

test('moving doors and fixed displays share one street reflection field, with a fallback for unlit views',()=>{
  const daySky=createDaySky(),field=new DistrictField();
  Object.assign(daySky.uniforms,field.uniforms);
  const resources=new Set();
  const context={resources,own(resource){resources.add(resource);},daySky,surfaceDetail:new Texture(),scans:{uniforms:{}}};
  const shop={id:'fixture/glass',sourceKey:'fixture',outer:[[0,0,0],[12,0,0],[12,0,8],[0,0,8]],holes:[],
    baseY:.03,height:7,roofHeight:0,floors:2,kind:'commercial',typology:'shop',groundFloorUse:'retail',
    wallMaterial:'plaster',roofStyle:'flat',profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,
    entryEdge:0,entryFraction:.14,shopFrontEdges:[1],storefrontLocale:'fr',storefrontCategory:'bakery'};
  const view=new BuildingView(context,false,false,true);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const stage=()=>view.stage(cell,{terrainSourceId:'fixture',buildings:[shop]});
  const doors=new DoorVisuals(context);
  const shaderFor=material=>{
    const shader={...ShaderLib.standard,uniforms:{}};
    material.onBeforeCompile(shader);
    return shader;
  };
  const display=stage();
  assert.ok(display.stats.shopWindows);
  const plainDoor=doors.parts.glazed[1][1];
  for(const material of [display.material,plainDoor,doors.parts['shop-metal'][1][1],doors.parts['shop-timber'][1][1]]){
    const {fragmentShader,uniforms}=shaderFor(material);
    assert.ok(fragmentShader.includes(paneReflectionFunctions));
    assert.match(fragmentShader,/outgoingLight=paneReflection\(/);
    assert.equal(fragmentShader.includes('shopDisplayRoom('),material!==plainDoor);
    for(const key of ['zeranaDistrictField','zeranaFieldFrame','zeranaLampCount','zeranaLamps','districtSkyNight']){
      assert.equal(uniforms[key],daySky.uniforms[key]);
    }
  }
  view.remove(display);
  context.daySky=context.scans=null;
  const plain=stage();
  const {fragmentShader}=shaderFor(plain.material);
  assert.doesNotMatch(fragmentShader,/zeranaDistrictField|scanWeight|districtSkyEnabled/);
  assert.match(fragmentShader,/vec2 reliefGradient=/);
  view.remove(plain);
  doors.dispose();
  context.surfaceDetail.dispose();
  field.dispose();
  daySky.dispose();
  assert.equal(resources.size,0);
});

test('Semoy storefront shares a ridge across the party line and joins the rear wing',()=>{
  assert.ok(validSemoyShopSurvey(semoyShopSurvey));
  const anchor=createGeoAnchor(geodeticDegrees(1.94936,47.932035,110));
  const frame=semoyShopFrame(anchor);
  const [west,east]=[
    [[19.49,39.97],[19.89,31.47],[19.89,30.87],[19.59,30.87],[19.99,15.49],
      [7.79,15.29],[7.29,33.77],[8.39,33.77],[8.29,39.77]],
    [[30.10,31.27],[30.10,15.69],[19.99,15.49],[19.59,30.87],[19.89,30.87]],
  ].map((outline,i)=>({
    id:`mapbox.mapbox-streets-v8/building/${i===0?345781177:345781180}/fixture`,
    outer:outline.map(point=>frame.at(point,0)),holes:[],baseY:i===0 ? .54 : .32,
    entryEdge:i===0?4:1, roofStyle:'gable',
  }));
  const {buildings}=applySemoyShopSurvey({buildings:[west,east]},anchor);
  const top=buildings[0].baseY+buildings[0].height;
  assert.ok(Math.abs(top-buildings[1].baseY-buildings[1].height)<1e-8);
  const roofs=buildings.map((building,i)=>{
    assert.equal(building.outer,[west,east][i].outer);
    assert.equal(building.entryEdge,[west,east][i].entryEdge);
    const stepped=splitStoreyStep(building.outer,building.storeyStep);
    assert.equal(lowerStoreyRoof(building,stepped.lower.ring).roofStyle,'flat');
    const [roof]=semoyShopRoof({...building,outer:stepped.upper.ring},top,anchor);
    assert.equal(roof.clerestories.length,3);
    return roof.surface.flat().map(point=>[...frame.project(point),point[1]]);
  });
  const hasRidge=(points,minX,maxX,minN,maxN)=>points.some(([x,n,y])=>
    x>minX&&x<maxX&&n>minN&&n<maxN&&Math.abs(y-top-4.49)<1e-6);
  assert.ok(roofs.every(points=>hasRidge(points,19.65,19.95,22.49,22.51)));
  assert.ok(hasRidge(roofs[0],12.01,12.03,39.7,40));
});

test('transferred building meshes preserve render buffers, stairs, portals and shelter placement',()=>{
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  view.deferInteriors=true;
  view.shelterEnabled=true;
  const terrain={sourceId:'fixture'};
  const cell={root:new Group(),resources:new Set(),packet:terrain};
  const house={id:'worker-shelter',sourceKey:'fixture',outer:[[0,0,0],[14,0,0],[14,0,12],[0,0,12]],holes:[],
    baseY:.04,height:6,roofHeight:2.5,floors:2,kind:'residential',typology:'house',groundFloorUse:'residential',
    wallMaterial:'plaster',roofStyle:'gable',profile:'loire',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,
    entryEdge:0,entryFraction:.35};
  const packet={terrainSourceId:terrain.sourceId,buildings:[house]};
  const direct=view.stage(cell,packet);
  const {prepared,buffers}=exportBuildingMeshes(prepareBuildingMeshes(packet,terrain,view.meshOptions()));
  const adopted=view.stagePrepared(cell,packet,structuredClone(prepared,{transfer:buffers}));
  assert.ok(buffers.length>0&&buffers.every(buffer=>buffer.byteLength===0));
  assert.deepEqual(adopted.stats,direct.stats);
  assert.deepEqual(adopted.geometry.index.array,direct.geometry.index.array);
  assert.deepEqual(adopted.geometry.boundingSphere,direct.geometry.boundingSphere);
  assert.deepEqual(adopted.geometry.boundingBox,direct.geometry.boundingBox);
  const attributes=Object.values(adopted.geometry.attributes);
  assert.ok(attributes.reduce((total,a)=>total+a.array.BYTES_PER_ELEMENT*a.itemSize,0)<=37,
    'the next street has to fit in the streaming budget alongside the visible buildings');
  const {buildingMetricUv,position,normal}=adopted.geometry.attributes;
  for(let i=0;i<position.count;i++){
    if(Math.abs(normal.getY(i))<.01)assert.ok(Math.abs(position.getY(i)-buildingMetricUv.getY(i)/256)<.002);
  }
  for(const [name,attribute] of Object.entries(direct.geometry.attributes)){
    assert.deepEqual(adopted.geometry.attributes[name].array,attribute.array);
    assert.equal(adopted.geometry.attributes[name].normalized,attribute.normalized);
  }
  const [original]=direct.doors,[door]=adopted.doors;
  assert.ok(original.storeys>=2&&original.shelter);
  assert.strictEqual(door.building,house);
  assert.deepEqual(door.color,original.color);
  assert.deepEqual(door.hinge,original.hinge);
  assert.deepEqual(door.collision,original.collision);
  assert.deepEqual(door.surfaces,original.surfaces);
  assert.deepEqual(door.room.interior.stairs,original.room.interior.stairs);
  assert.deepEqual(door.shelter.items,original.shelter.items);
  assert.equal(door.shelter.canPlace(door.shelter.camp,.20,.20),true);
  assert.equal(door.shelter.canPlace(door.hinge,.20,.20),false);
  const scene=new Group(), camera=new PerspectiveCamera();
  const props={models:new Map(),contactShadows(){
    return Object.assign(new Group(),{dispose(){}});
  }};
  const anchor=createGeoAnchor(geodeticDegrees(1.95,47.93,0));
  const refugeCell={...cell,packet:{...terrain,anchor}};
  const detail={portals:{cell:refugeCell,physics:{setInteriorProps(){}},doors:[{plan:door}]}};
  const layer=new ShelterLayer({scene,camera},newShelter(42),null,null,props);
  layer.mount(detail,door);
  const room=layer.rooms.values().next().value;
  const kit=room.items.find(item=>item.medicine);
  assert.ok(kit);
  const pose={footEcef:threeLocalToEcef(kit.position,anchor)};
  camera.position.set(kit.position[0],kit.position[1]+1.35,kit.position[2]-.40);
  camera.lookAt(kit.position[0],kit.position[1]+.14,kit.position[2]);
  assert.equal(layer.suggest(pose,anchor).label,'Fouiller la trousse de secours');
  assert.equal(layer.interact(pose,anchor).loot,'medicine');
  assert.equal(layer.suggest(pose,anchor).label,'Prendre la trousse de secours');
  const resumed=new ShelterLayer({scene:new Group(),camera},layer.snapshot(),null,null,props);
  assert.equal(resumed.mission.get(room.id,kit.id).searched,true);
  resumed.dispose();
  layer.dispose();
  view.remove(direct);view.remove(adopted);
});

test('facade runoff follows the modeled sill and zinc downpipe in the reused window-band attribute',()=>{
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const house={id:'runoff',sourceKey:'fixture',outer:[[0,0,0],[12,0,0],[12,0,8],[0,0,8]],holes:[],
    baseY:.04,height:6,roofHeight:1.2,floors:2,kind:'residential',typology:'house',groundFloorUse:'residential',
    wallMaterial:'plaster',roofStyle:'hip',profile:'loire',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,
    entryEdge:0,entryFraction:.35};
  const stage=(building)=>view.stage(cell,{terrainSourceId:'fixture',buildings:[building]});
  const first=stage(house), second=stage(house);
  const attr=first.geometry.attributes;
  assert.ok(attr.buildingWindowBand.array instanceof Uint16Array && attr.buildingWindowBand.itemSize===2);
  assert.deepEqual(attr.buildingWindowBand.array,second.geometry.attributes.buildingWindowBand.array);
  let drains=0,sillTops=0,sillBottoms=0;
  for(let i=0;i<attr.position.count;i++){
    const bands=attr.buildingWindowBand.array;
    if(bands[i*2+1]===0||attr.buildingGrid.getZ(i)!==0||Math.abs(attr.position.getZ(i))>1e-5)continue;
    assert.ok(attr.normal.getZ(i)<-.99);
    const y=attr.position.getY(i),drop=bands[i*2+1];
    if(drop===RUNOFF_DRAIN){
      const station=attr.position.getX(i)-(2*bands[i*2]/65535-1)*RUNOFF_RANGE;
      assert.ok(Math.abs(station-11.63)<.005);
      drains++;
    }else if(drop===1){
      assert.ok(y>.3);
      sillTops++;
    }else{
      assert.ok((drop-1)/RUNOFF_DROP_SCALE>.25);
      sillBottoms++;
    }
  }
  assert.ok(drains>0&&sillTops>=4&&sillTops===sillBottoms);
  const flat=stage({...house,roofStyle:'flat',roofHeight:0});
  const flatBands=flat.geometry.attributes.buildingWindowBand.array;
  assert.ok(!flatBands.some((band,i)=>i%2===1&&band===RUNOFF_DRAIN));
  assert.deepEqual(first.doors[0].hinge,second.doors[0].hinge);
  for(const handle of [first,second,flat])view.remove(handle);
});

test('street-facing damage is deterministic and uses existing glazing or ground window grid',()=>{
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const store={sourceKey:'fixture',outer:[[0,0,0],[34,0,0],[34,0,8],[0,0,8]],holes:[],
    baseY:.03,height:7.6,roofHeight:0,floors:2,kind:'commercial',groundFloorUse:'retail',
    wallMaterial:'plaster',roofStyle:'flat',profile:'loire',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const id=Array.from({length:128},(_,i)=>`store-${i}`).find(id=>{
    const phase=windowConditionPhase(buildingSeed(id),0,true);
    return Array.from({length:8},(_,bay)=>windowCondition(phase,bay)).some(code=>code>=3*DAMAGE_SLOT_STRIDE);
  });
  assert.ok(id);
  const stage=buildings=>view.stage(cell,{terrainSourceId:'fixture',buildings});
  const first=stage([{...store,id}]), second=stage([{...store,id}]);
  const grid=first.geometry.getAttribute('buildingGrid'), pos=first.geometry.getAttribute('position');
  assert.deepEqual(grid.array,second.geometry.getAttribute('buildingGrid').array);
  assert.deepEqual(first.doors[0].collision,second.doors[0].collision);
  const damage=Array.from({length:grid.count},(_,i)=>i).filter(i=>grid.getZ(i)<=-DAMAGE_SLOT_STRIDE*256);
  assert.ok(damage.some(i=>grid.getZ(i)<=-3*DAMAGE_SLOT_STRIDE*256));
  assert.ok(damage.every(i=>Math.abs(pos.getZ(i))<.2 && pos.getY(i)<4.4));

  const dense=stage([{...store,id},...Array.from({length:28},(_,i)=>({
    ...store,id:`rear-${i}`,entryEdge:undefined,outer:store.outer.map(([x,y,z])=>[x,y,z+12+10*i]),
  }))]);
  const compactGrid=dense.geometry.getAttribute('buildingGrid'), compactPos=dense.geometry.getAttribute('position');
  const eligible=Array.from({length:compactGrid.count},(_,i)=>i).filter(i=>compactGrid.getZ(i)>=DAMAGE_GRID_FLAG*256);
  assert.ok(eligible.length);
  assert.ok(eligible.every(i=>Math.abs(compactPos.getZ(i))<.001 && compactPos.getY(i)<4.4));
  for(const handle of [first,second,dense])view.remove(handle);
});

test('only estimated hedge sections that span an exterior entrance are cleared',()=>{
  const hedge=(x,z,origin='inferred',id='mapped/hedge/parcel-hedge/test')=>
    ({kind:'hedge',origin,id,position:[x,0,z],bearingRad:Math.PI/2,widthMeters:1,lengthMeters:1.6,heightMeters:1.4});
  const plantings=[hedge(.5,-3),hedge(2.6,-3),hedge(.5,2),hedge(.5,-8),hedge(.5,-3,'mapped','surveyed')];
  const door={hinge:[0,0,0],dx:1,dz:0,width:1,floor:0,loading:false};
  assert.deepEqual(clearHedgeEntrances(plantings,[door]),plantings.slice(1));
  const garage={...door,width:2.8,loading:true};
  assert.deepEqual(clearHedgeEntrances(plantings,[garage]),[plantings[2],plantings[4]]);
});
const id={z:16,x:32768,y:32768};
const rect=(w,n,e,s)=>[[w,n],[e,n],[e,s],[w,s]];
const outer=rect(1024,1024,1100,1112), hole=rect(1040,1040,1055,1070).reverse();

function encodeMvt(rings,{properties={height:17,levels:4,class:'commercial'},bad=false,parts=[],zones=[],sites=[],entrances=[],streetY=10}={}) {
  const pbf=new Pbf();
  const layer=(name,features)=>pbf.writeMessage(3,(_,p)=>{
    p.writeStringField(1,name); p.writeVarintField(15,2); p.writeVarintField(5,4096);
    let offset=0;
    for (const {id,geometry,type,props} of features) {
      const entries=Object.entries(props);
      for (const [k,v] of entries) {
        p.writeStringField(3,k);
        p.writeMessage(4,(_,q)=>typeof v==='number'?q.writeVarintField(5,v):q.writeStringField(1,v),null);
      }
      p.writeMessage(2,(_,q)=>{
        q.writeVarintField(1,id); q.writePackedVarint(2,entries.flatMap((_,i)=>[offset+i,offset+i])); q.writeVarintField(3,type);
        q.writePackedVarint(4,geometry);
      },null);
      offset+=entries.length;
    }
  },null);
  const polygon=rings=>{
    let x=0,y=0;
    const commands=[];
    for (const ring of rings) {
      commands.push(9);
      for (let i=0;i<ring.length;i++) {
        if (i===1) commands.push((ring.length-1)*8+2);
        const [u,v]=ring[i], dx=u-x, dy=v-y;
        commands.push(dx<0?-dx*2-1:dx*2,dy<0?-dy*2-1:dy*2);
        x=u; y=v;
      }
      commands.push(15);
    }
    return commands;
  };
  layer('road',[{id:42,geometry:[9,0,2*streetY,10,8192,0],type:2,props:{class:'street',type:'residential',structure:'none',layer:0}}]);
  layer('building',[{id:42,geometry:bad?[9,0,0,10000002]:polygon(rings),type:3,props:properties},
    ...parts.map(({id,rings,props})=>({id,geometry:polygon(rings),type:3,props}))]);
  if(zones.length)layer('landuse',zones.map(({id,rings,use})=>({id,geometry:polygon(rings),type:3,props:{class:use}})));
  if(sites.length)layer('poi_label',sites.map(({x,y,type},i)=>({id:i+1,geometry:[9,x*2,y*2],type:1,props:{type}})));
  if(entrances.length)layer('structure',entrances.map(({x,y,id,...props})=>({id,geometry:[9,x*2,y*2],type:1,props:{class:'entrance',...props}})));
  return pbf.finish();
}

test('known entrance nodes attach to exterior walls and leave ambiguous, private and indoor nodes unmatched',()=>{
  const outer=rect(1000,1000,1180,1180);
  const entrances=[
    {id:11,x:1080,y:1000,type:'main'}, {id:12,x:1080,y:1180,type:'yes'},
    {id:13,x:1000,y:1080,type:'yes'}, {id:14,x:1100,y:1090,type:'yes'},
    {id:15,x:1180,y:1080,type:'yes',access:'private'}, {id:16,x:1150,y:1180,type:'staircase'},
  ];
  const adjacent={id:43,rings:[rect(850,1010,1000,1150)],props:{type:'building',height:5}};
  const result=decodeVectorSnapshot(encodeMvt([outer],{entrances,parts:[adjacent]}),id,metadata,true);
  assert.deepEqual(result.buildings.find(b=>b.featureId==='42').mappedEntrances.map(entry=>[entry.id,entry.kind]),
    [['11','main'],['12','yes']]);
  assert.equal(result.buildings.find(b=>b.featureId==='43').mappedEntrances,undefined);
});

test('a storefront gets a contained activity and locale while conflicting points keep a generic sign',()=>{
  const properties={type:'apartments',height:8,iso_3166_1:'FR'};
  const bread={x:1033,y:1050,type:'Bakery'}, books={x:1090,y:1080,type:'Books'};
  const yard={x:1047,y:1054,type:'Cafe'};
  const decode=(sites,explicit={})=>decodeVectorSnapshot(encodeMvt([outer,hole],{
    properties:{...properties,...explicit},sites,
  }),id,metadata,true).buildings[0];
  const shop=decode([bread,yard]);
  assert.equal(shop.groundFloorUse,'retail');
  assert.equal(shop.storefrontCategory,'bakery');
  assert.equal(decode([yard]).storefrontCategory,undefined);
  const mixed=decode([bread,books]);
  assert.equal(mixed.groundFloorUse,'retail');
  assert.equal(mixed.storefrontCategory,undefined);
  const acrossBuckets=decodeVectorSnapshot(encodeMvt([rect(970,1004,1150,1150)],{
    properties,sites:[bread,{x:978,y:1016,type:'Cafe'}],
  }),id,metadata,true).buildings[0];
  assert.equal(acrossBuckets.groundFloorUse,'retail');
  assert.equal(acrossBuckets.storefrontCategory,undefined);
  assert.equal(decode([books],{shop:'bakery'}).storefrontCategory,'bakery');
  const ring=[[0,0,0],[12,0,0],[12,0,8],[0,0,8]];
  const style=buildingVisualStyle(shop,shop.outer[0],[ring],0,0,8);
  assert.equal(style.storefrontCategory,'bakery');
  assert.equal(style.storefrontLocale,'fr');
  assert.equal(buildingVisualStyle({...shop,countryCode:'JP'},shop.outer[0],[ring],0,0,8).storefrontLocale,'ja');
  assert.equal(buildingVisualStyle({...shop,countryCode:undefined},shop.outer[0],[ring],0,0,8).storefrontLocale,'symbol');
});

test('storefront text uses the existing entrance fascia geometry and preserves the approach',()=>{
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const store={id:'shop-sign',sourceKey:'fixture',outer:[[0,0,0],[18,0,0],[18,0,8],[0,0,8]],holes:[],
    baseY:.03,height:7.6,roofHeight:0,floors:2,kind:'commercial',groundFloorUse:'retail',
    wallMaterial:'plaster',roofStyle:'flat',profile:'loire',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0,
    shopFrontEdges:[1],storefrontLocale:'fr',storefrontCategory:'bakery'};
  const stage=(b)=>view.stage(cell,{terrainSourceId:'fixture',buildings:[b]});
  const bakery=stage(store), generic=stage({...store,storefrontCategory:undefined});
  assert.equal(bakery.stats.storefrontSigns,1);
  assert.ok(bakery.stats.shopDisplays>0);
  assert.equal(bakery.stats.triangles,generic.stats.triangles);
  assert.deepEqual(bakery.geometry.getAttribute('position').array,generic.geometry.getAttribute('position').array);
  assert.deepEqual(bakery.doors[0].collision,generic.doors[0].collision);
  const grid=bakery.geometry.getAttribute('buildingGrid'), position=bakery.geometry.getAttribute('position');
  const letters=Array.from({length:grid.count},(_,i)=>i).filter(i=>grid.getZ(i)<=-256*STOREFRONT_SLOT);
  assert.equal(letters.length,4);
  assert.ok(letters.every(i=>grid.getZ(i)===-256*storefrontSlot('fr','bakery')&&Math.abs(position.getZ(i))<.86));
  view.remove(bakery);
  view.remove(generic);
});

test('a low California shop uses a tall front within its measured envelope and preserves explicit data',()=>{
  const outer=[[0,0,0],[12,0,0],[12,0,8],[0,0,8]];
  const footprint={id:'small-california-store',sourceKey:'fixture',kind:'commercial',use:'commercial',typology:'shop',
    groundFloorUse:'retail',heightMeters:5,levels:null,countryCode:'US',regionCode:'US-CA'};
  const style=changes=>buildingVisualStyle({...footprint,...changes},regionalMercator([-122.4,37.77]),[outer],0,0,8);
  assert.equal(style().floors,1);
  assert.equal(style().wallMaterial,'brick');
  assert.equal(style().wallMaterialAuthority,'estimated');
  assert.equal(style().height+style().roofHeight,style({regionCode:'US-OR'}).height+style({regionCode:'US-OR'}).roofHeight);
  assert.equal(style({levels:2}).floors,2);
  assert.equal(style({wallMaterial:'wood'}).wallMaterial,'wood');
  assert.equal(style({wallMaterial:'wood'}).wallMaterialAuthority,'tagged');
  assert.equal(style({groundFloorUse:'residential'}).floors,2);
});

test('shared tile decodes a building footprint, courtyard and measured properties',()=>{
  const bytes=encodeMvt([outer,hole]), t=decodeVectorSnapshot(bytes,id,metadata,true);
  assert.equal(t.buildingError,null);
  assert.equal(t.buildings.length,1);
  assert.ok(t.features.length>0&&t.environment);
  const b=t.buildings[0];
  assert.equal(b.kind,'commercial');
  assert.equal(b.heightMeters,17);
  assert.equal(b.levels,4);
  assert.equal(b.featureId,'42');
  assert.equal(b.holes.length,1);
  assert.ok(t.decodedBytes>t.roadDecodedBytes&&t.buildingBytes>0);
});

test('one vector tile resolves compact streets, houses and industrial land use without changing tagged geometry',()=>{
  const parcels=(x,y,step,width,props,start)=>Array.from({length:16},(_,i)=>{
    const east=x+step*(i%4),south=y+step*Math.floor(i/4);
    return {id:start+i,rings:[rect(east,south,east+width,south+width)],props};
  });
  const dense=parcels(770,780,150,128,{type:'apartments',height:21},100);
  const houses=parcels(2390,750,210,76,{type:'detached',height:7},200);
  const depot=[rect(2800,2800,3140,3100)];
  const industrial={id:300,rings:[rect(2640,2620,3600,3400)],use:'industrial'};
  const t=decodeVectorSnapshot(encodeMvt(depot,{properties:{type:'building',height:10,'building:material':'brick'},
    parts:[...dense,...houses],zones:[industrial],streetY:1110}),id,metadata,true);
  assert.equal(t.environmentError,null);
  assert.equal(t.buildingError,null);
  const byId=new Map(t.buildings.map(b=>[b.featureId,b]));
  assert.equal(byId.get('105').neighborhood,'compact');
  assert.equal(byId.get('205').neighborhood,'residential');
  const warehouse=byId.get('42');
  assert.equal(warehouse.neighborhood,'industrial');
  assert.equal(warehouse.wallMaterial,'brick');
  assert.equal(warehouse.heightMeters,10);
  const local=[[[0,0,0],[44,0,0],[44,0,40],[0,0,40]]];
  const generated=buildingVisualStyle(warehouse,warehouse.outer[0],local,0,0,40);
  const baseline=buildingVisualStyle({...warehouse,neighborhood:undefined},warehouse.outer[0],local,0,0,40);
  assert.equal(generated.wallColor,baseline.wallColor);
  assert.equal(generated.wallMaterial,'brick');
  for(const field of ['height','floors','roofHeight','roofStyle','groundFloorUse'])assert.equal(generated[field],baseline[field]);
});

test('raised parts inherit a parent use and leave a solid passable soffit at the mapped height',()=>{
  const parts=[
    {id:43,rings:[rect(1024,1024,1040,1112)],props:{type:'building:part',building_id:42,height:3}},
    {id:44,rings:[outer,hole],props:{type:'building:part',building_id:42,min_height:3,height:10}},
    {id:45,rings:[outer],props:{type:'building:part',building_id:42,min_height:11,height:10}},
  ];
  const loaded=decodeVectorSnapshot(encodeMvt([outer],{properties:{type:'school',height:14,extrude:'false'},parts}),id,metadata,true);
  assert.equal(loaded.buildingError,null);
  assert.deepEqual(loaded.buildings.map(b=>b.featureId),['43','44']);
  const [lower,lifted]=loaded.buildings;
  assert.equal(lifted.parentFeatureId,'42');
  assert.equal(lifted.use,'education');
  assert.equal(lifted.gradeOutline,lower.gradeOutline);
  assert.equal(lifted.minHeightMeters,3);
  const u=(lifted.outer[0][0]+lifted.outer[2][0])/2,v=(lifted.outer[0][1]+lifted.outer[2][1])/2;
  const owner={scheme:'web-mercator',level:19,x:Math.floor(u*2**19),y:Math.floor(v*2**19)};
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(owner,new TerrainSampler(source),32);
  const packet=buildBuildingPacket(terrain,loaded.buildings,source);
  validateBuildingPacket(packet,terrain);
  const upper=packet.buildings.find(b=>b.minHeightMeters===3);
  assert.ok(upper);
  assert.equal(upper.height,7);
  assert.equal(upper.roofHeight,0);
  const volume={...packet,buildings:[upper]};
  const cell={root:new Group(),resources:new Set(),packet:terrain};
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const staged=view.stage(cell,volume);
  assert.equal(staged.doors.length,0);
  assert.equal(staged.geometry.boundingBox.min.y,Math.fround(upper.baseY));
  const soffit=staged.soffits.get(upper.id);
  assert.equal(soffit.length,24,'a courtyard stays open in the ceiling');
  const physics=new TerrainPhysics([terrain],terrain.anchor);
  const wallIndex=buildBuildingWallIndex(terrain,volume,undefined,undefined,undefined,[],staged.soffits);
  physics.setBuildingWalls(terrain,wallIndex);
  const [a,b,c]=soffit;
  const x=(a[0]+b[0]+c[0])/3,z=(a[2]+b[2]+c[2])/3;
  const foot=[x,upper.baseY-3+.02,z];
  const capsule={foot,up:[0,1,0],height:1.8,radius:.3};
  assert.ok(Math.abs(physics.move(capsule,[2,0,0]).position[0]-x-2)<.01);
  assert.ok(physics.move(capsule,[0,3,0]).position[1]<upper.baseY-1.79);
  physics.dispose();view.remove(staged);
});

test('a detailed source outline fits the cell budget while keeping its bounds and courtyard',()=>{
  const street=Array.from({length:77},(_,i)=>[1024+i,1024+i%2]);
  const outline=[...street,[1100,1112],[1024,1112]];
  const tile=decodeVectorSnapshot(encodeMvt([outline,hole]),id,metadata,true);
  assert.equal(tile.buildingError,null);
  const [building]=tile.buildings;
  assert.ok(building.outer.length<=64);
  assert.equal(building.holes.length,1);
  for (const [axis,min,max] of [[0,1024,1100],[1,1024,1112]]) {
    const values=building.outer.map(point=>point[axis]*2**28-32768*4096);
    assert.equal(Math.min(...values),min);
    assert.equal(Math.max(...values),max);
  }
});

test('a complex building keeps its exact source outline within the total point budget',()=>{
  const outline=count=>[...Array.from({length:count},(_,i)=>[1000+3*i,1000+32*(i%2)]),
    [1000+3*(count-1),1200],[1000,1200]];
  const input=outline(77);
  const decode=ring=>decodeVectorSnapshot(encodeMvt([ring],{
    properties:{type:'building',height:5}
  }),id,metadata,true);
  const [building]=decode(input).buildings;
  assert.deepEqual(building.outer.map(point=>point.map(p=>p*2**28-32768*4096)),input);
  assert.deepEqual(decode(outline(105)).buildings,[]);
});

test('school parcels classify generic buildings by overlap and preserve explicit uses and courtyards',()=>{
  const properties={type:'building',height:5};
  const tile=decodeVectorSnapshot(encodeMvt([rect(1000,1000,1100,1100)],{
    properties,
    zones:[
      {id:80,rings:[rect(990,990,1050,1210)],use:'school'},
      {id:81,rings:[rect(1050,990,1120,1210),rect(1060,1110,1110,1180).reverse()],use:'school'},
      {id:82,rings:[rect(1200,1000,1255,1100)],use:'school'},
      {id:83,rings:[rect(1210,1000,1265,1100)],use:'school'},
    ],
    sites:[{type:'School',x:1010,y:1140},{type:'Bakery',x:1010,y:1120}],
    parts:[
      {id:43,rings:[rect(1010,1150,1040,1190)],props:{type:'house',height:5}},
      {id:44,rings:[rect(1065,1120,1100,1170)],props:properties},
      {id:45,rings:[rect(1200,1000,1300,1100)],props:properties},
      {id:46,rings:[rect(1000,1110,1030,1130)],props:properties},
    ],
  }),id,metadata,true);
  const byId=new Map(tile.buildings.map(b=>[b.featureId,b]));
  assert.equal(byId.get('42').use,'education');
  assert.equal(byId.get('42').kind,'civic');
  assert.equal(byId.get('42').typology,'unknown');
  assert.equal(byId.get('43').use,'residential');
  assert.equal(byId.get('44').use,'unknown');
  assert.equal(byId.get('45').use,'unknown');
  assert.equal(byId.get('46').storefrontCategory,'bakery');
});

test('public entrances retain evidence and allow distinct openings on the same exterior wall',()=>{
  const outer=[[0,0],[.20,0],[.20,.12],[0,.12]];
  const local=outer.map(([u,v])=>[u*100,0,v*100]);
  const footprint={publicEntrances:[
    {id:'cour',position:[.05,0],width:1.55,authority:'observed',primary:true},
    {id:'estimation-voisine',position:[.055,0],width:1.2,authority:'estimated'},
    {id:'aile',position:[.075,0],width:1.35,authority:'estimated'},
    {id:'mur-mitoyen',position:[.20,.05],width:1.25,authority:'observed'},
  ]};
  const planned=planPublicEntrances(footprint,outer,local,[100,100],[1]);
  assert.deepEqual(planned.map(({id,edge,authority,primary})=>[id,edge,authority,primary]),[
    ['cour',0,'observed',true],['aile',0,'estimated',undefined],
  ]);
  assert.ok(planned[0].fraction<planned[1].fraction);
});

test('public doors can share a facade and interior while a low door stays visible',()=>{
  const building={
    id:'school',sourceKey:'fixture',kind:'civic',use:'education',groundFloorUse:'public',profile:'loire',
    outer:[[0,0,0],[20,0,0],[20,-1.7,12],[0,-1.7,12]],holes:[],baseY:.03,height:3.8,roofStyle:'flat',roofHeight:0,
    floors:1,wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0,entryFraction:.25,
    publicEntrances:[
      {id:'main',edge:0,fraction:.25,width:1.45,authority:'observed',primary:true},
      {id:'next',edge:0,fraction:.375,width:1.35,authority:'estimated'},
      {id:'crossing',edge:0,fraction:.64,width:1.35,authority:'estimated'},
      {id:'lateral',edge:0,fraction:.83,width:1.35,authority:'estimated'},
      {id:'cour',edge:2,fraction:.50,width:1.35,authority:'estimated'},
    ],
  };
  const terrain={sourceId:'fixture'};
  const result=prepareBuildingMeshes({terrainSourceId:terrain.sourceId,buildings:[building]},terrain,
    {showUses:false,useModules:false,interactiveDoors:true,shelterEnabled:true,deferInteriors:true});
  assert.equal(result.doors.length,4);
  assert.equal(result.doors.filter(door=>door.room).length,1);
  assert.deepEqual(new Set(result.doors.map(door=>door.id)),new Set([
    'fixture/school','fixture/school/access/next','fixture/school/access/crossing','fixture/school/access/lateral',
  ]));
  assert.ok(result.doors.every(door=>door.collision.edge===0));
  assert.doesNotThrow(()=>buildBuildingWallIndex(terrain,{schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings:[building]},
    undefined,undefined,new Map([['school',result.doors.map(door=>door.collision)]])));
  assert.deepEqual(new Set(result.stats.publicEntrances.filter(slot=>slot.interactive).map(slot=>slot.id)),
    new Set(['main','next','crossing','lateral']));
  assert.equal(result.stats.publicEntrances.find(slot=>slot.id==='cour').interactive,false);
  result.geometry.dispose();
});

test('survey roofs retain the mapped identity and reject competing footprint matches',()=>{
  const ring=[[1949000,47932000],[1949190,47932000],[1949190,47932100],[1949000,47932100]];
  const row=['test-survey',[ring],'gable',4.4,2.1,180,2,'10','20'];
  const survey=compileRoofSurvey([row]);
  const outer=ring.map(([lon,lat])=>regionalMercator([lon/1e6,lat/1e6]));
  const mapped={id:'street-id',sourceKey:'mapbox/test',outer,holes:[],kind:'residential',use:'unknown',heightMeters:6,levels:null};
  const tile={buildings:[mapped]};
  const result=applyRoofSurvey(tile,survey);
  const [detail]=result.buildings;
  assert.equal(result.roofSurveyMatches,1);
  assert.equal(detail.id,mapped.id);
  assert.equal(detail.sourceKey,mapped.sourceKey);
  assert.equal(detail.outer,mapped.outer);
  assert.equal(detail.roofSurveyed,true);
  assert.equal(detail.roofMaterial,'tile');
  assert.equal(detail.wallStructure,'stone');
  assert.equal(detail.wallMaterial,undefined);
  assert.equal(detail.heightReference,'eave');
  assert.equal(detail.levels,2);
  assert.equal(applyRoofSurvey(tile,compileRoofSurvey([row,['another-survey',...row.slice(1)]])).roofSurveyMatches,0);
  assert.equal(applyRoofSurvey({buildings:[mapped,{...mapped,id:'neighbor'}]},survey).roofSurveyMatches,0);
  assert.equal(applyRoofSurvey({buildings:[{...mapped,roofHint:'flat'}]},survey).buildings[0].roofHint,'flat');
});

test('a shifted survey of a single dwelling restores its house type and measured storeys',()=>{
  const mappedRing=[[1.951453239,47.930986374],[1.951598078,47.930960315],[1.951569915,47.930891126],[1.951426417,47.930917184]];
  const mapped={id:'house',sourceKey:'mapbox/test',outer:mappedRing.map(regionalMercator),holes:[],
    kind:'residential',use:'unknown',typology:'unknown',heightMeters:4.4,levels:null};
  const row=semoyRoofs.find(row=>row[0]==='BATIMENT0000000117913176');
  const survey=compileRoofSurvey([row]);
  const [detail]=applyRoofSurvey({buildings:[mapped]},survey).buildings;
  assert.equal(detail.id,mapped.id);
  assert.equal(detail.typology,'house');
  assert.equal(detail.levels,2);
  assert.equal(detail.heightMeters,5.97);
  assert.equal(detail.heightReference,'eave');
  const ambiguous=compileRoofSurvey([row,['other-survey',...row.slice(1)]]);
  assert.equal(applyRoofSurvey({buildings:[mapped]},ambiguous).buildings[0].levels,null);
});

test('the surveyed Orléans station keeps its mapped hall and builds both measured vaults',()=>{
  const [record]=orleansStation.stations;
  const survey=compileStationProfiles([record]);
  const station={id:'mapbox/station-hall',featureId:record.featureId,sourceKey:'mapbox/test',kind:'civic',typology:'station',
    use:'transport',heightMeters:20,levels:null,outer:record.outline.map(regionalMercator),holes:[]};
  const neighbour={...station,id:'mapbox/adjacent-building',featureId:'123'};
  const [ordinary]=compileRoofSurvey([['another-roof',[record.outline.map(p=>p.map(c=>Math.round(c*1e6)))],
    'flat',14,0,null,null,null]]);
  assert.equal(applyRoofSurvey({buildings:[station]},[ordinary,...survey]).buildings[0].roofHint,'barrel');
  const result=applyRoofSurvey({buildings:[station,neighbour]},survey,'station-survey-v1');
  const [refined,untouched]=result.buildings;
  assert.equal(untouched,neighbour);
  assert.equal(result.roofSurveyRevision,'station-survey-v1');
  assert.equal(result.stationMatches,1);
  assert.deepEqual(refined.outer,record.hallOutline.map(regionalMercator));
  assert.equal(refined.id,station.id);
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.90472,47.90782,0),19);
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),32);
  const packet=buildBuildingPacket(terrain,[refined],source);
  validateBuildingPacket(packet,terrain);
  const [building]=packet.buildings;
  assert.equal(building.floors,1);
  assert.equal(building.roofStyle,'barrel');
  assert.equal(building.wallMaterial,'glass');
  assert.equal(building.stationEntrances.length,record.entrances.length);
  assert.equal(new Set(building.stationEntrances.filter(entry=>entry.forecourt).map(entry=>entry.edge)).size,1);
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  view.deferInteriors=true;
  const cell={root:new Group(),resources:new Set(),packet:terrain};
  const facade=view.stage(cell,packet);
  assert.equal(facade.doors.length,record.entrances.length);
  assert.ok(facade.doors.every(door=>door.sliding&&door.glass));
  const [room]=facade.doors.filter(door=>door.room);
  assert.ok(room);
  const physics=new TerrainPhysics([terrain],terrain.anchor);
  const openings=new Map([[building.id,facade.doors.map(door=>door.collision)]]);
  assert.ok(physics.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,packet,undefined,undefined,openings)));
  const layer=new DoorLayer();
  layer.restore(facade.doors.slice(1).map(door=>door.id));
  const handle=layer.add(cell,facade.doors,physics);
  assert.ok(handle);
  const travel=portal=>{
    const {hinge,dx,dz,width,floor}=portal;
    const foot=[hinge[0]+dx*width/2+dz*1.1,floor+.015,hinge[2]+dz*width/2-dx*1.1];
    const [x,,z]=physics.move({foot,up:[0,1,0],height:1.75,radius:.28},[-dz*2.2,0,dx*2.2]).position;
    return (x-hinge[0])*dz-(z-hinge[2])*dx;
  };
  assert.ok(travel(facade.doors[0])>0);
  for(const door of handle.doors.slice(1)){
    assert.equal(door.room,room);
    assert.ok(travel(door.plan)<0,door.plan.id);
  }
  layer.release(handle);
  layer.dispose();
  physics.dispose();
  view.remove(facade);
  assert.deepEqual(building.roofProfile,record.profile);
  assert.ok(building.roofProfile[6]>.95&&building.roofProfile[11]<.8&&building.roofProfile[16]>.95);
  const [roof]=buildingRoofFaces(building,building.baseY+building.height);
  const projectedArea=points=>Math.abs(points.reduce((sum,[x,,z],i)=>{
    const [u,,v]=points[(i+1)%points.length];
    return sum+x*v-z*u;
  },0))*.5;
  assert.ok(roof.walls.length>8);
  assert.ok(Math.abs(roof.surface.reduce((sum,face)=>sum+projectedArea(face),0)-projectedArea(building.outer))<.001);
});

test('classified compound roof heights can refine two mapped shells inside one survey outline',()=>{
  const outline=(west,east)=>[[west,47932000],[east,47932000],[east,47932180],[west,47932180]];
  const ring=outline(1949000,1949440);
  const heights=Uint8Array.from({length:48},(_,i)=>[72,84,93,76,71,91,85,72][i%8]);
  const row=['joined-survey',[ring],null,null,null,null,null,null,null,null,null,1,null,
    [[19490000,479321800,19494400,479320000],8,6,Buffer.from(heights).toString('base64')]];
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.9492,47.93209,0),19);
  const source=syntheticElevation('flat');
  const terrain=buildTerrainCell(address,new TerrainSampler(source),16);
  const shells=[[1949020,1949220],[1949230,1949430]].map(([west,east],i)=>({id:`shell-${i}`,sourceKey:'fixture',
    outer:outline(west,east).map(([lon,lat])=>regionalMercator([lon/1e6,lat/1e6])),holes:[],kind:'residential',
    heightMeters:6.7,levels:2}));
  const fixture={buildings:shells,buildingBytes:900,decodedBytes:4500};
  const survey=compileRoofSurvey([row]);
  const result=applyRoofSurvey(fixture,survey,'survey-v2');
  assert.equal(result.compoundRoofMatches,2);
  assert.equal(result.roofSurveyRevision,'survey-v2');
  assert.strictEqual(result.buildings[0].surveyedRoofHeights,result.buildings[1].surveyedRoofHeights);
  assert.equal(result.buildingBytes,900+128+48+2*16);
  assert.equal(result.decodedBytes,4500+128+48+2*16);
  assert.equal(applyRoofSurvey(fixture,compileRoofSurvey([row,['competing',...row.slice(1)]])).compoundRoofMatches,0);
  assert.equal(applyRoofSurvey({buildings:[{...shells[0],roofHint:'flat'}]},survey).compoundRoofMatches,0);
  const plain=buildBuildingPacket(terrain,shells,source);
  const enriched=buildBuildingPacket(terrain,result.buildings,source);
  validateBuildingPacket(enriched,terrain);
  assert.ok(enriched.buildings.length);
  for(const building of enriched.buildings){
    const previous=plain.buildings.find(b=>b.id===building.id);
    assert.ok(building.roofFitted);
    assert.ok(['gable','hip','shed'].includes(building.roofStyle));
    assert.ok(building.roofHeight>.6);
    assert.equal(building.height,previous.height);
    assert.equal(building.floors,previous.floors);
    assert.equal(building.entryEdge,previous.entryEdge);
  }
});

test('classified roof heights recover missing facade height on compact buildings',()=>{
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19),n=2**address.level;
  const center=[(address.x+.5)/n,(address.y+.5)/n],[mx,my]=metricAt(center);
  const point=([x,z])=>[center[0]+x/mx,center[1]+z/my];
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),16);
  const footprint={id:'compact-roof',sourceKey:'fixture',kind:'residential',heightMeters:5.3,levels:null,holes:[],
    outer:[[-10,-6],[10,-6],[10,6],[-10,6]].map(point)};
  const [unmeasured]=buildBuildingPacket(terrain,[footprint],source).buildings;
  const build=(heightAt)=>{
    const columns=21,rows=13;
    const heights=Uint8Array.from({length:columns*rows},(_,i)=>
      Math.round(10*heightAt(i%columns-10,Math.floor(i/columns)-6)));
    const packet=buildBuildingPacket(terrain,[{...footprint,surveyedRoofHeights:{
      bounds:[...point([-10,-6]),...point([10,6])],columns,rows,heights}}],source);
    validateBuildingPacket(packet,terrain);
    return packet.buildings[0];
  };
  const highRoof=(z)=>6.1+2.7*(1-Math.abs(z)/6);
  const single=build((_,z)=>highRoof(z));
  assert.equal(single.roofStyle,'gable');
  assert.ok(Math.abs(single.height-6.1)<.25);
  assert.ok(Math.abs(single.roofHeight-2.7)<.35);
  assert.equal(facadeLevels(single,single.height,'residential').rows,2);
  assert.equal(single.baseY,unmeasured.baseY);

  const compound=build((x,z)=>x< -3?3.2:highRoof(z));
  assert.equal(compound.roofStyle,'gable');
  assert.equal(compound.storeyStep?.lowerRoof?.style,'flat');
  assert.ok(Math.abs(compound.storeyStep.height-3.2)<.3);
  assert.equal(compound.floors,2);
  assert.equal(compound.baseY,unmeasured.baseY);
});

test('a surveyed low wing shares the ground floor while upper slabs and walls fit the main volume',()=>{
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19),n=2**address.level;
  const center=[(address.x+.5)/n,(address.y+.5)/n],[mx,my]=metricAt(center);
  const point=([x,z])=>[center[0]+x/mx,center[1]+z/my];
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),16);
  const heights=Uint8Array.from({length:120},(_,i)=>i%12<5?36:i%12===5?49:94);
  const shell={id:'shop-wing',sourceKey:'fixture',kind:'residential',groundFloorUse:'retail',heightMeters:6.7,levels:2,holes:[],
    outer:[[-10,-6],[10,-6],[10,6],[1,6]].map(point),
    surveyedRoofHeights:{bounds:[...point([-10,-6]),...point([10,6])],
      columns:12,rows:10,heights}};
  const packet=buildBuildingPacket(terrain,[shell],source);
  validateBuildingPacket(packet,terrain);
  const [building]=packet.buildings, step=building.storeyStep;
  assert.ok(step);
  const {lower,upper}=splitStoreyStep(building.outer,step);
  const area=ring=>Math.abs(ring.reduce((sum,[x,,z],i)=>{
    const [u,,v]=ring[(i+1)%ring.length];return sum+x*v-z*u;
  },0))*.5;
  assert.ok(Math.abs(area(lower.ring)+area(upper.ring)-area(building.outer))<1e-8);
  const middle=ring=>ring.reduce(([x,z],p)=>[x+p[0]/ring.length,z+p[2]/ring.length],[0,0]);
  const [lx,lz]=middle(lower.ring),[ux,uz]=middle(upper.ring);
  const levels=facadeLevels(building,building.height,'retail'),floor=building.baseY+.018,elevation=building.baseY+step.height+.018;
  assert.equal(step.height,levels.first);
  assert.ok(insideBuildingLevel(lx,floor,lz,building));
  assert.ok(!insideBuildingLevel(lx,elevation,lz,building));
  assert.ok(insideBuildingLevel(ux,elevation,uz,building));
  const compact={...shell,id:'low-eaves',use:'residential',groundFloorUse:'residential',
    heightMeters:minimumFacadeHeight(2),
    outer:[[-10,-6],[10,-6],[10,6],[-10,6]].map(point),
    surveyedRoofHeights:{...shell.surveyedRoofHeights,heights:Uint8Array.from(heights,h=>h===36?26:h===49?39:65)}};
  const narrow=buildBuildingPacket(terrain,[compact],source);
  assert.ok(narrow.buildings[0].storeyStep);
  assert.ok(Math.abs(narrow.buildings[0].storeyStep.height-minimumFacadeHeight(1))<1e-8);
  validateBuildingPacket(narrow,terrain);

  const z=Math.max(...building.outer.map(p=>p[2]));
  const anchor=(x,y,inset)=>[ux+x-.75,y,z+inset];
  const interior=planInterior(building,{at:anchor,width:1.5,floor,ceiling:floor+levels.roomHeight,use:'retail',levels,stairBudget:420});
  assert.ok(interior.stairs&&interior.upperFloors.length);
  assert.ok(interior.upperFloors.every(([x])=>x>lx));
  assert.ok(interior.floors.some(([x])=>x<lx));

  const physics=new TerrainPhysics([terrain],terrain.anchor);
  physics.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,packet));
  const move=(x,y,z,dx)=>physics.move({foot:[x,y,z],up:[0,1,0],height:1.8,radius:.30},[dx,0,0]).position[0];
  const delta=lx-ux;
  assert.ok(Math.abs(move(ux,floor,lz,delta)-lx)<.03,'no partition at the ground floor');
  assert.ok(move(ux,elevation,lz,delta)>lx+1,'the new upper wall blocks access above the low wing');
  const west=Math.min(...building.outer.map(p=>p[0]));
  assert.ok(move(lx,elevation,lz,west-lx-1)<west-.9,'the former tall exterior wall leaves no phantom obstacle');
  physics.dispose();
});

test('noisy roof samples keep a gable aligned to the long exterior walls',()=>{
  const [u,v]=regionalMercator([1.95,47.93]);
  const outer=[[0,0,0],[18,0,0],[18,0,9],[0,0,9]];
  const coords=outer.map(([x,,z])=>[u+x*1e-8,v+z*1e-8]);
  const heights=Uint8Array.from({length:13*9},(_,i)=>60+Math.round(30*(1-Math.abs(Math.floor(i/13)-4)/4)));
  heights[2*13+3]=155;
  const footprint={outer:coords,holes:[],kind:'residential',typology:'house',surveyedRoofHeights:{
    bounds:[u,v,...coords[2]],columns:13,rows:9,heights}};
  const roof=fitSurveyRoof(footprint,outer,6,'loire',null);
  assert.equal(roof.roofStyle,'gable');
  assert.ok(roof.roofHeight>2.45&&roof.roofHeight<3.35);
  assert.equal(roof.roofDirectionDegrees%180,0);
  const panels=fittedRoofFaces({...roof,outer},6);
  assert.ok(panels.surface.flat().every(([,y])=>y<=6+roof.roofHeight+1e-8));
  assert.deepEqual(fitSurveyRoof({...footprint,roofHint:'gable'},outer,6,'loire',null),roof);
  assert.equal(fitSurveyRoof({...footprint,roofHint:'gable',roofDirectionDegrees:90},outer,6,'loire',null),null);
  assert.equal(fitSurveyRoof({...footprint,roofHint:'flat'},outer,6,'loire',null),null);
});

test('facade-only matches preserve massing and explicit finishes',()=>{
  const ring=[[1949000,47932000],[1949190,47932000],[1949190,47932100],[1949000,47932100]];
  const outline=ring.map(([lon,lat])=>regionalMercator([lon/1e6,lat/1e6]));
  const footprint={id:'facade-only',sourceKey:'mapbox/test',outer:outline,holes:[],kind:'residential',
    use:'residential',levels:2,heightMeters:6};
  const rows=compileRoofSurvey([['survey',[ring],null,null,null,null,1,null,'concrete',1984]]);
  const result=applyRoofSurvey({buildings:[footprint]},rows);
  const [detail]=result.buildings;
  assert.equal(result.roofSurveyMatches,0);
  assert.equal(result.facadeSurveyMatches,1);
  assert.equal(detail.heightMeters,6);
  assert.equal(detail.levels,2);
  assert.equal(detail.regionCode,undefined);
  assert.equal(detail.constructionYear,1984);
  const local=[[[0,0,0],[12,0,0],[12,0,6],[0,0,6]]];
  const style=building=>buildingVisualStyle(building,outline[0],local,0,0,6);
  const old=style(footprint), updated=style(detail);
  assert.equal(updated.height,old.height);
  assert.equal(updated.roofStyle,old.roofStyle);
  assert.equal(updated.roofHeight,old.roofHeight);
  assert.equal(updated.wallMaterial,'plaster');
  assert.equal(updated.wallMaterialAuthority,'estimated');
  assert.equal(style({...detail,wallMaterial:'brick'}).wallMaterial,'brick');
  const [ambiguous]=applyRoofSurvey({buildings:[footprint]},[...rows,{...rows[0],id:'another'}]).buildings;
  assert.equal(ambiguous,footprint);
});

test('published roof packs keep the complete ordered observations on either side of every tile boundary',()=>{
  const scale=2**16;
  for(const rows of [semoyRoofs,loireRoofs,combleuxRoofs.observations]){
    const all=compileRoofSurvey(rows);
    const forTile=(observations,x,y)=>observations.filter(({bounds:[w,n,e,s]})=>
      x>=Math.floor(w*scale)&&x<=Math.floor(e*scale)&&y>=Math.floor(n*scale)&&y<=Math.floor(s*scale));
    const expectedKeys=new Set();
    for(const {bounds:[w,n,e,s]} of all){
      for(let y=Math.floor(n*scale);y<=Math.floor(s*scale);y++)
        for(let x=Math.floor(w*scale);x<=Math.floor(e*scale);x++)expectedKeys.add(`${x}/${y}`);
    }
    for(const single of [true,false]){
      const actualKeys=new Set();
      for(const {rows:local,cells} of packRoofRows(rows,single).values()){
        for(const [key,refs] of Object.entries(cells)){
          const [x,y]=key.split('/').map(Number);
          assert.ok(!actualKeys.has(key));
          actualKeys.add(key);
          assert.deepEqual(compileRoofSurvey(refs.map(index=>local[index])),forTile(all,x,y));
        }
      }
      assert.deepEqual(actualKeys,expectedKeys);
    }
  }
});

test('both Loire banks borrow one catalog and keep only their local roof observations',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async()=>Response.json(loireRoofs));
  const address=([lon,lat])=>{
    const [u,v]=regionalMercator([lon,lat]);
    return {z:16,x:Math.floor(u*2**16),y:Math.floor(v*2**16)};
  };
  assert.equal(loadRoofSurvey(address([2,48])),null);
  const [north,south]=await Promise.all([
    loadRoofSurvey(address([1.90741,47.89831])),loadRoofSurvey(address([1.905,47.8935])),
  ]);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(north.revision,south.revision);
  for(const bank of [north,south]){
    assert.ok(bank.observations.length>50&&bank.observations.length<loireRoofs.length/3);
    assert.ok(bank.observations.some(observation=>observation.roofHint==='gable'));
    assert.ok(bank.observations.some(observation=>observation.totalHeight>1.8));
  }
  const observation=south.observations.find(row=>row.totalHeight>1.8);
  const original={id:'saved-building',sourceKey:'mapbox/test',outer:observation.rings[0],
    holes:observation.rings.slice(1),heightMeters:null,roofHint:'hip',levels:2,roofMaterial:'slate'};
  const result=applyRoofSurvey({buildings:[original]},[observation],south.revision);
  assert.equal(result.roofSurveyRevision,south.revision);
  assert.equal(result.heightSurveyMatches,1);
  const [building]=result.buildings;
  assert.equal(building.id,original.id);
  assert.equal(building.heightMeters,observation.totalHeight);
  assert.equal(building.heightReference,'total');
  assert.equal(building.roofHint,original.roofHint);
  assert.equal(building.roofMaterial,original.roofMaterial);
  const generic={...original,roofHint:undefined,heightMeters:15};
  const laser={...observation,lidarHeight:true};
  assert.equal(applyRoofSurvey({buildings:[generic]},[laser]).buildings[0].heightMeters,observation.totalHeight);
  assert.equal(applyRoofSurvey({buildings:[{...generic,roofHint:'hip'}]},[laser]).buildings[0].heightMeters,15);
});

test('Combleux streams one retried roof survey and keeps the measured asymmetric cross-section',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',async url=>{
    assert.ok(url.pathname.endsWith('/combleux-roofs.json'));
    return fetch.mock.callCount()===0?new Response(null,{status:503}):Response.json(combleuxRoofs);
  });
  const [west,east]=await Promise.all([
    loadRoofSurvey({z:16,x:33129,y:22808}),loadRoofSurvey({z:16,x:33130,y:22808}),
  ]);
  assert.equal(fetch.mock.callCount(),2);
  assert.equal(west.revision,east.revision);
  assert.equal(west.revision,'ign-combleux-roofs-v2');
  const fitted=west.observations.find(row=>row.id==='BATIMENT0000000208781980');
  assert.equal(fitted.roofHint,'gable');
  assert.ok(fitted.roofSection[0]>.7&&fitted.roofSection[1]>.6);
  assert.ok(east.observations.some(observation=>observation.totalHeight>1.8));
  const outline=fitted.rings[0];
  const footprint={id:'mapped-house',sourceKey:'mapbox/test',outer:outline,holes:fitted.rings.slice(1),kind:'residential',
    use:'residential',heightMeters:null,levels:null};
  const result=applyRoofSurvey({buildings:[footprint]},west.observations,west.revision);
  assert.equal(result.buildings[0].roofSection,fitted.roofSection);
  assert.equal(result.buildings[0].id,footprint.id);
  const slope=[[0,0,0],[8,0,0],[8,0,6],[0,0,6]];
  const style=buildingVisualStyle(result.buildings[0],outline[0],[slope],0,0,6);
  const levels=facadeLevels(style,style.height,'residential');
  assert.ok(portalDimensions(0,levels.roomHeight,1.3,.93,'residential',false));
  assert.ok(Math.abs((style.height+style.roofHeight)-(fitted.eave+fitted.roofHeightMeters))<1e-8);
  assert.ok(Math.abs((style.height+style.roofSection[1]*style.roofHeight)-
    (fitted.eave+fitted.roofSection[1]*fitted.roofHeightMeters))<1e-8);
});

test('fitted asymmetric gable panels reach the measured ridge and the higher eave',()=>{
  const roof=fittedRoofFaces({outer:[[0,0,0],[8,0,0],[8,0,6],[0,0,6]],roofStyle:'gable',
    roofAuthority:'surveyed',roofHeight:2,roofDirectionDegrees:180,roofSection:[.32,.42]},5);
  const points=roof.surface.flat();
  assert.ok(points.some(([,y,z])=>Math.abs(y-7)<1e-8&&Math.abs(z-1.92)<1e-8));
  assert.ok(points.some(([,y,z])=>Math.abs(y-5.84)<1e-8&&Math.abs(z-6)<1e-8));
  assert.ok(roof.walls.some(face=>face.every(([,y,z])=>y>=5-1e-8&&Math.abs(z-6)<1e-8)));
});

test('fitted roof panels cover a notched outline and leave its courtyard open',()=>{
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} vs ${b}`);
  const outer=[[0,0,0],[9,0,0],[9,0,3],[8,0,3],[8,0,6],[0,0,6]];
  const holes=[[[2,0,1],[2,0,2],[4,0,2],[4,0,1]]];
  const polygonArea=points=>Math.abs(points.reduce((sum,[x,,z],i)=>{
    const [u,,v]=points[(i+1)%points.length];
    return sum+x*v-z*u;
  },0))*.5;
  for(const roofStyle of ['gable','hip','shed','half-hip','gambrel','saltbox','butterfly','sawtooth','barrel']){
    const result=fittedRoofFaces({outer,holes,roofStyle,roofAuthority:'surveyed',roofHeight:2.1,roofDirectionDegrees:180},5);
    near(result.surface.reduce((sum,panel)=>sum+polygonArea(panel),0),polygonArea(outer)-polygonArea(holes[0]));
    near(Math.max(...result.surface.flat().map(point=>point[1])),7.1);
    assert.ok(result.surface.every(panel=>panel.every(point=>point[1]>=5)));
    assert.ok(result.walls.length>0);
  }
});

test('a sawtooth uses separate glazed risers on both sides of a courtyard',()=>{
  const outer=[[0,0,0],[12,0,0],[12,0,14],[0,0,14]];
  const holes=[[[5,0,6],[5,0,8],[7,0,8],[7,0,6]]];
  const roof=fittedRoofFaces({outer,holes,roofStyle:'sawtooth',roofHeight:2,roofDirectionDegrees:180},5);
  assert.equal(roof.clerestories.length,2);
  assert.ok(roof.clerestories.every(face=>face.every(([x,y,z])=>
    Math.abs(z-7)<1e-8 && (x<=5+1e-8||x>=7-1e-8) && (y===5||y===7))));
  const alongBottom=roof.walls.filter(face=>face.every(([,y,z])=>Math.abs(z-6)<1e-8));
  assert.ok(alongBottom.length>0);
});

test('Semoy nave aligns to its long walls and its measured spire belongs to a separate volume',()=>{
  const [survey]=compileRoofSurvey(semoyRoofs.filter(row=>row[0]==='BATIMENT0000000316835819'));
  const [outer]=survey.rings;
  const [mx,mz]=metricAt(outer[0]);
  const local=outer.map(([u,v])=>[(u-outer[0][0])*mx,0,(v-outer[0][1])*mz]);
  const footprint={...normalizeBuildingProperties({type:'church',height:4,iso_3166_2:'FR-CVL'}),
    id:'semoy-church',sourceKey:'fixture',outer,holes:[],surveyedRoofHeights:survey.heights};
  const style=buildingVisualStyle(footprint,outer[0],[local],0,0,13);
  assert.equal(style.roofAuthority,'surveyed');
  assert.equal(style.roofStyle,'gable');
  assert.ok(Math.abs((style.roofDirectionDegrees+5)%180-5)<5);
  assert.ok(style.height>4&&style.height+style.roofHeight>11&&style.height+style.roofHeight<13);
  assert.ok(style.roofTower&&style.roofTower.peak>21&&style.roofTower.width>=3);
  const roof=fittedRoofFaces({...style,outer:local},style.height);
  assert.equal(Math.max(...roof.surface.flat().map(p=>p[1])),style.roofTower.peak);
  assert.equal(roof.towerOpenings.length,4);
  const other=buildingVisualStyle({...footprint,church:undefined},outer[0],[local],0,0,13);
  assert.equal(other.roofTower,undefined);
});

test('a measured L-shaped building keeps both roof orientations and its ground-floor plan',()=>{
  const [u0,v0]=regionalMercator([1.9502,47.9318]);
  const [mx,mz]=metricAt([u0,v0]), uv=([x,z])=>[u0+x/mx,v0+z/mz];
  const local=[[0,0,0],[24,0,0],[24,0,9],[9,0,9],[9,0,24],[0,0,24]];
  const outer=local.map(([x,,z])=>uv([x,z]));
  const heights=new Uint8Array(25*25);
  for(let row=0;row<25;row++)for(let col=0;col<25;col++){
    const z=row+.15,x=col+.15;
    if(x>=23.85||z>=23.85||z>=9&&x>=9)continue;
    const across=z<9?z:x, rise=z<9?2.4:3.4;
    heights[row*25+col]=Math.round(10*(4+rise*(1-Math.abs(across-4.5)/4.5)));
  }
  const surveyedRoofHeights={bounds:[...uv([.15,.15]),...uv([24.15,24.15])],columns:25,rows:25,heights};
  const footprint={id:'measured-wings',sourceKey:'fixture',kind:'residential',typology:'house',heightMeters:4,levels:1,outer,holes:[]};
  const scheme=new MercatorCellScheme();
  const address=scheme.getCellAt(geodeticDegrees(1.95034,47.93171,0),19);
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),32);
  const baseline=buildBuildingPacket(terrain,[footprint],source).buildings[0];
  const packet=buildBuildingPacket(terrain,[{...footprint,surveyedRoofHeights}],source);
  validateBuildingPacket(packet,terrain);
  const [building]=packet.buildings;
  assert.ok(building.roofWings);
  const [a,b]=building.roofWings.wings;
  assert.equal(a.style,'gable'); assert.equal(b.style,'gable');
  assert.ok(Math.abs(Math.cos((a.direction-b.direction)*Math.PI/180))<.05);
  for(const field of ['outer','height','entryEdge','entryFraction','baseY','floors'])
    assert.deepEqual(building[field],baseline[field]);
  const surface=buildingRoofFaces(building,building.height);
  assert.equal(surface.length,2);
  const area=points=>Math.abs(points.reduce((sum,[x,,z],i)=>{
    const [u,,v]=points[(i+1)%points.length];
    return sum+x*v-z*u;
  },0))*.5;
  const covered=surface.flatMap(part=>part.surface).reduce((sum,panel)=>sum+area(panel),0);
  assert.ok(Math.abs(covered-area(building.outer))<1e-5);
  assert.ok(surface.some(part=>part.boundary.length>2));
  assert.equal(buildingRoofFaces({...building,roofWings:undefined},building.height)?.length,1);
});

test('crossing roof profiles close the exposed strip on each side of the join',()=>{
  const outer=[[0,0,0],[15,0,0],[15,0,6],[9,0,6],[9,0,14],[0,0,14]];
  const roofWings={start:[3,0],end:[5,8/14],wings:[
    {style:'gable',direction:90,eave:0,rise:3},
    {style:'flat',direction:0,eave:1.5,rise:0}
  ]};
  const [a,b]=buildingRoofFaces({outer,roofWings},4);
  const bands=[a,b].map(part=>part.walls.filter(face=>face.every(([,y,z])=>Math.abs(z-6)<1e-8&&y>=4)));
  assert.ok(bands[0].some(face=>face.some(([,y])=>y>6)));
  assert.ok(bands[1].some(face=>face.some(([,y])=>y<5.5)));
  assert.ok(bands.flat().every(face=>face.length===3||face.length===4));
});

test('a surveyed low appentis keeps its downhill direction and its playable doorway',()=>{
  const [u,v]=regionalMercator([1.9502,47.9318]);
  const [mx,mz]=metricAt([u,v]), uv=([x,z])=>[u+x/mx,v+z/mz];
  const outer=[[0,0],[24,0],[24,9],[9,9],[9,16],[0,16]].map(uv);
  const columns=25,rows=17;
  const heights=Uint8Array.from({length:columns*rows},(_,i)=>{
    const x=(i%columns)*.96+.12,z=Math.floor(i/columns)*.94+.23;
    if(x>=24||z>=16||z>=9&&x>=9)return 0;
    return Math.round(10*(z<9 ? 4.2+2.6*(1-Math.abs(z-4.5)/4.5) : 2.64+.57*(16-z)/7));
  });
  const footprint={id:'appentis-house',sourceKey:'fixture',kind:'residential',typology:'house',heightMeters:3.4,levels:1,
    outer,holes:[],entryEdge:0,
    surveyedRoofHeights:{bounds:[...uv([.12,.23]),...uv([.12+24*.96,.23+16*.94])],columns,rows,heights}};
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95034,47.93174,0),19);
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),32);
  const packet=buildBuildingPacket(terrain,[footprint],source);
  validateBuildingPacket(packet,terrain);
  const [building]=packet.buildings;
  const peak=building.height+building.roofHeight;
  assert.ok(building.height>=minimumFacadeHeight(1)&&building.height<2.8);
  assert.ok(peak>6.5&&peak<7);
  const [appentis,main]=building.roofWings.wings;
  assert.equal(appentis.style,'shed');
  assert.ok(appentis.rise>.35&&appentis.rise<.65);
  assert.ok(Math.abs(appentis.direction-180)<1);
  assert.equal(main.style,'gable');
  const faces=buildingRoofFaces(building,building.baseY+building.height);
  assert.ok(faces.every(part=>part.surface.length&&part.boundary.length>=2));
  const [, , joinZ]=wallStationPoint(building.outer,building.roofWings.start);
  assert.ok(faces.flatMap(part=>part.walls).some(face=>face.length===4&&
    face.every(([,y,z])=>Math.abs(z-joinZ)<.001&&y>building.baseY+3)));
  const portal=planHouseFacades(building).walls[0].find(o=>o.kind==='entry');
  assert.ok(portal.dimensions.lintel<building.height);
});

test('a commercial terrace turns a corner around the surveyed upper roof',()=>{
  const [u,v]=regionalMercator([1.9502,47.9318]);
  const [mx,mz]=metricAt([u,v]), uv=([x,z])=>[u+x/mx,v+z/mz];
  const columns=25,rows=26;
  const heights=Uint8Array.from({length:columns*rows},(_,i)=>{
    const x=i%columns,z=Math.floor(i/columns);
    if(x>=11&&z>=10)return Math.round(67+34*Math.max(0,1-Math.abs(x-17.5)/6.5));
    return 37;
  });
  const footprint={id:'corner-terrace',sourceKey:'fixture',kind:'commercial',groundFloorUse:'retail',
    heightMeters:6.7,levels:2,holes:[],outer:[[0,0],[12,0],[20,3],[24,8],[24,24],[21,25],[0,25]].map(uv),
    surveyedRoofHeights:{bounds:[...uv([0,0]),...uv([24,25])],columns,rows,heights}};
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95036,47.93169,0),19);
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),32);
  const packet=buildBuildingPacket(terrain,[footprint],source);
  validateBuildingPacket(packet,terrain);
  const [building]=packet.buildings,step=building.storeyStep;
  assert.ok(step?.corner,'the high volume follows two wall directions');
  const {lower,upper}=splitStoreyStep(building.outer,step);
  assert.equal(upper.edges.filter(edge=>edge===-1).length,2);
  assert.equal(lower.edges.filter(edge=>edge===-1).length,2);
  const at=(x,z)=>[building.outer[0][0]+x,building.outer[0][2]+z];
  const floor=building.baseY+.018,elevation=building.baseY+step.height+.018;
  for(const [x,z] of [[6,17],[16,5]]){
    const [east,south]=at(x,z);
    assert.ok(insideBuildingLevel(east,floor,south,building));
    assert.ok(!insideBuildingLevel(east,elevation,south,building));
  }
  const [east,south]=at(16,17);
  assert.ok(insideBuildingLevel(east,elevation,south,building));
  assert.ok(Math.abs((building.roofDirectionDegrees??0)%180-90)<3);
  const world=new TerrainPhysics([terrain],terrain.anchor);
  world.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,packet));
  const walk=delta=>world.move({foot:[east,elevation,south],up:[0,1,0],height:1.8,radius:.3},delta).position;
  assert.ok(walk([-10,0,0])[0]>east-8);
  assert.ok(walk([0,0,-12])[2]>south-10);
  world.dispose();
});

test('a break in surveyed heights can separate roofs between mapped corners',()=>{
  const [u,v]=regionalMercator([1.9502,47.9318]);
  const [mx,mz]=metricAt([u,v]), uv=([x,z])=>[u+x/mx,v+z/mz];
  const columns=21,rows=24;
  const heights=Uint8Array.from({length:columns*rows},(_,i)=>{
    const x=i%columns,z=Math.floor(i/columns);
    if(z>6&&x>9)return 0;
    return z<11 ? 31 : Math.round(63+20*Math.max(0,1-Math.abs(x-4.5)/4.5));
  });
  const footprint={id:'roof-break',sourceKey:'fixture',kind:'residential',typology:'house',heightMeters:4,levels:1,
    outer:[[0,0],[20,0],[20,6],[9,6],[9,23],[0,23]].map(uv),holes:[],
    surveyedRoofHeights:{bounds:[...uv([0,0]),...uv([20,23])],columns,rows,heights}};
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95033,47.93170,0),19);
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),32);
  const packet=buildBuildingPacket(terrain,[footprint],source);
  validateBuildingPacket(packet,terrain);
  const [building]=packet.buildings;
  assert.ok(building.roofWings);
  assert.ok(building.roofWings.start[1]>0&&building.roofWings.end[1]>0);
  const dz=wallStationPoint(building.outer,building.roofWings.start)[2]-building.outer[0][2];
  assert.ok(dz>8&&dz<14);
  assert.deepEqual(building.roofWings.wings.map(wing=>wing.style).sort(),['flat','gable']);
});

test('a rectangular outline can cover two aligned gables separated by a full storey',()=>{
  const [u,v]=regionalMercator([1.9502,47.9318]);
  const [mx,mz]=metricAt([u,v]), uv=([x,z])=>[u+x/mx,v+z/mz];
  const columns=25,rows=11;
  const heights=Uint8Array.from({length:columns*rows},(_,i)=>{
    const x=i%columns,z=Math.floor(i/columns),rise=1-Math.abs(z-5)/5;
    return Math.round(10*(x<12?3.1+3*rise:6.6+2.8*rise));
  });
  const footprint={id:'two-gables-rectangular',sourceKey:'fixture',kind:'residential',typology:'house',heightMeters:4,levels:null,
    outer:[[0,0],[24,0],[24,10],[0,10]].map(uv),holes:[],
    surveyedRoofHeights:{bounds:[...uv([0,0]),...uv([24,10])],columns,rows,heights}};
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95036,47.93175,0),19);
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),32);
  const packet=buildBuildingPacket(terrain,[footprint],source);
  validateBuildingPacket(packet,terrain);
  const [building]=packet.buildings,step=building.storeyStep;
  assert.ok(step?.lowerRoof,`expected separate roof and storey volumes, got ${JSON.stringify({
    height:building.height, style:building.roofStyle, wings:building.roofWings, floors:building.floors, step,
  })}`);
  assert.equal(step.lowerRoof.style,'gable');
  assert.equal(building.roofStyle,'gable');
  assert.equal(building.floors,2);
  for(const direction of [step.lowerRoof.direction,building.roofDirectionDegrees]){
    assert.ok(Math.abs(Math.sin(direction*Math.PI/180))<.08,'the ridge follows the long walls');
  }
  const localX=building.outer[0][0];
  for(const station of [step.start,step.end]){
    const x=wallStationPoint(building.outer,station)[0]-localX;
    assert.ok(Math.abs(x-12)<1.5,'the cut follows the measured height break');
  }
  const ramp={...footprint,surveyedRoofHeights:{...footprint.surveyedRoofHeights,
    heights:Uint8Array.from(heights,(_,i)=>31+2*(i%columns))}};
  const [unbroken]=buildBuildingPacket(terrain,[ramp],source).buildings;
  assert.equal(unbroken.roofStyle,'shed');
  assert.equal(unbroken.storeyStep,undefined);
  assert.equal(unbroken.roofWings,undefined);
});

test('a gable on an extra storey keeps the lower gable and terrace below the upper floor',()=>{
  const [u,v]=regionalMercator([1.9502,47.9318]);
  const [mx,mz]=metricAt([u,v]), uv=([x,z])=>[u+x/mx,v+z/mz];
  const columns=17,rows=23;
  const heights=Uint8Array.from({length:columns*rows},(_,i)=>{
    const x=i%columns,z=Math.floor(i/columns);
    if(x>7&&z<6)return 32;
    if(x>7&&z<13||x>8)return 0;
    const half=z<13?3.5:4, eave=z<13?3.05:6.5;
    return Math.round(10*(eave+2*Math.max(0,1-Math.abs(x-half)/half)));
  });
  const footprint={id:'independent-eaves',sourceKey:'fixture',kind:'residential',typology:'house',heightMeters:4,levels:null,
    outer:[[0,0],[16,0],[16,6],[7,6],[7,13],[8,13],[8,22],[0,22]].map(uv),holes:[],
    surveyedRoofHeights:{bounds:[...uv([0,0]),...uv([16,22])],columns,rows,heights}};
  const address=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95030,47.93170,0),19);
  const source=syntheticElevation('flat'),terrain=buildTerrainCell(address,new TerrainSampler(source),32);
  const packet=buildBuildingPacket(terrain,[footprint],source);
  validateBuildingPacket(packet,terrain);
  const [building]=packet.buildings, step=building.storeyStep;
  assert.ok(step?.lowerRoof, 'the high eave creates an actual second storey');
  assert.equal(building.floors,2);
  assert.equal(building.roofStyle,'gable');
  assert.ok(Math.abs((building.roofDirectionDegrees??0)%180-90)<2);
  const levels=facadeLevels(building,building.height,'residential');
  assert.equal(levels.first,step.height);
  assert.equal(levels.rows,2);
  const {lower}=splitStoreyStep(building.outer,step);
  const low=lowerStoreyRoof(building,lower.ring);
  assert.deepEqual(low.roofWings?.wings.map(wing=>wing.style).sort(),['flat','gable']);
  const profiles=buildingRoofFaces(low,building.baseY+step.height);
  assert.equal(profiles.length,2);
  assert.ok(profiles.every(p=>p.surface.length>0));
  assert.ok(profiles.flatMap(p=>p.surface.flat()).every(([,y])=>y<building.baseY+building.height));
  const [x,,z]=building.outer[0];
  assert.ok(insideBuildingLevel(x+4,building.baseY+.018,z+5,building));
  assert.ok(!insideBuildingLevel(x+4,building.baseY+step.height+.018,z+5,building));
  assert.ok(insideBuildingLevel(x+4,building.baseY+step.height+.018,z+18,building));
  const sectorId=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95030,47.93170,0),16);
  const relief=buildReliefPreview(source,[{layer:'elevation',
    tile:`15/${Math.floor(sectorId.x/2)}/${Math.floor(sectorId.y/2)}`}]);
  const [sector]=buildSceneryPreview({source,relief,revision:'separate-roof-levels',
    tiles:[{z:16,x:sectorId.x,y:sectorId.y,extent:4096,features:[],buildings:[footprint]}]});
  const {positions,normals}=sector.layers.find(layer=>layer.kind==='buildings');
  const roofPoints=Array.from({length:positions.length/3},(_,i)=>i).filter(i=>normals[i*3+1]>.22)
    .map(i=>positions.slice(i*3,i*3+3));
  const {upper}=splitStoreyStep(building.outer,step);
  const upperProfiles=buildingRoofFaces({...building,outer:upper.ring},building.baseY+building.height);
  for(const {surface} of [...profiles,...upperProfiles]){
    const corners=surface.flat().map(p=>ecefToThreeLocal(threeLocalToEcef(p,terrain.anchor),sector.anchor));
    assert.ok(corners.every(([x,y,z])=>roofPoints.some(p=>Math.hypot(p[0]-x,p[1]-y,p[2]-z)<.10)));
  }
});

test('buffered geometry is held by its source-core owner and retains a rotated ring key',()=>{
  const crossing=rect(4050,1000,4120,1080), duplicate=crossing.map(([u,v])=>[u-4096,v]);
  const t=decodeVectorSnapshot(encodeMvt([crossing]),id,metadata,true);
  const neighbor=decodeVectorSnapshot(encodeMvt([duplicate]),{...id,x:id.x+1},metadata,true);
  const rotated=[crossing[1],crossing[2],crossing[3],crossing[0]];
  assert.equal(t.buildings.length,1);
  assert.equal(neighbor.buildings.length,0);
  assert.equal(decodeVectorSnapshot(encodeMvt([rotated]),id,metadata,true).buildings[0].id,t.buildings[0].id);
  const clipped=decodeVectorSnapshot(encodeMvt([rect(4050,1000,4096,1080)]),id,metadata,true);
  assert.equal(clipped.buildings.length,0);
});

test('buffered copies of one house join across tiles while distinct footprints retain their identity',()=>{
  const left=decodeVectorSnapshot(encodeMvt([rect(4050,1000,4129,1080)],{parts:[
    {id:43,rings:[rect(4010,1120,4080,1200)],props:{type:'building',height:4}},
    {id:42,rings:[rect(4060,1250,4129,1340)],props:{type:'building',height:17,min_height:10}},
  ]}),id,metadata,true);
  const right=decodeVectorSnapshot(encodeMvt([[[-33,1000],[130,1000],[130,1100],[65,1100],
    [65,1080],[-33,1080]]],{parts:[
    {id:42,rings:[rect(80,1440,155,1520)],props:{height:17}},
  ]}),{...id,x:id.x+1},metadata,true);
  const formerLeft=left.buildings.find(building=>building.featureId==='42'&&building.minHeightMeters===undefined);
  const formerRight=right.buildings[0];
  const result=stitchBuildingTiles([left,right]), [west,east]=result;
  assert.deepEqual(stitchBuildingTiles([right,left]),[east,west]);
  assert.deepEqual(west.buildings.map(building=>[building.featureId,building.minHeightMeters]),[['43',undefined],['42',10]]);
  assert.equal(east.buildings.length,2);
  const joined=east.buildings.find(building=>building.id===formerRight.id);
  assert.ok(joined);
  assert.equal(Math.min(...joined.outer.map(([u])=>u)),Math.min(...formerLeft.outer.map(([u])=>u)));
  assert.equal(joined.outer.length,6);
  assert.deepEqual(joined.savedDoorAliases,[`${formerLeft.sourceKey}/${formerLeft.id}`]);
  assert.ok(left.buildings.includes(formerLeft));
});

test('assemble a courtyard split on the tile core even when neither fragment was renderable alone',()=>{
  const left=decodeVectorSnapshot(encodeMvt([[[4000,1000],[4096,1000],[4096,1025],[4070,1025],
    [4070,1075],[4096,1075],[4096,1100],[4000,1100]]]),id,metadata,true);
  const right=decodeVectorSnapshot(encodeMvt([[[0,1000],[120,1000],[120,1100],[0,1100],[0,1075],
    [20,1075],[20,1025],[0,1025]]]),{...id,x:id.x+1},metadata,true);
  assert.equal(left.buildings.length+right.buildings.length,0);
  const buildings=stitchBuildingTiles([left,right]).flatMap(tile=>tile.buildings);
  assert.equal(buildings.length,1);
  assert.equal(buildings[0].outer.length,4);
  assert.equal(buildings[0].holes.length,1);
});

test('a large source envelope replaces its buffered fragments only with a complete tile context',()=>{
  const northWest=rect(3200,3100,4129,4129);
  const northEast=rect(-33,3100,904,4129);
  const southWest=rect(3200,-33,4129,1004);
  const southEast=rect(-33,-33,904,1004);
  const tiles=[northWest,northEast,southWest,southEast].map((ring,index)=>decodeVectorSnapshot(
    encodeMvt([ring],{properties:{type:'retail',height:12}}),
    {...id,x:id.x+index%2,y:id.y+Math.floor(index/2)},metadata,true));
  assert.equal(tiles.flatMap(tile=>tile.buildings).length,4);
  assert.deepEqual(stitchBuildingTiles(tiles.slice(0,3)),tiles.slice(0,3));
  const dropped={...tiles[3],buildingBytes:0,buildings:[],buildingFragments:undefined};
  const incomplete=[...tiles.slice(0,3),dropped];
  assert.deepEqual(stitchBuildingTiles(incomplete),incomplete);
  const assembled=stitchBuildingTiles(tiles);
  const [building]=assembled.flatMap(tile=>tile.buildings);
  assert.equal(assembled.flatMap(tile=>tile.buildings).length,1);
  assert.deepEqual(stitchBuildingTiles([...tiles].reverse()),[...assembled].reverse());
  assert.equal(building.heightMeters,12);
  const scale=2**id.z;
  assert.deepEqual(building.outer.map(([u,v])=>[(u*scale-id.x)*4096,(v*scale-id.y)*4096]).sort(),
    rect(3200,3100,5000,5100).sort());
  const boundaryContext=new Map([[`${dropped.x}/${dropped.y}`,tiles[3]]]);
  const fromBudgetedTiles=stitchBuildingTiles(incomplete,boundaryContext).flatMap(tile=>tile.buildings);
  assert.equal(fromBudgetedTiles.length,1);
  assert.deepEqual(fromBudgetedTiles[0].outer,building.outer);
  assert.equal(fromBudgetedTiles[0].id,building.id);
});

test('bad building geometry fails independently and optional readers leave roads available',()=>{
  const bytes=encodeMvt([outer,hole],{bad:true}), t=decodeVectorSnapshot(bytes,id,metadata,true);
  assert.equal(t.buildingError,'BUILDING_MVT_DECODE');
  assert.equal(t.buildings.length,0);
  assert.ok(t.environment&&t.features.length>0);
  assert.equal(decodeVectorSnapshot(bytes,id,metadata,false).buildings,undefined);
});

test('cartographic building distinguishes apartment form, residential use and retail frontage',()=>{
  const properties={building:'apartments','building:use':'residential',ground_floor_use:'retail',
    'roof:shape':'mansard','roof:direction':'NW','roof:height':'2.75 m','roof:material':'slate',
    'building:material':'brick',height:'12,5 m',height_reference:'eave',levels:3};
  const [b]=decodeVectorSnapshot(encodeMvt([outer],{properties}),id,metadata,true).buildings;
  assert.equal(b.typology,'apartment');
  assert.equal(b.use,'residential');
  assert.equal(b.groundFloorUse,'retail');
  assert.equal(b.roofHint,'mansard');
  assert.equal(b.roofDirectionDegrees,315);
  assert.equal(b.roofHeightMeters,2.75);
  assert.equal(b.roofMaterial,'slate');
  assert.equal(b.wallMaterial,'brick');
  assert.equal(b.heightMeters,12.5);
  assert.equal(b.heightReference,'eave');
  assert.equal(normalizeBuildingProperties({type:'yes'}).use,'unknown');
  assert.equal(normalizeBuildingProperties({usage_1:'Résidentiel',type:'school'}).use,'residential');
  assert.equal(normalizeBuildingProperties({type:'school'}).use,'education');
  assert.equal(normalizeBuildingProperties({type:'apartments',amenity:'cafe'}).use,'residential');
  assert.equal(normalizeBuildingProperties({type:'apartments',amenity:'cafe'}).groundFloorUse,'retail');
  assert.equal(normalizeBuildingProperties({facade_material:'46',roof_material:'02'}).wallMaterial,'brick');
  assert.equal(normalizeBuildingProperties({facade_material:'46',roof_material:'02'}).roofMaterial,'slate');
  assert.equal(normalizeBuildingProperties({roof_direction:-20,roof_shape:'unmapped'}).roofHint,undefined);
  assert.equal(normalizeBuildingProperties({'roof:shape':'half-hipped','roof:angle':'42,5°'}).roofHint,'half-hip');
  assert.equal(normalizeBuildingProperties({'roof:angle':'42,5°'}).roofPitchDegrees,42.5);
  assert.equal(normalizeBuildingProperties({'roof:angle':'45 ft'}).roofPitchDegrees,undefined);
  assert.equal(normalizeBuildingProperties({type:'mosque'}).church,undefined);
});

test('batched facade and roof render the normalized loading bay and downhill slope',()=>{
  const resources=new Set();
  const view=new BuildingView({resources,own(resource){resources.add(resource);}},false);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const building={id:'test',sourceKey:'fixture',outer:[[0,0,0],[12,0,0],[12,0,8],[0,0,8]],holes:[],
    baseY:.03,height:8,roofHeight:2,floors:2,kind:'industrial',typology:'warehouse',use:'industrial',
    groundFloorUse:'loading',wallMaterial:'brick',roofMaterial:'metal',roofStyle:'shed',roofDirectionDegrees:90,
    profile:'modern',wallColor:0xad7e67,roofColor:0x6d7b7d,trimColor:0xf5efdf,entryEdge:0};
  const stage = b => view.stage(cell,{terrainSourceId:'fixture',buildings:[b]});
  const handle=stage(building);
  const {geometry,stats}=handle;
  const finish=geometry.getAttribute('buildingFinish');
  const pos=geometry.getAttribute('position');
  assert.ok(finish.array.includes(11));
  assert.ok(finish.array.includes(6));
  assert.ok(stats.detailedBays>0&&stats.detailedBays<=120);
  assert.ok(Math.abs(geometry.boundingBox.max.y-10.03)<.001);
  assert.ok(Array.from(finish.array).every((name,i)=>name!==8||pos.getX(i)<.001||pos.getY(i)<8.031));
  view.remove(handle);
  const shop=stage({...building,groundFloorUse:'retail'});
  assert.ok(!shop.geometry.getAttribute('buildingFinish').array.includes(11));
  assert.ok(shop.stats.triangles>stats.triangles);
  view.remove(shop);
  assert.equal(resources.size,0);
});

test('playable entrances leave room above the lintel without raising the exterior', () => {
  const resources = new Set();
  const view = new BuildingView({resources,own(resource){resources.add(resource);}},false,false,true);
  const cell = {root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const house = {id:'compact-house',sourceKey:'fixture',outer:[[0,0,0],[8,0,0],[8,0,6],[0,0,6]],holes:[],
    baseY:.03,height:4.8,roofHeight:0,floors:2,kind:'residential',typology:'house',groundFloorUse:'residential',
    wallMaterial:'stone',roofStyle:'flat',profile:'loire',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const near = (value,expected) => assert.ok(Math.abs(value-expected)<1e-6,`${value} vs ${expected}`);
  const stage = building => view.stage(cell,{terrainSourceId:'fixture',buildings:[building]});
  for (const [height,floors,roomHeight] of [[4.8,2,2.50],[2.48,1,2.40]]) {
    const handle = stage({...house,height,floors});
    assert.equal(handle.doors.length,1);
    const [door] = handle.doors;
    near(door.width,.93);
    near(door.leafTop-door.leafBottom,2.04);
    near(door.leafDepth,.04);
    near(door.ceiling-door.floor,roomHeight);
    near(door.collision.top-door.leafTop,.012);
    assert.ok(door.ceiling-door.collision.top>=.34);
    assert.ok(door.collision.solids.some(point=>point[1]===door.ceiling));
    assert.equal(door.storeys,floors);
    near(handle.geometry.boundingBox.max.y,house.baseY+height);
    view.remove(handle);
  }
  const short = stage({...house,height:2.42,floors:1});
  assert.equal(short.doors.length,0);
  view.remove(short);
  const retail = stage({...house,groundFloorUse:'retail',height:6});
  const [entrance] = retail.doors;
  assert.ok(entrance.width>.93 && entrance.leafTop-entrance.leafBottom>2.04);
  assert.ok(entrance.ceiling-entrance.collision.top>=.34);
  view.remove(retail);
  const historic=stage({...house,constructionYear:1880});
  const recent=stage({...house,constructionYear:1980});
  assert.ok(historic.stats.triangles>recent.stats.triangles,'stone surrounds add outward faces');
  assert.deepEqual(historic.doors[0].collision,recent.doors[0].collision);
  view.remove(historic);
  view.remove(recent);
  assert.equal(resources.size,0);
});

test('procedural stairs can be walked in both directions and a saved elevation seats on the right floor', () => {
  const sampler=new TerrainSampler(syntheticElevation('flat'));
  const anchorPoint=geodeticDegrees(0,0,0);
  const cellId=new MercatorCellScheme().getCellAt(anchorPoint,19);
  const prepared=buildTerrainCell(cellId,sampler,8);
  const terrain={...prepared,positions:new Float32Array([-20,0,-20,20,0,-20,-20,0,20,20,0,20]),
    indices:new Uint16Array([0,2,1,1,2,3])};
  const rect=(w,n,e,s)=>[[w,0,n],[e,0,n],[e,0,s],[w,0,s]];
  const floor=.048;
  for (const [floors,height,kind,side] of [[2,5.6,'straight',5],[2,5.25,'l',2.65],[3,8.4,'u',5]]) {
    const house={id:'house',outer:rect(-side,-side,side,side),holes:[],baseY:.03,height,floors};
    const at=(x,y,z)=>[x+(kind==='l' ? -side+.35 : -.465),y,-side-z];
    const levels=facadeLevels(house,height,'residential');
    const elevations=[floor,...Array.from({length:floors-1},(_,i)=>floor+levels.first+i*levels.upper)];
    const stair=chooseStairs(house,at,.93,elevations);
    assert.equal(stair?.kind,kind);
    const interior=planInterior(house,{at,width:.93,floor,ceiling:floor+levels.roomHeight,
      use:'residential', levels, stairBudget:1000, furnish:false});
    assert.equal(interior.storeys,floors);
    const world=new TerrainPhysics([terrain],terrain.anchor);
    const index=points=>new TriangleIndex(new Float32Array(points.flat()),Uint16Array.from(points,(_,i)=>i));
    world.setBuildingPortals(terrain,index([...interior.floors,...interior.upperFloors,...interior.stairs.ramps]),null);
    world.setBuildingWalls(terrain,index(interior.solids));
    let player;
    const travel=[];
    const [legA,legB]=stair.flights;
    const mid=(p,q)=>p.map((v,i)=>(v+q[i])*.5);
    const push=(p,y)=>travel.push(stair.point(p,y));
    const start=mid(legA[0],legA[1]), end=mid((legB??legA)[2],(legB??legA)[3]);
    for (let i=0;i<floors-1;i++) {
      const base=elevations[i], level=elevations[i+1];
      push([start[0],-.65],base);
      if (kind==='u') {
        push([start[0],legA[2][1]+.55],(base+level)/2);
        push([end[0],legA[2][1]+.55],(base+level)/2);
      }
      if (kind==='l') push(mid(stair.turn[0],stair.turn[2]),(base+level)/2);
      push([end[0]+(kind==='l' ? .65 : 0),end[1]+(kind==='u' ? -.65 : kind==='straight' ? .65 : 0)],level);
    }
    const point=()=>ecefToThreeLocal(player.state.ecefPosition,terrain.anchor);
    const walk=(target)=>{
      for (let i=0;i<320;i++) {
        const [x,,z]=point(), dx=target[0]-x, dz=target[2]-z, distance=Math.hypot(dx,dz);
        if (distance<.045) break;
        player.look(Math.atan2(dx,-dz)-player.state.headingRad,0,true);
        player.step(1/60,{forward:Math.min(1,distance*15),right:0,sprint:false,jump:false});
      }
      const actual=point();
      assert.ok(Math.hypot(actual[0]-target[0],actual[2]-target[2])<.08 && Math.abs(actual[1]-target[1])<.09,
        `${kind} target ${target}, reached ${actual}`);
      assert.equal(player.state.grounded,true);
    };
    player=new MetricPlayer(threeLocalToEcef(travel[0],terrain.anchor),terrain.anchor,world,true);
    for (const target of travel.slice(1)) walk(target);
    player=new MetricPlayer(player.state.ecefPosition,terrain.anchor,world,true);
    assert.ok(Math.abs(point()[1]-elevations.at(-1))<.04);
    for (const target of travel.slice(0,-1).reverse()) walk(target);
    const enemy = new ZombieEncounter({
      scene:new Group(),
      animations:['idle','lurking','stagger','shamble','chase','attack','scratch','death','recoil','notice']
        .map(name=>new AnimationClip(name,1,[])),
    },new Group(),undefined,undefined,1);
    const routes=interior.stairs.routes;
    const zombie=new Vector3().fromArray(routes[0][0]);
    for (const target of [routes.at(-1).at(-1),routes[0][0]]) {
      const goal=new Vector3().fromArray(target);
      for (let i=0;i<3300 && Math.abs(zombie.y-goal.y)>.16;i++)
        enemy.followStairs(1/60,zombie,goal,routes,world);
      assert.ok(Math.abs(zombie.y-goal.y)<.16,`${kind} stairs target ${target}, zombie at ${zombie.toArray()}`);
      enemy.stairTarget=undefined;
    }
    enemy.dispose();
    world.dispose();
  }
});

test('an intervening property disqualifies a closer street in favour of the lane serving a house',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19),n=2**id.level;
  const center=[(id.x+.5)/n,(id.y+.5)/n],[mx,mz]=metricAt(center);
  const point=([x,z])=>[center[0]+x/mx,center[1]+z/mz];
  const outline=(x0,z0,x1,z1)=>[[x0,z0],[x1,z0],[x1,z1],[x0,z1]].map(point);
  const exact=coordinates=>{
    const [u,v]=point(coordinates),scale=2**48;
    return {u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
  };
  const street={category:'STREET',sourceClass:'street',sourceType:'residential',structure:'ground',layer:0,access:'unknown'};
  const roadGraph={nodes:[],edges:[
    {key:'west-street',a:exact([-6,-20]),b:exact([-6,20]),attributes:street},
    {key:'east-lane',a:exact([18,-20]),b:exact([18,20]),attributes:{...street,category:'SERVICE',sourceClass:'service',sourceType:'service'}},
  ]};
  const house={id:'house',sourceKey:'fixture',kind:'residential',typology:'house',use:'residential',
    heightMeters:7,levels:2,holes:[],outer:outline(0,-5,10,5)};
  const elevation=syntheticElevation('flat'),terrain=buildTerrainCell(id,new TerrainSampler(elevation),16);
  const generate=parcels=>buildBuildingPacket(terrain,[house],elevation,{roadGraph,parcels}).buildings[0];
  assert.equal(generate([]).entryEdge,3);
  const withCadastre=generate([[outline(-1,-9,16,9)],[outline(-4,-9,-1,9)],[outline(16,-9,20,9)]]);
  assert.equal(withCadastre.entryEdge,1);
  assert.equal(withCadastre.houseAccess.parcel,'observed');
  const apron=([u,v])=>{
    const x=(u-center[0])*mx,z=(v-center[1])*mz;
    return x>=1&&x<=16&&z>=-11&&z<=-5 ? LAND_SURFACE_IDS.GRAVEL : LAND_SURFACE_IDS.GRASS;
  };
  const [withCourt]=buildBuildingPacket(terrain,[house],elevation,{
    roadGraph:{...roadGraph,edges:[roadGraph.edges[0],
      {...roadGraph.edges[1],a:exact([16.4,-20]),b:exact([16.4,20])}]},
    parcels:[[outline(-1,-12,16,9)],[outline(-4,-12,-1,9)],[outline(16,-12,20,9)]],
    observedSurfaceAt:(u,v)=>apron([u,v]),
  }).buildings;
  assert.equal(withCourt.entryEdge,0,'a broad connected court outranks the narrow side of the lane');
});

test('a generic house uses its own driveway instead of the closer track behind a neighbour fence',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19),n=2**id.level;
  const center=[(id.x+.5)/n,(id.y+.5)/n],[mx,mz]=metricAt(center);
  const point=([x,z])=>[center[0]+x/mx,center[1]+z/mz];
  const outline=(x0,z0,x1,z1)=>[[x0,z0],[x1,z0],[x1,z1],[x0,z1]].map(point);
  const exact=coordinates=>{
    const [u,v]=point(coordinates),scale=2**48;
    return {u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
  };
  const street={category:'STREET',sourceClass:'street',sourceType:'residential',structure:'ground',layer:0,access:'unknown'};
  const track={...street,category:'TRACK',sourceClass:'track',sourceType:'track',surface:'unpaved'};
  const roadGraph={nodes:[],edges:[
    {key:'street',a:exact([-20,-30]),b:exact([20,-30]),attributes:street},
    {key:'own-driveway',a:exact([5,-30]),b:exact([5,-9]),attributes:track},
    {key:'neighbour-driveway',a:exact([13,-30]),b:exact([13,15]),attributes:track},
  ]};
  const house={id:'unclassified-home',sourceKey:'fixture',kind:'residential',typology:'unknown',use:'unknown',
    heightMeters:4,levels:1,holes:[],outer:outline(0,-5,10,5)};
  const elevation=syntheticElevation('flat'),terrain=buildTerrainCell(id,new TerrainSampler(elevation),16);
  const generate=context=>buildBuildingPacket(terrain,[house],elevation,{roadGraph,...context}).buildings[0];
  assert.equal(generate().entryEdge,1);
  const resolved=generate({parcels:[[outline(-2,-30,11,11)],[outline(11,-30,17,15)]],
    accessBarriers:[[[11,-26],[11,15]].map(point)]});
  assert.equal(resolved.entryEdge,0);
  assert.equal(resolved.houseAccess.parcel,'observed');
});

test('a house keeps its party wall blank and gains an independent garage facing a driveway', () => {
  const scheme=new MercatorCellScheme();
  const id=scheme.getCellAt(geodeticDegrees(1.95,47.93,0),19), n=2**id.level;
  const center=[(id.x+.5)/n,(id.y+.5)/n];
  const [mx,my]=metricAt(center);
  const point=(x,y)=>[center[0]+x/mx,center[1]+y/my];
  const outline=(x0,y0,x1,y1)=>[point(x0,y0),point(x1,y0),point(x1,y1),point(x0,y1)];
  const roads=(type,{isolated=false,differentLevel=false}={})=>{
    const roadPoint=(x,y)=>{
      const [u,v]=point(x,y), scale=2**48;
      return {u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
    };
    const a=roadPoint(12.25,5), b=roadPoint(21,5);
    return {
      edges:[
        {a:roadPoint(-20,-6),b:roadPoint(21,-6),key:'street',
          attributes:{category:'STREET',sourceClass:'street',sourceType:'residential',structure:'ground',layer:0,access:'unknown'}},
        ...(!isolated?[{a:roadPoint(21,-6),b,key:'junction',
          attributes:{category:'STREET',sourceClass:'street',sourceType:'residential',structure:'ground',
            layer:differentLevel?1:0,access:'unknown'}}]:[]),
        {a,b,key:'driveway',
          attributes:{category:'SERVICE',sourceClass:'service',sourceType:type,structure:'ground',layer:0,access:'unknown'}},
      ],
      nodes:[{point:a,edges:['driveway'],sourceBoundary:false}],
    };
  };
  const elevation=syntheticElevation('flat');
  const terrain=buildTerrainCell(id,new TerrainSampler(elevation),32);
  const home={id:'driveway-house',sourceKey:'fixture',kind:'residential',typology:'house',use:'residential',
    heightMeters:7,levels:2,entryEdge:0,holes:[],outer:outline(0,0,12,10)};
  const neighbour={...home,id:'party-neighbour',outer:outline(-6,0,0,10)};
  const packet=buildBuildingPacket(terrain,[home,neighbour],elevation,{roadGraph:roads('driveway')});
  validateBuildingPacket(packet,terrain);
  const building=packet.buildings.find(b=>b.id===home.id);
  assert.deepEqual(building.partyWallEdges,[3]);
  assert.equal(building.garageAccess.edge,1);
  assert.ok(Math.abs(building.garageAccess.fraction-.5)<.001);
  assert.equal(building.houseAccess.garage,'driveway');
  assert.ok(building.houseAccess.drivewayMeters>8.5);
  const deckTags={building:'yes',amenity:'parking',parking:'multi-storey','parking:levels':'2','roof:shape':'flat'};
  const deck={...normalizeBuildingProperties(deckTags),id:'multi-level',sourceKey:'fixture',holes:[],
    outer:outline(-30,-4,12,14),entryEdge:0};
  assert.equal(deck.typology,'garage');
  assert.equal(deck.levels,2);
  assert.equal(normalizeBuildingProperties({...deckTags,'building:levels':'3'}).levels,3);
  assert.equal(normalizeBuildingProperties({...deckTags,parking:'underground'}).levels,null);
  assert.equal(normalizeBuildingProperties({...deckTags,building:'apartments'}).typology,'apartment');
  const parking=buildBuildingPacket(terrain,[deck],elevation,{roadGraph:roads('driveway')});
  validateBuildingPacket(parking,terrain);
  const deckBuilding=parking.buildings[0];
  assert.ok(deckBuilding?.garageAccess&&!deckBuilding.garageAccess.decorative,JSON.stringify(deckBuilding));
  const rendered=prepareBuildingMeshes(parking,terrain,{interactiveDoors:true,deferInteriors:true,shelterEnabled:true});
  assert.ok(rendered.doors.some(door=>door.parkingRamp),JSON.stringify([deckBuilding,rendered.doors.map(d=>[d.id,d.width,d.storeys])]));
  const onlyStreet=buildBuildingPacket(terrain,[home,neighbour],elevation,{roadGraph:roads('parking_aisle')});
  assert.notEqual(onlyStreet.buildings.find(b=>b.id===home.id).garageAccess?.edge,1);
  for(const options of [
    {roadGraph:roads('driveway',{isolated:true})},
    {roadGraph:roads('driveway',{differentLevel:true})},
    {roadGraph:roads('driveway'),accessBarriers:[[point(16,3),point(16,7)]]},
    {roadGraph:roads('driveway'),parcels:[[outline(-.2,-1,12.2,11)]]},
  ]){
    const [rejected]=buildBuildingPacket(terrain,[home],elevation,options).buildings;
    assert.equal(rejected.garageAccess,undefined);
    assert.equal(rejected.houseAccess.garage,'blocked');
  }
  const surveyed={...home,mappedEntrances:[{id:'survey',kind:'garage',position:point(12,5)}]};
  const [unconnected]=buildBuildingPacket(terrain,[surveyed],elevation,{roadGraph:roads('driveway',{isolated:true})}).buildings;
  assert.equal(unconnected.houseAccess.garage,'observed');
  assert.equal(unconnected.garageAccess.decorative,true);
  const plan=planHouseFacades(building);
  assert.deepEqual(plan.walls[3],[]);
  assert.equal(plan.walls[1].filter(o=>o.kind==='garage').length,1);
  assert.equal(new Set(plan.walls.flat().map(o=>o.id)).size,plan.walls.flat().length);

  const resources=new Set();
  const view=new BuildingView({resources,own(resource){resources.add(resource);}},false,false,true);
  const cell={root:new Group(),resources:new Set(),packet:terrain};
  const one={...packet,buildings:[building]};
  const facade=view.stage(cell,one);
  const { position, normal, buildingFinish, buildingGrid }=facade.geometry.attributes;
  const partyX=building.outer[0][0];
  const windows=Array.from({length:position.count},(_,i)=>i).filter(i=>buildingFinish.getX(i)===HOUSE_GLASS);
  assert.ok(windows.length>0);
  assert.ok(windows.every(i=>Math.abs(position.getX(i)-partyX)>.20),'party wall has no glass');
  const [entrance,garage]=facade.doors;
  assert.equal(facade.doors.length,2);
  assert.equal(entrance.collision.edge,0);
  assert.equal(garage.collision.edge,1);
  assert.equal(garage.id,entrance.id+'/garage');
  assert.ok(garage.loading&&garage.width>=2.35);
  assert.ok(entrance.surfaces.length>0&&garage.surfaces.length===0);
  const physics=new TerrainPhysics([terrain],terrain.anchor);
  physics.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,one,undefined,undefined,
    new Map([[building.id,facade.doors.map(door=>door.collision)]])));
  const pane=windows.find(i=>normal.getZ(i)<-.99);
  assert.notEqual(pane,undefined);
  assert.ok(buildingGrid.getZ(pane)<=-256*HOUSE_WINDOW_SLOT && facade.mesh.customDepthMaterial);
  const x=position.getX(pane)*.58+position.getX(pane+2)*.42;
  const y=(position.getY(pane)+position.getY(pane+2))*.5;
  const z=position.getZ(pane);
  const ray=new Raycaster(new Vector3(x,y,z+.57),new Vector3(0,0,-1),0,.87);
  const fromRoom=ray.intersectObject(facade.mesh,false);
  assert.ok(fromRoom.length>0&&fromRoom.every(hit=>buildingFinish.getX(hit.face.a)===HOUSE_GLASS),
    'the sash leaves a real view through the clear part of the window');
  const contact=physics.move({foot:[x,y-.1,z-.9],up:[0,1,0],height:.18,radius:.05},[0,0,1.8]);
  assert.ok(contact.position[2]<z,'a closed window is still solid to the player');
  const layer=new DoorLayer();
  let doors=layer.add(cell,facade.doors,physics);
  const travel=portal=>{
    const {hinge,dx,dz,width,floor}=portal;
    const foot=[hinge[0]+dx*width/2+dz*1.3,floor+.01,hinge[2]+dz*width/2-dx*1.3];
    const result=physics.move({foot,up:[0,1,0],height:1.8,radius:.30},[-dz*2.6,0,dx*2.6]);
    return Math.hypot(result.position[0]-foot[0],result.position[2]-foot[2]);
  };
  assert.ok(travel(garage)<1.2);
  layer.release(doors);
  layer.restore([garage.id]);
  doors=layer.add(cell,facade.doors,physics);
  assert.ok(travel(garage)>2.5);
  assert.ok(travel(entrance)<1.2);
  layer.release(doors);
  layer.dispose();
  physics.dispose();
  view.remove(facade);
});

test('three shop entrances have independent leaves and damage survives cell streaming',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19),n=2**id.level;
  const center=[(id.x+.5)/n,(id.y+.5)/n],[mx,my]=metricAt(center);
  const point=(x,y)=>[center[0]+x/mx,center[1]+y/my];
  const elevation=syntheticElevation('flat');
  const terrain=buildTerrainCell(id,new TerrainSampler(elevation),16);
  const shop={id:'shop',sourceKey:'fixture',kind:'commercial',groundFloorUse:'retail',heightMeters:6,levels:1,holes:[],
    outer:[point(-6,-5),point(6,-5),point(6,5),point(-6,5)]};
  const base=buildBuildingPacket(terrain,[shop],elevation);
  const building={...base.buildings[0],entryEdge:0,entryFraction:.5,publicCrossing:true,shopFrontEdges:[1],
    publicExit:{edge:1,fraction:.5,setback:1.6},
    secondaryEntrance:{id:'17',edge:2,fraction:.5,setback:1.6,service:true}};
  const packet={...base,buildings:[building]};
  validateBuildingPacket(packet,terrain);
  const resources=new Set();
  const view=new BuildingView({resources,own(resource){resources.add(resource);}},false,false,true);
  view.deferInteriors=true;
  const cell={root:new Group(),resources:new Set(),packet:terrain};
  const facade=view.stage(cell,packet);
  const [front,exit,service]=facade.doors;
  assert.equal(facade.doors.length,3);
  assert.equal(front.id,'fixture/shop');
  assert.equal(exit.id,'fixture/shop/access/crossing');
  assert.equal(service.id,'fixture/shop/access/17');
  assert.equal(front.collision.edge,0);
  assert.equal(service.collision.edge,2);
  assert.ok(front.room&&!exit.room&&!service.room&&front.width>service.width&&front.glass&&exit.glass&&!service.glass);
  assert.ok(exit.width>=2);
  const physics=new TerrainPhysics([terrain],terrain.anchor);
  physics.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,packet,undefined,undefined,
    new Map([[building.id,facade.doors.map(door=>door.collision)]])));
  const layer=new DoorLayer();
  const travel=portal=>{
    const {hinge,dx,dz,width,floor}=portal;
    const foot=[hinge[0]+dx*width/2+dz*1.3,floor+.015,hinge[2]+dz*width/2-dx*1.3];
    return physics.move({foot,up:[0,1,0],height:1.8,radius:.30},[-dz*2.6,0,dx*2.6]).position;
  };
  const inside=(position,portal)=>(position[0]-portal.hinge[0])*portal.dz-(position[2]-portal.hinge[2])*portal.dx<0;
  layer.restore([exit.id,service.id]);
  let handle=layer.add(cell,facade.doors,physics);
  assert.strictEqual(handle.doors[1].room,front);
  assert.strictEqual(handle.doors[2].room,front);
  assert.ok(!inside(travel(front),front));
  const arrived=travel(service);
  assert.ok(inside(arrived,service));
  const exited=travel(exit);
  assert.ok(inside(exited,exit));
  const records=new Map([['shop',{portals:handle}]]);
  assert.equal(layer.interiorAt(threeLocalToEcef(arrived,terrain.anchor),records).interior,front.id);
  assert.equal(layer.interiorAt(threeLocalToEcef(exited,terrain.anchor),records).interior,front.id);
  const pose={foot:arrived,footEcef:threeLocalToEcef(arrived,terrain.anchor),forward:[0,0,1],up:[0,1,0]};
  const targets=()=>layer.zombieEntrances(records,pose,terrain.anchor);
  const [outside,insideExit]=targets();
  assert.equal(outside.id,front.id);
  assert.equal(outside.building,front.id);
  assert.ok(!inside(outside.outside,front)&&inside(outside.inside,front));
  assert.ok(!outside.passable && insideExit.passable);
  const enemy = new ZombieEncounter({
    scene:new Group(),
    animations:['idle','lurking','stagger','shamble','chase','attack','scratch','death','recoil','notice']
      .map(name=>new AnimationClip(name,1,[])),
  },new Group(),undefined,undefined,1);
  enemy.knownShelter=front.id;
  for (const [door,shouldEnter] of [[outside,false],[insideExit,true]]) {
    const toe = new Vector3().fromArray(door.toe);
    const zombie = toe.clone().lerp(new Vector3().fromArray(door.entry),-.60);
    const ground=physics.raycast([zombie.x,zombie.y+1,zombie.z],[0,-1,0],4);
    if(ground) zombie.y += 1-ground.distance+.016;
    for(let i=0;i<640 && !enemy.enteredShelter;i++) {
      enemy.approachShelter(1/60,zombie,[door],physics);
      enemy.animate(1/60,0);
    }
    assert.equal(inside(zombie.toArray(),door===outside ? front : exit),shouldEnter,
      `${door.id}: zombie at ${zombie.toArray()}, threshold ${door.threshold}`);
    enemy.doorDelay=0;
  }
  enemy.dispose();
  assert.equal(insideExit.hit(),null,'an open entrance cannot absorb hits');
  assert.deepEqual(outside.hit(),{remaining:3,total:4,broken:false});
  assert.ok(outside.closed&&!inside(travel(front),front));
  const leaf=handle.doors[0].visual[0];
  const closedMatrix=Array.from(leaf.leaf.instanceMatrix.array.slice(leaf.slot*16,leaf.slot*16+16));
  layer.update(.035,records,pose,terrain.anchor);
  assert.notDeepEqual(Array.from(leaf.leaf.instanceMatrix.array.slice(leaf.slot*16,leaf.slot*16+16)),closedMatrix);
  assert.equal(outside.hit().remaining,2);
  assert.equal(outside.hit().remaining,1);
  assert.deepEqual(outside.hit(),{remaining:0,total:4,broken:true});
  assert.ok(outside.broken&&!outside.closed);
  assert.ok(inside(travel(front),front),'the threshold clears exactly when the leaf breaks');
  assert.equal(outside.hit(),null);
  const damage=layer.damageSnapshot();
  assert.deepEqual(damage,[[front.id,4]]);
  layer.release(handle);
  let prompt;
  layer.restore([exit.id,service.id],undefined,(...options)=>{prompt=options;},undefined,damage);
  handle=layer.add(cell,facade.doors,physics);
  records.set('shop',{portals:handle});
  assert.ok(targets()[0].broken&&inside(travel(front),front));
  const threshold=outside.threshold;
  const foot=outside.inside;
  const facing={foot,footEcef:threeLocalToEcef(foot,terrain.anchor),forward:[front.dz,0,-front.dx],up:[0,1,0]};
  const repair=occupants=>layer.reinforce(records,facing,terrain.anchor,occupants);
  layer.update(.11,records,facing,terrain.anchor);
  assert.deepEqual(prompt,[null,'repair']);
  assert.deepEqual(repair([threeLocalToEcef(threshold,terrain.anchor)]),{blocked:true});
  const setPortals=physics.setBuildingPortals;
  physics.setBuildingPortals=()=>false;
  assert.deepEqual(repair(),{blocked:true});
  physics.setBuildingPortals=setPortals;
  assert.deepEqual(layer.damageSnapshot(),damage);
  assert.ok(targets()[0].broken&&inside(travel(front),front));
  assert.deepEqual(repair(),{remaining:8,total:8,repaired:true});
  assert.deepEqual(prompt,['open',null]);
  assert.ok(targets()[0].closed&&!inside(travel(front),front));
  assert.equal(repair(),null,'a pristine reinforcement cannot consume more wood');
  assert.deepEqual(layer.damageSnapshot(),[[front.id,0,true]]);
  assert.ok(handle.doors[0].visual.every(visual=>visual.boards.parent===visual.leaf));
  assert.equal(targets()[0].hit().remaining,7);
  const reinforced=layer.damageSnapshot();
  layer.release(handle);
  layer.restore([exit.id,service.id],undefined,undefined,undefined,reinforced);
  handle=layer.add(cell,facade.doors,physics);
  records.set('shop',{portals:handle});
  const restored=targets()[0];
  assert.ok(handle.doors[0].visual.every(visual=>visual.boards.parent===visual.leaf));
  for(let hits=6;hits>0;hits--)assert.equal(restored.hit().remaining,hits);
  assert.ok(restored.closed&&!inside(travel(front),front));
  assert.deepEqual(restored.hit(),{remaining:0,total:8,broken:true});
  assert.ok(inside(travel(front),front));
  layer.restore([exit.id,service.id]);
  assert.ok(handle.doors[0].visual.every(visual=>!visual.boards));
  assert.ok(targets()[0].closed&&!inside(travel(front),front));
  assert.deepEqual(repair(),{remaining:8,total:8,repaired:false});
  layer.release(handle);
  layer.dispose();
  physics.dispose();
  view.remove(facade);
});

test('entrance stairs sample the resident terrain beneath their toe across a cell seam',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(2,48,0),19),south={...id,y:id.y+1};
  const source=syntheticElevation('flat');
  const owner=buildTerrainCell(id,new TerrainSampler(source),8);
  const adjacent=buildTerrainCell(south,new TerrainSampler({...source,heightAt:p=>source.heightAt(p)-.60}),8);
  const ground=sampleTerrainGrid(4,4,adjacent);
  const inOwner=ecefToThreeLocal(threeLocalToEcef(ground,adjacent.anchor),owner.anchor);
  const calls=[];
  const grade=entranceGround(owner,null,id=>{calls.push(id);return {packet:adjacent};});
  assert.ok(Math.abs(grade(inOwner,0)-inOwner[1])<.001);
  assert.ok(Math.abs(grade(inOwner,0)-inOwner[1])<.001);
  assert.deepEqual(calls,[south]);
  assert.equal(entranceGround(owner,null)(inOwner,0),0);
});

test('exterior landings and risers fit their frontage and the player can cross them both ways', () => {
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(2,48,0),19);
  const base=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),8);
  const terrain={...base, positions:new Float32Array([-9,0,-9,9,0,-9,-9,0,9,9,0,9]),
    indices:new Uint16Array([0,2,1,1,2,3])};
  const at=(x,y,z)=>[x-.465,y,-z];
  const options={at,width:.93,floor:.51,ground:()=>0,setback:1.55,margin:.16,character:'house'};
  const approach=planEntryApproach(options);
  assert.equal(approach.count,3);
  assert.deepEqual(approach.treads.filter((_,i)=>i%6===0).map(p=>Math.round(p[1]*100)),[51,34,17]);
  assert.equal(approach.sides.length,6);
  assert.equal(approach.risers.length,3);
  assert.ok(approach.depth<=options.setback);
  const compact=planEntryApproach({...options,setback:.41,floor:.31,character:'street'});
  assert.equal(compact.count,2);
  assert.equal(compact.depth,.41);
  assert.equal(planEntryApproach({...options,setback:.40}),null);
  assert.equal(planEntryApproach({...options,floor:.01}).treads.length,0);
  assert.equal(planEntryApproach({...options,floor:-.20}),null);
  const risingGround=planEntryApproach({...options,setback:.26,floor:.10,ground:(_x,z)=>z>.25 ? .14 : 0});
  assert.equal(risingGround.treads.length,6);
  assert.equal(entryCharacter({kind:'civic'},'public',false),'public');
  assert.equal(entryCharacter({kind:'residential'},'retail',false),'street');
  const service=planEntryApproach({...options,character:'service'});
  assert.equal(service.count,3);
  assert.ok(service.treads.every((point,i)=>point[1]===service.treads[i-i%6][1]));
  assert.equal(planEntryApproach({...options,garage:true}),null);
  const garage=planEntryApproach({...options,garage:true,character:'service',floor:.08});
  assert.equal(garage.count,0);
  assert.equal(garage.treads.length,0);

  const world=new TerrainPhysics([terrain],terrain.anchor);
  const index=points=>new TriangleIndex(new Float32Array(points.flat()),Uint16Array.from(points,(_,i)=>i));
  const room=[at(-1,.51,0),at(2,.51,-3),at(2,.51,0),at(-1,.51,0),at(-1,.51,-3),at(2,.51,-3)];
  world.setBuildingPortals(terrain,index([...approach.surfaces,...room]),null);
  world.setBuildingWalls(terrain,index(approach.sides.flatMap(([a,b,c,d])=>[a,b,c,a,c,d])));
  const player=new MetricPlayer(threeLocalToEcef([0,0,-2],terrain.anchor),terrain.anchor,world,true);
  const walk=(target)=>{
    for (let i=0;i<200;i++){
      const [x,,z]=ecefToThreeLocal(player.state.ecefPosition,terrain.anchor);
      if(Math.abs(z-target)<.06)break;
      player.look(Math.atan2(-x,-(target-z))-player.state.headingRad,0,true);
      player.step(1/60,{forward:.6,right:0,sprint:false,jump:false});
    }
    return ecefToThreeLocal(player.state.ecefPosition,terrain.anchor);
  };
  const inside=walk(.9);
  assert.ok(inside[2]>.82&&Math.abs(inside[1]-.51)<.035,`entry reached ${inside}`);
  const outside=walk(-1.9);
  assert.ok(outside[2]<-1.82&&Math.abs(outside[1])<.035,`exit reached ${outside}`);
  assert.equal(player.state.grounded,true);
  const bay=planEntryApproach({...options,width:2.6,character:'service',garage:true,floor:.19});
  assert.ok(bay.apron);
  const slab=room.map(([x,,z])=>[x,.19,z]);
  world.setBuildingPortals(terrain,index([...bay.surfaces,...slab]),null);
  world.setBuildingWalls(terrain,index(bay.sides.flatMap(([a,b,c,d])=>[a,b,c,a,c,d])));
  const crest=walk(-.65);
  assert.ok(crest[1]>.05&&crest[1]<.16&&player.state.grounded);
  const parked=walk(1.3);
  assert.ok(parked[2]>1.24&&Math.abs(parked[1]-.19)<.035);
  const pavement=walk(-1.9);
  assert.ok(pavement[2]<-1.82&&Math.abs(pavement[1])<.035&&player.state.grounded);
  world.dispose();
});

test('a steep inferred street entrance moves to an approach with walkable steps',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19), n=2**id.level;
  const center=[(id.x+.5)/n,(id.y+.5)/n], [mx,mz]=metricAt(center);
  const point=([x,z])=>[center[0]+x/mx,center[1]+z/mz];
  const source={...syntheticElevation('flat'),heightAt({longitudeRad,latitudeRad}){
    const south=(projectMercator(longitudeRad,latitudeRad).v-center[1])*mz;
    return -Math.max(0,south*.45);
  }};
  const terrain=buildTerrainCell(id,new TerrainSampler(source),32);
  const fractionPoint=(x,z)=>{
    const [u,v]=point([x,z]), scale=2**48;
    return {u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
  };
  const roadGraph={edges:[{a:fractionPoint(-13,10),b:fractionPoint(13,10),key:'street',
    attributes:{category:'STREET',sourceClass:'street',sourceType:'residential',structure:'ground',layer:0,access:'unknown'}}],nodes:[]};
  const footprint={id:'steep-street-entry',sourceKey:'fixture',kind:'residential',typology:'house',use:'residential',
    heightMeters:6,levels:1,holes:[],outer:[[-7,-1],[7,-1],[7,6],[-7,6]].map(point)};
  const build=(shell)=>buildBuildingPacket(terrain,[shell],source,{roadGraph});
  const baseline=build({...footprint,entryEdge:2}).buildings[0];
  assert.equal(baseline.entryEdge,2);
  const packet=build(footprint),[building]=packet.buildings;
  validateBuildingPacket(packet,terrain);
  assert.notEqual(building.entryEdge,2);
  assert.equal(building.entryBlocked,undefined);
  assert.deepEqual(building.outer,baseline.outer);
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const cell={root:new Group(),resources:new Set(),packet:terrain};
  const handle=view.stage(cell,packet);
  assert.equal(handle.doors.length,1);
  assert.equal(handle.doors[0].collision.edge,building.entryEdge);
  assert.equal(handle.doors[0].id,`${building.sourceKey}/${building.id}`);
  view.remove(handle);

  const [a,b]=[footprint.outer[building.entryEdge],footprint.outer[(building.entryEdge+1)%footprint.outer.length]];
  const dx=(b[0]-a[0])*mx,dz=(b[1]-a[1])*mz, length=Math.hypot(dx,dz);
  const offset=([u,v],d)=>[u+dz/length*d/mx,v-dx/length*d/mz];
  const blocking={id:'across-the-source-boundary',outer:[offset(a,.55),offset(b,.55),offset(b,2),offset(a,2)],holes:[]};
  const bordered=buildBuildingPacket(terrain,[footprint],source,{roadGraph,approachNeighbours:[blocking]});
  validateBuildingPacket(bordered,terrain);
  assert.ok(bordered.buildings[0].entryBlocked||bordered.buildings[0].entryEdge!==building.entryEdge);

  const edge=-mx/(2*n), west=(min,max)=>[point([min,-1]),point([max,-1]),point([max,5]),point([min,5])];
  const nearby={...footprint,id:'adjacent-tile',outer:west(edge-6,edge)};
  const distant={...nearby,id:'distant',outer:west(edge-25,edge-16)};
  const owner={...footprint,outer:west(edge+.5,edge+8)};
  const retained=residentialApproachNeighbours({x:id.x,y:id.y,z:id.level},[owner],[nearby,distant],4096);
  assert.deepEqual(retained.footprints.map(b=>b.id),['adjacent-tile']);
});

test('a shop opens on the public apron instead of the street-facing side behind planting',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19), n=2**id.level;
  const center=[(id.x+.5)/n,(id.y+.5)/n], [mx,mz]=metricAt(center);
  const point=([x,z])=>[center[0]+x/mx,center[1]+z/mz];
  const asRoadPoint=(x,z)=>{
    const [u,v]=point([x,z]),scale=2**48;
    return {u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
  };
  const source=syntheticElevation('flat'), terrain=buildTerrainCell(id,new TerrainSampler(source),32);
  const roadGraph={edges:[{a:asRoadPoint(-9,-14),b:asRoadPoint(-9,24),key:'street',
    attributes:{category:'STREET',sourceClass:'street',sourceType:'residential',structure:'ground',layer:0,access:'unknown'}}],nodes:[]};
  const shop={id:'shop-by-the-square',sourceKey:'fixture',kind:'residential',typology:'apartment',groundFloorUse:'retail',
    heightMeters:6,levels:1,holes:[],outer:rect(0,0,12,12).map(point)};
  const baseline=buildBuildingPacket(terrain,[shop],source,{roadGraph});
  assert.equal(baseline.buildings[0].entryEdge,3);
  const pedestrianAreas=[[rect(-8,0,0,12).map(point)],[rect(0,11.9,12,21).map(point)]];
  const pedestrianPlanting=[[rect(-7,1,-1.7,11).map(point)]];
  const context={roadGraph,pedestrianAreas,pedestrianPlanting};
  const packet=buildBuildingPacket(terrain,[shop],source,context);
  validateBuildingPacket(packet,terrain);
  assert.equal(packet.buildings[0].entryEdge,2);
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const handle=view.stage({root:new Group(),resources:new Set(),packet:terrain},packet);
  assert.equal(handle.doors[0].collision.edge,2);
  view.remove(handle);

  const mapped={...shop,mappedEntrances:[{id:'recorded-main',kind:'main',position:point([0,5])}]};
  assert.equal(buildBuildingPacket(terrain,[mapped],source,context).buildings[0].entryEdge,3);
});

test('a recessed house can have a porch over a level deck and street buildings use a wall-mounted canopy',()=>{
  const house={kind:'residential',roofStyle:'gable'};
  const site={building:house,character:'house',head:2.1,ceiling:2.75,setback:1.55,margin:.16};
  const cover=planEntryCover(site);
  assert.equal(cover.kind,'porch');
  assert.ok(cover.ridge>cover.eave&&cover.depth<=site.setback);
  assert.equal(planEntryCover({...site,building:{...house,typology:'terraced'}}),null);
  assert.equal(planEntryCover({...site,setback:.85}),null);
  const deck={at:(x,y,z)=>[x,y,-z],width:.93,floor:.018,ground:()=>0,setback:1.55,margin:.16,character:'house',porch:true};
  assert.equal(planEntryApproach(deck).landingDepth,1.06);
  assert.equal(planEntryApproach({...deck,porch:false}).depth,0);
  assert.equal(planEntryApproach({...deck,floor:.70,setback:1.15}),null);
  assert.ok(planEntryApproach({...deck,floor:.70,setback:1.15,porch:false}));
  const lobby=planEntryCover({...site,character:'street',use:'lobby',setback:.55});
  assert.equal(lobby.kind,'canopy');
  assert.equal(lobby.depth,.55);
  assert.equal(planEntryCover({...site,character:'public',building:{kind:'healthcare',use:'healthcare'}}).kind,'canopy');
  assert.equal(planEntryCover({...site,character:'service',use:'service'}),null);

  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const building={...house,id:'porch',sourceKey:'fixture',outer:[[0,0,0],[4,0,0],[4,0,8],[0,0,8]],holes:[],
    baseY:.03,height:6,roofHeight:1.2,floors:2,groundFloorUse:'residential',wallMaterial:'plaster',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const stage=(b)=>view.stage(cell,{terrainSourceId:'fixture',buildings:[b]});
  const covered=stage(building), bare=stage({...building,entrySetback:.7});
  const [door]=covered.doors;
  assert.deepEqual(door.hinge,bare.doors[0].hinge);
  const posts=door.collision.solids.filter(([,y,z])=>y>door.floor+1&&z<-.5);
  assert.equal(posts.length,24);
  assert.ok(posts.every(([x])=>x<door.hinge[0]||x>door.hinge[0]+door.width));
  assert.ok(bare.doors[0].collision.solids.every(([,y,z])=>y<=door.floor+1||z>=-.5));
  view.remove(covered);
  view.remove(bare);
});

test('a quick opening keeps the leaf closed until the shared room is ready', () => {
  const terrain=buildTerrainCell(new MercatorCellScheme().getCellAt(geodeticDegrees(2,48,0),19),
    new TerrainSampler(syntheticElevation('flat')),8);
  const cell={root:new Group(),packet:terrain};
  const building={};
  const plan={id:'house',building,hinge:[0,0,0],dx:1,dz:0,width:.93,floor:0,leafBottom:0,leafTop:2.04,
    leafDepth:.04,color:new Color(0x584337),surfaces:[],room:{}};
  const garage={...plan,id:'house/garage',hinge:[4,0,0],width:2.5,room:undefined,loading:true};
  const foot=[5.25,0,-1.2];
  const pose={foot,footEcef:threeLocalToEcef(foot,terrain.anchor),forward:[0,0,1],up:[0,1,0]};
  let published=0;
  const physics={setBuildingPortals:()=>{published++;return true;},move:({foot},delta)=>({position:foot.map((value,i)=>value+delta[i])})};
  let ready=false;
  const doors=new DoorLayer(undefined,()=>ready);
  const staged=doors.stage(cell,[plan,garage],physics);
  assert.equal(published,0);
  assert.equal(cell.root.children.length,0);
  doors.open.add('house');
  const portals=doors.commit(staged);
  assert.equal(published,1);
  assert.ok(cell.root.children.length>0);
  assert.equal(portals.doors[0].progress,1);
  doors.release(portals);
  doors.open.delete('house');
  const closed=doors.add(cell,[plan,garage],physics);
  const [entrance,shutter]=closed.doors;
  const records=new Map([['cell',{portals:closed}]]);

  const approach={...pose,foot:[5.25,0,-4.05]};
  approach.footEcef=threeLocalToEcef(approach.foot,terrain.anchor);
  doors.update(.10,records,{...approach,forward:[.8,0,.6]},terrain.anchor);
  assert.equal(doors.approaching,null);
  doors.update(.10,records,approach,terrain.anchor);
  assert.equal(doors.approaching,shutter);
  assert.equal(doors.lastPrompt,null);
  assert.equal(shutter.progress,0);
  assert.equal(doors.toggle(records,approach,terrain.anchor),null);

  assert.equal(doors.toggle(records,pose,terrain.anchor),'open');
  assert.equal(shutter.room,entrance.plan);
  doors.update(.08,records,pose,terrain.anchor);
  assert.equal(shutter.progress,0);
  ready=true;
  doors.update(.08,records,pose,terrain.anchor);
  assert.ok(shutter.progress>0);
  assert.equal(entrance.progress,0);
  const entryFoot=[.51,0,-1.2];
  const entryPose={...pose,foot:entryFoot,footEcef:threeLocalToEcef(entryFoot,terrain.anchor)};
  const zombieFeet=[[12,0,9],[.50,0,.53]].map(point=>threeLocalToEcef(point,terrain.anchor));
  assert.equal(doors.toggle(records,entryPose,terrain.anchor),'open');
  for(let i=0;i<8;i++)doors.update(.08,records,entryPose,terrain.anchor,zombieFeet);
  assert.ok(entrance.progress<1,'a second zombie blocks the swing');
  for(let i=0;i<8;i++)doors.update(.08,records,entryPose,terrain.anchor,zombieFeet.slice(0,1));
  assert.equal(entrance.progress,1,'the swing resumes when the nearby zombie moves away');
  doors.release(closed);
  doors.dispose();
});

test('preparing an interior spreads shader and buffer work across available frames',()=>{
  const plan={id:'house'};
  const building={interiors:new Set()};
  const detail={building};
  const door={handle:{detail},room:plan};
  const interior={plan,uploads:['room','stairs']};
  const operations=[];
  const details=Object.assign(Object.create(DistrictDetails.prototype),{
    current: candidate=>candidate===detail,
    doors:{approaching:door,animating:new Set()},
    buildings:{
      stageInterior(){operations.push('generate');return interior;},
      compileInterior(){operations.push('compile');},
      view:{warmMesh(mesh){operations.push(mesh);}},
    },
    installInterior(){building.interiors.add(plan.id);operations.push('install');},
  });
  assert.equal(details.updateInterior(false),true);
  assert.equal(details.updateInterior(false),false);
  assert.deepEqual(operations,['generate']);
  assert.equal(details.updateInterior(true),true);
  assert.deepEqual(operations,['generate','compile']);
  assert.equal(details.updateInterior(true),true);
  assert.deepEqual(operations,['generate','compile','room']);
  assert.equal(details.interiorReady(door),false);
  assert.equal(details.updateInterior(true),true);
  assert.deepEqual(operations,['generate','compile','room','stairs','install']);
  assert.equal(details.interiorReady(door),true);
  assert.equal(details.updateInterior(true),false);
});

test('leaving a staged floor stops its layout, a late plan cannot publish missing walls',()=>{
  const plan={id:'school'},building={interiors:new Set()},detail={building};
  const door={handle:{detail},room:plan},events=[];
  const details=Object.assign(Object.create(DistrictDetails.prototype),{
    current:d=>d===detail,doors:{approaching:door,animating:new Set()},
    buildings:{
      stageInterior:()=>({plan,uploads:['floor']}),
      compileInterior(){},view:{warmMesh(mesh){events.push(mesh);}},
      discardInterior(){events.push('discard');},
    },
    shelter:{beginLayout(){
      let left=3;
      return {advance(){if(!--left)return {floor:'complete'};},cancel(){events.push('cancel');}};
    }},
    installInterior(d,work){events.push(work.layout.floor);building.interiors.add(work.plan.id);},
  });
  for(let i=0;i<3;i++)details.updateInterior(true);
  assert.equal(details.interiorReady(door),false);
  details.doors.approaching=null;
  assert.equal(details.updateInterior(true),false);
  assert.deepEqual(events,['floor','cancel','discard']);
  details.doors.approaching=door;
  for(let i=0;i<7;i++)details.updateInterior(true);
  assert.equal(details.interiorReady(door),true);
  assert.deepEqual(events,['floor','cancel','discard','floor','complete']);
});

test('district paving follows the rendered threshold and keeps the façade contact shade local', () => {
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19), n=2**id.level;
  const terrain=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),32);
  const point=(x,y)=>sampleTerrainPoint({u:fraction(id.x*100+x,n*100),v:fraction(id.y*100+y,n*100)},terrain);
  const building={outer:[point(57,16),point(87,16),point(87,34),point(57,34)],holes:[]};
  const texture=districtPaving(terrain).paths;
  const {width,data}=texture.image;
  const value=(x,y,channel)=>data[4*(Math.floor((1-y/100)*width)*width+Math.floor(x/100*width))+channel];
  updateDistrictApproaches(texture,terrain,[
    {center:point(64,16),width:.93,outward:[0,-1],garage:false},
    {center:point(87,25),width:2.55,outward:[1,0],garage:true},
  ],[building]);
  assert.ok(value(64,13,0)>160);
  assert.equal(value(72,13,0),0,'pedestrian paving does not lead to the centre of the wall');
  assert.ok(value(90,25,1)>160);
  assert.equal(value(80,25,1),0,'the driveway does not extend into the house');
  assert.ok(value(77,15,2)>100);
  assert.equal(value(77,10,2),0);
  updateDistrictApproaches(texture,terrain,[],[]);
  assert.ok(data.every(value=>value===0),'removed buildings leave no stale paving or contact shade');
  texture.dispose();
});

test('garden walls leave a capsule-wide opening in front of house entrances', () => {
  const scheme=new MercatorCellScheme();
  const center=scheme.getCellAt(geodeticDegrees(1.94896,47.93245,0),19);
  const sampler=new TerrainSampler(syntheticElevation('district'));
  const resources=new Set();
  const view=new BuildingView({resources,own(resource){resources.add(resource);}},false,false,true);
  let checked=0;
  for (const id of [center,...scheme.getNeighbors(center)]) {
    const terrain=buildTerrainCell(id,sampler,32);
    const packet=buildBuildingPacket(terrain,syntheticBuildingFootprints(id));
    for (const building of packet.buildings) {
      const single={...packet,buildings:[building]};
      const cell={root:new Group(),resources:new Set(),packet:terrain};
      const staged=view.stage(cell,single);
      if (!staged?.gardenWalls.length) {
        view.remove(staged);
        continue;
      }
      const physics=new TerrainPhysics([terrain],terrain.anchor);
      physics.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,single,undefined,undefined,undefined,staged.gardenSolids));
      const {line:[a,b],outward}=staged.gardenWalls[0];
      const center=a.map((coord,i)=>(coord+b[i])*.5);
      const {center:entrance}=staged.approaches.find(approach=>!approach.garage);
      const setback=(center[0]-entrance[0])*outward[0]+(center[2]-entrance[2])*outward[1];
      const walkIn=(x,z)=>{
        const from=[x+outward[0]*.63,center[1]+.018,z+outward[1]*.63];
        const capsule={foot:from,up:[0,1,0],height:1.75,radius:.28};
        const motion=physics.move(capsule,[-outward[0]*1.23,0,-outward[1]*1.23]);
        return (from[0]-motion.position[0])*outward[0]+(from[2]-motion.position[2])*outward[1];
      };
      assert.ok(walkIn(center[0],center[2])<.3);
      assert.ok(walkIn(entrance[0]+setback*outward[0],entrance[2]+setback*outward[1])>1.17);
      checked++;
      physics.dispose();
      view.remove(staged);
    }
  }
  assert.ok(checked>2);
  assert.equal(resources.size,0);
});

test('detailed and simplified storefronts share their sill and door lintel', () => {
  const resources = new Set();
  const view = new BuildingView({resources,own(resource){resources.add(resource);}},false,false,true);
  const cell = {root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const building = {sourceKey:'fixture',outer:[[0,0,0],[24,0,0],[24,0,10],[0,0,10]],holes:[],
    baseY:.03,height:10.5,roofHeight:0,floors:3,kind:'commercial',typology:'shop',groundFloorUse:'retail',
    wallMaterial:'stone',roofStyle:'flat',profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,
    entryEdge:0,entryFraction:.5};
  const buildings = Array.from({length:24},(_,i)=>({...building,id:`shop-${i}`,
    outer:building.outer.map(([x,y,z])=>[x+i*30,y,z])}));
  const handle = view.stage(cell,{terrainSourceId:'fixture',buildings});
  const {position,buildingGrid,buildingWindowBand} = handle.geometry.attributes;
  const [door] = handle.doors;
  const near = (a,b) => assert.ok(Math.abs(a-b)<.001,`${a} vs ${b}`);
  const front = Array.from({length:position.count},(_,i)=>i).filter(i=>position.getX(i)<24.001);
  const base = front.find(i=>Math.abs(position.getZ(i))<.001 && buildingGrid.getZ(i)>0 && buildingGrid.getY(i)===0 &&
    Math.abs(position.getY(i)-building.baseY)<.001);
  assert.notEqual(base,undefined);
  assert.equal(buildingGrid.getY(base+1),64);
  const storey = position.getY(base+1)-position.getY(base);
  const windowYs = front.filter(i=>Math.abs(position.getZ(i)-.161)<.0001).map(i=>position.getY(i));
  assert.ok(windowYs.length>0);
  near(building.baseY+storey*buildingWindowBand.getX(base),Math.min(...windowYs));
  near(building.baseY+storey*buildingWindowBand.getY(base),Math.max(...windowYs));
  near(Math.max(...windowYs),door.collision.top);
  assert.ok(storey>(building.height-storey)/2);
  near(handle.geometry.boundingBox.max.y,building.baseY+building.height);
  view.remove(handle);
});

test('French shop finishes follow the mapped entrance and leave the display pane recessed',()=>{
  const resources=new Set();
  const view=new BuildingView({resources,own(resource){resources.add(resource);}},false,false,true);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const shutterId=Array.from({length:50},(_,i)=>'shutter-'+i).find(id=>
    shopArchitecture({profile:'masonry',storefrontLocale:'fr'},buildingSeed(id))?.family==='shutter');
  const base={id:shutterId,sourceKey:'fixture',outer:[[0,0,0],[12,0,0],[12,0,8],[0,0,8]],holes:[],
    baseY:.03,height:8,roofHeight:0,floors:2,kind:'commercial',typology:'shop',groundFloorUse:'retail',
    wallMaterial:'plaster',roofStyle:'flat',profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,
    entryEdge:0,entryFraction:.14,shopFrontEdges:[1]};
  const stage=building=>view.stage(cell,{terrainSourceId:'fixture',buildings:[building]});
  const reference=stage(base), bakery=stage({...base,storefrontLocale:'fr',storefrontCategory:'bakery'});
  const cafe=stage({...base,storefrontLocale:'fr',storefrontCategory:'cafe'});
  const shutter=stage({...base,storefrontLocale:'fr'});
  for(const [handle,family] of [[bakery,'timber'],[cafe,'aluminium'],[shutter,'shutter']]){
    assert.ok(handle.stats.shopFrontages[family]>1);
    assert.ok(handle.stats.architectureMaterials);
    assert.deepEqual(handle.doors[0].hinge,reference.doors[0].hinge);
    assert.deepEqual(handle.doors[0].collision,reference.doors[0].collision);
  }
  assert.ok(bakery.stats.shopWindows>0&&cafe.stats.shopWindows>0);
  assert.equal(shutter.stats.shopWindows,0);
  const { position, buildingGrid }=bakery.geometry.attributes;
  const pane=Array.from({length:position.count},(_,i)=>i).find(i=>position.getZ(i)>.19&&position.getZ(i)<.21&&
    position.getX(i)>3&&position.getX(i)<11&&position.getY(i)<2.4&&buildingGrid.getZ(i)<0);
  assert.notEqual(pane,undefined);
  const ray=new Raycaster(new Vector3(position.getX(pane)+.12,1.35,-1),new Vector3(0,0,1),0,1.25);
  assert.ok(ray.intersectObject(bakery.mesh,false)[0]?.point.z>.185);
  for(const handle of [reference,bakery,cafe,shutter])view.remove(handle);
  assert.equal(resources.size,0);
});

test('the modular Semoy frontage fits the mapped opening and keeps the entrance collision',()=>{
  const resources=new Set();
  const view=new BuildingView({resources,own(resource){resources.add(resource);}},false,false,true);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const building={id:'fixture/grocer',sourceKey:'fixture',outer:[[0,0,0],[12,0,0],[12,0,8],[0,0,8]],holes:[],
    baseY:.03,height:6,roofHeight:0,floors:2,kind:'commercial',groundFloorUse:'retail',wallMaterial:'plaster',
    roofStyle:'flat',profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,
    entryEdge:0,entryFraction:.3,shopFrontEdges:[1]};
  const stage=model=>view.stage(cell,{terrainSourceId:'fixture',buildings:[model]});
  const generic=stage(building);
  const fitted=stage({...building,id:'mapbox.mapbox-streets-v8/building/345781177/test'});
  assert.ok(fitted.stats.shopWindows>0&&fitted.stats.storefrontSigns>0);
  assert.deepEqual(fitted.renderedBuildings[0].outer,building.outer);
  for(const key of ['hinge','collision','width','floor'])assert.deepEqual(fitted.doors[0][key],generic.doors[0][key]);
  assert.equal(fitted.geometry.boundingBox.max.y,generic.geometry.boundingBox.max.y);
  view.remove(generic);
  view.remove(fitted);
  assert.equal(resources.size,0);
});

test('a folded canopy carries the entrance sign above the sidewalk only when the entire frontage fits',()=>{
  const building={id:'mapbox.mapbox-streets-v8/building/345781177/test',sourceKey:'fixture',
    outer:[[0,0,0],[12,0,0],[12,0,8],[0,0,8]],holes:[],baseY:.03,height:7.6,roofHeight:0,
    floors:2,kind:'commercial',groundFloorUse:'retail',wallMaterial:'plaster',roofStyle:'flat',
    profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0,entryFraction:.3};
  const stage=(patch={})=>prepareBuildingMeshes({buildings:[{...building,...patch}]},
    {sourceId:'fixture'},{interactiveDoors:true,deferInteriors:true});
  // Both setbacks admit the same .53 m step, only one admits an overhang.
  const fitted=stage(),tight=stage({entrySetback:.62});
  const signage=handle=>{
    const {position,buildingGrid}=handle.geometry.attributes;
    return Array.from({length:position.count},(_,i)=>i).filter(i=>buildingGrid.getZ(i)===-256*storefrontSlot('fr','grocer'))
      .map(i=>[position.getX(i),position.getY(i),position.getZ(i)]);
  };
  assert.equal(fitted.stats.storefrontSigns,1);
  assert.equal(signage(fitted).length,4);
  assert.ok(signage(fitted).every(([x,y,z])=>y>2.4&&z<-.85&&x>0&&x<12));
  assert.equal(signage(tight).length,4);
  assert.ok(signage(tight).every(([,,z])=>z>-.15));
  const uphill=stage({outer:[[0,.55,0],[12,0,0],[12,0,8],[0,0,8]]});
  assert.equal(signage(uphill).length,4);
  assert.ok(signage(uphill).every(([,,z])=>z>-.15));
  for(const key of ['hinge','width','leafTop','leafBottom','collision'])
    assert.deepEqual(fitted.doors[0][key],tight.doors[0][key]);
  assert.equal(fitted.geometry.groups.length,0);
  assert.ok(fitted.stats.profileTriangles.shops>tight.stats.profileTriangles.shops);
  for(const handle of [fitted,tight,uphill])handle.geometry.dispose();
});

test('street frontage detection selects both public sides and rejects rear, cross-street and party walls',()=>{
  const anchor=createGeoAnchor(geodeticDegrees(1.90536,47.90146,0));
  const visible=jeanneDArcFrontage(anchor);
  const north={a:[5,0,-10],b:[-5,0,-10],dx:-1,dz:0,length:10};
  const south={a:[-5,0,10],b:[5,0,10],dx:1,dz:0,length:10};
  assert.ok(visible(north)&&visible(south));
  assert.equal(visible({...north,a:north.b,b:north.a,dx:1}),false);
  assert.equal(visible({...north,b:[5,0,-20],dx:0,dz:-1}),false);
  assert.equal(visible({...north,partyWall:true}),false);
  assert.equal(visible({...north,a:[450,0,-10],b:[440,0,-10]}),false);
  assert.equal(jeanneDArcFrontage(createGeoAnchor(geodeticDegrees(2.3522,48.8566,0))),undefined);
});

test('a long Bercy footprint stays grounded where terrain falls between its corners', () => {
  const id = new MercatorCellScheme().getCellAt(geodeticDegrees(2.381,48.837,0),19), n = 2**id.level;
  const u = x => (id.x+x)/n, v = y => (id.y+y)/n;
  // Both ends sit at street level. This synthetic dip represents a lower strip
  // crossing a building whose footprint extends outside the owner cell.
  const elevation = {
    ...syntheticElevation('flat'),
    heightAt(position) {
      const local = projectMercator(position.longitudeRad,position.latitudeRad).u*n-id.x;
      return 12 - 9 * Math.exp(-Math.pow((local-.5)/.16,2));
    },
  };
  const terrain = buildTerrainCell(id,new TerrainSampler(elevation),32);
  const footprint = {
    id: 'slope-reproduction',sourceKey:'fixture',outer:rect(u(-.22),v(.25),u(1.20),v(.54)),holes:[],
    kind:'residential',heightMeters:7,levels:2,entryEdge:0,
  };
  const packet = buildBuildingPacket(terrain,[footprint],elevation);
  validateBuildingPacket(packet,terrain);
  const building = packet.buildings[0], floor = building.foundationFloors[0][0];
  const ground = sampleTerrainPoint({u:fraction(id.x*2+1,n*2),v:fraction(id.y*4+1,n*4)},terrain);
  assert.ok(building.outer.every(p=>p[1]>ground[1]+8));
  assert.ok(floor<ground[1]+.08);

  const view = new BuildingView({resources:new Set(),own(){}},false);
  const cell = {root:new Group(),resources:new Set(),packet:terrain};
  const original = {...packet,buildings:[{...building,foundationFloors:undefined}]};
  const a = view.stage(cell,original), b = view.stage(cell,packet);
  cell.root.updateMatrixWorld(true);
  const start = [ground[0],ground[1]+.8,ground[2]-2], direction = [0,0,1];
  const ray = new Raycaster(new Vector3(...start),new Vector3(...direction),0,3);
  assert.equal(ray.intersectObject(a.mesh,false).length,0);
  assert.ok(Math.abs(ray.intersectObject(b.mesh,false)[0].distance-2)<.02);
  assert.equal(a.geometry.boundingBox.max.y,b.geometry.boundingBox.max.y);
  assert.equal(a.stats.bytes,b.stats.bytes);

  const physics = new TerrainPhysics([terrain],terrain.anchor);
  const capsule = {foot:[ground[0],ground[1]+.08,ground[2]-2],up:[0,1,0],height:1.8,radius:.3};
  const camera = {...capsule,height:.3,radius:.15};
  physics.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,original));
  assert.ok(Math.abs(physics.move(capsule,[0,0,3]).position[2]-capsule.foot[2]-3)<.01);
  physics.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,packet));
  for (const shape of [capsule,camera]) {
    assert.ok(Math.abs(physics.move(shape,[0,0,3]).position[2]-shape.foot[2]-(2-shape.radius))<.02);
  }
  view.remove(b);view.remove(a);
  physics.dispose();
});

test('contemporary apartments share one facade style across floors, sides and geometry budgets', () => {
  const resources = new Set();
  const scene = { resources, own(resource) { resources.add(resource); } };
  const original = new BuildingView(scene, false, false);
  const detailed = new BuildingView(scene, false, true);
  const cell = { root: new Group(), resources: new Set(), packet: { sourceId: 'fixture' } };
  const apartment = {
    id: 'apartment', sourceKey: 'fixture', outer: [[0,0,0],[24,0,0],[24,0,12],[0,0,12]], holes: [],
    baseY: 0, height: 16, roofHeight: 0, floors: 5, kind: 'residential', typology: 'apartment',
    use: 'residential', groundFloorUse: 'residential', wallMaterial: 'concrete', wallMaterialAuthority: 'tagged',
    roofStyle: 'flat', profile: 'masonry', wallColor: 0xc6c1b6, roofColor: 0x626669, trimColor: 0xefece3,
    entryEdge: 0, entryFraction: 0.64,
  };
  const stage = (view, building) => view.stage(cell, { terrainSourceId: 'fixture', buildings: [building] });

  const before = stage(original, apartment);
  const after = stage(detailed, apartment);
  const { geometry, stats } = after;
  assert.ok(stats.facadeModules > 0);
  assert.equal(before.stats.facadeModules, 0);
  assert.equal(stats.detailedBays, before.stats.detailedBays);
  assert.equal(stats.buildingCount, before.stats.buildingCount);
  assert.deepEqual(after.renderedBuildings, before.renderedBuildings);
  assert.equal(geometry.boundingBox.max.y, before.geometry.boundingBox.max.y);
  assert.ok(stats.bytes < before.stats.bytes * 1.12);
  assert.equal(after.mesh.parent, cell.root);

  const grid = geometry.getAttribute('buildingGrid'), positions = geometry.attributes.position;
  const slots = new Set();
  const corniceSides = new Set();
  let upperWindow = false, sideWindow = false;
  for (let i = 0; i < grid.count; i++) {
    const marker = grid.getZ(i) / 256;
    assert.ok(marker <= 0 || marker > 2, 'fallback window panels use the same modern style');
    if (marker >= 0) continue;
    const slot = -marker;
    slots.add(slot);
    assert.ok(grid.getX(i) >= 0 && grid.getY(i) >= 0 && grid.getY(i) <= 256);
    if (slot === 4) {
      assert.ok(positions.getY(i) >= 15.84);
      const x = positions.getX(i), z = positions.getZ(i);
      if (x < 0) corniceSides.add('west');
      if (x > 24) corniceSides.add('east');
      if (z < 0) corniceSides.add('north');
      if (z > 12) corniceSides.add('south');
    } else {
      assert.ok(grid.getX(i) <= 256);
      if (slot === 1) {
        upperWindow ||= positions.getY(i) > 6.4;
        sideWindow ||= Math.abs(positions.getZ(i)) > .2;
      }
    }
  }
  assert.deepEqual(slots, new Set([1, 2, 3, 4]));
  assert.deepEqual(corniceSides, new Set(['west', 'east', 'north', 'south']));
  assert.ok(upperWindow && sideWindow);
  assert.ok(stats.recessedBays>0);

  const heritage = { ...apartment, wallMaterial: 'stone', roofStyle: 'mansard', roofHeight: 2 };
  const heritageBefore = stage(original, heritage);
  const heritageAfter = stage(detailed, heritage);
  assert.equal(heritageAfter.stats.facadeModules, 0);
  assert.deepEqual(heritageAfter.geometry.attributes.position.array, heritageBefore.geometry.attributes.position.array);
  assert.deepEqual(heritageAfter.geometry.index.array, heritageBefore.geometry.index.array);
  for (const handle of [before, after, heritageBefore, heritageAfter]) detailed.remove(handle);
  assert.equal(resources.size, 0);
  assert.equal(cell.root.children.length, 0);
});

test('known public building uses give the same outline distinct facades and entrances',()=>{
  const resources=new Set();
  const view=new BuildingView({resources,own(resource){resources.add(resource);}},false);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const building={id:'public-facade',sourceKey:'fixture',outer:[[0,0,0],[12,0,0],[12,0,8],[0,0,8]],holes:[],
    baseY:.03,height:8,roofHeight:0,floors:2,kind:'civic',typology:'institutional',
    groundFloorUse:'public',wallMaterial:'plaster',roofStyle:'flat',profile:'masonry',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const stage=use=>view.stage(cell,{terrainSourceId:'fixture',buildings:[{...building,use}]});
  const civic=stage('civic'),school=stage('education'),clinic=stage('healthcare'),unknown=stage('unknown');
  const projection=({geometry:{attributes:{position}}})=>{
    let depth=0;
    for(let i=0;i<position.count;i++)if(position.getY(i)>2)depth=Math.max(depth,-position.getZ(i));
    return depth;
  };
  assert.ok(Math.abs(projection(civic)-.16)<.001);
  assert.ok(Math.abs(projection(school)-.13)<.001);
  assert.ok(Math.abs(projection(clinic)-.82)<.001);
  assert.ok(projection(unknown)<.1);
  assert.ok(clinic.geometry.getAttribute('buildingFinish').array.includes(8));
  for (const handle of [civic,school,clinic,unknown]) {
    assert.equal(handle.stats.buildingCount,1);
    assert.ok(handle.stats.detailedBays<=120);
    assert.ok(Math.abs(handle.geometry.boundingBox.max.y-8.03)<.001);
    view.remove(handle);
  }
  assert.equal(resources.size,0);
});

test('unknown building use adopts one strictly contained facility point from the same tile',()=>{
  const decode=(points,properties={type:'building',height:12})=>{
    const labels=new Pbf();
    labels.writeMessage(3,(_,p)=>{
      p.writeStringField(1,'poi_label');p.writeVarintField(15,2);p.writeVarintField(5,8192);
      p.writeStringField(3,'type');
      for (const [index,[type,x,y]] of points.entries()) {
        p.writeMessage(4,(_,q)=>q.writeStringField(1,type),null);
        p.writeMessage(2,(_,q)=>{
          q.writeVarintField(1,index+10);q.writePackedVarint(2,[0,index]);q.writeVarintField(3,1);
          q.writePackedVarint(4,[9,x*4,y*4]); // Different extent, then zigzag.
        },null);
      }
    },null);
    const source=encodeMvt([outer,hole],{properties});
    const [result]=decodeVectorSnapshot(new Uint8Array([...source,...labels.finish()]),id,metadata,true).buildings;
    return result;
  };
  const school=['School',1030,1080],church=['Place Of Worship',1060,1075];
  const mapped=decode([school]);
  assert.equal(mapped.use,'education');
  assert.equal(mapped.kind,'civic');
  assert.equal(mapped.typology,'unknown');
  assert.equal(mapped.heightMeters,12);
  assert.equal(decode([church]).use,'religious');
  assert.equal(decode([['Townhall',1030,1080]]).venue,'town-hall');
  assert.equal(decode([['Hospital',1030,1080]]).venue,'hospital');
  assert.equal(decode([['Bakery',1030,1080]],{type:'apartments'}).groundFloorUse,'retail');
  assert.equal(decode([['Bakery',1045,1055]]).groundFloorUse,undefined);
  assert.equal(normalizeBuildingProperties({building:'civic',amenity:'townhall'}).venue,'town-hall');
  assert.equal(normalizeBuildingProperties({amenity:'clinic'}).venue,undefined);
  for (const points of [[school,church],[school,school],[['School',1045,1055]],
    [['School',1040,1055]],[['School',1024,1080]],[['School',1115,1080]],[['Restaurant',1030,1080]]]) {
    assert.equal(decode(points).use,'unknown');
  }
  assert.equal(decode([school],{type:'apartments'}).use,'residential');
  assert.equal(decode([school],{type:'building',ground_floor_use:'retail'}).use,'unknown');
});

test('upper floors keep windows after the geometric opening budget runs out', () => {
  const resources=new Set();
  const view=new BuildingView({resources,own(resource){resources.add(resource);}},false);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const base={sourceKey:'fixture',outer:[[0,0,0],[24,0,0],[24,0,20],[0,0,20]],holes:[],
    baseY:0,height:24,roofHeight:0,floors:8,kind:'civic',typology:'institutional',use:'healthcare',
    venue:'hospital',groundFloorUse:'public',wallMaterial:'plaster',roofStyle:'flat',profile:'modern',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const handle=view.stage(cell,{terrainSourceId:'fixture',buildings:Array.from({length:8},(_,i)=>({...base,id:'clinic-'+i}))});
  const grid=handle.geometry.getAttribute('buildingGrid'),pos=handle.geometry.getAttribute('position');
  const upper=Array.from({length:grid.count},(_,i)=>i).filter(i=>grid.getZ(i)>0 && pos.getY(i)>23.9);
  assert.ok(upper.length>0);
  assert.ok(handle.stats.detailedBays<=120);
  assert.ok(handle.geometry.boundingBox.min.z<-.66);
  view.remove(handle);
});

test('street-facing upper windows retain a real recess in a crowded cell',()=>{
  const view=new BuildingView({resources:new Set(),own(){}},false);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const buildings=Array.from({length:12},(_,i)=>({id:`row-${i}`,sourceKey:'fixture',
    outer:[[0,0,0],[12,0,0],[12,0,9],[0,0,9]].map(([x,y,z])=>[x+i*16,y,z]),holes:[],
    baseY:0,height:12,roofHeight:0,floors:4,kind:'residential',typology:'apartment',
    wallMaterial:'stone',roofStyle:'flat',profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0}));
  const staged=view.stage(cell,{terrainSourceId:'fixture',buildings});
  const {position,normal,buildingFinish}=staged.geometry.attributes;
  const indices=staged.geometry.index.array;
  let pane;
  for(let i=0;i<indices.length&&!pane;i+=3){
    const triangle=indices.subarray(i,i+3);
    if(triangle.every(vertex=>buildingFinish.getX(vertex)===5&&normal.getZ(vertex)<-.99&&
      position.getX(vertex)<12&&position.getY(vertex)>4&&position.getZ(vertex)>0&&position.getZ(vertex)<.2)){
      pane=new Vector3();
      for(const vertex of triangle)pane.add(new Vector3().fromBufferAttribute(position,vertex));
      pane.divideScalar(3);
    }
  }
  assert.ok(pane,'an upper-floor window has actual glazing behind the street façade');
  cell.root.updateMatrixWorld(true);
  const ray=new Raycaster(new Vector3(pane.x,pane.y,-1),new Vector3(0,0,1),0,2);
  const [hit]=ray.intersectObject(staged.mesh,false);
  assert.ok(hit&&hit.point.z>.10&&Math.abs(hit.point.z-pane.z)<.01,'the façade leaves its opening clear down to the pane');
  assert.ok(staged.stats.recessedBays<=240);
  view.remove(staged);
});

test('balcony doors reach their projecting decks even when adjoining bays use the shader',()=>{
  const view=new BuildingView({resources:new Set(),own(){}},false,false);
  const apartment={id:'balcony',sourceKey:'fixture',outer:[[0,0,0],[24,0,0],[24,0,10],[0,0,10]],holes:[],
    baseY:0,height:12,roofHeight:0,floors:4,kind:'residential',typology:'apartment',wallMaterial:'stone',
    roofStyle:'flat',profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0,
    balconyFrontages:[[0,4,false]]};
  let isolated;
  for(const count of [1,28]){
    const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
    const buildings=[apartment,...Array.from({length:count-1},(_,i)=>({...apartment,id:`row-${i}`,
      outer:apartment.outer.map(([x,y,z])=>[x+30*(i+1),y,z])}))];
    const handle=view.stage(cell,{terrainSourceId:'fixture',buildings:count>1?buildings.reverse():buildings});
    const {position,normal,buildingFinish,buildingGrid}=handle.geometry.attributes;
    const front=Array.from({length:position.count},(_,i)=>i).filter(i=>position.getX(i)<24);
    const deck=front.filter(i=>Math.abs(position.getZ(i)+.85)<1e-4&&normal.getY(i)>.99);
    assert.ok(deck.length>0&&handle.stats.balconies>0);
    const selected=handle.balconyPlans.find(plan=>plan.building===apartment.id);
    const arrangement=[...selected.rows].map(([floor,groups])=>[floor,groups.map(({family,bays,depth})=>({family,bays,depth}))]);
    if(isolated)assert.deepEqual(arrangement,isolated);
    else isolated=arrangement;
    const height=Math.min(...deck.map(i=>position.getY(i)));
    const left=Math.min(...deck.filter(i=>position.getY(i)===height).map(i=>position.getX(i)));
    const right=Math.min(...deck.filter(i=>position.getY(i)===height&&position.getX(i)>left).map(i=>position.getX(i)));
    const x=(left+right)*.5+.24;
    assert.ok(height>2.45&&height<4);
    assert.ok(front.some(i=>buildingFinish.getX(i)===8&&position.getZ(i)<-.75&&position.getY(i)>height+1));
    if(count>1)assert.ok(front.some(i=>buildingGrid.getZ(i)>0&&Math.abs(position.getY(i)-height)<.12));
    cell.root.updateMatrixWorld(true);
    const ray=new Raycaster(new Vector3(x,height+.25,-.50),new Vector3(0,0,1),0,1);
    const [hit]=ray.intersectObject(handle.mesh,false);
    assert.ok(hit&&hit.point.z>.10&&[5,HOUSE_GLASS].includes(buildingFinish.getX(hit.face.a)),
      'the glazed door remains clear below an ordinary window sill');
    view.remove(handle);
  }
});

test('balcony frontage keeps public guards shallow and gives sheltered fronts a real deck',()=>{
  assert.equal(balconyClearance([0,0],[12,0],1,[1,1],[[[5,-.35],[5.16,-.35],[5.16,-2],[5,-2]]]),.35);
  const view=new BuildingView({resources:new Set(),own(){}},false,false);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const building={id:'street-and-court',sourceKey:'fixture',outer:[[0,0,0],[24,0,0],[24,0,10],[0,0,10]],holes:[],
    baseY:0,height:12,roofHeight:0,floors:4,kind:'residential',typology:'apartment',wallMaterial:'stone',
    roofStyle:'flat',profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0,
    partyWallEdges:[3],balconyFrontages:[[0,4,true],[1,.2,false],[2,4,false]]};
  const handle=view.stage(cell,{terrainSourceId:'fixture',buildings:[building]});
  const [street,court]=handle.balconyPlans;
  assert.ok(handle.stats.profileTriangles.rails>0&&handle.stats.profileTriangles.rails<=1200);
  assert.ok(handle.stats.profileTriangles.masonry>0&&handle.stats.profileTriangles.masonry<=960);
  assert.equal(handle.geometry.groups.length,0);
  const {position,normal,buildingFinish}=handle.geometry.attributes;
  // The handrail has a sloping metal cap and two visible edges, including
  // when the player looks along the building instead of facing it.
  assert.ok(Array.from({length:position.count},(_,i)=>i).some(i=>buildingFinish.getX(i)===8&&
    position.getY(i)>3&&position.getZ(i)<-.02&&normal.getY(i)>.97&&normal.getY(i)<.999));
  assert.equal(street.edge,0);
  assert.equal(street.rows.get(1)[0].family,'bay-guard');
  assert.equal(street.rows.get(1)[0].fallback,'public-alignment-unknown');
  assert.equal(court.edge,2);
  const plan=court.rows.get(1)[0];
  assert.equal(plan.depth,.85);
  assert.equal(plan.parcel,'unknown');
  const section=balconyGeometry(plan,{width:2.4,windows:{width:1.04},rhythm:0},3);
  assert.ok(section.railTop-section.surface>=1);
  assert.ok(section.surface-section.lip>0&&section.lip+0.02>=section.surface);
  assert.equal(section.sides.length,4);
  for(let i=1;i<section.sides.length;i++){
    const [a,z]=section.sides[i-1],[b,w]=section.sides[i];
    assert.ok(balconyRailSpacing(Math.hypot(b-a,w-z)).clearSpan<=.10);
  }
  view.remove(handle);
  const legacy=view.stage(cell,{terrainSourceId:'fixture',buildings:[{...building,balconyFrontages:undefined}]});
  assert.equal(legacy.balconyPlans[0].rows.get(1)[0].fallback,'missing-clearance-evidence');
  view.remove(legacy);
  const protectedSite=view.stage(cell,{terrainSourceId:'fixture',buildings:[{...building,sourceKey:'regional/orleans'}]});
  assert.equal(protectedSite.stats.balconies,0);
  view.remove(protectedSite);
  const tower=view.stage(cell,{terrainSourceId:'fixture',buildings:[{...building,height:48,floors:16}]});
  assert.equal(tower.stats.balconies,0);
  view.remove(tower);
});

test('loggias recess the glazing and roof terraces reuse the existing storey elevation',()=>{
  const view=new BuildingView({resources:new Set(),own(){}},false,false);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const building={id:'apartment-1972',sourceKey:'fixture',outer:[[0,0,0],[24,0,0],[24,0,10],[0,0,10]],holes:[],
    baseY:0,height:12,roofHeight:0,floors:4,kind:'residential',typology:'apartment',wallMaterial:'concrete',
    roofStyle:'flat',profile:'modern',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0,
    constructionYear:1972,balconyFrontages:[[0,4,false]]};
  const stage=building=>view.stage(cell,{terrainSourceId:'fixture',buildings:[building]});
  const loggia=stage(building);
  assert.ok(loggia.stats.balconyFamilies.loggia);
  const {position,normal,buildingFinish}=loggia.geometry.attributes;
  assert.ok(Array.from({length:position.count},(_,i)=>i).some(i=>[5,HOUSE_GLASS].includes(buildingFinish.getX(i))&&
    position.getY(i)>3&&normal.getZ(i)<-.99&&position.getZ(i)>1&&position.getZ(i)<1.17));
  view.remove(loggia);

  const step={height:3.24,start:[0,.5],end:[2,.5]};
  const terrace=stage({...building,storeyStep:step});
  assert.equal(terrace.stats.balconyFamilies.terrace,1);
  assert.equal(terrace.geometry.boundingBox.max.y,building.height);
  const deck=terrace.geometry.attributes.position,finish=terrace.geometry.attributes.buildingFinish;
  assert.ok(Array.from({length:deck.count},(_,i)=>i).some(i=>finish.getX(i)===8&&
    Math.abs(deck.getY(i)-(step.height+.015+1.04))<.002));
  view.remove(terrace);
});

test('a synthetic balcony with a verified upper floor gets a portal and a collision perimeter',()=>{
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const sampler=new TerrainSampler(syntheticElevation('flat'));
  const scheme=new MercatorCellScheme();
  const terrain=buildTerrainCell(scheme.getCellAt(geodeticDegrees(0,0,0),19),sampler,4);
  const cell={root:new Group(),resources:new Set(),packet:terrain};
  const id=Array.from({length:80},(_,i)=>`balcony-pilot-${i}`).find(id=>
    buildingSeed(id)%7===0&&buildingSeed(`${id}/balcony/2`)%3!==1);
  const building={id,sourceKey:'zerana-synthetic-district/v1',outer:[[2,0,-12],[24,0,-12],[24,0,-1],[2,0,-1]],holes:[],
    baseY:0,height:12,roofHeight:0,floors:4,kind:'residential',typology:'apartment',wallMaterial:'stone',
    roofStyle:'flat',profile:'masonry',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0,
    balconyFrontages:[[0,4,true],[2,4,false]]};
  const packet={schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings:[building]};
  const handle=view.stage(cell,packet);
  const door=handle.doors.find(door=>door.balcony);
  assert.ok(door&&door.floor>3);
  const physics=new TerrainPhysics([terrain],terrain.anchor);
  const entries=new Map([[building.id,handle.doors.map(plan=>plan.collision)]]);
  physics.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,packet,undefined,undefined,entries));
  const floors=door.surfaces;
  physics.setBuildingPortals(terrain,new TriangleIndex(Float32Array.from(floors.flat()),Uint32Array.from(floors,(_,i)=>i)),null);
  const [x,y,z]=door.hinge;
  const capsule={foot:[x+door.dx*door.width*.5,y,z-.42],up:[0,1,0],height:1.75,radius:.28};
  const moved=physics.move(capsule,[0,0,1.5]);
  assert.ok(moved.position[2]>z+.25&&moved.position[2]<z+.74,'the opening is traversable and the guard stops movement');
  const savedFoot=[capsule.foot[0],y,z+.40];
  const restored=new MetricPlayer(threeLocalToEcef(savedFoot,terrain.anchor),terrain.anchor,physics,true);
  const [rx,ry,rz]=ecefToThreeLocal(restored.state.ecefPosition,terrain.anchor);
  assert.ok(Math.hypot(rx-savedFoot[0],rz-savedFoot[2])<.02&&Math.abs(ry-y)<.05,
    `restoring an outdoor checkpoint seats the player on the balcony floor (${[rx,ry,rz]} vs ${savedFoot})`);
  view.remove(handle);
  physics.dispose();
});

test('high-rise panels retain the row count and reveal windows over the adjoining building',()=>{
  const {heightMeters,levels}=normalizeBuildingProperties({height:420,'building:levels':120});
  assert.deepEqual([heightMeters,levels],[420,120]);
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const tower={id:'tower',sourceKey:'fixture',outer:[[0,0,0],[64,0,0],[64,0,54],[0,0,54]],holes:[],
    baseY:0,height:heightMeters,roofHeight:0,floors:levels,kind:'commercial',typology:'office',use:'commercial',
    groundFloorUse:'office',wallMaterial:'concrete',roofStyle:'flat',profile:'modern',wallColor:0xc2bdb2,
    roofColor:0x626669,trimColor:0xd9d3ca,entryEdge:1,partyWallEdges:[0],partyWallHeights:[[0,12.4]]};
  const staged=view.stage(cell,{terrainSourceId:'fixture',buildings:[tower]});
  const {position,normal,buildingGrid}=staged.geometry.attributes;
  const marks=Array.from(buildingGrid.array.keys()).filter(i=>i%3===0&&buildingGrid.array[i+2]>0).map(i=>i/3);
  const behind=marks.filter(i=>Math.abs(position.getZ(i))<.001&&Math.abs(normal.getZ(i))>.99);
  assert.equal(staged.geometry.boundingBox.max.y,420);
  const {buildingMetricUv,buildingGroundHeights}=staged.geometry.attributes;
  assert.ok(behind.some(i=>buildingMetricUv.getY(i)/256===420&&buildingGroundHeights.getX(i)/256===420),
    'tall walls keep metric UV and weathering heights beyond the fixed point range');
  assert.ok(staged.stats.detailedBays<=120);
  assert.equal(staged.doors.length,1);
  assert.ok(behind.length>0&&behind.every(i=>position.getY(i)>=12.4));
  assert.ok(behind.some(i=>position.getY(i)===420&&buildingGrid.getY(i)>100*64));
  assert.ok(behind.some(i=>buildingGrid.getX(i)>10*256));
  const podium=view.stage(cell,{terrainSourceId:'fixture',buildings:[{...tower,height:32,floors:10,partyWallHeights:undefined}]});
  assert.deepEqual(staged.doors[0].hinge,podium.doors[0].hinge);
  assert.equal(staged.doors[0].width,podium.doors[0].width);
  const compact=view.stage(cell,{terrainSourceId:'fixture',buildings:[{...tower,neighborhood:'compact'}]});
  assert.notDeepEqual(compact.geometry.attributes.buildingGrid.array,buildingGrid.array);
  assert.deepEqual(compact.doors[0].hinge,staged.doors[0].hinge);
  assert.equal(compact.doors[0].width,staged.doors[0].width);
  view.remove(compact);
  view.remove(podium);
  view.remove(staged);
});

test('regional facades vary by stable building ID while dense streets keep the mapped entrance', () => {
  const resources = new Set();
  const view = new BuildingView({resources,own(resource){resources.add(resource);}},false);
  const cell = {root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const base = {sourceKey:'fixture',outer:[[0,0,0],[24,0,0],[24,0,10],[0,0,10]],holes:[],
    baseY:0,height:12,roofHeight:0,floors:4,kind:'residential',typology:'apartment',
    use:'residential',groundFloorUse:'residential',wallMaterial:'stone',roofStyle:'flat',profile:'masonry',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0,entryFraction:.72};
  const stage = buildings => view.stage(cell,{terrainSourceId:'fixture',buildings});
  const cutStone=stage([{...base,id:'compact-stone',neighborhood:'compact'}]);
  const taggedStone=stage([{...base,id:'tagged-stone',neighborhood:'compact',wallMaterialAuthority:'tagged'}]);
  assert.ok(cutStone.geometry.getAttribute('buildingFinish').array.some(finish=>finish>HOUSE_GLASS));
  assert.ok(taggedStone.geometry.getAttribute('buildingFinish').array.every(finish=>finish<=HOUSE_GLASS));
  view.remove(cutStone);
  view.remove(taggedStone);
  const shapes = new Set();
  for (let i=0;i<16;i++) {
    const building = {...base,id:`paris-${i}`};
    const first = stage([building]), second = stage([building]);
    const positions = first.geometry.attributes.position.array;
    assert.deepEqual(positions,second.geometry.attributes.position.array);
    assert.equal(first.geometry.boundingBox.max.y,12);
    assert.deepEqual(first.renderedBuildings,[building]);
    // Identical dimensions and material need not imply identical architecture.
    shapes.add(`${first.stats.triangles}/${first.geometry.attributes.buildingGrid.array.join(',')}`);
    view.remove(first);view.remove(second);
  }
  assert.ok(shapes.size>=4);

  const dense = stage(Array.from({length:24},(_,i)=>({...base,id:`dense-${i}`,
    outer:base.outer.map(([x,y,z])=>[x+i*30,y,z])})));
  assert.ok(dense.stats.detailedBays<=120);
  const {position,buildingGrid,buildingFinish} = dense.geometry.attributes;
  const front = Array.from({length:position.count},(_,i)=>i).filter(i=>position.getX(i)<24.01 && Math.abs(position.getZ(i))<.2);
  assert.ok(front.some(i=>buildingFinish.getX(i)===7 && Math.abs(position.getX(i)-24*.72)<.8),
    'the wood door remains near its mapped position');
  assert.ok(front.some(i=>buildingGrid.getX(i)>=8*256 && position.getY(i)===12),
    'upper windows retain normal bay spacing under a tight mesh budget');
  view.remove(dense);
  assert.equal(resources.size,0);
});

test('Flatiron levels follow the correct NYC tile and respect surveyed floors',()=>{
  const tile={z:16,x:19298,y:24633};
  const decode=(where,extra={})=>decodeVectorSnapshot(encodeMvt([outer],{parts:[
    {id:264768896,rings:[rect(2280,1770,2550,2280)],props:{height:86,type:'office',...extra}},
    {id:764237515,rings:[rect(2330,1900,2430,2110)],props:{height:88,type:'building:part',building_id:264768896}},
  ]}),where,{...metadata,providerId:'mapbox.mapbox-streets-v8'},true).buildings.map(b=>b.levels);
  assert.deepEqual(decode(tile),[4,21,22]);
  assert.deepEqual(decode(tile,{levels:20}),[4,20,22]);
  assert.deepEqual(decode(id),[4,null,null]);
});

test('Flatiron curved bays retain glazing and joined stonework above the playable entrance',()=>{
  const building={id:'mapbox.mapbox-streets-v8/building/264768896/fixture',sourceKey:'fixture',
    outer:[[0,0,0],[.9,0,0],[1.6,0,.4],[9,0,20],[-7,0,20],[-.7,0,.4]],holes:[],baseY:.03,height:86,roofHeight:0,
    floors:21,kind:'commercial',typology:'office',groundFloorUse:'office',wallMaterial:'concrete',roofStyle:'flat',
    profile:'modern',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:3,entryFraction:.5};
  const make=(x,y)=>prepareBuildingMeshes({buildings:[building]},{id:{x,y,level:19},sourceId:'fixture',
    anchor:createGeoAnchor(geodeticDegrees(-73.98964,40.741,0)),subdivisions:1,positions:new Float32Array(12)},
    {interactiveDoors:true,deferInteriors:true});
  const result=make(154388,197067),outside=make(264000,181000);
  assert.equal(result.doors.length,1);
  assert.equal(result.doors[0].floor,outside.doors[0].floor);
  assert.ok(result.stats.shopWindows>0);
  assert.equal(outside.stats.shopWindows,0);
  assert.deepEqual(result.renderedBuildings[0].outer,building.outer);
  const {position,buildingGrid}=result.geometry.attributes;
  const tip=Array.from({length:position.count},(_,i)=>i).filter(i=>position.getZ(i)===0&&
    position.getX(i)>=0&&position.getX(i)<=.91&&position.getY(i)>20);
  assert.ok(tip.some(i=>buildingGrid.getY(i)>0));
  const lip=[];
  for(let i=0;i<position.count;i++){
    assert.ok(Number.isFinite(position.getX(i)+position.getY(i)+position.getZ(i)));
    if(position.getZ(i)<-1&&position.getY(i)>86)lip.push(position.getX(i));
  }
  assert.equal(new Set(lip).size,2);
  assert.ok(lip.length>=4);
  assert.equal(result.geometry.groups.length,0);
});

import { shelterLayout as makeRoom } from '../../demo/buildings/shelter-layout.mjs';
import { ShelterMission as TestMission } from '../../demo/game/shelter-state.mjs';

test('venue furniture leaves an aisle, keeps persistent slots, and cannot displace the first shelter',()=>{
  const shell={outer:[[0,0,0],[16,0,0],[16,0,14],[0,0,14]],holes:[],kind:'commercial'};
  const placement={at:(x,y,z)=>[x+7.25,y,-z],width:1.5,floor:0,
    inside:(x,z)=>x>0&&x<16&&z>0&&z<14};
  const program=b=>makeRoom({...shell,...b},placement);
  const variants=[
    [{venue:'hospital'},'hospital','bed'],[{use:'healthcare'},'pharmacy','cabinet'],
    [{typology:'warehouse'},'industrial','shelving'],[{kind:'industrial'},'industrial','workbench'],
    [{typology:'garage'},'parking','toolbox'],[{typology:'hotel'},'hotel','counter'],
    [{use:'education'},'school','schoolDesk'],[{typology:'office'},'office','desk'],
    [{groundFloorUse:'retail'},'market','shelving'],
  ];
  for(const [venue,name,kind] of variants){
    const plan=program(venue);
    assert.equal(plan.program,name);
    assert.equal(plan.camp,undefined);
    assert.ok(plan.items.some(item=>item.kind===kind));
    assert.ok(plan.items.every(item=>Math.abs(item.position[0]-8)>2&&item.slot>=12&&item.slot<24));
    assert.equal(new Set(plan.items.map(item=>item.slot)).size,plan.items.length);
  }
  const flat=program({kind:'residential',typology:'apartment'});
  assert.ok(flat.camp);
  assert.deepEqual(flat.items.slice(0,2).map(i=>i.kind),['box','chair']);
  const mission=new TestMission(newShelter(42));
  const item=program({use:'healthcare'}).items[0];
  assert.equal(mission.search('venue',item.slot,item.kind,false,item.supply).item,'medicine');
  assert.equal(new TestMission(mission.snapshot()).search('venue',item.slot,item.kind,false,item.supply),null);
});

test('only the chosen ground-floor pane opens, after the room is ready, including a cell reload',()=>{
  const terrain=buildTerrainCell(new MercatorCellScheme().getCellAt(geodeticDegrees(2,48,0),19),
    new TerrainSampler(syntheticElevation('flat')),8);
  const cell={root:new Group(),packet:terrain};
  const building={id:'glass-test',sourceKey:'fixture',kind:'residential',profile:'loire',
    outer:[[0,0,0],[12,0,0],[12,0,10],[0,0,10]],holes:[],baseY:.03,height:6,roofStyle:'gable',
    roofHeight:2,floors:2,groundFloorUse:'residential',wallMaterial:'plaster',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const build=()=>prepareBuildingMeshes({buildings:[building]},{sourceId:'fixture'},
    {interactiveDoors:true,deferInteriors:true,shelterEnabled:true});
  const result=build();
  const panes=result.doors.find(p=>p.room)?.panes;
  assert.ok(panes?.length);
  assert.equal(new Set(panes.map(p=>p.id)).size,panes.length);
  const pane=panes.find(p=>Math.abs(p.point[2])<.001);
  assert.ok(pane);
  const [x,,z]=pane.point;
  const foot=[x,.05,z-1.10];
  const pose={foot,footEcef:threeLocalToEcef(foot,terrain.anchor),forward:[0,0,1],up:[0,1,0]};
  let ready=false,blocked=false;
  const layer=new DoorLayer(undefined,()=>ready);
  const physics={setBuildingPortals:()=>true,raycast:()=>blocked?{distance:.25}:null};
  const portals=layer.add(cell,result.doors,physics);
  const detail=portals.detail={portals,building:result};
  const records=new Map([['cell',detail]]);
  const original=result.geometry.index.array.slice();
  assert.equal(layer.toggle(records,pose,terrain.anchor),'preparing');
  assert.deepEqual(result.geometry.index.array,original);
  blocked=true;
  assert.equal(layer.nearbyPane(records,pose,terrain.anchor),undefined);
  blocked=false;
  ready=true;
  layer.boarded=(_,key)=>key===pane.id;
  assert.notEqual(layer.toggle(records,pose,terrain.anchor),'glass');
  assert.deepEqual(result.geometry.index.array,original);
  const interior={footEcef:threeLocalToEcef([x,.05,z+1.1],terrain.anchor)};
  const targets=layer.zombieEntrances(records,interior,terrain.anchor,()=>true);
  const frame=targets.find(d=>d.id===pane.id);
  assert.ok(frame?.window&&frame.closed);
  assert.ok(frame.outside[2]<z&&frame.inside[2]>z);
  // A solid obstruction interrupts a strike even when the walker is close.
  const strike=ZombieEncounter.prototype.finishAttack;
  const walker={actions:new Map([['scratch',{time:.76,isRunning:()=>true}]]),
    state:'scratch',yaw:0,doorStrike:frame.id};
  strike.call(walker,.016,new Vector3(...foot),null,null,0,
    {move:()=>({limited:true})},targets,false);
  assert.equal(layer.brokenPanes.size,0);
  layer.boarded=undefined;
  assert.equal(layer.toggle(records,pose,terrain.anchor),'glass');
  assert.ok(!frame.closed);
  assert.equal(frame.hit(),null);
  const shards=portals.shards;
  assert.ok(shards?.geometry.getAttribute('position').count>0);
  layer.syncPanes(portals);
  assert.equal(shards,portals.shards);
  assert.equal(layer.nearbyPane(records,pose,terrain.anchor),undefined);
  const broken=original.slice();
  broken.fill(pane.vertex,pane.index,pane.index+6);
  assert.deepEqual(result.geometry.index.array,broken);
  layer.release(portals);
  assert.equal(shards.parent,null);
  const fresh=build();
  const next=layer.add(cell,fresh.doors,physics);
  next.detail={building:fresh};
  layer.syncPanes(next);
  assert.deepEqual(fresh.geometry.index.array,broken);
  assert.ok(next.shards);
  assert.ok(layer.mendPane(pane.id));
  assert.equal(next.shards,null);
  layer.restore([]);
  assert.deepEqual(fresh.geometry.index.array,original);
  layer.release(next);
  layer.dispose();
  for(const entry of [result,fresh])entry.geometry.dispose();
});

test('a small kiosk on a square gets one shop while large and tagged shells retain their floors',()=>{
  const where={z:16,x:19298,y:24633};
  const decode=(props={},span=38,sites=[{type:'Kiosk',x:2687,y:1954}])=>decodeVectorSnapshot(
    encodeMvt([rect(2668,1922,2668+span,1985)],{properties:{type:'building',height:5,...props},sites}),
    where,metadata,true).buildings[0];
  const kiosk=decode();
  assert.equal(kiosk.kind,'commercial');
  assert.equal(kiosk.groundFloorUse,'retail');
  assert.equal(kiosk.typology,'shop');
  assert.equal(kiosk.levels,1);
  assert.equal(kiosk.heightMeters,5);
  assert.deepEqual(kiosk.outer,decode({},38,[]).outer);
  assert.equal(decode({levels:2}).levels,2);
  assert.equal(decode({type:'apartments'}).typology,'apartment');
  assert.equal(decode({height:22}).levels,null);
  assert.equal(decode({},193).levels,null);
});

test('Parisian masonry bands respect mapped materials, frontage and storeys',()=>{
  const shell={id:'paris-apartment',sourceKey:'fixture',kind:'residential',profile:'masonry',
    outer:[[0,0,0],[12,0,0],[12,0,10],[0,0,10]],holes:[],baseY:.03,height:17,roofStyle:'gable',
    roofHeight:2,floors:5,groundFloorUse:'residential',wallMaterial:'stone',neighborhood:'compact',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const render=(changes={},longitude=2.35)=>prepareBuildingMeshes({buildings:[{...shell,...changes}]},
    {sourceId:'fixture',anchor:createGeoAnchor(geodeticDegrees(longitude,48.86,0))},{useModules:true});
  const result=render();
  assert.equal(result.stats.parisianBands,2);
  assert.deepEqual(result.renderedBuildings[0].outer,shell.outer);
  for(const incompatible of [{wallMaterial:'glass'},{constructionYear:1960},{neighborhood:'open'},{height:6,floors:2}]){
    assert.equal(render(incompatible).stats.parisianBands,0);
  }
  assert.equal(render({},1.2).stats.parisianBands,0);
  assert.equal(render({storefrontLocale:'fr',constructionYear:1889},1.2).stats.parisianBands,2);
});

import { PROP } from '../../demo/buildings/shelter-layout.mjs';
import { roomFixtures, furnishingShapes } from '../../demo/buildings/room-kits.mjs';

test('compact kits keep a clear path and reject lots without a safe slot',()=>{
  const geometry={local:p=>[p[0],p[2]],point:(x,z)=>[x,0,z],
    fits:(x,z,w,d)=>x-w> -1.5&&x+w<1&&z+d<2.6};
  assert.deepEqual(roomFixtures('market',geometry,0,PROP),
    [{kind:'box',position:[-1.08,0,2.2],yaw:0,supply:'water',slot:22}]);
  assert.deepEqual(roomFixtures('market',{...geometry,fits:()=>false},0,PROP),[]);
});

test('secondary fixture stations keep original loot, door clearance and a walkable central aisle',()=>{
  const models=furnishingShapes((...args)=>args);
  const feet=models.toolbox.filter(([,h,,,y])=>Math.abs(y-h/2)<.00001);
  assert.equal(feet.length,4,'workshop cabinet should rest on four feet');
  for(const [w,h,d,x,y,z] of models.toolbox){
    const [width,height,depth]=PROP.toolbox.size;
    assert.ok(w/2+Math.abs(x)<=width/2&&d/2+Math.abs(z)<=depth/2&&y+h/2<=height&&y>=h/2);
  }
  const placement={local:p=>[p[0],p[2]],point:(x,z)=>[x,0,z],fits:()=>true};
  for(const [venue,kind] of Object.entries({school:'blackboard',hospital:'privacyScreen',
    hotel:'keys',office:'pinboard',parking:'workbench',market:'cooler',pharmacy:'cooler',apartment:'sink'})){
    const plan=roomFixtures(venue,placement,0,PROP);
    const station=plan.find(item=>item.kind===kind);
    assert.ok(station?.slot>=20,venue);
    assert.ok(models[kind].length>1);
    const [w,,d]=PROP[kind].size;
    for(const [width,height,depth,x,y,z] of models[kind]){
      assert.ok(width/2+Math.abs(x)<=w/2+.001&&depth/2+Math.abs(z)<=d/2+.001,kind);
      assert.ok(y+height/2<=PROP[kind].size[1]+.001&&y-height/2>=-.001,kind);
    }
    const [x,,z]=station.position;
    assert.ok(Math.abs(x)-w/2>=1.2);
    for(const other of plan.filter(item=>item!==station)){
      const [a,,b]=other.position,[ow,,od]=PROP[other.kind].size;
      assert.ok(Math.abs(x-a)>=(w+ow)/2||Math.abs(z-b)>=(d+od)/2);
    }
    const smaller=roomFixtures(venue,{...placement,fits:(x,z)=>Math.abs(x)<=2.26&&Math.abs(Math.abs(x)-2.25)<.001},0,PROP);
    assert.deepEqual(smaller,plan.filter(i=>i.slot<20),venue);
  }
});

import { spawnOrigins } from '../../demo/game/spawn.mjs';
import { ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';

test('spawn inside a wide block can use a dry sidewalk, without moving an interior checkpoint',()=>{
  const anchor=createGeoAnchor(geodeticDegrees(-73.99,40.741,0));
  const block={sourceKey:'block',id:'1',outer:[[-25,0,-25],[25,0,-25],[25,0,25],[-25,0,25]],holes:[]};
  const bundle={packet:{anchor},buildings:{buildings:[block]}};
  assert.deepEqual(spawnOrigins(anchor,[bundle]),[]);
  const pavement=(x,mode)=>({positions:new Float32Array([x,0,-1,x+1,0,1,x+2,0,-1]),
    walkableIndices:new Uint16Array([0,1,2]),paintCoordinates:new Float32Array([0,0,mode,0,0,mode,0,0,mode])});
  bundle.roadSurface=pavement(26,0);
  const nearby={packet:{anchor},roadSurface:pavement(-31,ROAD_MATERIAL_MODE.paving)};
  const x=origins=>origins.map(o=>Math.round(ecefToThreeLocal(o,anchor)[0]));
  assert.deepEqual(x(spawnOrigins(anchor,[bundle,nearby])),[-30,27]);
  assert.deepEqual(x(spawnOrigins(anchor,[bundle,nearby],'block/1')),[0]);
  nearby.water={positions:nearby.roadSurface.positions,indices:[0,1,2]};
  assert.deepEqual(x(spawnOrigins(anchor,[bundle,nearby])),[27]);
});

test('outdoor spawn prefers a clear view over a window immediately in front of the camera',()=>{
  const anchor=createGeoAnchor(geodeticDegrees(-73.99,40.741,0));
  const wall={outer:[[-15,0,-12],[15,0,-12],[15,0,-.52],[-15,0,-.52]],holes:[]};
  const candidates=spawnOrigins(anchor,[{packet:{anchor},buildings:{buildings:[wall]}}]);
  assert.ok(ecefToThreeLocal(candidates[0],anchor)[2]>2);
  assert.ok(candidates.some(point=>Math.hypot(...ecefToThreeLocal(point,anchor))<.001));
});

test('the first playable view does not point straight into a window two metres ahead',()=>{
  const anchor=createGeoAnchor(geodeticDegrees(-73.99,40.741,0));
  const wall={outer:[[-15,0,-12],[15,0,-12],[15,0,-2],[-15,0,-2]],holes:[]};
  const bundle={packet:{anchor},buildings:{buildings:[wall]}};
  const starts=spawnOrigins(anchor,[bundle],undefined,0);
  assert.ok(ecefToThreeLocal(starts[0],anchor)[2]>3);
  assert.ok(Math.hypot(...ecefToThreeLocal(spawnOrigins(anchor,[bundle],undefined,Math.PI)[0],anchor))<.001);
});

test('arrival sight line clears neighbouring walls and parked vans',()=>{
  const anchor=createGeoAnchor(geodeticDegrees(-73.99,40.741,0));
  const wall={outer:[[-15,0,-12],[15,0,-12],[15,0,-.52],[-15,0,-.52]],holes:[]};
  const vehicles=[{body:'delivery',right:[1,0,0],up:[0,1,0],forward:[0,0,1],position:[0,0,7]}];
  const starts=spawnOrigins(anchor,[{packet:{anchor},buildings:{buildings:[wall]},vehicles}],undefined,0);
  const [x,,z]=ecefToThreeLocal(starts[0],anchor);
  assert.ok(z>10||Math.abs(x)>16);
});

import {planZones, floorHeights, stageZones} from '../../demo/buildings/interior-zones.mjs';

test('floor zones preserve the courtyard, stairs, access and saved searches across two storeys',()=>{
  const shell={id:'zones',sourceKey:'fixture',kind:'residential',profile:'loire',
    outer:[[0,0,0],[16,0,0],[16,0,13],[12,0,13],[12,0,16],[0,0,16]],
    holes:[[[1,0,7],[1,0,11],[4,0,11],[4,0,7]]],baseY:.03,height:7,roofStyle:'gable',
    roofHeight:2,floors:2,groundFloorUse:'residential',wallMaterial:'plaster',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const {doors}=prepareBuildingMeshes({buildings:[shell]},{sourceId:'fixture'},
    {interactiveDoors:true,deferInteriors:true,shelterEnabled:true});
  const plan=doors.find(d=>d.room);
  const heights=floorHeights(plan);
  assert.equal(heights.length,2);
  const keys=new Set();
  for(const [level,y] of heights.entries()){
    const existing=level?[]:plan.shelter.items;
    const floor=planZones(plan,doors,level,existing);
    assert.ok(floor.accessible,'reachable floor '+level);
    assert.ok(floor.zones.length>=2);
    assert.deepEqual(floor.items,planZones(plan,doors,level,existing).items);
    assert.ok(floor.refresh([...floor.items,...existing]));
    for(const i of floor.items){
      const [x,h,z]=i.position;
      assert.equal(h,y);
      assert.ok(!(x>=1&&x<=4&&z>=7&&z<=11));
      assert.ok(!keys.has(i.slot));
      keys.add(i.slot);
    }
    const wall=floor.items.find(i=>i.kind==='partition');
    assert.ok(wall);
    const [x,,z]=wall.position,dx=Math.sin(wall.yaw)*.82,dz=Math.cos(wall.yaw)*.82;
    const from=[x-dx,y,z-dz],to=[x+dx,y,z+dz];
    assert.equal(floor.clear(from,to),false);
    assert.ok(floor.guide(from,to));
    const fixture=floor.items.find(i=>PROP[i.kind].search);
    const mission=new TestMission(newShelter(42));
    assert.ok(mission.search('zones',fixture.slot,fixture.kind));
    assert.equal(new TestMission(mission.snapshot()).search('zones',fixture.slot,fixture.kind),null);
  }
});

import { windowPassage } from '../../demo/buildings/window-passage.mjs';
test('window passage checks width, sill, mullions and both approaches before lifting',()=>{
  const frame=createGeoAnchor(geodeticDegrees(1.95,47.93,0));
  const pane={point:[2,1.3,0],width:1,height:1.75,yaw:0,clearSpan:true};
  const door={handle:{cell:{packet:{anchor:frame}}},plan:{floor:0,building:{
    outer:[[0,0,0],[6,0,0],[6,0,9],[0,0,9]],holes:[]}}};
  const pose={foot:[2,.01,-.96],up:[0,1,0]};
  const physics={raycast:from=>({distance:from[1],normal:[0,1,0]}),hasSupport:()=>true,
    move:({foot},delta)=>({position:foot.map((v,i)=>v+delta[i])})};
  const plan=patch=>windowPassage({...pane,...patch},door,pose,frame,physics);
  assert.equal(plan({}).length,3);
  assert.ok(plan({}).at(-1)[2]>.9);
  for(const patch of [{clearSpan:false},{height:1.46},{width:.4},{point:[2,2.1,0]}])assert.equal(plan(patch),undefined);
  pose.foot[2]=.87;
  assert.ok(plan({}).at(-1)[2]<-.9);
  physics.move=()=>({limited:true});
  assert.equal(plan({}),undefined);
});

test('a long school wing checks the exit beyond the original 40 m window',()=>{
  const shell={kind:'civic',use:'education',height:4,baseY:0,
    outer:[[-46,0,0],[12,0,0],[12,0,10],[-46,0,10]],holes:[]};
  const door=(x)=>({hinge:[x,0,0],dx:1,dz:0,width:1.6,floor:0});
  const plan={...door(0),ceiling:3.75,building:shell,shelter:{program:'school',azimuth:0}};
  const floor=planZones(plan,[plan,door(-44)],0,[]);
  assert.equal(floor.accessible,true);
  assert.ok(floor.items.length>1);
  assert.ok(floor.guide([0,0,1],[-43,0,1]));
});

test('a stairwell blocks interaction across the shaft but leaves both landings clear',()=>{
  const building={kind:'house',height:7,baseY:0,
    outer:[[-6,0,0],[6,0,0],[6,0,10],[-6,0,10]],holes:[]};
  const stairClearance={origin:[0,0,0],axes:[1,0,0,1],reserved:[0,0,1,6]};
  const plan={hinge:[-1,0,0],dx:1,dz:0,width:1.6,floor:0,ceiling:3.75,
    building,shelter:{program:'house',azimuth:0,stairClearance}};
  const floor=planZones(plan,[plan],0,[]);
  for(const z of [.72,3,5.36]){
    assert.equal(floor.clear([-.4,0,z],[1.35,0,z]),z!==3);
  }
});

test('cabinet search animates the real front without duplication or a residual gap on cancellation',()=>{
  const scene=new Group(),camera=new PerspectiveCamera();
  const layer=new ShelterLayer({scene,camera},newShelter(42),null,null,{models:new Map()});
  try{
    for(const kind of ['cooler','linen','cabinet']){
      const mesh=new Group();
      const closed=mesh.geometry=layer.geometry.get(kind);
      mesh.rotation.y=.83;mesh.position.set(1,2,3);
      camera.position.copy(mesh.localToWorld(new Vector3(0,1.52,1.2)));
      let grip;
      const action=layer.inspect({mesh,kind},{reachDoor:fn=>{grip=fn;}});
      const leaf=mesh.children[0],body=mesh.geometry;
      assert.equal(body,layer.geometry.get(kind+'Open'));
      const fixed=body.attributes.position.count;
      assert.equal(fixed+leaf.geometry.attributes.position.count,closed.attributes.position.count);
      leaf.updateMatrix();
      const point=new Vector3(),normal=new Vector3(),expected=new Vector3();
      for(let i=0;i<closed.attributes.position.count;i++){
        expected.fromBufferAttribute(closed.attributes.position,i);
        if(i<fixed)point.fromBufferAttribute(body.attributes.position,i);
        else point.fromBufferAttribute(leaf.geometry.attributes.position,i-fixed).applyMatrix4(leaf.matrix);
        assert.ok(expected.distanceTo(point)<.00001,kind);
      }
      assert.ok(grip(point,normal));
      const initial=point.clone();
      action.move(.53);
      assert.ok(grip(point,normal));
      assert.ok(point.distanceTo(initial)>.29);
      action.close();
      assert.equal(mesh.geometry,closed);
      assert.equal(mesh.children.length,0);
      assert.equal(grip(point,normal),false);
      const again=layer.inspect({mesh,kind});
      action.close();
      assert.equal(mesh.geometry,body);
      again.move(1);again.close();
      assert.equal(mesh.geometry,closed);
    }
  }finally{layer.dispose();}
});

test('search respects a rotated tall obstruction and leaves first-person clearance for the panel',()=>{
  const scene=new Group(),camera=new PerspectiveCamera();
  const layer=new ShelterLayer({scene,camera},newShelter(42),null,null,{models:new Map()});
  try{
    const anchor=createGeoAnchor(geodeticDegrees(1.95,47.93,0));
    const mesh=new Group();
    const item={id:1,kind:'cabinet',yaw:0,position:[0,0,0],mesh};
    const barrier={id:2,kind:'keys',yaw:.65,position:[0,0,.91],mesh:new Group()};
    const point=[0,0,1.81];
    const room={id:'fixture',heights:[0],plan:{floor:0},floors:new Map(),items:[item,barrier],handle:{cell:{packet:{anchor}}}};
    camera.position.set(0,1.6,1.81);
    camera.lookAt(0,.92,0);
    const suggest=()=>layer.suggest({},anchor,null,{room,point});
    assert.notEqual(suggest()?.item,item);
    barrier.position[0]=1.7;
    assert.equal(suggest()?.item,item);
    const plan={hinge:[.6,0,.8],dx:0,dz:1,width:1.28,leafBottom:.01,leafTop:2.1};
    const door={plan,progress:1,broken:false};
    room.doors=[door];
    assert.notEqual(suggest()?.item,item,'open leaf hides the cabinet');
    door.broken=true;
    assert.equal(suggest()?.item,item);
    door.broken=false;
    door.progress=0;
    assert.equal(suggest()?.item,item);
    Object.assign(plan,{hinge:[-.6,0,.8],dx:1,dz:0,sliding:true});
    assert.notEqual(suggest()?.item,item);
    door.progress=1;
    assert.equal(suggest()?.item,item);
    Object.assign(plan,{sliding:false,loading:true});
    assert.equal(suggest()?.item,item);
    door.progress=0;
    assert.notEqual(suggest()?.item,item);
    mesh.rotation.y=.72;
    mesh.position.set(3,0,1);
    for(const distance of [.55,1.73]){
      camera.position.copy(mesh.localToWorld(new Vector3(0,1.4,distance)));
      const action=layer.inspect(item);
      action.move(.5);
      const door=mesh.children[0];
      const edge=door.position.z-door.scale.x*Math.sin(door.rotation.y);
      assert.ok(edge<distance-.15&&edge>.3);
      if(distance>1)assert.equal(door.rotation.y,-.95);
      action.close();
      assert.equal(mesh.children.length,0);
    }
  }finally{layer.dispose();}
});

import { highHall, hallPanels } from '../../demo/buildings/high-hall.mjs';
test('high hall relief stays on blind edges and preserves openings and the original envelope',()=>{
  const shell={id:'nave',sourceKey:'fixture',kind:'civic',typology:'place-of-worship',use:'religious',profile:'loire',
    outer:[[0,0,0],[15,0,0],[15,0,38],[0,0,38]],holes:[],baseY:.03,height:39,roofStyle:'flat',roofHeight:0,
    floors:1,groundFloorUse:'public',wallMaterial:'stone',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,
    entryEdge:1,partyWallEdges:[2]};
  assert.ok(highHall(shell));
  for(const patch of [{height:10},{floors:3},{use:'education'},{profile:'modern'},{minHeightMeters:4},{roofTower:{}}])
    assert.equal(highHall({...shell,...patch}),false);
  for(const span of [5.4,11,15,34,64]){
    const count=[];
    for(const detail of [false,true]){
      let n=0;
      hallPanels(span,39,-2,detail,points=>{
        for(const [x,y,z] of points)assert.ok(x>=0&&x<=span&&y>=-2&&y<=39&&z>=0&&z<=.18);
        n+=points.length;
      });
      count.push(n);
    }
    assert.ok(count[0]>0&&count[0]<=340&&count[1]>count[0]);
  }
  const build=showUses=>prepareBuildingMeshes({buildings:[shell]},{sourceId:'fixture'},
    {interactiveDoors:true,deferInteriors:true,showUses});
  const base=build(true),now=build(false);
  assert.ok(now.stats.triangles>base.stats.triangles);
  assert.ok(now.doors.length);
  assert.deepEqual(now.doors.map(d=>d.hinge),base.doors.map(d=>d.hinge));
  assert.deepEqual(now.doors.map(d=>d.collision),base.doors.map(d=>d.collision));
});

test('two upper studios share a landing with separate reachable openings and loot keys',()=>{
  const shell={kind:'residential',typology:'apartment',baseY:0,height:6,holes:[]};
  const door={hinge:[-.8,0,0],dx:1,dz:0,width:1.6,floor:0};
  for(const [width,depth] of [[16,13],[8.2,16],[7,7]]){
    const building={...shell,outer:[[-width/2,0,0],[width/2,0,0],[width/2,0,depth],[-width/2,0,depth]]};
    const stairs={routes:[[[0,0,1],[0,3,1]]]};
    const plan={...door,building,ceiling:2.8,interiorTop:5.86,room:{interior:{stairs}},shelter:{program:'apartment',azimuth:0}};
    const floor=planZones(plan,[door],1);
    assert.ok(floor.refresh(floor.items));
    assert.equal(floor.paired,depth>8);
    if(!floor.paired)continue;
    assert.deepEqual(floor.zones.map(z=>z.label),['Studio 101','Studio 102']);
    const desks=floor.items.filter(i=>i.kind==='desk');
    assert.equal(desks.length,2);
    assert.notEqual(desks[0].slot,desks[1].slot);
    for(const item of desks){
      assert.ok(floor.guide([0,3,1],item.position));
      assert.equal(floor.label(item.position),item.zone);
    }
    assert.equal(floor.clear(desks[0].position,desks[1].position),false);
    assert.equal(planZones(plan,[door],1,[],false).paired,false);
  }
});

test('studio leaves block vision, admit a walker after a noisy breach and survive reloading',()=>{
  const id=new MercatorCellScheme().getCellAt(geodeticDegrees(1.95,47.93,0),19);
  const terrain=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),16);
  const frame=terrain.anchor,physics=new TerrainPhysics([terrain],frame);
  const building={id:'studios',sourceKey:'fixture',kind:'residential',typology:'apartment',baseY:0,height:6,holes:[],
    outer:[[-8,0,0],[8,0,0],[8,0,14],[-8,0,14]]};
  const floor=3;
  const [a,b,c,d]=building.outer.map(([x,,z])=>[x,floor,z]);
  const plan={id:'fixture/studios',building,hinge:[-.8,0,0],dx:1,dz:0,width:1.6,floor:0,ceiling:2.86,
    leafBottom:.01,leafTop:2.1,leafDepth:.04,color:new Color(0x756453),surfaces:[a,c,b,a,d,c],
    room:{interior:{stairs:{routes:[[[0,0,1],[0,3,1]]]}}},shelter:{program:'apartment',azimuth:0,items:[]},interiorTop:5.86};
  const layer=new DoorLayer();
  const cell={root:new Group(),packet:terrain};
  const scene=new Group(),camera=new PerspectiveCamera();
  const props={models:new Map(),contactShadows(){return Object.assign(new Group(),{dispose(){}});}};
  const shelter=new ShelterLayer({scene,camera},newShelter(42),null,null,props);
  const detail={portals:layer.add(cell,[plan],physics)};
  const records=new Map([['studios',detail]]);
  const layout=shelter.prepareLayout(detail,plan);
  assert.ok(layout.floor);
  assert.equal(shelter.rooms.size,0);
  assert.equal(detail.portals.doors.length,1);
  shelter.mount(detail,plan,layout);
  const home=shelter.rooms.get(plan.id);
  assert.equal(home.floors.get(0),layout.floor);
  assert.ok(shelter.furnish(home,1));
  shelter.collide(home.handle);
  const level=home.floors.get(1),[gate,other]=level.passages;
  assert.equal(detail.portals.doors.length,3);
  assert.equal(home.doors.length,1);
  const at=t=>[gate.hinge[0]+gate.dx*.63-gate.dz*t,3.019,gate.hinge[2]+gate.dz*.63+gate.dx*t];
  assert.ok(!level.clear(at(-.76),at(1.3)));
  const pose={foot:at(1.52),footEcef:threeLocalToEcef(at(1.52),frame),forward:[gate.dz,0,-gate.dx],up:[0,1,0]};
  const doors=layer.zombieEntrances(records,pose,frame);
  assert.equal(doors.filter(d=>d.interior).length,2);
  const zombie=new ZombieEncounter({scene:new Group(),
    animations:['sleep','idle','lurking','stagger','shamble','chase','attack','scratch','death','recoil','notice']
      .map(name=>new AnimationClip(name,1,[]))},scene,undefined,undefined,1);
  zombie.position=threeLocalToEcef(at(-.93),frame);
  zombie.yaw=Math.atan2(-gate.dz,gate.dx);
  zombie.play('sleep');
  const tick=()=>zombie.update(1/60,pose,frame,physics,{doors,shelterId:plan.id});
  for(let i=0;i<60;i++)tick();
  assert.ok(!zombie.seesPlayer&&!zombie.engaged);
  zombie.disturb(pose.footEcef,15,plan.id);
  for(let i=0;i<450&&!gate.door.broken;i++){
    tick();
    if(!gate.door.broken)assert.ok(!zombie.seesPlayer);
  }
  assert.ok(gate.door.broken,JSON.stringify(layer.damageSnapshot()));
  assert.ok(level.clear(at(-.76),at(1.3)));
  for(let i=0;i<210&&!gate.contains(zombie.model.position.toArray());i++)tick();
  assert.ok(gate.contains(zombie.model.position.toArray()));
  assert.ok(!other.door.broken);
  const damage=layer.damageSnapshot();
  assert.deepEqual(damage,[[gate.door.plan.id,6]]);
  const handles=detail.portals.meshes.length;
  shelter.release(home.handle);
  assert.equal(detail.portals.doors.length,1);
  assert.ok(detail.portals.meshes.length<handles);
  layer.restore([],undefined,undefined,undefined,damage);
  const stale=shelter.prepareLayout(detail,plan);
  stale.capacity--;
  shelter.mount(detail,plan,stale);
  const second=shelter.rooms.get(plan.id);
  assert.notEqual(second.floors.get(0),stale.floor);
  assert.ok(shelter.furnish(second,1));
  const restored=second.floors.get(1).passages[0].door;
  assert.ok(restored.broken);
  assert.ok(restored.visual.every(v=>v.scars?.parent===v.leaf));
  const repaired=layer.reinforce(records,pose,frame);
  assert.ok(repaired.repaired&&restored.reinforced);
  assert.ok(restored.visual.every(v=>!v.scars&&v.boards));
  assert.equal(layer.hit(restored).remaining,9);
  layer.update(.045,records,pose,frame);
  assert.equal(restored.visual.filter(v=>v.stage===1&&v.scars).length,1);
  assert.deepEqual(layer.damageSnapshot(),[[restored.plan.id,1,true]]);
  assert.equal(detail.portals.meshes.length,handles);
  zombie.dispose();shelter.dispose();layer.release(detail.portals);layer.dispose();
});

test('garage apron meets both wheels and rejects a buried crest, steep grade or short driveway',()=>{
  const base={at:(x,y,z)=>[x,y,-z],width:2.6,character:'service',margin:.1,garage:true,setback:1.55,
    floor:.19,ground:x=>.015*x};
  const ramp=planEntryApproach(base);
  assert.ok(ramp.apron);
  assert.equal(ramp.treads.length,0);
  assert.equal(ramp.surfaces.length,6);
  assert.equal(ramp.sides.length,2);
  assert.equal(ramp.depth,1.25);
  for(const [x,y,z] of ramp.surfaces){
    if(z===0)assert.equal(y,base.floor);
    else assert.ok(Math.abs(y-base.ground(x)-.004)<.00001);
  }
  for(const patch of [{setback:.95},{floor:.4},{ground:x=>x*.085},{ground:(_x,z)=>z>.25&&z<.8?.26:0}]){
    assert.equal(planEntryApproach({...base,...patch}),null);
  }
});

test('parking paint reserves one clear stall and respects a courtyard and side garage',()=>{
  const shell={kind:'industrial',typology:'garage',height:4,baseY:0,
    outer:[[-8,0,0],[8,0,0],[8,0,14],[-8,0,14]],holes:[]};
  const plan={hinge:[-1.3,0,0],dx:1,dz:0,width:2.6,floor:0,ceiling:3.75,loading:true,
    building:shell,shelter:{program:'parking',azimuth:0}};
  const floor=planZones(plan,[plan],0,[]);
  assert.equal(floor.parking.length,1);
  assert.equal(floor.label([0,0,4]),'Stationnement');
  assert.equal(floor.blocksParking({kind:'box',position:[1.18,0,4.7],yaw:0}),true);
  assert.equal(floor.items.some(i=>floor.blocksParking(i)),false);
  assert.ok(floor.refresh(floor.items));
  const court={...shell,holes:[[[-.5,0,3],[-.5,0,6],[1,0,6],[1,0,3]]]};
  assert.equal(planZones({...plan,building:court},[plan],0,[]).parking.length,0);
  const house={...plan,loading:false,shelter:{program:'apartment',azimuth:0}};
  const side={...plan,hinge:[8,0,6],dx:0,dz:1,id:'house/garage'};
  const mixed=planZones(house,[house,side],0,[]);
  assert.equal(mixed.label([4,0,7]),'Stationnement');
  assert.equal(mixed.items.some(i=>mixed.blocksParking(i)),false);
});

test('estimated roof deck shares its stair void with the ceiling, physics, saves and furnishing plan',()=>{
  const shell={id:'deck',sourceKey:'fixture',kind:'residential',profile:'loire',
    outer:[[-8,0,0],[8,0,0],[8,0,13],[-8,0,13]],holes:[],baseY:.03,height:3.6,
    roofStyle:'flat',roofHeight:0,roofAuthority:'estimated',heightAuthority:'mapped',
    floors:1,groundFloorUse:'residential',wallMaterial:'plaster',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const make=changes=>prepareBuildingMeshes({buildings:[{...shell,...changes}]},{sourceId:'fixture'},
    {interactiveDoors:true,deferInteriors:true,shelterEnabled:true});
  for(const [floors,height] of [[1,3.6],[2,5.6]]){
    const packet=make({floors,height}),plan=packet.doors[0],access=plan.roofAccess;
    assert.equal(plan.storeys,floors);
    assert.equal(access.level,floors);
    assert.equal(access.height,height+shell.baseY);
    const interior=plan.room.interior;
    assert.equal(interior.stairs.routes.length,floors);
    assert.equal(interior.stairs.routes.at(-1).at(-1)[1],access.height);
    const base=make({floors,height,roofAuthority:'surveyed'}).doors[0];
    assert.deepEqual(plan.shelter.items,base.shelter.items);
    assert.deepEqual(plan.shelter.camp,base.shelter.camp);
    const floor=planZones(plan,[plan],floors);
    assert.ok(floor.accessible&&floor.refresh(floor.items));
    assert.deepEqual(floor.items.map(i=>i.kind),['toolbox']);
    assert.equal(floor.label(floor.items[0].position),'Toit-terrasse');
    const area=points=>points.reduce((sum,[x,,z],i)=>{
      const [u,,v]=points[(i+1)%points.length];
      return sum+(x*v-z*u)/2;
    },0);
    const expected=Math.abs(area(shell.outer))-Math.abs(area(access.opening));
    const surface=points=>{
      let total=0;
      for(let i=0;i<points.length;i+=3)total+=Math.abs(area(points.slice(i,i+3)));
      return total;
    };
    assert.ok(Math.abs(surface(access.deck)-expected)<1e-6);
    assert.ok(Math.abs(surface(floors===1?interior.solids.slice(0,interior.ceilingFaces):interior.upperCeilings)-expected)<1e-6);
    const index=packet.geometry.index.array,pos=packet.geometry.attributes.position;
    const visible=[];
    for(let i=0;i<index.length;i+=3){
      const tri=[0,1,2].map(j=>new Vector3().fromBufferAttribute(pos,index[i+j]).toArray());
      if(tri.every(p=>Math.abs(p[1]-access.height)<.001))visible.push(...tri);
    }
    assert.ok(Math.abs(surface(visible)-expected)<.01,'opaque roof must leave the opening visible');
    assert.equal(plan.surfaces.filter(p=>Math.abs(p[1]-access.height)<.001).length>=access.deck.length,true);
  }
  for(const patch of [{roofAuthority:'surveyed'},{roofStyle:'gable',roofHeight:2},{roofAuthority:'tagged'},
    {holes:[[[1,0,3],[1,0,7],[5,0,7],[5,0,3]]]}]){
    assert.equal(make(patch).doors[0]?.roofAccess,undefined);
  }
});

test('hillside cellar uses only a dry foundation and a two-way stair below the entrance',()=>{
  const shell={id:'hillside',sourceKey:'fixture',kind:'residential',profile:'loire',
    outer:[[-8,2.95,0],[8,2.95,0],[8,0,20],[-8,0,20]],holes:[],baseY:3,height:3.55,
    roofStyle:'gable',roofHeight:1.75,roofAuthority:'tagged',heightAuthority:'mapped',
    floors:1,groundFloorUse:'residential',wallMaterial:'plaster',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const sampler=new TerrainSampler(syntheticElevation('flat'));
  const anchorPoint=geodeticDegrees(0,0,0);
  const cellId=new MercatorCellScheme().getCellAt(anchorPoint,19);
  const prepared=buildTerrainCell(cellId,sampler,8);
  const make=(h,south=24)=>{
    const grid={sourceId:'fixture',positions:new Float32Array([-20,2.95,-3,20,2.95,-3,-20,2.95,0,20,2.95,0,-20,h,7,20,h,7,-20,h,south,20,h,south]),
      indices:new Uint16Array([0,2,1,1,2,3,2,4,3,3,4,5,4,6,5,5,6,7])};
    const packet=prepareBuildingMeshes({buildings:[shell]},grid,{interactiveDoors:true,deferInteriors:true,shelterEnabled:true});
    return {plan:packet.doors[0],grid};
  };
  assert.equal(make(.66).plan.cellarAccess,undefined);
  assert.equal(make(0,10).plan.cellarAccess,undefined);
  const {plan,grid}=make(0),{interior}=plan.room;
  assert.ok(plan.cellarAccess);
  assert.equal(plan.storeys,1);
  assert.deepEqual(plan.shelter.items,make(.66).plan.shelter.items);
  const upper=planZones(plan,[plan],0,plan.shelter.items),lower=planZones(plan,[plan],1);
  assert.ok(upper.accessible&&lower.accessible);
  assert.ok(lower.items.length>=2&&lower.refresh(lower.items));
  assert.ok(lower.items.every(item=>item.slot>=4000&&item.slot<4096));
  assert.ok(lower.guide(interior.stairs.routes[0][0],lower.items[0].position));
  assert.equal(lower.items[0].supply,'cannedFood');
  assert.equal(lower.label(lower.items[0].position),'Cave');
  const terrain={...prepared,positions:grid.positions,indices:grid.indices};
  const world=new TerrainPhysics([terrain],terrain.anchor);
  const index=points=>new TriangleIndex(new Float32Array(points.flat()),Uint16Array.from(points,(_,i)=>i));
  world.setBuildingPortals(terrain,index(plan.surfaces),null);
  world.setBuildingWalls(terrain,index(interior.solids));
  const route=interior.stairs.routes[0];
  const seat=p=>new MetricPlayer(threeLocalToEcef(p,terrain.anchor),terrain.anchor,world,true);
  let player=seat(route.at(-1));
  const point=()=>ecefToThreeLocal(player.state.ecefPosition,terrain.anchor);
  function walk(target){
    for(let i=0;i<420;i++){
      const [x,,z]=point(),dx=target[0]-x,dz=target[2]-z;
      if(Math.hypot(dx,dz)<.05)break;
      player.look(Math.atan2(dx,-dz)-player.state.headingRad,0,true);
      player.step(1/60,{forward:.34,right:0,sprint:false,jump:false});
    }
    const p=point();
    assert.ok(Math.hypot(...p.map((n,i)=>n-target[i]))<.09&&player.state.grounded,JSON.stringify({target,p}));
  }
  walk(route[0]);
  player=seat(point());
  walk(route.at(-1));
  const enemy=new ZombieEncounter({
    scene:new Group(),
    animations:['idle','lurking','stagger','shamble','chase','attack','scratch','death','recoil','notice']
      .map(name=>new AnimationClip(name,1,[])),
  },new Group(),undefined,undefined,1);
  const zombie=new Vector3().fromArray(route.at(-1));
  for(const end of [route[0],route.at(-1)]){
    const goal=new Vector3().fromArray(end);
    for(let i=0;i<1800&&Math.abs(zombie.y-goal.y)>.16;i++)
      enemy.followStairs(1/60,zombie,goal,[route],world);
    assert.ok(Math.abs(zombie.y-goal.y)<.16);
    enemy.stairTarget=undefined;
  }
  enemy.dispose();
  world.dispose();
});

import { driveStep, placeVehicle } from '../../src/runtime/vehicle-motion.ts';

test('multi-storey parking keeps the vehicle path clear from the street to the upper bay and back',()=>{
  const shell={id:'parking',sourceKey:'fixture',kind:'industrial',profile:'loire',typology:'garage',houseAccess:{garage:'observed'},
    garageAccess:{edge:0,fraction:.5},outer:[[-9,0,0],[9,0,0],[9,0,42],[-9,0,42]],
    holes:[],baseY:.14,height:6.4,roofStyle:'flat',roofHeight:0,floors:2,groundFloorUse:'service',
    wallMaterial:'plaster',wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const make=changes=>prepareBuildingMeshes({buildings:[{...shell,...changes}]},{sourceId:'fixture'},
    {interactiveDoors:true,deferInteriors:true,shelterEnabled:true});
  const packet=make({}),plan=packet.doors[0],ramp=plan.parkingRamp;
  assert.ok(ramp&&ramp.grade<=.15);
  assert.equal(plan.storeys,2);
  assert.equal(plan.room.interior.stairs.routes.length,1);
  assert.equal(make({floors:1}).doors[0].parkingRamp,undefined);
  assert.equal(make({outer:shell.outer.map(([x,y,z])=>[x,y,z*.6])}).doors[0].parkingRamp,undefined);
  const hole=[[[-.7,0,12],[-.7,0,15],[.7,0,15],[.7,0,12]]];
  assert.equal(make({holes:hole}).doors[0].parkingRamp,undefined);
  const levels=[0,1].map(level=>planZones(plan,[plan],level,level?[]:plan.shelter.items));
  assert.equal(levels[0].parking.length,0);
  assert.equal(levels[1].parking.length,1);
  for(const [i,f] of levels.entries()){
    const items=i?f.items:[...plan.shelter.items,...f.items];
    assert.ok(f.accessible&&f.refresh(items));
    assert.ok(items.every(item=>!f.blocksParking(item)));
  }
  const prepared=buildTerrainCell(new MercatorCellScheme().getCellAt(geodeticDegrees(0,0,0),19),
    new TerrainSampler(syntheticElevation('flat')),8);
  const terrain={...prepared,positions:new Float32Array([-30,0,-15,30,0,-15,-30,0,50,30,0,50]),
    indices:new Uint16Array([0,2,1,1,2,3])};
  const world=new TerrainPhysics([terrain],terrain.anchor);
  const index=points=>new TriangleIndex(new Float32Array(points.flat()),Uint16Array.from(points,(_,i)=>i));
  world.setBuildingPortals(terrain,index(plan.surfaces),null);
  world.setBuildingWalls(terrain,buildBuildingWallIndex(terrain,
    {schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId,buildings:[shell]},
    undefined,undefined,new Map([[shell.id,[plan.collision]]])));
  const up=[0,1,0];
  for(const body of ['hatchback','estate','cab']){
    let pose=placeVehicle(world,{body,seed:1,position:[0,0,-4],right:[1,0,0],up,forward:[0,0,1]});
    assert.ok(pose);
    for(const direction of [1,-1]){
      const target=direction===1?ramp.end+3.59:-4;
      for(let i=0;i<1200&&direction*(target-pose.position[2])>.03;i++){
        const step=driveStep(world,pose,up,direction*3,{forward:direction,right:0,jump:false},1/60);
        assert.equal(step.blocked,null,body+' at '+pose.position);
        pose=step.pose;
      }
      assert.ok(Math.abs(pose.position[2]-target)<.08);
      assert.ok(Math.abs(pose.position[1]-(direction===1?ramp.high:0))<.025);
      pose=placeVehicle(world,pose);
      assert.ok(pose);
    }
  }
  world.dispose();
});

test('public wings preserve courtyard, wayfinding, searchable slots and door clearance',()=>{
  const building={kind:'civic',height:4,baseY:0,
    outer:[[-28,0,0],[32,0,0],[32,0,21],[-28,0,21]],
    holes:[[[-10,0,8],[-4,0,8],[-4,0,14],[-10,0,14]]]};
  const door=x=>({hinge:[x-.8,0,0],dx:1,dz:0,width:1.6,floor:0});
  for(const program of ['school','office','hotel','hospital','market','industrial','pharmacy']){
    const plan={...door(0),ceiling:3.75,building,shelter:{program,azimuth:0}};
    const create=options=>planZones(plan,[plan,door(-23)],0,[],true,options);
    const floor=create(),{items,passages,extensions}=floor;
    assert.ok(passages.length>=2,program);
    assert.equal(passages.length,extensions.length);
    assert.equal(new Set(items.map(i=>i.slot)).size,items.length);
    assert.deepEqual(items,create().items);
    assert.ok(floor.refresh(items));
    assert.ok(floor.guide([0,0,1],[-23,0,1]));
    for(const [index,gate] of passages.entries()){
      const {hinge:[x,,z],width,dx,dz,label}=gate;
      const at=t=>[x+dx*width/2-dz*t,0,z+dz*width/2+dx*t];
      assert.equal(floor.label(at(1)),label);
      assert.ok(floor.guide([0,0,1],at(1)));
      gate.door={progress:0};
      assert.equal(floor.clear(at(-.76),at(1)),false);
      gate.door.progress=1;
      assert.ok(floor.clear(at(-.76),at(1)));
      const {area:[a,b,c,d],kit}=extensions[index];
      assert.ok(c<-10||a>-4||d<8||b>14);
      assert.ok(kit.every(i=>i.slot>=2048&&i.slot<2208&&i.wing===gate.id));
    }
    const base=items.filter(i=>!i.wing).length;
    assert.equal(create({capacity:base+extensions[0].kit.length-1}).passages.length,0);
    const moved=create({blockers:[extensions[0].kit[0]]});
    assert.ok(!moved.passages.some(p=>p.id===passages[0].id));
    assert.deepEqual(moved.items.filter(i=>i.wing===passages.at(-1).id),extensions.at(-1).kit);
  }
});

test('a large school wing retains complete classrooms on a coarse navigation grid',()=>{
  const building={kind:'civic',height:4,baseY:0,
    outer:[[-50,0,0],[57,0,0],[57,0,90],[36,0,90],[36,0,19],[-37,0,19],[-37,0,90],[-50,0,90]],holes:[]};
  const plan={hinge:[-.8,0,0],dx:1,dz:0,width:1.6,floor:0,ceiling:3.75,building,shelter:{program:'school',azimuth:0}};
  const floor=planZones(plan,[plan],0);
  assert.ok(floor.extensions.length>=2);
  assert.ok(floor.refresh(floor.items));
  const classrooms=floor.extensions.filter(r=>r.label.startsWith('Classe'));
  assert.ok(classrooms.length);
  for(const {kit} of classrooms){
    for(const kind of ['schoolDesk','schoolSeat'])assert.equal(kit.filter(i=>i.kind===kind).length,4);
  }
  assert.ok(floor.items.some(i=>i.kind==='toilet'));
  assert.ok(floor.items.some(i=>i.kind==='diningTable'));
  assert.ok(floor.items.some(i=>i.kind==='bed'));
});

test('school services keep one class, stable saved desks and reachable supplies across reloads',()=>{
  const building={kind:'civic',height:4,baseY:0,
    outer:[[-19,0,0],[19,0,0],[19,0,18],[-19,0,18]],holes:[]};
  const plan={hinge:[-.8,0,0],dx:1,dz:0,width:1.6,floor:0,ceiling:3.75,building,shelter:{program:'school',azimuth:0}};
  const create=options=>planZones(plan,[plan],0,[],true,options);
  const floor=create();
  const staged=stageZones(plan,[plan],0);
  let result,steps=0;
  do {result=staged.next();steps++;} while(!result.done);
  assert.ok(steps>5);
  assert.deepEqual(result.value.items,floor.items);
  assert.deepEqual(result.value.zones,floor.zones);
  assert.ok(result.value.refresh(floor.items));
  assert.ok(floor.refresh(floor.items));
  assert.equal(new Set(floor.items.map(i=>i.slot)).size,floor.items.length);
  assert.ok(floor.extensions.some(r=>r.label.startsWith('Classe')));
  for(const [label,kinds] of Object.entries({
    Infirmerie:['bed','cabinet','basin','privacyScreen'],Sanitaires:['toilet','basin'],
    Cantine:['cooler','sink','diningTable','schoolSeat']})){
    const service=floor.extensions.find(r=>r.label===label);
    for(const k of kinds)assert.ok(service.kit.some(i=>i.kind===k),label+' '+k);
    const stores=service.kit.filter(i=>PROP[i.kind].search);
    assert.deepEqual(stores.map(i=>i.slot%16),[14,15]);
    for(const i of stores){
      const [x,y,z]=i.position,d=PROP[i.kind].size[2]/2+.72;
      const front=[x+Math.sin(i.yaw)*d,y,z+Math.cos(i.yaw)*d];
      assert.ok(floor.guide([0,0,1],front));
      assert.ok(floor.clear(front,i.position));
    }
    const saved=stores[0].slot;
    assert.deepEqual(create({searched:s=>s===saved}).items,floor.items);
    const oldDesk=saved-8;
    const restored=create({searched:s=>s===oldDesk});
    assert.ok(restored.items.some(i=>i.slot===oldDesk&&i.kind==='schoolDesk'&&i.wing===service.id));
    assert.ok(restored.refresh(restored.items));
    for(const r of floor.extensions.filter(r=>r.id!==service.id)){
      assert.deepEqual(restored.extensions.find(o=>o.id===r.id),r);
    }
  }
});

test('toilets and canteen tables stay inside their colliders and rest on the slab',()=>{
  const models=furnishingShapes((...args)=>args);
  for(const kind of ['toilet','diningTable']){
    const [w,h,d]=PROP[kind].size;
    assert.ok(models[kind].some(([,height,,,y])=>Math.abs(y-height/2)<.001));
    for(const [width,height,depth,x,y,z] of models[kind]){
      assert.ok(width/2+Math.abs(x)<=w/2+.001&&depth/2+Math.abs(z)<=d/2+.001,kind);
      assert.ok(y+height/2<=h+.001&&y-height/2>=-.001,kind);
    }
  }
});

test('Loire window ornaments fit the existing bays, stay within budget and leave portals intact',()=>{
  const shell={id:'bay-loire',sourceKey:'fixture',kind:'residential',profile:'loire',typology:'apartment',
    outer:[[0,0,0],[16,0,0],[16,0,10],[0,0,10]],holes:[],baseY:.03,height:12,roofStyle:'flat',
    roofHeight:0,floors:4,groundFloorUse:'residential',wallMaterial:'stone',neighborhood:'compact',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const render=(building,n=1)=>prepareBuildingMeshes({buildings:Array.from({length:n},(_,i)=>({...building,
    id:i?building.id+i:building.id,outer:building.outer.map(([x,y,z])=>[x+i*20,y,z])}))},
    {sourceId:'fixture'},{useModules:true,interactiveDoors:true});
  const first=render(shell),same=render(shell);
  assert.ok(first.stats.sillGuards>0);
  assert.deepEqual(first.geometry.attributes.position.array,same.geometry.attributes.position.array);
  assert.deepEqual(first.renderedBuildings[0].outer,shell.outer);
  assert.ok(first.doors.length);
  const recent=render({...shell,constructionYear:2005});
  assert.equal(recent.stats.sillGuards,0);
  assert.deepEqual(first.doors[0].collision,recent.doors[0].collision);
  for(const incompatible of [{profile:'modern'},{venue:'school'},{wallMaterial:'glass'},{partyWallEdges:[0]}])
    assert.equal(render({...shell,...incompatible}).stats.sillGuards,0);
  const dense=render(shell,12);
  assert.ok(dense.stats.profileTriangles.rails<=1200);
  assert.ok(dense.stats.profileTriangles.masonry<=960);
  assert.ok(dense.stats.sillGuards>0);
});

test('glazing band shares a room between two panes and keeps door leaves clear',()=>{
  const shell={id:'bay-light',sourceKey:'fixture',kind:'commercial',profile:'loire',
    outer:[[0,0,0],[16,0,0],[16,0,10],[0,0,10]],holes:[],baseY:.03,height:12,roofStyle:'flat',
    roofHeight:0,floors:4,groundFloorUse:'retail',wallMaterial:'plaster',neighborhood:'compact',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const render=()=>prepareBuildingMeshes({buildings:[shell]},{sourceId:'fixture'},{interactiveDoors:true});
  const first=render(),second=render();
  const {buildingGrid:grid,buildingFinish:finish,buildingWindowBand:band,position:p,normal:n}=first.geometry.attributes;
  assert.deepEqual(band.array,second.geometry.attributes.buildingWindowBand.array);
  const sets=new Map();
  for(let i=0;i<grid.count;i++){
    if(grid.getZ(i)>=0||finish.getX(i)!==5||n.getZ(i)>-.99)continue;
    if(p.getY(i)<3){assert.equal(band.getY(i),0);continue;}
    if(!band.getY(i))continue;
    assert.ok(band.getY(i)>0&&band.getY(i)<1);
    const key=band.getX(i);
    if(!sets.has(key))sets.set(key,new Set());
    sets.get(key).add(grid.getY(i));
  }
  assert.ok(sets.size>=3);
  assert.ok([...sets.values()].every(s=>s.size===4&&s.has(0)&&s.has(256)));
});

test('committed live glazing keeps both index buffers in sync across cancellation, break and repair',()=>{
  const terrain=buildTerrainCell(new MercatorCellScheme().getCellAt(geodeticDegrees(2,48,0),19),
    new TerrainSampler(syntheticElevation('flat')),8);
  const cell={root:new Group(),packet:terrain,resources:new Set()};
  const building={id:'glass-test',sourceKey:'fixture',kind:'residential',profile:'loire',
    outer:[[0,0,0],[12,0,0],[12,0,10],[0,0,10]],holes:[],baseY:.03,height:6,roofStyle:'gable',
    roofHeight:2,floors:2,groundFloorUse:'residential',wallMaterial:'plaster',
    wallColor:0xc6ac86,roofColor:0x626669,trimColor:0xefe3cf,entryEdge:0};
  const resources=new Set();
  const daySky=createDaySky(),haze=new StreetHaze(daySky);
  const context={resources,own(resource){if(resource.isMaterial)haze.apply(resource);resources.add(resource);},surfaceDetail:new Texture(),daySky};
  const view=new BuildingView(context,false,false,true);
  view.deferInteriors=view.shelterEnabled=true;
  const handle=view.stage(cell,{terrainSourceId:terrain.sourceId,buildings:[building]});
  const owner=handle.doors.find(d=>d.panes?.length);
  const pane=owner.panes[0];
  const layer=new DoorLayer(undefined,d=>handle.interiors.has(d.room.id));
  const physics={setBuildingPortals:()=>true,raycast:()=>null};
  const portals=layer.add(cell,handle.doors,physics);
  portals.detail={building:handle,portals};
  const records=new Map([['cell',portals.detail]]);
  const [x,,z]=pane.point;
  const forward=[-Math.sin(pane.yaw),0,-Math.cos(pane.yaw)];
  const foot=[x-3.4*forward[0],.05,z-3.4*forward[2]];
  const pose={foot,footEcef:threeLocalToEcef(foot,terrain.anchor),forward,up:[0,1,0]};
  assert.equal(layer.nearbyPane(records,pose,terrain.anchor),undefined);
  assert.equal(layer.nearbyPane(records,pose,terrain.anchor,false,true)?.pane.id,pane.id);
  const band=handle.geometry.attributes.buildingWindowBand;
  const before=band.array.slice(),count=resources.size;
  view.discardInterior(view.stageInterior(handle,owner));
  assert.deepEqual(band.array,before);
  assert.equal(resources.size,count);
  const staged=view.stageInterior(handle,owner);
  const door=portals.doors.find(d=>d.plan===owner);
  layer.breakPane(door,pane);
  view.commitInterior(staged);
  const glass=staged.glazing.mesh;
  assert.ok(glass.material.transparent&&!glass.material.depthWrite);
  const shader={...ShaderLib.standard,uniforms:{}};
  glass.material.onBeforeCompile(shader);
  assert.equal(shader.vertexShader.split('uniform float districtCloudThreshold,streetCloudStrength;').length,2);
  assert.match(shader.fragmentShader,/diffuseColor.a=1.-.81/);
  assert.notEqual(glass.geometry.attributes.position.array.buffer,handle.geometry.attributes.position.array.buffer);
  const index=glass.geometry.index;
  assert.equal(index.count,owner.panes.length*6);
  assert.equal(band.getY(pane.vertex),1);
  const check=broken=>{
    assert.equal(index.getX(1),broken?0:1);
    assert.equal(handle.geometry.index.getX(pane.index+1),pane.vertex+Number(!broken));
    assert.equal(index.getX(7),5);
  };
  check(true);
  assert.ok(layer.mendPane(pane.id));check(false);
  assert.ok(layer.breakPane(door,pane));check(true);
  layer.release(portals);
  view.remove(handle);
  assert.ok(!resources.has(glass.material)&&!resources.has(glass.geometry));
  view.dispose();
});

test('row-wise plaster synthesis preserves the original 256 by 256 RGBA texture',()=>{
  const material=plasterFinish();
  const {data,width,height}=material.map.image;
  assert.deepEqual([width,height],[256,256]);
  assert.equal(createHash('sha256').update(data).digest('hex'),
    'db86f9249c0d19e5fc1d96a69662449b385758c59cf5f2479bfa7f1461897655');
  material.map.dispose();
  material.dispose();
});

test('a secondary mat checks its own occupants and food without completing the primary mission',()=>{
  const anchor=createGeoAnchor(geodeticDegrees(1.95,47.93,110));
  const bases=['primary','annex'].map((id,i)=>({id,at:threeLocalToEcef([20*i,0,0],anchor),meals:2}));
  const state={...newShelter(42),elapsed:515,refuge:'primary',refugeEcef:bases[0].at,expedition:{version:2,bases}};
  const layer=new ShelterLayer({scene:new Group(),camera:new PerspectiveCamera()},state);
  const rooms=bases.map(({id},i)=>{
    const x=i*20;
    return {id,plan:{floor:0,interiorTop:2.9,shelter:{camp:[x,0,0]},
      building:{outer:[[x-4,0,-4],[x+4,0,-4],[x+4,0,4],[x-4,0,4]],holes:[]}},
      handle:{cell:{packet:{anchor}}},doors:[{progress:0}],items:[],camp:true,heights:[0],floors:new Map()};
  });
  let active=1,invader=0,latest;
  layer.roomAt=()=>({room:rooms[active],point:rooms[active].plan.shelter.camp});
  layer.suggest=()=>null;
  layer.onUpdate=status=>latest=status;
  const tick=()=>{
    layer.nextPrompt=0;
    const pose={footEcef:bases[active].at};
    layer.update(.21,pose,anchor,null,()=>[bases[invader].at]);
    return layer.context(pose);
  };
  assert.ok(tick().safe);
  assert.ok(latest.secondary&&latest.supper&&!latest.invaded);
  assert.equal(layer.mission.state.sheltered,0);
  assert.equal(layer.mission.state.refuge,'primary');
  invader=1;
  assert.equal(tick().safe,false);
  assert.ok(latest.invaded&&!latest.supper);
  active=0;
  assert.ok(tick().safe);
  assert.ok(!latest.secondary&&!latest.supper);
  assert.ok(layer.mission.state.sheltered>0);
  assert.deepEqual(layer.expedition.bases.map(b=>b.meals),[2,1]);
  rooms[0].doors[0].broken=true;
  assert.equal(tick().safe,false);
  layer.dispose();
});
