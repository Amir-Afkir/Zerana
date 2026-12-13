import { windowPassage } from './buildings/window-passage.mjs';
import { WaterSurfaceView } from './render/water-surface-view.mjs';
import { preparePublishedTerrainPatch, prepareRealPatch } from './streaming/real-patch.mjs';
import { RoadSurfaceView } from './render/road-surface-view.mjs';
import './style.css';
import { fixtureEngineeringDiagnostics, fixtureEngineeringSample } from '../src/generation/roads/engineering-fixture.ts';
import './providers.css';
import './preview.css';
import './experience.css';
import { renderAttribution } from './attribution.mjs';
import { isPublicMapboxToken, resolveMapboxToken } from './site-token.mjs';
import { resolveHydroPreview } from './preview-options.mjs';
import { loadMapboxPatch } from './providers/mapbox-raster.mjs';
import { geodeticDegrees, geodeticRadians } from '../src/geo/geodetic.ts';
import { geodeticToEcef, ecefToGeodetic } from '../src/geo/ecef.ts';
import { MercatorCellScheme } from '../src/geo/mercator-cell-scheme.ts';
import { MERCATOR_MAX_LATITUDE_RAD } from '../src/geo/mercator.ts';
import { degrees, meters } from '../src/geo/units.ts';
import { createGeoAnchor } from '../src/geo/enu.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../src/geo/three-frame.ts';
import { terrainPatchCells } from '../src/world/terrain-patch.ts';
import { syntheticElevation } from '../src/generation/terrain/synthetic-elevation.ts';
import { TerrainSampler } from '../src/generation/terrain/terrain-sampler.ts';
import { buildTerrainCell } from '../src/generation/terrain/terrain-builder.ts';
import { measureTerrainSeams } from '../src/debug/seam-metrics.ts';
import { TerrainView } from './render/terrain-view.mjs';
import { radiancePreference } from './render/radiance/preference.mjs';
import { haramApproachCells, LANDMARK_PLACES, landmarkArrival, landmarkDestination } from './address/landmark-places.mjs';
import { LandmarkView, landmarkSpawnView } from './render/landmarks.mjs';
import { ReliefHorizon } from './render/relief-horizon.mjs';
import { buildReliefPreview, MAX_RELIEF_TILES } from './hydro/relief-preview.mjs';
import { RoadSurfaceLayer } from './roads/surface-layer.mjs';
import { RoadSession } from './roads/road-session.mjs';
import { StreamSession } from './streaming/stream-session.mjs';
import { DistrictScenery } from './streaming/district-scenery.mjs';
import { STREAM_LIMITS, streamCellKey } from '../src/streaming/selection.ts';
import { roadGrip } from './runtime/vehicle-state.mjs';
import { circuitIndex } from './game/power-grid.mjs';
import { weatherAt } from './game/weather.mjs';
import { DrivingSession } from './runtime/driving-session.mjs';
import { PLAYER } from '../src/runtime/metric-player.ts';
import { PlayerSession } from './runtime/player-session.mjs';
import { syntheticDistrictStreetStart } from '../src/generation/buildings/synthetic.ts';
import { DistrictDetails } from './render/district-details.mjs';
import { canRenderGroundPlants } from './render/ground-plants.mjs';
import { DistrictAtmosphere } from './render/district-atmosphere.mjs';
import { RefugeProps } from './render/refuge-props.mjs';
import { AddressSearch } from './address/search.mjs';
import { takeImpact, baseFor, recordBreak } from './game/expedition.mjs';
import { remainingBoards } from './game/fieldwork.mjs';
import { spawnOrigins } from './game/spawn.mjs';
import { placeArcStreetArrival } from './regional/sites/orleans/arrival.mjs';
import { orleansSiteEnabled } from './regional/sites/orleans/options.mjs';
import { georgeVApproachHeading } from './regional/sites/orleans/george-v.mjs';
import { ShelterLayer } from './game/shelter-layer.mjs';
import { CYCLE_SECONDS, DAY_SECONDS } from './game/shelter-state.mjs';
import { BRIDGE_PRESETS, BRIDGE_PRESET_LEVEL, BRIDGE_PRESET_SUBDIVISIONS, bridgeTestPreset, frameBridgePreview } from './bridges/test-preset.mjs';

