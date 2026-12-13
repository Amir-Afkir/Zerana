import {buildSync} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
for(const name of ['roads','real-engineering','environment','water','hydro','buildings','roof-details','regional','address','stream-session','prepared-tile','raster','landmarks','scenery-preview','scenery-renderer','street-models','street-furniture','sky','district-field','night-hunt']) {
const input=fileURLToPath(new URL(`../tests/adapters/${name}.test.mjs`,import.meta.url));
const output=fileURLToPath(new URL(`../build/${name}-adapters.test.mjs`,import.meta.url));
buildSync({entryPoints:[input],outfile:output,bundle:true,platform:'node',format:'esm',packages:'external',loader:{'.css':'empty'}});
execFileSync(process.execPath,['--test',output],{stdio:'inherit'});

}
