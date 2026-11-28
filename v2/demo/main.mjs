import { WaterSurfaceView } from './render/water-surface-view.mjs';
import { prepareRealPatch } from './streaming/real-patch.mjs';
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
import { threeLocalToEcef } from '../src/geo/three-frame.ts';
import { terrainPatchCells } from '../src/world/terrain-patch.ts';
import { syntheticElevation } from '../src/generation/terrain/synthetic-elevation.ts';
import { TerrainSampler } from '../src/generation/terrain/terrain-sampler.ts';
import { buildTerrainCell } from '../src/generation/terrain/terrain-builder.ts';
import { measureTerrainSeams } from '../src/debug/seam-metrics.ts';
import { TerrainView } from './render/terrain-view.mjs';
import { RoadSurfaceLayer } from './roads/surface-layer.mjs';
import { RoadSession } from './roads/road-session.mjs';
import { StreamSession } from './streaming/stream-session.mjs';
import { STREAM_LIMITS, streamCellKey } from '../src/streaming/selection.ts';
import { PLAYER } from '../src/runtime/metric-player.ts';
import { PlayerSession } from './runtime/player-session.mjs';
import { syntheticDistrictStreetStart } from '../src/generation/buildings/synthetic.ts';
import { DistrictDetails } from './render/district-details.mjs';
import { DistrictAtmosphere } from './render/district-atmosphere.mjs';
import { AddressSearch } from './address/search.mjs';
import { BRIDGE_PRESETS, BRIDGE_PRESET_LEVEL, BRIDGE_PRESET_SUBDIVISIONS, bridgeTestPreset, frameBridgePreview } from './bridges/test-preset.mjs';

const $ = id => document.getElementById(id);
const siteToken = String(import.meta.env.VITE_MAPBOX_API_KEY || '').trim();
const buildSha = String(import.meta.env.VITE_BUILD_SHA || 'local');
const params = new URLSearchParams(location.search);
const manualMode = params.get('lab') === 'manual';
const credits = new Set();
const scheme = new MercatorCellScheme();
const wideWindowLoading='Zone de départ prête. Chargement des 25 cellules…';
const places = { paris:[2.35,48.86],semoy:[1.949214,47.932406],equator:[0,0],tanger:[-5.81,35.76],tokyo:[139.69,35.68],antimeridian:[179.99999,35],north:[0,85] };
let view, playerSession, streamSession, roadSession, details, atmosphere, packets=[], world, revision=0, rebases=0, sourceId='', cacheSize=0, busy=false, districtLoading=false, loadController=null, requestRevision=0, providerReport=null;
let cameraMode=params.get('view')==='map'||params.get('source')==='bridges'&&params.get('view')!=='walk'?'map':'walk';
let imageryRequested=params.get('imagery')==='1', photoReference=false, bridgeScene=null;
function status(message,error=false){$('status').textContent=message;$('status').classList.toggle('error',error);}
function refreshMetrics(){
  const seams=measureTerrainSeams(packets,world,{allowSourceSnapshots:true}), snapshot=view.snapshot();
  const rows=[['Cellules',packets.length],['Source',providerReport?'Mapbox / aperçu':sourceId],['Altitude',providerReport?'Datum non résolu — aperçu uniquement':'Ellipsoïdale synthétique'],['Zoom DEM / image',providerReport?`${providerReport.elevationZoom} / ${providerReport.imageryZoom}`:'—'],['Sommets',packets.reduce((n,c)=>n+c.positions.length/3,0)],
    ['Bords comparés',seams.edgePairs],['Écart CPU / m',(seams.maxGapMeters).toExponential(2)],
    ['Estimation Float32 / m',seams.estimatedFloat32GapMeters.toExponential(2)],['Clés différentes',seams.mismatchedKeys],
    ['Samples en cache',cacheSize],['Géométries GPU',snapshot.geometries],['Image p95',snapshot.frameP95Ms===null?'—':`${snapshot.frameP95Ms.toFixed(1)} ms`],['Origines déplacées',rebases]];
  $('metrics').replaceChildren(...rows.flatMap(([name,value])=>{
    const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=name;dd.textContent=String(value);return [dt,dd];
  }));
  window.__ZERANA_TERRAIN_DEBUG__={buildSha,siteTokenConfigured:isPublicMapboxToken(siteToken),revision,rebases,cellCount:packets.length,sourceId,seams,providerReport,...snapshot};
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
  const environment=roadSession.surfaceLayer.environment;
  playerSession.autoResume=onFoot&&!manualMode&&$('auto-explore').checked;
  if(onFoot){
    if(imageryRequested)setSatellite(false);
    if(playerSession.player)playerSession.start({focus:false});
    else view.humanView();
    environment.setDepthMode('ground');
  }else{
    playerSession.pause();
    if(bridgeScene)frameBridgePreview(view,world,bridgeScene);else view.mapView();
    environment.setDepthMode('overlay');
  }
  syncMapControls();
  view.render();
  refreshMetrics();
}

