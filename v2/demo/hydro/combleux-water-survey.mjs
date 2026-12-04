import { regionalMercator } from '../regional/contract.mjs';
import { fraction, value } from '../../src/generation/roads/exact.ts';
import { area2, bounds, clean, overlaps, rectangle } from '../../src/generation/water/geometry.ts';
import { normalizeMapboxEnvironment } from '../../src/providers/vectors/mapbox-environment.ts';
import survey from '../regional/catalog/combleux-water.json';

const LEVEL=16;
const PRECISION=2**47;
const [originU,originV]=regionalMercator([1.98,47.90]);
const cache=new WeakMap();
const exact=x=>fraction(Math.round(x*PRECISION),PRECISION);
const point=coordinate=>{
  const [u,v]=regionalMercator(coordinate);
  return {u:exact(u),v:exact(v)};
};
const plane=({u,v})=>[(value(u)-originU)*2**LEVEL,(value(v)-originV)*2**LEVEL];
const ringAt=ring=>clean(ring.map(([u,v])=>({u:exact(originU+u/2**LEVEL),v:exact(originV+v/2**LEVEL)})));
const surveyBounds=survey.coverage.map(([w,s,e,n])=>bounds([point([w,n]),point([e,s])]));
const coverage=surveyBounds.map(box=>[rectangle(box).map(plane)]);
const measured=survey.outlines.map(rings=>rings.map(ring=>ring.map(point).map(plane)));
const attributes=normalizeMapboxEnvironment('water',{});

export const COMBLEUX_WATER_REVISION=survey.revision;

export async function applyCombleuxWater(tile){
  if(tile.z!==LEVEL||!surveyBounds.some(box=>overlaps(box,tile.core)))return tile;
  let patched=cache.get(tile);
  if(patched)return patched;
  const {default:polygon}=await import('polygon-clipping');
  patched=cache.get(tile);
  if(patched)return patched;
  const features=[], pieces=[measured];
  for(const feature of tile.features){
    if(feature.attributes.layer!=='water'||!surveyBounds.some(box=>overlaps(box,feature.bounds))){
      features.push(feature);
      continue;
    }
    const unchanged=[];
    for(const rings of feature.polygons){
      const native=rings.map(ring=>ring.map(plane));
      if(polygon.intersection(native,coverage).length)pieces.push(polygon.difference(native,coverage));
      else unchanged.push(rings);
    }
    if(unchanged.length){
      const paths=unchanged.flat();
      features.push({...feature,polygons:unchanged,paths,bounds:bounds(paths.flat())});
    }
  }
  // Use one assembled wet surface on both sides of the mask. Only the tile
  // core owns triangles. Its buffered copy retains the same survey contour.
  const combined=polygon.union(...pieces);
  const polygons=combined.flatMap(rings=>{
    const paths=rings.map(ringAt);
    if(!paths[0].length)return [];
    return [paths.filter(ring=>ring.length).map((ring,i)=>(area2(ring).n>0n)===(i===0)?ring:ring.reverse())];
  });
  if(polygons.length){
    const paths=polygons.flat();
    features.push({key:`ign/combleux/${tile.x}/${tile.y}`,attributes,geometry:'polygon',openWater:true,
      polygons,paths,bounds:bounds(paths.flat())});
  }
  patched={...tile,features,surveyedWaterBounds:surveyBounds,
    pointCount:features.reduce((sum,feature)=>sum+feature.paths.reduce((n,ring)=>n+ring.length,0),0)};
  cache.set(tile,patched);
  return patched;
}
