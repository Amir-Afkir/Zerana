import { regionalMercator } from './contract.mjs';
import { normalizeBuildingProperties } from '../buildings/properties.mjs';
import { fetchSurveyAsset } from './survey-download.mjs';
import { loadStationSurvey, stationSurveyBounds } from './sites/orleans/station-survey.mjs';
import { orleansSiteEnabled } from './sites/orleans/options.mjs';
import { canFitRoofPlanes } from '../../src/generation/buildings/roof.ts';
import roofPacks from './roof-packs.mjs';

export const ROOF_SURVEY_CREDIT='<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD et BD TOPO</a>';
const semoyBounds=surveyBounds([1.943,47.937],[1.959,47.928]);
const loireBounds=surveyBounds([1.8915,47.9019],[1.9288,47.8918]);
const combleuxBounds=surveyBounds([1.98301,47.90439],[1.99376,47.89716]);
const [stationWest,stationSouth,stationEast,stationNorth]=stationSurveyBounds;
const surveys=[
  {bounds:semoyBounds,revision:'ign-semoy-roofs-v4',asset:new URL('./catalog/semoy-roofs.json',import.meta.url),packs:roofPacks['semoy-roofs']},
  {bounds:loireBounds,revision:'ign-orleans-loire-roofs-v1',asset:new URL('./catalog/loire-roofs.json',import.meta.url),packs:roofPacks['loire-roofs']},
  {bounds:combleuxBounds,revision:'ign-combleux-roofs-v2',asset:new URL('./catalog/combleux-roofs.json',import.meta.url),packs:roofPacks['combleux-roofs']},
  ...(orleansSiteEnabled ? [{bounds:surveyBounds([stationWest,stationNorth],[stationEast,stationSouth]),
    revision:'ign-osm-orleans-station-v3',station:true}] : []),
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

function agreement(rings,bounds,observation,allowLarger=false,allowOffset=false) {
  const [a,b,c,d]=observation.bounds, [w,n,e,s]=bounds;
  const width=Math.min(c,e)-Math.max(a,w), depth=Math.min(d,s)-Math.max(b,n);
  const overlap=width*depth;
  const minimum=allowOffset ? .50 : .60;
  if(width<=0||depth<=0||overlap < (allowLarger ? .78*(e-w)*(s-n) : minimum*((c-a)*(d-b)+(e-w)*(s-n)-overlap)))return 0;
  const left=allowLarger?w:Math.min(a,w), top=allowLarger?n:Math.min(b,n);
  const dx=((allowLarger?e:Math.max(c,e))-left)/7, dy=((allowLarger?s:Math.max(d,s))-top)/7;
  let shared=0, samples=0,mapped=0,surveyed=0;
  for(let i=0;i<7;i++)for(let j=0;j<7;j++){
    const point=[left+(i+.5)*dx,top+(j+.5)*dy];
    const one=inFootprint(point,rings), two=inFootprint(point,observation.rings);
    mapped+=Number(one);
    surveyed+=Number(two);
    shared+=Number(one&&two);
    samples+=Number(allowLarger?one:one||two);
  }
  if(allowOffset&&shared<.70*Math.max(mapped,surveyed))return 0;
  return samples>=12 ? shared/samples : 0;
}

function roofHeightGrid(value) {
  if(!Array.isArray(value)||value.length!==4)return;
  const [extent,columns,rows,samples]=value;
  if(!Array.isArray(extent)||extent.length!==4||!extent.every(Number.isInteger)||
    extent[0]>=extent[2]||extent[1]<=extent[3]||Math.max(Math.abs(extent[0]),Math.abs(extent[2]))>1.8e9||
    Math.max(Math.abs(extent[1]),Math.abs(extent[3]))>8.5e8||
    ![columns,rows].every(n=>Number.isInteger(n)&&n>=5&&n<=48)||
    typeof samples!=='string'||samples.length!==4*Math.ceil(columns*rows/3))return;
  try{
    const heights=Uint8Array.from(atob(samples),c=>c.charCodeAt(0));
    if(heights.length!==columns*rows)return;
    const west=regionalMercator([extent[0]/1e7,extent[1]/1e7]);
    const east=regionalMercator([extent[2]/1e7,extent[3]/1e7]);
    return {bounds:[...west,...east],columns,rows,heights};
  }catch{return;}
}

function compileObservation([id,outline,roofHint,eave,roofHeightMeters,bearing,levels,roofMaterial,wallStructure,constructionYear,totalHeight,lidarHeight,section,grid,singleDwelling]) {
  const rings=outline.map(ring=>ring.map(([lon,lat])=>regionalMercator([lon/1e6,lat/1e6])));
  const source=normalizeBuildingProperties({levels,roof_material:roofMaterial,facade_material:wallStructure});
  const roofSection=roofHint==='gable'&&Number.isFinite(bearing)&&Array.isArray(section)&&section.length===2&&
    section.every(Number.isFinite)&&section[0]>=.19&&section[0]<=.81&&section[1]>=0&&section[1]<1 ? section : undefined;
  return {id,rings,bounds:box(rings[0]),source,roofHint,eave,roofHeightMeters,bearing,constructionYear,totalHeight,
    lidarHeight:lidarHeight===1,roofSection,heights:lidarHeight===1?roofHeightGrid(grid):undefined,singleDwelling:singleDwelling===1};
}

export function compileRoofSurvey(rows) {
  return rows.map(compileObservation);
}

export function compileStationProfiles(rows) {
  const locations=(points,minimum)=>Array.isArray(points)&&points.length>=minimum&&points.length<=64&&
    points.every(point=>Array.isArray(point)&&point.length===2&&point.every(Number.isFinite));
  return rows.flatMap(({featureId,outline,hallOutline,entrances,eave,rise,bearing,profile,levels,agreement})=>{
    if (!/^\d{1,20}$/.test(featureId) || !Array.isArray(outline) || outline.length<4 || outline.length>64 ||
      ![eave,rise,bearing,agreement].every(Number.isFinite) || eave<2 || rise<.5 || rise>30 ||
      bearing<0 || bearing>=360 || agreement<.76 || !Number.isInteger(levels) || levels<1 || levels>8 ||
      !Array.isArray(profile) || profile.length<5 || profile.length>32 ||
      profile.some(value=>!Number.isFinite(value)||value<0||value>1) || Math.max(...profile)<.95) return [];
    const rings=[outline.map(regionalMercator)];
    const hall=locations(hallOutline,4)?hallOutline.map(regionalMercator):null;
    const stationEntrances=hall&&Array.isArray(entrances)&&entrances.flatMap(({id,point,width,forecourt,connected})=>
      typeof id==='string'&&/^[a-z0-9-]{1,28}$/.test(id)&&locations([point],1)&&
      Number.isFinite(width)&&width>=1.2&&width<=4&&typeof forecourt==='boolean'
        ? [{id,position:regionalMercator(point),width,forecourt,...(connected===true?{connected}:{})}] : []);
    return [{id:'station/'+featureId, featureId, rings, bounds:box(rings[0]), roofHint:'barrel',
      eave, roofHeightMeters:rise, bearing, roofProfile:profile, source:normalizeBuildingProperties({levels,roof_material:'metal'}),
      lidarHeight:true,hall,stationEntrances}];
  });
}

function uniqueMatches(buildings,observations) {
  const matches=new Map(), claims=new Map();
  for(const building of buildings){
    if(building.minHeightMeters!==undefined)continue;
    const rings=[building.outer,...building.holes], bounds=box(rings[0]);
    let best, first=0, second=0;
    for(const survey of observations){
      if(survey.featureId && (survey.featureId!==building.featureId || building.typology!=='station'))continue;
      const offset=survey.singleDwelling&&building.kind==='residential'&&
        [undefined,'unknown','house','terraced'].includes(building.typology)&&building.groundFloorUse!=='retail';
      const score=agreement(rings,bounds,survey,false,offset);
      if(score>first){second=first;first=score;best=survey;}
      else if(score>second)second=score;
    }
    if(!best||first<(best.singleDwelling ? .59 : .67)||second>=.45&&first-second<.15)continue;
    matches.set(building,best);
    claims.set(best.id,(claims.get(best.id)??0)+1);
  }
  for(const [building,match] of matches)if(claims.get(match.id)!==1)matches.delete(building);
  return matches;
}

export function applyRoofSurvey(tile,observations,revision) {
  if(!tile.buildings?.length||!observations.length)return tile;
  const roofs=new Map([
    ...uniqueMatches(tile.buildings,observations.filter(survey=>survey.roofHint&&!survey.roofProfile)),
    ...uniqueMatches(tile.buildings,observations.filter(survey=>survey.roofProfile)),
  ]);
  const shells=uniqueMatches(tile.buildings,observations.filter(survey=>
    survey.source.wallMaterial||survey.constructionYear||survey.totalHeight||survey.source.roofMaterial||survey.singleDwelling));
  const compound=observations.filter(survey=>survey.heights), grids=new Set();
  let facadeSurveyMatches=0, heightSurveyMatches=0, roofMaterialMatches=0, compoundRoofMatches=0, stationMatches=0;
  const buildings=tile.buildings.map(building=>{
    const roof=roofs.get(building), observation=roof??shells.get(building);
    let grid;
    if(!roof&&canFitRoofPlanes(building)&&compound.length){
      const rings=[building.outer,...building.holes], bounds=box(rings[0]);
      let first=.83, second=0;
      for(const row of compound){
        const score=agreement(rings,bounds,row,true);
        if(score>first){second=grid?first:second;first=score;grid=row.heights;}
        else second=Math.max(second,score);
      }
      if(first-second<.14)grid=undefined;
      if(grid){grids.add(grid);compoundRoofMatches++;}
    }
    if(!observation)return grid ? {...building,surveyedRoofHeights:grid} : building;
    const {source,constructionYear,totalHeight,lidarHeight}=observation;
    const fitted=roof&&(!building.roofHint||roof.roofProfile&&building.roofHint===roof.roofHint);
    const station=fitted&&roof.roofProfile;
    if(station)stationMatches++;
    // Streets heights can come from floor counts. A class-filtered roof
    // measurement can refine a generic shell while explicit roof dimensions win.
    const refineHeight=building.heightMeters===null || lidarHeight&&!building.roofHint&&!building.heightReference&&building.roofHeightMeters===undefined;
    const height=refineHeight ? totalHeight??(roof && roof.eave+roof.roofHeightMeters) : undefined;
    const roofMaterial=building.roofMaterial ? undefined : source.roofMaterial;
    const singleDwelling=observation.singleDwelling&&building.kind==='residential'&&
      [undefined,'unknown','house','terraced'].includes(building.typology)&&building.groundFloorUse!=='retail';
    const levels=building.levels??source.levels;
    if(source.wallMaterial||constructionYear||singleDwelling)facadeSurveyMatches++;
    if(!fitted&&height!==undefined)heightSurveyMatches++;
    if(roofMaterial)roofMaterialMatches++;
    return {...building,
      ...((roof||height!==undefined)&&building.regionCode===undefined?{regionCode:'FR-CVL'}:{}),
      ...(source.wallMaterial?{wallStructure:source.wallMaterial}:{}),
      ...(constructionYear?{constructionYear}:{}),
      ...(roofMaterial?{roofMaterial}:{}),
      ...(singleDwelling?{use:building.use===undefined||building.use==='unknown'?'residential':building.use,
        typology:building.typology===undefined||building.typology==='unknown'?'house':building.typology,levels}:{}),
      ...(grid?{surveyedRoofHeights:grid}:{}),
      ...(fitted?{
        heightMeters:roof.eave,heightReference:'eave',roofHint:roof.roofHint,roofHeightMeters:roof.roofHeightMeters,
        roofSurveyed:true,roofDirectionDegrees:roof.bearing??undefined,levels:building.levels??source.levels,
        ...(roof.roofSection?{roofSection:roof.roofSection}:{}),
        ...(station?{roofProfile:roof.roofProfile, wallMaterial:'glass', levels:source.levels,
          ...(roof.stationEntrances?.length ? {outer:roof.hall,stationEntrances:roof.stationEntrances}:{}),
        }:{}),
      }:height!==undefined?{heightMeters:height,heightReference:'total',levels:building.levels??source.levels}:{}),
    };
  });
  const roofSurveyRevision=roofs.size||facadeSurveyMatches||heightSurveyMatches||roofMaterialMatches||compoundRoofMatches ? revision : undefined;
  const roofBytes=[...grids].reduce((bytes,grid)=>bytes+128+grid.heights.byteLength,compoundRoofMatches*16)+stationMatches*320+
    [...roofs.values()].reduce((sum,roof)=>sum+(roof.stationEntrances?.length?96*roof.stationEntrances.length+48*roof.hall.length:0),0);
  return {...tile,buildings,buildingBytes:(tile.buildingBytes??0)+roofBytes,
    ...(Number.isFinite(tile.decodedBytes)?{decodedBytes:tile.decodedBytes+roofBytes}:{}),roofSurveyMatches:roofs.size,
    facadeSurveyMatches,heightSurveyMatches,roofMaterialMatches,compoundRoofMatches,stationMatches,roofSurveyRevision};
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

function loadSurveyIndex(survey) {
  if(!loads.has(survey.revision)){
    const request=survey.station
      ? loadStationSurvey().then(document=>document ? indexRoofSurvey(compileStationProfiles(document.stations)) : null)
      : fetchSurveyAsset(survey.asset,document=>indexRoofSurvey(compileRoofSurvey(Array.isArray(document)?document:document.observations)));
    loads.set(survey.revision,request);
  }
  return loads.get(survey.revision);
}

async function loadObservations(survey,{z,x,y},bounds) {
  const cellKey=`${x}/${y}`;
  if(z===16&&survey.packs){
    const group=survey.packs.all?'all':`${Math.floor(x/2)}/${Math.floor(y/2)}`;
    const asset=survey.packs[group];
    if(!asset)return [];
    const cacheKey=`${survey.revision}/${group}`;
    if(!loads.has(cacheKey)){
      loads.set(cacheKey,fetchSurveyAsset(asset,({rows,cells})=>{
        if(!Array.isArray(rows)||!cells)throw new Error('INVALID_ROOF_PACK');
        const parsed=[];
        return key=>(cells[key]??[]).map(index=>parsed[index]??=compileObservation(rows[index]));
      }));
    }
    const read=await loads.get(cacheKey);
    if(read)return read(cellKey);
  }
  const index=await loadSurveyIndex(survey);
  return !index ? [] : z===16 ? index.cells.get(cellKey)??[]
    : index.observations.filter(row=>overlaps(bounds,row.bounds));
}

export function loadRoofSurvey(tile) {
  const bounds=tileBounds(tile), selected=surveys.filter(entry=>overlaps(bounds,entry.bounds));
  if(!selected.length)return null;
  return Promise.all(selected.map(survey=>loadObservations(survey,tile,bounds))).then(results=>({
    revision:selected.map(survey=>survey.revision).join('+'),
    observations:results.flat(),
  }));
}
