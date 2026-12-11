import test from 'node:test';
import assert from 'node:assert/strict';
import { inferUrbanGround } from '../dist/generation/environment/urban-ground.js';
import { parcelContainsSegment, parcelForFootprint, sharedParcelEdges } from '../dist/generation/environment/parcel.js';
import { inferParkingSurfaces, inferStreetFrontages } from '../dist/generation/environment/street-frontages.js';
import { inferParkingRows, parkingRowsForCell, PARKING_PAINT } from '../dist/generation/environment/parking-layout.js';
import { inRing } from '../dist/generation/hydro/conditioned-elevation.js';
import { fraction } from '../dist/generation/roads/exact.js';
import { metricAt } from '../dist/generation/roads/footprint.js';
import { normalizeMapboxRoad } from '../dist/providers/vectors/mapbox-roads.js';
import { normalizeMapboxEnvironment } from '../dist/providers/vectors/mapbox-environment.js';
import { placeTrafficControls } from '../dist/generation/roads/traffic-layout.js';

const [east, south] = metricAt([.5,.5]);
const point = ([x,y]) => [.5 + x / east, .5 + y / south];
const exact = value => fraction(Math.round(value * 2 ** 45), 2 ** 45);
const roadPoint = metres => { const [u,v] = point(metres); return {u:exact(u), v:exact(v)}; };
const rectangle = (west,north,east,south) => [[west,north],[east,north],[east,south],[west,south]].map(point);

test('cadastral ownership and access respect holes, concave setbacks and overlapping records',()=>{
  const parcel=[[[0,0],[24,0],[24,16],[16,16],[16,8],[8,8],[8,16],[0,16]].map(point),
    rectangle(3,3,5,5)];
  assert.ok(parcelContainsSegment(point([1,1]),point([7,1]),parcel));
  assert.ok(!parcelContainsSegment(point([1,4]),point([7,4]),parcel));
  assert.ok(!parcelContainsSegment(point([5,12]),point([19,12]),parcel));
  const house=rectangle(1,7,5,11);
  assert.equal(parcelForFootprint(house,[parcel]),parcel);
  assert.equal(parcelForFootprint(house,[parcel,[rectangle(0,6,6,13)]]),undefined);
  assert.equal(parcelForFootprint(rectangle(2,2,6,6),[parcel]),undefined);
});

test('only shared parcel sides are selected, including an independently split side',()=>{
  const first=[rectangle(0,0,10,20)];
  const second=[[[10,0],[20,0],[20,20],[10,20],[10,13]].map(point)];
  const bounds=[...point([-1,-1]),...point([21,21])];
  assert.deepEqual(sharedParcelEdges([first],bounds),[]);
  assert.deepEqual(sharedParcelEdges([first,first],bounds),[]);
  const edges=sharedParcelEdges([first,second],bounds);
  assert.equal(edges.length,2);
  assert.ok(edges.every(edge=>edge.every(([u])=>Math.abs(u-point([10,0])[0])<1e-10)));
  assert.deepEqual(sharedParcelEdges([second,first],bounds),edges);
});
const includes = (areas, metres) => areas.some(area => inRing(point(metres),area.rings[0]));
const building = (id, outer, use, entryEdge) => ({id, outer, kind:'residential', use, entryEdge, holes:[],
  sourceKey:'fixture/v1', heightMeters:7, levels:2});

