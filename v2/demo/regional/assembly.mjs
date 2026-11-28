import { BUILDING_LIMITS, buildingSeed } from '../../src/generation/buildings/model.ts';
import { normalizeBuildingProperties } from '../buildings/mapbox-buildings.mjs';
import { regionalMercator } from './contract.mjs';
import semoySurfaces from './catalog/semoy-surfaces.json';

const polygons=({type,coordinates})=>type==='Polygon'?[coordinates]:coordinates;
const ring=points=>points.slice(0,-1).map(regionalMercator);
const center=box=>[(box[0]+box[2])/2,(box[1]+box[3])/2];
const signature=id=>`${buildingSeed(id).toString(36)}-${buildingSeed([...id].reverse().join('')).toString(36)}`;

function bounds(points){
  const result=[Infinity,Infinity,-Infinity,-Infinity];
  for(const [x,y] of points){
    result[0]=Math.min(result[0],x);result[1]=Math.min(result[1],y);
    result[2]=Math.max(result[2],x);result[3]=Math.max(result[3],y);
  }
  return result;
}
function overlaps(a,b){
  return a[0]<=b[2]&&a[2]>=b[0]&&a[1]<=b[3]&&a[3]>=b[1];
}
function overlapsBuilding(a,b){
  if(!overlaps(a,b))return false;
  const area=r=>(r[2]-r[0])*(r[3]-r[1]);
  const overlap=(Math.min(a[2],b[2])-Math.max(a[0],b[0]))*(Math.min(a[3],b[3])-Math.max(a[1],b[1]));
  const aa=area(a),bb=area(b);
  return overlap>Math.min(aa,bb)*.75&&Math.min(aa,bb)>Math.max(aa,bb)*.45;
}

const surfaceCatalog=[semoySurfaces].map(dataset=>({
  attribution:`<a href="${dataset.attributionUrl}">${dataset.attribution}</a>`,
  areas:dataset.features.flatMap(feature=>polygons(feature.geometry).map(polygon=>{
    const rings=polygon.map(ring);
    return {bounds:bounds(rings[0]),area:{cover:feature.properties.kind,rings}};
  })),
}));

export function catalogLandCover(id){
  const n=2**id.level,cellBounds=[id.x/n,id.y/n,(id.x+1)/n,(id.y+1)/n];
  const coverAreas=[],attributions=[];
  for(const dataset of surfaceCatalog){
    const local=dataset.areas.filter(entry=>overlaps(cellBounds,entry.bounds));
    if(!local.length)continue;
    coverAreas.push(...local.map(entry=>entry.area));
    attributions.push(dataset.attribution);
  }
  return {coverAreas,attributions};
}

export function regionalBridgeHints(input){
  return (input?.bridges?.features??[]).map(({id:key,properties,geometry})=>({key,style:properties.kind,
    paths:(geometry.type==='LineString'?[geometry.coordinates]:geometry.coordinates).map(path=>path.map(regionalMercator)),
  }));
}

export function regionalAssembly(input,id){
  const n=2**id.level,margin=2/n, box=[id.x/n-margin,id.y/n-margin,(id.x+1)/n+margin,(id.y+1)/n+margin];
  const buildings=[],coverAreas=[],features=[];
  for(const feature of input.buildings.features){
    const origin=feature.properties._zerana;
    for(const [index,polygon] of polygons(feature.geometry).entries()){
      if(polygon[0].length-1>BUILDING_LIMITS.maxOuterPoints||
        polygon.reduce((count,p)=>count+p.length-1,0)>BUILDING_LIMITS.maxFootprintPoints)continue;
      const [outer,...holes]=polygon.map(ring),footprintBounds=bounds(outer);
      if(!overlaps(box,footprintBounds))continue;
      // Stable identity across packages and revisions. Keep the raw identifier
      // and survey date in the source packet for audit.
      const key=`${origin.sourceId}/${signature(feature.id)}/${index}`;
      buildings.push({id:key,sourceKey:`regional/${origin.sourceId}/${origin.observedAt}/${input.revision}`,outer,holes,
        ...normalizeBuildingProperties(feature.properties),footprintBounds});
    }
  }
  for(const feature of input.landCover.features){
    for(const polygon of polygons(feature.geometry)){
      const rings=polygon.map(ring);
      if(overlaps(box,bounds(rings[0])))coverAreas.push({cover:feature.properties.kind,rings});
    }
  }
  for(const feature of [...input.trees.features,...input.hedges.features]){
    const {type,coordinates}=feature.geometry;
    const lines=type==='Point'?[[coordinates]]:type==='LineString'?[coordinates]:coordinates;
    for(const [i,part] of lines.entries()){
      const path=part.map(regionalMercator);
      if(overlaps(box,bounds(path)))features.push({id:`regional/${signature(feature.id)}/${i}`,kind:feature.properties.kind,coordinates:path,
        heightMeters:feature.properties.heightMeters,radiusMeters:feature.properties.radiusMeters});
    }
  }
  function mergeBuildings(baseline){
    if(!buildings.length)return baseline;
    // Compare only the vicinity of the current cell. Keep Mapbox coverage
    // outside the survey and prefer the local contour for overlapping venues.
    return [...buildings,...baseline.filter(b=>{
      const candidate=bounds(b.outer),[x,y]=center(candidate);
      if(x<box[0]||x>box[2]||y<box[1]||y>box[3])return false;
      return !buildings.some(row=>overlapsBuilding(row.footprintBounds,candidate));
    })];
  }
  return {mergeBuildings,coverAreas,features,attributions:input.sources.map(source=>source.attribution)};
}
