import { BUILDING_LIMITS, validPublicEntrance } from '../../src/generation/buildings/model.ts';
import { regionalMercator } from './contract.mjs';

export function withSurveyedPublicEntrances(footprints,catalog) {
  return footprints.map(footprint=>{
    const rows=catalog.buildings[footprint.featureId];
    if(!Array.isArray(rows))return footprint;
    const publicEntrances=rows.slice(0,BUILDING_LIMITS.maxPublicEntrances).flatMap(row=>{
      if(!validPublicEntrance(row)||!Array.isArray(row.position)||row.position.length!==2)return [];
      const [lon,lat]=row.position;
      if(!Number.isFinite(lon)||Math.abs(lon)>180||!Number.isFinite(lat)||Math.abs(lat)>85)return [];
      return [{id:row.id,position:regionalMercator(row.position),width:row.width,authority:row.authority,
        ...(row.primary?{primary:true}:{})}];
    });
    return publicEntrances.length?{...footprint,publicEntrances:[...publicEntrances,...(footprint.publicEntrances??[])]}:footprint;
  });
}
