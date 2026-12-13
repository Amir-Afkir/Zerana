import { COLLISION } from '../../src/physics/terrain-physics.ts';
import { cachedStreetSurvey, loadStreetSurvey, STREET_SURVEY_CREDIT, STREET_SURVEY_VERSION, streetSurveyBytes } from '../regional/streets/survey.mjs';
import { streetLayout } from '../regional/streets/layout.mjs';
import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { RoadSource, planRoadTiles } from '../roads/road-source.mjs';
import { playableVolumes } from '../buildings/scenery-envelopes.mjs';
import { stitchBuildingTiles } from '../buildings/building-seams.mjs';
import { loadMapboxPatch, warmMapboxElevation } from '../providers/mapbox-raster.mjs';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';
import { buildRoadGraph } from '../../src/generation/roads/kernel.ts';
import { buildRoadSurface,roadSurfaceBytes } from '../../src/generation/roads/surface.ts';
import { ROAD_STYLE_VERSION } from '../../src/generation/roads/surface-style.ts';
import { orleansSiteEnabled } from '../regional/sites/orleans/options.mjs';
import { royaleAvignonStreet, ROYALE_AVIGNON_CREDIT, ROYALE_AVIGNON_REVISION } from '../regional/sites/orleans/royale-avignon-street.mjs';
import { buildRealEngineeringRegion, engineeringRegionAt, REAL_ENGINEERING_VERSION } from '../../src/generation/roads/real-engineering.ts';
import { canonicalReadSet } from '../../src/generation/roads/snapshot-readset.ts';
import { buildEnvironmentPacket } from '../../src/generation/environment/debug-packet.ts';
import { clipEnvironmentCell } from '../../src/generation/environment/kernel.ts';
import { buildLandCover, LAND_COVER_VERSION } from '../../src/generation/environment/land-cover.ts';
import { inManhattan, MANHATTAN_STREET_REVISION } from '../../src/generation/dressing/manhattan.ts';
import { inferUrbanGround } from '../../src/generation/environment/urban-ground.ts';
import { streetStairs, subwayCredit } from '../regional/streets/subway.mjs';
import { curbBays } from '../../src/generation/dressing/curb-bays.ts';
import { realStreetDressing } from '../../src/generation/dressing/street-greenery.ts';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { cutTerrainForRoads } from '../../src/generation/terrain/road-contact.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';
import { HydroConditionedElevationSource, HYDRO_POLICY, HYDRO_VERSION, smoothQuintic } from '../../src/generation/hydro/conditioned-elevation.ts';
import { buildWaterSurfaceProfile, regionFromProfile } from '../../src/generation/hydro/profiles.ts';
import { certifyHydroTriangles } from '../../src/generation/hydro/certificate.ts';
import { buildWaterSurface, assertWaterReadSets } from '../../src/generation/water/surface.ts';
import { WATER_LIMITS, waterVisualContextBytes } from '../../src/generation/water/model.ts';
import { prepareHydroWaterGeometries } from '../water/prepare.mjs';
import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { deferHydroCrossings } from '../../src/generation/hydro/crossings.ts';
import { unprojectMercator } from '../../src/geo/mercator.ts';
import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { meters } from '../../src/geo/units.ts';
import { value } from '../../src/generation/roads/exact.ts';
import { collectRoadCrossings, metricAt } from '../../src/generation/roads/footprint.ts';
import { placeTrafficControls } from '../../src/generation/roads/traffic-layout.ts';
import { DEFAULT_ROAD_WIDTHS, MAX_ROAD_WIDTH_METERS, resolveRoadSurfaceStyle } from '../../src/generation/roads/surface-style.ts';
import { buildBuildingPacket } from '../../src/generation/buildings/generator.ts';
import { applySemoyShopSurvey, SEMOY_SHOP_REVISION, semoyShopPart } from '../regional/sites/semoy/shop-survey.mjs';
import { withSurveyedPublicEntrances } from '../regional/public-entrance-survey.mjs';
import semoySchoolEntrances from '../regional/sites/semoy/school-entrances.json';
import { appendLargeBuildingShells, LARGE_BUILDING_REVISION, prepareLargeBuildingShells } from '../buildings/large-building-shells.mjs';
import { fenceNeighbourFootprints, mappedPedestrianPlazas, plazaNeighbourFootprints, residentialApproachNeighbours } from '../../src/generation/environment/street-frontages.ts';
import { cutShore, mappedBanks, restoredShoreNormals, shoreFace } from './shore-mesh.mjs';
import { surveyedQuayShoulder } from './quay-shoulder.mjs';
import { surveyedStoneBankGrade } from './stone-bank-grade.mjs';
import { isOnWaterGeometry, reconcilePondRoadEdges } from './pond-roads.mjs';
import { applyBasinSurvey, BASIN_SURVEY_CREDIT, surveyedBasin, surveyBasinCrossing } from './basin-survey.mjs';
import { applyCombleuxWater, COMBLEUX_WATER_REVISION } from './combleux-water-survey.mjs';
import { applyBionneStreams, BIONNE_STREAM_REVISION, BIONNE_STREAM_CREDIT, surveyedIvoirieBankGrade } from './bionne-stream-survey.mjs';
import { applyPasteurElevation, PASTEUR_ELEVATION_CREDIT, pasteurReliefTouches } from './pasteur-elevation.mjs';
import { applyIvoirieElevation, IVOIRIE_ELEVATION_CREDIT, ivoirieReliefTouches, preloadIvoirieElevation } from './ivoirie-elevation.mjs';
import { applyLoireBridgeSurvey, applyLoireElevation, LOIRE_ELEVATION_CREDIT, LOIRE_QUAYS_CREDIT, loireQuaysInCell, loireReliefTouches, preloadLoireElevation, withQuayWaterlines } from './loire-elevation.mjs';
import { LOIRE_CURRENT_REVISION, LOIRE_CURRENT_CREDIT } from '../regional/loire-current.mjs';
import { RegionalSource } from '../regional/regional-source.mjs';
import { catalogLandCover, regionalAssembly } from '../regional/assembly.mjs';
import { catalogParcelContext, preloadParcelCatalog } from '../regional/parcel-catalog.mjs';
import { loadLandscapeSurvey } from '../regional/landscape-survey.mjs';
import { applyStationElevation, preloadStationSurvey, stationReliefTouches } from '../regional/sites/orleans/station-survey.mjs';
import { applySaintVincentBridgeSurvey, applySaintVincentElevation, preloadSaintVincentSurvey,
  SAINT_VINCENT_ELEVATION_CREDIT, saintVincentReliefTouches } from '../regional/sites/orleans/saint-vincent-survey.mjs';
import { buildBridgeProfiles, buildMappedUnderpasses } from '../../src/generation/bridges/profiles.ts';
import { attachBridgeRamps } from '../../src/generation/bridges/ramps.ts';
import { prepareBridgeMeshes } from '../../src/generation/bridges/mesh.ts';
import { buildDryRoadCuts } from '../../src/generation/bridges/road-cut.ts';
import { appendRetainingWalls } from '../../src/generation/bridges/retaining-wall-mesh.ts';
import { planRetainingWalls } from '../../src/generation/bridges/retaining-wall-plan.ts';
import { resolveRegionalBridgeStyles } from './bridge-styles.mjs';
import { hydroSourceRegion } from './region-address.mjs';

/** Keep full canonical edges and all incident joins capable of contributing to
 * this fixed REGION. This is not per-WorldCell clipping or a width reduction.
 * The halo matches the footprint generator's maximum geometric support. */
export function retainHydroRoadContext(graph,id,extraMeters=0){
  const n=2**id.level,c=[(id.x+.5)/n,(id.y+.5)/n];
  const m=metricAt([c[0],c[1]>.5?(id.y+1)/n:id.y/n]);
  const hx=(MAX_ROAD_WIDTH_METERS/2+1+extraMeters)/m[0],hy=(MAX_ROAD_WIDTH_METERS/2+1+extraMeters)/m[1];
  const near=p=>[value(p.u)+Math.round(c[0]-value(p.u)),value(p.v)];
  const edges=graph.edges.filter(e=>{const a=near(e.a),b=near(e.b);return Math.max(a[0],b[0])>=id.x/n-hx&&Math.min(a[0],b[0])<=(id.x+1)/n+hx&&Math.max(a[1],b[1])>=id.y/n-hy&&Math.min(a[1],b[1])<=(id.y+1)/n+hy;});
  const keys=new Set(edges.map(e=>e.key));
  const nodes=graph.nodes.map(v=>({...v,edges:v.edges.filter(k=>keys.has(k))})).filter(v=>v.edges.length);
  return {...graph,edges,nodes};
}

