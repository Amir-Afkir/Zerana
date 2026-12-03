import { regionalMercator } from '../regional/contract.mjs';
import { compileElevationSurvey, elevationSurveyTiles } from './elevation-survey.mjs';

const [west,north]=regionalMercator([1.89766640625,47.89893527997]);
const [east,south]=regionalMercator([1.91674921875,47.89219512056]);
const tiles=elevationSurveyTiles([west,north,east,south]);
const refinedReliefTiles=new Set(['15/16557/11404','15/16557/11405']);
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
  const measured=elevation?.apply(source,evidence)??source;
  return measured===source ? source : {...measured,refinedReliefTiles};
}
