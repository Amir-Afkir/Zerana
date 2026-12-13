import test from 'node:test';
import assert from 'node:assert/strict';
import Pbf from 'pbf';
import {VectorTile} from '@mapbox/vector-tile';
import {decodeRoadMvt,MAX_MVT_BYTES} from '../../demo/roads/mvt-roads.mjs';
import {RoadSource,planRoadTiles,parseRoadMetadata} from '../../demo/roads/road-source.mjs';
import {buildRoadGraph} from '../../src/generation/roads/kernel.ts';
import {WeightedLru} from '../../src/streaming/weighted-lru.ts';
import {applyLoireTrailSurvey} from '../../demo/regional/trail-survey.mjs';
import {regionalMercator} from '../../demo/regional/contract.mjs';
import {resolveRoadSurfaceStyle, ROAD_MATERIAL_MODE} from '../../src/generation/roads/surface-style.ts';
const id={z:16,x:32768,y:32768};
const meta={providerId:'fixture',version:'1',digest:'0'.repeat(64)};
const cells=[{scheme:'web-mercator',level:17,x:65536,y:65536}];
function encode({lines=[[[0,1024],[2048,1024],[4096,1024]]],type=2,extent=4096,geometry=null,layer='road',fid=0,extra={}}={}){
 const props={class:'street',type:'residential',structure:'none',layer:0,oneway:'true',surface:'paved',...extra},entries=Object.entries(props);
 const geom=[];let x=0,y=0;
 for(const line of lines){geom.push(9);line.forEach(([xx,yy],i)=>{if(i===1)geom.push((line.length-1)*8+2);const dx=xx-x,dy=yy-y;geom.push(dx<0?-2*dx-1:2*dx,dy<0?-2*dy-1:2*dy);x=xx;y=yy;});}
 const pbf=new Pbf();pbf.writeMessage(3,(_,p)=>{
  p.writeStringField(1,layer);p.writeVarintField(15,2);p.writeVarintField(5,extent);
  for(const [key] of entries)p.writeStringField(3,key);
  for(const [,value] of entries)p.writeMessage(4,(value,q)=>typeof value==='number'?q.writeVarintField(5,value):q.writeStringField(1,value),value);
  p.writeMessage(2,(_,q)=>{q.writeVarintField(1,fid);q.writePackedVarint(2,entries.flatMap((_,i)=>[i,i]));q.writeVarintField(3,type);q.writePackedVarint(4,geometry??geom);},null);
 },null);return pbf.finish();
}
const json={scheme:'xyz',maxzoom:16,modified:123,attribution:'© Mapbox · OpenStreetMap',vector_layers:[{id:'road'}]};
test('bounded adapter agrees with existing library on valid multiline MVT',()=>{
 const bytes=encode({lines:[[[0,0],[10,20],[300,400]],[[600,800],[500,900]]]});
 const expected=new VectorTile(new Pbf(bytes)).layers.road.feature(0).loadGeometry().map(l=>l.map(p=>[p.x,p.y]));
 const t=decodeRoadMvt(bytes,id,meta);assert.deepEqual(t.features[0].lines,expected);assert.equal(t.features[0].attributes.oneway,'forward');
});
test('MVT ID zero, changed ID, and unsafe integer ID do not determine road identity',()=>{
 const gs=[0,32,Number.MAX_SAFE_INTEGER+1].map(fid=>buildRoadGraph([decodeRoadMvt(encode({fid}),id,meta)]));
 assert.deepEqual(gs.map(g=>g.edges[0].key),Array(3).fill(gs[0].edges[0].key));
});
test('actual layer extent is used; never assumes 4096',()=>{assert.equal(decodeRoadMvt(encode({extent:8192}),id,meta).extent,8192);});

