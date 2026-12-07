import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBridgeProfiles, buildMappedUnderpasses, BRIDGE_PROFILE_LIMITS } from '../dist/generation/bridges/profiles.js';
import { attachBridgeRamps } from '../dist/generation/bridges/ramps.js';
import { buildRoadGraph } from '../dist/generation/roads/kernel.js';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';

const scale=4096*2**16;
const mercator=(x,y)=>[.5+x/scale,.5+y/scale];
const attributes=(structure,layer=0,category='TERTIARY')=>({structure,layer,category,sourceClass:'tertiary',
  sourceType:'tertiary',oneway:'both',surface:'paved',access:'unknown',widthMeters:null,widthProvenance:'unknown'});
const line=(points,style)=>({attributes:style,lines:[points]});
const tile=(x,features)=>({providerId:'fixture',version:'1',digest:'b'.repeat(64),z:16,x,y:32768,extent:4096,features});
const terrain={id:'flat-banks',verticalReference:'ELLIPSOIDAL_WGS84',provenance:'synthetic',heightAt:()=>10};
const west=tile(32768,[line([[2500,200],[3300,200]],attributes('ground')),
  line([[3300,200],[4096,200]],attributes('bridge',1))]);
const east=tile(32769,[line([[0,201],[1000,201]],attributes('bridge',1)),
  line([[1000,201],[2000,201]],attributes('ground',null)),
  line([[800,50],[800,350]],attributes('ground',null,'FOOTWAY'))]);

function river(fromX,toX,level){
  const rings=[[mercator(fromX,0),mercator(toX,0),mercator(toX,450),mercator(fromX,450)]];
  return {revision:'test',verticalReference:terrain.verticalReference,authority:'estimated-not-hydraulically-qualified',
    footprints:[{key:'river',kind:'FLOWING_WATER',rings,core:[.5,.5,.5+2/2**16,.5+1/2**16],level}],levelAt:()=>level};
}

test('a mapped road underpass follows its joined portals across a vector seam',()=>{
  const ground=attributes('ground');
  const tunnel=attributes('tunnel',-1);
  const a=tile(32768,[line([[3350,200],[3730,200]],ground),line([[3730,200],[4096,200]],tunnel)]);
  const b=tile(32769,[line([[0,201],[330,201]],tunnel),line([[330,201],[650,205]],ground)]);
  const surface={...terrain,heightAt:p=>p.longitudeRad>3739/scale*2*Math.PI&&p.longitudeRad<4416/scale*2*Math.PI?14.8:10};
  const water={...river(0,0,0),footprints:[]};
  const one=buildMappedUnderpasses(buildRoadGraph([a,b]),surface,water,cellId(16,32768,32768));
  const two=buildMappedUnderpasses(buildRoadGraph([b,a]),surface,water,cellId(16,32769,32768));
  assert.deepEqual(one,two);
  assert.equal(one.length,1);
  const [underpass]=one;
  assert.equal(underpass.coveredClearanceMeters,3.65);
  assert.ok(underpass.stations.every(station=>Math.abs(station.heightMeters-10)<.01));
  assert.ok(underpass.stations.every(station=>Math.abs(station.v-mercator(0,200)[1])<6/scale));
  const incomplete={...b,features:[b.features[0]]};
  const deep={...b,features:[line([[0,201],[330,201]],attributes('tunnel',-2)),b.features[1]]};
  for(const end of [incomplete,deep])
    assert.deepEqual(buildMappedUnderpasses(buildRoadGraph([a,end]),surface,water,cellId(16,32768,32768)),[]);
  assert.deepEqual(buildMappedUnderpasses(buildRoadGraph([a,b]),surface,river(3950,4150,9),cellId(16,32768,32768)),[]);
});