test('mapped controls use the separate incoming approaches even when at-grade lines omit layer',()=>{
  const junction=[46,46], cell={scheme:'web-mercator',level:19,x:262144,y:262144};
  const edge=(key,from,to,attrs={})=>{
    const a=roadPoint(from),b=roadPoint(to);
    return {key,a,b,context:[a,b],attributes:normalizeMapboxRoad({
      class:'secondary',type:'secondary',structure:'none',oneway:'false',...attrs
    }),evidence:[]};
  };
  const south=edge('south',[46,67],junction,{class:'street',type:'residential',oneway:'true'});
  const main=[edge('west',[12,46],junction),edge('east',junction,[67,46])];
  const graph={edges:[...main,south],nodes:[]};
  const source={point:point(junction),kind:'signal',country:'FR'};
  const controls=placeTrafficControls(graph,cell,[source,{...source,point:point([46.15,46.13])}]);
  assert.equal(controls.length,3);
  assert.ok(controls.every(e=>e.model==='signal'&&e.locations.length));
  assert.equal(new Set(controls.map(e=>Math.round(e.bearingRad*4))).size,3);
  const away=edge('north',junction,[46,12],{class:'street',type:'residential',oneway:'true'});
  assert.deepEqual(placeTrafficControls({edges:[...graph.edges,away],nodes:[]},cell,[source]).map(e=>e.bearingRad),
    controls.map(e=>e.bearingRad));
  const stop=placeTrafficControls(graph,cell,[{...source,kind:'stop'}]);
  assert.equal(stop.length,1);
  assert.equal(stop[0].model,'stop');
  assert.ok((stop[0].locations[0][0]-.5)*east>48);
  const left=placeTrafficControls(graph,cell,[{...source,country:'JP'}]);
  assert.ok(left.every(e=>e.model==='signal-horizontal'));
  const southLight=left.find(e=>e.bearingRad===0);
  assert.ok(southLight&&(southLight.locations[0][0]-.5)*east<44);
  assert.deepEqual(placeTrafficControls(graph,cell,[{...source,point:point([13,68])}]),[]);
});

test('a signal beside a cell seam has one owner per physical post',()=>{
  const scale=2**19, seam=east/scale;
  const a=roadPoint([seam-24,42]),b=roadPoint([seam+24,42]);
  const attributes=normalizeMapboxRoad({class:'street',type:'residential',structure:'none',oneway:'false'});
  const graph={edges:[{key:'test',a,b,context:[a,b],attributes,evidence:[]}],nodes:[]};
  const control={point:point([seam,42]),kind:'signal',country:'FR'};
  const west={scheme:'web-mercator',level:19,x:262144,y:262144}, eastCell={...west,x:west.x+1};
  const left=placeTrafficControls(graph,west,[control]),right=placeTrafficControls(graph,eastCell,[control]);
  assert.equal(left.length,1);
  assert.equal(right.length,1);
  assert.notEqual(left[0].id,right[0].id);
  assert.ok(left[0].locations.every(([u])=>u<(eastCell.x/scale)));
  assert.ok(right[0].locations.every(([u])=>u>=(eastCell.x/scale)));
});

function footway(from,to, tags={}) {
  const a = roadPoint(from), b = roadPoint(to);
  const attributes = normalizeMapboxRoad({class:'path',type:'sidewalk',surface:'paved',structure:'none',layer:0,...tags});
  return { schema:'zerana-road-kernel-v1',topologyAuthority:'cartographic-not-routable',
    edges:[{key:'footway',a,b,context:[a,b],attributes,evidence:[]}],
    nodes:[],duplicateSegments:0,unresolvedSourcePorts:0,sourceTiles:[] };
}

test('public and commercial entrances meet an accessible paved network outside the façade',()=>{
  const outline = rectangle(-6,-10,6,-2);
  const walk = footway([-8,5],[8,5]);
  const civic = building('civic',outline,'civic',2);
  const shop = building('shop',outline,'commercial',2);
  const civicCourt = inferUrbanGround([civic],walk);
  assert.equal(civicCourt.length,1);
  assert.equal(civicCourt[0].cover,'PAVERS');
  assert.ok(includes(civicCourt,[0,2]));
  assert.ok(!includes(civicCourt,[0,-4]));
  assert.ok(!includes(civicCourt,[7,2]));
  assert.equal(inferUrbanGround([shop],walk)[0].cover,'CONCRETE');
  assert.deepEqual(inferUrbanGround([{...civic,entryEdge:0}],walk),[]);
  assert.deepEqual(inferUrbanGround([civic],footway([-8,5],[8,5],{access:'restricted'})),[]);
  assert.deepEqual(inferUrbanGround([civic],footway([-8,5],[8,5],{structure:'bridge'})),[]);
  assert.deepEqual(inferUrbanGround([{...civic,use:'residential'}],walk),[]);
});

