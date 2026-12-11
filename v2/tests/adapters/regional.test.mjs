import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {featureCollection, regionalMercator, REGIONAL_LIMITS, REGIONAL_MANIFEST} from '../../demo/regional/contract.mjs';
import {RegionalSource} from '../../demo/regional/regional-source.mjs';
import {catalogLandCover, regionalBridgeHints} from '../../demo/regional/assembly.mjs';
import {catalogParcelContext,preloadParcelCatalog} from '../../demo/regional/parcel-catalog.mjs';
import {loadRoofSurvey} from '../../demo/regional/roof-survey.mjs';
import {orleansSiteEnabled} from '../../demo/regional/sites/orleans/options.mjs';
import {buildLandCover, LAND_SURFACE_IDS as S} from '../../src/generation/environment/land-cover.ts';
import {prepareRegionalData} from '../../scripts/regional-data.mjs';
import {preparePlaceArc, placeArcDatum, placeArcBuildingFootprints, placeArcCell, placeArcRoadAssembly, placeArcUnderpass} from '../../demo/regional/sites/orleans/place-arc.mjs';
import {gradeSeparatedDivider, gradeSeparatedLane, gradeSeparatedSection, gradeSeparatedSlab} from '../../demo/regional/grade-separated-section.mjs';
import placeArc from '../../demo/regional/sites/orleans/catalog/orleans-place-arc.json' with {type:'json'};
import passages from '../../demo/regional/sites/orleans/catalog/orleans-place-arc-passages.json' with {type:'json'};
import {geodeticDegrees, geodeticRadians} from '../../src/geo/geodetic.ts';
import {geodeticToEcef} from '../../src/geo/ecef.ts';
import {cellId, MercatorCellScheme} from '../../src/geo/mercator-cell-scheme.ts';
import {unprojectMercator} from '../../src/geo/mercator.ts';
import {meters} from '../../src/geo/units.ts';
import {ecefToThreeLocal} from '../../src/geo/three-frame.ts';
import {prepareBridgeMeshes} from '../../src/generation/bridges/mesh.ts';
import {appendRetainingWalls} from '../../src/generation/bridges/retaining-wall-mesh.ts';
import {buildRoadGraph} from '../../src/generation/roads/kernel.ts';
import {buildRoadSurface} from '../../src/generation/roads/surface.ts';
import {buildTerrainCell} from '../../src/generation/terrain/terrain-builder.ts';
import {cutTerrainForRoads} from '../../src/generation/terrain/road-contact.ts';
import {inRing} from '../../src/generation/hydro/conditioned-elevation.ts';
import {TerrainSampler} from '../../src/generation/terrain/terrain-sampler.ts';
import {syntheticElevation} from '../../src/generation/terrain/synthetic-elevation.ts';
import {TriangleIndex} from '../../src/physics/geometry.ts';
import {TerrainPhysics} from '../../src/physics/terrain-physics.ts';
import {MetricPlayer} from '../../src/runtime/metric-player.ts';

const baseUrl = 'https://test.example/regional';
const polygon = [[[-.0001, .0001], [.0001, .0001], [.0001, .0002], [-.0001, .0002], [-.0001, .0001]]];
const makeFeature = (type, coordinates, properties) => ({type: 'Feature', properties, geometry: {type, coordinates}});
const json = (dir, file, value) => writeFile(join(dir, file), JSON.stringify(value));
const packConfig = sources => ({revision: 'test-1', levels: [16], haloMeters: 0, sources});
const source = (id, collection, extra = {}) => ({
  id, collection, input: `${id}.geojson`, provider: 'Test data', observedAt: '2024-06-05', ...extra,
});

test('the default catalogs leave Gare d’Orléans to the shared generators',()=>{
  assert.equal(orleansSiteEnabled,false);
  const address=geodeticDegrees(1.9049,47.9078,0);
  const scheme=new MercatorCellScheme();
  const tile=scheme.getCellAt(address,16);
  assert.equal(loadRoofSurvey({z:tile.level,x:tile.x,y:tile.y}),null);
  const cell=scheme.getCellAt(address,19);
  assert.deepEqual(catalogLandCover(cell),{coverAreas:[],attributions:[]});
});

test('cadastral extracts load by region and retain whole parcels at playable-cell edges',async()=>{
  const scheme=new MercatorCellScheme();
  for(const [lon,lat,revision] of [
    [-122.4075973,37.7721662,'converse/2026-12-01'],
    [1.905035,47.906345,'orleans-centre/2026-09'],
    [1.94986988,47.9320312,'semoy/2026-09'],
    [1.951859,47.931374,'semoy/2026-09'],
  ]){
    const position=geodeticDegrees(lon,lat,0);
    const region=scheme.getCellAt(position,16),cell=scheme.getCellAt(position,19);
    await Promise.all([preloadParcelCatalog(region),preloadParcelCatalog(region)]);
    const local=catalogParcelContext(cell), regional=catalogParcelContext(region);
    assert.deepEqual(local.revisions,[revision]);
    assert.ok(local.attributions[0].includes(revision.split('/')[1]));
    assert.ok(local.parcels.length>0&&local.parcels.length<regional.parcels.length);
    assert.ok(local.parcels.every(parcel=>regional.parcels.includes(parcel)));
  }
  const uncovered=scheme.getCellAt(geodeticDegrees(-.4275,53.2421,0),16);
  await preloadParcelCatalog(uncovered);
  assert.deepEqual(catalogParcelContext(uncovered),{parcels:[],attributions:[],revisions:[]});
});

