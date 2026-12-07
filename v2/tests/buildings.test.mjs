import test from 'node:test';
import assert from 'node:assert/strict';
import { geodeticDegrees } from '../dist/geo/geodetic.js';
import { cellId, MercatorCellScheme } from '../dist/geo/mercator-cell-scheme.js';
import { projectMercator } from '../dist/geo/mercator.js';
import { degrees, meters } from '../dist/geo/units.js';
import { buildBuildingPacket, buildingPacketBytes, buildingVisualStyle, validateBuildingPacket } from '../dist/generation/buildings/generator.js';
import { BUILDING_LIMITS, fitBuildingPacket } from '../dist/generation/buildings/model.js';
import { LANDMARKS, MAKKAH_CLOCK_SITE, MAKKAH_HARAM_SITE } from '../dist/generation/landmarks/catalog.js';
import { compactRoofAxis, pitchedRoofFrame } from '../dist/generation/buildings/roof.js';
import { facadeLevels, minimumFacadeHeight } from '../dist/generation/buildings/storeys.js';
import { DISTRICT_GRID, syntheticBuildingFootprints, syntheticDistrictRoadLines, syntheticDistrictStreetStart } from '../dist/generation/buildings/synthetic.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';
import { terrainPatchCells } from '../dist/world/terrain-patch.js';

const scheme = new MercatorCellScheme();
const geo = (lon,lat) => geodeticDegrees(degrees(lon),degrees(lat),meters(0));
const source = syntheticElevation('flat');
const terrain = id => buildTerrainCell(id,new TerrainSampler(source),16);
const rect = (w,n,e,s) => [[w,n],[e,n],[e,s],[w,s]];

function landmarkRect(site,w,n,e,s) {
  const c=Math.cos(site.rotation), s1=Math.sin(site.rotation);
  return rect(w,n,e,s).map(([x,z])=>[site.u+(c*x+s1*z)/site.mx,site.v+(-s1*x+c*z)/site.mz]);
}

test('Eiffel building footprints leave the real footings and deck clear while preserving neighbouring buildings', () => {
  const site=LANDMARKS.find(site=>site.id==='Q243');
  const building=(id,box,heightMeters=5,holes=[])=>({id,sourceKey:'mapbox-fixture',outer:landmarkRect(site,...box),
    holes:holes.map(hole=>landmarkRect(site,...hole)),heightMeters,kind:'commercial',levels:null});
  const footprints=[
    building('wide-offset-shell',[-27,-21,83,21]),
    building('offset-pier',[60,46,76,60]),
    building('small-pier',[48,48,51,51]),
    building('facade-crosses-pier',[30,51,78,54]),
    building('pier-crossing-hole-wall',[39,39,67,67],5,[[45,42,63,63]]),
    building('tall-into-deck',[-16,25,-2,42],90),
    building('courtyard-clears-pier',[-67,-67,-39,-39],5,[[-63,-63,-42,-42]]),
    building('forecourt-kiosk',[3,5,12,16]),
    building('neighbour-separate',[64,44,80,60]),
  ];
  const ids=terrainPatchCells(geo(site.lon,site.lat),19,5);
  for (const elevation of [source,undefined]) {
    const results=ids.flatMap(id=>{
      const t=terrain(id), packet=buildBuildingPacket(t,footprints,elevation);
      validateBuildingPacket(packet,t);
      return packet.buildings.map(b=>b.id);
    }).sort();
    assert.deepEqual(results,['courtyard-clears-pier','forecourt-kiosk','neighbour-separate']);
  }
});

test('mapped shells of the other monuments are still replaced', () => {
  for (const site of LANDMARKS.filter(site=>site.form!=='tower')) {
    const id=scheme.getCellAt(geo(site.lon,site.lat),19);
    const f={id:site.id,sourceKey:'mapbox-fixture',outer:landmarkRect(site,-22,-22,22,22),holes:[],
      kind:'civic',heightMeters:18,levels:null};
    assert.deepEqual(buildBuildingPacket(terrain(id),[f],source).buildings,[],site.name);
  }
});

