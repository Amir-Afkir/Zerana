import test from 'node:test';
import assert from 'node:assert/strict';
import { cellId } from '../dist/geo/mercator-cell-scheme.js';
import { buildLandCover, LAND_COVER_TEXEL, LAND_SURFACE_IDS as S } from '../dist/generation/environment/land-cover.js';
import { canonicalizeEnvironmentTile,clipEnvironmentCell } from '../dist/generation/environment/kernel.js';
import { fraction } from '../dist/generation/roads/exact.js';
import { bounds } from '../dist/generation/water/geometry.js';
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

test('hydro cover paints only the effective basin and restores the cover under its raw outline',()=>{
  const road=feature('landuse','parking',[ring(0,1152,4096,768)],1);
  road.attributes=normalizeMapboxEnvironment('landuse',{class:'parking',type:'surface',surface:'asphalt'});
  const environment=cell([
    layer('landuse',[feature('landuse','grass',[ring(0,0,4096,4096)]),road]),
    layer('water',[feature('water','',[ring(896,1024,2304,1536)])]),
  ]);
  const n=4096*2**id.level;
  const vertices=ring(1856,1024,1344,1536).map(([x,y])=>({
    u:fraction(id.x*4096+x,n),v:fraction(id.y*4096+y,n),
  }));
  const effectiveWater=[[vertices[0],vertices[1],vertices[2]],[vertices[2],vertices[3],vertices[0]]]
    .map(polygon=>({polygon,bounds:bounds(polygon)}));
  const raw=buildLandCover(environment,id);
  const fixed=buildLandCover(environment,id,[],[],[],effectiveWater);
  const dry=buildLandCover(environment,id,[],[],[],[]);
  assert.equal(material(raw,20,40),S.WATER);
  assert.equal(material(fixed,20,40),S.ASPHALT);
  assert.equal(material(fixed,20,28),S.GRASS);
  assert.equal(material(fixed,42,40),S.WATER);
  assert.deepEqual(pixel(fixed,42,40),[...pixel(dry,42,40).slice(0,3),S.ASPHALT],'the bank retains its underlying paving');
  assert.deepEqual(pixel(fixed,42,28),[...pixel(dry,42,28).slice(0,3),S.GRASS],'the waterline retains its ground material');
  for(let y=24;y<48;y++)for(let x=29;x<50;x++)assert.equal(material(fixed,x,y),S.WATER);
  assert.equal(material(dry,42,40),S.ASPHALT);
  assert.ok(!dry.materialIds.includes(S.WATER));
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

  const surveyed=buildLandCover(environment,id,[plaza,garden],[inferred],[],undefined,()=>S.HARDSCAPE);
  assert.equal(material(surveyed,4,56),S.GRAVEL);
  assert.equal(material(surveyed,50,56),S.HARDSCAPE);
  assert.equal(material(surveyed,50,41),S.CONCRETE);
  assert.equal(material(surveyed,51,26),S.GRASS);
  assert.equal(material(surveyed,39,37),S.UNKNOWN);
  assert.equal(material(surveyed,61,22),S.HARDSCAPE);
});

test('street frontages spare untextured reserves, mapped grass and the certified bank',()=>{
  const environment=cell([layer('landuse',[
    feature('landuse','park',[ring(1024,0,512,4096)]),
    feature('landuse','grass',[ring(0,0,512,4096)],1),
  ])]);
  const rings=[worldRing(id,0,0,4096,4096)];
  const n=2**id.level;
  const frontage={cover:'PAVERS',rings,bounds:[id.x/n,id.y/n,(id.x+1)/n,(id.y+1)/n]};
  const polygon=worldRing(id,2048,0,512,4096).map(([u,v])=>({u:fraction(Math.round(u*n*4096),n*4096),v:fraction(Math.round(v*n*4096),n*4096)}));
  const wet=[{polygon,bounds:bounds(polygon)}];
  const texture=buildLandCover(environment,id,[],[],[],wet,undefined,[frontage]);
  assert.equal(material(texture,4,32),S.GRASS);
  assert.equal(material(texture,12,32),S.PAVERS);
  assert.equal(material(texture,20,32),S.UNKNOWN);
  assert.equal(material(texture,28,32),S.PAVERS);
  assert.equal(material(texture,31,32),S.UNKNOWN);
  assert.equal(material(texture,33,32),S.WATER);
  assert.equal(material(texture,40,32),S.UNKNOWN);
  assert.equal(material(texture,42,32),S.PAVERS);
});