const $ = id => document.getElementById(id);
const siteToken = String(import.meta.env.VITE_MAPBOX_API_KEY || '').trim();
const buildSha = String(import.meta.env.VITE_BUILD_SHA || 'local');
const params = new URLSearchParams(location.search);
const manualMode = params.get('lab') === 'manual';
const gameMode = document.body.dataset.mode === 'game';
let gameControls = false;
let gameSpawnLook;
let savedOutdoorOrigin;
let gameLaunch;
let gameWorldReady=false;
let nightHunt, prepareNight, shelterLayer, refugeProps, gameInventory, survivalTick;
let nightEntrances, onZombieDoor, onEnvironment;
const weatherOverride=new URLSearchParams(location.search).get("weather");
let initializationError;
const credits = new Set();
const scheme = new MercatorCellScheme();
const wideWindowLoading='Zone de départ prête. Chargement des 25 cellules…';
const GAME_VIEW_GRACE_MS=15000;
const places = { paris:[2.35,48.86],semoy:[1.949214,47.932406],vignes:[1.94984,47.93148],chamonix:[6.9219,45.9098],erg:[-3.9761,31.1381],iftane:[-9.81654,31.19398],...Object.fromEntries(Object.entries(LANDMARK_PLACES).map(([key,p])=>[key,p.arrival])),equator:[0,0],tanger:[-5.81,35.76],tokyo:[139.69292,35.688984],antimeridian:[179.99999,35],north:[0,85] };
let view, playerSession, streamSession, roadSession, details, atmosphere, packets=[], world, revision=0, rebases=0, sourceId='', cacheSize=0, busy=false, districtLoading=false, loadController=null, requestRevision=0, providerReport=null;
let cameraMode=params.get('view')==='map'||params.get('source')==='bridges'&&params.get('view')!=='walk'?'map':'walk';
let imageryRequested=params.get('imagery')==='1', photoReference=false, bridgeScene=null;
let activeSite=null,flatLandmarkBase,showLandmarks=false, landmarks=null, horizon=null,loadingRelief=null,startupTimings=null;
let districtScenery=null;
const pendingScenery=new Map();
const pendingRelief=new Map();
const MAX_PENDING_SCENERY=16;
const SCENERY_VISIBLE_SECTORS=4;
let mapCameraMoved=false,horizonDirty=false,landmarksDirty=false,nextHorizonInstall=0;
let metricsPending=false,nextMetrics=0,seamCache=null;
function status(message,error=false){$('status').textContent=message;$('status').classList.toggle('error',error);}
function arrivalProblem(code){
  switch(code){
    case 'PROVIDER_TIMEOUT':case 'ROAD_TIMEOUT':case 'STREAM_WORKER_TIMEOUT':
      return 'Le chargement du quartier a pris trop de temps. Réessaie dans un instant.';
    case 'ROAD_NETWORK_OR_CORS':case 'PROVIDER_NETWORK_OR_CORS_ERROR':
      return 'La connexion aux données de la carte a été interrompue. Vérifie le réseau puis réessaie.';
    case 'ROAD_PROVIDER_AUTH':case 'PROVIDER_AUTH':
      return 'Le fournisseur a refusé l’accès à cette carte. Vérifie la configuration du jeu.';
    case 'ROAD_TEMPORARILY_UNAVAILABLE':case 'PROVIDER_TEMPORARILY_UNAVAILABLE':
    case 'ROAD_RATE_LIMIT':case 'PROVIDER_RATE_LIMIT':case 'PROVIDER_RETRY_LATER':
      return 'Les données du quartier sont temporairement indisponibles. Réessaie plus tard.';
    case 'ROAD_PROVIDER_HTTP':case 'PROVIDER_NOT_FOUND':
      return 'Une partie de la carte manque à cet endroit. Réessaie ou choisis un autre lieu.';
  }
}
function noteStartup(stage){
  if(!startupTimings||startupTimings[stage]!==null)return;
  startupTimings[stage]=Math.round(performance.now()-startupTimings.started);
  const {firstReliefMs,spawnReadyMs,firstMovementMs,fullWindowMs}=startupTimings;
  const resources=performance.getEntriesByType('resource').filter(r=>r.startTime>=startupTimings.started);
  window.__ZERANA_STARTUP_DEBUG__={firstReliefMs,spawnReadyMs,firstMovementMs,fullWindowMs,recoveries:startupTimings.recoveries??0,
    measuredTransferBytes:resources.reduce((total,r)=>total+(r.transferSize||0),0),
    completedResources:resources.length,resourcesWithReportedTransfer:resources.filter(r=>r.transferSize>0).length};
}
function syncHorizon(){
  landmarksDirty=false;
  if(view.world)landmarks?.refresh(view.world);
  syncHorizonCoverage();
}
function syncHorizonCoverage(){
  horizonDirty=false;
  if(!horizon||!view.world)return;
  const surface=roadSession?.surfaceLayer;
  const visible=view.cellViews.filter(cell=>cell.root.visible);
  const ready={roads:[],water:[],buildings:[],vegetation:[],cover:[]};
  for(const cell of visible){
    const {id}=cell.packet, key=streamCellKey(id);
    ready.cover.push(id);
    if(cell.roadSurface||surface?.records.has(key))ready.roads.push(id);
    const water=surface?.water.records.get(key);
    if(cell.waterSurface||water?.stage==='ready')ready.water.push(id);
    const detail=details?.records.get(key);
    if(detail?.stage!=='ready'||detail.road.cell!==cell)continue;
    if(detail.road.buildings)ready.buildings.push(id);
    if(detail.road.bundle.dressing||districtScenery)ready.vegetation.push(id);
  }
  try{
    horizon.setPhotoReference(view.photoReference);
    horizon.setSceneryLayers({roads:surface?.enabled??true,water:surface?.water.enabled??true});
    horizon.setSceneryLighting?.(view.atmosphereLighting);
    horizon.sync(view.world,ready.cover,visible.map(cell=>cell.packet),ready,view.detailReveal?.progress);
    window.__ZERANA_SCENERY_DEBUG__=horizon.scenerySnapshot();
    const scenery=window.__ZERANA_SCENERY_DEBUG__;
    const skyline=!view.photoReference&&scenery.skylineKeys.length>0&&scenery.sectors>=SCENERY_VISIBLE_SECTORS;
    atmosphere?.setSceneryVisible(!view.photoReference&&
      (districtScenery?.present??scenery.loadedKeys.length>=SCENERY_VISIBLE_SECTORS),skyline,gameMode&&!gameWorldReady);
  }catch{/* The playable surfaces have already been committed independently. */}
}
function queueScenery(target,scenery,limit=MAX_PENDING_SCENERY){
  for(const sector of scenery??[]){
    const key=streamCellKey(sector.id);
    if(sector.skyline&&target.has(key))continue;
    target.delete(key);
    target.set(key,sector);
    if(target.size>limit)target.delete(target.keys().next().value);
  }
}
function stageScenery(){
  if(busy||!horizon||!world)return;
  if(pendingRelief.size&&!pendingScenery.values().next().value?.skyline){
    const [key,tile]=pendingRelief.entries().next().value;
    pendingRelief.delete(key);
    try{horizon.install([tile],world);horizonDirty=true;}
    catch{/* Relief remains independent of the playable terrain. */}
    return;
  }
  if(!pendingScenery.size||horizon.sceneryPreparation)return;
  const focus=cameraMode==='map'?view.controls.target.toArray():view.camera.position.toArray();
  const heading=cameraMode==='walk'?view.camera.getWorldDirection(view.camera.position.clone()):null;
  let nearest=Infinity, selected;
  for(const [key,sector] of pendingScenery){
    const [x,,z]=ecefToThreeLocal(sector.anchor.ecef,world);
    const dx=x-focus[0],dz=z-focus[2];
    const distance=dx**2+dz**2-(heading?200*Math.max(0,dx*heading.x+dz*heading.z):0);
    if(distance<nearest){nearest=distance;selected=key;}
  }
  const sector=pendingScenery.get(selected);
  pendingScenery.delete(selected);
  const wanted=districtScenery&&new Set(districtScenery.wanted.map(id=>`${id.level}/${id.x}/${id.y}`));
  const {level,x,y}=sector.id;
  const sectorKey=`${level}/${x}/${y}`;
  if(wanted&&!wanted.has(sectorKey))return;
  const owner=horizon;
  const finish=()=>{
    if(horizon!==owner)return;
    if(districtScenery&&!owner.scenery.has(sectorKey))districtScenery.reject(sector.id);
    horizonDirty=true;metricsPending=true;
  };
  try{
    const preparation=owner.installScenery([sector],world,focus,wanted,gameMode ? group=>{
      for(const mesh of group.children)view.radiance?.apply(mesh.material);
      return view.renderer.compileAsync(group,view.camera,view.scene);
    } : undefined);
    if(preparation)void preparation.then(finish,finish);
    else finish();
  }catch{districtScenery?.reject(sector.id);}
}
function frameMap(){
  const cityView=!!providerReport&&!manualMode&&!view.photoReference&&!activeSite&&streamSession.config?.hydro;
  view.mapView(activeSite?landmarks.bounds(activeSite,world,flatLandmarkBase):!cityView&&packets.length<9?horizon?.bounds():undefined,
    !!activeSite&&!view.photoReference,cityView?380:0);
}
function showLoadingRelief({tiles,scenery,attributions},position,site){
  if(!tiles?.length&&!scenery?.length&&!site)return;
  if(!loadingRelief){
    const {camera,controls,patchRoot}=view;
    loadingRelief={layer:new ReliefHorizon(view.scene,view.haze,view.canopies,view.daySky),scenery:new Map(),world:createGeoAnchor(position),position:camera.position.clone(),
      up:camera.up.clone(),target:controls.target.clone(),patchVisible:patchRoot.visible,
      playerVisible:playerSession.root.visible,attributionHidden:$('attribution').hidden,badge:$('source-badge').textContent};
    horizon?.setVisible(false);
    patchRoot.visible=false;
    playerSession.root.visible=false;
    if(site){
      const {layer,world}=loadingRelief;
      view.scene.add(layer.root);
      loadingRelief.site=site;
      loadingRelief.model=new LandmarkView({world,patchRoot:layer.root,cellViews:[]});
      loadingRelief.model.update({enabled:true,position,force:true});
      view.mapView(loadingRelief.model.bounds(site,world),true);
      $('source-badge').textContent=site.name+' · chargement Mapbox';
    }
  }
  const {layer,world:previewWorld}=loadingRelief;
  queueScenery(loadingRelief.scenery,scenery);
  if(!tiles?.length&&scenery?.every(sector=>sector.skyline))return;
  if(tiles?.length){
    $('attribution').hidden=false;
    renderAttribution($('provider-attribution'),attributions);
    layer.install(tiles,previewWorld);
    noteStartup('firstReliefMs');
  }
  if(!loadingRelief.model)view.mapView(layer.bounds());
  atmosphere.update();
  view.render();
  status(tiles?.length?'Relief visible. Préparation du terrain jouable…':'Chargement du terrain Mapbox…');
}
function finishLoadingRelief(promote=false){
  if(!loadingRelief)return;
  const preview=loadingRelief;loadingRelief=null;
  view.patchRoot.visible=preview.patchVisible;
  if(promote){
    horizon?.clear();horizon=preview.layer;
    queueScenery(pendingScenery,preview.scenery.values());
    if(preview.model){landmarks.dispose();landmarks=preview.model;}
    return;
  }
  preview.model?.dispose();
  playerSession.root.visible=preview.playerVisible;
  preview.layer.clear();horizon?.setVisible(true);
  $('attribution').hidden=preview.attributionHidden;
  $('source-badge').textContent=preview.badge;
  renderAttribution($('provider-attribution'),[...credits]);
  view.camera.position.copy(preview.position);view.camera.up.copy(preview.up);
  view.controls.target.copy(preview.target);view.controls.update();
}
function refreshMetrics(){
  if(!world)return;
  metricsPending=false;nextMetrics=performance.now()+500;
  if(seamCache?.world!==world||seamCache.packets.length!==packets.length||seamCache.packets.some((p,i)=>p!==packets[i])){
    seamCache={world,packets,seams:measureTerrainSeams(packets,world,{allowSourceSnapshots:true})};
  }
  const {seams}=seamCache, snapshot=view.snapshot();
  window.__ZERANA_TERRAIN_DEBUG__={buildSha,siteTokenConfigured:isPublicMapboxToken(siteToken),revision,rebases,cellCount:packets.length,sourceId,seams,providerReport,...snapshot};
  if(!$('diagnostics').open)return;
  const rows=[['Cellules',packets.length],['Source',providerReport?'Mapbox / aperçu':sourceId],['Altitude',providerReport?'Datum non résolu — aperçu uniquement':'Ellipsoïdale synthétique'],['Zoom DEM / image',providerReport?`${providerReport.elevationZoom} / ${providerReport.imageryZoom}`:'—'],['Sommets',packets.reduce((n,c)=>n+c.positions.length/3,0)],
    ['Bords comparés',seams.edgePairs],['Écart CPU / m',(seams.maxGapMeters).toExponential(2)],
    ['Estimation Float32 / m',seams.estimatedFloat32GapMeters.toExponential(2)],['Clés différentes',seams.mismatchedKeys],
    ['Samples en cache',cacheSize],['Géométries GPU',snapshot.geometries],['Image p95',snapshot.frameP95Ms===null?'—':`${snapshot.frameP95Ms.toFixed(1)} ms`],['Origines déplacées',rebases]];
  const scenery=window.__ZERANA_SCENERY_DEBUG__;
  if(scenery?.sectors)rows.push(['Secteurs de décor distant',scenery.sectors]);
  if(startupTimings){
    for(const [name,ms] of [['Premier relief',startupTimings.firstReliefMs],['Départ jouable',startupTimings.spawnReadyMs],['Premier déplacement',startupTimings.firstMovementMs],['Fenêtre complète',startupTimings.fullWindowMs]]){
      if(ms!==null)rows.push([name,`${ms} ms`]);
    }
  }
  $('metrics').replaceChildren(...rows.flatMap(([name,value])=>{
    const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=name;dd.textContent=String(value);return [dt,dd];
  }));
}
function modes(){view.setModes({wireframe:$('wireframe').checked,normals:$('normals').checked,metricGrid:$('metric-grid').checked});$('uv-legend').hidden=$('source-mode').value==='mapbox'||!$('wireframe').checked;}

function sourceControls(){
  const mode=$('source-mode').value, bridges=mode==='bridges';
  $('provider-options').hidden=mode!=='mapbox';
  for(const id of ['patch-options','resolution-options','preview-notice'])$(id).hidden=mode==='district'||bridges;
  for(const id of ['place-control','coordinate-options','auto-explore-control'])$(id).hidden=bridges;
  $('bridge-preset-control').hidden=!bridges;
  $('bridge-open-control').hidden=mode!=='mapbox'&&!(bridges&&['lift','bascule'].includes($('bridge-preset').value));
  $('build').textContent=bridges?'Charger le pont d’essai':'Explorer ce lieu';
  syncWindowPicker();
  syncMapControls();
}
function syncWindowPicker(){
  const supported=!manualMode&&$('source-mode').value==='mapbox';
  const enabled=supported&&$('auto-explore').checked&&(streamSession?.$('stream-radius').value??'window')==='window';
  $('side-wide').hidden=!supported;$('side-wide').disabled=!enabled;
  if(!enabled&&$('side').value==='5'){
    $('side').value='3';
    if(streamSession?.config?.wideWindow)streamSession.setWindowSide(3);
  }
}
function syncMapControls(){
  const environment=roadSession?.surfaceLayer?.environment;
  const real=streamSession?.config?.source==='mapbox';
  const satellite=real&&imageryRequested;
  const contours=real&&environment?.enabled===true;
  $('map-satellite').disabled=!real||busy||!world;
  $('map-contours').disabled=!real||busy||!world;
  $('map-walk').disabled=$('map-aerial').disabled=busy||!world;
  $('map-walk').setAttribute('aria-pressed',String(cameraMode==='walk'));
  $('map-aerial').setAttribute('aria-pressed',String(cameraMode==='map'));
  $('map-satellite').setAttribute('aria-pressed',String(satellite));
  $('map-contours').setAttribute('aria-pressed',String(contours));
  $('map-reference').hidden=!satellite||cameraMode!=='map';
  $('map-reference').setAttribute('aria-pressed',String(satellite&&photoReference));
  $('map-contour-filters').hidden=!contours;
  if(!contours){
    $('map-contour-panel').hidden=true;
    $('map-contour-filters').setAttribute('aria-expanded','false');
  }
}
function setSatellite(enabled){
  imageryRequested=streamSession.setImageryEnabled(enabled);
  if(!imageryRequested){
    photoReference=false;
    view.setPhotoReference(false);
    syncHorizonCoverage();
  }
  syncMapControls();
  syncSatelliteStatus();
}
function syncSatelliteStatus(){
  const label=$('map-satellite-status');
  const enabled=streamSession?.config?.imagery;
  const loading=enabled&&(streamSession.imageFlight||streamSession.imageReady||streamSession.imageryInstalled===0);
  const text=enabled&&streamSession.imageryError?'Satellite indisponible sur certaines cellules.'
    :loading?'Chargement du satellite…':'';
  if(label.textContent!==text)label.textContent=text;
  if(label.hidden!==!text)label.hidden=!text;
}
function setCameraMode(mode){
  if(!world||busy)return;
  cameraMode=mode;
  const onFoot=mode==='walk';
  mapCameraMoved=false;
  const environment=roadSession.surfaceLayer.environment;
  playerSession.autoResume=onFoot&&!manualMode&&$('auto-explore').checked;
  if(onFoot){
    view.setAerialDepth(false);
    if(imageryRequested)setSatellite(false);
    if(playerSession.player)playerSession.start({focus:false});
    else view.humanView();
    environment.setDepthMode('ground');
  }else{
    playerSession.pause();
    if(bridgeScene)frameBridgePreview(view,world,bridgeScene);else frameMap();
    environment.setDepthMode('overlay');
  }
  syncMapControls();
  view.render();
  refreshMetrics();
}

