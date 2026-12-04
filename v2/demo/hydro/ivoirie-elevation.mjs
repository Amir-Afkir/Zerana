import { compileElevationSurvey } from './elevation-survey.mjs';
import { fetchSurveyAsset } from '../regional/survey-download.mjs';

const TILE='15/16565/11403';
const ASSET=new URL('../regional/catalog/ivoirie-elevation.json',import.meta.url);
let loading;

export const IVOIRIE_ELEVATION_CREDIT='<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD</a>';
export const ivoirieReliefTouches=evidence=>evidence.some(row=>row.layer==='elevation'&&row.tile===TILE);

function loadSurvey(){
  return loading??=fetchSurveyAsset(ASSET,survey=>compileElevationSurvey(survey,{key:'ivoirie-lidar',featherMeters:24}));
}

export function preloadIvoirieElevation(context){
  if(context.some(({z,x,y})=>{
    const scale=2**(z-15);
    return `15/${Math.floor(x/scale)}/${Math.floor(y/scale)}`===TILE;
  }))void loadSurvey();
}

export async function applyIvoirieElevation(source,evidence){
  if(source.verticalReference!=='UNRESOLVED_DATUM_PREVIEW'||!source.heightBounds||!ivoirieReliefTouches(evidence))return source;
  return (await loadSurvey())?.apply(source,evidence)??source;
}