test('Makkah keeps the plaza and towers free of duplicates and uses local styles outside them', () => {
  const footprints=[
    ['entrance-duplicate',MAKKAH_HARAM_SITE,[-42,180,-28,194],15],
    ['court-duplicate',MAKKAH_HARAM_SITE,[-5,-5,5,5],15],
    ['clock-duplicate',MAKKAH_CLOCK_SITE,[-23,-18,23,19],180],
    ['adjacent-hotel',MAKKAH_CLOCK_SITE,[-18,-100,18,-76],61],
    ['exterior-shop',MAKKAH_HARAM_SITE,[-115,192,-100,205],7],
  ];
  for (const [id,site,box,heightMeters] of footprints) {
    const outer=landmarkRect(site,...box);
    const footprint={id,sourceKey:'mapbox-fixture',outer,holes:[],heightMeters,levels:null,kind:'commercial'};
    const n=2**19, xs=outer.map(p=>p[0]),ys=outer.map(p=>p[1]);
    const cell=cellId(19,Math.floor((Math.min(...xs)+Math.max(...xs))*n/2),Math.floor((Math.min(...ys)+Math.max(...ys))*n/2));
    const t=terrain(cell),packet=buildBuildingPacket(t,[footprint],source);
    validateBuildingPacket(packet,t);
    const {buildings}=packet;
    if(id.endsWith('duplicate'))assert.deepEqual(buildings,[],id);
    else {
      assert.equal(buildings.length,1,id);
      assert.equal(buildings[0].profile,'makkah');
      assert.equal(buildings[0].roofStyle,heightMeters>=30?'flat':'terrace');
    }
  }
});

test('district is a metric walkable lattice and resolves into two regional palettes', () => {
  const {step,sourceLevel,extent} = DISTRICT_GRID;
  const roads = syntheticDistrictRoadLines();
  assert.equal(roads.length, 2*extent/step);
  for (const {lines} of roads) {
    const [a,b] = lines[0];
    assert.ok(a[0]===b[0] ? a[0]%step===0 : a[1]===b[1]&&a[1]%step===0);
  }
  for (const [loc,profile] of [[geo(2.35,48.86),'masonry'],[geo(-5.81,35.76),'coastal']]) {
    const start = syntheticDistrictStreetStart(loc), p=projectMercator(start.longitudeRad,start.latitudeRad);
    const row = p.v*(2**sourceLevel)*extent/step;
    assert.ok(Math.abs(row-Math.round(row))<1e-8);
    const centre=scheme.getCellAt(start,19), ids=[centre,...scheme.getNeighbors(centre)];
    const results = ids.flatMap(id => {
      const t=terrain(id), candidates=syntheticBuildingFootprints(id);
      const packet=buildBuildingPacket(t,candidates,source);
      validateBuildingPacket(packet,t);
      assert.deepEqual(buildBuildingPacket(t,[...candidates].reverse(),source),packet);
      assert.ok(buildingPacketBytes(packet)<=BUILDING_LIMITS.maxCellBytes);
      return packet.buildings;
    });
    assert.ok(results.length>=12);
    assert.equal(new Set(results.map(b=>b.id)).size,results.length);
    assert.ok(results.some(b=>b.profile===profile));
    assert.ok(results.every(b=>b.baseY>=Math.max(...b.outer.map(p=>p[1]))&&b.heightAuthority==='estimated'));
  }
});

test('a dense cell keeps the same ordered prefix when its building byte budget is reached', () => {
  const id=scheme.getCellAt(geo(2.35,48.86),19), n=2**id.level, t=terrain(id);
  const footprints=Array.from({length:48},(_,index)=>{
    const u=id.x+.04+.12*(index%8), v=id.y+.04+.15*Math.floor(index/8);
    return {id:`${String(index).padStart(2,'0')}${'a'.repeat(246)}`,sourceKey:'fixture/'.padEnd(312,'s'),
      outer:rect(u/n,v/n,(u+.07)/n,(v+.07)/n),holes:[],kind:'commercial',heightMeters:8,levels:2};
  });
  const individual=footprints.map(footprint=>buildBuildingPacket(t,[footprint],source).buildings[0]);
  const packet=buildBuildingPacket(t,[...footprints].reverse(),source);
  validateBuildingPacket(packet,t);
  const retained=packet.buildings.length;
  assert.ok(retained>0&&retained<footprints.length);
  assert.deepEqual(packet.buildings,individual.slice(0,retained));
  assert.ok(buildingPacketBytes({...packet,buildings:individual.slice(0,retained+1)})>BUILDING_LIMITS.maxCellBytes);
});