test('mapped pavement respects mapped greens, cutouts and the waterline across adjacent cells',()=>{
  const n=2**id.level;
  const environment=cell([layer('landuse',[
    feature('landuse','park',[ring(1024,0,1024,4096)]),
    feature('landuse','grass',[ring(0,0,512,4096)],1),
  ])]);
  const pavement={cover:'PAVERS',pavementAuthority:'surface-tag',
    rings:[worldRing(id,0,0,4608,2048),worldRing(id,512,384,512,1024).reverse()],
    bounds:[id.x/n,id.y/n,(id.x+4608/4096)/n,(id.y+.5)/n]};
  const fallback={cover:'CONCRETE',pavementAuthority:'mapped-footprint',
    rings:[worldRing(id,0,2048,4096,2048)],bounds:[id.x/n,(id.y+.5)/n,(id.x+1)/n,(id.y+1)/n]};
  const estimate={cover:'ASPHALT',rings:[worldRing(id,0,0,4096,2048)]};
  const polygon=worldRing(id,2048,0,512,4096).map(([u,v])=>({u:fraction(Math.round(u*n*4096),n*4096),v:fraction(Math.round(v*n*4096),n*4096)}));
  const texture=buildLandCover(environment,id,[],[estimate],[],[{polygon,bounds:bounds(polygon)}],undefined,[pavement,fallback]);
  assert.equal(material(texture,4,50),S.GRASS);
  assert.equal(material(texture,12,50),S.UNKNOWN);
  assert.equal(material(texture,20,50),S.PAVERS);
  assert.equal(material(texture,28,12),S.UNKNOWN);
  assert.equal(material(texture,40,50),S.ASPHALT);
  assert.equal(material(texture,36,50),S.WATER);
  assert.equal(material(texture,50,12),S.CONCRETE);
  assert.equal(material(texture,63,50),S.PAVERS);
  const east=cellId(id.level,id.x+1,id.y);
  const next=buildLandCover({cellKey:'east',fragments:[]},east,[],[],[],undefined,undefined,[pavement]);
  assert.equal(material(next,0,50),S.PAVERS);
  assert.equal(material(next,9,50),S.UNKNOWN);
});

test('sand near a mapped bank gets a damp finish across a cell boundary',()=>{
  const west=cellId(21,2**20,2**20),n=2**west.level;
  const shore=worldRing(west,4200,0,2000,4096);
  const water={key:'shore',kind:'COASTAL_OPEN_WATER',rings:[shore],level:0,
    core:[(west.x-1)/n,(west.y-1)/n,(west.x+2)/n,(west.y+2)/n]};
  const sand={cover:'SAND',rings:[worldRing(west,0,0,4096,4096)]};
  const texture=buildLandCover({cellKey:'west',fragments:[]},west,[sand],[],[water]);
  assert.equal(material(texture,62,32),S.WET_SAND);
  assert.equal(material(texture,48,32),S.BEACH);
  assert.equal(material(texture,4,32),S.SAND);
  const [wet,transition,dry]=[pixel(texture,62,32),pixel(texture,57,32),pixel(texture,48,32)];
  assert.equal(wet[3]&LAND_COVER_TEXEL.surfaceMask,S.BEACH);
  assert.equal(transition[3]&LAND_COVER_TEXEL.surfaceMask,S.BEACH);
  assert.equal(dry[3],LAND_COVER_TEXEL.opaque);
  assert.ok(wet[0]<transition[0]&&transition[0]<dry[0]);
});

