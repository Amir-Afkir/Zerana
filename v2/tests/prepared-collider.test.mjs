import test from 'node:test';
import assert from 'node:assert/strict';
import { add, bounds, colliderArrays, rayTriangle, scale, TriangleIndex, unit } from '../dist/physics/geometry.js';
import { TerrainPhysics } from '../dist/physics/terrain-physics.js';
import { RecyclingIndex } from '../dist/streaming/recycling.js';
import { CellScheduler } from '../dist/streaming/scheduler.js';
import { buildTerrainCell } from '../dist/generation/terrain/terrain-builder.js';
import { TerrainSampler } from '../dist/generation/terrain/terrain-sampler.js';
import { syntheticElevation } from '../dist/generation/terrain/synthetic-elevation.js';
import { MercatorCellScheme } from '../dist/geo/mercator-cell-scheme.js';
import { geodeticDegrees } from '../dist/geo/geodetic.js';
import { degrees, meters } from '../dist/geo/units.js';

const scheme=new MercatorCellScheme();
function packet(lon=2.35,lat=48.86,n=16){
  const position=geodeticDegrees(degrees(lon),degrees(lat),meters(0));
  return buildTerrainCell(scheme.getCellAt(position,17),new TerrainSampler(syntheticElevation('flat')),n);
}
function adopt(snapshot,p){
  const validation=TriangleIndex.adopt(snapshot,p.positions,p.indices);let next,yields=0;
  do{next=validation.next();if(!next.done)yields++;}while(!next.done);
  return {index:next.value,yields};
}
const clean=items=>items.map(({a,b,c})=>({a,b,c}));
test('worker preparation preserves the stable median splits, ties and shared-edge ray order',()=>{
  // The repeated coordinates straddle both sides of the median. Compare the
  // transferred order to the original stable-sort rule, including uneven halves.
  const faces=Array.from({length:137},(_,i)=>{
    const x=(i*17)%9,z=(i*13)%7,dy=(i%2)*.25;
    return [[x,dy,z],[x,dy,z+1],[x+1,dy,z]];
  });
  const reference=ids=>{
    if(ids.length<=8)return ids;
    const ranges=[0,1,2].map(axis=>{
      const positions=ids.flatMap(id=>faces[id].map(p=>p[axis]));
      return Math.max(...positions)-Math.min(...positions);
    });
    const axis=ranges.indexOf(Math.max(...ranges));
    const sum=id=>faces[id].reduce((s,p)=>s+p[axis],0);
    ids.sort((a,b)=>sum(a)-sum(b));
    const mid=Math.floor(ids.length/2);
    return [...reference(ids.slice(0,mid)),...reference(ids.slice(mid))];
  };
  const expected=reference(faces.map((_,i)=>i));
  const p={positions:Float32Array.from([42,...faces.flat(2)]).subarray(1),
    indices:Uint32Array.from(faces.flat(),(_,i)=>i)};
  const snapshot=TriangleIndex.prepare(p.positions,p.indices);
  assert.deepEqual([...snapshot.sourceIds],expected);
  assert.deepEqual(new TriangleIndex(p.positions,p.indices).snapshot(),snapshot);
  const {index}=adopt(snapshot,p);
  assert.throws(()=>index.snapshot(),/owned/);
  assert.equal(index.raycast([1,1,1],[0,-1,0],5).distance,.75);
});
test('direct worker preparation validates the same geometry and does not alias source or runtime arrays',()=>{
  const p=packet();
  const index=new TriangleIndex(p.positions,p.indices);
  const direct=TriangleIndex.prepare(p.positions,p.indices);
  const transferable=index.snapshot();
  const received=structuredClone(transferable,{transfer:colliderArrays(transferable).map(a=>a.buffer)});
  p.positions.fill(0);
  p.indices.fill(0);
  assert.deepEqual(index.snapshot(),direct);
  assert.deepEqual(received,direct);
  assert.throws(()=>TriangleIndex.prepare(p.positions,p.indices),/Invalid direction/);
  assert.throws(()=>TriangleIndex.prepare(new Float32Array(9),new Uint16Array([0,1,3])),/out of range/);
  assert.throws(()=>TriangleIndex.prepare(new Float32Array([0,NaN,0]),new Uint16Array([0,0,0])),/Non-finite/);
  assert.throws(()=>TriangleIndex.prepare(new Float32Array(9),new Uint32Array(3*131073)),/budget/);
});
for(const [lon,lat] of [[2.35,48.86],[0,0],[-5.81,35.76],[179.999,35],[0,85]]){
  test(`prepared BVH queries match the original index exactly at ${lon},${lat}`,()=>{
    const p=packet(lon,lat),reference=new TriangleIndex(p.positions,p.indices);
    const {index,yields}=adopt(structuredClone(reference.snapshot()),p);
    assert(yields>0);assert.equal(index.triangleCount,reference.triangleCount);
    for(let i=0;i<25;i++){
      const x=(i%5-2)*30,z=(Math.floor(i/5)-2)*30;
      const box={min:[x-15,-10,z-15],max:[x+15,10,z+15]};
      assert.deepEqual(clean(index.query(box)),clean(reference.query(box)));
    }
  });
}
const corruptions={
  'format':s=>{s.version='unknown';},
  'shape':s=>{s.boxes=new Float32Array(5);},
  'NaN position':(_s,p)=>{p.positions[0]=NaN;},
  'changed position':(_s,p)=>{p.positions[1]+=1e-8;},
  'changed signature':s=>{s.signature='0/0';},
  'duplicate triangle':s=>{s.sourceIds[1]=s.sourceIds[0];},
  'out-of-range triangle':s=>{s.sourceIds[0]=999999;},
  'cycle':s=>{s.links[0]=0;},
  'duplicate child':s=>{s.links[1]=s.links[0];},
  'invalid root bounds':s=>{s.boxes[0]=s.boxes[3]+1;},
  'missing triangles':s=>{const leaf=s.links.findIndex((_,i)=>i%4===0&&s.links[i]===-1);s.links[leaf+3]=0;},
};
for(const [name,mutate] of Object.entries(corruptions))test(`prepared collider rejects ${name}`,()=>{
  const p=packet(),snapshot=new TriangleIndex(p.positions,p.indices).snapshot();mutate(snapshot,p);
  assert.throws(()=>adopt(snapshot,p),/INVALID_PREPARED_COLLIDER/);
});
test('legacy colliders retain their buffer order and match the compact transfer',()=>{
  const p=packet(),snapshot=new TriangleIndex(p.positions,p.indices).snapshot();
  assert.equal(colliderArrays(snapshot).length,3);
  const triangles=Float32Array.from([...snapshot.sourceIds].flatMap(face=>Array.from(p.indices.subarray(3*face,3*face+3))
    .flatMap(vertex=>Array.from(p.positions.subarray(3*vertex,3*vertex+3)))));
  const legacy={...snapshot,version:'cell-bvh-v1',triangles};
  assert.equal(colliderArrays(legacy)[2],triangles);
  const box={min:[-20,-10,-20],max:[20,10,20]};
  assert.deepEqual(clean(adopt(legacy,p).index.query(box)),clean(adopt(snapshot,p).index.query(box)));
  triangles[0]=NaN;
  assert.throws(()=>adopt(legacy,p),/INVALID_PREPARED_COLLIDER/);
});
test('validation yields at bounded batches and retains Float32 source coordinates',()=>{
  const p=packet(2.35,48.86,32),snapshot=new TriangleIndex(p.positions,p.indices).snapshot();
  const {index,yields}=adopt(snapshot,p);assert(yields>=16);assert.equal(index.triangleCount,2048);
  const before=clean(index.query({min:[-1e5,-1e5,-1e5],max:[1e5,1e5,1e5]}));
  p.positions.fill(0);assert.deepEqual(clean(index.query({min:[-1e5,-1e5,-1e5],max:[1e5,1e5,1e5]})),before);
});
test('built and transferred colliders find the same nearest ray hit through stacked geometry',()=>{
  const positions=[],indices=[];
  for(const height of [-12,0,3.8,6])for(let x=-5;x<5;x++)for(let z=-5;z<5;z++){
    const n=positions.length/3;
    positions.push(x,height,z,x+1,height,z,x,height,z+1,x+1,height,z+1);
    indices.push(n,n+2,n+1,n+1,n+2,n+3);
  }
  const buffers={positions:Float32Array.from(positions),indices:Uint16Array.from(indices)};
  const built=new TriangleIndex(buffers.positions,buffers.indices);
  const transferred=adopt(built.snapshot(),buffers).index;
  const edgeTolerance=.00002;
  for(const [origin,raw,maximum] of [
    [[0,12,0],[0,-1,0],32],[[.99,2.4,.01],[.018,-1,-.027],32],
    [[-4,-1,4],[.012,1,-.045],20],[[5.00001,2,0],[0,-1,0],2],
    [[-8,3,7],[1,-.2,-1],16],[[.5,0,.5],[0,-1,0],0],[[0,2,6],[0,-1,0],32],
  ]){
    const direction=unit(raw);
    const area=bounds([origin,add(origin,scale(direction,maximum))],edgeTolerance);
    let distance=maximum,triangle=null;
    for(const face of built.query(area)){
      const hit=rayTriangle(origin,direction,face,edgeTolerance);
      if(hit!==null&&hit<=distance){distance=hit;triangle=face;}
    }
    const expected=triangle?{distance,triangle:clean([triangle])[0]}:null;
    for(const index of [built,transferred]){
      const hit=index.raycast(origin,direction,maximum,edgeTolerance);
      assert.deepEqual(hit?{distance:hit.distance,triangle:clean([hit.triangle])[0]}:null,expected);
    }
  }
});
test('streaming adopts a validated collider without a main-thread BVH build',()=>{
  const a=packet(),b=buildTerrainCell(scheme.getNeighbors(a.id)[0],new TerrainSampler(syntheticElevation('flat')),16);
  const physics=new TerrainPhysics([a],a.anchor,{maxCells:9});
  const index=adopt(new TriangleIndex(b.positions,b.indices).snapshot(),b).index;
  physics.syncPackets([a,b],new Map([[b,index]]));
  assert.equal(physics.mainThreadBvhBuildCount,1);assert.equal(physics.preparedBvhAdoptions,1);
  physics.syncPackets([a,b]);physics.rebase(b.anchor);
  assert.equal(physics.bvhBuildCount,2);assert.equal(physics.mainThreadBvhBuildCount,1);
  physics.dispose();
});
test('late imagery byte resizing keeps residency bounded and LRU recency unchanged',()=>{
  const cache=new RecyclingIndex(4,100,1);cache.insert('a',10);cache.insert('b',20);
  cache.resize('a',40);assert.equal(cache.bytes,60);assert.equal(cache.victim(new Set()),'a');
  assert.throws(()=>cache.resize('a',100),/RECYCLING_CAPACITY/);assert.equal(cache.bytes,60);
  for(const n of [NaN,-1,0,Infinity])assert.throws(()=>cache.resize('a',n));
});
test('a cancelled ready ticket cannot publish a staged cell or a stale replacement',()=>{
  const p=packet(),key=scheme.getStableKey(p.id),interest={key,id:p.id,priority:0,distanceMeters:0,visible:true,physics:true};
  const scheduler=new CellScheduler();
  const plan={wanted:[interest],retained:new Set(),centerKey:key,candidates:1};
  scheduler.reconcile(plan,new Set());const job=scheduler.next(0);scheduler.complete(job.ticket,{},100);
  assert(scheduler.isReady(job.ticket));
  scheduler.reconcile({...plan,wanted:[]},new Set());assert(!scheduler.isReady(job.ticket));
  scheduler.reconcile(plan,new Set());const next=scheduler.next(0);assert.notEqual(next.ticket.revision,job.ticket.revision);
});