function attribution(values){
  const before=credits.size;
  for(const value of values)credits.add(value);
  if(credits.size===before)return;
  renderAttribution($('provider-attribution'),[...credits]);
}
function includeSpawnSupport(ids,position,level){
  const anchor=createGeoAnchor(position),radius=PLAYER.radiusMeters+.06;
  const cells=new Map(ids.map(id=>[streamCellKey(id),id]));
  // The player's footprint can already straddle a seam at spawn.
  for(const x of [-radius,radius])for(const z of [-radius,radius]){
    const point=ecefToGeodetic(threeLocalToEcef([x,0,z],anchor));
    if(Math.abs(point.latitudeRad)>MERCATOR_MAX_LATITUDE_RAD)continue;
    const id=scheme.getCellAt(point,level);
    cells.set(streamCellKey(id),id);
  }
  return [...cells.values()];
}
async function build({quickStart=false,hydroFallbackHttp=null,hydroFallbackLimit}={}){
  const autoExplore = $('auto-explore').checked;
  let completed=false,bootstrap=null,publishedPatch=null,bootstrapAdopted=false,replacingWorld=false;
  finishLoadingRelief();
  playerSession?.setLoading(true);streamSession?.stop();
  loadController?.abort();
  const request=++requestRevision,controller=new AbortController();loadController=controller;
  const mode=$('source-mode').value, isMapbox=mode==='mapbox', bridges=mode==='bridges';
  const lon=Number($('longitude').value),lat=Number($('latitude').value);
  const site=bridges?null:landmarkDestination($('place').value,lon,lat);
  const offlineSite=!!site && !isMapbox, district=mode==='district'&&!offlineSite;
  $('offline-landmark').hidden=true;
  startupTimings=isMapbox?{started:performance.now(),firstReliefMs:null,spawnReadyMs:null,firstMovementMs:null,fullWindowMs:null}:null;
  window.__ZERANA_STARTUP_DEBUG__=null;
  if(playerSession)playerSession.onFirstMove=isMapbox?()=>noteStartup('firstMovementMs'):null;
  busy=true;$('build').disabled=true;$('cancel-load').hidden=!isMapbox;syncMapControls();
  status(isMapbox?'Construction du monde réel…':'Construction de la scène synthétique…');
  await new Promise(requestAnimationFrame);
  try{
    if(request!==requestRevision)return;
    controller.signal.throwIfAborted();
    const fixture=bridges?bridgeTestPreset($('bridge-preset').value,$('bridge-open').checked):null;
    const [arrivalLon,arrivalLat]=landmarkArrival(site,lon,lat);
    const requestedPosition=geodeticDegrees(degrees(arrivalLon),degrees(arrivalLat),meters(0));
    const position=fixture?.position??(district&&!gameSpawnLook?syntheticDistrictStreetStart(requestedPosition):requestedPosition);
    const aerialSite=cameraMode==='map' && isMapbox ? site : null;
    if(aerialSite && !world)showLoadingRelief({},position,aerialSite);
    const profile=district?'district':bridges||offlineSite?'flat':$('profile').value;
    const engineering=isMapbox&&$('real-engineering').checked;
    const {hydro,level,subdivisions}=resolveHydroPreview(params,{isMapbox,manualMode,
      level:bridges?BRIDGE_PRESET_LEVEL:offlineSite?15:district?19:Number($('level').value),subdivisions:bridges?BRIDGE_PRESET_SUBDIVISIONS:district?32:Number($('subdivisions').value)});
    if(hydro){
      $('level').value=String(level);
      $('subdivisions').value=String(subdivisions);
    }
    const allowPreview=isMapbox && $('allow-preview').checked,token=isMapbox?resolveMapboxToken($('mapbox-token').value,siteToken):'';
    if(hydro&&!allowPreview)throw new Error('VERTICAL_DATUM_UNRESOLVED');
    const visuals=district||(isMapbox&&!manualMode);
    const streetDetails=isMapbox&&!manualMode;
    const side=district||bridges||offlineSite?3:Number($('side').value);
    const windowSide=!manualMode&&!district&&!bridges?side:3;
    const recoverHydro=hydro&&!manualMode&&params.get('hydro')!=='1';
    let config={source:isMapbox?'mapbox':'synthetic',profile,level,subdivisions,allowPreview,token,engineering,hydro,visuals,streetDetails,windowSide,
      completeVisuals:gameMode&&visuals,
      wideWindow:isMapbox&&!manualMode,reliefPreview:isMapbox&&!manualMode,staticPatch:bridges,bridgeOpen:isMapbox&&$('bridge-open').checked,
      sceneryPreview:isMapbox&&!manualMode&&params.get('scenery')!=='0',imagery:isMapbox&&imageryRequested};
    if(recoverHydro&&hydroFallbackHttp!==null){
      config={...config,hydro:false,hydroFallback:'HYDRO_CLEARANCE_LIMIT'};
    }
    // The synthetic street can start on a cell edge. Install both sides before
    // the player's support probes and camera run for the first time.
    const spawnWindow=autoExplore&&!manualMode&&!bridges&&streamSession.$('stream-radius').value==='window';
    const startupSide=spawnWindow&&!district&&!offlineSite&&(quickStart||hydro||side===5)?1:Math.min(side,3);
    const visibleIds=[...terrainPatchCells(fixture?.center??position,level,startupSide,spawnWindow)];
    const ids=spawnWindow&&startupSide<3?includeSpawnSupport(visibleIds,position,level):visibleIds;
    if(isMapbox&&site?.form==='haram'&&spawnWindow&&startupSide===1){
      const loaded=new Set(ids.map(streamCellKey));
      for(const cell of haramApproachCells(site,position,level)){
        const key=streamCellKey(cell);
        if(loaded.has(key)||ids.length>=9)continue;
        loaded.add(key);ids.push(cell);
        if(windowSide>1)visibleIds.push(cell);
      }
    }
    const publishLoadingRelief=preview=>{
      if(request!==requestRevision||controller.signal.aborted)return;
      // A late spawn preview belongs to the adopted patch. Never reopen
      // the loading camera after the player has taken control.
      if(bootstrapAdopted){
        if(horizon&&config.hydro)queueScenery(pendingScenery,preview.scenery);
        return;
      }
      try{showLoadingRelief(preview,position,aerialSite);}catch{finishLoadingRelief();}
    };
    if(engineering||hydro){
      bootstrap=await prepareRealPatch(ids,position,config,controller.signal,(n,total,conditioned)=>{
        if(request===requestRevision)status(`${conditioned?'Relief et eau réconciliés':engineering?'Terrain et routes aménagés':'Relief Mapbox brut'} : ${n}/${total}`);
      },publishLoadingRelief,{recoverHydro,httpUsed:hydroFallbackHttp??0,httpLimit:hydroFallbackLimit});
      config=bootstrap.config;
      startupTimings.recoveries=bootstrap.recoveries;
    }
    const onRawRelief=config.reliefPreview?({source,evidence,attributions})=>{
      if(request!==requestRevision||controller.signal.aborted)return;
      try{publishLoadingRelief({tiles:buildReliefPreview(source,evidence),attributions});}
      catch{/* Relief is a visual preview, independent of the playable terrain. */}
    }:undefined;
    const result=isMapbox&&!bootstrap?await loadMapboxPatch({cells:ids,subdivisions,token,
      allowPreview,signal:controller.signal,layers:'terrain',onFirstRelief:onRawRelief,
      onProgress:(n,total)=>{if(request===requestRevision)status(`Tuiles reçues : ${n}/${total}`);}}):null;
    if(controller.signal.aborted||request!==requestRevision)return;
    if(result)onRawRelief?.(result);
    const source=bootstrap?{id:bootstrap.bundles[0].packet.sourceId,verticalReference:'UNRESOLVED_DATUM_PREVIEW'}:fixture?.source??result?.source??syntheticElevation(profile);
    if(district&&import.meta.env?.ZERANA_DEMO_PREPARED_TILES_URL&&import.meta.env?.ZERANA_DEMO_PREPARED_TILES_REVISION){
      publishedPatch=await preparePublishedTerrainPatch(ids,config,controller.signal,streamSession.$('stream-cache').checked);
    }
    const seed=bootstrap??publishedPatch;
    const sampler=seed?null:new TerrainSampler(source,undefined,{allowUnresolvedDatumPreview:isMapbox});
    // Bounded static diagnostic generation, not an interactive streaming implementation.
    const next=seed?seed.bundles.map(b=>b.packet):ids.map(id=>buildTerrainCell(id,sampler,subdivisions));
    const testBundles=fixture?next.map(packet=>fixture.makeBundle(packet)):null;
    const preparedPatch=seed??(testBundles?{bundles:testBundles,walkable:new Map(testBundles.filter(b=>b.streetIndex).map(b=>[b.packet,b.streetIndex]))}:null);
    const markerPosition=geodeticRadians(position.longitudeRad,position.latitudeRad,bootstrap?meters(bootstrap.probeHeight):source.heightAt(position));
    const nextWorld=createGeoAnchor(markerPosition);
    if(controller.signal.aborted||request!==requestRevision)return;
    details.reset();roadSession?.reset();streamSession?.stop();
    if(gameMode&&visuals)details.meshQueue.warm();
    replacingWorld=true;playerSession.discardGround();
    landmarks.clear();
    districtScenery?.dispose();districtScenery=null;nextHorizonInstall=0;
    pendingScenery.clear();pendingRelief.clear();window.__ZERANA_SCENERY_DEBUG__=null;mapCameraMoved=false;
    if(loadingRelief)finishLoadingRelief(true);
    else{horizon?.clear();horizon=null;}
    if(district&&!manualMode&&params.get('scenery')!=='0'){
      horizon=new ReliefHorizon(view.scene,view.haze,view.canopies,view.daySky);
      districtScenery=new DistrictScenery(sector=>queueScenery(pendingScenery,[sector]));
    }
    activeSite=site;
    showLandmarks=!!site || (isMapbox && visuals);
    flatLandmarkBase=offlineSite?markerPosition.ellipsoidHeightMeters:undefined;
    view.setPatch(next,nextWorld,geodeticToEcef(markerPosition),result?.textures,preparedPatch?.bundles);
    landmarks.attach(view);
    atmosphere.configure(visuals||bridges||!!site, district, next[0],!!site);
    if(preparedPatch){
      const renderer=new RoadSurfaceView(view);
      const waterRenderer=new WaterSurfaceView(view);
      for(const b of preparedPatch.bundles){
        if(b.roadSurface)renderer.commit(renderer.stage(view.findCell(b.packet.id),b.roadSurface));
        if(b.water)waterRenderer.commit(waterRenderer.stage(view.findCell(b.packet.id),b.water));
      }
    }
    const visibleKeys=new Set(visibleIds.map(streamCellKey));
    packets=next.filter(packet=>visibleKeys.has(streamCellKey(packet.id)));world=nextWorld;bridgeScene=fixture;
    playerSession.install(next,nextWorld,geodeticToEcef(markerPosition),allowPreview,seed?.prepared,{
      firstPerson:gameMode||district||!!site,lockWalkCamera:gameMode,
      spawnLook:gameSpawnLook??(site?landmarkSpawnView(site,nextWorld):undefined),
      walkable:preparedPatch?.walkable,
      origins:gameMode?spawnOrigins(nextWorld,preparedPatch?.bundles,details.doors.resumeInterior):undefined,
    });
    streamSession.install(next,result?.textures,config,preparedPatch,visibleKeys);bootstrapAdopted=!!seed;
    window.__ZERANA_ENGINEERING_DEBUG__={active:!isMapbox&&profile==='engineering',
      source:source.id,...(!isMapbox&&profile.startsWith('engineering')?{...fixtureEngineeringDiagnostics(),
        spawn:fixtureEngineeringSample(position)}:{})};
    sourceId=source.id;cacheSize=sampler?.size||0;sampler?.clear();
    providerReport=result?{snapshotId:result.snapshotId,elevationZoom:result.elevationZoom,imageryZoom:result.imageryZoom,
      requestCount:result.requestCount,waterFallbackCount:result.waterFallbackCount,evidence:result.evidence,
      verticalReference:source.verticalReference,accuracy:'not-certified'}:bootstrap?{engineering,hydro:config.hydro,hydroFallback:config.hydroFallback,requestCount:bootstrap.httpActual,elevationZoom:15,imageryZoom:18,verticalReference:source.verticalReference,accuracy:'not-certified'}:null;
    const mapboxRelief=config.hydroFallback&&!engineering?'RELIEF BRUT':'RELIEF APPROXIMATIF';
    $('source-badge').textContent=fixture?fixture.title:offlineSite?site.name+' · TERRAIN HORS LIGNE':isMapbox?(site?site.name+' · ':'')+'MAPBOX · '+mapboxRelief:district?'QUARTIER GÉNÉRÉ · HORS LIGNE':'SYNTHÉTIQUE · 1 UNITÉ = 1 MÈTRE';
    $('source-badge').classList.toggle('preview-warning',isMapbox);
    $('attribution').hidden=!isMapbox;$('uv-legend').hidden=isMapbox||!$('wireframe').checked;
    credits.clear();renderAttribution($('provider-attribution'),[]);
    if(result)attribution(result.attributions);if(bootstrap)attribution(bootstrap.bundles.flatMap(b=>b.attributions));
    view.setPhotoReference(config.imagery&&photoReference);
    syncHorizon();
    if(showLandmarks)landmarks.update({enabled:true,physics:playerSession.physics,position,flatBase:flatLandmarkBase,horizon,force:true});
    revision++;rebases=0;modes();
    if(gameMode&&playerSession.player){
      playerSession.prepareWalkView();
      atmosphere.update();
      // Compile the initial terrain while the surrounding cells and their
      // materials are still in flight.
      void view.compileCell(next[0].id).catch(()=>{});
    }else if(cameraMode==='map'&&fixture)frameBridgePreview(view,world,fixture);else if(cameraMode==='map')frameMap();else view.overview(site?landmarks.bounds(site,world,flatLandmarkBase):undefined);
    view.render();refreshMetrics();completed=true;
    noteStartup('firstReliefMs');
    document.body.dataset.ready=String(revision);
    status(fixture?(fixture.isOpen?'Pont ouvert. Les barrières bloquent la traversée.':'Pont d’essai prêt. Passe à pied pour traverser.'):
      config.hydroFallback?'Relief Mapbox chargé. Correction des berges indisponible.':isMapbox?'Terrain reconstruit. Altitudes source approximatives.':'Prêt. Terrain de test, sans appel fournisseur.');
  }catch(error){if(request===requestRevision){
    if(startupTimings)startupTimings.problem=arrivalProblem(error.message);
    const keepPreview=!world && !replacingWorld && loadingRelief?.site && error.name!=='AbortError';
    if(keepPreview)$('source-badge').textContent=site.name+' · fond Mapbox indisponible';
    else finishLoadingRelief();
    $('offline-landmark').hidden=!(site && isMapbox && error.name!=='AbortError');
    if(replacingWorld){details.reset();landmarks.clear();activeSite=null;showLandmarks=false;playerSession.discardGround();streamSession.discardGround();roadSession.reset();view.clearPatch();horizon?.clear();horizon=null;districtScenery?.dispose();districtScenery=null;pendingScenery.clear();pendingRelief.clear();window.__ZERANA_SCENERY_DEBUG__=null;packets=[];seamCache=null;}
    status(keepPreview?'Terrain Mapbox indisponible ('+error.message+').':
      error.name==='AbortError'&&!replacingWorld?'Chargement annulé ; scène précédente conservée.':error.message,true);
  }}
  finally{if(!bootstrapAdopted)(bootstrap??publishedPatch)?.pool.dispose();if(request===requestRevision){
    busy=false;$('build').disabled=false;$('cancel-load').hidden=true;playerSession?.setLoading(false);syncMapControls();
    if(completed&&playerSession.player)noteStartup('spawnReadyMs');
    if(completed&&packets.length===streamSession.windowSide**2)noteStartup('fullWindowMs');
    if(completed&&isMapbox)refreshMetrics();
    if(completed&&bridges){
      roadSession.surfaceLayer.setEnabled(true);
      if(cameraMode==='walk'&&(!gameMode||gameControls))playerSession.start({focus:false});
    }else if(completed&&autoExplore){
      streamSession.$('stream-network-consent').checked=isMapbox;
      roadSession.surfaceLayer.setEnabled(true);
      streamSession.start();
      if(cameraMode==='walk'&&(!gameMode||gameControls))playerSession.start({focus:false});
      districtLoading=district&&streamSession.active;
      if(!providerReport?.hydroFallback)status(districtLoading?'Construction des rues et des façades…':streamSession.active&&streamSession.windowSide===5
        ?wideWindowLoading:streamSession.active
        ?cameraMode==='map'?'Prêt : streaming actif. Compare les couches en vue du ciel.':'Prêt : streaming actif. Utilise les touches pour avancer.'
        :'Terrain prêt. Le streaming est disponible dans les outils.');
    }
  }}
  return completed&&request===requestRevision&&Boolean(playerSession.player);
}