test('natural banks moisten soft ground across a shared edge while preserving paving and material IDs',()=>{
  const bank=cellId(21,2**20,2**20),n=2**bank.level;
  const river={key:'river',kind:'FLOWING_WATER',rings:[worldRing(bank,4200,0,2000,4096)],level:0,
    core:[(bank.x-1)/n,(bank.y-1)/n,(bank.x+2)/n,(bank.y+2)/n]};
  const grass={cover:'GRASS',rings:[worldRing(bank,0,2048,4096,2048)]};
  const paving={cover:'PAVERS',rings:[worldRing(bank,0,0,4096,2048)]};
  const environment={cellKey:'west',fragments:[]};
  const dry=buildLandCover(environment,bank,[grass,paving]);
  const wet=buildLandCover(environment,bank,[grass,paving],[],[river]);
  const pond=buildLandCover(environment,bank,[grass,paving],[],[{...river,kind:'COMPACT_STANDING_WATER'}]);
  assert.deepEqual(wet.materialIds,dry.materialIds);
  assert.deepEqual(pixel(wet,62,47),pixel(dry,62,47));
  assert.deepEqual(pixel(wet,34,11),pixel(dry,34,11));
  assert.deepEqual(pond.materialIds,dry.materialIds);
  assert.deepEqual(pixel(pond,62,47),pixel(dry,62,47));
  assert.deepEqual(pixel(pond,58,11),pixel(dry,58,11));
  assert.ok(pixel(wet,58,11)[1]<pixel(dry,58,11)[1]);
  assert.ok(pixel(pond,62,11)[1]<pixel(dry,62,11)[1]);
  assert.equal(pixel(wet,62,11)[3]&LAND_COVER_TEXEL.surfaceMask,S.GRASS);
  assert.ok(pixel(wet,62,11)[1]<pixel(dry,62,11)[1]);

  const unclassified=buildLandCover(environment,bank,[],[],[river]);
  const unclassifiedPond=buildLandCover(environment,bank,[],[],[{...river,kind:'COMPACT_STANDING_WATER'}]);
  assert.ok(unclassified.materialIds.every(id=>id===S.UNKNOWN));
  assert.equal(pixel(unclassified,62,11)[3]>>LAND_COVER_TEXEL.moistureShift,1);
  assert.equal(pixel(unclassified,58,11)[3],LAND_COVER_TEXEL.opaque);
  assert.equal(unclassifiedPond,null);
});

test('a surveyed stone facing darkens down to the effective waterline and leaves the path grass intact',()=>{
  const bank=cellId(21,2**20,2**20),scale=2**bank.level;
  const stone={cover:'STONE_BANK',rings:[worldRing(bank,2832,0,624,4096)]};
  const ground={cover:'GRASS',rings:[worldRing(bank,0,0,4096,4096)]};
  const shore=worldRing(bank,3264,0,832,4096);
  const river={key:'river',kind:'FLOWING_WATER',rings:[shore],level:0,
    core:[(bank.x-1)/scale,(bank.y-1)/scale,(bank.x+2)/scale,(bank.y+2)/scale]};
  const polygon=shore.map(([u,v])=>({u:fraction(Math.round(u*scale*4096),scale*4096),v:fraction(Math.round(v*scale*4096),scale*4096)}));
  const tex=buildLandCover({cellKey:'shore',fragments:[]},bank,[ground,stone],[],[river],[{polygon,bounds:bounds(polygon)}]);
  assert.equal(material(tex,40,31),S.GRASS);
  assert.equal(material(tex,48,31),S.STONE_BANK);
  assert.equal(material(tex,52,31),S.WATER);
  assert.equal(pixel(tex,52,31)[3]&LAND_COVER_TEXEL.surfaceMask,S.STONE_BANK);
  assert.ok(pixel(tex,50,31)[0]<pixel(tex,44,31)[0]);
});

test('land use alone leaves the ground material undetermined',()=>{
  assert.equal(buildLandCover(cell([layer('landuse',[
    feature('landuse','park',[ring(0,0,4096,4096)]),
  ])]),id),null);
});

test('dense urban ground fills unknown space and preserves mapped natural and paved areas',()=>{
  const street=feature('landuse','parking',[ring(3072,0,1024,4096)],2);
  street.attributes=normalizeMapboxEnvironment('landuse',{class:'parking',surface:'asphalt'});
  const environment=cell([
    layer('landuse',[
      feature('landuse','park',[ring(0,0,1024,4096)]),
      feature('landuse','grass',[ring(1024,0,1024,4096)],1),
      street,
    ]),
    layer('water',[feature('water','',[ring(2048,0,1024,1024)])]),
  ]);
  const texture=buildLandCover(environment,id,[],[],[],undefined,undefined,[],[],true);
  assert.equal(material(texture,8,32),S.UNKNOWN);
  assert.equal(material(texture,24,32),S.GRASS);
  assert.equal(material(texture,38,32),S.CONCRETE);
  assert.equal(material(texture,38,56),S.WATER);
  assert.equal(material(texture,56,32),S.ASPHALT);
});