function attribution(values){
  for(const value of values)credits.add(value);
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
async function build({quickStart=false}={}){
  const autoExplore = $('auto-explore').checked;
  let completed=false,bootstrap=null,bootstrapAdopted=false,replacingWorld=false;
  playerSession?.setLoading(true);streamSession?.stop();
  loadController?.abort();
  const request=++requestRevision,controller=new AbortController();loadController=controller;
  const mode=$('source-mode').value, isMapbox=mode==='mapbox', district=mode==='district', bridges=mode==='bridges';
  busy=true;$('build').disabled=true;$('cancel-load').hidden=!isMapbox;syncMapControls();
  status(isMapbox?'Construction du monde réel…':'Construction de la scène synthétique…');
  await new Promise(requestAnimationFrame);
  try{
    const fixture=bridges?bridgeTestPreset($('bridge-preset').value,$('bridge-open').checked):null;
    const requestedPosition=geodeticDegrees(degrees(Number($('longitude').value)),degrees(Number($('latitude').value)),meters(0));
    const position=fixture?.position??(district?syntheticDistrictStreetStart(requestedPosition):requestedPosition);
    const profile=district?'district':bridges?'flat':$('profile').value;
    const engineering=isMapbox&&$('real-engineering').checked;
    const {hydro,level,subdivisions}=resolveHydroPreview(params,{isMapbox,manualMode,
      level:bridges?BRIDGE_PRESET_LEVEL:district?19:Number($('level').value),subdivisions:bridges?BRIDGE_PRESET_SUBDIVISIONS:district?32:Number($('subdivisions').value)});
    if(hydro){
      $('level').value=String(level);
      $('subdivisions').value=String(subdivisions);
    }
    const allowPreview=isMapbox && $('allow-preview').checked,token=isMapbox?resolveMapboxToken($('mapbox-token').value,siteToken):'';
    if(hydro&&!allowPreview)throw new Error('VERTICAL_DATUM_UNRESOLVED');
    const visuals=district||(isMapbox&&!manualMode);
    const streetDetails=isMapbox&&!manualMode;
    const side=district||bridges?3:Number($('side').value);
    const windowSide=!manualMode&&!district&&!bridges?side:3;
    const config={source:isMapbox?'mapbox':'synthetic',profile,level,subdivisions,allowPreview,token,engineering,hydro,visuals,streetDetails,windowSide,
      wideWindow:isMapbox&&!manualMode,staticPatch:bridges,bridgeOpen:isMapbox&&$('bridge-open').checked,
      imagery:isMapbox&&imageryRequested};
    // The synthetic street can start on a cell edge. Install both sides before
    // the player's support probes and camera run for the first time.
    const spawnWindow=autoExplore&&!manualMode&&!bridges&&streamSession.$('stream-radius').value==='window';
    const startupSide=spawnWindow&&!district&&(quickStart||side===5)?1:Math.min(side,3);
    const visibleIds=terrainPatchCells(fixture?.center??position,level,startupSide,spawnWindow);
    const ids=spawnWindow&&startupSide<3?includeSpawnSupport(visibleIds,position,level):visibleIds;
    if(engineering||hydro)bootstrap=await prepareRealPatch(ids,position,config,controller.signal,(n,total)=>{
      if(request===requestRevision)status(`${hydro?'Relief et eau réconciliés':'Terrain et routes aménagés'} : ${n}/${total}`);
    });
    const result=isMapbox&&!bootstrap?await loadMapboxPatch({cells:ids,subdivisions,token,
      allowPreview,signal:controller.signal,layers:'terrain',
      onProgress:(n,total)=>{if(request===requestRevision)status(`Tuiles reçues : ${n}/${total}`);}}):null;
    if(controller.signal.aborted||request!==requestRevision)return;
    const source=bootstrap?{id:bootstrap.bundles[0].packet.sourceId,verticalReference:'UNRESOLVED_DATUM_PREVIEW'}:fixture?.source??result?.source??syntheticElevation(profile);
    const sampler=bootstrap?null:new TerrainSampler(source,undefined,{allowUnresolvedDatumPreview:isMapbox});
    // Bounded static diagnostic generation, not an interactive streaming implementation.
    const next=bootstrap?bootstrap.bundles.map(b=>b.packet):ids.map(id=>buildTerrainCell(id,sampler,subdivisions));
    const testBundles=fixture?next.map(packet=>fixture.makeBundle(packet)):null;
    const preparedPatch=bootstrap??(testBundles?{bundles:testBundles,walkable:new Map(testBundles.filter(b=>b.streetIndex).map(b=>[b.packet,b.streetIndex]))}:null);
    const markerPosition=geodeticRadians(position.longitudeRad,position.latitudeRad,bootstrap?meters(bootstrap.probeHeight):source.heightAt(position));
    const nextWorld=createGeoAnchor(markerPosition);
    if(controller.signal.aborted||request!==requestRevision)return;
    details.reset();roadSession?.reset();streamSession?.stop();
    replacingWorld=true;playerSession.discardGround();
    view.setPatch(next,nextWorld,geodeticToEcef(markerPosition),result?.textures);
    atmosphere.configure(visuals||bridges, district, next[0]);
    if(preparedPatch){
      const renderer=new RoadSurfaceView(view);
      const waterRenderer=new WaterSurfaceView(view);
      for(const b of preparedPatch.bundles){
        renderer.commit(renderer.stage(view.findCell(b.packet.id),b.roadSurface));
        if(b.water)waterRenderer.commit(waterRenderer.stage(view.findCell(b.packet.id),b.water));
      }
    }
    const visibleKeys=new Set(visibleIds.map(streamCellKey));
    packets=next.filter(packet=>visibleKeys.has(streamCellKey(packet.id)));world=nextWorld;bridgeScene=fixture;
    playerSession.install(next,nextWorld,geodeticToEcef(markerPosition),allowPreview,bootstrap?.prepared,{ firstPerson:district,walkable:preparedPatch?.walkable });
    streamSession.install(next,result?.textures,config,preparedPatch,visibleKeys);bootstrapAdopted=!!bootstrap;
    window.__ZERANA_ENGINEERING_DEBUG__={active:!isMapbox&&profile==='engineering',
      source:source.id,...(!isMapbox&&profile.startsWith('engineering')?{...fixtureEngineeringDiagnostics(),
        spawn:fixtureEngineeringSample(position)}:{})};
    sourceId=source.id;cacheSize=sampler?.size||0;sampler?.clear();
    providerReport=result?{snapshotId:result.snapshotId,elevationZoom:result.elevationZoom,imageryZoom:result.imageryZoom,
      requestCount:result.requestCount,waterFallbackCount:result.waterFallbackCount,evidence:result.evidence,
      verticalReference:source.verticalReference,accuracy:'not-certified'}:bootstrap?{engineering,hydro,requestCount:bootstrap.httpActual,elevationZoom:15,imageryZoom:18,verticalReference:source.verticalReference,accuracy:'not-certified'}:null;
    $('source-badge').textContent=fixture?fixture.title:isMapbox?'MAPBOX · RELIEF APPROXIMATIF':district?'QUARTIER GÉNÉRÉ · HORS LIGNE':'SYNTHÉTIQUE · 1 UNITÉ = 1 MÈTRE';
    $('source-badge').classList.toggle('preview-warning',isMapbox);
    $('attribution').hidden=!isMapbox;$('uv-legend').hidden=isMapbox||!$('wireframe').checked;
    credits.clear();if(result)attribution(result.attributions);if(bootstrap)attribution(bootstrap.bundles.flatMap(b=>b.attributions));
    view.setPhotoReference(config.imagery&&photoReference);
    revision++;rebases=0;modes();
    if(cameraMode==='map'&&fixture)frameBridgePreview(view,world,fixture);else if(cameraMode==='map')view.mapView();else view.overview();
    view.render();refreshMetrics();completed=true;
    document.body.dataset.ready=String(revision);
    status(fixture?(fixture.isOpen?'Pont ouvert. Les barrières bloquent la traversée.':'Pont d’essai prêt. Passe à pied pour traverser.'):
      isMapbox?'Terrain reconstruit. Altitudes source approximatives.':'Prêt. Terrain de test, sans appel fournisseur.');
  }catch(error){if(request===requestRevision){
    if(replacingWorld){details.reset();playerSession.discardGround();streamSession.discardGround();roadSession.reset();view.clearPatch();packets=[];}
    status(error.name==='AbortError'&&!replacingWorld?'Chargement annulé ; scène précédente conservée.':error.message,true);
  }}
  finally{if(bootstrap&&!bootstrapAdopted)bootstrap.pool.dispose();if(request===requestRevision){
    busy=false;$('build').disabled=false;$('cancel-load').hidden=true;playerSession?.setLoading(false);syncMapControls();
    if(completed&&bridges){
      roadSession.surfaceLayer.setEnabled(true);
      if(cameraMode==='walk')playerSession.start({focus:false});
    }else if(completed&&autoExplore){
      streamSession.$('stream-network-consent').checked=isMapbox;
      roadSession.surfaceLayer.setEnabled(true);
      streamSession.start();
      if(cameraMode==='walk')playerSession.start({focus:false});
      districtLoading=district&&streamSession.active;
      status(districtLoading?'Construction des rues et des façades…':streamSession.active&&windowSide===5
        ?wideWindowLoading:streamSession.active
        ?cameraMode==='map'?'Prêt : streaming actif. Compare les couches en vue du ciel.':'Prêt : streaming actif. Utilise les touches pour avancer.'
        :'Terrain prêt. Le streaming est disponible dans les outils.');
    }
  }}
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
  view=new TerrainView($('viewport'),error=>status(error,true));
  atmosphere=new DistrictAtmosphere(view);
  if(params.get('time')==='night')$('time-of-day').value='night';
  atmosphere.setTimeOfDay($('time-of-day').value);
  $('time-of-day').addEventListener('change',()=>{atmosphere.setTimeOfDay($('time-of-day').value);view.render();});
  playerSession=new PlayerSession(view,next=>{
    view.rebase(next);world=next;rebases++;playerSession.rebase(next);refreshMetrics();
  });
  const streamNotice=$('stream-notice');
  streamSession=new StreamSession(view,playerSession,(next,attributions)=>{
    const expected=streamSession.config?.windowSide**2;
    const becameComplete=packets.length!==expected&&next.length===expected;
    if(cameraMode==='map'&&(becameComplete||expected===25&&packets.length<9&&next.length===9))view.mapView();
    if(next.length===expected&&$('status').textContent===wideWindowLoading){
      status(cameraMode==='map'?'Prêt : streaming actif. Compare les couches en vue du ciel.':'Prêt : streaming actif. Utilise les touches pour avancer.');
    }
    packets=next;if(attributions?.length)attribution(attributions);refreshMetrics();
    syncSatelliteStatus();
  },message=>{streamNotice.textContent=message;streamNotice.hidden=!message;});
  const playerFrame=view.onFrame;
  view.onFrame=dt=>{playerFrame(dt);streamSession.followPlayerWindow();};
  roadSession=new RoadSession(view,()=>busy||streamSession.config?.staticPatch?null:streamSession.config,value=>{attribution([value]);$('attribution').hidden=false;},refreshMetrics,
    ()=>streamSession.plan?.centerKey);
  roadSession.surfaceLayer=new RoadSurfaceLayer(roadSession,streamSession);
  const environment=roadSession.surfaceLayer.environment;
  environment.onEnabledChange=syncMapControls;
  $('map-contour-panel').append(environment.filterControls);
  environment.setDepthMode(cameraMode==='map'?'overlay':'ground');
  const addressSearch=new AddressSearch({
    form:$('address-search'),input:$('address-query'),submit:$('address-submit'),
    status:$('address-status'),results:$('address-results'),
    getToken:()=>resolveMapboxToken($('mapbox-token').value,siteToken),
    onSelect:({longitude,latitude,arrival})=>{
      $('source-mode').value='mapbox';$('place').value='custom';
      $('longitude').value=arrival?.longitude??longitude;
      $('latitude').value=arrival?.latitude??latitude;
      $('allow-preview').checked=true;
      sourceControls();
      return build({quickStart:true});
    },
  });
  details=new DistrictDetails(view, streamSession, roadSession.surfaceLayer);
  const terrainFrame=view.onBeforeFrame;
  view.onBeforeFrame=dt=>{
    const deadline=performance.now()+STREAM_LIMITS.uploadBudgetMs;
    terrainFrame(dt);
    syncSatelliteStatus();
    const surfaceBusy=!!roadSession.surfaceLayer.pending;
    roadSession.surfaceLayer.update(deadline,!streamSession.didGpuWork&&!streamSession.admission);
    const waterBusy=roadSession.surfaceLayer.water.update(deadline,!surfaceBusy&&!roadSession.surfaceLayer.pending&&!streamSession.didGpuWork&&!streamSession.admission);
    roadSession.surfaceLayer.environment.update(deadline,!waterBusy&&!surfaceBusy&&!roadSession.surfaceLayer.pending&&!streamSession.didGpuWork&&!streamSession.admission);
    if(details.update(deadline,!waterBusy&&!surfaceBusy&&!roadSession.surfaceLayer.pending&&!streamSession.didGpuWork&&!streamSession.admission))atmosphere.invalidateShadows();
    if(districtLoading&&!busy){
      if(streamSession.error||roadSession.surfaceLayer.error||details.failedCells){
        districtLoading=false;status('Quartier chargé partiellement. Consulte les outils du laboratoire.',true);
      }else if(streamSession.active&&details.initialWindowReady()){
        districtLoading=false;status('Quartier prêt. Utilise les touches pour avancer.');
      }
    }
    atmosphere.update();
  };
  $('runtime-tools').append(playerSession.panel,streamSession.panel,roadSession.panel);
  playerSession.autoResume=cameraMode==='walk'&&!manualMode;
  $('map-walk').addEventListener('click',()=>setCameraMode('walk'));
  $('map-aerial').addEventListener('click',()=>setCameraMode('map'));
  $('map-satellite').addEventListener('click',()=>{
    setSatellite(!imageryRequested);
    if(imageryRequested&&cameraMode!=='map')setCameraMode('map');
  });
  $('map-reference').addEventListener('click',()=>{
    photoReference=!photoReference;
    view.setPhotoReference(photoReference);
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
    view.rebase(next);world=next;rebases++;playerSession.rebase(next);view.render();refreshMetrics();
  });
  window.addEventListener('pagehide',()=>{addressSearch.dispose();loadController?.abort();details.reset();details.greenery.dispose();atmosphere.dispose();roadSession.dispose();streamSession.dispose();playerSession.dispose();view.dispose();},{once:true});
  void build({quickStart:true});
}catch(error){status(`Initialisation WebGL impossible : ${error.message}`,true);}
