import survey from '../regional/catalog/bionne-streams.json';
import { regionalMercator } from '../regional/contract.mjs';
import { clip, fraction, same, value } from '../../src/generation/roads/exact.ts';
import { area2, bounds, clean, overlaps } from '../../src/generation/water/geometry.ts';
import { HYDRO_POLICY, metricFactors, smoothQuintic } from '../../src/generation/hydro/conditioned-elevation.ts';
import { normalizeMapboxEnvironment } from '../../src/providers/vectors/mapbox-environment.ts';

const LEVEL=16;
const PRECISION=2**47;
const point=coordinate=>{
  const [u,v]=regionalMercator(coordinate);
  return {u:fraction(Math.round(u*PRECISION),PRECISION),v:fraction(Math.round(v*PRECISION),PRECISION)};
};
// The open Ivoirie contour follows the LiDAR thalweg and adjacent rises.
// Its downstream end stops before the uncertain crossing near the road.
const bank=clean(survey.outline.map(point));
if(area2(bank).n<0n)bank.reverse();
const channel={key:'ign/ivoirie/channel',geometry:'polygon',openWater:true,
  attributes:normalizeMapboxEnvironment('water',{}),paths:[bank],polygons:[[bank]],bounds:bounds(bank)};
const stream=normalizeMapboxEnvironment('waterway',{class:'stream'});
const axes=survey.axes.map(([id,reach,strength,path])=>{
  const points=path.map(point);
  return {key:`ign/bionne/${id}`,geometry:'line',attributes:stream,paths:[points],polygons:[],
    bounds:bounds(points),surveyedCurrent:[reach,strength,true]};
});
const [intermittentId,intermittentPath]=survey.intermittent;
const intermittent=intermittentPath.map(point);
const surveyFeatures=[...axes,channel,{key:`ign/bionne/${intermittentId}`,geometry:'line',
  attributes:normalizeMapboxEnvironment('waterway',{class:'stream_intermittent'}),
  paths:[intermittent],polygons:[],bounds:bounds(intermittent)}];
const [west,south,east,north]=survey.nativeStreamBounds;
const replacedStreams=bounds([point([west,north]),point([east,south])]);
const support=HYDRO_POLICY.gridSupportMeters+HYDRO_POLICY.shoreFalloffMeters;
const banks=bank.map(({u,v},i)=>{
  const [a,b]=[value(u),value(v)],next=bank[(i+1)%bank.length];
  const [c,d]=[value(next.u),value(next.v)], [mx,my]=metricFactors((b+d)/2);
  const dx=(c-a)*mx,dy=(d-b)*my;
  return {a,b,mx,my,dx,dy,lengthSquared:dx*dx+dy*dy,
    west:Math.min(a,c)-support/mx,east:Math.max(a,c)+support/mx,
    north:Math.min(b,d)-support/my,south:Math.max(b,d)+support/my};
});

export const BIONNE_STREAM_REVISION=survey.revision;
export const BIONNE_STREAM_CREDIT='<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD</a> · <a href="https://geoservices.ign.fr/bdtopo">© IGN · BD TOPO Hydrographie</a>';

function outsideSurvey(path){
  let run=[path[0]],changed=false;
  const outside=[];
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i],inside=clip(a,b,replacedStreams);
    if(!inside){
      run.push(b);
      continue;
    }
    changed=true;
    const [entry,exit]=inside;
    if(!same(a,entry))run.push(entry);
    if(run.length>1)outside.push(run);
    run=same(b,exit)?[b]:[exit,b];
  }
  if(!changed)return [path];
  if(run.length>1)outside.push(run);
  return outside;
}

function retainNativeFeature(feature){
  if(feature.attributes.water!=='STREAM'||!overlaps(feature.bounds,replacedStreams))return [feature];
  const paths=feature.paths.flatMap(outsideSurvey);
  if(paths.length===feature.paths.length&&paths.every((path,i)=>path===feature.paths[i]))return [feature];
  return paths.map((path,i)=>({...feature,key:`${feature.key}/outside-ivoirie/${i}`,paths:[path],bounds:bounds(path)}));
}

export function applyBionneStreams(tile){
  if(tile.z!==LEVEL)return tile;
  const measured=surveyFeatures.filter(feature=>overlaps(feature.bounds,tile.core));
  const replaces=overlaps(replacedStreams,tile.core);
  if(!measured.length&&!replaces)return tile;
  // The provider's one perennial line follows two distinct IGN reaches here.
  // Keep the outside continuations and let the survey distinguish wet and seasonal ground.
  const native=replaces?tile.features.flatMap(retainNativeFeature):tile.features;
  const features=[...native,...measured];
  return {...tile,features,bionneStreamRevision:BIONNE_STREAM_REVISION,
    pointCount:features.reduce((sum,feature)=>sum+feature.paths.reduce((count,path)=>count+path.length,0),0)};
}

/** Restore the measured dry grade around the conservative submerged mesh. */
export function surveyedIvoirieBankGrade({level,x,y}){
  const n=2**level,west=x/n,east=(x+1)/n,north=y/n,south=(y+1)/n;
  // Normals also query one lattice step beyond the owned cell.
  const halo=1/(n*32);
  const local=banks.filter(bank=>bank.west<=east+halo&&bank.east>=west-halo&&bank.north<=south+halo&&bank.south>=north-halo);
  if(!local.length)return null;
  return (u,v,base,observed)=>{
    if(observed<=base)return base;
    let distanceSquared=support*support;
    for(const {a,b,mx,my,dx,dy,lengthSquared} of local){
      const x=(u-a)*mx,y=(v-b)*my;
      const t=Math.max(0,Math.min(1,(x*dx+y*dy)/lengthSquared));
      distanceSquared=Math.min(distanceSquared,(x-t*dx)**2+(y-t*dy)**2);
    }
    const distance=Math.sqrt(distanceSquared);
    // Blend below the surveyed crest on the original lattice. Adjacent dry
    // triangles then share the same slope even when they are clipped differently.
    const slope=base+HYDRO_POLICY.flowingClearanceMeters+.65*distance;
    const weight=smoothQuintic((support-distance)/2);
    return base+(Math.min(observed,slope)-base)*weight;
  };
}
