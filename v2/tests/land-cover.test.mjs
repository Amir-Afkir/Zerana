import test from 'node:test';
import assert from 'node:assert/strict';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { buildLandCover, LAND_SURFACE_IDS as S } from '../dist/generation/environment/land-cover.js';
import { canonicalizeEnvironmentTile,clipEnvironmentCell } from '../dist/generation/environment/kernel.js';
import { normalizeMapboxEnvironment } from '../dist/providers/vectors/mapbox-environment.js';

const id=cellId(16,32768,32768);
const ring=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
const feature=(name,className,paths,sourceIndex=0)=>({sourceIndex,
  attributes:normalizeMapboxEnvironment(name,{class:className}),geometry:'polygon',paths});
const layer=(name,features)=>({name,extent:4096,state:'present',features});
const cell=layers=>clipEnvironmentCell([canonicalizeEnvironmentTile({
  z:id.level,x:id.x,y:id.y,providerId:'fixture',version:'1',digest:'0'.repeat(64),layers,
})],id);
const pixel=(texture,x,y)=>{
  const start=(y*texture.size+x)*4;
  return [...texture.rgba.slice(start,start+4)];
};
const material=(texture,x,y)=>texture.materialIds[y*texture.size+x];
const worldRing=(id,x,y,w,h)=>ring(x,y,w,h).map(([u,v])=>[(id.x+u/4096)/2**id.level,(id.y+v/4096)/2**id.level]);

test('land cover puts north on the upper UV rows and preserves holes in wet areas',()=>{
  const environment=cell([
    layer('landuse',[
      feature('landuse','wood',[ring(0,0,4096,2048)]),
      feature('landuse','grass',[ring(0,2048,4096,2048)],1),
    ]),
    layer('water',[feature('water','',[ring(1024,1024,1024,1024),ring(1280,1280,512,512).reverse()])]),
  ]);
  const texture=buildLandCover(environment,id);
  assert.deepEqual(pixel(texture,3,3),[136,150,91,255]);
  assert.deepEqual(pixel(texture,3,58),[78,101,65,255]);
  assert.deepEqual(pixel(texture,17,44),[69,100,111,255]);
  assert.deepEqual(pixel(texture,23,40),[78,101,65,255]);
  assert.equal(material(texture,17,44),S.WATER);
});

test('explicit materials and gardens interrupt general surfaces while estimates stay in gaps',()=>{
  const paths=[ring(0,0,2048,4096)];
  const surface=feature('landuse','parking',paths,1);
  surface.attributes=normalizeMapboxEnvironment('landuse',{class:'parking',type:'surface',surface:'fine_gravel'});
  const environment=cell([layer('landuse',[
    feature('landuse','grass',[ring(0,0,4096,1024)]),surface,
  ])]);
  const plaza={cover:'CONCRETE',rings:[worldRing(id,2304,1408,1536,2048),worldRing(id,2432,1600,320,320).reverse()]};
  const garden={cover:'GRASS',rings:[worldRing(id,3200,2304,384,384)]};
  const inferred={cover:'PAVERS',rings:[worldRing(id,0,0,4096,4096)]};
  const texture=buildLandCover(environment,id,[plaza,garden],[inferred]);
  assert.equal(material(texture,4,56),S.GRAVEL);
  assert.equal(material(texture,50,56),S.GRASS);
  assert.equal(material(texture,50,41),S.CONCRETE);
  assert.equal(material(texture,51,26),S.GRASS);
  assert.equal(material(texture,39,37),S.UNKNOWN);
  assert.equal(material(texture,61,22),S.PAVERS);
});

test('sand near a mapped bank gets a damp finish across a cell boundary',()=>{
  const west=cellId(21,2**20,2**20),n=2**west.level;
  const shore=worldRing(west,4200,0,2000,4096);
  const water={key:'shore',kind:'COASTAL_OPEN_WATER',rings:[shore],level:0,
    core:[(west.x-1)/n,(west.y-1)/n,(west.x+2)/n,(west.y+2)/n]};
  const sand={cover:'SAND',rings:[worldRing(west,0,0,4096,4096)]};
  const texture=buildLandCover({cellKey:'west',fragments:[]},west,[sand],[],[water]);
  assert.equal(material(texture,62,32),S.WET_SAND);
  assert.equal(material(texture,48,32),S.SAND);
});

test('land use alone leaves the ground material undetermined',()=>{
  assert.equal(buildLandCover(cell([layer('landuse',[
    feature('landuse','park',[ring(0,0,4096,4096)]),
  ])]),id),null);
});