try{
  $('bridge-preset').replaceChildren(...Object.entries(BRIDGE_PRESETS).map(([value,{title}])=>new Option(title,value)));
  if(Object.hasOwn(BRIDGE_PRESETS,params.get('bridge')))$('bridge-preset').value=params.get('bridge');
  $('bridge-open').checked=params.get('bridge-open')==='1';
  $('auto-explore').checked=!manualMode;
  $('world-options').open=manualMode;$('diagnostics').open=manualMode;
  $('wireframe').checked=manualMode;
  if(!manualMode){
    $('side-label').textContent='Cellules affichées';
    $('source-mode').value=isPublicMapboxToken(siteToken)?'mapbox':'district';
    $('allow-preview').checked=true;$('profile').value='flat';
    if(['synthetic','mapbox','district','bridges'].includes(params.get('source')))$('source-mode').value=params.get('source');
    const side=params.get('side'), real=$('source-mode').value==='mapbox';
    $('side').value=(['1','2','3'].includes(side)||real&&side==='5')?side:real?'5':'3';
    if(['flat','waves','engineering','engineering-raw'].includes(params.get('profile'))&&$('source-mode').value==='synthetic')$('profile').value=params.get('profile');
    if(['15','17','19','21'].includes(params.get('level')))$('level').value=params.get('level');
    const place=params.get('place');
    if(Object.hasOwn(places,place)){
      $('place').value=place;
      [$('longitude').value,$('latitude').value]=places[place];
    }
    for(const [key,id,limit] of [['lon','longitude',180],['lat','latitude',85.0511287798066]]){
      const value=params.get(key);
      if(value!==null&&value.trim()&&Number.isFinite(Number(value))&&Math.abs(Number(value))<=limit){
        $(id).value=value;$('place').value='custom';
      }
    }
    if(params.get('engineering')==='1'&&$('source-mode').value==='mapbox'){$('real-engineering').checked=true;if(!['19','21'].includes(params.get('level')))$('level').value='19';}
  }
  sourceControls();
  $('build-version').textContent=`Préversion · ${buildSha.slice(0,12)}`;
  $('site-token-state').textContent=isPublicMapboxToken(siteToken)?'Token public du site disponible ; laisse ce champ vide pour l’utiliser.':'Aucun token de site configuré ; saisis ton token public.';
  view=new TerrainView($('viewport'),error=>status(error,true),{
    profile:params.get('render-profile')==='1',radiance:radiancePreference(params),radianceQuality:params.get('gi-quality'),
    detailReveal:gameMode,
  });
  if(gameMode)view.suspended=true;
  window.__ZERANA_RADIANCE__=()=>view.radiance.report();
  if(view.profile)window.__ZERANA_RENDER_PROFILE__={snapshot:()=>view.profile.snapshot(),reset:()=>view.profile.reset()};
  landmarks=new LandmarkView(view);
  view.onVisibleCells=()=>{horizonDirty=true;landmarksDirty=true;atmosphere?.invalidateShadows();};
  view.controls.addEventListener('start',()=>{if(cameraMode==='map'&&!busy)mapCameraMoved=true;});
  atmosphere=new DistrictAtmosphere(view,gameMode);
  if(params.get('time')==='night')$('time-of-day').value='night';
  atmosphere.setTimeOfDay($('time-of-day').value);
  $('time-of-day').addEventListener('change',()=>{atmosphere.setTimeOfDay($('time-of-day').value);horizon?.setSceneryLighting?.(view.atmosphereLighting);view.render();});
  playerSession=new PlayerSession(view,next=>{
    view.rebase(next);world=next;horizonDirty=true;landmarksDirty=true;rebases++;playerSession.rebase(next);metricsPending=true;
  });
  const streamNotice=$('stream-notice');
  streamSession=new StreamSession(view,playerSession,(next,attributions)=>{
    const expected=streamSession.config?.windowSide**2;
    const becameComplete=packets.length!==expected&&next.length===expected;
    const firstWideWindow=expected===25&&startupTimings?.fullWindowMs===null;
    const needsFrame=becameComplete&&(expected!==25||firstWideWindow)
      ||firstWideWindow&&!horizon&&packets.length<9&&next.length>=9;
    packets=next;
    if(cameraMode==='map'&&!activeSite&&!mapCameraMoved&&needsFrame)frameMap();
    if(!busy&&next.length===expected)noteStartup('fullWindowMs');
    if(next.length===expected&&$('status').textContent===wideWindowLoading){
      status(cameraMode==='map'?'Prêt : streaming actif. Compare les couches en vue du ciel.':'Prêt : streaming actif. Utilise les touches pour avancer.');
    }
    if(attributions?.length)attribution(attributions);
    metricsPending=true;
    syncSatelliteStatus();
  },message=>{streamNotice.textContent=message;streamNotice.hidden=!message;},preview=>{
    if(busy||!world)return;
    try{
      horizon??=new ReliefHorizon(view.scene,view.haze,view.canopies,view.daySky);
      queueScenery(pendingRelief,preview.tiles,MAX_RELIEF_TILES);
      queueScenery(pendingScenery,preview.scenery);
    }catch{/* A visual update does not stop streaming. */}
  },(httpUsed,httpLimit)=>{
    if(busy||manualMode||params.get('hydro')==='1'||$('source-mode').value!=='mapbox'||startupTimings?.fullWindowMs!==null)return;
    void build({quickStart:true,hydroFallbackHttp:httpUsed,hydroFallbackLimit:httpLimit});
  });
  streamSession.sceneryResident=()=>[...(window.__ZERANA_SCENERY_DEBUG__?.loadedKeys??[]),
    ...[...pendingScenery.values()].filter(s=>!s.skyline).map(({id})=>[id.level,id.x,id.y].join('/'))];
  streamSession.preparingView=()=>gameMode&&!gameWorldReady;
  if(gameMode)streamSession.approachHeading=georgeVApproachHeading;
  const playerFrame=view.onFrame;
  view.onFrame=dt=>{
    playerFrame(dt);streamSession.followPlayerWindow();
    const position=playerSession.player?.state.ecefPosition;
    if(districtScenery&&position&&!busy&&!document.hidden){
      const previous=districtScenery.present;
      districtScenery.update(ecefToGeodetic(position),id=>horizon.scenery.has(`${id.level}/${id.x}/${id.y}`),
        id=>pendingScenery.has(streamCellKey(id))||horizon.sceneryPreparation?.key===`${id.level}/${id.x}/${id.y}`);
      if(previous!==districtScenery.present)horizonDirty=true;
    }
    const visibleGround=gameMode&&!atmosphere.sceneryVisible&&!atmosphere.skylineVisible&&!view.photoReference
      ? streamSession.visibleGroundRange(position) : Infinity;
    atmosphere.update(dt,playerSession.lastPose?.foot,visibleGround);
    if(gameControls&&playerSession.active&&!busy&&!document.hidden){
      const {lastPose,physics}=playerSession;
      survivalTick?.(dt);
      if (!gameControls) return;
      const clock=shelterLayer?.update(dt,lastPose,world,physics,()=>nightHunt?.doorOccupants ?? [],
        playerSession.player.state.grounded&&!playerSession.driving?.active);
      if (clock) {
        if(clock.phase!=='day')void prepareNight?.();
        applyShelterLight(clock,shelterLayer.inside);
        const driving=playerSession.driving?.active;
        playerSession.driving?.setNight(clock.phase==='night');
        const {seed,elapsed}=shelterLayer.mission.state;
        const day=clock.cycle+1;
        const weather=weatherAt(seed,clock.cycle,clock.time,weatherOverride??(day===24?'storm':undefined));
        const home=streamSession.loaded.get(streamSession.plan?.centerKey)?.packet.id;
        let power=weather.grid[circuitIndex(home)];
        weather.blackout=power<.12||([6,16].includes(day)&&clock.phase!=='day');
        if([6,16].includes(day)&&clock.phase!=='day'){weather.grid.fill(0);power=0;}
        shelterLayer.tend(dt,weather,clock);
        const inside=shelterLayer.inside;
        atmosphere.setWeather(weather,elapsed,Boolean(inside));
        atmosphere.tracks?.update(weather.snow,elapsed,!inside&&!driving&&playerSession.player.state.grounded,
          lastPose,world,physics);
        details.greenery.windTime.focus.value=driving||!playerSession.firstPerson?
          Math.hypot(...lastPose.eye.map((v,i)=>v-lastPose.target[i])):0;
        details.greenery.windRate=.78+1.64*weather.wind;
        details.greenery.windTime.season.value=Math.min(1,weather.heat*.45+weather.snow*.78+.5-.5*Math.cos(elapsed/780*.224));
        if(playerSession.driving){
          playerSession.driving.weatherGrip=weather.grip;
          playerSession.driving.precipitation=Math.max(weather.rain,weather.snow*.52);
        }
        const speed=Math.hypot(...playerSession.player.state.velocityEcefMetersPerSecond);
        if((playerSession.audioProbeIn=(playerSession.audioProbeIn??0)-dt)<=0){
          playerSession.audioProbeIn=.33;
          const grip=roadGrip(ecefToGeodetic(position),streamSession.config.level,details.records);
          playerSession.surface=grip<.6?'mud':grip<.78?'leaves':'stone';
          const origin=[lastPose.foot[0],lastPose.foot[1]+1.52,lastPose.foot[2]];
          let walls=0;
          for(const direction of [[0,0,1],[0,0,-1],[1,0,0],[-1,0,0]])
            if(physics.raycast(origin,direction,11))walls++;
          playerSession.echo=.028*walls;
        }
        const surface=inside?shelterLayer.indoorSurface:weather.snow>.4?'snow':shelterLayer.indoorSurface||playerSession.surface;
        const exertion=onEnvironment?.(dt,weather,inside,driving,speed,playerSession.player.state.grounded,
          surface,shelterLayer.onStairs?.225:inside?(shelterLayer.opening?.072:.148):playerSession.echo);
        playerSession.travelScale=driving?1:(1-weather.snow*.23)*(exertion?.pace??1);
        playerSession.exertion=exertion;
        window.__ZERANA_WEATHER_DEBUG__=weather;
        if (nightHunt) {
          const doors = clock.phase==='night' ? zombieEntrances(dt,lastPose) : [];
          if(import.meta.env.MODE==='driving-benchmark')window.__ZERANA_NIGHT_DEBUG__=()=>({
            ...nightHunt?.profileCost,
            sectors:nightHunt?.sectors?.groups.map((g,i)=>({left:g.left,initial:g.initial,local:nightHunt.sectors.busy[i]})),
            active:nightHunt?.encounters.map(e=>({kind:e.kind,visible:e.model.visible,state:e.state})),
            remaining:nightHunt?.sectors?.groups.map(g=>g.left),
          });
          nightHunt.update(dt,clock,lastPose,world,physics,{
            street:{field:view.districtField,cars:playerSession.driving,state:shelterLayer.mission.state,speed,inside},
            camera:view.camera,doors,driving,hearing:weather.hearing,stealth:playerSession.player.crouch,
            sight:driving?1:Math.min(1,1-.28*weather.fog-.31*(1-power)+weather.flash),records:details.records,grounded:playerSession.player.state.grounded,
            roads:roadSession.surfaceLayer.records,reveal:view.detailReveal,seed:shelterLayer.mission.state.seed,
          });
        }
        playerSession.gameInterior=Boolean(shelterLayer.inside);
        const equipped = gameInventory?.()?.equipped;
        playerSession.gameCharacter?.holdBat(equipped === 'bat');
        playerSession.gameCharacter?.holdPulse(equipped === 'pulse');
      }
      details.doors?.update(dt,details.records,lastPose,world,
        clock?.phase==='night'&&details.doors.animating.size ? nightHunt?.doorOccupants : undefined);
      playerSession.gameCharacter?.finishDoorPose(dt,playerSession.root.visible);
    }
    const revealChanged=view.detailReveal?.update(view.cellViews,details.records,
      gameWorldReady&&gameControls ? playerSession.lastPose?.foot : undefined,performance.now());
    if(landmarksDirty)syncHorizon();else if(horizonDirty)syncHorizonCoverage();
    else if(revealChanged)horizon?.syncSceneryReveal(view.detailReveal.progress);
    if(horizon) {
      horizon.cullFoggedScenery(view.camera,cameraMode==='walk'&&!activeSite ? view.scene.fog?.far : Infinity);
      if(window.__ZERANA_SCENERY_DEBUG__)window.__ZERANA_SCENERY_DEBUG__.fogCulled=horizon.fogCulledTriangles;
    }
    if((metricsPending||$('diagnostics').open)&&performance.now()>=nextMetrics)refreshMetrics();
  };
  $('diagnostics').addEventListener('toggle',()=>{
    if(!$('diagnostics').open)return;
    playerSession.report();streamSession.report();refreshMetrics();
  });
  roadSession=new RoadSession(view,()=>busy||streamSession.config?.staticPatch?null:streamSession.config,value=>{attribution([value]);$('attribution').hidden=false;},()=>{metricsPending=true;},
    ()=>streamSession.plan?.centerKey);
  roadSession.surfaceLayer=new RoadSurfaceLayer(roadSession,streamSession);
  roadSession.surfaceLayer.toggle.addEventListener('change',syncHorizonCoverage,{signal:roadSession.events.signal});
  roadSession.surfaceLayer.water.toggle.addEventListener('change',syncHorizonCoverage,{signal:roadSession.events.signal});
  const environment=roadSession.surfaceLayer.environment;
  environment.onEnabledChange=syncMapControls;
  $('map-contour-panel').append(environment.filterControls);
  environment.setDepthMode(cameraMode==='map'?'overlay':'ground');
  const addressSearch=new AddressSearch({
    form:$('address-search'),input:$('address-query'),submit:$('address-submit'),
    status:$('address-status'),results:$('address-results'),
    getToken:()=>resolveMapboxToken($('mapbox-token').value,siteToken),
    onSelect:({longitude,latitude,arrival,preset})=>{
      if(!preset)$('source-mode').value='mapbox';
      else if($('source-mode').value==='bridges')$('source-mode').value='synthetic';
      $('place').value=preset??'custom';
      $('longitude').value=arrival?.longitude??longitude;
      $('latitude').value=arrival?.latitude??latitude;
      $('allow-preview').checked=true;
      sourceControls();
      return build({quickStart:true});
    },
  });
  details=new DistrictDetails(view, streamSession, roadSession.surfaceLayer, gameMode);
  if (gameMode) playerSession.driving=details.driving=new DrivingSession(playerSession,details);
  if(import.meta.env.MODE==='driving-benchmark'&&gameMode){
    import('../tests/browser/fixtures/real-driving.mjs').then(({installDrivingFixture})=>
      installDrivingFixture(playerSession,details));
  }
  window.__ZERANA_FACADE_DEBUG__=id=>details.facadeDiagnostics(id);
  window.__ZERANA_ROOF_DEBUG__=id=>details.roofDiagnostics(id);
  window.__ZERANA_PARCEL_FENCES__=()=>details.parcelFenceDiagnostics();
  if(gameMode)streamSession.visualReadiness=gameCellReadiness;
  const terrainFrame=view.onBeforeFrame;
  const nearbyPlace=$('nearby-place');
  let nextPlaceUpdate=0;
  view.onBeforeFrame=dt=>{
    const deadline=performance.now()+STREAM_LIMITS.uploadBudgetMs;
    terrainFrame(dt);
    syncSatelliteStatus();
    const surface=roadSession.surfaceLayer, roadsBefore=surface.completed, waterBefore=surface.water.records.size;
    const terrainIdle=!streamSession.didGpuWork;
    const surfaceBusy=surface.update(deadline,terrainIdle);
    const waterBusy=surface.water.update(deadline,terrainIdle&&!surfaceBusy);
    const layersIdle=terrainIdle&&!surfaceBusy&&!waterBusy;
    const environmentBusy=surface.environment.update(deadline,layersIdle);
    const uploadsAvailable=layersIdle&&!environmentBusy;
    const preparingView=gameMode&&!gameWorldReady;
    const previousDetailStage=details.pending?.stage;
    let detailsChanged=false, visibleDetailsChanged=false, detailUpload=false, interiorWork=false, nextStage;
    // Hidden startup can use the rest of the same frame budget instead of
    // waiting a refresh between adjacent staging steps with no async dependency.
    do{
      nextStage=details.pending?.stage;
      detailsChanged=details.update(deadline,uploadsAvailable)||detailsChanged;
      visibleDetailsChanged ||= details.visibleGeometryChanged;
      detailUpload ||= details.didWarmDetails;
      interiorWork ||= details.didPrepareInterior;
    }while(preparingView&&nextStage!==details.pending?.stage&&performance.now()<deadline);
    if(visibleDetailsChanged)atmosphere.invalidateShadows();
    if(detailsChanged||roadsBefore!==surface.completed||waterBefore!==surface.water.records.size||waterBusy)horizonDirty=true;
    // Give the first skyline an upload slot while the scene is still hidden.
    // Once controls are live the normal terrain and interior budgets win.
    const earlySkyline=preparingView&&pendingScenery.values().next().value?.skyline;
    if((earlySkyline||uploadsAvailable&&!detailsChanged&&!interiorWork&&!detailUpload&&previousDetailStage===details.pending?.stage)&&
      (pendingRelief.size||pendingScenery.size)&&performance.now()<deadline&&performance.now()>=nextHorizonInstall){
      stageScenery();
      const speed=playerSession.player?.state.velocityEcefMetersPerSecond;
      const interval=gameMode&&!gameWorldReady?0:speed&&Math.hypot(...speed)>.25?160:65;
      nextHorizonInstall=performance.now()+interval;
    }
    if(districtLoading&&!busy){
      if(streamSession.error||roadSession.surfaceLayer.error||details.failedCells){
        districtLoading=false;status('Quartier chargé partiellement. Consulte les outils du laboratoire.',true);
      }else if(streamSession.active&&details.initialWindowReady()){
        districtLoading=false;status('Quartier prêt. Utilise les touches pour avancer.');
      }
    }
    const now=performance.now();
    if(now>=nextPlaceUpdate){
      nextPlaceUpdate=now+240;
      const pos=playerSession.player?.state?.ecefPosition;
      if(!busy && world)landmarks.update({enabled:showLandmarks,
        physics:playerSession.physics,flatBase:flatLandmarkBase,horizon,position:pos?ecefToGeodetic(pos):world.geodetic});
      const label=!busy && cameraMode==='walk' && pos ? details.placeAt(pos) : '';
      if(nearbyPlace.textContent!==label)nearbyPlace.textContent=label;
      nearbyPlace.hidden=!label;
    }
  };
  $('runtime-tools').append(playerSession.panel,streamSession.panel,roadSession.panel);
  playerSession.autoResume=cameraMode==='walk'&&!manualMode&&!gameMode;
  $('map-walk').addEventListener('click',()=>setCameraMode('walk'));
  $('map-aerial').addEventListener('click',()=>setCameraMode('map'));
  $('map-satellite').addEventListener('click',()=>{
    setSatellite(!imageryRequested);
    if(imageryRequested&&cameraMode!=='map')setCameraMode('map');
  });
  $('map-reference').addEventListener('click',()=>{
    photoReference=!photoReference;
    view.setPhotoReference(photoReference);
    if(view.world)landmarks.refresh(view.world);
    syncHorizonCoverage();
    syncMapControls();
  });
  $('map-contours').addEventListener('click',()=>environment.setEnabled(!environment.enabled));
  $('map-contour-filters').addEventListener('click',()=>{
    const panel=$('map-contour-panel');panel.hidden=!panel.hidden;
    $('map-contour-filters').setAttribute('aria-expanded',String(!panel.hidden));
  });
  $('real-engineering').addEventListener('change',()=>{if($('real-engineering').checked){$('level').value='19';$('subdivisions').value='32';}if(!manualMode)void build();});
  $('auto-explore').addEventListener('change',()=>{playerSession.autoResume=cameraMode==='walk'&&$('auto-explore').checked;syncWindowPicker();});
  $('side').addEventListener('change',()=>{if(!manualMode&&!busy)streamSession.setWindowSide(Number($('side').value));});
  if(!manualMode)streamSession.$('stream-radius').addEventListener('change',event=>{
    $('side-label').textContent=event.target.value==='window'?'Cellules affichées':'Départ';
    syncWindowPicker();
  });
  modes();
  $('source-mode').addEventListener('change',()=>{
    addressSearch.clear({resetInput:true});streamSession.stop();
    if(!manualMode&&$('source-mode').value==='mapbox')$('side').value='5';
    if($('source-mode').value==='bridges')cameraMode='map';
    sourceControls();loadController?.abort();if(!manualMode)void build();
  });
  $('bridge-preset').addEventListener('change',()=>{sourceControls();if(!manualMode)void build();});
  $('offline-landmark').addEventListener('click',()=>{
    $('source-mode').value='synthetic';sourceControls();void build();
  });
  $('cancel-load').addEventListener('click',()=>loadController?.abort());
  $('controls').addEventListener('submit',event=>{event.preventDefault();void build();});
  $('place').addEventListener('change',()=>{
    const preset=places[$('place').value];
    if(!preset){$('address-query').focus();return;}
    addressSearch.clear({resetInput:true});
    const [lon,lat]=preset;$('longitude').value=lon;$('latitude').value=lat;if(!manualMode)void build();
  });
  for(const id of ['longitude','latitude'])$(id).addEventListener('input',()=>{$('place').value='custom';addressSearch.clear({resetInput:true});});
  for(const name of ['wireframe','normals','metric-grid'])$(name).addEventListener('change',()=>{modes();view.render();refreshMetrics();});
  $('overview').addEventListener('click',()=>{playerSession.pause();view.overview();view.render();refreshMetrics();});
  $('human').addEventListener('click',()=>{playerSession.pause();view.humanView();view.render();refreshMetrics();});
  $('rebase').addEventListener('click',()=>{
    if(!world)return;
    const next=createGeoAnchor(ecefToGeodetic(threeLocalToEcef([512,0,0],world)));
    view.rebase(next);world=next;syncHorizon();rebases++;playerSession.rebase(next);view.render();refreshMetrics();
  });
  window.addEventListener('pagehide',()=>{addressSearch.dispose();suspendGameWorld();finishLoadingRelief();districtScenery?.dispose();horizon?.clear();landmarks?.dispose();details.reset();shelterLayer?.dispose();refugeProps?.dispose();details.doors?.dispose();details.buildings.dispose();details.greenery.dispose();atmosphere.dispose();roadSession.dispose();streamSession.dispose();playerSession.dispose();view.dispose();},{once:true});
  if(!gameMode)void build({quickStart:true});
}catch(error){initializationError=error;status(`Initialisation WebGL impossible : ${error.message}`,true);}

