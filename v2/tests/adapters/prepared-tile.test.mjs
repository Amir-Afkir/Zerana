import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { syntheticElevation } from '../../src/generation/terrain/synthetic-elevation.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { decodePreparedTile, encodePreparedTile, PreparedTileSource, PREPARED_TILE_MANIFEST }
  from '../../demo/streaming/prepared-tile.mjs';

const job={source:'synthetic',profile:'district',id:cellId(19,264982,182397),subdivisions:16};
const source=syntheticElevation(job.profile);
const packet=buildTerrainCell(job.id,new TerrainSampler(source),job.subdivisions);
const bundle={packet,collider:new TriangleIndex(packet.positions,packet.indices).snapshot(),
  texture:null,evidence:[],attributions:[],snapshotId:source.id};

test('a published terrain tile round-trips with exact render and collision buffers',async()=>{
  const bytes=await encodePreparedTile(job,bundle);
  assert.deepEqual(await decodePreparedTile(job,bytes),bundle);
  await assert.rejects(decodePreparedTile({...job,id:cellId(19,264983,182397)},bytes),/PREPARED_TILE_KEY/);
  const corrupted=bytes.slice();
  corrupted[corrupted.length-1]^=1;
  await assert.rejects(decodePreparedTile(job,corrupted),/PREPARED_TILE_DIGEST/);
  await assert.rejects(decodePreparedTile(job,bytes.slice(0,bytes.length-4)),/PREPARED_TILE_BUFFER/);
});

test('the published coverage prevents speculative misses from requesting cell URLs',async()=>{
  const bytes=await encodePreparedTile(job,bundle);
  const requests=[];
  const base='https://prepared.example/';
  const region=new PreparedTileSource({base,revision:'r1',fetcher:async url=>{
    requests.push(url.pathname);
    if(url.pathname.endsWith('/manifest.json'))return Response.json({
      schema:PREPARED_TILE_MANIFEST,revision:'r1',tiles:['district/19/264982/182397/n16.ztp'],
    });
    return new Response(gzipSync(bytes));
  }});
  const signal=new AbortController().signal;
  assert.equal(await region.load({...job,id:cellId(19,264983,182397)},signal),null);
  assert.equal(await region.load({...job,source:'mapbox'},signal),null);
  assert.deepEqual(await region.load(job,signal),bundle);
  assert.deepEqual(requests,['/r1/manifest.json','/r1/district/19/264982/182397/n16.ztp']);
});
