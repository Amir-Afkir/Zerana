import { regionalMercator } from '../../contract.mjs';

export const ROYALE_AVIGNON_REVISION = 'royale-avignon-street-v1';
export const ROYALE_AVIGNON_CREDIT = '<a href="https://geoservices.ign.fr/bdortho">© IGN · BD ORTHO</a>';

// Continuous public paving at Rue Royale, Rue d’Avignon and Rue du Chariot.
// Boundaries follow the orthophoto. The road and rail axes remain cartographic.
const royale = [
  [1.904023,47.89912],[1.903963,47.89965],[1.903935,47.899832],[1.903920,47.90002],[1.903900,47.90024],
  [1.904152,47.90024],[1.904171,47.90002],[1.904191,47.899812],[1.904213,47.89955],[1.904236,47.89912],
];
const avignon = [[1.90319,47.899945],[1.903704,47.899929],[1.903963,47.899904],
  [1.903971,47.899801],[1.903706,47.899798],[1.90319,47.899834]];
const chariot = [[1.904152,47.899868],[1.904441,47.899824],[1.904829,47.899779],
  [1.904829,47.899691],[1.904437,47.899717],[1.904152,47.899757]];
const paving = [royale,avignon,chariot].map(outline => ({cover:'PAVERS',rings:[outline.map(regionalMercator)]}));

// The tram and cycleway share a level platform. Keep inferred curbs outside it.
const levelRoadAreas = [[
  [1.903921,47.90024],[1.904074,47.90024],[1.904116,47.89982],[1.904168,47.89912],
  [1.904052,47.89912],[1.903987,47.89982],
].map(regionalMercator)];

// Shared axes derived from OSM kerbs and crossing ways 625903848/849/851,
// 1550945816/5817/5821/5822 and 737849184. The mesh clips paint to carriageways.
const crossings = [
  ['royale-sud',[1.9039829,47.8998906],[1.9041302,47.8998963]],
  ['royale-nord',[1.9039491,47.9001934],[1.9041047,47.9001953]],
  ['avignon',[1.9039458,47.8998328],[1.9039443,47.8998598]],
  ['chariot',[1.9041826,47.8997862],[1.9041786,47.8998407]],
].map(([key,a,b]) => ({key:`${ROYALE_AVIGNON_REVISION}/${key}`,a:regionalMercator(a),b:regionalMercator(b)}));

const bounds = paving.map(({rings:[points]}) => {
  const u = points.map(([x]) => x), v = points.map(([,y]) => y);
  return [Math.min(...u),Math.min(...v),Math.max(...u),Math.max(...v)];
});

export function royaleAvignonStreet({level,x,y}) {
  const n = 2 ** level;
  const coverAreas = paving.filter((_,i) => {
    const [west,north,east,south] = bounds[i];
    return west < (x+1)/n && east > x/n && north < (y+1)/n && south > y/n;
  });
  return coverAreas.length ? {coverAreas,crossings,levelRoadAreas} : undefined;
}