test('a compact public basin receives a bounded forecourt with a real pedestrian join',()=>{
  const civic = building('civic',rectangle(-26,-24,-22,-19),'civic');
  const frontage = building('frontage',rectangle(-5,-16,5,-8),'residential');
  const basin = {key:'basin',kind:'COMPACT_STANDING_WATER',rings:[rectangle(-1,-1,1,1)],core:[.49,.49,.51,.51],level:5};
  const walk = footway([12,-5],[12,5]);
  const areas = inferUrbanGround([civic,frontage],walk,[basin]);
  assert.equal(areas.length,2);
  assert.ok(areas.every(area => area.cover === 'PAVERS'));
  assert.ok(includes(areas,[0,-4]));
  assert.ok(includes(areas,[10,0]));
  assert.ok(!includes(areas,[0,7]));
  assert.deepEqual(inferUrbanGround([frontage,civic],walk,[basin]),areas);
  assert.deepEqual(inferUrbanGround([frontage],walk,[basin]),[]);
  assert.deepEqual(inferUrbanGround([civic,frontage],footway([12,-5],[12,5],{surface:'unpaved'}),[basin]),[]);
});

test('street bands join overlapping façade bays to the reachable road shoulder',()=>{
  const tile={z:16,x:2**15,y:2**15,extent:4096,features:[]};
  const roadLine=([x,y])=>{const [u,v]=point([x,y]);return [(u*2**tile.z-tile.x)*tile.extent,(v*2**tile.z-tile.y)*tile.extent];};
  const street=(from,to,tags={})=>({...tile,features:[{lines:[[roadLine(from),roadLine(to)]],attributes:normalizeMapboxRoad({
    class:'street',type:'residential',structure:'none',surface:'paved',...tags,
  })}]});
  const apartments={...building('frontage',rectangle(12,12,30,22),'residential',2),neighborhood:'compact'};
  const road=street([18,30],[36,30]);
  const bands=inferStreetFrontages([apartments],road);
  assert.equal(bands.length,1);
  assert.equal(bands[0].cover,'PAVERS');
  assert.ok(includes(bands,[22,25]));
  assert.ok(!includes(bands,[14,25]));
  assert.ok(!includes(bands,[22,18]));
  assert.ok(!includes(bands,[22,30]));
  const blocker=building('garage',rectangle(19,23,26,26),'utility');
  assert.deepEqual(inferStreetFrontages([apartments,blocker],road),[]);
  assert.deepEqual(inferStreetFrontages([{...apartments,neighborhood:'residential'}],road),[]);
  assert.deepEqual(inferStreetFrontages([{...apartments,minHeightMeters:4}],road),[]);
  assert.deepEqual(inferStreetFrontages([apartments],street([18,30],[36,30],{structure:'bridge'})),[]);
  assert.deepEqual(inferStreetFrontages([apartments],street([18,30],[36,30],{surface:'unpaved'})),[]);
});

test('street frontage continues around public walls and bridges only short gaps on the same road side',()=>{
  const scale=2**16,tile={z:16,x:scale/2,y:scale/2,extent:4096};
  const lane=(...positions)=>({lines:[positions.map(position=>point(position).map(p=>(p*scale-scale/2)*tile.extent))],
    attributes:normalizeMapboxRoad({class:'street',type:'residential',structure:'none',surface:'paved'})});
  const house=(id,west,east)=>({...building(id,rectangle(west,12,east,22),'residential',2),neighborhood:'compact'});
  const corner=house('a',12,24), next=house('b',25,37), distant=house('c',41,53);
  const blocked=building('shed',rectangle(24.2,24,24.8,27),'utility');
  const road={...tile,features:[lane([8,30],[56,30]),lane([5,10],[5,30])]};
  const areas=inferStreetFrontages([distant,corner,next],road);
  assert.ok(includes(areas,[9,17]),'the side street serves the corner as well');
  assert.ok(includes(areas,[24.5,26]),'a narrow gap in the built front is continuous');
  assert.ok(!includes(areas,[39,26]),'a wider gap can remain an alley or garden');
  assert.ok(!includes(areas,[24.5,30]),'the band stays outside the traffic lane');
  assert.deepEqual(inferStreetFrontages([corner,next,distant],road),areas);
  assert.ok(!includes(inferStreetFrontages([corner,next,blocked],road),[24.5,26]));
  const california=inferStreetFrontages([{...corner,regionCode:'US-CA'}],road);
  assert.ok(california.length&&california.every(area=>area.cover==='CONCRETE'));
});