function applyShelterLight(clock,inside=false) {
  if(atmosphere.setMissionTime(clock.time,DAY_SECONDS,CYCLE_SECONDS,inside))horizon?.setSceneryLighting?.(view.atmosphereLighting);
}

function zombieEntrances(dt, pose) {
  if (nightEntrances?.frame === world && (nightEntrances.remaining -= dt) > 0) return nightEntrances.doors;
  const found = details.doors?.zombieEntrances(details.records,pose,world,id=>baseFor(shelterLayer.expedition,id)) ?? [];
  const doors = found.map(door => {
    const sound = threeLocalToEcef(door.threshold,world);
    return {
      ...door,
      get closed() { return door.closed; },
      get passable() { return door.passable; },
      get broken() { return door.broken; },
      hit() {
        const expedition=shelterLayer.expedition;
        const alarm=!door.interior&&expedition.bases.find(b=>b.id===door.building)?.gear.alarm;
        if(alarm)nightHunt?.disturb(sound,18);
        if(!door.interior&&takeImpact(expedition,door.building,door.window?door.id:undefined)){
          onZombieDoor?.({braced:true,alarm,window:door.window});
          return;
        }
        const state = door.hit();
        if(state?.broken)recordBreak(expedition,door);
        if (state) {
          nightHunt?.disturb(sound,state.broken ? 21 : 13,door.id);
          onZombieDoor?.({...state,alarm});
        }
        return state;
      },
    };
  });
  nightEntrances = {frame:world,remaining:.22,doors};
  return doors;
}