test('a branching mapped tunnel connects its two public approaches along a continuous route',()=>{
  const ground=attributes('ground');
  const tunnel=attributes('tunnel',-1);
  const features=[line([[800,200],[1000,200]],ground),line([[1000,200],[1160,200],[1320,200],[1510,200]],tunnel),
    line([[1160,200],[1240,270],[1320,200]],tunnel),line([[1510,200],[1740,200]],ground)];
  const owner=cellId(16,32768,32768),water={...river(0,0,0),footprints:[]};
  const surface={...terrain,heightAt:p=>p.longitudeRad>1010/scale*2*Math.PI&&p.longitudeRad<1500/scale*2*Math.PI?14.8:10};
  const underpasses=rows=>buildMappedUnderpasses(buildRoadGraph([tile(32768,rows)]),surface,water,owner);
  const result=underpasses(features);
  assert.equal(result.length,1);
  assert.deepEqual(result,underpasses([...features].reverse()));
  assert.ok(result[0].stations.every(station=>Math.abs(station.v-mercator(0,200)[1])<1e-10));
  assert.equal(result[0].coveredClearanceMeters,3.65);
  const thirdPortal=[...features,line([[1240,270],[1320,370]],tunnel),line([[1320,370],[1440,480]],ground)];
  assert.deepEqual(underpasses(thirdPortal),[]);
  const corner=[line([[800,200],[1000,200]],ground),line([[1000,200],[1200,200],[1200,410]],tunnel),
    line([[1200,200],[1300,200]],tunnel),line([[1200,410],[1200,620]],ground)];
  const [bent]=underpasses(corner);
  assert.ok(bent.stations.some(station=>Math.abs(station.u-mercator(1200,410)[0])<1e-10&&station.v>mercator(1200,410)[1]));
});

test('a quantized river bridge joins deterministically across source tiles',()=>{
  const graph=buildRoadGraph([west,east]),water=river(3600,4600,5);
  const a=buildBridgeProfiles(graph,terrain,water,cellId(16,32768,32768));
  const b=buildBridgeProfiles(buildRoadGraph([east,west]),terrain,water,cellId(16,32769,32768));
  assert.equal(a.length,1);
  assert.deepEqual(a,b);
  const [bridge]=a;
  assert.deepEqual([bridge.stations[0].u,bridge.stations.at(-1).u].sort((a,b)=>a-b),[mercator(3300,200)[0],mercator(5096,201)[0]]);
  assert.equal(bridge.stations[0].heightMeters,10);
  assert.equal(bridge.stations.at(-1).heightMeters,10);
  assert.equal(bridge.roadwayWidthMeters,6);
  assert.equal(bridge.widthMeters,9.2);
  assert.ok(bridge.supports.length<=BRIDGE_PROFILE_LIMITS.maxSupportsPerProfile);
});

test('the bridge joins a mapped ramp and clears the pedestrian route underneath',()=>{
  const [bridge]=buildBridgeProfiles(buildRoadGraph([west,east]),terrain,river(3315,4710,9.9));
  assert.ok(bridge);
  assert.ok(Math.min(bridge.stations[0].u,bridge.stations.at(-1).u)<mercator(3300,200)[0]);
  assert.equal(bridge.stations[0].heightMeters,10);
  assert.equal(bridge.stations.at(-1).heightMeters,10);
  const crossing=mercator(4896,201)[0];
  const closest=[...bridge.stations].sort((a,b)=>Math.abs(a.u-crossing)-Math.abs(b.u-crossing))[0];
  assert.ok(closest.heightMeters-bridge.thicknessMeters>=12.14);
  for(let i=1;i<bridge.stations.length;i++){
    const a=bridge.stations[i-1],b=bridge.stations[i];
    assert.ok(Math.abs(a.heightMeters-b.heightMeters)<=(b.distanceMeters-a.distanceMeters)*BRIDGE_PROFILE_LIMITS.maxGrade+1e-8);
  }
  const withoutEastApproach={...east,features:[east.features[0]]};
  assert.deepEqual(buildBridgeProfiles(buildRoadGraph([west,withoutEastApproach]),terrain,river(3315,4710,9.9)),[]);
});

test('raised approaches lift mapped link roads to a common grade through their fork',()=>{
  const link={...attributes('ground',null,'PRIMARY'),sourceClass:'primary_link',sourceType:'primary_link',oneway:'forward'};
  const features=[line([[1000,1000],[1140,1120],[1250,1200]],link),
    line([[1110,1000],[1160,1100],[1250,1200]],link),line([[1250,1200],[1560,1270]],link),
    line([[1150,1002],[1270,1090]],link)];
  const graph=buildRoadGraph([tile(32768,features)]);
  const station=(x,y,heightMeters,distanceMeters)=>{
    const [u,v]=mercator(x,y);return {u,v,heightMeters,distanceMeters};
  };
  const main={key:'main',attributes:attributes('bridge',1),widthMeters:9,thicknessMeters:.7,supports:[],stations:[
    station(940,1000,12,0),station(1000,1000,18,9),station(1110,1000,17,25),station(1170,1000,12,34)]};
  const [parent,...ramps]=attachBridgeRamps([main],graph,terrain);
  assert.deepEqual(parent.rampOpenings.map(opening=>[opening.distanceMeters,opening.side]),[[9,1],[25,1]]);
  assert.equal(ramps.length,3);
  const entering=ramps.filter(ramp=>ramp.rampParentKey==='main');
  const trunk=ramps.find(ramp=>!ramp.rampParentKey);
  assert.equal(entering.length,2);
  assert.deepEqual(entering.map(ramp=>ramp.stations[0].heightMeters).sort(),[17,18]);
  assert.equal(entering[0].stations.at(-1).heightMeters,entering[1].stations.at(-1).heightMeters);
  assert.ok(trunk.stations.some(s=>s.heightMeters===entering[0].stations.at(-1).heightMeters));
  assert.ok(trunk.stations.some(s=>s.heightMeters===10));
  assert.equal(new Set(ramps.flatMap(ramp=>ramp.rampSourceKeys)).size,5);
});