test('Place d’Arc connects the hall, gallery, streets and transit levels across cell boundaries',()=>{
  const route=[
    [1.90516117,47.90783989],[1.90558964,47.90783489],[1.90571158,47.90776402],
    [1.90588557,47.90776564],[1.90603317,47.90774901],[1.90602145,47.90766790],
    [1.90574503,47.90744031],[1.90553385,47.90729434],[1.90532639,47.90696838],
    [1.90525454,47.90681741],[1.90515909,47.90664281],[1.90507677,47.90648003],
    [1.90504632,47.90639874],
  ];
  const {copernic,transitWalk,busWalk,tramCrossing,tramDeckStair,tramStairAccess}=placeArc.lower;
  const locations=rows=>rows.map(([lon,lat])=>[lon,lat]);
  const lower=locations([...copernic.slice(0,-1),...transitWalk.slice(1)]);
  const bus=locations([...transitWalk.slice(0,5),...busWalk.slice(1)]);
  const east=locations(copernic.slice(-2));
  const tram=[lower.at(-1),...tramCrossing];
  const direct=[...locations(tramStairAccess),tramDeckStair[1],route[9]];
  const quays=placeArc.railPlatforms.map(({approach,axis})=>{
    const [near,far]=locations(axis.slice(2));
    const boarding=near.map((value,i)=>value+.22*(far[i]-value));
    return [approach[0],approach[1],near,boarding];
  });
  const routes=[route,lower,bus,east,tram,direct,...quays];
  const scheme=new MercatorCellScheme(),level=19,datum=-116;
  const addresses=routes.flat().map(p=>scheme.getCellAt(geodeticDegrees(...p,0),level));
  const min=axis=>Math.min(...addresses.map(id=>id[axis])),max=axis=>Math.max(...addresses.map(id=>id[axis]));
  const elevation={...syntheticElevation('flat'),id:'fixture/orleans-station-lidar/v1',surveyDatumOffsetMeters:datum};
  const otherAnnex={featureId:'118763251'};
  assert.deepEqual(placeArcBuildingFootprints([
    {featureId:String(placeArc.sources.passageWing)},otherAnnex,
  ],elevation,datum),[otherAnnex]);
  const sampler=new TerrainSampler(elevation),graph=buildRoadGraph([]),packets=[],walkable=new Map();
  const {profiles,walls}=placeArcRoadAssembly(datum);
  for(let y=min('y');y<=max('y');y++)for(let x=min('x');x<=max('x');x++){
    const id=cellId(level,x,y),terrain=buildTerrainCell(id,sampler,16);
    const location=preparePlaceArc(terrain,elevation,placeArcDatum(elevation,id));
    const bridge=prepareBridgeMeshes(terrain,profiles,{cutGround:true});
    if(!location&&!bridge.contacts.length){packets.push(terrain);continue;}
    const base=buildRoadSurface(graph,terrain,undefined,undefined,bridge.contacts);
    const structure=appendRetainingWalls(bridge.appendTo(base),terrain,walls);
    const road=location?.appendTo(structure)??structure;
    const cut=cutTerrainForRoads(terrain,[...bridge.terrainContacts,...(location?.contacts??[])],undefined,location?.preserveGrade);
    packets.push(cut);
    walkable.set(cut,new TriangleIndex(road.positions,road.walkableIndices));
  }
  assert.ok(walkable.size>2);
  const frame=packets[0].anchor, physics=new TerrainPhysics(packets,frame,{maxCells:packets.length,walkable});
  const toEcef=(point,height)=>geodeticToEcef(geodeticDegrees(...point,height));
  const follow=(way,height)=>{
    const player=new MetricPlayer(toEcef(way[0],height),frame,physics,true);
    for(const [i,location] of way.slice(1).entries()){
      const target=ecefToThreeLocal(toEcef(location,0),frame);
      let distance=Infinity;
      for(let step=0;step<1100&&distance>.16;step++){
        const [x,,z]=ecefToThreeLocal(player.state.ecefPosition,frame);
        distance=Math.hypot(target[0]-x,target[2]-z);
        player.look(Math.atan2(target[0]-x,z-target[2])-player.state.headingRad,0);
        player.step(1/60,{forward:1,right:0,jump:false,sprint:false});
      }
      assert.ok(distance<.24,`approach ${i} to ${location} stopped ${distance.toFixed(2)} m away at ${ecefToThreeLocal(player.state.ecefPosition,frame).map(v=>v.toFixed(2))}, grounded ${player.state.grounded}, boundary ${player.state.boundaryBlocked}`);
    }
    return ecefToThreeLocal(player.state.ecefPosition,frame)[1];
  };
  assert.ok(follow(route,.76)<.45);
  assert.ok(follow([...route].reverse(),.03)>.65);
  assert.ok(follow(bus,-.16)<-1.1);
  assert.ok(follow(east,-.16)<-.12);
  assert.ok(follow(lower,.76)<-1.6);
  assert.ok(follow(direct,-1.94)>3.1);
  assert.ok(follow([...direct].reverse(),3.25)<-1.65);
  assert.ok(follow(tram,-1.86)<-1.6);
  assert.ok(follow([...lower].reverse(),-2.0)>.55);
  for(const quay of quays)assert.ok(follow(quay,.76)>.84);
  physics.dispose();
});