test('landscape subtypes survive rasterization and explicit surfaces keep priority',()=>{
  for(const [cls,type,expected] of [
    ['agriculture','vineyard',S.VINEYARD],['agriculture','orchard',S.ORCHARD],['agriculture','farmland',S.CROPS],
    ['sand','dune',S.DUNE],['sand','beach',S.BEACH],['glacier','glacier',S.ICE],['glacier','snow',S.SNOW],
    ['rock','bare_rock',S.ROCK],['pitch','soccer',S.FOOTBALL],['pitch','basketball',S.BASKETBALL],
  ]) {
    const area=feature('landuse',cls,[ring(0,0,4096,4096)]);
    area.attributes=normalizeMapboxEnvironment('landuse',{class:cls,type});
    const tex=buildLandCover(cell([layer('landuse',[area])]),id);
    assert.ok(tex.materialIds.includes(expected),type);
    area.attributes=normalizeMapboxEnvironment('landuse',{class:cls,type,surface:'concrete'});
    assert.deepEqual([...new Set(buildLandCover(cell([layer('landuse',[area])]),id).materialIds)],[S.CONCRETE]);
  }
});

test('court paint remains a metric overlay across the cell seam and respects water and holes',()=>{
  const west=cellId(19,id.x*8,id.y*8+1), east=cellId(19,id.x*8+1,id.y*8+1);
  const pitch=feature('landuse','pitch',[ring(415,592,208,120),ring(550,652,31,38).reverse()]);
  pitch.attributes=normalizeMapboxEnvironment('landuse',{class:'pitch',type:'default',sport:'basketball',surface:'concrete'});
  const pond=feature('water','',[ring(572,609,28,30)]);
  const tile=canonicalizeEnvironmentTile({z:id.level,x:id.x,y:id.y,providerId:'fixture',version:'1',
    digest:'0'.repeat(64),layers:[layer('landuse',[pitch]),layer('water',[pond])]});
  const [left,right]=[west,east].map(key=>buildLandCover(clipEnvironmentCell([tile],key),key));
  for(const texture of [left,right]){
    assert.ok(texture.sportCourts.mask.some(index=>index===1));
    assert.ok(texture.materialIds.includes(S.CONCRETE));
    assert.ok(!texture.materialIds.includes(S.FIELD_LINE));
    const [, , , halfLength, , , , halfWidth, kind, scale, stroke]=texture.sportCourts.layouts;
    assert.equal(kind,2);
    assert.equal(halfLength,14);
    assert.equal(halfWidth,7.5);
    assert.equal(scale,1);
    assert.ok(Math.abs(stroke-.05)<1e-6);
  }
  const project=(texture,u,v)=>{
    const [a,au,av,,b,bu,bv]=texture.sportCourts.layouts;
    return [a+au*u+av*v,b+bu*u+bv*v];
  };
  for(const v of [.2,.5,.8]){
    const a=project(left,1,v),b=project(right,0,v);
    assert.ok(Math.hypot(a[0]-b[0],a[1]-b[1])<1e-5);
  }
  const at=(x,y)=>{
    const ix=Math.floor((x-512)*right.size/512), iy=right.size-1-Math.floor((y-512)*right.size/512);
    return iy*right.size+ix;
  };
  assert.equal(right.sportCourts.mask[at(530,605)],1);
  assert.equal(right.sportCourts.mask[at(560,675)],0);
  assert.equal(right.sportCourts.mask[at(587,621)],0);
  assert.equal(right.materialIds[at(587,621)],S.WATER);
});

test('multiple sports have distinct line templates on the supplied surface',()=>{
  const features=['soccer','basketball','tennis','volleyball'].map((sport,index)=>{
    const pitch=feature('landuse','pitch',[ring(50+index*900,640,730,435)],index);
    pitch.attributes=normalizeMapboxEnvironment('landuse',{class:'pitch',sport,surface:sport==='soccer'?'grass':'asphalt'});
    return pitch;
  });
  const cover=buildLandCover(cell([layer('landuse',features)]),id);
  const {mask,layouts}=cover.sportCourts;
  assert.deepEqual(new Set(mask),new Set([0,1,2,3,4]));
  assert.deepEqual([8,20,32,44].map(index=>layouts[index]),[1,2,3,4]);
  assert.ok(cover.materialIds.includes(S.GRASS)&&cover.materialIds.includes(S.ASPHALT));
});