test('stone-sett pedestrian streets continue to the wall across a narrow verge',()=>{
  const n=2**16,extent=4096,tile={z:16,x:n/2,y:n/2,extent};
  const frontage={...building('shop',rectangle(12,12,24,22),'commercial'),groundFloorUse:'retail'};
  const from=[8,23.65],to=[28,23.65];
  const areas=surface=>inferStreetFrontages([frontage],{...tile,features:[{
    lines:[[from,to].map(metres=>point(metres).map(value=>(value*n-n/2)*extent))],
    attributes:normalizeMapboxRoad({class:'pedestrian',type:'pedestrian',structure:'none',surface}),
  }]});
  const setts=areas('sett');
  assert.ok(setts.every(area=>area.stoneSetts));
  assert.ok(includes(setts,[18,22.07]));
  assert.ok(includes(setts,[18,21.99]));
  assert.ok(!includes(setts,[18,21.95]));
  assert.equal(areas('paved').length,0);
});

test('buffered street frontages on either side of a source seam are trimmed to their own core',()=>{
  const scale=2**16, extent=4096, seam=east/scale;
  const frontage={...building('frontage',rectangle(seam-8,12,seam+10,22),'mixed'),neighborhood:'compact'};
  const tile=x=>({z:16,x,y:scale/2,extent,features:[{
    lines:[[[seam-15,30],[seam+15,30]].map(metres=>{
      const [u,v]=point(metres);
      return [(u*scale-x)*extent,(v*scale-scale/2)*extent];
    })],
    attributes:normalizeMapboxRoad({class:'street',type:'residential',structure:'none',surface:'paved'}),
  }]});
  const west=inferStreetFrontages([frontage],tile(scale/2)), right=inferStreetFrontages([frontage],tile(scale/2+1));
  assert.ok(includes(west,[seam-.25,25]));
  assert.ok(includes(right,[seam+.25,25]));
  assert.equal(west[0].bounds[2],right[0].bounds[0]);
  assert.ok(!includes(west,[seam+.25,25]));
  assert.ok(!includes(right,[seam-.25,25]));
});

test('paved frontages meet around an exposed building corner and leave wider or obstructed gaps open',()=>{
  const scale=2**16,tile={z:16,x:scale/2,y:scale/2,extent:4096};
  const lane=(positions,extra={})=>({lines:[positions.map(position=>point(position).map(p=>(p*scale-scale/2)*tile.extent))],
    attributes:normalizeMapboxRoad({class:'street',type:'residential',structure:'none',surface:'paved',...extra})});
  const shop={...building('corner',rectangle(12,12,24,22),'commercial'),groundFloorUse:'retail'};
  const west=lane([[7,8],[7,28]]),south=lane([[6,27],[30,27]]);
  const at=[11,23];
  const areas=(features,buildings=[shop])=>inferStreetFrontages(buildings,{...tile,features});
  assert.ok(includes(areas([west,south]),at));
  assert.ok(!includes(areas([west]),at));
  assert.ok(!includes(areas([west,lane([[6,33],[30,33]])]),at));
  assert.ok(!includes(areas([west,lane([[6,27],[30,27]],{class:'service',type:'service:parking_aisle'})]),at));
  const kiosk=building('kiosk',rectangle(10.7,22.5,11.8,23.7),'utility');
  assert.ok(!includes(areas([west,south],[shop,kiosk]),at));
});

