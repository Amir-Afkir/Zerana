import { regionalMercator } from '../regional/contract.mjs';
import { compileElevationSurvey, elevationSurveyTiles } from './elevation-survey.mjs';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { value } from '../../src/generation/roads/exact.ts';

function surveySite(key,asset,[west,south,east,north],featherMeters,refinements,wallThicknessMeters){
  const tiles=elevationSurveyTiles([...regionalMercator([west,north]),...regionalMercator([east,south])]);
  return {key,asset,tiles,featherMeters,wallThicknessMeters,refinedReliefTiles:new Set(refinements),loading:null};
}
const sites=[
  surveySite('loire-lidar',new URL('../regional/catalog/loire-elevation.json',import.meta.url),
    [1.89766640625,47.89219512056,1.91674921875,47.89893527997],38,['15/16557/11404','15/16557/11405'],.55),
  surveySite('combleux-lidar',new URL('../regional/catalog/combleux-elevation.json',import.meta.url),
    [1.98235,47.89680,1.99180,47.90240],28,['15/16564/11404','15/16565/11404'],.42),
];
const touches=(site,evidence)=>evidence.some(row=>row.layer==='elevation'&&site.tiles.has(row.tile));

export const LOIRE_ELEVATION_CREDIT='<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD</a>';
export const LOIRE_QUAYS_CREDIT='<a href="https://geoservices.ign.fr/bdtopo">© IGN · BD TOPO</a>';
export const loireReliefTouches=evidence=>sites.some(site=>touches(site,evidence));

export function loireQuaysInCell(source,{level,x,y}){
  const scale=2**level,margin=2/27_000_000;
  return (source?.quayWalls??[]).filter(({stations})=>!(stations.every(({u})=>u<x/scale-margin)||
    stations.every(({u})=>u>(x+1)/scale+margin)||stations.every(({v})=>v<y/scale-margin)||
    stations.every(({v})=>v>(y+1)/scale+margin)));
}

function compileLoireSurvey(document,site){
  const elevation=compileElevationSurvey(document,site);
  const quays=(document.quayWalls??[]).slice(0,32).map(([id,rows])=>({
    key:`loire-quay/${id}`,thicknessMeters:site.wallThicknessMeters,material:'stone',stations:rows.map(([longitude,latitude,foot,crest])=>{
      const [u,v]=regionalMercator([longitude,latitude]);
      return {u,v,bottomMeters:foot-.65,topMeters:crest+.12,guardHeightMeters:0};
    }),
  }));
  const bridges=(document.bridges??[]).map(({id,stations,...bridge})=>({
    ...bridge,key:`loire-bridge/${id}`,stations:stations.map(([longitude,latitude,heightMeters,distanceMeters])=>{
      const [u,v]=regionalMercator([longitude,latitude]);
      return {u,v,heightMeters,distanceMeters};
    }),
  }));
  return {elevation,quays,bridges};
}

function loadSurvey(site){
  site.loading??=(async()=>{
    for(let attempt=0;attempt<2;attempt++)try{
      const response=await fetch(site.asset,{signal:AbortSignal.timeout(4200)});
      if(response.ok)return compileLoireSurvey(await response.json(),site);
      if(response.status<500&&response.status!==429)break;
    }catch{/* Retry a failed download before selecting the fallback for this worker. */}
    return null;
  })();
  return site.loading;
}

export function preloadLoireElevation(context){
  const tiles=context.map(({z,x,y})=>{
    const scale=2**(z-15);
    return `15/${Math.floor(x/scale)}/${Math.floor(y/scale)}`;
  });
  for(const site of sites)if(tiles.some(tile=>site.tiles.has(tile)))void loadSurvey(site);
}

export async function applyLoireElevation(source,evidence){
  if(source.verticalReference!=='UNRESOLVED_DATUM_PREVIEW')return source;
  const site=sites.find(candidate=>touches(candidate,evidence));
  if(!site)return source;
  const survey=await loadSurvey(site);
  const measured=survey?.elevation.apply(source,evidence)??source;
  if(measured===source)return source;
  const offset=measured.surveyDatumOffsetMeters;
  const quayWalls=survey.quays.map(wall=>({...wall,stations:wall.stations.map(station=>({...station,
    bottomMeters:station.bottomMeters+offset,topMeters:station.topMeters+offset,
  }))}));
  const surveyedBridges=survey.bridges.map(bridge=>({...bridge,stations:bridge.stations.map(station=>({...station,
    heightMeters:station.heightMeters+offset,
  }))}));
  return {...measured,refinedReliefTiles:site.refinedReliefTiles,quayWalls,surveyedBridges};
}

/** Use the surveyed deck on its mapped crossing, with the same road mesh and
 * collider as procedural bridges. A missing or ambiguous road match stays deferred. */
export function applyLoireBridgeSurvey(source,graph){
  const profiles=[], replaced=new Set();
  for(const bridge of source?.surveyedBridges??[]){
    const first=bridge.stations[0],last=bridge.stations.at(-1);
    const [mx,my]=metricAt([first.u,first.v]);
    const near=(p,end)=>Math.hypot((value(p.u)-end.u)*mx,(value(p.v)-end.v)*my)<8;
    const matches=graph.edges.filter(({attributes,a,b})=>attributes.structure==='bridge'&&
      (near(a,first)&&near(b,last)||near(b,first)&&near(a,last)));
    if(matches.length!==1)continue;
    const edge=matches[0];
    replaced.add(edge.key);
    profiles.push({...bridge,attributes:edge.attributes,roadwayWidthMeters:bridge.widthMeters,
      structuralStyle:'beam',supports:[]});
  }
  return {graph:replaced.size?{...graph,edges:graph.edges.filter(edge=>!replaced.has(edge.key))}:graph,profiles};
}
