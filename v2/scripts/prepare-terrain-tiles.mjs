import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const {values}=parseArgs({options:{
  out:{type:'string'}, revision:{type:'string'}, longitude:{type:'string'}, latitude:{type:'string'},
  profile:{type:'string',default:'district'}, level:{type:'string',default:'19'}, radius:{type:'string',default:'2'},
  subdivisions:{type:'string',default:'32'},
}});
const {out,revision,profile}=values;
const longitude=Number(values.longitude),latitude=Number(values.latitude);
const level=Number(values.level),radius=Number(values.radius),subdivisions=Number(values.subdivisions);
if(!out||!revision||![longitude,latitude].every(Number.isFinite)||Math.abs(longitude)>180||Math.abs(latitude)>85||
  !Number.isInteger(radius)||radius<0||radius>8||!Number.isInteger(level)||level<15||level>21||
  ![16,32].includes(subdivisions)){
  throw new Error('Usage: node v2/scripts/prepare-terrain-tiles.mjs --out DIR --revision ID --longitude LON --latitude LAT [--level 19 --radius 2 --profile district --subdivisions 32]');
}

const parent=dirname(fileURLToPath(import.meta.url));
const dir=await mkdtemp(join(tmpdir(),'zerana-terrain-build-'));
try {
  const bundlePath=join(dir,'prepare.mjs');
  await build({
    stdin:{contents:`
      export { cellId, MercatorCellScheme } from '../src/geo/mercator-cell-scheme.ts';
      export { geodeticDegrees } from '../src/geo/geodetic.ts';
      export { buildTerrainCell } from '../src/generation/terrain/terrain-builder.ts';
      export { TerrainSampler } from '../src/generation/terrain/terrain-sampler.ts';
      export { syntheticElevation } from '../src/generation/terrain/synthetic-elevation.ts';
      export { TriangleIndex } from '../src/physics/geometry.ts';
      export { encodePreparedTile, preparedTilePath, PREPARED_TILE_MANIFEST } from '../demo/streaming/prepared-tile.mjs';
    `,resolveDir:parent},outfile:bundlePath,platform:'node',bundle:true,format:'esm',
  });
  const toolkit=await import(pathToFileURL(bundlePath));
  const scheme=new toolkit.MercatorCellScheme();
  const center=scheme.getCellAt(toolkit.geodeticDegrees(longitude,latitude,0),level);
  const source=toolkit.syntheticElevation(profile), sampler=new toolkit.TerrainSampler(source);
  const tiles=[];
  const n=2**level;
  let bytes=0;
  for(let y=Math.max(0,center.y-radius);y<=Math.min(n-1,center.y+radius);y++){
    for(let x=center.x-radius;x<=center.x+radius;x++){
      const id=toolkit.cellId(level,(x+n)%n,y);
      const job={id,source:'synthetic',profile,subdivisions,allowPreview:false};
      const path=toolkit.preparedTilePath(job,revision);
      const packet=toolkit.buildTerrainCell(id,sampler,subdivisions);
      const collider=new toolkit.TriangleIndex(packet.positions,packet.indices).snapshot();
      const encoded=gzipSync(await toolkit.encodePreparedTile(job,{packet,collider,texture:null,
        evidence:[],attributions:[],snapshotId:source.id}));
      const destination=resolve(out,path);
      await mkdir(dirname(destination),{recursive:true});
      await writeFile(destination,encoded);
      tiles.push(path.slice(revision.length+1));
      bytes+=encoded.byteLength;
    }
  }
  await writeFile(resolve(out,revision,'manifest.json'),
    JSON.stringify({schema:toolkit.PREPARED_TILE_MANIFEST,revision,tiles},null,2)+'\n');
  process.stdout.write(JSON.stringify({revision,tiles:tiles.length,bytes})+'\n');
} finally {
  await rm(dir,{recursive:true,force:true});
}
