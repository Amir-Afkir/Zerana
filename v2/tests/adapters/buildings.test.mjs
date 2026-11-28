import test from 'node:test';
import assert from 'node:assert/strict';
import Pbf from 'pbf';
import { Group } from 'three';
import { normalizeBuildingProperties } from '../../demo/buildings/mapbox-buildings.mjs';
import { decodeVectorSnapshot } from '../../demo/environment/vector-snapshot.mjs';
import { BuildingView } from '../../demo/render/building-view.mjs';

const metadata={providerId:'fixture',version:'1',digest:'0'.repeat(64)};
const id={z:16,x:32768,y:32768};
const rect=(w,n,e,s)=>[[w,n],[e,n],[e,s],[w,s]];
const outer=rect(1024,1024,1100,1112), hole=rect(1040,1040,1055,1070).reverse();

function encodeMvt(rings,{properties={height:17,levels:4,class:'commercial'},bad=false}={}) {
  const pbf=new Pbf();
  const layer=(name,geometry,type,props)=>pbf.writeMessage(3,(_,p)=>{
    p.writeStringField(1,name); p.writeVarintField(15,2); p.writeVarintField(5,4096);
    const entries=Object.entries(props);
    for (const [k,v] of entries) {
      p.writeStringField(3,k);
      p.writeMessage(4,(_,q)=>typeof v==='number'?q.writeVarintField(5,v):q.writeStringField(1,v),null);
    }
    p.writeMessage(2,(_,q)=>{
      q.writeVarintField(1,42); q.writePackedVarint(2,entries.flatMap((_,i)=>[i,i])); q.writeVarintField(3,type);
      q.writePackedVarint(4,geometry);
    },null);
  },null);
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
  layer('road',[9,0,20,10,8192,0],2,{class:'street',type:'residential',structure:'none',layer:0});
  layer('building',bad?[9,0,0,10000002]:commands,3,properties);
  return pbf.finish();
}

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
  const projection=handle=>-handle.geometry.boundingBox.min.z;
  assert.ok(Math.abs(projection(civic)-.16)<.001);
  assert.ok(Math.abs(projection(school)-.13)<.001);
  assert.ok(Math.abs(projection(clinic)-.63)<.001);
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
  for (const points of [[school,church],[school,school],[['School',1045,1055]],
    [['School',1040,1055]],[['School',1024,1080]],[['School',1115,1080]],[['Restaurant',1030,1080]]]) {
    assert.equal(decode(points).use,'unknown');
  }
  assert.equal(decode([school],{type:'apartments'}).use,'residential');
  assert.equal(decode([school],{type:'building',ground_floor_use:'retail'}).use,'unknown');
});