test('the Place d’Arc busway keeps a continuous lower road below the pedestrian deck',()=>{
  const scheme=new MercatorCellScheme(),level=19,datum=-116;
  const {profile,walls}=placeArcUnderpass(datum);
  const at=(station,height=station.heightMeters)=>{
    const {longitudeRad,latitudeRad}=unprojectMercator(station);
    return geodeticRadians(longitudeRad,latitudeRad,meters(height));
  };
  const sampler=new TerrainSampler({...syntheticElevation('flat'),
    heightAt:({longitudeRad})=>{
      const lon=longitudeRad*180/Math.PI;
      // A low survey surface crosses the western portal below the concrete roof.
      return meters(lon>=1.90497&&lon<=1.905155?-1.72:5.2);
    },
  });
  const graph=buildRoadGraph([]),cells=new Map();
  for(const station of profile.stations.slice(1,-1)){
    const id=scheme.getCellAt(at(station),level);
    const key=`${id.x}/${id.y}`;
    if(cells.has(key))continue;
    const terrain=buildTerrainCell(id,sampler,16);
    const bridge=prepareBridgeMeshes(terrain,[profile],{cutGround:true});
    const location=preparePlaceArc(terrain,sampler.source,datum);
    const base=buildRoadSurface(graph,terrain,undefined,undefined,bridge.contacts);
    const assembly=appendRetainingWalls(bridge.appendTo(base),terrain,walls);
    const road=location?.appendTo(assembly)??assembly;
    const cut=cutTerrainForRoads(terrain,[...bridge.terrainContacts,...(location?.contacts??[])],undefined,location?.preserveGrade);
    cells.set(key,{cut,road});
  }
  assert.ok(cells.size>=3);
  const frame=cells.values().next().value.cut.anchor;
  const walkable=new Map([...cells.values()].map(({cut,road})=>[cut,new TriangleIndex(road.positions,road.walkableIndices)]));
  const physics=new TerrainPhysics([...walkable.keys()],frame,{maxCells:cells.size,walkable});
  for(const station of profile.stations.filter(station=>station.distanceMeters>=5&&station.distanceMeters<=135)){
    const origin=ecefToThreeLocal(geodeticToEcef(at(station,station.heightMeters+1.6)),frame);
    const surface=physics.raycast(origin,[0,-1,0],3);
    assert.ok(surface&&Math.abs(surface.distance-1.6)<.12,`road is continuous at ${station.distanceMeters.toFixed(1)} m`);
  }
  const intruding=profile.stations.find(s=>s.u>regionalMercator([1.905035,47.906735])[0]);
  const inside=ecefToThreeLocal(geodeticToEcef(at(intruding,intruding.heightMeters+.85)),frame);
  const ceilingAboveIntrusion=physics.raycast(inside,[0,1,0],4);
  assert.ok(ceilingAboveIntrusion&&ceilingAboveIntrusion.normal[1]<-.96&&ceilingAboveIntrusion.distance>2.7,
    'the excavated vault has no soil overhead below the concrete');
  const covered=profile.stations.find(station=>station.distanceMeters>=94);
  const upper=ecefToThreeLocal(geodeticToEcef(at(covered,6)),frame);
  const surface=physics.raycast(upper,[0,-1,0],4);
  assert.ok(surface&&Math.abs(surface.distance-.8)<.03,'the original upper ground is preserved over the bus tunnel');
  const ceilingOrigin=ecefToThreeLocal(geodeticToEcef(at(covered,covered.heightMeters+1.6)),frame);
  const soffit=physics.raycast(ceilingOrigin,[0,1,0],4);
  assert.ok(soffit&&soffit.normal[1]<-.96&&soffit.distance>1.8,'the concrete roof has clear headroom below the original terrain');
  assert.ok([...cells.values()].some(({cut})=>cut.retainingStart<cut.indices.length),'open bus ramps have concrete retaining edges');
  physics.dispose();
});