test('synthetic roof variety preserves the wall heights and entrances of existing homes', () => {
  const centre=scheme.getCellAt(geo(1.949214,47.932406),19);
  const results=[centre,...scheme.getNeighbors(centre)].flatMap(id=>{
    const t=terrain(id);
    const footprints=syntheticBuildingFootprints(id);
    const prior=buildBuildingPacket(t,footprints.map(footprint=>({...footprint,sourceKey:'fixture-v1'})),source);
    const current=buildBuildingPacket(t,footprints,source);
    assert.deepEqual(current.buildings.map(b=>[b.id,b.height,b.baseY,b.floors,b.entryEdge,b.outer]),
      prior.buildings.map(b=>[b.id,b.height,b.baseY,b.floors,b.entryEdge,b.outer]));
    return current.buildings;
  });
  assert.ok(new Set(results.map(b=>b.roofStyle)).size>=3);
  assert.ok(results.some(b=>b.roofDirectionDegrees===90));
  assert.ok(results.some(b=>b.wallMaterial==='plaster'));
  assert.ok(results.some(b=>b.wallMaterial==='stone'));
});

test('a mapped building crossing a WorldCell edge has one owner and preserves its measured height', () => {
  const id=scheme.getCellAt(geo(2.35,48.86),19), n=2**id.level;
  const t=terrain(id), next=terrain(cellId(id.level,id.x+1,id.y));
  const outer=rect((id.x+.7)/n,(id.y+.2)/n,(id.x+1.15)/n,(id.y+.45)/n);
  const f={id:'mapped-test', sourceKey:'fixture/v1', outer,holes:[],kind:'residential',heightMeters:11.2,levels:3,roofHint:'gable'};
  const a=buildBuildingPacket(t,[f,f],source), b=buildBuildingPacket(next,[f],source);
  assert.equal(a.buildings.length,1);
  assert.equal(b.buildings.length,0);
  const rawPreview=buildBuildingPacket(t,[f]);
  validateBuildingPacket(rawPreview,t);
  assert.equal(rawPreview.buildings.length,1);
  assert.ok(Math.max(...rawPreview.buildings[0].outer.map(p=>p[0]))>t.bounds.max[0]+1);
  const shortCoverage={...source,heightAt:()=>{throw new RangeError('Missing raster coverage: fixture');}};
  assert.deepEqual(buildBuildingPacket(t,[f],shortCoverage),rawPreview);
  const first=a.buildings[0];
  assert.equal(first.heightAuthority,'mapped');
  assert.equal(first.height+first.roofHeight,11.2);
  assert.ok(first.roofHeight>0);
  validateBuildingPacket(a,t);
  assert.throws(()=>validateBuildingPacket({...a,terrainSourceId:'wrong'},t),/BUILDING_PACKET_CONTRACT/);
  assert.throws(()=>validateBuildingPacket({...a,buildings:[first,first]},t),/BUILDING_PACKET_CONTRACT/);
});

test('wet footprints exclude overlapping foundations, while a dry island remains usable', () => {
  const id=scheme.getCellAt(geo(2.35,48.86),19), n=2**id.level, t=terrain(id);
  const w=id.x/n,e=(id.x+1)/n,h=id.y/n,s=(id.y+1)/n;
  const u=q=>w+(e-w)*q, v=q=>h+(s-h)*q;
  const outer=rect(u(.4),v(.4),u(.6),v(.6)), dryHole=rect(u(.32),v(.32),u(.68),v(.68));
  const water={key:'water',kind:'CLOSED_STANDING_WATER',rings:[rect(w,h,e,s)],core:[w,h,e,s],level:5};
  const house={id:'building',sourceKey:'fixture/v1',outer,holes:[],kind:'residential',heightMeters:null,levels:2};
  assert.equal(buildBuildingPacket(t,[house],source,{waterFootprints:[water]}).buildings.length,0);
  const dry=buildBuildingPacket(t,[house],source,{waterFootprints:[{...water,rings:[...water.rings,dryHole]}]});
  assert.equal(dry.buildings.length,1);
  assert.equal(dry.buildings[0].heightAuthority,'levels');
});

test('a building at the antimeridian stays local and keeps one half-open owner', () => {
  const n=2**19, west=terrain(cellId(19,n-1,n/2)), east=terrain(cellId(19,0,n/2));
  const footprint={id:'dateline',sourceKey:'fixture/v1',outer:rect((n-.15)/n,.5+.2/n,.1/n,.5+.45/n),
    holes:[],kind:'residential',heightMeters:8,levels:2};
  const a=buildBuildingPacket(west,[footprint],source), b=buildBuildingPacket(east,[footprint],source);
  assert.equal(a.buildings.length,1);
  assert.equal(b.buildings.length,0);
  validateBuildingPacket(a,west);
  assert.ok(a.buildings[0].outer.every(([x,y,z])=>Math.hypot(x,y,z)<90));
});

