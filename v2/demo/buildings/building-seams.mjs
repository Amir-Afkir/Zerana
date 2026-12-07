import polygonClipping from 'polygon-clipping';
import { BUILDING_LIMITS } from '../../src/generation/buildings/model.ts';
import { signedArea, simplifyOutline } from './simplify-outline.mjs';

const MAX_FRAGMENTS_PER_FEATURE = 24;
const UNITS = 4096;
const TILE_KEY = ({x,y})=>`${x}/${y}`;
const bounds = ring => ring.reduce(([w,n,e,s],[x,y])=>
  [Math.min(w,x),Math.min(n,y),Math.max(e,x),Math.max(s,y)], [Infinity,Infinity,-Infinity,-Infinity]);
const area = polygon => Math.max(0,Math.abs(signedArea(polygon[0]))-
  polygon.slice(1).reduce((sum,ring)=>sum+Math.abs(signedArea(ring)),0));
const points = building => building.outer.length+building.holes.reduce((total,hole)=>total+hole.length,0);
const intersects = (a,b) => a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];

function hasTileCoverage(box,origin,period,tiles,boundaryContext) {
  const [west,north,east,south]=box.map((value,index)=>
    (index%2===0 ? origin.x : origin.y)+Math.floor(value/UNITS));
  for(let y=north;y<=south;y++)for(let x=west;x<=east;x++){
    const key=TILE_KEY({x:((x%period)+period)%period,y});
    const tile=boundaryContext?.get(key)??tiles.get(key);
    if(!tile?.buildingBytes||tile.buildingError||tile.providerId!==origin.providerId||tile.version!==origin.version)return false;
  }
  return true;
}

function assemblyReplacements(local,origin,period,scale,byKey,boundaryContext) {
  if(local.length<2)return [];
  let union;
  try { union=polygonClipping.union(...local.map(({polygon})=>polygon)); }
  catch { return []; }
  const replacements=[];
  for(const component of union) {
    const box=bounds(component[0]);
    // The one-tile halo must contain the same component from either core.
    if(box[2]-box[0]>=UNITS||box[3]-box[1]>=UNITS)continue;
    let contributors;
    try {
      contributors=local.filter(row=>intersects(row.box,box)&&
        polygonClipping.intersection(row.polygon,component).some(part=>area(part)>1e-6));
    } catch { continue; }
    if(contributors.length<2||!contributors.some(({tile})=>tile!==contributors[0].tile))continue;
    contributors.sort((a,b)=>Number(b.owned)-Number(a.owned)||b.area-a.area||
      a.building.id.localeCompare(b.building.id)||a.building.sourceKey.localeCompare(b.building.sourceKey));
    const primary=contributors[0], previous=contributors.filter(row=>row.owned&&!row.recovered);
    if(previous.length===1&&Math.abs(area(component)-primary.area)<1e-6)continue;
    const x=Math.floor(origin.x+(box[0]+box[2])/(2*UNITS)), y=Math.floor(origin.y+(box[1]+box[3])/(2*UNITS));
    const owner=byKey.get(TILE_KEY({x:((x%period)+period)%period,y}));
    if(!owner) continue;
    const metresPerUnit=2*Math.PI*6378137/(scale*Math.cosh(Math.PI*(1-2*(y+.5)/period)));
    const width=(box[2]-box[0])*metresPerUnit, depth=(box[3]-box[1])*metresPerUnit;
    if(Math.min(width,depth)<BUILDING_LIMITS.minFootprintSpanMeters) continue;
    // Source reconstruction keeps the whole measured outline even when it
    // exceeds the span of a playable building. Require its full tile context
    // before replacing fragments that otherwise could be drawn as buildings.
    const stitchedEnvelope=Math.max(width,depth)>BUILDING_LIMITS.maxFootprintSpanMeters;
    if(stitchedEnvelope ? !hasTileCoverage(box,origin,period,byKey,boundaryContext) :
      contributors.some(row=>row.recovered))continue;
    const polygon=component.map((ring,index)=>{
      const path=ring.slice(0,-1);
      return (signedArea(path)>0)===(index===0)?path:path.reverse();
    });
    const simplified=simplifyOutline(polygon,metresPerUnit,metresPerUnit*1.1);
    if(!simplified)continue;
    const [outer,...holes]=simplified.map(ring=>ring.map(([u,v])=>[(origin.x*UNITS+u)/scale,(origin.y*UNITS+v)/scale]));
    const mappedEntrances=[...new Map(contributors.flatMap(({building})=>
      (building.mappedEntrances??[]).map(entrance=>[entrance.id,entrance]))).values()]
      .sort((a,b)=>Number(b.kind==='main')-Number(a.kind==='main')||a.id.localeCompare(b.id)).slice(0,8);
    const savedDoorAliases=[...new Set(previous.filter(row=>row!==primary)
      .map(({building})=>`${building.sourceKey}/${building.id}`).filter(key=>key.length<=384))];
    replacements.push({owner,previous,building:{...primary.building,outer,holes,
      ...(stitchedEnvelope?{stitchedEnvelope:true}:{}),
      ...(mappedEntrances.length?{mappedEntrances}:{}),...(savedDoorAliases.length?{savedDoorAliases}:{})}});
  }
  return replacements;
}