test('the surveyed Loire sentier refines a streamed footpath and keeps crossing or paved lines unchanged',()=>{
 const riverside={z:16,x:33115,y:22809},n=2**16;
 const point=coordinate=>regionalMercator(coordinate).map((value,axis)=>Math.round((value*n-(axis?riverside.y:riverside.x))*4096));
 const trail=[[1.90656558,47.89496334],[1.90689681,47.89499612],[1.90693022,47.89499823]].map(point);
 const spur=[trail[0],point([1.90656558,47.89480])];
 const fixture=decodeRoadMvt(encode({lines:[trail,spur],extra:{class:'path',type:'footway',surface:'unknown'}}),riverside,meta);
 const result=applyLoireTrailSurvey(fixture);
 assert.deepEqual(result.features.map(feature=>feature.lines),[[spur],[trail]]);
 assert.equal(result.features[0].attributes.pedestrianFinish,undefined);
 const style=resolveRoadSurfaceStyle(result.features[1].attributes);
 assert.equal(style.widthMeters,1.15);
 assert.equal(style.paintMode,ROAD_MATERIAL_MODE.compactedTrail);
 const paved=decodeRoadMvt(encode({lines:[trail],extra:{class:'path',type:'footway',surface:'paved'}}),riverside,meta);
 assert.equal(applyLoireTrailSurvey(paved),paved);
});
test('empty tile and absent road layer are valid empty datasets',()=>{
 assert.equal(decodeRoadMvt(new Uint8Array(),id,meta).features.length,0);
 assert.equal(decodeRoadMvt(encode({layer:'water'}),id,meta).features.length,0);
});
test('point/polygon geometries do not become road centerlines',()=>{for(const type of [1,3])assert.equal(decodeRoadMvt(encode({type}),id,meta).features.length,0);});
test('unknown future category stays unknown; tags are not guessed',()=>{assert.equal(decodeRoadMvt(encode({extra:{class:'future'}}),id,meta).features[0].attributes.category,'UNKNOWN');});
test('malformed geometry commands, counts and truncation fail closed',()=>{
 for(const geometry of [[1],[9,0,0,7],[9,0,0,0],[2],[9,0,0,0xffffffff]])assert.throws(()=>decodeRoadMvt(encode({geometry}),id,meta));
 const bytes=encode();assert.throws(()=>decodeRoadMvt(bytes.subarray(0,bytes.length-1),id,meta));
});
test('large command count rejected before allocating its points',()=>{assert.throws(()=>decodeRoadMvt(encode({geometry:[9,0,0,120001*8+2]}),id,meta),/POINT_BUDGET/);});
test('response byte budget enforced before protobuf decoding',()=>{assert.throws(()=>decodeRoadMvt(new Uint8Array(MAX_MVT_BYTES+1),id,meta),/RESPONSE_BUDGET/);});
test('TileJSON contract requires source zoom and road layer; no following untrusted URLs',()=>{
 assert.equal(parseRoadMetadata({...json,tiles:['https://evil.invalid/?token=steal']}).maxzoom,16);
 for(const bad of [{...json,maxzoom:99},{...json,scheme:'tms'},{...json,attribution:''},{...json,vector_layers:[]}])assert.throws(()=>parseRoadMetadata(bad));
});
test('tile plan uses provider maxzoom and wraps anti-meridian',()=>{
 const a=planRoadTiles(cells,15);assert.ok(a.every(t=>t.z===15));
 const b=planRoadTiles([{...cells[0],x:0}],16);assert.ok(b.some(t=>t.x===65535));assert.ok(b.every(t=>t.y>=0));
 assert.throws(()=>planRoadTiles([{...cells[0],x:1},{...cells[0],x:100000}],16),/TILE_BUDGET/);
});
test('identical source tiles reused without another download or decode',async()=>{
 const requests=[];
 const source=new RoadSource(async url=>{requests.push(url);return url.includes('.json?')?new Response(JSON.stringify(json)):new Response(encode());});
 const first=await source.load(cells,'pk.fixture',new AbortController().signal,32);assert.equal(first.attempts,10);
 const second=await source.load(cells,'pk.fixture',new AbortController().signal,22);assert.equal(second.attempts,0);assert.ok(second.cacheHits>=9);
 assert.equal(requests.length,10);assert.strictEqual(first.tiles[0],second.tiles[0]);
});
test('hydro downloads two vector tiles together and still admits the ordered snapshot',async()=>{
 const signal=new AbortController().signal;
 const serial=new RoadSource(async url=>url.includes('.json?')?Response.json(json):new Response(encode()));
 const expected=await serial.load(cells,'pk.fixture',signal,32,()=>{},true);
 const requests=[];
 let secondStarted;
 const ready=new Promise(resolve=>{secondStarted=resolve;});
 let releaseFirst;
 const hold=new Promise(resolve=>{releaseFirst=resolve;});
 const pipelined=new RoadSource(async url=>{
   if(url.includes('.json?'))return Response.json(json);
   requests.push(url);
   if(requests.length===1)await hold;
   else if(requests.length===2)secondStarted();
   return new Response(encode());
 });
 const result=pipelined.load(cells,'pk.fixture',signal,32,()=>{},true,2);
 await ready;
 assert.equal(requests.length,2);
 releaseFirst();
 const snapshot=await result;
 assert.equal(snapshot.attempts,expected.attempts);
 assert.deepEqual(snapshot.tiles,expected.tiles);
});
test('a failed vector tile cancels the other download before returning the final attempt count',async()=>{
 const attempts=[];
 let failFirst, pendingCancelled=false;
 const waitToFail=new Promise(resolve=>{failFirst=resolve;});
 const source=new RoadSource(async(url,{signal})=>{
   if(url.includes('.json?'))return Response.json(json);
   if(attempts.length===2){await waitToFail;return new Response(null,{status:503});}
   return new Promise((resolve,reject)=>{
     signal.addEventListener('abort',()=>{pendingCancelled=true;reject(signal.reason);},{once:true});
     failFirst();
   });
 });
 await assert.rejects(source.load(cells,'pk.fixture',new AbortController().signal,32,()=>attempts.push(1),true,2),
   error=>error.message==='ROAD_TEMPORARILY_UNAVAILABLE'&&error.attempts===3);
 assert.equal(pendingCancelled,true);
});
test('a shifting source halo reuses all warm tiles under cache pressure',async()=>{
 const source=new RoadSource(async url=>url.includes('.json?')?new Response(JSON.stringify(json)):new Response(encode()));
 source.cache=new WeightedLru(16*1048576,9);
 const signal=new AbortController().signal,west=[{...cells[0],x:cells[0].x-2}];
 const first=await source.load(cells,'pk.fixture',signal,32);
 const next=await source.load(west,'pk.fixture',signal,3);
 const key=({z,x,y})=>`${z}/${x}/${y}`;
 assert.equal(next.attempts,3);
 assert.equal(next.decodedSnapshots,12);
 assert.deepEqual(next.tiles.map(key),planRoadTiles(west,16).map(key));
 assert.equal(next.tiles.filter(tile=>first.tiles.includes(tile)).length,6);
 assert.equal(source.cache.size,9);
});
test('an evicted decoded tile can be rebuilt without HTTP and retains its original evidence',async()=>{
 const source=new RoadSource(async url=>url.includes('.json?')?new Response(JSON.stringify(json)):new Response(encode()));
 const signal=new AbortController().signal;
 const first=await source.load(cells,'pk.fixture',signal,32);
 source.cache.clear();
 const rebuilt=await source.load(cells,'pk.fixture',signal,0,()=>assert.fail('unexpected HTTP'),true);
 assert.equal(rebuilt.attempts,0);
 assert.equal(rebuilt.decodedSnapshots,18);
 assert.deepEqual(rebuilt.tiles.map(tile=>tile.digest),first.tiles.map(tile=>tile.digest));
});
test('prefetched vectors stay encoded until a playable cell reads them',async()=>{
 const source=new RoadSource(async url=>url.includes('.json?')?Response.json(json):new Response(encode()));
 const signal=new AbortController().signal;
 assert.deepEqual(await source.load(cells,'pk.fixture',signal,32,()=>{},false,1,true),{attempts:10});
 assert.equal(source.encoded.size,9);
 assert.equal(source.decodedSnapshots,0);
 const loaded=await source.load(cells,'pk.fixture',signal,0,()=>assert.fail('unexpected HTTP'),true);
 assert.equal(loaded.decodedSnapshots,9);
});
test('requested building tiles have priority over the halo under vector and building budgets',async()=>{
 const source=new RoadSource(()=>{throw Error('unexpected HTTP');});
 source.token='pk.fixture';source.metadata=parseRoadMetadata(json);
 const ids=planRoadTiles(cells,16),key=t=>`${t.z}/${t.x}/${t.y}`;
 const cached=ids.map(tile=>({...tile,buildingBytes:524288,decodedBytes:4096+524288,
  environment:{tile:key(tile)},buildings:[{id:key(tile)}]}));
 for(const tile of cached)source.cache.set(`${key(tile)}:1`,tile,tile.decodedBytes);
 const owner=tiles=>tiles.find(t=>key(t)===key(id));
 const signal=new AbortController().signal;
 const retained=await source.load(cells,'pk.fixture',signal,0,()=>{},true);
 assert.deepEqual(retained.tiles.map(key),ids.map(key));
 assert.strictEqual(owner(retained.tiles),owner(cached));
 assert.equal(retained.tiles.filter(tile=>tile.buildings.length).length,4);
 assert.ok(retained.tiles.every(tile=>tile.environment));
 assert.equal(retained.attempts,0);
 assert.ok(cached.every(tile=>tile.buildings.length===1));

 const dense=new Map(cached.map(tile=>[`${key(tile)}:1`,{...tile,decodedBytes:Math.floor(31*1048576/9)+tile.buildingBytes}]));
 source.cache.get=cacheKey=>dense.get(cacheKey);
 const crowded=await source.load(cells,'pk.fixture',signal,0,()=>{},true);
 assert.deepEqual(crowded.tiles.map(key),ids.map(key));
 assert.equal(owner(crowded.tiles).buildings.length,1);
 assert.equal(crowded.tiles.filter(tile=>tile.buildings.length).length,2);
 assert.ok(crowded.tiles.every(tile=>tile.environment));
 assert.ok(crowded.tiles.reduce((bytes,tile)=>bytes+tile.decodedBytes,0)<=32*1048576);
});
test('real attempt grant is checked before network and retained on failure',async()=>{
 let count=0;const source=new RoadSource(async()=>{count++;return new Response(JSON.stringify(json));});
 await assert.rejects(source.load(cells,'pk.fixture',new AbortController().signal,1),e=>e.message==='ROAD_HTTP_BUDGET'&&e.attempts===1);assert.equal(count,1);
});
test('auth and 404 errors are not reinterpreted as empty roads',async()=>{
 for(const status of [401,403,404,429]){let n=0;const source=new RoadSource(async()=>{n++;return new Response('{}',{status});});await assert.rejects(source.load(cells,'pk.fixture',new AbortController().signal,32));assert.equal(n,1);}
});
test('aborted calls do not touch the network',async()=>{
 let n=0;const c=new AbortController();c.abort();const source=new RoadSource(async()=>{n++;return new Response('{}');});
 await assert.rejects(source.load(cells,'pk.fixture',c.signal,32));assert.equal(n,0);
});
test('token is validated and source cache reset across credentials',async()=>{
 const source=new RoadSource(async url=>url.includes('.json?')?new Response(JSON.stringify(json)):new Response(encode()));
 await assert.rejects(source.load(cells,'sk.secret',new AbortController().signal,32));
 await source.load(cells,'pk.first',new AbortController().signal,32);
 const result=await source.load(cells,'pk.second',new AbortController().signal,32);assert.equal(result.attempts,10);
});