test('dry cut routes include at-grade upper arms with an exact shared entry to the lower road',()=>{
  const link={...attributes('ground',null,'PRIMARY'),sourceClass:'primary_link',sourceType:'primary_link',oneway:'forward'};
  const artery={...link,sourceClass:'primary',sourceType:'primary'};
  const graph=buildRoadGraph([tile(32768,[line([[890,1450],[1070,1450],[1450,1450]],artery),
    line([[1070,1450],[1070,1300],[1010,1090],[1000,1000]],link),
    line([[1070,1300],[1120,1100],[1110,1000]],link),line([[1220,1000],[1225,1090]],link)])]);
  const station=(x,y,distanceMeters)=>{
    const [u,v]=mercator(x,y);return {u,v,heightMeters:10,distanceMeters};
  };
  const main={key:'main',attributes:attributes('bridge',1),widthMeters:9,thicknessMeters:.7,supports:[],stations:[
    station(940,1000,0),station(1000,1000,9),station(1110,1000,25),station(1220,1000,41),station(1240,1000,44)]};
  assert.deepEqual(attachBridgeRamps([main],graph,terrain),[main]);
  const [parent,...ramps]=attachBridgeRamps([main],graph,terrain,new Set(['main']));
  assert.deepEqual(parent.rampOpenings.map(opening=>opening.distanceMeters),[9,25]);
  assert.equal(ramps.length,3);
  const branches=ramps.filter(ramp=>ramp.rampParentKey==='main');
  const trunk=ramps.find(ramp=>!ramp.rampParentKey);
  assert.equal(branches.length,2);
  assert.ok(branches.every(branch=>!branch.rampGroundStart&&!branch.rampGroundEnd));
  const y=mercator(1070,1300),merge=mercator(1070,1450);
  assert.ok(ramps.every(ramp=>ramp.stations.some(s=>s.u===y[0]&&s.v===y[1]&&s.heightMeters===10)));
  assert.ok(trunk.stations.some(s=>s.u===merge[0]&&s.v===merge[1]&&s.heightMeters===10));
  assert.equal(new Set(ramps.flatMap(ramp=>ramp.rampSourceKeys)).size,5);
});

test('dry cut route connects a unique one-way pair clipped one source unit apart',()=>{
  const link={...attributes('ground',null,'PRIMARY'),sourceClass:'primary_link',sourceType:'primary_link',oneway:'forward'};
  const artery={...link,sourceClass:'primary',sourceType:'primary'};
  const tiles=[tile(32768,[line([[3550,2200],[3900,2400],[4096,2460]],link)]),
    tile(32769,[line([[0,2461],[400,2580]],link),line([[350,2700],[400,2580],[800,2530]],artery)])];
  const station=(x,y,distanceMeters)=>{
    const [u,v]=mercator(x,y);return {u,v,heightMeters:10,distanceMeters};
  };
  const main={key:'main',attributes:attributes('bridge',1),widthMeters:9,thicknessMeters:.7,supports:[],stations:[
    station(3500,2200,0),station(3550,2200,7.47),station(3640,2200,20.91)]};
  const cut=new Set(['main']);
  const profiles=attachBridgeRamps([main],buildRoadGraph(tiles),terrain,cut);
  assert.equal(profiles.length,2);
  assert.equal(profiles[1].rampSourceKeys.length,3);
  assert.equal(profiles[1].stations.at(-1).u,mercator(4496,2580)[0]);
  assert.deepEqual(attachBridgeRamps([main],buildRoadGraph([...tiles].reverse()),terrain,cut),profiles);
  const backwards={...tiles[1],features:[line([[400,2580],[0,2461]],link),tiles[1].features[1]]};
  assert.deepEqual(attachBridgeRamps([main],buildRoadGraph([tiles[0],backwards]),terrain,cut),[main]);
});
