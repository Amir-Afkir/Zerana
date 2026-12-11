import { regionalMercator } from '../regional/contract.mjs';
import { compileElevationSurvey, elevationSurveyTiles } from './elevation-survey.mjs';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { value } from '../../src/generation/roads/exact.ts';
import { fetchSurveyAsset } from '../regional/survey-download.mjs';
import { georgeVDeck, georgeVRoadEnds } from '../regional/sites/orleans/george-v.mjs';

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

export function withQuayWaterlines(source,hydrology){
  if(!source.quayWalls?.length)return source;
  const quayWalls=source.quayWalls.map(wall=>({...wall,stations:wall.stations.map((station,i,stations)=>{
    const {u,v,bottomMeters,topMeters}=station;
    const previous=stations[Math.max(0,i-1)],next=stations[Math.min(i+1,stations.length-1)];
    const [mx,my]=metricAt([u,v]);
    const east=(next.u-previous.u)*mx,south=(next.v-previous.v)*my;
    const length=Math.hypot(east,south);
    if(length<.01)return station;
    const reach=wall.thicknessMeters*.5+.65;
    const du=-south/length*reach/mx,dv=east/length*reach/my;
    const waterAt=(x,y)=>{
      try{
        const {waterHeightMeters:height,distanceToShoreMeters:distance,kind}=hydrology.sampleUV(x,y,bottomMeters);
        if(kind!=='LINEAR_WATERWAY'&&height!==null&&height>=bottomMeters-.24&&height<=topMeters+.15&&
          distance!==null&&distance>=-1.10&&distance<=2.4)return {height,distance};
      }catch(error){
        if(!['HYDRO_CONTEXT_INCOMPLETE','HYDRO_CLEARANCE_LIMIT','HYDRO_SAMPLE_BUDGET'].includes(error.message))throw error;
      }
      return null;
    };
    const left=waterAt(u-du,v-dv),right=waterAt(u+du,v+dv);
    // At a lock divider both sides may genuinely be wet. On a bank the
    // closer side owns the stain, including when both probes are just dry.
    const both=left?.distance>=0&&right?.distance>=0;
    if(left&&(both||!right||left.distance>right.distance+.12))return {...station,leftWaterlineMeters:left.height,
      ...(both?{rightWaterlineMeters:right.height}:{})};
    if(right&&(!left||right.distance>left.distance+.12))return {...station,rightWaterlineMeters:right.height};
    return station;
  })}));
  return {...source,quayWalls};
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
  site.loading??=fetchSurveyAsset(site.asset,document=>compileLoireSurvey(document,site));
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
  const bridges=site.key==='loire-lidar' ? [...survey.bridges,georgeVDeck] : survey.bridges;
  const surveyedBridges=bridges.map(bridge=>({...bridge,stations:bridge.stations.map(station=>({...station,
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
    const shared=bridge.key===georgeVDeck.key;
    const [start,end]=shared?georgeVRoadEnds.map(([u,v])=>({u,v})):[first,last];
    const matches=graph.edges.filter(({attributes,a,b})=>attributes.structure==='bridge'&&
      (!shared||attributes.category==='TERTIARY')&&
      (near(a,start)&&near(b,end)||near(b,start)&&near(a,end)));
    if(matches.length!==1)continue;
    const edge=matches[0];
    replaced.add(edge.key);
    if(shared){
      const dx=(last.u-first.u)*mx,dy=(last.v-first.v)*my,length=Math.hypot(dx,dy);
      const onDeck=point=>{
        const x=(value(point.u)-first.u)*mx,y=(value(point.v)-first.v)*my;
        const station=(x*dx+y*dy)/length;
        return station>=0&&station<=length&&Math.abs((dx*y-dy*x)/length)<=bridge.widthMeters/2;
      };
      for(const path of graph.edges)if(path.attributes.structure==='bridge'&&path.attributes.layer===edge.attributes.layer&&
        onDeck(path.a)&&onDeck(path.b))replaced.add(path.key);
    }
    profiles.push({...bridge,attributes:edge.attributes,roadwayWidthMeters:bridge.roadwayWidthMeters??bridge.widthMeters,
      structuralStyle:bridge.structuralStyle??'beam',supports:[]});
  }
  return {graph:replaced.size?{...graph,edges:graph.edges.filter(edge=>!replaced.has(edge.key))}:graph,profiles};
}