/** Reconstruct only contiguous copies of the same provider feature, at the same
 * vertical level. Tile caches remain immutable, so the load order cannot change
 * the owner or the geometry chosen for a boundary building. */
export function stitchBuildingTiles(tiles,boundaryContext) {
  const groups=new Map(), byKey=new Map(tiles.map(tile=>[TILE_KEY(tile),tile]));
  const edits=new Map();
  function edit(tile) {
    if(!edits.has(tile)) edits.set(tile,{remove:new Set(),add:[]});
    return edits.get(tile);
  }
  for(const tile of tiles) {
    const recovered=boundaryContext?.get(TILE_KEY(tile));
    const fragments=tile.buildingFragments??recovered?.buildingFragments;
    if(!fragments?.length) continue;
    const enriched=new Map(tile.buildings.map(building=>[building.id,building]));
    for(const {building,owned} of fragments) {
      const observed=owned&&!recovered ? enriched.get(building.id) : building;
      if(!observed) continue;
      const key=JSON.stringify([tile.providerId,tile.version,tile.z,building.featureId,
        building.parentFeatureId,building.minHeightMeters,building.heightMeters]);
      if(!groups.has(key)) groups.set(key,[]);
      const group=groups.get(key);
      if(group.length<=MAX_FRAGMENTS_PER_FEATURE) group.push({tile,building:observed,outline:building,owned,recovered:Boolean(recovered)});
    }
  }
  for(const group of groups.values()) {
    if(group.length<2||group.length>MAX_FRAGMENTS_PER_FEATURE||
      !group.some(({tile})=>tile!==group[0].tile)||group.some(({building})=>building.stationEntrances?.length))continue;
    group.sort((a,b)=>a.tile.x-b.tile.x||a.tile.y-b.tile.y||a.building.id.localeCompare(b.building.id));
    const origin=group[0].tile, period=2**origin.z, scale=period*UNITS;
    const project=([u,v])=>{
      const dx=u*period-origin.x;
      return [(dx-Math.round(dx/period)*period)*UNITS,v*scale-origin.y*UNITS];
    };
    const local=group.map(row=>{
      const polygon=[row.outline.outer,...row.outline.holes].map(ring=>ring.map(project));
      return {...row,polygon,box:bounds(polygon[0]),area:area(polygon)};
    });
    const complete=assemblyReplacements(local,origin,period,scale,byKey,boundaryContext);
    // Recover large envelopes without changing the ordinary assembly of
    // buildings whose neighbouring detail was dropped from the batch.
    const replacements=complete.length||!local.some(row=>row.recovered) ? complete :
      assemblyReplacements(local.filter(row=>!row.recovered),origin,period,scale,byKey,boundaryContext);
    // A disconnected or corrupt source outline must not leave the same ID on
    // two reconstructed components, or erase geometry it could not replace.
    const identities=new Set(), sources=new Set();
    if(replacements.some(({building,previous})=>{
      const repeated=identities.has(building.id)||previous.some(row=>sources.has(row));
      identities.add(building.id);
      previous.forEach(row=>sources.add(row));
      return repeated;
    }))continue;
    for(const {owner,previous,building} of replacements) {
      for(const row of previous)edit(row.tile).remove.add(row.building.id);
      edit(owner).add.push(building);
    }
  }
  return tiles.map(tile=>{
    const change=edits.get(tile);
    if(!change)return tile;
    const buildings=[...tile.buildings.filter(building=>!change.remove.has(building.id)),...change.add];
    const estimate=building=>512+points(building)*48+
      (building.savedDoorAliases??[]).reduce((bytes,key)=>bytes+32+key.length*2,0);
    const delta=change.add.reduce((bytes,building)=>bytes+estimate(building),0)-
      tile.buildings.filter(building=>change.remove.has(building.id)).reduce((bytes,building)=>bytes+estimate(building),0);
    return {...tile,buildings,buildingBytes:tile.buildingBytes+delta,decodedBytes:tile.decodedBytes+delta};
  });
}