test('cartographic street rejects a crossing foundation and orients the closest facade', () => {
  const id=cellId(19,2**18,2**18), n=2**id.level, t=terrain(id);
  const u=x=>(id.x+x)/n, v=y=>(id.y+y)/n;
  const graph=buildRoadGraph([{providerId:'fixture',version:'1',digest:'0'.repeat(64),z:19,x:id.x,y:id.y,extent:4096,
    features:[{attributes:normalizeMapboxRoad({class:'street',type:'residential',structure:'none',layer:0,surface:'paved'}),
      lines:[[[0,1600],[4096,1600]]]},
    {attributes:normalizeMapboxRoad({class:'path',type:'footway',structure:'none',layer:0,surface:'paved'}),
      lines:[[[1000,1800],[1000,2300]]]}]}]);
  const f={id:'street-side',sourceKey:'fixture/v1',outer:rect(u(.2),v(.55),u(.5),v(.8)),holes:[],kind:'commercial',heightMeters:null,levels:4};
  const crossing={...f,id:'crossing',outer:rect(u(.2),v(.2),u(.6),v(.5))};
  const narrowSetback={...f,id:'narrow-setback',outer:rect(u(.55),v(.4),u(.75),v(.63))};
  const result=buildBuildingPacket(t,[crossing,f,narrowSetback],source,{roadGraph:graph});
  assert.deepEqual(result.buildings.map(b=>b.id),[narrowSetback.id,f.id]);
  assert.ok(result.buildings.every(b=>b.entryEdge===0));
});