export async function loadGameWorld({longitude,latitude,source='mapbox',heading,pitch,zombie,onDamage,doors,doorDamage,brokenPanes,interior,interiorHeight,altitudeMeters,
  onDoorPrompt,onZombieDoor:reportZombieDoor,onZombieNotice,onAlarm,continuing,shelter,fleet,onShelterUpdate,getInventory,camera,onSurvivalTick,onEnvironmentTick}){
  if(initializationError)throw new Error('Zerana n’a pas pu démarrer le rendu 3D.');
  if(!Number.isFinite(longitude)||Math.abs(longitude)>180||!Number.isFinite(latitude)||Math.abs(latitude)>85.0511287798066){
    throw new Error('Les coordonnées de départ sont invalides.');
  }
  const streetArrival=orleansSiteEnabled&&source==='mapbox'&&!interior ? placeArcStreetArrival(longitude,latitude) : undefined;
  const savedHere=continuing&&gameWorldReady&&view.suspended ? gameCheckpoint() : null;
  const canReuse=!!savedHere&&!playerSession.driving?.active&&savedHere.source===source&&savedHere.interior===interior&&
    shelterLayer?.mission.state.seed===shelter?.seed&&
    savedHere.interiorHeight===interiorHeight&&
    savedHere.altitudeMeters===altitudeMeters&&
    Math.abs(savedHere.longitude-longitude)<1e-8&&Math.abs(savedHere.latitude-latitude)<1e-8&&
    savedHere.heading===heading&&savedHere.pitch===pitch&&
    (doors?.length??0)===details.doors.open.size&&(doors??[]).every(id=>details.doors.open.has(id))&&
    JSON.stringify(brokenPanes??[])===JSON.stringify([...details.doors.brokenPanes])&&
    JSON.stringify(doorDamage??[])===JSON.stringify(details.doors.damageSnapshot());
  gameWorldReady=false;
  savedOutdoorOrigin=continuing&&!canReuse&&!interior&&Number.isFinite(altitudeMeters)
    ? geodeticToEcef(geodeticDegrees(degrees(longitude),degrees(latitude),meters(altitudeMeters))) : undefined;
  gameLaunch?.abort();
  const launch = new AbortController();
  gameLaunch = launch;
  gameInventory=getInventory;
  survivalTick=onSurvivalTick;
  onEnvironment=onEnvironmentTick;
  playerSession.travelScale=1;
  playerSession.audioProbeIn=0;
  playerSession.exertion=undefined;
  nightHunt?.dispose();
  nightHunt=undefined;
  nightEntrances=undefined;
  onZombieDoor=reportZombieDoor;
  playerSession.enableGameCharacter(camera === 'first' ? 'first' : 'third',Boolean(interior));
  shelterLayer?.dispose();
  if(shelter)refugeProps??=new RefugeProps(view);
  shelterLayer=shelter ? new ShelterLayer(view,shelter,onShelterUpdate,getInventory,refugeProps) : undefined;
  const furniture=shelterLayer ? refugeProps.load().then(async()=>{
    if(launch.signal.aborted)return;
    await refugeProps.warm();
    if(launch.signal.aborted)return;
    shelterLayer.refreshAppearance();
    details.report();
  }) : undefined;
  details.shelter=shelterLayer;
  if(details.doors)details.doors.boarded=shelterLayer?
    (home,id)=>remainingBoards(baseFor(shelterLayer.expedition,home)?.gear,id):undefined;
  details.buildings.shelterEnabled=Boolean(shelterLayer);
  window.__ZERANA_GAME_VIEW_DEBUG__ = null;
  setGameControls(false);
  details.buildings.prepareMaterials();
  const doorMaterials=details.doors?.visuals.prepare().then(()=>{
    if(!launch.signal.aborted)details.report();
  }).catch(()=>{});
  void details.greenery.loadFurniture();
  // Fetch the shared parked-car pack alongside the street furniture. It
  // is optional and must never gate controls or create a traffic actor.
  if(source==='mapbox'){
    void details.greenery.loadVehicles();
    details.greenery.primeFoliage();
  }
  view.deferRender=true;
  view.suspended=false;
  cameraMode='walk';
  if (shelterLayer) {
    applyShelterLight(shelterLayer.time,Boolean(interior));
  } else if(gameMode) atmosphere.setTimeOfDay('arrival');
  gameSpawnLook=Number.isFinite(heading)&&Number.isFinite(pitch)?{heading,pitch}:
    !continuing&&streetArrival ? {heading:.24,pitch:0} : undefined;
  $('source-mode').value=source;
  $('place').value='custom';
  function setDeparture([lon,lat]){
    $('longitude').value=lon;
    $('latitude').value=lat;
  }
  setDeparture(!continuing&&streetArrival ? streetArrival : [longitude,latitude]);
  $('allow-preview').checked=true;
  $('auto-explore').checked=true;
  sourceControls();
  $('side').value=source==='mapbox'?'5':'3';
  if(canReuse)streamSession.start();
  const reusing=canReuse&&streamSession.active;
  // The resident player is already at the validated checkpoint. Re-running
  // the fresh street spawn filter would eject them from a reused interior.
  launch.reusedCheckpoint=Boolean(reusing);
  if (reusing && shelterLayer) for (const detail of details.records.values()) shelterLayer.mount(detail);
  details.doors?.restore(doors,reusing?undefined:interior,onDoorPrompt,reusing?undefined:interiorHeight,doorDamage,brokenPanes);
  const mapReady=reusing ? true : build({quickStart:true}).then(playable=>{
    if(playable||!continuing||!streetArrival)return playable;
    launch.signal.throwIfAborted();
    savedOutdoorOrigin=undefined;
    setDeparture(streetArrival);
    return build({quickStart:true});
  });
  const encounterRequired=shelterLayer?.time.phase==='night';
  let encounter, retryAfter=0;
  prepareNight=()=>{
    if(launch.signal.aborted||performance.now()<retryAfter)return;
    encounter??=Promise.all([import('./game/zombie.mjs'),import('./game/night-hunt.mjs')])
      .then(async ([{loadZombie,prepareZombie},{NightHunt}])=>{
        const template=await loadZombie();
        if(launch.signal.aborted)return;
        nightHunt=new NightHunt(template,view.scene,encounterRequired?zombie:undefined,onDamage,onZombieNotice,onAlarm);
        if(encounterRequired)await mapReady;
        if(!launch.signal.aborted)void prepareZombie(view,template.scene);
      }).catch(error=>{
        encounter=undefined;
        retryAfter=performance.now()+8000;
        if(!launch.signal.aborted)console.warn('La chasse n’a pas pu être préparée.',error);
      });
    return encounter;
  };
  // Compile against the map's actual fog, lights and shadow settings
  // before the first interactive frame, including a reused checkpoint.
  const [playable] = await Promise.all([
    mapReady, view.scans.load(), encounterRequired ? prepareNight() : undefined,
    interior ? Promise.all([furniture,doorMaterials,details.buildings.interiorWoodLoading]) : undefined,
  ]).catch(error => {
    if(!launch.signal.aborted)loadController?.abort();
    throw new Error('Impossible de charger le monde ou le zombie.', { cause: error });
  });
  launch.signal.throwIfAborted();
  if(!playable)throw new Error(startupTimings?.problem??'Impossible de préparer un point de départ jouable à cet emplacement.');
  if(source==='mapbox')void details.greenery.prepareVehicles();
  shelterLayer?.warm();
  if(shelterLayer&&doorMaterials)void doorMaterials.then(()=>{
    if(!launch.signal.aborted)return details.doors?.visuals.warmPassage();
  }).catch(()=>{});
  if(interior)details.report(); // Include the last texture to resolve in the cold resume snapshot.
  if(!reusing&&continuing)playerSession.driving?.restore(fleet);
}