test('Place d’Arc surveyed passages keep the junctions and the upper slab distinct',()=>{
  const datum=-116,level=19,scheme=new MercatorCellScheme();
  const assembly=placeArcRoadAssembly(datum);
  const {profiles}=assembly;
  const road=name=>profiles.find(profile=>profile.key.endsWith(`/${name}`));
  const [verdun,northbound,albert,southRoad,cycleLink]=['verdun-west','alexandre-westbound',
    'albert-westbound','albert-eastbound','cycle-albert-link'].map(road);
  const junction=verdun.stations[0];
  for(const branch of [northbound,albert]){
    const end=branch.stations.at(-1);
    assert.deepEqual([end.u,end.v,end.heightMeters],[junction.u,junction.v,junction.heightMeters]);
  }
  const link=cycleLink.stations.at(-1);
  const landing=southRoad.stations.find(s=>Math.hypot(s.u-link.u,s.v-link.v)<1e-12);
  assert.ok(landing&&Math.abs(link.heightMeters-landing.heightMeters)<.06);
  for(const profile of profiles.slice(1))for(let i=1;i<profile.stations.length;i++){
    const a=profile.stations[i-1],b=profile.stations[i];
    assert.ok(Math.abs(a.heightMeters-b.heightMeters)<=(b.distanceMeters-a.distanceMeters)*.11201,profile.key);
    const c=profile.stations[i+1];
    if(c)assert.ok((b.u-a.u)*(c.u-b.u)+(b.v-a.v)*(c.v-b.v)>0,`overlapping approach in ${profile.key}`);
  }

  const source={...syntheticElevation('flat'),heightAt:()=>meters(1)};
  const graph=buildRoadGraph([]),cache=new Map();
  const roadPoint=(at,height)=>{
    const {longitudeRad,latitudeRad}=unprojectMercator(at);
    return geodeticRadians(longitudeRad,latitudeRad,meters(height));
  };
  const sample=(station,height,direction,distance)=>{
    const pos=roadPoint(station,height),id=scheme.getCellAt(pos,level),key=`${id.x}/${id.y}`;
    if(!cache.has(key)){
      const terrain=buildTerrainCell(id,new TerrainSampler(source),32);
      const roads=prepareBridgeMeshes(terrain,profiles,{cutGround:true});
      const place=preparePlaceArc(terrain,source,datum);
      const base=roads.appendTo(buildRoadSurface(graph,terrain,undefined,undefined,roads.contacts));
      const packed=place?.appendTo(base)??base;
      const ground=cutTerrainForRoads(terrain,[...roads.terrainContacts,...(place?.contacts??[])],undefined,place?.preserveGrade);
      const walkable=new Map([[ground,new TriangleIndex(packed.positions,packed.walkableIndices)]]);
      cache.set(key,{ground,physics:new TerrainPhysics([ground],ground.anchor,{walkable})});
    }
    const {ground,physics}=cache.get(key);
    return physics.raycast(ecefToThreeLocal(geodeticToEcef(pos),ground.anchor),direction,distance);
  };
  for(const profile of profiles.slice(1)){
    const mid=profile.stations[Math.floor(profile.stations.length/2)];
    const floor=sample(mid,mid.heightMeters+1.6,[0,-1,0],4);
    assert.ok(floor&&Math.abs(floor.distance-1.6)<.12,profile.key);
  }
  // The new westbound lanes pass below the same walkable pedestrian structure.
  for(const profile of [northbound,albert,southRoad]){
    const [u]=regionalMercator([1.905127,47.9066]);
    const mid=profile.stations.reduce((first,s)=>Math.abs(first.u-u)<Math.abs(s.u-u)?first:s);
    const ceiling=sample(mid,mid.heightMeters+1.2,[0,1,0],5.5);
    assert.ok(ceiling&&ceiling.distance>=1.88&&ceiling.normal[1]<-.96,profile.key);
  }
  for(const profile of [verdun,northbound,road('alexandre-eastbound')]){
    const [start,end]=profile.buriedSpan;
    const mid=profile.stations.find(s=>s.distanceMeters>(start+end)/2);
    assert.ok(mid.heightMeters<-.5,`road cut below the district datum in ${profile.key}`);
    const ceiling=sample(mid,mid.heightMeters+1.6,[0,1,0],4);
    assert.ok(ceiling&&ceiling.normal[1]<-.99&&ceiling.distance>1.3,`clearance in ${profile.key}`);
    const surface=sample(mid,2.6,[0,-1,0],4);
    assert.ok(surface&&surface.normal[1]>.99&&Math.abs(surface.distance-1.6)<.01,`original upper grade above ${profile.key}`);
  }
  const merge=albert.stations.filter(station=>station.u<=regionalMercator([1.9045,47.90675])[0]);
  const departure=merge[0],origin=roadPoint(departure,departure.heightMeters);
  sample(departure,departure.heightMeters+1.6,[0,-1,0],4);
  const mergeId=scheme.getCellAt(origin,level);
  const {ground,physics}=cache.get(`${mergeId.x}/${mergeId.y}`);
  const player=new MetricPlayer(geodeticToEcef(origin),ground.anchor,physics,true);
  for(const station of merge.slice(1)){
    const [x,,z]=ecefToThreeLocal(geodeticToEcef(roadPoint(station,station.heightMeters)),ground.anchor);
    const remaining=()=>{
      const [px,,pz]=ecefToThreeLocal(player.state.ecefPosition,ground.anchor);
      return [x-px,z-pz];
    };
    for(let i=0;i<180&&Math.hypot(...remaining())>.30;i++){
      const [dx,dz]=remaining();
      player.look(Math.atan2(dx,-dz)-player.state.headingRad,0);
      player.step(1/60,{forward:1,right:0,jump:false,sprint:false});
    }
    assert.ok(Math.hypot(...remaining())<=.30,'the lower Albert lane remains walkable into the Verdun merge');
  }
  for(const {physics} of cache.values())physics.dispose();
});

