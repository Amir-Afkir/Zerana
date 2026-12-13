import test from 'node:test';
import assert from 'node:assert/strict';
import { Color, Group, Vector3 } from 'three';
import { BuildingView } from '../../demo/render/building-view.mjs';
import { fittedRoofDetails, pitchedRoofDetails, MAX_ROOF_DETAIL_TRIANGLES } from '../../demo/render/roof-details.mjs';
import { fittedRoofFaces } from '../../demo/buildings/roof-planes.mjs';
import { semoyShopRoof } from '../../demo/regional/sites/semoy/shop-roof.mjs';
import { semoyShopSurvey, semoyShopFrame, applySemoyShopSurvey } from '../../demo/regional/sites/semoy/shop-survey.mjs';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { splitStoreyStep } from '../../src/generation/buildings/storey-step.ts';
import { buildingSeed } from '../../src/generation/buildings/model.ts';

const fixtures=()=>({faces:[],polygon(points){
  const [a,b,c]=points.map(p=>new Vector3(...p));
  assert.ok(b.sub(a).cross(c.sub(a)).length()>1e-7,'each fitting has a finite, nondegenerate face');
  this.faces.push(points);
}});
const palette={roof:new Color(0x46525b),roofSide:new Color(0x23252b),trim:new Color(0xece5d2),
  frame:new Color(0x939293),reveal:new Color(0x56595a)};
const house={id:'fixture/roof',sourceKey:'fixture',kind:'residential',typology:'house',groundFloorUse:'residential',
  outer:[[0,0,0],[12,0,0],[12,0,8],[0,0,8]],holes:[],roofStyle:'gable',roofHeight:2.8,
  height:6,baseY:0,floors:2,wallMaterial:'plaster',roofMaterial:'slate',profile:'loire',entryEdge:0,
  wallColor:0xe9e5d9,trimColor:0xd9d6cb,roofColor:0x46525b};
const p=[0,2.8,4],q=[12,2.8,4];

test('roof flashings follow the ridge and omit both halves of a shared gable end',()=>{
  const shell=fixtures();
  pitchedRoofDetails(shell,{...house,partyWallEdges:[1]},house.outer,p,q,palette,13);
  assert.equal(shell.roofDetailTriangles,shell.faces.length*2);
  const points=shell.faces.flat();
  assert.ok(points.every(([x,y])=>x<=12&&y<=house.roofHeight));
  assert.ok(points.some(([x])=>x<0));
  assert.ok(points.some(([,y,z])=>z<0&&y<0));
  const joint=points.filter(([x,,z])=>x<-.10&&z<-.10);
  assert.equal(joint.length,8,'top, fascia and soffit meet at a common mitred corner');
  assert.equal(new Set(joint.map(p=>p.join(','))).size,2);
  assert.ok(points.some(([,y,z])=>Math.abs(z-4)<.2&&y>2.65));
});

test('a street-facing dormer and the chimney occupy separate bays below the ridge',()=>{
  const id=Array.from({length:64},(_,i)=>'dormer-'+i).find(id=>buildingSeed(id)%3===0);
  const building={...house,id,sourceKey:'zerana-synthetic-district/fixture'};
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture'}};
  const handle=view.stage(cell,{terrainSourceId:'fixture',buildings:[building]});
  const {position,buildingFinish}=handle.geometry.attributes;
  const roof=Array.from({length:position.count},(_,i)=>i).filter(i=>position.getY(i)>house.height+.3);
  const stations=finish=>roof.filter(i=>buildingFinish.getX(i)===finish).map(i=>position.getX(i));
  const pane=stations(12),brick=stations(6);
  assert.ok(pane.length&&brick.length);
  assert.ok(Math.max(...pane)+.4<Math.min(...brick));
  assert.ok(Math.abs(handle.geometry.boundingBox.max.y-(house.height+house.roofHeight))<.001);
  view.remove(handle);
});

test('asymmetric survey caps stay inside their actual roof panels and preserve the courtyard',()=>{
  const building={...house,holes:[[[4,0,2],[4,0,6],[8,0,6],[8,0,2]]],
    roofAuthority:'surveyed',roofDirectionDegrees:180,roofSection:[.58,.22]};
  const roof=fittedRoofFaces(building,house.height);
  const fitted=fixtures();
  fittedRoofDetails(fitted,roof,building,house.height,palette,13);
  assert.ok(fitted.faces.length>0);
  for(const face of fitted.faces){
    assert.ok(face.every(([x])=>x<=4.001)||face.every(([x])=>x>=7.999));
    assert.ok(face.every(([,y])=>y<=8.80001));
  }
  for(const style of ['flat','shed','sawtooth','barrel']){
    const plain=fixtures();
    fittedRoofDetails(plain,roof,{...building,roofStyle:style},house.height,palette,13);
    assert.deepEqual(plain.faces,[]);
  }
});

test('the two Semoy roof surveys keep their dormer and skylight positions even in a dense cell',()=>{
  const anchor=createGeoAnchor(geodeticDegrees(1.94936,47.932035,110));
  const frame=semoyShopFrame(anchor);
  const shops=Object.entries(semoyShopSurvey.parts).map(([id,{outline}])=>({...house,
    id:'mapbox.mapbox-streets-v8/building/'+id+'/fixture',kind:'commercial',typology:'shop',groundFloorUse:'retail',
    entryEdge:id==='345781177'?4:1,outer:outline.map(point=>frame.at(point,0))}));
  const {buildings}=applySemoyShopSurvey({buildings:shops},anchor);
  const data=fixtures();
  for(let i=0;i<48;i++)pitchedRoofDetails(data,house,house.outer,p,q,palette,13);
  const ordinary=data.roofDetailTriangles;
  assert.ok(ordinary>0);
  for(const building of buildings){
    const upper={...building,outer:splitStoreyStep(building.outer,building.storeyStep).upper.ring};
    const [roof]=semoyShopRoof(upper,building.height,anchor);
    const original=structuredClone(roof);
    const start=data.faces.length;
    fittedRoofDetails(data,roof,upper,building.height,palette,13);
    assert.deepEqual(roof,original);
    const points=data.faces.slice(start).flat();
    const [dormer]=roof.dormers;
    const [light]=roof.roofLights;
    assert.ok(points.some(p=>Math.abs(frame.project(p)[1]-frame.project(dormer.roof[0])[1]+.177)<.002));
    assert.ok(points.some(p=>Math.abs(p[0]-light.curb[0][0])<.001&&Math.abs(p[1]-light.curb[0][1]-.072)<.001));
    assert.ok(points.every(([,y])=>y<=building.height+building.roofHeight+.0001));
    assert.ok(points.some(([,y])=>y>building.height+building.roofHeight-.001));
  }
  assert.ok(data.roofDetailTriangles<=MAX_ROOF_DETAIL_TRIANGLES);
  assert.equal(data.faces.length*2,data.roofDetailTriangles);
  const view=new BuildingView({resources:new Set(),own(){}},false,false,true);
  const cell={root:new Group(),resources:new Set(),packet:{sourceId:'fixture',anchor}};
  const handle=view.stage(cell,{terrainSourceId:'fixture',buildings});
  const {position,buildingFinish}=handle.geometry.attributes;
  const metal=Array.from({length:position.count},(_,i)=>i).filter(i=>buildingFinish.getX(i)===13&&position.getY(i)>7);
  assert.ok(metal.length>200);
  assert.ok(Math.abs(handle.geometry.boundingBox.max.y-10.95)<.001);
  assert.equal(handle.geometry.groups.length,0);
  view.remove(handle);
});
