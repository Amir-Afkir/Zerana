import { regionalMercator } from './contract.mjs';
import { normalizeBuildingProperties } from '../buildings/properties.mjs';
import { fetchSurveyAsset } from './survey-download.mjs';

export const ROOF_SURVEY_CREDIT='<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD et BD TOPO</a>';
const semoyBounds=surveyBounds([1.943,47.937],[1.959,47.928]);
const loireBounds=surveyBounds([1.8915,47.9019],[1.9288,47.8918]);
const combleuxBounds=surveyBounds([1.98301,47.90439],[1.99376,47.89716]);
const surveys=[
  {bounds:semoyBounds,revision:'ign-semoy-roofs-v1',asset:new URL('./catalog/semoy-roofs.json',import.meta.url)},
  {bounds:loireBounds,revision:'ign-orleans-loire-roofs-v1',asset:new URL('./catalog/loire-roofs.json',import.meta.url)},
  {bounds:combleuxBounds,revision:'ign-combleux-roofs-v1',asset:new URL('./catalog/combleux-roofs.json',import.meta.url)},
];
const loads=new Map();

function surveyBounds(northwest,southeast) {
  return [...regionalMercator(northwest),...regionalMercator(southeast)];
}

function tileBounds({z,x,y}) {
  const scale=2**z;
  return [x/scale,y/scale,(x+1)/scale,(y+1)/scale];
}

function overlaps([w,n,e,s],[west,north,east,south]) {
  return w<=east&&e>=west&&n<=south&&s>=north;
}

export function coversSemoySurvey(tile) {
  return overlaps(tileBounds(tile),semoyBounds);
}

function box(ring) {
  return ring.reduce(([w,n,e,s],[x,y])=>[Math.min(w,x),Math.min(n,y),Math.max(e,x),Math.max(s,y)],
    [Infinity,Infinity,-Infinity,-Infinity]);
}

function contains([x,y],ring) {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const [a,b]=ring[i], [c,d]=ring[j];
    if((b>y)!==(d>y) && x<(c-a)*(y-b)/(d-b)+a)inside=!inside;
  }
  return inside;
}

function inFootprint(point,rings) {
  if(!contains(point,rings[0]))return false;
  for(let i=1;i<rings.length;i++)if(contains(point,rings[i]))return false;
  return true;
}

function agreement(rings,bounds,observation) {
  const [a,b,c,d]=observation.bounds, [w,n,e,s]=bounds;
  const width=Math.min(c,e)-Math.max(a,w), depth=Math.min(d,s)-Math.max(b,n);
  const overlap=width*depth;
  if(width<=0||depth<=0||overlap < .60*((c-a)*(d-b)+(e-w)*(s-n)-overlap))return 0;
  const left=Math.min(a,w), top=Math.min(b,n);
  const dx=(Math.max(c,e)-left)/7, dy=(Math.max(d,s)-top)/7;
  let shared=0, union=0;
  for(let i=0;i<7;i++)for(let j=0;j<7;j++){
    const point=[left+(i+.5)*dx,top+(j+.5)*dy];
    const one=inFootprint(point,rings), two=inFootprint(point,observation.rings);
    shared+=Number(one&&two);
    union+=Number(one||two);
  }
  return union>=12 ? shared/union : 0;
}

export function compileRoofSurvey(rows) {
  return rows.map(([id,outline,roofHint,eave,roofHeightMeters,bearing,levels,roofMaterial,wallStructure,constructionYear,totalHeight,lidarHeight,section])=>{
    const rings=outline.map(ring=>ring.map(([lon,lat])=>regionalMercator([lon/1e6,lat/1e6])));
    const source=normalizeBuildingProperties({levels,roof_material:roofMaterial,facade_material:wallStructure});
    const roofSection=roofHint==='gable'&&Number.isFinite(bearing)&&Array.isArray(section)&&section.length===2&&
      section.every(Number.isFinite)&&section[0]>=.19&&section[0]<=.81&&section[1]>=0&&section[1]<1 ? section : undefined;
    return {id,rings,bounds:box(rings[0]),source,roofHint,eave,roofHeightMeters,bearing,constructionYear,totalHeight,lidarHeight:lidarHeight===1,roofSection};
  });
}

