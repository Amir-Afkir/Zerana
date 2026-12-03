import { regionalMercator } from '../regional/contract.mjs';
import { compileElevationSurvey, elevationSurveyTiles } from './elevation-survey.mjs';

const [west,north]=regionalMercator([1.9002,47.89865]);
const [east,south]=regionalMercator([1.914,47.8938]);
const tiles=elevationSurveyTiles([west,north,east,south]);
const asset=new URL('../regional/catalog/loire-elevation.json',import.meta.url);
let loading;

export const LOIRE_ELEVATION_CREDIT='<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD</a>';
export const loireReliefTouches=evidence=>evidence.some(row=>row.layer==='elevation'&&tiles.has(row.tile));

export async function applyLoireElevation(source,evidence){
  if(!loireReliefTouches(evidence)||source.verticalReference!=='UNRESOLVED_DATUM_PREVIEW')return source;
  loading??=fetch(asset,{signal:AbortSignal.timeout(2400)})
    .then(async response=>response.ok?compileElevationSurvey(await response.json(),{
      key:'loire-lidar',featherMeters:38,
    }):null)
    .catch(()=>null);
  const elevation=await loading;
  return elevation?.apply(source,evidence)??source;
}