function gameCellReadiness(key,bundle,includeDetails=true){
  const surface = roadSession.surfaceLayer;
  const { config } = streamSession;
  if(!config.visuals)return null;
  const road = surface.records.get(key);
  if(road?.bundle!==bundle)return surface.failures.get(key)===bundle?'nearby-roads-unavailable':'nearby-roads';
  if(includeDetails&&(road.buildings?.buildings.length || bundle.dressing || config.profile==='district'&&road.buildings ||
    canRenderGroundPlants(bundle.packet,bundle.landCover))){
    const detail = details.records.get(key);
    if(detail?.road!==road || detail.stage!=='ready'){
      return detail?.stage==='unavailable'?'nearby-details-unavailable':'nearby-details';
    }
  }
  if(config.source==='mapbox'&&surface.water.enabled&&(!config.engineering||config.hydro)){
    const water = surface.water.records.get(key);
    if(water?.bundle!==bundle || water.stage!=='ready')
      return surface.water.failures.get(key)===bundle?'nearby-water-unavailable':'nearby-water';
  }
  return null;
}

function gameViewReadiness(keys){
  const { loaded,shown,supported,scheduler } = streamSession;
  if(!keys?.size)return 'nearby-terrain';
  if(scheduler?.terminalFailure(keys))return 'nearby-terrain-unavailable';
  for(const key of keys){
    const bundle = loaded.get(key);
    if(!bundle)return 'nearby-terrain';
    const reason = gameCellReadiness(key,bundle);
    if(reason)return reason;
  }
  for(const key of keys)if(!shown.has(key)||!supported.has(key))return 'nearby-terrain';
  return null;
}

/** Reveal the world only after the presentation window has settled. */
export function waitForGameView({timeoutMs=30000,signal}={}){
  const launch = gameLaunch;
  if(!launch)return Promise.reject(new Error('Aucun monde de jeu en préparation.'));
  const waitSignal = signal ? AbortSignal.any([signal,launch.signal]) : launch.signal;
  return new Promise((resolve,reject)=>{
    let frame, timer, keys, settledFrames=0;
    let reason='world-rebuilding', playable=false, extended=false, landmarkDeadline;
    let checkFrontage=!launch.reusedCheckpoint&&streamSession.config?.source==='mapbox'&&!savedOutdoorOrigin&&
      !details.doors?.resumeInterior&&!playerSession.driving?.active&&!playerSession.active;
    const started = performance.now();
    function clean(){
      if(frame!==undefined)cancelAnimationFrame(frame);
      clearTimeout(timer);
      waitSignal.removeEventListener('abort',cancel);
      if(gameLaunch===launch)view.prepareReflections=false;
    }
    function cancel(){ clean(); reject(waitSignal.reason); }
    function canRetryView(){
      return playable && streamSession.active && !!keys?.size && !streamSession.error && !reason?.endsWith('-unavailable');
    }
    function finish(timedOut){
      clean();
      const result = { ready:!timedOut&&!reason, timedOut, reason, playable, revision, cellCount:keys?.size??0,
        canRetryView:timedOut&&canRetryView(), extended, elapsedMs:Math.round(performance.now()-started) };
      gameWorldReady=result.ready;
      view.deferRender=!result.ready;
      if(result.ready){
        details.restoreArrivalWalls();
        playerSession.gameCharacter?.prepare();
      }
      window.__ZERANA_GAME_VIEW_DEBUG__ = result;
      resolve(result);
    }
    function inspect(){
      playable = !busy && !view.suspended && !!playerSession.player?.state.grounded;
      if(playable){
        const nextKeys = streamSession.playableWindow();
        if(keys!==nextKeys){
          keys = nextKeys;
          settledFrames = 0;
        }
        reason = gameViewReadiness(keys);
        // A frontage can belong to a neighbouring cell absent during
        // bootstrap. Recheck once, after its walls and collisions are ready.
        if(!reason&&checkFrontage){
          checkFrontage=false;
          const foot=playerSession.player.state.ecefPosition;
          const anchor=createGeoAnchor(ecefToGeodetic(foot));
          const bundles=[...keys].map(key=>{
            const bundle=streamSession.loaded.get(key);
            return {...bundle,vehicles:details.records.get(key)?.trees?.vehicles,
              buildings:roadSession.surfaceLayer.records.get(key)?.buildings??bundle.buildings};
          });
          // An improved sight line must not send a valid arrival to a
          // different cell. Keep a safe position when no local view is better.
          const level=streamSession.config.level;
          const sameCell=point=>streamCellKey(scheme.getCellAt(ecefToGeodetic(point),level));
          const current=sameCell(foot);
          const candidates=spawnOrigins(anchor,bundles,undefined,playerSession.player.state.headingRad)
            .filter(candidate=>sameCell(candidate)===current);
          if(candidates.length&&Math.hypot(...ecefToThreeLocal(candidates[0],anchor))>.5&&
             playerSession.reseatArrival(candidates)){
            settledFrames=0;
            reason='checkpoint-reseated';
          }
        }
        if(!reason&&savedOutdoorOrigin){
          const restored=playerSession.reseatArrival([savedOutdoorOrigin],true);
          savedOutdoorOrigin=undefined;
          if(restored){
            settledFrames=0;
            reason='checkpoint-reseated';
          }
        }
        if(!reason && details.doors?.resumeInterior){
          if(!details.resumeArrival()){
            const bundles=[...streamSession.loaded].map(([key,bundle])=>({
              ...bundle,buildings:roadSession.surfaceLayer.records.get(key)?.buildings??bundle.buildings,
            }));
            const nearby=spawnOrigins(world,bundles).filter(origin=>Math.hypot(...ecefToThreeLocal(origin,world))>.5);
            if(!playerSession.reseatArrival(nearby)){
              reason='checkpoint-interior-unavailable';
              return;
            }
            details.doors.resumeInterior=undefined;
            details.doors.resumeInteriorHeight=undefined;
          }
          settledFrames=0;
          reason='checkpoint-reseated';
        }
        if(!reason&&landmarks.foregroundPending){
          landmarkDeadline??=performance.now()+750;
          if(performance.now()<landmarkDeadline)reason='nearby-landmark';
        }
      }else reason = 'world-rebuilding';
    }
    function sample(){
      if(waitSignal.aborted){cancel();return;}
      inspect();
      const optionalScenery=reason==='nearby-landmark';
      if(document.hidden||(reason&&!optionalScenery)){
        view.deferRender=true;
        settledFrames=0;
      }else if(view.deferRender){
        view.deferRender=false;
      }else if(reason){
        settledFrames=0;
      }else settledFrames++;
      if(settledFrames>=2){finish(false);return;}
      if(reason?.endsWith('-unavailable')){finish(false);return;}
      frame = requestAnimationFrame(sample);
    }
    function expire(){
      if(waitSignal.aborted){cancel();return;}
      inspect();
      const remaining=started+timeoutMs+GAME_VIEW_GRACE_MS-performance.now();
      // Geometry, inputs and pending uploads already belong to this launch.
      if(!extended && remaining>0 && !document.hidden && canRetryView()){
        extended=true;
        timer=setTimeout(expire,remaining);
        return;
      }
      reason ??= document.hidden ? 'document-hidden' : 'frame-settling';
      finish(true);
    }
    if(waitSignal.aborted){cancel();return;}
    view.prepareReflections=true;
    waitSignal.addEventListener('abort',cancel,{once:true});
    timer = setTimeout(expire,timeoutMs);
    frame = requestAnimationFrame(sample);
  });
}