test('street frontage distinguishes a corner shop entrance from a terminating rear footpath',()=>{
  const id=cellId(19,2**18,2**18), n=2**id.level,t=terrain(id);
  const u=x=>(id.x+x/4096)/n,v=y=>(id.y+y/4096)/n;
  const shell={id:'corner',sourceKey:'fixture',outer:rect(u(1200),v(1600),u(2400),v(2700)),
    holes:[],kind:'commercial',groundFloorUse:'retail',heightMeters:7,levels:2};
  const road=(c,type,points,extras={})=>({attributes:normalizeMapboxRoad({class:c,type,structure:'none',layer:0,...extras}),lines:[points]});
  const north=road('street','residential',[[100,1340],[3950,1340]]);
  const east=road('street','residential',[[2740,500],[2740,3750]]);
  const rear=road('service','alley',[[500,2760],[3000,2760]]);
  const build=(features,footprint=shell,neighbours=[],pedestrianAreas=[],mappedPlazas=[],base=t,elevation=source,plazaNeighbours=[])=>{
    const graph=buildRoadGraph([{providerId:'fixture',version:'1',digest:'0'.repeat(64),z:19,x:id.x,y:id.y,extent:4096,features}]);
    const packet=buildBuildingPacket(base,[footprint,...neighbours],elevation,{roadGraph:graph,pedestrianAreas,mappedPlazas,plazaNeighbours});
    validateBuildingPacket(packet,base);
    return packet.buildings.find(b=>b.id===footprint.id);
  };
  const corner=build([north,east,rear]);
  assert.equal(corner.entryEdge,0);
  assert.deepEqual(corner.shopFrontEdges,[1]);
  const lane=road('service','service',[[2740,1340],[2740,3750]]);
  const laneCorner=build([north,lane,rear]);
  assert.equal(laneCorner.entryEdge,0);
  assert.deepEqual(laneCorner.shopFrontEdges,[1]);
  assert.notEqual(laneCorner.secondaryEntrance?.edge,1);
  const driveway=road('service','driveway',[[2740,1340],[2740,3750]]);
  assert.ok(!build([north,driveway,rear]).shopFrontEdges?.includes(1));
  const chamfer={...shell,outer:[[1200,1600],[2030,1600],[2260,1660],[2400,1850],[2400,2700],[1200,2700]]
    .map(([x,y])=>[u(x),v(y)])};
  const bentRoad=road('street','residential',[[100,1340],[2100,1340],[2460,1450],[2740,1730],[2740,3750]]);
  const glazed=build([bentRoad,rear],chamfer);
  assert.equal(glazed.entryEdge,0);
  assert.ok(glazed.shopFrontEdges.includes(1)&&glazed.shopFrontEdges.includes(2));
  assert.ok(!glazed.shopFrontEdges.includes(4));
  const path=road('path','footway',[[1580,3400],[1580,2704]]);
  const courtyard=build([path]);
  assert.equal(courtyard.entryEdge,2);
  assert.ok(Math.abs(courtyard.entryFraction-(2400-1580)/1200)<1e-6);
  assert.equal(build([north,east,path]).entryEdge,0);
  const forecourt=rect(u(900),v(1000),u(2600),v(1590));
  const adjoiningPath=road('path','footway',[[1580,2704],[1070,2704]]);
  const northCrossing=road('path','crossing',[[1550,1100],[1550,1340],[1550,1520]]);
  const eastCrossing=road('path','crossing',[[2480,2040],[2740,2040],[3110,2040]]);
  assert.equal(build([north,east,northCrossing,path]).publicExit,undefined);
  const commerce=build([north,east,northCrossing,eastCrossing,path,adjoiningPath]);
  assert.equal(commerce.publicCrossing,true);
  assert.equal(commerce.entryEdge,0);
  assert.equal(commerce.publicExit.edge,1);
  assert.equal(commerce.secondaryEntrance?.edge,2);
  const linked=build([north,east,path,adjoiningPath],shell,[],[],[[forecourt]]);
  assert.equal(linked.entryEdge,0);
  assert.equal(linked.secondaryEntrance?.edge,2);
  assert.equal(linked.secondaryEntrance?.service,true);
  const reversed=build([path],{...shell,outer:[...shell.outer].reverse()});
  assert.equal(reversed.entryEdge,0);
  assert.ok(Math.abs(reversed.entryFraction+courtyard.entryFraction-1)<1e-6);
  const civic={...shell,kind:'civic',groundFloorUse:'public'};
  const plaza=rect(u(850),v(2708),u(2600),v(3250));
  assert.equal(build([north,east],civic,[],[[plaza]]).entryEdge,2);
  assert.equal(build([north,east,path],civic,[],[[plaza]]).entryFraction,courtyard.entryFraction);
  assert.equal(build([north,east,path],shell,[],[[plaza]]).entryEdge,0);
  const cutout=rect(u(1100),v(2709),u(2480),v(3220));
  assert.equal(build([north,east],civic,[],[[plaza,cutout]]).entryEdge,0);
  assert.equal(build([north,east],civic,[],[],[[plaza]]).entryEdge,2);
  assert.equal(build([north,east],civic,[],[],[[plaza]]).entryFraction,.5);
  const surveyedEast=rect(u(2490),v(1580),u(2640),v(2710));
  assert.equal(build([north,east],civic,[],[[surveyedEast]],[[plaza]]).entryEdge,1);
  assert.equal(build([north,east,path],civic,[],[],[[plaza]]).entryFraction,courtyard.entryFraction);
  assert.equal(build([north,east],{...shell,entryEdge:1},[],[],[[plaza]]).entryEdge,1);
  const planter=rect(u(1740),v(2708),u(1860),v(3250));
  assert.equal(build([north,east],civic,[],[],[[plaza,planter]]).entryEdge,0);
  const smallObstacle={...shell,id:'kiosk',outer:rect(u(1740),v(2734),u(1860),v(2780))};
  assert.equal(build([north,east],civic,[smallObstacle],[],[[plaza]]).entryEdge,0);
  const innerShell={...shell,id:'joined-shell',outer:rect(u(1660),v(2550),u(1940),v(2700))};
  assert.equal(build([north,east],civic,[innerShell],[],[[plaza]]).entryEdge,0);
  assert.equal(build([north,east],civic,[],[],[[plaza]],t,source,[innerShell]).entryEdge,0);
  const twoDoors={...shell,mappedEntrances:[
    {kind:'yes',id:'12',position:[u(1800),v(2700)]},
    {kind:'main',id:'11',position:[u(1780),v(1600)]},
  ]};
  const documented=build([north,east,path],twoDoors);
  assert.equal(documented.entryEdge,0);
  assert.ok(Math.abs(documented.entryFraction-(1780-1200)/1200)<1e-6);
  assert.equal(documented.secondaryEntrance?.edge,2);
  assert.equal(documented.secondaryEntrance?.id,'12');
  assert.equal(documented.secondaryEntrance?.service,true);
  assert.equal(build([north,east],twoDoors,[],[],[],t,source,[innerShell]).secondaryEntrance,undefined);
  const house={...shell,kind:'residential',groundFloorUse:'residential'};
  assert.deepEqual(build([north,east],house,[],[],[[plaza]]),build([north,east],house));
  const raisedApproach={...source,heightAt:p=>meters(30-20*(projectMercator(p.longitudeRad,p.latitudeRad).v*n-id.y))};
  const incline=buildTerrainCell(id,new TerrainSampler(raisedApproach),16);
  assert.equal(build([north,east],civic,[],[],[[plaza]],incline,raisedApproach).entryEdge,0);
  const tunnel=road('street','residential',[[2740,500],[2740,3750]],{structure:'tunnel'});
  assert.equal(build([tunnel,north]).shopFrontEdges,undefined);
  const attached={...shell,id:'adjacent',outer:rect(u(1200),v(900),u(2400),v(1600))};
  assert.equal(build([north,east],shell,[attached]).entryEdge,1);
  const privateLane=road('street','residential',[[2740,500],[2740,3750]],{access:'restricted'});
  assert.equal(build([privateLane,north]).shopFrontEdges,undefined);
});