test('default fetch transport preserves the global Web API receiver',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=function(url){assert.strictEqual(this,globalThis);calls++;return Promise.resolve(url.includes('.json?')?new Response(JSON.stringify(json)):new Response(encode()));};
 try{const result=await new RoadSource().load(cells,'pk.fixture',new AbortController().signal,32);assert.equal(result.attempts,10);assert.equal(calls,10);}
 finally{globalThis.fetch=original;}
});
test('network transport failures are sanitized and charged, not mislabeled as decoding',async()=>{
 const source=new RoadSource(async()=>{throw new TypeError('sensitive URL is never surfaced');});
 await assert.rejects(source.load(cells,'pk.fixture',new AbortController().signal,32),e=>e.message==='ROAD_NETWORK_OR_CORS'&&e.attempts===1);
});

import {existsSync, readFileSync} from 'node:fs';
import {streetPackKey,decodeStreetPack} from '../../demo/regional/streets/survey.mjs';
import {streetLayout} from '../../demo/regional/streets/layout.mjs';
import {buildRoadSurface,validateRoadSurface} from '../../src/generation/roads/surface.ts';
import {metricAt} from '../../src/generation/roads/footprint.ts';
import {TerrainSampler} from '../../src/generation/terrain/terrain-sampler.ts';
import {syntheticElevation} from '../../src/generation/terrain/synthetic-elevation.ts';
import {buildTerrainCell} from '../../src/generation/terrain/terrain-builder.ts';
import {cellId} from '../../src/geo/mercator-cell-scheme.ts';

