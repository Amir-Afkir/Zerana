import { regionalMercator } from '../regional/contract.mjs';
import { compare, fraction, value } from '../../src/generation/roads/exact.ts';
import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';
import { area2, bounds, overlaps } from '../../src/generation/water/geometry.ts';
import { normalizeMapboxEnvironment } from '../../src/providers/vectors/mapbox-environment.ts';
import pasteur from '../regional/catalog/pasteur-basins.json';

const COORDINATE_SCALE = 2 ** 47;
const SOURCE_LEVEL = 16;
const SOURCE_SCALE = 2 ** SOURCE_LEVEL;
const exact = coordinate => fraction(Math.round(coordinate * COORDINATE_SCALE),COORDINATE_SCALE);
const point = coordinate => {
  const [u,v]=regionalMercator(coordinate);
  return {u:exact(u),v:exact(v)};
};
const inside = (inner,outer) => compare(inner.west,outer.west)>=0 && compare(inner.east,outer.east)<=0 &&
  compare(inner.north,outer.north)>=0 && compare(inner.south,outer.south)<=0;

// BD TOPO distinguishes the two pools. Replace only the outline inside this
// surveyed perimeter, including its buffered copies in adjacent source tiles.
const surveyBounds = bounds([[1.91168,47.90750],[1.91204,47.90790]].map(point));
const [minX,minY,maxX,maxY] = [surveyBounds.west,surveyBounds.north,surveyBounds.east,surveyBounds.south]
  .map(side=>Math.floor(value(side)*SOURCE_SCALE));
const attributes = normalizeMapboxEnvironment('water',{});
const surveyed = Object.entries(pasteur.basins).map(([id,path])=>{
  const ring=path.map(point);
  if(area2(ring).n<0n)ring.reverse();
  const key=`ign/pasteur/${id}`;
  return {key,attributes,geometry:'polygon',paths:[ring],polygons:[[ring]],bounds:bounds(ring)};
});
const crossing = pasteur.crossing.map(regionalMercator);
const metric = metricFactors((crossing[0][1]+crossing[1][1])/2);

export const BASIN_SURVEY_CREDIT = `<a href="${pasteur.attributionUrl}">© IGN · BD TOPO</a>`;

export function applyBasinSurvey(tile) {
  // Adjacent copies may lie outside the core by up to one source tile.
  if(!tile || tile.z!==SOURCE_LEVEL || tile.y<minY-1 || tile.y>maxY+1 ||
    tile.x<minX-1 || tile.x>maxX+1)return tile;
  const features=[];
  let changed=false,pointCount=0;
  for(const feature of tile.features){
    let shape=feature;
    if(feature.attributes.layer==='water'&&overlaps(feature.bounds,surveyBounds)){
      const polygons=feature.polygons.filter(([outer])=>!inside(bounds(outer),surveyBounds));
      if(polygons.length!==feature.polygons.length){
        changed=true;
        if(!polygons.length)continue;
        const paths=polygons.flat();
        shape={...feature,paths,polygons,bounds:bounds(paths.flat())};
      }
    }
    features.push(shape);
    pointCount+=shape.paths.reduce((sum,path)=>sum+path.length,0);
  }
  for(const shape of surveyed){
    if(!overlaps(shape.bounds,tile.core))continue;
    features.push(shape);
    pointCount+=shape.paths[0].length;
    changed=true;
  }
  return changed ? {...tile,features,pointCount} : tile;
}

export function surveyedBasin(key) {
  return surveyed.some(shape=>key===`${shape.key}/polygon/0`);
}

export function surveyBasinCrossing(graph) {
  const near=(p,[u,v])=>Math.hypot((value(p.u)-u)*metric[0],(value(p.v)-v)*metric[1])<1.2;
  const matches=graph.edges.filter(({attributes,a,b})=>attributes.structure==='bridge'&&attributes.category==='FOOTWAY'&&
    (near(a,crossing[0])&&near(b,crossing[1])||near(b,crossing[0])&&near(a,crossing[1])));
  if(matches.length!==1)return graph;
  // The mapped crossing is a row of stone slabs between the adjoining pools.
  return {...graph,edges:graph.edges.map(edge=>edge!==matches[0]?edge:
    {...edge,attributes:{...edge.attributes,structure:'ground',layer:0,surface:'paved',pedestrianFinish:'stepping-stones'}})};
}
