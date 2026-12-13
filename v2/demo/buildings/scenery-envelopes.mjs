import { metricAt } from '../../src/generation/roads/footprint.ts';
import polygonClipping from 'polygon-clipping';
import { signedArea } from './simplify-outline.mjs';
import { BUILDING_LIMITS } from '../../src/generation/buildings/model.ts';

const area=polygon=>Math.max(0,Math.abs(signedArea(polygon[0]))-
  polygon.slice(1).reduce((sum,ring)=>sum+Math.abs(signedArea(ring)),0))*.5;

// Some providers draw a generic envelope under a group of more precise
// adjoining buildings. Coincident exterior faces fight in the depth buffer.
// Work on a complete tile in sector-local metres before splitting it
// into cell budgets. Rendering and collisions then see the same lots.
export function playableVolumes(tile){
  if(!tile?.buildings?.length)return [];
  const {x,y,z,buildings}=tile;
  if(!Number.isInteger(z)||!Number.isInteger(x)||!Number.isInteger(y))return buildings;
  const n=2**z;
  return sceneryVolumes(buildings,{
    metric:metricAt([(x+.5)/n,(y+.5)/n]).map(v=>v/n),
    toUV:(u,v)=>[u*n-x,v*n-y],
  },true);
}

export function sceneryVolumes(footprints,frame,playable=false){
  if(footprints.length<3)return footprints;
  // Cap comparisons as well as Boolean operations on large downtown tiles.
  let comparisons=120000;
  const [mx,mz]=frame.metric;
  const rows=[];
  for(const building of footprints){
    if(building.minHeightMeters!==undefined||
       building.outer.length<3||building.holes.reduce((n,h)=>n+h.length,building.outer.length)>BUILDING_LIMITS.maxFootprintPoints)continue;
    const polygon=[building.outer,...building.holes].map(ring=>ring.map(p=>{
      const [u,v]=frame.toUV(...p);
      return [u*mx,v*mz];
    }));
    const xs=polygon[0].map(p=>p[0]),ys=polygon[0].map(p=>p[1]);
    const w=Math.min(...xs),e=Math.max(...xs),n=Math.min(...ys),s=Math.max(...ys);
    if(w+e<0||w+e>=2*mx||n+s<0||n+s>=2*mz||Math.max(e-w,s-n)>BUILDING_LIMITS.maxFootprintSpanMeters)continue;
    rows.push({building,polygon,w,e,n,s,size:area(polygon)});
  }
  const redundant=new Set();
  let budget=24;
  for(const shell of rows){
    const b=shell.building;
    const generic=b.entryEdge===undefined&&!b.publicEntrances?.length&&!b.roofHint&&!b.venue&&!b.storefrontCategory&&
      (!b.groundFloorUse||b.groundFloorUse==='unknown')&&!b.holes.length&&(b.heightMeters??0)<=6&&
      !b.savedDoorAliases?.length&&!b.surveyedRoofHeights&&!b.roofHeightMeters;
    if(playable&&!generic)continue;
    if(shell.size<450||b.parentFeatureId!==undefined||b.use!=='unknown'||b.typology!=='unknown'||
       b.levels!=null||b.roofSurveyed||b.mappedEntrances?.length||b.stationEntrances?.length)continue;
    if(budget===0||(comparisons-=rows.length)<0)break;
    const parts=rows.filter(p=>p.size<shell.size*.96&&p.e>shell.w&&p.w<shell.e&&p.n<shell.s&&p.s>shell.n);
    if(parts.length<2||parts.length>32||
        parts.reduce((sum,p)=>sum+p.size,0)<shell.size*.998)continue;
    const missing=pieces=>polygonClipping.difference(shell.polygon,...pieces.map(p=>p.polygon))
      .reduce((sum,polygon)=>sum+area(polygon),0);
    // Keep an actual podium below a narrower tower. Small slivers can
    // survive source quantization and independent contour simplification.
    const higher=parts.filter(p=>p.building.heightMeters>=(b.heightMeters??3.6));
    if(!higher.length||higher.reduce((sum,p)=>sum+p.size,0)<shell.size*.95)continue;
    const previewParts=!playable&&b.heightMeters>0&&parts.some(p=>p.building.parentFeatureId!==undefined);
    const strict=generic&&higher.length>=2;
    if(!strict&&!previewParts)continue;
    budget--;
    try{
      // Check the union. Adding areas can hide a gap between overlapping wings.
      const uncovered=missing(higher);
      if(strict&&uncovered<=Math.min(1,shell.size*.0005))redundant.add(b);
      else if(previewParts&&uncovered<=shell.size*.05&&missing(parts)<=Math.min(12,shell.size*.002))redundant.add(b);
    }catch{/* Ambiguous topology keeps the original shell. */}
  }
  return redundant.size?footprints.filter(b=>!redundant.has(b)):footprints;
}
