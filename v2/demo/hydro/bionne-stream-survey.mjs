import survey from '../regional/catalog/bionne-streams.json';
import { regionalMercator } from '../regional/contract.mjs';
import { fraction } from '../../src/generation/roads/exact.ts';
import { area2, bounds, clean, overlaps } from '../../src/generation/water/geometry.ts';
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
const surveyFeatures=[...axes,channel];

export const BIONNE_STREAM_REVISION=survey.revision;
export const BIONNE_STREAM_CREDIT='<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD</a> · <a href="https://geoservices.ign.fr/bdtopo">© IGN · BD TOPO Hydrographie</a>';

export function applyBionneStreams(tile){
  if(tile.z!==LEVEL)return tile;
  const features=surveyFeatures.filter(feature=>overlaps(feature.bounds,tile.core));
  if(!features.length)return tile;
  return {...tile,features:[...tile.features,...features],bionneStreamRevision:BIONNE_STREAM_REVISION,
    pointCount:tile.pointCount+features.reduce((sum,feature)=>sum+feature.paths[0].length,0)};
}
