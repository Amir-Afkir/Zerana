import { regionalMercator } from '../regional/contract.mjs';
import { compileElevationSurvey, elevationSurveyTiles } from './elevation-survey.mjs';

const [west,north]=regionalMercator([1.89766640625,47.89893527997]);
const [east,south]=regionalMercator([1.91674921875,47.89219512056]);
const tiles=elevationSurveyTiles([west,north,east,south]);
const refinedReliefTiles=new Set(['15/16557/11404','15/16557/11405']);
const asset=new URL('../regional/catalog/loire-elevation.json',import.meta.url);
let loading;

export const LOIRE_ELEVATION_CREDIT='<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD</a>';
export const LOIRE_QUAYS_CREDIT='<a href="https://geoservices.ign.fr/bdtopo">© IGN · BD TOPO</a>';
export const loireReliefTouches=evidence=>evidence.some(row=>row.layer==='elevation'&&tiles.has(row.tile));

export function loireQuaysInCell(source,{level,x,y}){
  const scale=2**level,margin=2/27_000_000;
  return (source?.quayWalls??[]).filter(({stations})=>!(stations.every(({u})=>u<x/scale-margin)||
    stations.every(({u})=>u>(x+1)/scale+margin)||stations.every(({v})=>v<y/scale-margin)||
    stations.every(({v})=>v>(y+1)/scale+margin)));
}

function compileLoireSurvey(document){
  const elevation=compileElevationSurvey(document,{key:'loire-lidar',featherMeters:38});
  const quays=(document.quayWalls??[]).slice(0,32).map(([id,rows])=>({
    key:`loire-quay/${id}`,thicknessMeters:.55,material:'stone',stations:rows.map(([longitude,latitude,foot,crest])=>{
      const [u,v]=regionalMercator([longitude,latitude]);
      return {u,v,bottomMeters:foot-.65,topMeters:crest+.12,guardHeightMeters:0};
    }),
  }));
  return {elevation,quays};
}

export async function applyLoireElevation(source,evidence){
  if(!loireReliefTouches(evidence)||source.verticalReference!=='UNRESOLVED_DATUM_PREVIEW')return source;
  loading??=fetch(asset,{signal:AbortSignal.timeout(2400)})
    .then(async response=>response.ok?compileLoireSurvey(await response.json()):null)
    .catch(()=>null);
  const survey=await loading;
  const measured=survey?.elevation.apply(source,evidence)??source;
  if(measured===source)return source;
  const offset=measured.surveyDatumOffsetMeters;
  const quayWalls=survey.quays.map(wall=>({...wall,stations:wall.stations.map(station=>({...station,
    bottomMeters:station.bottomMeters+offset,topMeters:station.topMeters+offset,
  }))}));
  return {...measured,refinedReliefTiles,quayWalls};
}