function uniqueMatches(buildings,observations) {
  const matches=new Map(), claims=new Map();
  for(const building of buildings){
    if(building.minHeightMeters!==undefined)continue;
    const rings=[building.outer,...building.holes], bounds=box(rings[0]);
    let best, first=0, second=0;
    for(const survey of observations){
      const score=agreement(rings,bounds,survey);
      if(score>first){second=first;first=score;best=survey;}
      else if(score>second)second=score;
    }
    if(!best||first<.67||second>=.55&&first-second<.15)continue;
    matches.set(building,best);
    claims.set(best.id,(claims.get(best.id)??0)+1);
  }
  for(const [building,match] of matches)if(claims.get(match.id)!==1)matches.delete(building);
  return matches;
}

export function applyRoofSurvey(tile,observations,revision) {
  if(!tile.buildings?.length||!observations.length)return tile;
  const roofs=uniqueMatches(tile.buildings,observations.filter(survey=>survey.roofHint));
  const shells=uniqueMatches(tile.buildings,observations.filter(survey=>
    survey.source.wallMaterial||survey.constructionYear||survey.totalHeight||survey.source.roofMaterial));
  let facadeSurveyMatches=0, heightSurveyMatches=0, roofMaterialMatches=0;
  const buildings=tile.buildings.map(building=>{
    const roof=roofs.get(building), observation=roof??shells.get(building);
    if(!observation)return building;
    const {source,constructionYear,totalHeight,lidarHeight}=observation;
    const fitted=roof&&!building.roofHint;
    // Streets heights can come from floor counts. A class-filtered roof
    // measurement can refine a generic shell while explicit roof dimensions win.
    const refineHeight=building.heightMeters===null || lidarHeight&&!building.roofHint&&!building.heightReference&&building.roofHeightMeters===undefined;
    const height=refineHeight ? totalHeight??(roof && roof.eave+roof.roofHeightMeters) : undefined;
    const roofMaterial=building.roofMaterial ? undefined : source.roofMaterial;
    if(source.wallMaterial||constructionYear)facadeSurveyMatches++;
    if(!fitted&&height!==undefined)heightSurveyMatches++;
    if(roofMaterial)roofMaterialMatches++;
    return {...building,
      ...((roof||height!==undefined)&&building.regionCode===undefined?{regionCode:'FR-CVL'}:{}),
      ...(source.wallMaterial?{wallStructure:source.wallMaterial}:{}),
      ...(constructionYear?{constructionYear}:{}),
      ...(roofMaterial?{roofMaterial}:{}),
      ...(fitted?{
        heightMeters:roof.eave,heightReference:'eave',roofHint:roof.roofHint,roofHeightMeters:roof.roofHeightMeters,
        roofSurveyed:true,roofDirectionDegrees:roof.bearing??undefined,levels:building.levels??source.levels,
        ...(roof.roofSection?{roofSection:roof.roofSection}:{}),
      }:height!==undefined?{heightMeters:height,heightReference:'total',levels:building.levels??source.levels}:{}),
    };
  });
  const roofSurveyRevision=roofs.size||facadeSurveyMatches||heightSurveyMatches||roofMaterialMatches ? revision : undefined;
  return {...tile,buildings,roofSurveyMatches:roofs.size,facadeSurveyMatches,heightSurveyMatches,roofMaterialMatches,roofSurveyRevision};
}

function indexRoofSurvey(observations) {
  const cells=new Map(),scale=2**16;
  for(const survey of observations){
    const [west,north,east,south]=survey.bounds;
    for(let y=Math.floor(north*scale);y<=Math.floor(south*scale);y++){
      for(let x=Math.floor(west*scale);x<=Math.floor(east*scale);x++){
        const key=`${x}/${y}`;
        if(!cells.has(key))cells.set(key,[]);
        cells.get(key).push(survey);
      }
    }
  }
  return {cells,observations};
}

export function loadRoofSurvey(tile) {
  const bounds=tileBounds(tile), survey=surveys.find(entry=>overlaps(bounds,entry.bounds));
  if(!survey)return null;
  if(!loads.has(survey.revision)){
    const request=fetchSurveyAsset(survey.asset,document=>indexRoofSurvey(
      compileRoofSurvey(Array.isArray(document)?document:document.observations)));
    loads.set(survey.revision,request);
  }
  return loads.get(survey.revision).then(index=>({
    revision:survey.revision,
    observations:!index ? [] : tile.z===16 ? index.cells.get(`${tile.x}/${tile.y}`)??[] : index.observations.filter(row=>overlaps(bounds,row.bounds)),
  }));
}