const abort = signal => { if (signal.aborted) throw new DOMException('Cancelled','AbortError'); };
const sourceTileKey = ({z,x,y}) => `${z}/${x}/${y}`;
const facadeBarriers=tiles=>tiles.flatMap(tile=>(tile.dressingFeatures??[])
  .filter(feature=>['fence','wood_fence','hedge'].includes(feature.kind)).map(feature=>feature.coordinates));
function regionAddress(id,includeBuildings,engineering){
  const address=hydroSourceRegion(id);
  return {...address,cacheKey:`${address.key}:${Number(includeBuildings)}:${Number(engineering)}`};
}
const BRIDGE_VERSION='procedural-bridges-v18';
const SHORE_RECONSTRUCTION_VERSION='surveyed-bank-shoulders-v2';
const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))].map(v=>v.toString(16).padStart(2,'0')).join('');
const readset = rows => {
  assertWaterReadSets(rows,[]);
  return [...new Map(rows.map(r=>[`${r.layer}/${r.tile}`,r])).values()].sort((a,b)=>`${a.layer}/${a.tile}`.localeCompare(`${b.layer}/${b.tile}`));
};
const QUAY_ROADS=new Set(['FOOTWAY','CYCLEWAY','PEDESTRIAN','STREET','SERVICE','TERTIARY','SECONDARY','PRIMARY']);
const roadBank = kind => kind==='FLOWING_WATER'||kind==='COASTAL_OPEN_WATER'||kind==='CLOSED_STANDING_WATER';
function shoreRoads(graph,id,standing){
  const near=retainHydroRoadContext(graph,id,22);
  return near.edges.flatMap(e=>{
    if(e.attributes.structure!=='ground')return [];
    const quay=QUAY_ROADS.has(e.attributes.category);
    const style=resolveRoadSurfaceStyle(e.attributes);
    if(!style||style.material==='earth'||!quay&&!standing)return [];
    return [[value(e.a.u),value(e.a.v),value(e.b.u),value(e.b.v),style.widthMeters/2,quay]];
  });
}
function roadInfluence(u,v,roads,m,standing){
  let influence=0;
  for(const [a,b,c,d,halfWidth,quay] of roads){
    if(!standing&&!quay)continue;
    const x=(u-a)*m[0],y=(v-b)*m[1],dx=(c-a)*m[0],dy=(d-b)*m[1];
    const t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy||1)));
    const distance=Math.hypot(x-t*dx,y-t*dy);
    // Leave enough support for the adjacent terrain triangles without
    // restoring the full quay-width band around a quiet standing basin.
    const start=standing?halfWidth+2.5:13, falloff=standing?2.5:6;
    influence=Math.max(influence,1-smoothQuintic((distance-start)/falloff));
    if(influence===1)return influence;
  }
  return influence;
}
function photographCrossings(graph,id){
  const n=2**id.level,c=[(id.x+.5)/n,(id.y+.5)/n];
  const m=metricAt(c).map(v=>v/n);
  const point=p=>{
    const u=value(p.u);
    return [((u+Math.round(c[0]-u))*n-id.x)*m[0],(id.y+1-value(p.v)*n)*m[1]];
  };
  const segments=retainHydroRoadContext(graph,id,14).edges
    .filter(e=>e.attributes.structure==='bridge'||e.attributes.structure==='unknown')
    .slice(0,12).map(e=>[...point(e.a),...point(e.b),Math.max(7,(DEFAULT_ROAD_WIDTHS[e.attributes.category]??6)/2+4)]);
  return segments.length?{meters:m,segments}:undefined;
}
function bridgesForRegion(profiles,id){
  const n=2**id.level, u=(id.x+.5)/n, v=(id.y+.5)/n, metric=metricAt([u,v]);
  const local=profiles.filter(bridge=>{
    const shift=Math.round(u-bridge.stations[0].u),half=bridge.widthMeters/2+3;
    const us=bridge.stations.map(station=>station.u+shift),vs=bridge.stations.map(station=>station.v);
    return Math.max(...us)>=id.x/n-half/metric[0]&&Math.min(...us)<=(id.x+1)/n+half/metric[0]&&
      Math.max(...vs)>=id.y/n-half/metric[1]&&Math.min(...vs)<=(id.y+1)/n+half/metric[1];
  });
  const parents=new Set(local.flatMap(profile=>[profile.rampParentKey,profile.rampEndParentKey].filter(Boolean)));
  const keys=new Set(local.map(profile=>profile.key));
  return profiles.filter(profile=>keys.has(profile.key)||parents.has(profile.key));
}
function surveyedBridges(source,graph){
  const loire=applyLoireBridgeSurvey(source,graph);
  const saintVincent=applySaintVincentBridgeSurvey(source,loire.graph);
  return {graph:saintVincent.graph,profiles:[...loire.profiles,...saintVincent.profiles]};
}
/** One source coordinator INSIDE the existing terrain worker. Vector context is
 * reused for conditioned ground, water, roads and environmental diagnostics.
 * No post-mesh vertex edits, second streamer, on-disk provider cache or silent
 * raw-ground fallback. Revisions and the triangle proof travel with the cohort.
 */