const streetBytes=key=>new Uint8Array(readFileSync((existsSync('v2/demo')?'v2/':'')+'demo/regional/streets/manhattan/'+key+'.bin')).buffer;
const atPoint=([u,v])=>cellId(19,Math.floor(u*2**19),Math.floor(v*2**19));
test('Manhattan selects local survey packs and rejects mismatched or truncated sectors',()=>{
  const north=atPoint(regionalMercator([-73.94845,40.8072])),key=streetPackKey(north);
  const bytes=streetBytes(key);
  assert.ok(decodeStreetPack(bytes,key).query(north).length>0);
  assert.throws(()=>decodeStreetPack(bytes,'0-0'),/HEADER/);
  assert.throws(()=>decodeStreetPack(bytes.slice(0,100),key));
  const other=atPoint(regionalMercator([1.94951,47.93203]));
  assert.equal(streetPackKey(other),undefined);
  assert.equal(streetLayout(null,other,[]),undefined);
});

// Cut the final indexed terrain mesh, including neighbouring cells, along
// each normal from docs/AUDIT_FLATIRON_MANHATTAN.md. No network or API key.
test('Manhattan road and sidewalk meshes reproduce the twelve Flatiron cross sections',()=>{
  const scale=2**19,pack=decodeStreetPack(streetBytes('4824-6158'),'4824-6158');
  const meshes=new Map(),graph=buildRoadGraph([]);
  function mesh(id){
    const key=id.x+'/'+id.y;
    if(!meshes.has(key)){
      const terrain=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),32);
      const survey=streetLayout(pack,id,[]);
      const packet=buildRoadSurface(graph,terrain,undefined,{streetDetails:true,paintOnly:true,
        surveyed:survey.primitives,crossings:[],roadAndColliderBudgetBytes:760000});
      validateRoadSurface(packet,terrain);
      assert.equal(packet.widthAuthority,'survey-with-fallback');
      meshes.set(key,packet);
    }
    return meshes.get(key);
  }
  function section(center,t){
    const metric=metricAt(center),normal=[-t[1],t[0]];
    const ends=[-30,30].map(r=>atPoint(center.map((v,i)=>v+normal[i]*r/metric[i])));
    const intervals=[[],[]],modes=new Set();
    for(let x=Math.min(...ends.map(p=>p.x));x<=Math.max(...ends.map(p=>p.x));x++)
      for(let y=Math.min(...ends.map(p=>p.y));y<=Math.max(...ends.map(p=>p.y));y++){
        const p=mesh(cellId(19,x,y));
        const points=Array.from({length:p.uvs.length/2},(_,i)=>{
          const a=((x+p.uvs[2*i])/scale-center[0])*metric[0],b=((y+1-p.uvs[2*i+1])/scale-center[1])*metric[1];
          return [a*t[0]+b*t[1],a*normal[0]+b*normal[1]];
        });
        for(let i=0;i<p.indices.length;i+=3){
          const hits=[];
          for(let j=0;j<3;j++){
            const [a,b]=points[p.indices[i+j]],[c,d]=points[p.indices[i+(j+1)%3]];
            if((a>0)!==(c>0))hits.push(b+(d-b)*a/(a-c));
          }
          if(!hits.length)continue;
          const mode=p.paintCoordinates[3*p.indices[i]+2];
          if(Math.min(...hits)<=0&&Math.max(...hits)>=0)modes.add(mode);
          intervals[Number([8,10,11].includes(mode))].push([Math.min(...hits),Math.max(...hits)]);
        }
      }
    const [roads,walks]=intervals.map(list=>list.sort((a,b)=>a[0]-b[0]).reduce((out,[lo,hi])=>{
      const last=out.at(-1);
      if(last&&lo<=last[1]+.02)last[1]=Math.max(last[1],hi);
      else out.push([lo,hi]);
      return out;
    },[]));
    const [a,b]=roads.find(([lo,hi])=>lo<=0&&hi>=0);
    const left=walks.find(w=>Math.abs(w[1]-a)<.1),right=walks.find(w=>Math.abs(w[0]-b)<.1);
    return {road:b-a,left:a-left?.[0],right:right?.[1]-b,modes};
  }
  const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<.25,actual+' vs '+expected);
  for(const [name,path,widths,walks] of [
    ['Fifth',[[2426,1612],[2269,1888],[2146,2117]],[16.9,16.8,16.7],[5,6.9]],
    ['22nd',[[2209,2227],[2474,2372]],[9,9.1,9.2],[2.7,3.8]],
    ['23rd',[[2565,1567],[2764,1674]],[16.6,16.6,16.7]],
    ['Broadway',[[2792,1815],[2722,2107]],[9.7,9.2,9.1],[9.8,21.9]],
  ]){
    const points=path.map(([x,y])=>[(19298+x/4096)/65536,(24633+y/4096)/65536]);
    const metric=metricAt(points[0]);
    const segments=points.slice(1).map((b,j)=>{
      const a=points[j],d=b.map((v,i)=>(v-a[i])*metric[i]),length=Math.hypot(...d);
      return {a,length,t:d.map(v=>v/length)};
    });
    for(const [j,w] of widths.entries()){
      let s=segments.reduce((sum,row)=>sum+row.length,0)*(j+1)/4;
      for(const {a,t,length} of segments){
        if(s>length){s-=length;continue;}
        const r=section(a.map((v,i)=>v+s*t[i]/metric[i]),t);
        if(name==='Fifth')assert.ok(r.modes.has(ROAD_MATERIAL_MODE.boulevard));
        close(r.road,w);
        if(walks&&j===1){close(r.left,walks[0]);close(r.right,walks[1]);}
        if(name==='Broadway')assert.ok(!r.modes.has(ROAD_MATERIAL_MODE.boulevard));
        break;
      }
    }
  }
  assert.ok(meshes.size>=4);
});