export function cancelGameLoad(){gameLaunch?.abort();loadController?.abort();}

export function suspendGameWorld(){
  cancelGameLoad();
  nightHunt?.dispose();
  nightHunt=undefined;
  nightEntrances=undefined;
  onZombieDoor=undefined;
  prepareNight=undefined;
  streamSession?.stop();
  if(view)view.suspended=true;
}

export function strikeGameZombie(){
  if(!gameControls||!playerSession?.active||playerSession.driving?.active||busy||document.hidden)return null;
  const clock=shelterLayer?.time;
  if(clock?.phase!=='night')return null;
  const equipped = gameInventory?.()?.equipped;
  const result = nightHunt?.strike(playerSession.lastPose, world, playerSession.physics, equipped, view.camera);
  if(!result)return null;
  if (playerSession.root.visible) {
    if (equipped === 'pulse') playerSession.gameCharacter?.firePulse();
    else playerSession.gameCharacter?.swing();
  }
  const impact = result.target?.clone().project(view.camera);
  const core = equipped === 'pulse' && playerSession.root.visible && playerSession.gameCharacter?.pulsePose?.core;
  const origin = core ? core.getWorldPosition(core.position.clone()).project(view.camera) : undefined;
  return { ...result, origin, impact };
}

export function gameZombieSnapshot(){
  return shelterLayer?.time.phase==='night'?nightHunt?.snapshot():undefined;
}

export function expeditionContext(){
  if(!shelterLayer||!playerSession?.lastPose)return;
  const driving=playerSession.driving;
  const glass=details.doors?.nearbyPane(details.records,playerSession.lastPose,world,true);
  const pane=glass?.pane.id;
  const nearby=glass??details.doors?.nearbyPane(details.records,playerSession.lastPose,world);
  const here=shelterLayer.roomAt(playerSession.lastPose.footEcef)?.room;
  const room=nearby&&shelterLayer.rooms.get(nearby.door.plan.id);
  const base=room&&shelterLayer.expedition.bases.find(b=>b.id===room.id);
  const shade=here&&base&&here===room?base.curtains:undefined;
  const windowId=nearby?.pane.id;
  const path=()=>{
    if(!glass||!room||driving?.active||shelterLayer.mission.state.carried||remainingBoards(base?.gear,pane)||
      base?.curtains.includes(pane)||!details.doors.brokenPanes.has(pane))return;
    return windowPassage(glass.pane,glass.door,playerSession.lastPose,world,playerSession.physics);
  };
  const car=driving?.cargoTarget();
  const target=here&&!driving?.active&&searchTarget();
  const chair=target?.kind==='carry'&&target.item.kind==='chair'&&!target.item.restored?target.item.id:undefined;
  return {...shelterLayer.context(playerSession.lastPose),driving:!!driving?.active,car,
    still:Math.abs(driving?.active?.speed??0)<.1,
    chair,fixChair:()=>chair!=null&&shelterLayer.repairChair(target.room,target.item),
    windowId,shade,boards:remainingBoards(base?.gear,windowId),crossWindow:path()?()=>{
      const route=path();
      if(!route||!playerSession.player.beginPassage(route))return false;
      playerSession.gameCharacter?.resetFootContacts();
      workNoise(12);
      return true;
    }:undefined,
    retain:()=>driving?.retain(car),pane,fixPane:id=>details.doors?.mendPane(id)};
}

export function crouch(){
  if(!gameControls||!playerSession?.active||playerSession.driving?.active)return;
  return playerSession.stealth=!playerSession.stealth;
}

export function modifyProp(action){
  if(!gameControls||!shelterLayer||!playerSession?.active||busy)return;
  return shelterLayer.modify(action,playerSession.lastPose);
}
export function inspectContainer(item){
  return shelterLayer?.inspect(item,playerSession?.gameCharacter);
}
export function searchTarget(){
  if(!shelterLayer||!playerSession?.lastPose)return;
  return shelterLayer.suggest(playerSession.lastPose,world,playerSession.physics);
}
export function workLocation(){return playerSession?.lastPose?.footEcef;}
export function workNoise(range){
  if(shelterLayer?.time.phase==='night')nightHunt?.disturb(workLocation(),range);
}
export function gameShelterSnapshot(){ return shelterLayer?.snapshot(); }

export function interactShelter(afterDoor=false){
  if (!shelterLayer || !gameControls || !playerSession?.active || busy || document.hidden) return null;
  const {lastPose,physics}=playerSession;
  const result=shelterLayer.interact(lastPose,world,physics,afterDoor);
  if (result?.noise && shelterLayer.time.phase==='night') nightHunt?.disturb(result.noise);
  return result;
}

export function toggleGameDoor(){
  if(!gameControls||!playerSession?.active||busy||document.hidden)return null;
  const actor=playerSession.root.visible&&!playerSession.gameInterior ? playerSession.gameCharacter : undefined;
  const changed=details.doors?.toggle(details.records,playerSession.lastPose,world,
    actor&&((sample)=>actor.reachDoor(sample))) ?? null;
  if(['open','close','glass'].includes(changed)&&shelterLayer?.time.phase==='night')
    nightHunt?.disturb(playerSession.lastPose.footEcef,changed==='glass'?32:changed==='close'?11:8);
  return changed;
}

export function reinforceGameDoor(){
  if (!gameControls || !playerSession?.active || playerSession.driving?.active || busy || document.hidden) return null;
  const pose = playerSession.lastPose;
  const result = details.doors?.reinforce(details.records,pose,world,nightHunt?.doorOccupants) ?? null;
  if (result && !result.blocked && shelterLayer?.time.phase === 'night') nightHunt?.disturb(pose.footEcef);
  return result;
}

export function gameFleetSnapshot(){
  return playerSession?.driving?.snapshot();
}

export function gameVehicleStatus(){
  return gameControls&&playerSession?.active&&!busy ? playerSession.driving?.status() : undefined;
}

export function interactGameVehicle(){
  if(!gameControls||!playerSession?.active||busy||document.hidden)return null;
  return playerSession.driving?.interact()??null;
}

export function gameCameraSnapshot(){ return playerSession?.gameCamera; }

export function toggleGameCamera(){
  if(playerSession?.driving?.active)return playerSession.driving.toggleView();
  if(!playerSession?.gameCamera)return;
  playerSession.gameCamera=playerSession.gameCamera==='third'?'first':'third';
  if(playerSession.player)playerSession.draw(1);
  return playerSession.gameCamera;
}

export function brokenPaneSnapshot(){return [...details.doors.brokenPanes];}

export function gameDoorSnapshot(){
  return details.doors ? [...details.doors.open] : [];
}

export function gameDoorDamageSnapshot(){
  return details.doors?.damageSnapshot();
}

export function setGameBindings(bindings, mouseSensitivity = 1){
  if (!playerSession) return;
  playerSession.setBindings(bindings);
  playerSession.mouseSensitivity = mouseSensitivity;
}

export function setGameGlobalIllumination(enabled){
  return view?.radiance.setEnabled(enabled)??false;
}

export function gameGlobalIlluminationInfo(){
  return view?.radiance.report();
}

export function setGameControls(active){
  gameControls=active;
  if(view){
    view.adaptiveResolution=active&&params.get('fixed-resolution')!=='1';
    // Hold the last presented image while the simulation is stopped. Unlike
    // unloading, this keeps all residents, interactions and queued work.
    view.idle=!active&&gameWorldReady;
    view.idleRedraw=view.idle;
  }
  if(!playerSession)return;
  playerSession.autoResume=active;
  if(active){if(!playerSession.active)playerSession.start();}
  else { playerSession.pause(); details?.doors?.prompt(null); if(shelterLayer)shelterLayer.preview.visible=false; }
}

export function gameCheckpoint(){
  const state=playerSession?.player?.state;
  if(!state?.grounded)return null;
  const position=ecefToGeodetic(state.ecefPosition);
  const interior=details.doors?.interiorAt(state.ecefPosition,details.records);
  return {longitude:position.longitudeRad*180/Math.PI,latitude:position.latitudeRad*180/Math.PI,
    heading:state.headingRad,pitch:state.pitchRad,source:$('source-mode').value,
    ...(interior??{altitudeMeters:position.ellipsoidHeightMeters})};
}

export function gameMapView(){
  const player=playerSession?.player, surface=roadSession?.surfaceLayer;
  if(!player||!surface)return null;
  const {frame,state}=player;
  const expedition=shelterLayer?.expedition;
  const target=expedition?.target;
  const refuge=shelterLayer?.mission.state.refugeEcef;
  const cells=view.cellViews.filter(cell=>cell.root.visible).map(cell=>{
    const key=streamCellKey(cell.packet.id), roads=surface.records.get(key), water=surface.water.records.get(key);
    return {terrain:cell.packet, roads:roads?.cell===cell?roads.packet:null,
      buildings:roads?.cell===cell?roads.buildings:null,
      water:water?.cell===cell?water.packet:null};
  });
  return {frame,foot:ecefToThreeLocal(state.ecefPosition,frame),heading:state.headingRad,cells,
    refuge:refuge && ecefToThreeLocal(refuge,frame),
    signal:target&&ecefToThreeLocal(target,frame),
    relayed:expedition?.signal==='relay',
    threats:shelterLayer?.time.phase==='night'?nightHunt?.encounters.filter(enemy=>enemy.engaged&&enemy.health&&enemy.model.visible&&enemy.position)
      .map(enemy=>ecefToThreeLocal(enemy.position,frame)):undefined};
}