test('dense mapped blocks and surveyed buildings on slopes keep their footprints', () => {
  const id=cellId(19,2**18,2**18), n=2**id.level;
  const u=x=>(id.x+x)/n, v=y=>(id.y+y)/n;
  const slope={...source,heightAt:position=>meters(30*projectMercator(position.longitudeRad,position.latitudeRad).u*n-30*id.x)};
  const t=buildTerrainCell(id,new TerrainSampler(slope),16);
  const footprint={id:'steep-site',sourceKey:'fixture',outer:rect(u(.26),v(.05),u(.68),v(.18)),holes:[],
    kind:'civic',heightMeters:15,levels:3};
  const lots=Array.from({length:28},(_,i)=>{
    const x=.07+i%7*.12, y=.3+Math.floor(i/7)*.15;
    return {...footprint,id:`lot-${i}`,outer:rect(u(x),v(y),u(x+.08),v(y+.08))};
  });
  const small={...footprint,id:'small-annex',outer:rect(u(.94),v(.27),u(.95),v(.282))};
  const packet=buildBuildingPacket(t,[footprint,...lots,small],slope);
  validateBuildingPacket(packet,t);
  assert.equal(packet.buildings.length,30);
  const steep=packet.buildings.find(b=>b.id===footprint.id);
  assert.ok(steep.baseY-Math.min(...steep.outer.map(v=>v[1]))>8);
  assert.equal(steep.height+steep.roofHeight,15);
  const slice={...packet,buildings:packet.buildings.slice(0,2)};
  assert.deepEqual(fitBuildingPacket(packet,buildingPacketBytes(slice)),slice);
  assert.equal(fitBuildingPacket(packet,255),null);
});

test('tagged roof forms retain height references through simplification and modern skins',()=>{
  const id=scheme.getCellAt(geo(2.35,48.86),19), n=2**id.level, t=terrain(id);
  const u=x=>(id.x+x)/n, v=y=>(id.y+y)/n;
  const outer=rect(u(.2),v(.35),u(.62),v(.59));
  const footprint={id:'roof-tags',sourceKey:'fixture',outer,holes:[],kind:'industrial',typology:'warehouse',
    use:'industrial',heightMeters:12,levels:2,roofHeightMeters:2};
  const generate = attributes => {
    const packet=buildBuildingPacket(t,[{...footprint,...attributes}],source);
    validateBuildingPacket(packet,t);
    return packet.buildings[0];
  };
  for (const roofHint of ['gable','hip','shed','mansard','pyramid','terrace','half-hip','gambrel','saltbox','butterfly','sawtooth','barrel']) {
    const b=generate({roofHint});
    assert.equal(b.profile,'modern');
    assert.equal(b.roofStyle,roofHint);
    assert.equal(b.roofAuthority,'tagged');
    assert.equal(b.height+b.roofHeight,12);
  }
  const eave=generate({heightReference:'eave',roofHint:'mansard'});
  assert.ok(Math.abs(eave.height-12)<.001);
  assert.equal(eave.roofHeight,2);
  assert.equal(eave.groundFloorUse,'loading');
  assert.equal(generate({levels:null}).floors,1);
  const angled=generate({heightReference:'eave',roofHint:'gable',roofHeightMeters:undefined,roofPitchDegrees:30});
  assert.ok(angled.roofHeight>2&&angled.roofHeight<6);
  assert.equal(angled.roofAuthority,'tagged');
  assert.equal(generate({roofHint:'gable',roofPitchDegrees:60}).roofHeight,2);
  const courtyard=generate({heightReference:'eave',roofHint:'mansard',holes:[rect(u(.3),v(.4),u(.5),v(.55))]});
  assert.equal(courtyard.roofStyle,'flat');
  assert.equal(courtyard.roofAuthority,'simplified');
  assert.ok(Math.abs(courtyard.height-14)<.001);
  const storefront=generate({typology:'apartment',use:'residential',groundFloorUse:'retail',wallMaterial:'brick',roofHint:'flat'});
  assert.equal(storefront.typology,'apartment');
  assert.equal(storefront.use,'residential');
  assert.equal(storefront.groundFloorUse,'retail');
  assert.equal(storefront.wallMaterial,'brick');
  assert.equal(storefront.roofHeight,0);
});