test('Manhattan raised edges meet across a cell seam, leave holes open and survive flat fallback',()=>{
  const u=154389/2**19,v=197067.5/2**19;
  const [mx,my]=metricAt([u,v]),point=(x,y)=>[u+x/mx,v+y/my];
  const box=(x,y,w,h)=>[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];
  const data={query:()=>[{kind:0,rings:[box(-20,-8,40,8)]},
    {kind:2,rings:[box(-20,0,40,5),box(8,2,2,1)]}]};
  const halves=[154388,154389].map(x=>{
    const id=cellId(19,x,197067),terrain=buildTerrainCell(id,new TerrainSampler(syntheticElevation('flat')),32);
    const survey=streetLayout(data,id,[]);
    const mesh=buildRoadSurface(buildRoadGraph([]),terrain,undefined,{streetDetails:true,paintOnly:true,surveyed:survey.primitives});
    validateRoadSurface(mesh,terrain);
    assert.ok(mesh.walkableIndices.length>0);
    const flat=streetLayout(data,id,[],false);
    assert.equal(flat.primitives.some(p=>p.heightAt),false);
    const side=flat.primitives.filter(p=>p.style.material==='paved-path');
    const inside=(p,q)=>p.polygon.every(([a,b],i,ring)=>{
      const [x,y]=ring[(i+1)%ring.length];
      return (x-a)*(q[1]-b)>=(y-b)*(q[0]-a);
    });
    if(x===154389){
      assert.ok(side.some(p=>inside(p,point(6,2.5))));
      assert.ok(!side.some(p=>inside(p,point(9,2.5))));
    }
    const heights=[];
    for(const i of mesh.walkableIndices){
      if(mesh.uvs[i*2]!==154389-x)continue;
      heights.push(mesh.positions[i*3+1]);
    }
    assert.ok(heights.length>1);
    assert.ok(Math.max(...heights)-Math.min(...heights)>.11);
    return [Math.min(...heights),Math.max(...heights)];
  });
  for(const i of [0,1])assert.ok(Math.abs(halves[0][i]-halves[1][i])<.001);
});

test('only transient vector responses without a provider hold are eligible for automatic recovery',async()=>{
  for(const [status,headers,expected] of [
    [408,{},'ROAD_TEMPORARILY_UNAVAILABLE'],[502,{},'ROAD_TEMPORARILY_UNAVAILABLE'],
    [503,{'Retry-After':'60'},'ROAD_PROVIDER_HTTP'],[404,{},'ROAD_PROVIDER_HTTP'],
    [403,{},'ROAD_PROVIDER_AUTH'],[429,{},'ROAD_RATE_LIMIT'],
  ]){
    const source=new RoadSource(async()=>new Response(null,{status,headers}));
    await assert.rejects(source.load(cells,'pk.fixture',new AbortController().signal,32),
      e=>e.message===expected&&e.attempts===1);
  }
});