test('Place d’Arc closes both jambs at all six tunnel portals and keeps the mouths open',()=>{
  const scheme=new MercatorCellScheme(),level=19,datum=-116;
  const sampler=new TerrainSampler({...syntheticElevation('flat'),heightAt:()=>meters(3.8)});
  const {profiles,walls}=placeArcRoadAssembly(datum);
  const graph=buildRoadGraph([]),cache=new Map();
  const position=(p,y)=>geodeticDegrees(p[0],p[1],meters(y));
  const midway=(a,b)=>a.map((value,i)=>(value+b[i])/2);
  const mapped=id=>{
    const {axis}=passages.roads.find(({cover})=>cover?.[0]===id);
    return passages.mappedPortals[id].map(p=>axis.find(row=>p[0]===row[0]&&p[1]===row[1]));
  };
  const east=mapped(38592667),west=mapped(674036896);
  const portals=[placeArc.lower.coveredRoad,mapped(53646158),
    [midway(east[0],west[1]),midway(east[1],west[0])]];
  const bundle=id=>{
    const key=`${id.x}/${id.y}`;
    if(cache.has(key))return cache.get(key);
    const raw=buildTerrainCell(id,sampler,32);
    const bridge=prepareBridgeMeshes(raw,profiles,{cutGround:true});
    const site=preparePlaceArc(raw,sampler.source,datum);
    const road=site.appendTo(appendRetainingWalls(bridge.appendTo(buildRoadSurface(graph,raw)),raw,walls));
    const ground=cutTerrainForRoads(raw,[...bridge.terrainContacts,...site.contacts],undefined,site.preserveGrade);
    const cell={ground,road};
    cache.set(key,cell);
    return cell;
  };
  for(const [a,b] of portals)for(const [p,other] of [[a,b],[b,a]]){
    const id=scheme.getCellAt(position(p,0),level);
    const {ground:{anchor}}=bundle(id);
    const local=(point,height)=>ecefToThreeLocal(geodeticToEcef(position(point,height)),anchor);
    const [x,y,z]=local(p,p[2]+datum+1.35),[u,,v]=local(other,other[2]+datum+1.35);
    const length=Math.hypot(u-x,v-z),forward=[(u-x)/length,0,(v-z)/length];
    const right=[-forward[2],0,forward[0]];
    const cells=Array.from({length:9},(_,i)=>bundle(cellId(level,id.x+i%3-1,id.y+Math.floor(i/3)-1)));
    const walkable=new Map(cells.filter(({road})=>road.walkableIndices.length)
      .map(({ground,road})=>[ground,new TriangleIndex(road.positions,road.walkableIndices)]));
    const physics=new TerrainPhysics(cells.map(({ground})=>ground),anchor,{maxCells:cells.length,walkable});
    try{
      const start=[x-forward[0]*2,y,z-forward[2]*2];
      assert.equal(physics.raycast(start,forward,4),null,`portal stays open at ${p}`);
      for(const depth of [-.95,-.35,.35,.95])for(const side of [-1,1]){
        const xz=[x+depth*forward[0],z+depth*forward[2]];
        const floor=physics.raycast([xz[0],y,xz[1]],[0,-1,0],6.5);
        assert.ok(floor,`pavement at ${p} / ${depth}`);
        for(const height of [.25,1.35]){
          const origin=[xz[0],y-floor.distance+height,xz[1]];
          const lateral=right.map(value=>value*side);
          const hit=physics.raycast(origin,lateral,4.4);
          assert.ok(hit&&hit.distance>2.65&&Math.abs(hit.normal[1])<.15,
            `jamb at ${p} / ${depth} m / side ${side} / height ${height} m`);
        }
      }
    }finally{physics.dispose();}
  }
});

test('a shared road section resolves slab edges and openings between the regular stations',()=>{
  const line=(start,length,z)=>({distance:length,normal:[0,1],at:t=>[start+length*t,z],along:([x])=>x-start});
  const ring=(x1,z1,x2,z2)=>[[x1,z1],[x2,z1],[x2,z2],[x1,z2]];
  const axis=line(0,40,0),trench=line(9,8,0);
  const top=([x])=>6+Math.max(0,2-Math.abs(x-11)*.4);
  const slab=gradeSeparatedSlab({outlines:[[ring(8,-2,32,12)],[ring(4.2,.7,4.6,1.3)]],
    openings:[[ring(17,1,29,11)]],axis,breaks:[6,11,16],top,thickness:.5});
  const edgeOnly=slab.roadLimits(axis,3);
  assert.ok(Math.abs(edgeOnly.at(4.4)-5.5)<1e-8,'the lane edge passes under a narrow slab');
  assert.equal(edgeOnly.at(4.1),Infinity);
  assert.equal(slab.roadLimits(line(0,40,6),3).at(23),Infinity,'the stair opening has no soffit');
  assert.equal(edgeOnly.at(11),7.5,'the underside follows the same slope break as the surface');

  const controls=[{axis,start:{height:4},from:0,height:4}];
  const stations=gradeSeparatedLane(controls,{width:3,clearance:3.3,slab,maxGrade:.12,spacing:9});
  const height=d=>stations.find(s=>Math.abs(s.distanceMeters-d)<1e-7).height;
  assert.ok(Math.abs(height(4.2)-2.2)<1e-8&&Math.abs(height(4.6)-2.2)<1e-8);
  for(let i=1;i<stations.length;i++){
    const [a,b]=stations.slice(i-1,i+1);
    assert.ok(Math.abs(b.height-a.height)<=(b.distanceMeters-a.distanceMeters)*.12001);
  }
  const section=gradeSeparatedSection(trench,[{width:3,stations}],{clearance:3.3});
  assert.ok(Math.abs(section.ceiling([12,0])-section.floor([12,0])-3.345)<1e-8);
  assert.equal(section.approaches.length,2);
  assert.ok(section.covered.includes(2),'the tunnel shell shares the road and slab break at 11 m');
  const west=section.approaches[0];
  assert.ok(inRing([4.4,1.5],west.pavement));
  assert.ok(!inRing([12,0],west.pavement),'the open excavation stops at the portal');

  const fork=gradeSeparatedDivider(axis,[{width:3,stations:[{at:[0,0],height:2},{at:[20,0],height:2}]},
    {width:3,stations:[{at:[0,0],height:1},{at:[20,8],height:1}]}],2,{overlap:1});
  assert.equal(fork[0].a.along,5,'the divider starts where the staggered lanes leave room for its edge');
  assert.equal(fork.at(-1).b.along,12.5,'the divider ends before the two carriageways split apart');
  assert.deepEqual(fork.at(-1).b.heights,[2,1],'the verge preserves both lane heights');
});