test('roof ridge follows documented long edge, across hint or downhill axis',()=>{
  const flat=[[0,0,0],[12,0,0],[12,0,8],[0,0,8]];
  assert.equal(pitchedRoofFrame(flat).ridgeLength,12);
  assert.equal(pitchedRoofFrame(flat,'across').ridgeLength,8);
  assert.equal(pitchedRoofFrame(flat,undefined,90).ridgeLength,8);
  assert.equal(pitchedRoofFrame([...flat].reverse(),undefined,180).ridgeLength,12);
});

test('an inferred roof reserves measured floors inside the mapped total height',()=>{
  const outer=[[0,0,0],[10,0,0],[10,0,6],[0,0,6]];
  const footprint={id:'house',sourceKey:'survey',kind:'residential',regionCode:'FR-CVL',
    heightMeters:5.5,levels:2,roofHint:'gable'};
  const layout=footprint=>buildingVisualStyle(footprint,[.505,.347],[outer],0,0,6);
  const inferred=layout(footprint);
  assert.equal(inferred.roofStyle,'gable');
  assert.ok(Math.abs(inferred.height-minimumFacadeHeight(2))<1e-8);
  assert.equal(inferred.height+inferred.roofHeight,5.5);
  const levels=facadeLevels(inferred,inferred.height,'residential');
  assert.equal(levels.rows,2);
  assert.ok(levels.roomHeight>=2.4 && levels.first>levels.upper);
  const surveyed=layout({...footprint,roofHeightMeters:1.55});
  assert.equal(surveyed.roofHeight,1.55);
  assert.equal(surveyed.height+surveyed.roofHeight,5.5);
  assert.equal(facadeLevels(surveyed,surveyed.height,'residential').rows,1);
});

test('measured tower and mast heights survive decoding, with a shorter measured party wall',()=>{
  const cell=scheme.getCellAt(geo(0,0),19), t=terrain(cell), n=2**cell.level;
  const ring=(w,y,e,s)=>rect((cell.x+w)/n,(cell.y+y)/n,(cell.x+e)/n,(cell.y+s)/n);
  const shell=(id,outer,heightMeters)=>({id,sourceKey:'vector',outer,holes:[],heightMeters,levels:null,kind:'commercial',typology:'office'});
  const tower=shell('tower',ring(.1,.1,.48,.5),330);
  const side=shell('abutment',ring(.48,.1,.75,.5),10);
  const mast={...shell('mast',ring(.22,.22,.29,.29),443.2),minHeightMeters:330};
  const packet=buildBuildingPacket(t,[tower,side,mast],source);
  validateBuildingPacket(packet,t);
  const body=packet.buildings.find(b=>b.id==='tower'), upper=packet.buildings.find(b=>b.id==='mast');
  assert.equal(body.height,330);
  assert.equal(body.floors,103);
  assert.deepEqual(body.partyWallEdges,[1]);
  assert.equal(body.partyWallHeights[0][0],1);
  assert.ok(Math.abs(body.partyWallHeights[0][1]-10.35)<.01);
  assert.equal(upper.minHeightMeters+upper.height+upper.roofHeight,443.2);
  assert.equal(upper.windowlessShaft,true);
  assert.equal(upper.floors,1);
});

test('a wide building keeps its party wall against a neighbour several cells away',()=>{
  const id=scheme.getCellAt(geo(0,0),19), t=terrain(id), n=2**id.level;
  const ring=(w,y,e,s)=>rect((id.x+w)/n,(id.y+y)/n,(id.x+e)/n,(id.y+s)/n);
  const tower={id:'wide-tower',sourceKey:'vector',outer:ring(-.69,.2,1.79,.65),holes:[],heightMeters:60,
    levels:18,kind:'commercial',typology:'office'};
  const neighbour={...tower,id:'next-block',outer:ring(1.79,.2,2.4,.65),heightMeters:10,levels:3};
  const packet=buildBuildingPacket(t,[tower,neighbour],source);
  validateBuildingPacket(packet,t);
  assert.deepEqual(packet.buildings.map(b=>b.id),['wide-tower']);
  assert.deepEqual(packet.buildings[0].partyWallEdges,[1]);
  assert.equal(packet.buildings[0].partyWallHeights[0][0],1);
});

