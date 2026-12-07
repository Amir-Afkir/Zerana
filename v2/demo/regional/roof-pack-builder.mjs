import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { regionalMercator } from './contract.mjs';

const catalogues = ['semoy-roofs', 'loire-roofs', 'combleux-roofs'];
const packModule = fileURLToPath(new URL('./roof-packs.mjs', import.meta.url));

/** Index Streets source tiles in the original observation order. */
export function packRoofRows(rows, single = false) {
  const groups = new Map(), scale = 2 ** 16;
  for (const row of rows) {
    let west = Infinity, north = Infinity, east = -Infinity, south = -Infinity;
    for (const [lon,lat] of row[1][0]) {
      const [x,y] = regionalMercator([lon / 1e6,lat / 1e6]);
      west = Math.min(west,x); north = Math.min(north,y);
      east = Math.max(east,x); south = Math.max(south,y);
    }
    const assigned = new Map();
    for (let y = Math.floor(north * scale); y <= Math.floor(south * scale); y++) {
      for (let x = Math.floor(west * scale); x <= Math.floor(east * scale); x++) {
        const key = single ? 'all' : `${Math.floor(x/2)}/${Math.floor(y/2)}`;
        if (!groups.has(key)) groups.set(key,{rows:[],cells:{}});
        const pack = groups.get(key);
        if (!assigned.has(key)) assigned.set(key,pack.rows.push(row)-1);
        (pack.cells[`${x}/${y}`] ??= []).push(assigned.get(key));
      }
    }
  }
  return groups;
}

export function regionalRoofPacks() {
  return {
    name: 'regional-roof-packs',
    apply: 'build',
    async transform(_code, id) {
      if (id !== packModule) return;
      const entries = [];
      for (const catalogue of catalogues) {
        const file = new URL(`./catalog/${catalogue}.json`, import.meta.url);
        this.addWatchFile(fileURLToPath(file));
        const source = await readFile(file,'utf8');
        const document = JSON.parse(source);
        // Small catalogues travel together to avoid a second request or duplicated rows.
        const groups = packRoofRows(Array.isArray(document) ? document : document.observations,Buffer.byteLength(source)<=200000);
        const urls = [];
        for (const [key,pack] of groups) {
          const asset = this.emitFile({ type:'asset', name:`${catalogue}-${key.replace('/','-')}.json`,
            source:JSON.stringify(pack) });
          urls.push(`${JSON.stringify(key)}:import.meta.ROLLUP_FILE_URL_${asset}`);
        }
        entries.push(`${JSON.stringify(catalogue)}:{${urls.join(',')}}`);
      }
      return {code:`export default {${entries.join(',')}};`,map:null};
    },
  };
}