test('Place d’Arc contains open earthworks with concrete while the roof keeps its terrain',()=>{
  const scheme=new MercatorCellScheme(),datum=-116,level=19;
  const source={...syntheticElevation('flat'),heightAt:()=>meters(1)};
  const cells=new Map();
  const sample=(lon,lat)=>{
    const p=geodeticDegrees(lon,lat,0),id=scheme.getCellAt(p,level),key=`${id.x}/${id.y}`;
    if(!cells.has(key)){
      const section=placeArcCell(id,datum);
      const terrain=buildTerrainCell(id,new TerrainSampler(source),32);
      const bridges=prepareBridgeMeshes(terrain,section.roads.profiles,{cutGround:true});
      const place=preparePlaceArc(terrain,source,datum,section);
      const cut=cutTerrainForRoads(terrain,[...bridges.terrainContacts,...place.contacts],undefined,place.preserveGrade);
      const road=bridges.appendTo(buildRoadSurface(buildRoadGraph([]),terrain));
      const packed=place.appendTo(road);
      cells.set(key,{section,cut,packed});
    }
    return {p,...cells.get(key)};
  };
  const ramp=[1.90646,47.906379],roof=[1.90595,47.906465];
  const opening=sample(...ramp),closed=sample(...roof);
  assert.ok(opening.cut.retainingStart<opening.cut.indices.length);
  assert.ok(opening.packed.triangleCount>0);
  const height=({cut,p})=>{
    const collider=new TerrainPhysics([cut],cut.anchor);
    const origin=ecefToThreeLocal(geodeticToEcef(geodeticRadians(p.longitudeRad,p.latitudeRad,meters(3))),cut.anchor);
    const hit=collider.raycast(origin,[0,-1,0],5);
    collider.dispose();
    return hit?3-hit.distance:-Infinity;
  };
  assert.ok(height(opening)<.1,'terrain does not cross the exposed lanes or the median');
  assert.ok(Math.abs(height(closed)-1)<.01,'the buried tunnel keeps its cover');
  const park=sample(ramp[0]+8*.25/74500,ramp[1]+8*.97/111100);
  assert.ok(Math.abs(height(park)-1)<.01,'the original surface remains outside the excavation');
  const betweenDivergingLanes=sample(1.90443,47.906705);
  assert.ok(Math.abs(height(betweenDivergingLanes)-1)<.01,'the western fork preserves the original embankment between the trenches');
  const contains=(location,area)=>inRing(regionalMercator(location),area.rings[0]);
  assert.ok(opening.section.cover.some(area=>area.cover==='ASPHALT'&&contains(ramp,area)));
  assert.ok(!closed.section.cover.some(area=>contains(roof,area)));
  assert.ok(!betweenDivergingLanes.section.cover.some(area=>contains([1.90443,47.906705],area)),
    'the western fork keeps its vegetation where the approaches separate');
});

test('Semoy mapped public surfaces paint the parvis and preserve its smaller green islands', () => {
  const level=19, scale=2**level;
  const surfaceAt = (lon,lat) => {
    const [u,v]=regionalMercator([lon,lat]);
    const id={level,x:Math.floor(u*scale),y:Math.floor(v*scale)};
    const {coverAreas,attributions,pedestrianAreas}=catalogLandCover(id);
    assert.ok(pedestrianAreas?.length);
    assert.match(attributions[0],/openstreetmap\.org\/copyright/);
    const cover=buildLandCover({cellKey:'semoy',fragments:[]},id,coverAreas);
    const col=Math.floor((u*scale-id.x)*cover.size),row=Math.floor((v*scale-id.y)*cover.size);
    return cover.materialIds[(cover.size-1-row)*cover.size+col];
  };
  assert.equal(surfaceAt(1.949705,47.93213),S.CONCRETE);
  assert.equal(surfaceAt(1.94937,47.932064),S.ASPHALT);
  assert.equal(surfaceAt(1.949345,47.93224),S.GRASS);
  assert.deepEqual(catalogLandCover({level,x:0,y:0}),{coverAreas:[],attributions:[]});
});