export class HydroSource {
  constructor(byteCache, {roads=new RoadSource(), raster=loadMapboxPatch,regionalBase}={}) {
    this.bytes=byteCache;this.roads=roads;this.raster=raster;
    this.elevations=new WeightedLru(4*1048576,8);
    this.regions=new WeightedLru(WATER_LIMITS.regionBytes,WATER_LIMITS.regionEntries);
    this.sceneryBridges=new WeightedLru(1_048_576,4);
    try{this.regional=new RegionalSource({baseUrl:regionalBase});}
    catch{this.regional=new RegionalSource();}
    this.token=null;this.built=0;
  }
  useToken(token){
    if(this.token===token)return;
    this.regions.clear();this.sceneryBridges.clear();this.bytes.clear();this.elevations.clear();
    this.token=token;this.built=0;
  }
  async warmSources(job,signal,consume){
    abort(signal);
    const region=job.id;
    if(job.source!=='mapbox'||job.allowPreview!==true||job.hydro!==true||region.level!==16||job.subdivisions!==32)
      throw new Error('HYDRO_PREVIEW_CONTRACT');
    this.useToken(job.token);
    const cells=planRoadTiles([region],region.level).map(t=>cellId(t.z,t.x,t.y));
    const controller=new AbortController(),batch=AbortSignal.any([signal,controller.signal]);
    const vectors=this.roads.load([region],job.token,batch,32,consume,false,1,true);
    const elevation=warmMapboxElevation({cells,subdivisions:32,token:job.token.trim(),signal:batch,
      byteCache:this.bytes,onHttpAttempt:consume});
    try{await Promise.all([vectors,elevation]);}
    catch(error){controller.abort();await Promise.allSettled([vectors,elevation]);throw error;}
  }
  async region(id,token,signal,consume,includeBuildings=false,engineering=false,onRelief,earlyRelief=false) {
    abort(signal);
    const {id:regionId,key,cacheKey}=regionAddress(id,includeBuildings,engineering);
    const {level:z,x,y}=regionId;
    const hit=this.regions.get(cacheKey);
    if(hit){onRelief?.(hit.relief);return hit;}
    const landscapeTask=includeBuildings ? loadLandscapeSurvey({z,x,y}) : null;
    const parcelsTask=includeBuildings ? preloadParcelCatalog(regionId) : null;
    const context=planRoadTiles([regionId],z);
    preloadLoireElevation(context);
    preloadIvoirieElevation(context);
    preloadSaintVincentSurvey(context);
    if(orleansSiteEnabled)preloadStationSurvey(context);
    const controller=new AbortController(),providerSignal=AbortSignal.any([signal,controller.signal]);
    const vectors=(async()=>{
      const data=await this.roads.load([regionId],token,providerSignal,32,consume,includeBuildings,2);
      if(data.sourceZoom!==z||data.tiles.some(t=>!t.environment||t.environmentError))throw new Error('HYDRO_VECTOR_CONTEXT_INVALID');
      const completeTiles=data.tiles.map(t=>t.environment).sort((a,b)=>a.sourceKey.localeCompare(b.sourceKey));
      const expected=new Set(context.map(sourceTileKey));
      if(completeTiles.some(t=>!expected.delete(sourceTileKey(t)))||expected.size)throw new Error('HYDRO_CONTEXT_INCOMPLETE');
      return {data,completeTiles};
    })();
    // The hydro source level and its canonical context are fixed. Start the
    // DEM independently, then verify the vectors cover that same context.
    const elevations=(async()=>{
      const loaded=await this.raster({cells:context.map(t=>cellId(t.z,t.x,t.y)),subdivisions:32,token,
        allowPreview:true,signal:providerSignal,byteCache:this.bytes,elevationCache:this.elevations,
        layers:'terrain',focus:id,onHttpAttempt:consume,concurrency:2,
        onFirstRelief:earlyRelief&&onRelief?preview=>{
          if(!pasteurReliefTouches(preview.evidence)&&!loireReliefTouches(preview.evidence)&&
            !ivoirieReliefTouches(preview.evidence)&&!saintVincentReliefTouches(preview.evidence)&&
            !(orleansSiteEnabled&&stationReliefTouches(preview.evidence)))
            onRelief({...preview,key,partial:true});
        }:undefined});
      abort(providerSignal);
      const pasteur=applyPasteurElevation(loaded.source,loaded.evidence);
      const loire=await applyLoireElevation(pasteur,loaded.evidence);
      const ivoirie=await applyIvoirieElevation(loire,loaded.evidence);
      const station=orleansSiteEnabled ? await applyStationElevation(ivoirie,loaded.evidence) : ivoirie;
      const source=await applySaintVincentElevation(station,loaded.evidence);
      const surveys=[
        ...(pasteur!==loaded.source?[{id:pasteur.evidenceId,touches:pasteurReliefTouches,credit:PASTEUR_ELEVATION_CREDIT}]:[]),
        ...(loire!==pasteur?[{id:loire.evidenceId,touches:loireReliefTouches,credit:LOIRE_ELEVATION_CREDIT}]:[]),
        ...(ivoirie!==loire?[{id:ivoirie.evidenceId,touches:ivoirieReliefTouches,credit:IVOIRIE_ELEVATION_CREDIT}]:[]),
        ...(station!==ivoirie?[{id:station.evidenceId,touches:stationReliefTouches,credit:LOIRE_ELEVATION_CREDIT}]:[]),
        ...(source!==station?[{id:source.evidenceId,touches:saintVincentReliefTouches,credit:SAINT_VINCENT_ELEVATION_CREDIT}]:[]),
      ];
      const raw={...loaded,source,surveys,attributions:[...loaded.attributions,...surveys.map(survey=>survey.credit),
        ...(source.quayWalls?.length?[LOIRE_QUAYS_CREDIT]:[])]};
      const relief={key,source:raw.source,evidence:raw.evidence,attributions:raw.attributions,elevationZoom:raw.elevationZoom};
      onRelief?.(relief);
      return {raw,relief};
    })();
    let vectorResult,elevationResult;
    try{[vectorResult,elevationResult]=await Promise.all([vectors,elevations]);}
    catch(error){
      controller.abort();
      // Final request accounting happens after both downloaders have stopped.
      await Promise.allSettled([vectors,elevations]);
      throw error;
    }
    abort(signal);
    const {data}=vectorResult,{raw,relief}=elevationResult;
    const basinTiles=vectorResult.completeTiles.map(applyBasinSurvey);
    const surveyUsed=basinTiles.some((tile,i)=>tile!==vectorResult.completeTiles[i]);
    const combleuxTiles=await Promise.all(basinTiles.map(applyCombleuxWater));
    const completeTiles=combleuxTiles.map(applyBionneStreams);
    const surveyedWater=new Map(completeTiles.filter((tile,i)=>tile!==basinTiles[i]).map(tile=>[sourceTileKey(tile),tile]));
    const combleuxWater=combleuxTiles.some((tile,i)=>tile!==basinTiles[i]);
    const bionneStreams=completeTiles.some(tile=>tile.bionneStreamRevision);
    // Keep only hydro features in the large profile context. Landcover/use of
    // neighbouring source tiles remains in the shared LRU, not in every recipe.
    const tiles=completeTiles.map(t=>{const features=t.features.filter(f=>['water','waterway'].includes(f.attributes.layer));return {...t,features,pointCount:features.reduce((s,f)=>s+f.paths.reduce((n,p)=>n+p.length,0),0)};});
    const baseGraph=buildRoadGraph(data.tiles);
    const graphContext=surveyUsed ? surveyBasinCrossing(baseGraph) : baseGraph;
    const geometry=reconcilePondRoadEdges(graphContext,prepareHydroWaterGeometries(tiles));
    const ownerIndex=tiles.findIndex(t=>t.x===x&&t.y===y);
    if(ownerIndex<0)throw new Error('HYDRO_CONTEXT_INCOMPLETE');
    const loireCurrent=geometry[ownerIndex].loireCurrent;
    const reads=readset([...tiles.map(t=>({layer:'vector',tile:`${t.z}/${t.x}/${t.y}`,sha256:t.digest})),
      ...raw.evidence.filter(e=>e.layer==='elevation').map(e=>({layer:'elevation',tile:e.tile,sha256:e.sha256}))]);
    const revision=await digest([HYDRO_POLICY,key,reads,...raw.surveys.map(survey=>survey.id),
      ...new Set(data.tiles.map(tile=>tile.trailSurveyRevision).filter(Boolean)),
      ...(loireCurrent?[LOIRE_CURRENT_REVISION]:[]),
      ...(combleuxWater?[COMBLEUX_WATER_REVISION]:[]),
      ...(bionneStreams?[BIONNE_STREAM_REVISION]:[]),
      ...(engineering?[REAL_ENGINEERING_VERSION]:[])]);abort(signal);
    const profile=buildWaterSurfaceProfile(tiles,geometry,raw.source,revision,surveyUsed ? surveyedBasin : undefined);
    let source=new HydroConditionedElevationSource(raw.source,profile);
    const quaySource=withQuayWaterlines(raw.source,source);
    const region=regionFromProfile(geometry[ownerIndex],profile,tiles.map(t=>t.sourceKey));
    const localGraph=retainHydroRoadContext(graphContext,regionId,22);
    const crossings=deferHydroCrossings(localGraph,geometry),graph=crossings.graph;
    const field=engineering?buildRealEngineeringRegion(regionId,graph,raw.source,revision):null;
    const bridgeSurvey=surveyedBridges(raw.source,graphContext);
    let bridges=buildBridgeProfiles(bridgeSurvey.graph,source,profile,regionId);
    let roadCut=null;
    const candidateCut=buildDryRoadCuts(graphContext,source,bridges);
    if(candidateCut.cutCount){
      const cutRaw={...raw.source,heightAt:position=>meters(raw.source.heightAt(position)-candidateCut.loweringAt(position))};
      const cutSource=new HydroConditionedElevationSource(cutRaw,profile);
      const revised=new Map(buildBridgeProfiles(bridgeSurvey.graph,cutSource,profile,regionId,candidateCut.bridgeKeys).map(bridge=>[bridge.key,bridge]));
      // Adopt excavation and both levels together, with the original bridge topology intact.
      if([...candidateCut.bridgeKeys].every(key=>revised.has(key))){
        roadCut=candidateCut;source=cutSource;
        bridges=bridges.map(bridge=>roadCut.bridgeKeys.has(bridge.key)?revised.get(bridge.key):bridge);
      }
    }
    let withRamps=bridges;
    try{withRamps=attachBridgeRamps(bridges,graphContext,source,roadCut?.bridgeKeys);}catch(error){
      if(!(error instanceof RangeError)&&!['HYDRO_CONTEXT_INCOMPLETE','RASTER_SAMPLE_UNAVAILABLE'].includes(error.message))throw error;
    }
    const bridgeCandidates=bridgesForRegion([...withRamps,...bridgeSurvey.profiles],regionId);
    // Geometry, numeric views, decoded DEM and nodal cache are all charged.
    const pointCount=geometry.reduce((s,g)=>s+g.primitives.reduce((n,p)=>n+p.polygon.length,0),0);
    const owner=completeTiles[ownerIndex];
    const footprintTile=includeBuildings?data.tiles.find(t=>t.x===x&&t.y===y):null;
    const crossingsPoints=includeBuildings?data.tiles.flatMap(t=>t.crossings||[]):[];
    const dressingFeatures=footprintTile?.dressingFeatures||[];
    const engineeringBytes=field?field.diagnostics.segments*256+field.diagnostics.indexReferences*16+262144:0;
    const surveyedBytes=[...surveyedWater.values()].reduce((sum,t)=>sum+(t===owner?0:t.features.filter(f=>f.openWater||f.surveyedCurrent)
      .reduce((n,f)=>n+f.paths.reduce((p,path)=>p+path.length*192,0),0)),0);
    const quayBytes=(quaySource.quayWalls??[]).reduce((sum,wall)=>sum+128+wall.stations.length*112,0);
    const baseBytes=(raw.decodedHeightBytes||0)+region.levels.byteLength+pointCount*256+tiles.reduce((s,t)=>s+t.pointCount*192,0)+owner.pointCount*192+graph.edges.length*1200+graph.nodes.length*256+786432+engineeringBytes+surveyedBytes+quayBytes+
      crossingsPoints.length*128+(footprintTile?.structureBytes||0)+(roadCut?.bytes||0);
    const bridgeBytes=bridgeCandidates.reduce((sum,b)=>sum+512+b.stations.length*96+b.supports.length*112+
      (b.rampSourceKeys?.reduce((bytes,key)=>bytes+key.length*2+32,0)||0),0);
    const eligibleBridges=baseBytes+bridgeBytes<=WATER_LIMITS.regionBytes?bridgeCandidates:[];
    const {profiles:bridgeProfiles,attributions:bridgeAttributions}=await resolveRegionalBridgeStyles(eligibleBridges,this.regional,signal);
    const rampEdges=new Set(bridgeProfiles.flatMap(bridge=>bridge.rampSourceKeys||[]));
    const surfaceGraph=rampEdges.size?{...graph,edges:graph.edges.filter(edge=>!rampEdges.has(edge.key))}:graph;
    const orleansArc=orleansSiteEnabled&&includeBuildings&&stationReliefTouches(raw.evidence)
      ? await import('../regional/sites/orleans/place-arc.mjs') : undefined;
    const arcDatum=orleansArc?.placeArcDatum(raw.source,regionId);
    const drapedGraph=arcDatum===undefined?surfaceGraph:orleansArc.placeArcDrapedRoads(surfaceGraph);
    const bridgeEstimate=baseBytes+(bridgeProfiles.length?bridgeBytes:0);
    const wallCandidates=[...planRetainingWalls(bridgeProfiles,graphContext,source,roadCut?.shoulders),
      ...loireQuaysInCell(quaySource,regionId)];
    const wallBytes=wallCandidates.reduce((bytes,wall)=>bytes+128+wall.key.length*2+wall.stations.length*96,0);
    const retainingWalls=bridgeEstimate+wallBytes<=WATER_LIMITS.regionBytes?wallCandidates:[];
    const expandedAccess=includeBuildings ? retainHydroRoadContext(graphContext,regionId,110) : undefined;
    const barrierPaths=includeBuildings ? facadeBarriers(data.tiles) : [];
    const accessBytes=(expandedAccess?.edges.length??0)*144+(expandedAccess?.nodes.length??0)*144+
      barrierPaths.reduce((sum,path)=>sum+48+path.length*40,0);
    const withWalls=bridgeEstimate+(retainingWalls.length?wallBytes:0);
    const keepAccess=withWalls+accessBytes+(footprintTile?.buildingBytes??0)<=WATER_LIMITS.regionBytes;
    const estimate=withWalls+(keepAccess?accessBytes:0);
    const buildingFootprints=estimate+(footprintTile?.buildingBytes||0)<=WATER_LIMITS.regionBytes?playableVolumes(footprintTile):[];
    const buildingsBytes=buildingFootprints.length?(footprintTile?.buildingBytes||0):0;
    const scale=2**z;
    const localBasins=profile.footprints.filter(f=>f.kind==='COMPACT_STANDING_WATER'&&f.core[0]*scale===x&&f.core[1]*scale===y);
    const inferred=buildingFootprints.length?inferUrbanGround(buildingFootprints,graph,localBasins).filter(area=>area.rings.every(ring=>
      ring.every(([u,v])=>u*scale>=x&&u*scale<=x+1&&v*scale>=y&&v*scale<=y+1))):[];
    const inferredBytes=inferred.reduce((sum,area)=>sum+128+area.rings.reduce((bytes,ring)=>bytes+ring.length*48,0),0);
    const keepInferred=estimate+buildingsBytes+inferredBytes<=WATER_LIMITS.regionBytes;
    const landscape=await landscapeTask;
    await parcelsTask;
    const cadastre=includeBuildings ? catalogParcelContext(regionId) : null;
    const requiredBytes=estimate+buildingsBytes+(keepInferred?inferredBytes:0), visualBytes=waterVisualContextBytes(region.geometry);
    const keepWaterVisuals=requiredBytes+visualBytes<=WATER_LIMITS.regionBytes;
    const streetGroundBytes=footprintTile?.streetGroundBytes??0;
    const keepStreetGround=streetGroundBytes>0&&requiredBytes+(keepWaterVisuals?visualBytes:0)+streetGroundBytes<=WATER_LIMITS.regionBytes;
    const retainedBytes=requiredBytes+(keepWaterVisuals?visualBytes:0)+(keepStreetGround?streetGroundBytes:0);
    const parkingBytes=footprintTile?.parkingRowsBytes??0;
    const keepParking=parkingBytes>0&&(!streetGroundBytes||keepStreetGround)&&retainedBytes+parkingBytes<=WATER_LIMITS.regionBytes;
    const traffic=includeBuildings ? placeTrafficControls(graph,regionId,data.tiles.flatMap(t=>t.controls??[])) : [];
    const trafficBytes=traffic.reduce((sum,item)=>sum+144+item.id.length*2+item.locations.length*40,0);
    const keepTraffic=retainedBytes+(keepParking?parkingBytes:0)+trafficBytes<=WATER_LIMITS.regionBytes;
    const storedBytes=retainedBytes+(keepParking?parkingBytes:0)+(keepTraffic?trafficBytes:0);
    const plazas=keepStreetGround ? mappedPedestrianPlazas(footprintTile.streetGround) : [];
    const mappedEntrances=buildingFootprints.some(building=>building.mappedEntrances?.length);
    const adjacent=buildingFootprints.length ? data.tiles.flatMap(tile=>tile===footprintTile?[]:tile.buildings??[]) : [];
    const plazaNeighbours=buildingFootprints.length&&(plazas.length||mappedEntrances) ? plazaNeighbourFootprints(
      keepStreetGround?footprintTile.streetGround:[],adjacent,
      Math.min(128*1024,WATER_LIMITS.regionBytes-storedBytes),buildingFootprints) : null;
    const approachNeighbours=residentialApproachNeighbours({z,x,y},buildingFootprints,adjacent,
      Math.min(64*1024,WATER_LIMITS.regionBytes-storedBytes-(plazaNeighbours?.bytes??0)));
    let estimatedBytes=storedBytes+(plazaNeighbours?.bytes??0)+(approachNeighbours?.bytes??0);
    const fenceNeighbours=fenceNeighbourFootprints({z,x,y},adjacent,
      Math.min(48*1024,WATER_LIMITS.regionBytes-estimatedBytes));
    estimatedBytes+=fenceNeighbours?.bytes??0;
    const underpasses=[];
    if(includeBuildings&&WATER_LIMITS.regionBytes-estimatedBytes>=4096){
      const observed=arcDatum===undefined?undefined:orleansArc.placeArcRoadObservations;
      for(const passage of bridgesForRegion(buildMappedUnderpasses(graphContext,source,profile,regionId,observed),regionId)){
        const bytes=512+passage.key.length*2+passage.stations.length*96;
        if(estimatedBytes+bytes>WATER_LIMITS.regionBytes)continue;
        estimatedBytes+=bytes;
        underpasses.push(passage);
      }
    }
    const largeBuildings=[];
    if(includeBuildings&&arcDatum===undefined&&WATER_LIMITS.regionBytes-estimatedBytes>=4096){
      for(const shell of prepareLargeBuildingShells(data.tiles,regionId,graphContext,raw.source,profile.footprints)){
        if(estimatedBytes+shell.bytes>WATER_LIMITS.regionBytes)continue;
        largeBuildings.push(shell);
        estimatedBytes+=shell.bytes;
      }
    }
    const visualRegion=keepWaterVisuals ? region : {...region,geometry:{...region.geometry,visualAxes:[],visualBanks:[]}};
    const result={key,revision,reads,source,raw:raw.source,quaySource,relief,roadCut,region:visualRegion,profile,graph,drapedGraph,field,orleansArc,
      bridgeProfiles:underpasses.length?[...bridgeProfiles,...underpasses]:bridgeProfiles,retainingWalls,tiles:[owner],deferredStructures:crossings.deferredStructures,
      basinSurvey:surveyUsed,surveyedWater,elevationSurveys:raw.surveys,
      buildingFootprints,largeBuildings,crossingPoints:crossingsPoints,dressingFeatures,landscape,inferredGround:keepInferred?inferred:[],
      accessRoadGraph:keepAccess?expandedAccess:undefined, accessBarriers:keepAccess?barrierPaths:[], cadastre,
      streetGround:keepStreetGround?footprintTile.streetGround:[],
      mappedPlazas:plazaNeighbours?plazas:[],plazaNeighbours:plazaNeighbours?.footprints??[],
      approachNeighbours:approachNeighbours?.footprints??[],
      fenceNeighbours:fenceNeighbours?.footprints??[],
      allowMappedEntrances:!!plazaNeighbours,
      parkingRows:keepParking?footprintTile.parkingRows:[],
      traffic:keepTraffic?traffic:[],
      attributions:[...new Set([...raw.attributions,data.attribution,...bridgeAttributions,...(landscape?[landscape.credit]:[]),
        ...(cadastre?.attributions??[]),
        ...(loireCurrent&&keepWaterVisuals?[LOIRE_CURRENT_CREDIT]:[]),...(surveyUsed?[BASIN_SURVEY_CREDIT]:[]),
        ...(combleuxWater?[LOIRE_QUAYS_CREDIT]:[]),...(bionneStreams?[BIONNE_STREAM_CREDIT]:[])])],
      estimatedBytes};
    abort(signal);if(!this.regions.set(cacheKey,result,result.estimatedBytes))throw new Error('HYDRO_REGION_BUDGET');this.built++;
    return result;
  }
  /** Borrow the snapshots already resident in the worker. A missed cache entry
   * leaves the sector's relief visible until another terrain job reads it. */
  sceneryContext(job,{buildingsOnly=false}={}) {
    const {id,cacheKey}=regionAddress(job.id,job.visuals===true,job.engineering===true);
    const region=this.regions.get(cacheKey), cache=this.roads.cache;
    if(!region||!cache)return null;
    const dem=region.relief.evidence.filter(entry=>entry.layer==='elevation');
    const vectors=new Map(region.reads.filter(entry=>entry.layer==='vector').map(entry=>[entry.tile,entry.sha256]));
    const sourceScale=2**(job.id.level-id.level),period=2**id.level;
    const centerX=(job.id.x+.5)/sourceScale,centerY=(job.id.y+.5)/sourceScale;
    const distance=({x,y})=>{
      const dx=x+.5-centerX;
      return Math.hypot(dx-Math.round(dx/period)*period,y+.5-centerY);
    };
    const readRawTile=key=>{
      const decoded=cache.peek(`${key}:${Number(job.visuals===true)}`);
      if(!decoded||decoded.digest!==vectors.get(key))return null;
      const environment=region.surveyedWater.get(key)??applyBasinSurvey(decoded.environment);
      return environment===decoded.environment?decoded:{...decoded,environment};
    };
    const tiles=planRoadTiles([id],id.level).sort((a,b)=>distance(a)-distance(b));
    let stitched, facadeContext;
    const readTile=key=>{
      const decoded=readRawTile(key);
      if(!decoded||!job.visuals)return decoded;
      if(!stitched){
        const available=tiles.map(tile=>readRawTile(sourceTileKey(tile))).filter(Boolean);
        const joined=stitchBuildingTiles(available);
        stitched=new Map(joined.map(tile=>[sourceTileKey(tile),tile.buildings??[]]));
        if(!buildingsOnly&&joined.some(tile=>tile.buildings?.length))facadeContext={
          roadGraph:buildRoadGraph(available),accessBarriers:facadeBarriers(available),
          footprints:joined.flatMap(tile=>tile.buildings??[])};
      }
      const buildings=stitched.get(key);
      return buildings?{...decoded,buildings,facadeContext}:decoded;
    };
    const sectors=tiles.flatMap(tile=>{
      const key=sourceTileKey(tile), vector=vectors.get(key);
      const elevation=dem.find(entry=>{
        const [level,x,y]=entry.tile.split('/').map(Number),scale=2**(id.level-level);
        return Math.floor(tile.x/scale)===x&&Math.floor(tile.y/scale)===y;
      });
      if(!vector||!elevation)return [];
      const landscapeRevision=region.landscape?.revisionAt({level:tile.z,x:tile.x,y:tile.y});
      const surveyRevision=landscapeRevision ? `/${landscapeRevision}` : '';
      const decoded=cache.peek(`${key}:${Number(job.visuals===true)}`);
      const visualRevisions=[decoded?.roofSurveyRevision,decoded?.trailSurveyRevision].filter(Boolean).map(revision=>`/${revision}`).join('');
      const elevationSurvey=region.elevationSurveys.filter(survey=>survey.touches([elevation]))
        .map(survey=>`/${survey.id}`).join('');
      const waterTile=region.surveyedWater.get(key);
      const waterSurvey=[waterTile?.surveyedWaterBounds&&COMBLEUX_WATER_REVISION,waterTile?.bionneStreamRevision]
        .filter(Boolean).map(revision=>`/${revision}`).join('');
      const streetSurvey=job.visuals&&royaleAvignonStreet({level:tile.z,x:tile.x,y:tile.y})?`/${ROYALE_AVIGNON_REVISION}`:'';
      const outlines=cachedStreetSurvey({level:tile.z,x:tile.x,y:tile.y});
      const revision=`${HYDRO_VERSION}/${LAND_COVER_VERSION}/${vector}/${elevation.sha256}${surveyRevision}${elevationSurvey}${visualRevisions}${waterSurvey}${streetSurvey}${outlines?"/"+STREET_SURVEY_VERSION:""}`;
      return [{key,revision,elevation,tile:()=>readTile(key)}];
    });
    return {source:region.quaySource,attributions:region.attributions,profile:region.profile,landscape:region.landscape,
      bridges:()=>this.previewBridges(region,()=>tiles.map(tile=>readRawTile(sourceTileKey(tile)))),sectors};
  }
  previewBridges(region,readTiles){
    const hit=this.sceneryBridges.get(region.revision);
    if(hit)return hit;
    const elevated=region.bridgeProfiles.filter(profile=>profile.attributes.structure!=='tunnel');
    try{
      const tiles=readTiles();
      if(tiles.some(tile=>!tile))return elevated;
      // Borrow the whole warm context so that a bridge in an adjacent sector
      // does not depend on the player crossing into that sector first.
      const available=tiles.some(tile=>tile.features.some(feature=>feature.attributes.structure==='bridge'));
      const graph=available?buildRoadGraph(tiles):null;
      const survey=graph?surveyedBridges(region.raw,region.basinSurvey?surveyBasinCrossing(graph):graph):null;
      const profiles=survey?[...buildBridgeProfiles(survey.graph,region.source,region.profile),...survey.profiles]:[];
      const merged=new Map([...profiles,...elevated].map(bridge=>[bridge.key,bridge]));
      const preview=[...merged.values()].map(({widthMeters,thicknessMeters,stations,masonryVault,spanStartMeters,spanEndMeters})=>({
        widthMeters,thicknessMeters,stations:stations.map(({u,v,heightMeters,distanceMeters})=>({u,v,heightMeters,distanceMeters})),
        ...(masonryVault?{masonryVault,spanStartMeters,spanEndMeters}:{}),
      }));
      const bytes=512+preview.reduce((sum,bridge)=>sum+128+bridge.stations.length*80,0);
      this.sceneryBridges.set(region.revision,preview,bytes);
      return preview;
    }catch{return elevated;}
  }
  async build(job,signal,consume,onRelief,fitBundle,onRegionReady) {
    abort(signal);
    if(job.source!=='mapbox'||job.allowPreview!==true||job.hydro!==true)throw new Error('HYDRO_PREVIEW_CONTRACT');
    if(![19,21].includes(job.id.level)||job.subdivisions!==32)throw new Error('HYDRO_RESOLUTION_REQUIRED');
    this.useToken(job.token);
    const surveyTask=loadStreetSurvey(job.id);
    const start=performance.now(),r=await this.region(job.id,job.token,signal,consume,job.visuals===true,job.engineering===true,onRelief,job.earlyRelief===true);
    onRegionReady?.(performance.now()-start);
    let maxDeltaMeters=0,engineeredSamples=0;
    const engineeredHeight=(position,track)=>{
      const hydro=r.source.sample(position),owner=engineeringRegionAt(position);
      if(owner.x!==r.field.id.x||owner.y!==r.field.id.y||hydro.island||hydro.alpha>=.5||r.roadCut?.loweringAt(position)>0)return meters(hydro.heightMeters);
      // Keep the water envelope and its mesh support unchanged. The road
      // region's own collar tapers its contribution to zero on recipe seams.
      const delta=r.field.sample(position).deltaMeters*smoothQuintic(1-2*hydro.alpha);
      if(track){
        if(Math.abs(delta)>1e-6)engineeredSamples++;
        maxDeltaMeters=Math.max(maxDeltaMeters,Math.abs(delta));
      }
      return meters(hydro.heightMeters+delta);
    };
    const source=r.field?{...r.source,heightAt:position=>engineeredHeight(position,true)}:r.source;
    const orleansArc=job.visuals ? r.orleansArc : undefined;
    const arcDatum=orleansArc?.placeArcDatum(r.raw,job.id);
    const arcCell=arcDatum===undefined?undefined:orleansArc.placeArcCell(job.id,arcDatum);
    // Keep the original survey grid when hydrology left every sample
    // untouched. Include the halo so a neighbouring shore cannot be missed.
    let unchanged=!r.field&&!r.roadCut;
    const gridSource=unchanged ? {...source,heightAt:position=>{
      const sample=r.source.sample(position);
      if(!Object.is(sample.heightMeters,sample.rawHeightMeters))unchanged=false;
      return sample.heightMeters;
    }} : source;
    const sampler=new TerrainSampler(gridSource,undefined,{allowUnresolvedDatumPreview:true});
    let packet;try{packet=buildTerrainCell(job.id,sampler,32);}finally{sampler.clear();}
    abort(signal);
    const openWaterTriangles=r.region.geometry.basins.length?[]:null;
    const standing=r.profile.footprints.some(f=>f.kind==='CLOSED_STANDING_WATER');
    const roads=r.profile.footprints.some(f=>roadBank(f.kind))?shoreRoads(r.graph,job.id,standing):[];
    const compactBasins=r.profile.footprints.some(f=>f.kind==='COMPACT_STANDING_WATER');
    const cellScale=2**job.id.level;
    const islandBed=r.source.islandBedSupport(job.id.x/cellScale,job.id.y/cellScale,
      (job.id.x+1)/cellScale,(job.id.y+1)/cellScale);
    const quayShoulder=surveyedQuayShoulder(job.id,packet.subdivisions,r.retainingWalls);
    const stoneGrade=r.elevationSurveys.some(survey=>survey.id.startsWith('combleux-lidar/'))?surveyedStoneBankGrade(job.id):null;
    const naturalGrade=r.elevationSurveys.some(survey=>survey.touches===ivoirieReliefTouches)?surveyedIvoirieBankGrade(job.id):null;
    const shoulders=[quayShoulder,stoneGrade,naturalGrade].filter(Boolean);
    const restoreShoulder=shoulders.length?(u,v,base,observed)=>
      shoulders.reduce((height,grade)=>Math.max(height,grade(u,v,base,observed)),base):null;
    const restoreBanks=roads.length>0||compactBasins||restoreShoulder!==null;
    const reuseGrid=unchanged&&!islandBed&&!restoreShoulder;
    // Heights are transferred separately, positions stay private to the proofs.
    const rawHeightsMeters=reuseGrid?packet.heightsMeters.slice():new Float64Array(packet.heightsMeters.length);
    const rawPositions=reuseGrid?packet.positions:new Float32Array(packet.positions.length);
    const dryPositions=!reuseGrid&&(restoreBanks||islandBed)?packet.positions.slice():null;
    const islandRim=islandBed?{
      vertices:new Set(),dryPositions:r.roadCut?new Float32Array(packet.positions.length):rawPositions,
    }:null;
    let bedPositions=packet.positions;
    let maxLoweringMeters=0,modifiedSamples=0,restoredSamples=0;
    const scale=2**(job.id.level+5);
    const localAt=(position,height)=>ecefToThreeLocal(geodeticToEcef(geodeticRadians(position.longitudeRad,position.latitudeRad,
      meters(height))),packet.anchor);
    const restoreAt=(u,v,base,rawHeight,cutHeight,sample)=>{
      if(!sample||cutHeight-sample.heightMeters<=1e-7)return null;
      const compact=sample.kind==='COMPACT_STANDING_WATER';
      const influence=compact?1:roadBank(sample.kind)?roadInfluence(u,v,roads,metricAt([u,v]),sample.kind==='CLOSED_STANDING_WATER'):0;
      if(influence<=0)return null;
      const target=cutHeight<rawHeight||compact&&r.field ? base+(cutHeight-sample.heightMeters) : rawHeight;
      return {influence,target};
    };
    if(!reuseGrid)for(let y=0;y<=32;y++)for(let x=0;x<=32;x++){
      const u=(job.id.x*32+x)/scale,v=(job.id.y*32+y)/scale,g=unprojectMercator({u,v}),i=y*33+x;
      const position=geodeticRadians(g.longitudeRad,g.latitudeRad,meters(0));
      rawHeightsMeters[i]=r.raw.heightAt(position);
      rawPositions.set(ecefToThreeLocal(geodeticToEcef(geodeticRadians(g.longitudeRad,g.latitudeRad,meters(rawHeightsMeters[i]))),packet.anchor),i*3);
      const cutHeight=rawHeightsMeters[i]-(r.roadCut?.loweringAt(position)??0);
      if(islandRim&&r.roadCut){
        const top=geodeticRadians(g.longitudeRad,g.latitudeRad,meters(cutHeight));
        islandRim.dryPositions.set(ecefToThreeLocal(geodeticToEcef(top),packet.anchor),i*3);
      }
      const lowered=cutHeight-packet.heightsMeters[i]>1e-7;
      const sample=r.field||restoreBanks&&lowered?r.source.sampleUV(u,v,cutHeight):null;
      const d=cutHeight-(sample?.heightMeters??packet.heightsMeters[i]);maxLoweringMeters=Math.max(maxLoweringMeters,d);if(d>1e-7)modifiedSamples++;
      const supportedHeight=lowered?undefined:islandBed?.(u,v,cutHeight);
      if(supportedHeight!==undefined&&supportedHeight<packet.heightsMeters[i]-1e-7){
        if(bedPositions===packet.positions)bedPositions=packet.positions.slice();
        const point=geodeticRadians(g.longitudeRad,g.latitudeRad,meters(supportedHeight));
        bedPositions.set(ecefToThreeLocal(geodeticToEcef(point),packet.anchor),i*3);
        maxLoweringMeters=Math.max(maxLoweringMeters,cutHeight-supportedHeight);
        if(d<=1e-7)modifiedSamples++;
        islandRim.vertices.add(i);
        restoredSamples++;
      }
      if(dryPositions){
        const base=packet.heightsMeters[i],rawHeight=rawHeightsMeters[i];
        const restoration=restoreAt(u,v,base,rawHeight,cutHeight,sample);
        let dryHeight=base;
        if(restoration){
          const {influence,target}=restoration;
          const dryTop=target!==rawHeight?localAt(position,target):null;
          for(let axis=0;axis<3;axis++){
            const k=i*3+axis;
            dryPositions[k]+=influence*((dryTop?.[axis]??rawPositions[k])-dryPositions[k]);
          }
          dryHeight+=influence*(target-base);
          restoredSamples++;
        }
        const shoulder=restoreShoulder?.(u,v,dryHeight,cutHeight)??dryHeight;
        if(shoulder>dryHeight+1e-7){
          dryPositions.set(localAt(position,shoulder),i*3);
          restoredSamples++;
        }
      }
    }
    const faces=[];
    let openWaterTriangleCount=0;
    const water=buildWaterSurface(r.region,packet,r.reads,{hydroRevision:r.revision,
      ...(restoredSamples?{onFace:(points,ids)=>faces.push(shoreFace(packet,points,ids))}:{}),
      ...(openWaterTriangles?{onTriangle:isOpenWater=>{
        openWaterTriangles.push(isOpenWater);
        if(isOpenWater)openWaterTriangleCount++;
      }}:{})});
    if(!openWaterTriangles)openWaterTriangleCount=water.triangleCount;
    const bed=bedPositions===packet.positions?packet:{...packet,positions:bedPositions};
    const certificate=certifyHydroTriangles(bed,water);
    if(!certificate.passed)throw new Error('HYDRO_TRIANGLE_CONFLICT');
    const rawCertificate=certifyHydroTriangles({...packet,positions:rawPositions},water,openWaterTriangles??undefined);
    const maxWaterAboveRawTerrainMeters=rawCertificate.maxWaterAboveTerrainMeters;
    const maxOpenWaterAboveRawTerrainMeters=openWaterTriangles?rawCertificate.maxOpenWaterAboveTerrainMeters:maxWaterAboveRawTerrainMeters;
    // Closed standing bodies may have a genuinely lower interior DEM. Their
    // bank envelope (not their bottom) constrains the level. Other bodies must
    // not introduce positive water-over-raw gaps; confirm the rendered result.
    if(openWaterTriangleCount>0 && (!Number.isFinite(maxOpenWaterAboveRawTerrainMeters) || maxOpenWaterAboveRawTerrainMeters>HYDRO_POLICY.numericalToleranceMeters))
      throw new Error('HYDRO_WATER_ABOVE_RAW_TERRAIN');
    // Ground, water and elevated bridges own separate surfaces. Ambiguous
    // crossings remain deferred until a source provides a bridge trace.
    const deferredStructures=r.deferredStructures;
    const haloPoint=(x,y,island=false)=>{
      const u=(job.id.x*32+x)/scale,v=Math.max(0,Math.min(1,(job.id.y*32+y)/scale));
      const {longitudeRad,latitudeRad}=unprojectMercator({u:u-Math.floor(u),v});
      const position=geodeticRadians(longitudeRad,latitudeRad,meters(0));
      const raw=r.raw.heightAt(position),cut=raw-(r.roadCut?.loweringAt(position)??0);
      if(island)return localAt(position,cut);
      const base=r.field?engineeredHeight(position,false):source.heightAt(position);
      const sample=r.field||restoreBanks&&cut-base>1e-7?r.source.sampleUV(u,v,cut):null;
      const restoration=restoreAt(u,v,base,raw,cut,sample);
      const dry=restoration?base+(restoration.target-base)*restoration.influence:base;
      return localAt(position,restoreShoulder?.(u,v,dry,cut)??dry);
    };
    const dryNormals=restoredSamples?restoredShoreNormals(packet,dryPositions,haloPoint):packet.normals;
    if(islandRim?.vertices.size)islandRim.normals=restoredShoreNormals(packet,islandRim.dryPositions,(x,y)=>haloPoint(x,y,true));
    const shore=restoredSamples?cutShore(packet,water,faces,dryPositions,
      mappedBanks(packet,r.profile.footprints,r.region),bedPositions,islandRim,dryNormals):null;
    const shoreProof=shore&&water.triangleCount?certifyHydroTriangles({
      ...shore.packet,indices:shore.packet.indices.subarray(0,shore.packet.wallStart),
    },water,undefined,shore.contacts):null;
    if(shoreProof&&!shoreProof.passed)throw Error('HYDRO_SHORE_INTERSECTION');
    const roadTerrain=shore?{...packet,positions:dryPositions}:bed;
    const bridgeProfiles=job.bridgeOpen===true?r.bridgeProfiles.map(profile=>['lift','bascule'].includes(profile.structuralStyle)
      ? {...profile,openFraction:1} : profile):r.bridgeProfiles;
    const royaleStreet=job.visuals?royaleAvignonStreet(job.id):undefined;
    const pack=await surveyTask;
    abort(signal);
    // Keep both ends and the ramp of an offset crossing across cell seams.
    const crossings=job.streetDetails||job.visuals ? collectRoadCrossings(r.graph,job.id,r.crossingPoints,royaleStreet?.crossings,pack?26:0) : [];
    const placeArc=arcCell&&orleansArc.preparePlaceArc(roadTerrain,r.raw,arcDatum,arcCell);
    const arcRoads=arcCell?.roads;
    const bridges=prepareBridgeMeshes(roadTerrain,arcRoads?[...bridgeProfiles,...arcRoads.profiles]:bridgeProfiles,
      {cutGround:true,crossings});
    const baseGround=shore?.packet??bed;
    const ground=cutTerrainForRoads(baseGround,[...bridges.terrainContacts,...(placeArc?.contacts??[])],water,placeArc?.preserveGrade);
    const groundProof=ground!==baseGround&&water.triangleCount?certifyHydroTriangles({
      ...ground,indices:ground.indices.subarray(0,ground.wallStart),
    },water,undefined,shore?.contacts??[]):null;
    if(groundProof&&!groundProof.passed)throw Error('HYDRO_ROAD_CONTACT_CONFLICT');
    const layout=streetLayout(pack,job.id,crossings,job.streetDetails);
    const manhattan=inManhattan((job.id.x+.5)/cellScale,(job.id.y+.5)/cellScale);
    const buildRoads=street=>{
      const roads=buildRoadSurface(r.drapedGraph,roadTerrain,shore?.dryPanels,street,bridges.contacts);
      const walls=arcRoads?[...r.retainingWalls,...arcRoads.walls]:r.retainingWalls;
      const structured=appendRetainingWalls(bridges.appendTo(roads),roadTerrain,walls);
      const result=placeArc ? placeArc.appendTo(structured) : appendLargeBuildingShells(structured,roadTerrain,r.largeBuildings);
      if(street?.surveyed&&result.walkableIndices.length>COLLISION.maxWalkableTrianglesPerCell*3)
        throw Error('ROAD_STREET_COLLISION_BUDGET');
      return result;
    };
    const settFrontages=r.streetGround.filter(area=>area.stoneSetts).map(area=>area.rings[0]);
    const roadAndColliderBudgetBytes=layout?760000:550000;
    let roadSurface;
    if(layout)try{
      roadSurface=buildRoads({streetDetails:true,paintOnly:true,crossings:layout.marks,
        surveyed:layout.primitives,roadAndColliderBudgetBytes});
    }catch(error){if(!/^(ROAD|BRIDGE)_[A-Z_]+_BUDGET$/.test(error.message))throw error;}
    if(!roadSurface&&job.streetDetails&&!layout)try{
      const frontageAreas=r.streetGround.filter(area=>area.streetFrontage).map(area=>area.rings[0]);
      const detailed=buildRoads({streetDetails:true,crossings,frontageAreas,settFrontages,denseSidewalks:manhattan,
        levelRoadAreas:royaleStreet?.levelRoadAreas,
        roadAndColliderBudgetBytes:manhattan ? roadAndColliderBudgetBytes : undefined});
      // Keep enough headroom for the paired collider and the hydro cohort.
      // The surveyed corridor keeps connected sidewalks when its complete packet fits.
      if(royaleStreet||roadSurfaceBytes(detailed)+detailed.walkableIndices.length*20<roadAndColliderBudgetBytes)roadSurface=detailed;
    }catch(error){if(!/^(ROAD|BRIDGE)_[A-Z_]+_BUDGET$/.test(error.message))throw error;}
    const buildPaintedRoads=()=>{
      if(layout)try{
        const flat=streetLayout(pack,job.id,crossings,false);
        return buildRoads({streetDetails:true,paintOnly:true,crossings:flat.marks,surveyed:flat.primitives,
          roadAndColliderBudgetBytes});
      }catch(error){if(!/^(ROAD|BRIDGE)_[A-Z_]+_BUDGET$/.test(error.message))throw error;}
      return buildRoads(crossings.length?{streetDetails:true,paintOnly:true,crossings}:undefined);
    };
    if(!roadSurface&&!layout&&settFrontages.length)try{
      roadSurface=buildRoads({streetDetails:true,paintOnly:true,crossings,settFrontages});
    }catch(error){if(!/^(ROAD|BRIDGE)_[A-Z_]+_BUDGET$/.test(error.message))throw error;}
    roadSurface??=buildPaintedRoads();
    const owner=r.tiles.find(t=>t.x===r.region.x&&t.y===r.region.y);
    const environmentCell=clipEnvironmentCell([owner],job.id);
    const environment=buildEnvironmentPacket([owner],packet,environmentCell);
    const bridgeState=r.bridgeProfiles.map(p=>[p.key,p.structuralStyle,job.bridgeOpen===true&&['lift','bascule'].includes(p.structuralStyle)]);
    const landscape=r.landscape?.intersects(job.id)?r.landscape:null;
    // Probe is used only for spawn and always queried from the SAME derived view.
    let probeHeight=job.probe?Number(source.heightAt(job.probe)):null;
    if(job.probe&&shore){
      const sample=r.source.sample(job.probe);
      const {longitudeRad,latitudeRad}=job.probe;
      const u=(longitudeRad/Math.PI+1)/2,v=(1-Math.asinh(Math.tan(latitudeRad))/Math.PI)/2;
      const basin=sample.kind==='COMPACT_STANDING_WATER'||sample.kind==='CLOSED_STANDING_WATER';
      const dry=sample.distanceToShoreMeters<0||basin&&!isOnWaterGeometry(r.region.geometry,u,v);
      if(dry&&sample.kind==='COMPACT_STANDING_WATER'){
        probeHeight+=sample.rawHeightMeters-sample.heightMeters;
      }else if(dry&&roadBank(sample.kind)){
        const grade=sample.rawHeightMeters-(r.roadCut?.loweringAt(job.probe)??0);
        probeHeight+=roadInfluence(u,v,roads,metricAt([u,v]),sample.kind==='CLOSED_STANDING_WATER')*(grade-probeHeight);
      }
      if(restoreShoulder&&!isOnWaterGeometry(r.region.geometry,u,v)){
        const grade=sample.rawHeightMeters-(r.roadCut?.loweringAt(job.probe)??0);
        probeHeight=restoreShoulder(u,v,probeHeight,grade);
      }
    }
    let buildings=null,regional=null;
    if(job.visuals&&this.regional.base)try{
      const data=await this.regional.load(job.id,AbortSignal.any([signal,AbortSignal.timeout(5000)]));
      if(data)regional=regionalAssembly(data,job.id);
    }catch{abort(signal);}
    const catalog=catalogLandCover(job.id);
    const localParcels=[...(regional?.parcels??[]),...catalogParcelContext(job.id,.06/2**job.id.level).parcels];
    const footprints=withSurveyedPublicEntrances(regional?.mergeBuildings(r.buildingFootprints)??r.buildingFootprints,semoySchoolEntrances);
    if(footprints.length)try{
      buildings=applySemoyShopSurvey(buildBuildingPacket(packet,placeArc?orleansArc.placeArcBuildingFootprints(footprints,r.raw,arcDatum):footprints,source,
        {roadGraph:r.graph,waterFootprints:r.profile.footprints,
        accessRoadGraph:r.accessRoadGraph,accessBarriers:r.accessBarriers,parcels:localParcels,
        observedSurfaceAt:landscape?.surfaces,
        pedestrianAreas:[...(catalog.pedestrianAreas??[]),...(regional?.pedestrianAreas??[])],
        pedestrianPlanting:catalog.pedestrianPlanting,
        mappedPlazas:r.mappedPlazas,plazaNeighbours:r.plazaNeighbours,approachNeighbours:r.approachNeighbours,
        allowMappedEntrances:r.allowMappedEntrances,
        ...(arcDatum!==undefined?{stationFloorMeters:orleansArc.PLACE_ARC_HALL_FLOOR+arcDatum}:{}),
      }),packet.anchor);
    }catch{/* A missing visual layer leaves the certified ground and water intact. */}
    const snapshotId=await digest([HYDRO_VERSION,'occupied-envelope-v1',LAND_COVER_VERSION,ROAD_STYLE_VERSION,BRIDGE_VERSION,SHORE_RECONSTRUCTION_VERSION,r.revision,job.id,job.subdivisions,bridgeState,
      landscape?.revisionAt(job.id)??null,...(royaleStreet?[ROYALE_AVIGNON_REVISION]:[]),
      ...(manhattan?[MANHATTAN_STREET_REVISION]:[]),
      ...(layout?[STREET_SURVEY_VERSION,roadSurface.widthAuthority]:[]),
      ...(owner.roofSurveyRevision?[owner.roofSurveyRevision]:[]),...(r.cadastre?.revisions??[]),
      ...(placeArc||arcRoads?[orleansArc.PLACE_ARC_REVISION]:[]),
      ...(r.largeBuildings.length?[LARGE_BUILDING_REVISION]:[]),
      ...(buildings?.buildings.some(building=>building.publicEntrances?.length)?[semoySchoolEntrances.revision]:[]),
      ...(buildings?.buildings.some(building=>semoyShopPart(building.id)&&building.storeyStep)?[SEMOY_SHOP_REVISION]:[])]);abort(signal);
    const coverAreas=[...catalog.coverAreas,...(regional?.coverAreas||[]),...(arcCell?.cover??[]),...(royaleStreet?.coverAreas??[])];
    const landCover=buildLandCover(environmentCell,job.id,coverAreas,r.inferredGround,r.profile.footprints,
      r.region.geometry.primitives.filter(primitive=>primitive.kind==='area'),landscape?.surfaces,r.streetGround,r.parkingRows,manhattan);
    const landscapeFeatures=landscape?.featuresAt(job.id)??[];
    const stairs=manhattan&&layout?streetStairs(job.id):[];
    const buildDressing=roads=>{
      if(job.visuals)try{
        return realStreetDressing(ground,buildings,{environment:environmentCell,landCover,coverAreas,
        features:[...r.dressingFeatures,...(regional?.features||[]),...landscapeFeatures],roadGraph:r.graph,
        vegetationObserved:landscape?.vegetationObserved,parcels:localParcels,parcelFootprints:footprints,
        fenceNeighbours:r.fenceNeighbours,
        parcelRoadGraph:r.accessRoadGraph,observedSurfaceAt:landscape?.surfaces,
        curbBays:roads.widthAuthority==='survey-with-fallback'&&layout ?
          curbBays(job.id,layout.curbs,r.graph,layout.marks,manhattan):undefined,
        streetStairs:stairs.length&&layout?{heads:stairs,curbs:layout.curbs.edges}:undefined,
        sidewalkAt:roads.widthAuthority==='survey-with-fallback'?layout?.curbs.sidewalk:undefined,
        surveyEdge:roads.widthAuthority==='survey-with-fallback'?layout?.edgeDistance:undefined,
        exclusions:[roads,water],traffic:r.traffic,trafficRoads:roads});
      }catch{/* An optional dressing budget must not replace valid ground. */}
      return null;
    };
    const waterPhotograph=water.triangleCount?photographCrossings(r.graph,job.id):undefined;
    const shoreMaterial=naturalGrade&&shore&&ground.wallStart<ground.indices.length?'earth':undefined;
    const terrainPacket=waterPhotograph||shoreMaterial?{...ground,waterPhotograph,shoreMaterial}:ground;
    const bundle={packet:terrainPacket,roadSurface,water,environment,buildings,dressing:buildDressing(roadSurface),landCover,rawHeightsMeters,texture:null,snapshotId,probeHeight,
      evidence:r.reads,attributions:[...new Set([...r.attributions,...catalog.attributions,...(regional?.attributions||[]),
        ...(roadSurface.widthAuthority==='survey-with-fallback'?[STREET_SURVEY_CREDIT]:[]),
        ...(stairs.length?[subwayCredit]:[]),
        ...(royaleStreet?[ROYALE_AVIGNON_CREDIT]:[])])],
      ...(r.field?{engineering:{version:REAL_ENGINEERING_VERSION,
        readSet:canonicalReadSet(r.reads.map(row=>({...row,layer:row.layer==='vector'?'road':row.layer}))),
        regions:[r.field.diagnostics],maxDeltaMeters,modifiedSamples:engineeredSamples,
        qualifiedForDriving:false,boundaryMode:'fixed-raw-collar'}}:{}),
      hydro:{version:HYDRO_VERSION,revision:r.revision,region:r.key,readSet:r.reads,
        policy:HYDRO_POLICY,certificate:groundProof??shoreProof??certificate,maxWaterAboveRawTerrainMeters,maxOpenWaterAboveRawTerrainMeters,openWaterTriangleCount,
        shoreWalls:shore?.wallSegments??0,shoreContactGapMeters:shore?.contactGapMeters??0,
        levelAuthority:'bank-constrained-lower-envelope-preview',maxLoweringMeters,modifiedSamples,deferredStructures,
        structureStatus:deferredStructures?'STRUCTURE_REQUIRED':'none',
        kinds:[...new Set(r.profile.footprints.map(f=>f.kind))].sort(),
        depthAuthority:'preview-artificial-hydro-clearance',generationMs:performance.now()-start}};
    if(!fitBundle)return bundle;
    // With visuals enabled both variants use the same crossings for bridge contacts.
    const simplify=job.streetDetails&&job.visuals?()=>{
      const roads=buildPaintedRoads();
      return {...bundle,roadSurface:roads,dressing:buildDressing(roads)};
    }:undefined;
    return fitBundle(bundle,simplify);
  }
  get accountedBytes(){return streetSurveyBytes()+this.regions.bytes+this.sceneryBridges.bytes+(this.roads.accountedBytes??this.roads.cache?.bytes??0)+
    this.bytes.bytes+this.elevations.bytes+this.regional.accountedBytes;}
}