test('an oversized parent cannot hide its parts and a lower neighbour blocks only the shared storeys',()=>{
  const id=scheme.getCellAt(geo(0,0),19), t=terrain(id), n=2**id.level;
  const ring=(w,y,e,s)=>rect((id.x+w)/n,(id.y+y)/n,(id.x+e)/n,(id.y+s)/n);
  const volume=(id,outer,heightMeters,levels)=>({id,sourceKey:'vector',outer,holes:[],heightMeters,levels,
    kind:'commercial',typology:'office',roofHint:'flat'});
  const parent={...volume('parent',ring(-1,-1,2,2),12,4),featureId:'10'};
  const wing={...volume('wing',ring(.2,.25,.5,.75),13,4),parentFeatureId:'10'};
  const annex=volume('annex',ring(.5,.25,.7,.75),3,1);
  const solid=volume('solid',ring(.03,.25,.2,.75),15,5);
  const packet=buildBuildingPacket(t,[parent,wing,annex,solid],source);
  validateBuildingPacket(packet,t);
  const generated=packet.buildings.find(building=>building.id==='wing');
  assert.ok(generated);
  assert.deepEqual(packet.buildings.map(building=>building.id),['annex','solid','wing']);
  assert.deepEqual(generated.partyWallEdges,[1,3]);
  assert.deepEqual(generated.partyWallHeights.map(([edge])=>edge),[1]);
  assert.ok(Math.abs(generated.partyWallHeights[0][1]-3.35)<.01);
  assert.ok(Math.abs(generated.height+generated.roofHeight-13)<.01);
});

test('a compact mapped outline with extra nodes can carry a ridge, while a deep wing stays ambiguous',()=>{
  const detailed=[[0,0,0],[6,0,0],[12,0,0],[12,0,7],[10,0,8],[0,0,8]];
  const layout=compactRoofAxis(detailed);
  assert.ok(layout);
  assert.ok(Math.abs(layout.span-8)<.01);
  assert.ok(Math.abs(compactRoofAxis(detailed,'across').span-12)<.01);
  const footprint={id:'compact',sourceKey:'mapbox-fixture',kind:'residential',regionCode:'FR-CVL',heightMeters:6,levels:1};
  const style=buildingVisualStyle(footprint,[.505,.347],[detailed],0,0,8);
  assert.ok(['gable','hip'].includes(style.roofStyle));
  assert.equal(style.roofDirectionDegrees,layout.direction);
  assert.equal(style.height+style.roofHeight,6);
  const wing=[[0,0,0],[12,0,0],[12,0,4],[4,0,4],[4,0,12],[0,0,12]];
  assert.equal(compactRoofAxis(wing),null);
});

test('the same house responds to the local region and keeps surveyed materials', () => {
  for (const [lon,lat,countryCode,regionCode,profile] of [
    [1.949,47.932,'FR','FR-CVL','loire'],[-5.81,35.76,'MA',undefined,'maghreb'],
    [139.693,35.689,'JP',undefined,'japanese'],[6.87,45.92,'FR','FR-ARA','alpine'],
  ]) {
    const id=scheme.getCellAt(geo(lon,lat),19), t=terrain(id),n=2**id.level;
    const house={id:'same-house',sourceKey:'survey',countryCode,regionCode,kind:'residential',
      outer:rect((id.x+.2)/n,(id.y+.2)/n,(id.x+.5)/n,(id.y+.5)/n),holes:[],heightMeters:7,levels:2};
    const generated=f=>buildBuildingPacket(t,[f],source).buildings[0];
    const b=generated(house);
    assert.equal(b.profile,profile); assert.equal(b.heightAuthority,'mapped');
    assert.equal(b.wallMaterialAuthority,'estimated');
    if(profile==='maghreb')assert.equal(b.roofStyle,'terrace');
    const tagged=generated({...house,wallMaterial:'brick',roofMaterial:'metal'});
    assert.equal(tagged.wallMaterial,'brick'); assert.equal(tagged.roofMaterial,'metal');
    assert.equal(tagged.wallMaterialAuthority,'tagged');
  }
});