async function temporary(testContext) {
  const dir = await mkdtemp(join(tmpdir(), 'zerana-regional-test-'));
  testContext.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

test('compiled exports keep provenance and full geometry across a boundary', async t => {
  const dir = await temporary(t), output = join(dir, 'pack');
  const buildings = source('ign', 'buildings', {
    idProperty: 'CLEABS', featureDateProperty: 'date_creation', buildingHeightReference: 'eave',
  });
  const cover = source('cover', 'landCover', {kindProperty: 'class_code', kindValues: {'44': 'WOOD'}});
  const trees = source('osm', 'trees'), hedges = source('hedges', 'hedges');
  const building = makeFeature('Polygon', polygon, {
    CLEABS: 'A/1', USAGE1: 'Résidentiel', HAUTEUR: 7.5, MAT_MURS: '46', MAT_TOITS: '02', date_creation: '2023-01-20T00:01:00Z',
  });
  const tree = makeFeature('Point', [.0002, .0001], {tags: {height: '7.5 m', diameter_crown: '6'}});
  const row = makeFeature('LineString', [[-.0001, .0001], [.0001, .0001]], {name: 'Alignement'});
  await Promise.all([
    json(dir, 'config.json', packConfig([buildings, cover, trees, hedges])),
    json(dir, buildings.input, featureCollection([building, structuredClone(building)])),
    json(dir, cover.input, featureCollection([
      makeFeature('Polygon', polygon, {class_code: 44}), makeFeature('Polygon', polygon, {classe: 'Bâtiment'}),
    ])),
    json(dir, trees.input, featureCollection([tree, row])),
    json(dir, hedges.input, featureCollection([row])),
  ]);
  const summary = await prepareRegionalData(join(dir, 'config.json'), output);
  assert.deepEqual({features: summary.features, skipped: summary.skipped, cells: summary.cells}, {features: 5, skipped: 1, cells: 2});
  const requests = [];
  const client = new RegionalSource({baseUrl, fetchImpl: async url => {
    requests.push(url.href);
    const body = await readFile(join(output, url.pathname.replace('/regional/', '')));
    return new Response(body);
  }});
  const parentWest = {level: 16, x: 32767, y: 32767};
  const [west, east] = await Promise.all([
    client.load({...parentWest, level: 19, x: 32767 * 8, y: 32767 * 8}),
    client.load({...parentWest, x: 32768}),
  ]);
  assert.equal(requests.filter(url => url.endsWith('/manifest.json')).length, 1);
  assert.deepEqual(west.cell, parentWest);
  assert.deepEqual(west.buildings, east.buildings);
  const feature = west.buildings.features[0];
  assert.equal(feature.id, 'ign/A%2F1');
  assert.deepEqual(feature.geometry.coordinates, polygon);
  assert.deepEqual(feature.properties._zerana, {
    sourceId: 'ign', sourceKey: 'A/1', provider: 'Test data', observedAt: '2023-01-20',
  });
  assert.equal(feature.properties.use, 'Résidentiel');
  assert.equal(feature.properties.height, 7.5);
  assert.equal(feature.properties.height_reference, 'eave');
  assert.equal(feature.properties.facade_material, '46');
  assert.equal(feature.properties.roof_material, '02');
  assert.equal(west.landCover.features[0].properties.kind, 'WOOD');
  assert.equal(east.hedges.features[0].properties.kind, 'hedge');
  assert.equal(west.trees.features[0].properties.kind, 'tree_row');
  assert.equal(east.trees.features.find(f => f.properties.kind === 'tree').properties.radiusMeters, 3);
  assert.equal(await client.load({...parentWest, x: 100}), null);
  assert.equal(await client.load(parentWest), west);
  assert.equal(requests.length, 3);
  assert.ok(client.accountedBytes > west.decodedBytes + east.decodedBytes);
  client.clear();
  assert.equal(client.accountedBytes, 0);
});

test('compiled regional cover preserves explicit surfaces from OSM tags and custom classifications', async t => {
  const dir = await temporary(t), output = join(dir, 'pack');
  const osm = source('osm', 'landCover', {idProperty: 'id'});
  const survey = source('survey', 'landCover', {kindProperty: 'cover_code', kindValues: {'4': 'Béton'}});
  const tagged = (id, surface, properties = {}) => makeFeature('Polygon', polygon, {id, tags: {surface}, ...properties});
  await Promise.all([
    json(dir, 'config.json', packConfig([osm, survey])),
    json(dir, osm.input, featureCollection([
      tagged('place', 'paving_stones', {kind: 'WOOD'}), tagged('road', 'asphalt'), tagged('path', 'compacted'),
      tagged('court', 'ground'), tagged('beach', 'sand'), tagged('park', 'paved', {kind: 'GRASS'}),
      tagged('unknown', 'paved', {kind: 'parking'}),
    ])),
    json(dir, survey.input, featureCollection([makeFeature('Polygon', polygon, {cover_code: 4})])),
  ]);
  const summary = await prepareRegionalData(join(dir, 'config.json'), output);
  assert.equal(summary.skipped, 1);
  const pack = JSON.parse(await readFile(join(output, '16/32767/32767.json'), 'utf8'));
  const covers = Object.fromEntries(pack.landCover.features.map(({properties}) => [properties.id ?? properties._zerana.sourceId, properties.kind]));
  assert.deepEqual(covers, {place: 'PAVERS', road: 'ASPHALT', path: 'GRAVEL', court: 'DIRT', beach: 'SAND', park: 'GRASS', survey: 'CONCRETE'});
});

test('regional bridge descriptions keep complete traces and provenance, and old packs remain usable', async t => {
  const dir = await temporary(t), output = join(dir, 'pack');
  const osm = source('osm-bridges', 'bridges', {idProperty: 'id', attribution:'© OpenStreetMap contributors'});
  const axis = [[-.0001, .0001], [.0001, .0001]];
  await Promise.all([
    json(dir, 'config.json', packConfig([osm])),
    json(dir, osm.input, featureCollection([
      makeFeature('LineString', axis, {id: 'known', tags: {bridge:'movable', 'bridge:movable':'lift'}}),
      makeFeature('LineString', axis, {id: 'unknown', tags: {bridge:'yes'}}),
    ])),
  ]);
  const summary = await prepareRegionalData(join(dir, 'config.json'), output);
  assert.equal(summary.features, 1);
  assert.equal(summary.skipped, 1);
  const cells = {west:{level:16,x:32767,y:32767},east:{level:16,x:32768,y:32767}};
  const client = new RegionalSource({baseUrl, fetchImpl: async url => {
    const body = await readFile(join(output, url.pathname.replace('/regional/', '')));
    return new Response(body);
  }});
  const [west,east] = await Promise.all([client.load(cells.west),client.load(cells.east)]);
  const hints = regionalBridgeHints(west);
  assert.deepEqual(hints, [{key:'osm-bridges/known',style:'lift',paths:[axis.map(regionalMercator)]}]);
  assert.deepEqual(regionalBridgeHints(east),hints);
  assert.equal(west.sources[0].attribution,'© OpenStreetMap contributors');

  const pack = JSON.parse(await readFile(join(output, '16/32767/32767.json'), 'utf8'));
  pack.bridges.features[0].properties.kind = 'arbitrary-style';
  const read = () => new RegionalSource({baseUrl, fetchImpl: url => Response.json(url.pathname.endsWith('/manifest.json') ?
    {schema:REGIONAL_MANIFEST,revision:'test-1',levels:[16],cells:['16/32767/32767']} : pack)});
  await assert.rejects(read().load(cells.west), /REGIONAL_FEATURE/);
  delete pack.bridges;
  pack.sources[0].collection = 'buildings';
  assert.deepEqual(regionalBridgeHints(await read().load(cells.west)), []);
});

test('compiler refuses conflicting source identities and leaves no pack on failure', async t => {
  const dir = await temporary(t), entry = source('trees', 'trees', {idProperty: 'cleabs'});
  await json(dir, 'config.json', packConfig([entry]));
  await json(dir, entry.input, featureCollection([
    makeFeature('Point', [1, 2], {cleabs: '42'}), makeFeature('Point', [1, 3], {cleabs: '42'}),
  ]));
  await assert.rejects(prepareRegionalData(join(dir, 'config.json'), join(dir, 'pack')), /REGIONAL_CONFLICTING_FEATURE_ID/);
  assert.deepEqual((await readdir(dir)).sort(), ['config.json', 'trees.geojson']);
});

test('regional loads share work across callers and keep the other caller when one cancels', async () => {
  const first = new AbortController();
  let requested = 0;
  const {promise: wait, resolve: allowFetch} = Promise.withResolvers();
  const {promise: starting, resolve: started} = Promise.withResolvers();
  const client = new RegionalSource({baseUrl, fetchImpl: async (_, {signal}) => {
    requested++;
    started();
    await wait;
    signal.throwIfAborted();
    return Response.json({schema: REGIONAL_MANIFEST, revision: 'test-1', levels: [16], cells: ['16/0/0']});
  }});
  const id = {level: 16, x: 1, y: 1};
  const cancelled = assert.rejects(client.load(id, first.signal), {name: 'AbortError'});
  const stillWaiting = client.load(id);
  await starting;
  first.abort();
  allowFetch();
  await cancelled;
  assert.equal(await stillWaiting, null);
  assert.equal(requested, 1);
});

test('disabled mode makes no network calls and invalid or oversized assets stay uncached', async () => {
  const id = {level: 16, x: 0, y: 0};
  const client = new RegionalSource({fetchImpl: () => assert.fail('disabled source made a network request')});
  assert.equal(await client.load(id), null);
  let corrupt = true, cellAttempts = 0;
  const invalid = new RegionalSource({baseUrl, fetchImpl: url => {
    if (url.pathname.endsWith('manifest.json')) {
      return Response.json({schema: REGIONAL_MANIFEST, revision: 'test-1', levels: [16], cells: ['16/0/0']});
    }
    cellAttempts++;
    if (corrupt) return Response.json({revision: 'stale'});
    return new Response(new Uint8Array(REGIONAL_LIMITS.cellBytes + 1));
  }});
  await assert.rejects(invalid.load(id), /REGIONAL_CELL/);
  corrupt = false;
  await assert.rejects(invalid.load(id), /REGIONAL_RESPONSE_BUDGET/);
  assert.equal(cellAttempts, 2);
});

test('an unavailable deployment cools down before trying the same asset again', async () => {
  let attempts = 0;
  const client = new RegionalSource({baseUrl, fetchImpl: () => {
    attempts++;
    return new Response(null, {status: 503});
  }});
  const cell = {level: 16, x: 0, y: 0};
  await assert.rejects(client.load(cell), /REGIONAL_HTTP_503/);
  await assert.rejects(client.load(cell), /REGIONAL_HTTP_503/);
  assert.equal(attempts, 1);
  client.clear();
  await assert.rejects(client.load(cell), /REGIONAL_HTTP_503/);
  assert.equal(attempts, 2);
});