test('a surface parking estimate needs a ground aisle inside the mapped lot',()=>{
  const tile={z:16,x:2**15,y:2**15,extent:4096,features:[]};
  const ring=[[100,100],[400,100],[400,300],[100,300]];
  const parking=type=>[{
    name:'landuse',extent:4096,state:'present',features:[{sourceIndex:0,geometry:'polygon',paths:[ring],
      attributes:normalizeMapboxEnvironment('landuse',{class:'parking',type})}],
  }];
  const road=(line,flags={})=>({...tile,features:[{lines:[line],attributes:normalizeMapboxRoad({
    class:'service',type:'service:parking_aisle',structure:'none',...flags,
  })}]});
  const aisle=[[120,160],[375,160]];
  const areas=inferParkingSurfaces(road(aisle),parking('parking'));
  assert.equal(areas.length,1);
  assert.equal(areas[0].cover,'ASPHALT');
  assert.deepEqual(areas[0].rings,[ring.map(([x,y])=>[(tile.x+x/4096)/2**tile.z,(tile.y+y/4096)/2**tile.z])]);
  assert.deepEqual(inferParkingSurfaces(road(aisle,{access:'restricted'}),parking('parking')),areas);
  assert.deepEqual(inferParkingSurfaces(road(aisle,{structure:'tunnel'}),parking('parking')),[]);
  assert.deepEqual(inferParkingSurfaces(road(aisle,{layer:-1}),parking('parking')),[]);
  assert.deepEqual(inferParkingSurfaces(road(aisle,{surface:'unpaved'}),parking('parking')),[]);
  assert.deepEqual(inferParkingSurfaces(road([[120,85],[375,85]]),parking('parking')),[]);
  assert.deepEqual(inferParkingSurfaces(road(aisle),parking('rooftop')),[]);
});

test('painted parking bays stay beside a mapped surface aisle and preserve pedestrian crossings',()=>{
  const tile={z:16,x:2**15,y:2**15,extent:4096,features:[]};
  const ring=[[100,100],[500,100],[500,330],[100,330]];
  const lot=(tags={},holes=[])=>[{name:'landuse',extent:4096,state:'present',features:[{
    sourceIndex:0,geometry:'polygon',paths:[ring,...holes],
    attributes:normalizeMapboxEnvironment('landuse',{class:'parking',type:'surface',...tags}),
  }]}];
  const line=(points,tags={})=>({lines:[points],attributes:normalizeMapboxRoad({
    class:'service',type:'service:parking_aisle',structure:'none',surface:'asphalt',...tags,
  })});
  const aisle=[[130,210],[470,210]];
  const rows=inferParkingRows({...tile,features:[line(aisle)]},lot(),[]);
  assert.equal(rows.length,2);
  assert.ok(rows.every(row=>row.length===45&&row.bounds[1]>tile.y/2**tile.z));
  const crossing=line([[300,95],[300,335]],{class:'path',type:'sidewalk',surface:'paved'});
  const withCrossing=inferParkingRows({...tile,features:[line(aisle),crossing]},lot(),[]);
  assert.equal(withCrossing.length,4);
  const crossU=(tile.x+300/tile.extent)/2**tile.z;
  assert.ok(withCrossing.every(row=>crossU<row.bounds[0]||crossU>row.bounds[2]));
  const island=[[250,135],[250,195],[340,195],[340,135]];
  const withIsland=inferParkingRows({...tile,features:[line(aisle)]},lot({},[island]),[]);
  assert.ok(withIsland.length>2);
  assert.ok(withIsland.filter(row=>row.across[1]<0).every(row=>crossU<row.bounds[0]||crossU>row.bounds[2]));
  for(const [road,properties] of [[line(aisle,{structure:'tunnel'}),{}],[line(aisle),{type:'underground'}],
    [line(aisle),{surface:'gravel'}],[line([[130,85],[470,85]]),{}]]){
    assert.deepEqual(inferParkingRows({...tile,features:[road]},lot(properties),[]),[]);
  }
});

test('parking paint has identical metre coordinates at a shared cell boundary',()=>{
  const level=18,n=2**level,x=n/2,y=n/2;
  const row={origin:[(x+.95)/n,(y+.5)/n],along:[east,0],across:[0,south],length:30,
    bounds:[(x+.95)/n,(y+.5)/n,(x+1.15)/n,(y+.54)/n]};
  const west=parkingRowsForCell([row],{level,x,y}),eastCell=parkingRowsForCell([row],{level,x:x+1,y});
  assert.equal(west.length,PARKING_PAINT.valuesPerRow);
  assert.equal(eastCell.length,PARKING_PAINT.valuesPerRow);
  for(const i of [0,4])assert.ok(Math.abs(west[i]+west[i+1]+.5*west[i+2]-(eastCell[i]+.5*eastCell[i+2]))<.00002);
  assert.equal(parkingRowsForCell([row],{level,x:x+2,y}),undefined);
});
