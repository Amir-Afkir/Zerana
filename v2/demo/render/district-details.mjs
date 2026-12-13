import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { streamCellKey } from '../../src/streaming/selection.ts';
import { buildBuildingWallIndex, buildingWallOmissions } from '../../src/physics/building-walls.ts';
import { BuildingView } from './building-view.mjs';
import { BuildingMeshQueue } from './building-mesh-queue.mjs';
import { StreetGreeneryView } from './street-greenery.mjs';
import { gardenArrival } from './district-frontage.mjs';
import { DoorLayer } from '../buildings/door-layer.mjs';
import { insideBuilding, insideRoom, matchesBuildingDoor } from '../buildings/portal-plan.mjs';
import { planHouseFacades } from '../buildings/house-facades.mjs';
import { canRenderGroundPlants } from './ground-plants.mjs';
import { BUILDING_VERSION } from '../../src/generation/buildings/model.ts';
import { vehicleArrival, vehicleSolids } from '../../src/physics/parking-vehicles.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { cityStreetArrival, cityStreetObstacles, cityStreetSolids, trafficArrival, trafficSolids } from './traffic-fixtures.mjs';
import { parcelFenceArrival, parcelFenceSolids } from '../../src/physics/parcel-fence.ts';
import { StreamWorkerPool } from '../streaming/worker-pool.mjs';

const MAX_GEOMETRY_BYTES = 12 * 1024 * 1024;
const MAX_WIDE_GEOMETRY_BYTES = 24 * 1024 * 1024;
const MAX_PLAYABLE_WIDE_GEOMETRY_BYTES = 64 * 1024 * 1024;
const ROOM_ARRIVAL_OFFSETS=[[0,0],...[.6,1.2,1.8].flatMap(radius=>Array.from({length:8},(_,i)=>[
  radius*Math.cos(i*Math.PI/4),radius*Math.sin(i*Math.PI/4),
]))];

/** Optional detail layer over the same cells as the ground and road stream. */
export class DistrictDetails {
  constructor(view, stream, roads, interactiveDoors = false) {
    this.stream = stream;
    this.roads = roads;
    this.buildings = new BuildingView(view,undefined,undefined,interactiveDoors);
    this.meshQueue=new BuildingMeshQueue(view,roads);
    this.buildings.deferInteriors=interactiveDoors;
    this.doors = interactiveDoors ? new DoorLayer(view,door=>this.interiorReady(door)) : null;
    this.buildings.onFacadeAtlasReady = () => this.report();
    this.greenery = new StreetGreeneryView(view);
    this.records = new Map();
    this.pending = null;
    this.bytes = 0;
    this.failedCells = 0;
    this.report();
  }

  get geometryBudget(){
    const config=this.stream.config;
    const wideGame=config?.wideWindow&&config.completeVisuals&&this.stream.sliding&&this.stream.windowSide===5;
    const base=wideGame ? MAX_PLAYABLE_WIDE_GEOMETRY_BYTES :
      config?.wideWindow ? MAX_WIDE_GEOMETRY_BYTES : MAX_GEOMETRY_BYTES;
    // The incoming row must fit while the displayed window still owns its
    // meshes and colliders. Reserve one row only for atomic game transitions.
    if(!config?.completeVisuals||!this.stream.sliding)return base;
    return base+Math.ceil(base/(this.stream.windowSide===5?5:3));
  }

  roofDiagnostics(id) {
    return [...this.records].flatMap(([cell,detail])=>(detail.building?.renderedBuildings??[]).flatMap(building=>{
      if(id&&building.id!==id)return [];
      const {id:buildingId,baseY,height,roofAuthority,roofStyle,roofHeight,roofDirectionDegrees,roofWings,storeyStep}=building;
      const {anchor}=detail.road.bundle.packet;
      const center=building.outer.reduce((sum,point)=>sum.map((value,axis)=>value+point[axis]/building.outer.length),[0,0,0]);
      const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(center,anchor));
      return [{id:buildingId,cell,baseY,wallHeight:height,peak:baseY+height+roofHeight,authority:roofAuthority,
        longitude:longitudeRad*180/Math.PI,latitude:latitudeRad*180/Math.PI,kind:building.kind,floors:building.floors,typology:building.typology,
        style:roofStyle,downhillDegrees:roofDirectionDegrees,wings:roofWings,storeyStep}];
    }));
  }

  facadeDiagnostics(id) {
    return [...this.records].flatMap(([cell,detail])=>(detail.building?.renderedBuildings??[]).flatMap(building=>{
      if(!building.houseAccess || (id && building.id!==id))return [];
      const active=new Set((detail.building.doors??[]).filter(door=>door.building===building).map(door=>door.id));
      const plan=planHouseFacades(building);
      const {anchor}=detail.road.bundle.packet;
      const vertices=building.outer.map(point=>{
        const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(point,anchor));
        return [longitudeRad*180/Math.PI,latitudeRad*180/Math.PI];
      });
      return [{id:building.id,cell,vertices,floors:building.floors,access:building.houseAccess,entryEdge:building.entryEdge,
        entryFraction:building.entryFraction??.5,garage:building.garageAccess,
        openings:plan?[plan.walls,...plan.courtyards].flatMap((edges,ring)=>
          edges.flatMap((openings,edge)=>openings.map(({dimensions,...opening})=>({
            ...opening,ring,edge,...(dimensions ? {interactive:active.has(opening.id)} : {}),
          })))):[]}];
    }));
  }

  parcelFenceDiagnostics() {
    return [...this.records.values()].flatMap(detail=>{
      if(detail.stage!=='ready'||!this.stream.shown?.has(detail.key))return [];
      const {anchor}=detail.road.bundle.packet;
      return (detail.trees?.furnishings??[]).filter(item=>item.parcelBoundary).map(item=>{
        const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(item.position,anchor));
        return {id:item.id,cell:detail.key,longitude:longitudeRad*180/Math.PI,latitude:latitudeRad*180/Math.PI,
          kind:item.kind,bearingRad:item.bearingRad,lengthMeters:item.lengthMeters};
      });
    });
  }

  reset() {
    this.meshQueue.reset();
    this.preparationPool?.dispose();
    this.preparationPool=null;
    this.release(this.pending);
    for (const detail of this.records.values()) this.release(detail);
    this.records.clear();
    this.pending = null;
    this.failedCells = 0;
    this.preparedCells=0;
    this.preparationFallbacks=0;
    this.maxCommitMs=0;
    this.maxGreeneryStageMs=0;
    this.workerPlantCells=0;
    this.report();
  }

  release(detail) {
    if (!detail) return;
    detail.preparation?.controller.abort();
    detail.greeneryWork?.return();
    if (this.pendingInterior?.detail===detail) this.cancelInterior();
    const terrain = detail.road.bundle.packet;
    detail.shelter?.owner.release(detail.shelter);
    this.doors?.discard(detail.stagedPortals);
    this.doors?.release(detail.portals);
    if (detail.hasWalls) this.stream.player.physics?.setBuildingWalls(terrain, null);
    if (detail.hasVehicles) this.stream.player.physics?.setParkedVehicles(terrain, null);
    if(detail.hasVehicles)detail.road.cell.parkedContacts=null;
    if(detail.stage==='ready')this.buildings.view.paintDistrictFrontage(detail.road.cell);
    this.buildings.remove(detail.building);
    this.greenery.remove(detail.trees);
    this.bytes -= detail.residentBytes || 0;
  }

  wallEntries(plans) {
    const entries=new Map();
    for (const {building,collision} of plans) {
      const openings=entries.get(building.id)??[];
      openings.push(collision);
      entries.set(building.id,openings);
    }
    return entries;
  }

  prepareDistrict(detail) {
    if(typeof Worker!=='function')return;
    const session=this.stream.player;
    const {id,anchor,sourceId}=detail.road.bundle.packet;
    const {renderedBuildings=[],doors=[],approaches=[],gardenWalls=[],gardenSolids,soffits}=detail.building??{};
    const trees=detail.trees?.trees??[];
    const traffic=detail.trees?.traffic??[];
    const furnishings=detail.trees?.furnishings??[];
    const fences=parcelFenceSolids(furnishings);
    const citySolids=cityStreetSolids(cityStreetObstacles(furnishings,detail.trees?.lamps??[]));
    const paint=sourceId==='synthetic-district-v1'&&!detail.road.bundle.landCover;
    if(!paint&&!renderedBuildings.length&&!traffic.length&&!fences.length&&!citySolids.length)return;
    const entries=this.doors&&session.physics ? this.wallEntries(doors) : undefined;
    const foot=session.player&&ecefToThreeLocal(session.player.state.ecefPosition,anchor);
    const spawn=session.origin&&ecefToThreeLocal(session.origin,anchor);
    const omissions=buildingWallOmissions(renderedBuildings,entries,foot,spawn);
    const controller=new AbortController();
    const preparation=detail.preparation={controller,omissions,hasEntries:Boolean(entries?.size),state:'waiting'};
    this.preparationPool??=new StreamWorkerPool(1,()=>new Worker(new URL('./district-preparation.worker.mjs',import.meta.url),{type:'module'}));
    const ticket={key:detail.key,revision:this.preparationRevision=(this.preparationRevision??0)+1};
    this.preparationPool.run(ticket,{
      terrain:{id,anchor,sourceId},
      packet:{schema:BUILDING_VERSION,terrainSourceId:sourceId,buildings:renderedBuildings},
      omissions,entries,gardenSolids,soffits,traffic:[...trafficSolids(traffic),...fences,...citySolids],
      frontage:paint ? {approaches,gardens:gardenWalls.map(({line,bed})=>({line,bed})),trees} : null,
    },controller.signal).then(({walls,pixels})=>{
      if(controller.signal.aborted)return;
      preparation.pixels=pixels;
      preparation.validator=walls&&TriangleIndex.adopt(walls.index,walls.positions,walls.indices);
      preparation.state=walls ? 'validate' : 'ready';
      preparation.index=null;
    },()=>{
      if(!controller.signal.aborted)preparation.state='failed';
    });
  }

  districtPrepared(detail,deadline) {
    const preparation=detail.preparation;
    if(!preparation)return true;
    if(preparation.state==='waiting')return false;
    if(preparation.state==='validate')try {
      while(performance.now()<deadline) {
        const result=preparation.validator.next();
        if(!result.done)continue;
        preparation.index=result.value;
        preparation.validator=null;
        preparation.state='ready';
        return true;
      }
      return false;
    } catch {
      preparation.state='failed';
    }
    return true;
  }

  refreshVehicles(detail) {
    const terrain = detail.road.bundle.packet;
    const vehicles = this.driving?.prepareParking(detail) ?? detail.trees?.vehicles ?? [];
    const solid = vehicleSolids(vehicles);
    const index = solid.length ? new TriangleIndex(Float32Array.from(solid.flat()),
      Uint16Array.from({ length: solid.length }, (_, i) => i)) : null;
    if (detail.hasVehicles || index) {
      this.stream.player.physics?.setParkedVehicles(terrain,index);
      detail.road.cell.parkedContacts=vehicles;
      const field=this.buildings.view.districtField;
      if(field&&detail.road.cell.root.visible)field.dirty=true;
    }
    detail.hasVehicles = Boolean(index);
    return vehicles;
  }

  current(detail) {
    return this.roads.records.get(detail.key) === detail.road && this.stream.loaded.get(detail.key) === detail.road.bundle;
  }

  placeAt(ecef) {
    let nearest=16, label='';
    for(const [key,detail] of this.records){
      if(!this.stream.shown?.has(key) || !detail.labels?.length)continue;
      const foot=ecefToThreeLocal(ecef,detail.road.bundle.packet.anchor);
      for(const item of detail.labels){
        const [x,y,z]=item.position;
        const distance=Math.hypot(foot[0]-x,foot[1]-y,foot[2]-z);
        if(distance>=nearest)continue;
        nearest=distance;
        label=item.kind==='bus_stop' ? 'Arrêt · '+item.label : item.label;
      }
    }
    return label;
  }

  initialWindowReady() {
    const shown = this.stream.shown;
    return !!shown?.size && [...shown].every(key => this.records.has(key));
  }

  interiorReady({handle,room}) {
    return !room || handle.detail.building.interiors.has(room.id);
  }

  cancelInterior() {
    this.pendingInterior.layout?.cancel();
    this.buildings.discardInterior(this.pendingInterior.interior);
    this.pendingInterior=null;
  }

  installInterior(detail,interior) {
    this.buildings.commitInterior(interior);
    const {bytes,plan}=interior;
    this.bytes+=bytes;
    detail.residentBytes=(detail.residentBytes||0)+bytes;
    this.shelter?.mount(detail,plan,interior.layout);
    this.doors.visuals.invalidateShadows();
    if(detail.stage==='ready')this.report();
  }

  resumeArrival() {
    const doorLayer=this.doors,session=this.stream.player;
    if(!doorLayer?.resumeInterior||!session.player||session.active)return false;
    const origin=session.requestedOrigin??session.player.state.ecefPosition;
    for(const detail of this.records.values()){
      if(detail.stage!=='ready'||!detail.portals?.cell.root.visible)continue;
      const {anchor}=detail.portals.cell.packet;
      const plan=detail.portals.doors.find(({plan})=>plan.storeys&&matchesBuildingDoor(plan.building,doorLayer.resumeInterior))?.plan;
      if(!plan)continue;
      const [x,,z]=ecefToThreeLocal(origin,anchor);
      if(!insideBuilding(x,z,plan.building))continue;
      const height=plan.floor+(doorLayer.resumeInteriorHeight??0);
      const room=this.shelter?.rooms.get(doorLayer.resumeInterior);
      if(room){
        const level=room.heights.findIndex(y=>Math.abs(height-y)<.3);
        if(level>0&&this.shelter.furnish(room,level))this.shelter.collide(room.handle);
      }
      const keepLevel=height!==plan.floor&&insideRoom(plan,x,height,z);
      const origins=(keepLevel?[height,plan.floor]:[plan.floor]).flatMap(y=>ROOM_ARRIVAL_OFFSETS
        .map(([dx,dz])=>[x+dx,y,z+dz]).filter(([u,y,v])=>insideRoom(plan,u,y,v)));
      if(!session.reseatArrival(origins.map(point=>threeLocalToEcef(point,anchor)),true))continue;
      doorLayer.resumeInterior=undefined;
      doorLayer.resumeInteriorHeight=undefined;
      return true;
    }
    return false;
  }

  updateInterior(allowUpload) {
    if (!this.doors) return false;
    // A requested opening takes priority over a door the player is only facing.
    let door=this.doors.approaching;
    for (const opening of this.doors.animating) if (opening.target&&!this.interiorReady(opening)) {
      door=opening;
      break;
    }
    const detail=door?.handle.detail;
    const plan=detail&&this.current(detail)&&!this.interiorReady(door)?door.room:undefined;
    if (this.pendingInterior&&(this.pendingInterior.detail!==detail||this.pendingInterior.interior.plan!==plan)) {
      this.cancelInterior();
    }
    if (!plan) return false;
    if (!this.pendingInterior) {
      const interior=this.buildings.stageInterior(detail.building,plan);
      if (!interior) return false;
      this.pendingInterior={detail,interior,compiled:false};
      return true;
    }
    if (!allowUpload) return false;
    const work=this.pendingInterior;
    const {interior}=work;
    if (!work.compiled) {
      this.buildings.compileInterior(interior);
      work.layout=this.shelter?.beginLayout(detail,plan);
      work.compiled=true;
      return true;
    }
    if(work.layout){
      const start=performance.now();
      // Looking at the building is speculative. Once the player presses
      // E, use more of the frame to avoid holding a requested door shut.
      const budget=door.target?7:4;
      interior.layout=work.layout.advance(budget);
      if(interior.layout)work.layout=null;
      // Use spare approach frames for uploads. Only publish the floor
      // together with its complete navigation and collision data.
      if(performance.now()-start>=budget||!interior.uploads.length&&work.layout)return true;
    }
    if(interior.uploads.length){
      try { this.buildings.view.warmMesh(interior.uploads.shift()); }
      catch { interior.uploads.length=0; }
    }
    if (!interior.uploads.length&&!work.layout) {
      this.pendingInterior=null;
      this.installInterior(detail,interior);
    }
    return true;
  }

  // A provisional spawn can suppress a whole non-enterable shell to
  // avoid trapping the player. Rebuild only affected cells after reseating.
  restoreArrivalWalls(){
    const session=this.stream.player;
    for(const detail of this.records.values()){
      if(!detail.arrivalOmissions)continue;
      const terrain=detail.road.bundle.packet;
      const foot=ecefToThreeLocal(session.player.state.ecefPosition,terrain.anchor);
      const spawn=ecefToThreeLocal(session.origin,terrain.anchor);
      const entries=detail.portals?this.wallEntries(detail.building.doors):undefined;
      const generated=detail.building.renderedBuildings;
      const omissions=buildingWallOmissions(generated,entries,foot,spawn);
      if(omissions.length>=detail.arrivalOmissions.length)continue;
      const {traffic=[],furnishings=[],lamps=[]}=detail.trees??{};
      const obstacles=cityStreetObstacles(furnishings,lamps);
      const walls=buildBuildingWallIndex(terrain,{...detail.road.buildings,buildings:generated},
        foot,spawn,entries,detail.building.gardenSolids,detail.building.soffits,
        [...trafficSolids(traffic),...parcelFenceSolids(furnishings),...cityStreetSolids(obstacles)]);
      if(walls)detail.hasWalls=session.physics.setBuildingWalls(terrain,walls);
      detail.arrivalOmissions=omissions.length?omissions:null;
    }
  }

  finish(detail) {
    const terrain = detail.road.bundle.packet;
    const player = this.stream.player.player;
    const generated = detail.building?.renderedBuildings??[];
    const vehicles=this.refreshVehicles(detail);
    const traffic=detail.trees?.traffic??[];
    const furnishings=detail.trees?.furnishings??[];
    const fences=parcelFenceSolids(furnishings);
    const cityObstacles=cityStreetObstacles(furnishings,detail.trees?.lamps??[]);
    if (player && (generated.length||vehicles.length||traffic.length||fences.length||cityObstacles.length)) {
      const foot = ecefToThreeLocal(player.state.ecefPosition, terrain.anchor);
      const spawn = ecefToThreeLocal(this.stream.player.origin, terrain.anchor);
      const plans = detail.building?.doors??[];
      detail.portals=this.doors?.commit(detail.stagedPortals);
      detail.stagedPortals=null;
      if(detail.portals){
        detail.portals.detail=detail;
        this.doors.syncPanes(detail.portals);
      }
      const entries = detail.portals ? this.wallEntries(plans) : undefined;
      const {gardenWalls=[],gardenSolids,soffits}=detail.building??{};
      const packet=detail.road.buildings??{schema:BUILDING_VERSION,terrainSourceId:terrain.sourceId};
      const prepared=detail.preparation;
      const omissions=buildingWallOmissions(generated,entries,foot,spawn);
      if(omissions.length&&!this.stream.player.active)detail.arrivalOmissions=omissions;
      const usePrepared=prepared?.state==='ready'&&prepared.hasEntries===Boolean(entries?.size)&&
        prepared.omissions.length===omissions.length&&prepared.omissions.every((id,i)=>id===omissions[i]);
      if(usePrepared)this.preparedCells++;
      else if(prepared)this.preparationFallbacks++;
      const walls = usePrepared ? prepared.index : buildBuildingWallIndex(terrain,{...packet,buildings:generated},
        foot,spawn,entries,gardenSolids,soffits,[...trafficSolids(traffic),...fences,...cityStreetSolids(cityObstacles)]);
      if (walls) detail.hasWalls = this.stream.player.physics.setBuildingWalls(terrain, walls);
      const interior = detail.portals && plans.find(plan => plan.storeys && matchesBuildingDoor(plan.building,this.doors.resumeInterior));
      for (const {plan,room,target} of detail.portals?.doors??[]) {
        const exposed=plan.panes?.some(pane=>this.doors.brokenPanes.has(pane.id));
        if (room && (exposed || target || plan===interior || insideBuilding(foot[0],foot[2],plan.building))) {
          const staged=this.buildings.stageInterior(detail.building,room);
          if (!staged) continue;
          this.installInterior(detail,staged);
          this.buildings.compileInterior(staged);
        }
      }
      if (!interior) {
        const origins=vehicleArrival(vehicles,foot)??trafficArrival(traffic,foot)??parcelFenceArrival(furnishings,foot)??
          cityStreetArrival(cityObstacles,foot)??gardenArrival(gardenWalls,foot);
        if (origins) this.stream.player.reseatArrival(origins.map(point=>threeLocalToEcef(point,terrain.anchor)),true);
      }
    }
    this.buildings.commit(detail.building);
    this.greenery.commit(detail.trees);
    this.buildings.view.paintDistrictFrontage(detail.road.cell,detail.building,detail.trees,detail.preparation?.pixels);
    detail.preparation=null;
    detail.labels=detail.trees?.furnishings?.filter(item=>item.label);
    detail.stage = 'ready';
    this.records.set(detail.key, detail);
    this.pending = null;
  }

  update(deadline, allowUpload) {
    this.didPrepareInterior=false;
    this.didWarmDetails=false;
    this.visibleGeometryChanged=false;
    const windNow=performance.now()/1000;
    this.greenery.windTime.value+=Math.min(.1,windNow-(this.lastWindTime??windNow))*(this.greenery.windRate??1);
    this.lastWindTime=windNow;
    let changed = false;
    const shown = this.stream.shown;
    const prefetch = this.stream.config?.completeVisuals;
    const active = prefetch ? this.stream.plan?.activeKeys : shown;
    const nearby = prefetch ? this.stream.nearbyDetailKeys?.() ?? active : shown;
    const wanted = prefetch ? this.stream.plan?.retained : shown;
    for (const [key, detail] of this.records) if (!this.current(detail)) {
      if(detail.stage==='ready'&&this.shown?.has(key))this.visibleGeometryChanged=true;
      this.release(detail);
      this.records.delete(key);
      changed = true;
    } else if (detail.stage === 'deferred' &&
      (this.bytes+detail.requiredBytes<=this.geometryBudget || !detail.inWindow&&active?.has(key) ||
       !detail.nearby&&nearby?.has(key) ||
       detail.nearby&&detail.window!==nearby&&nearby?.has(key))) {
      this.records.delete(key);
    }
    if (this.shown !== shown) {
      this.shown = shown;
      changed = true;
    }
    for(const key of shown||[])this.greenery.updateLod(this.records.get(key)?.trees);
    if (this.pending && (!this.current(this.pending) ||
      (!shown?.has(this.pending.key) && !wanted?.has(this.pending.key)))) {
      this.release(this.pending);
      this.pending = null;
      changed = true;
    }
    if(this.nearby!==nearby){
      this.nearby=nearby;
      if(prefetch&&this.pending&&!shown?.has(this.pending.key)&&!nearby?.has(this.pending.key)&&
        [...(nearby??[])].some(key=>this.roads.records.has(key)&&!this.records.has(key))){
        this.meshQueue.cancel(this.pending.road);
        this.release(this.pending);
        this.pending=null;
      }
    }
    if (!this.stream.active || !this.stream.config?.visuals || !shown || performance.now() >= deadline) {
      if (changed) this.report();
      return changed;
    }
    if (this.updateInterior(allowUpload)) {
      this.didPrepareInterior=true;
      if (changed) this.report();
      return changed;
    }
    for (const road of this.meshQueue.requests.keys()) {
      const key=streamCellKey(road.cell.packet.id);
      if(this.roads.records.get(key)!==road||!shown.has(key)&&!wanted?.has(key))this.meshQueue.cancel(road);
    }
    const candidates = prefetch ? new Set([...(this.stream.plan?.wanted??[]).filter(cell=>nearby?.has(cell.key)).map(cell=>cell.key),
      ...(this.stream.plan?.wanted.map(cell=>cell.key)??[]),...shown]) : shown;
    const availableRoad=key=>{
      const road=this.roads.records.get(key);
      return this.records.has(key)?undefined:road;
    };
    if (!this.pending) {
      const key = [...candidates].find(key => {
        const road=availableRoad(key);
        return road&&(road.buildings||road.bundle.dressing||road.bundle.landCover?.parkingPaint||
          canRenderGroundPlants(road.bundle.packet,road.bundle.landCover));
      });
      if (key) this.pending = { key, road: this.roads.records.get(key), stage: 'building-mesh' };
    }
    const detail = this.pending;
    if(this.meshQueue.enabled&&detail?.stage==='building-mesh'&&this.meshQueue.needsPreparation(detail.road)&&
      !this.meshQueue.requests.has(detail.road)){
      this.meshQueue.start(detail.road,this.buildings.meshOptions(),true);
    }else if(this.meshQueue.available&&detail){
      for(const key of candidates){
        const road=availableRoad(key);
        if(!this.meshQueue.needsPreparation(road)||this.meshQueue.requests.has(road)||
          road===detail.road&&detail.stage!=='building-mesh')continue;
        this.meshQueue.start(road,this.buildings.meshOptions());
        break;
      }
    }
    if (detail) try {
      if (detail.stage === 'failed') throw new Error('DISTRICT_SHADER');
      if (detail.stage === 'building-mesh' && this.meshQueue.needsPreparation(detail.road)) {
        const road = detail.road;
        const job=this.meshQueue.get(road,this.buildings.meshOptions());
        if(this.meshQueue.enabled&&(!job||job.state==='waiting')){
          if (changed) this.report();
          return changed;
        }
        // A step can land over a cell edge. When that neighbouring road is
        // already scheduled for display, wait for its real support instead
        // of accepting an entrance fitted to temporary ground.
        if(job?.state==='ready'&&this.roads.enabled&&job.dependencies.some(dep=>!dep.road&&active?.has(dep.key)&&
          !this.roads.failures.has(dep.key)&&!this.roads.suspended&&
          !this.stream.scheduler?.terminalFailure(new Set([dep.key])))){
          if (changed) this.report();
          return changed;
        }
        if(job?.state==='ready'){
          detail.plots=job.plots;
          if(job.prepared)detail.building=this.buildings.stagePrepared(road.cell,road.buildings,job.prepared);
        }else{
          if(job)this.meshQueue.fallbacks++;
          if(road.buildings?.buildings.length)detail.building=this.buildings.stage(road.cell, road.buildings, road.streetIndex??road.bundle.streetIndex,id=>{
            const neighbour=this.roads.records.get(streamCellKey(id));
            return neighbour?.streetIndex??neighbour?.bundle.streetIndex;
          });
        }
        this.meshQueue.cancel(road);
        detail.stage = 'greenery-mesh';
      } else if (detail.stage === 'greenery-mesh' || detail.stage === 'building-mesh') {
        const started=performance.now();
        const road = detail.road;
        if(!detail.greeneryWork&&(this.stream.config.profile==='district'||road.bundle.dressing||
          road.bundle.landCover?.parkingPaint||canRenderGroundPlants(road.bundle.packet,road.bundle.landCover))){
          const gardenPlants=detail.building?.gardenWalls.flatMap(wall=>wall.plant?[wall.plant]:[]);
          detail.greeneryWork=this.greenery.prepare(road.cell,{...road.bundle,buildings:road.buildings,roadSurface:road.packet,
            streetIndex:road.streetIndex??road.bundle.streetIndex,districtParking:Boolean(this.driving&&this.stream.config.profile==='district')},
            gardenPlants,detail.building,detail.plots);
        }
        let next;
        if(detail.greeneryWork){
          do{next=detail.greeneryWork.next();}while(!next.done&&performance.now()<deadline);
        }
        this.maxGreeneryStageMs=Math.max(this.maxGreeneryStageMs??0,performance.now()-started);
        if(next&&!next.done){
          if(changed)this.report();
          return changed;
        }
        detail.trees=next?.value;
        detail.greeneryWork=null;
        if(detail.plots)this.workerPlantCells++;
        detail.plots=null;
        const bytes = (detail.building?.stats.bytes || 0) + (detail.trees?.stats.bytes || 0);
        const urgent=!!nearby?.has(detail.key);
        const inWindow=active?.has(detail.key);
        for (const [key, record] of this.records) if (record.residentBytes&&this.bytes + bytes > this.geometryBudget && !shown.has(key) &&
          !nearby?.has(key) && (!wanted?.has(key) || urgent || inWindow&&!active?.has(key))) {
          this.release(record);
          this.records.delete(key);
          changed = true;
        }
        if(urgent&&this.bytes+bytes>this.geometryBudget&&prefetch){
          for(const [key,record] of this.records){
            if(this.bytes+bytes<=this.geometryBudget)break;
            if(!record.residentBytes||!this.stream.releaseOuterCell?.(key))continue;
            this.release(record);
            this.records.delete(key);
            this.visibleGeometryChanged=true;
            changed=true;
          }
        }
        if (this.bytes + bytes > this.geometryBudget) {
          this.release(detail);
          this.records.set(detail.key,{key:detail.key,road:detail.road,stage:'deferred',requiredBytes:bytes,inWindow,nearby:urgent,window:nearby});
          this.pending = null;
          this.report();
          return true;
        }
        this.bytes += bytes;
        detail.residentBytes = bytes;
        this.prepareDistrict(detail);
        detail.stage = 'compile';
      } else if (detail.stage === 'compile' && allowUpload) {
        this.didWarmDetails=true;
        detail.stage = 'waiting';
        Promise.all([this.buildings.compile(detail.building,prefetch), this.greenery.compile(detail.trees,prefetch)]).then(
          () => { if (this.pending === detail) detail.stage = 'building-upload'; },
          () => { if (this.pending === detail) detail.stage = 'failed'; },
        );
      } else if (detail.stage === 'building-upload' && allowUpload) {
        this.didWarmDetails=!!detail.building;
        this.buildings.warm(detail.building);
        detail.stage = detail.trees ? 'greenery-upload' : detail.building?.doors.length&&this.doors ? 'portals' : 'commit';
      } else if (detail.stage === 'greenery-upload' && allowUpload) {
        this.didWarmDetails=true;
        if(this.greenery.warmNext(detail.trees))detail.stage=detail.building?.doors.length&&this.doors ? 'portals' : 'commit';
      } else if (detail.stage === 'portals' && allowUpload) {
        detail.stagedPortals=this.doors.stage(detail.building.cell,detail.building.doors,this.stream.player.physics);
        if(detail.stagedPortals){
          this.didWarmDetails=true;
          detail.stage='waiting';
          Promise.resolve(this.doors.visuals.compile(detail.stagedPortals.meshes)).then(
            ()=>{if(this.pending===detail)detail.stage='portal-upload';},
            ()=>{if(this.pending===detail)detail.stage='failed';},
          );
        }else detail.stage='commit';
      } else if (detail.stage === 'portal-upload' && allowUpload) {
        this.didWarmDetails=true;
        this.buildings.view.warmMeshes(detail.stagedPortals.meshes);
        detail.stage='commit';
      } else if (detail.stage === 'commit' && allowUpload) {
        if(this.districtPrepared(detail,deadline)){
          this.didWarmDetails=true;
          const started=performance.now();
          this.finish(detail);
          this.maxCommitMs=Math.max(this.maxCommitMs??0,performance.now()-started);
          this.visibleGeometryChanged=shown.has(detail.key)||this.visibleGeometryChanged;
          changed = true;
        }
      }
    } catch(error) {
      this.meshQueue.cancel(detail.road);
      this.release(detail);
      this.records.set(detail.key, { key: detail.key, road: detail.road, stage: 'unavailable', reason:error.message });
      this.pending = null;
      this.failedCells++;
      changed = true;
    }
    if (changed) this.report();
    return changed;
  }

  report() {
    const cells = [...this.records].filter(([key]) => this.stream.shown?.has(key)).map(([key, detail]) => ({
      key, stage: detail.stage, buildings: detail.building?.stats.buildingCount || 0,
      elevatedBuildings:detail.building?.soffits?.size??0,
      surveyedRoofs:detail.building?.renderedBuildings.filter(building=>building.roofAuthority==='surveyed').length??0,
      datedBuildings:detail.building?.renderedBuildings.filter(building=>building.constructionYear!==undefined).length??0,
      facadeOpenings: detail.building?.stats.detailedBays || 0,
      roofUnits: detail.building?.stats.roofUnits??[],coolers:detail.building?.stats.coolers??0,
      houseWindows: detail.building?.stats.houseWindows || 0,
      facadeModules: detail.building?.stats.facadeModules || 0,
      shopDisplays: detail.building?.stats.shopDisplays || 0,
      shopWindows: detail.building?.stats.shopWindows ?? 0,
      shopFrontages: detail.building?.stats.shopFrontages ?? {},
      timberFronts: detail.building?.stats.timberFronts ?? 0,
      balconies:detail.building?.stats.balconies??0,
      balconyFamilies:detail.building?.stats.balconyFamilies??{},
      playableBalconies:detail.building?.doors.filter(plan=>plan.balcony).length??0,
      doors: detail.portals?.doors.length || 0,
      panes:detail.building?.doors.reduce((n,plan)=>n+(plan.panes?.length??0),0)??0,
      interiors: detail.building?.interiors.size || 0,
      stairs: detail.building?.doors.reduce((count,door)=>count+Math.max(0,door.storeys-1),0) || 0,
      gardenWalls:detail.building?.gardenWalls.length || 0,
      parcelHedges:detail.trees?.furnishings.filter(item=>item.id?.startsWith('mapped/hedge/parcel-hedge/')).length??0,
      parcelFencePanels:detail.trees?.furnishings.filter(item=>item.parcelBoundary).length??0,
      groundPlants:(detail.trees?.groundPlants?.userData.selection.plots.length??0)/4,
      activeGroundPlants:detail.trees?.groundPlants?.geometry.instanceCount??0,
      bankPlants:detail.trees?.groundPlants?.userData.bankPlants??0,
      bankHerbs:detail.trees?.groundPlants?.userData.bankHerbs??0,
      trees: detail.trees?.trees.length || 0,
      surveyedTrees: detail.trees?.trees.filter(tree=>tree.id.startsWith('mapped/tree/ign-crown/')).length??0,
      forestFerns: detail.trees?.ferns.length || 0,
      streetLamps: detail.trees?.lamps.length || 0, streetFurniture:detail.trees?.furnishings?.length || 0,
      manhattanFixtures: (detail.trees?.lamps.filter(item=>item.variant==='manhattan').length??0)+
        (detail.trees?.furnishings?.filter(item=>item.kind.startsWith('ny-')).length??0),
      sidewalkScenes:detail.trees?.furnishings?.filter(item=>item.kind.startsWith('street-')).map(item=>item.kind)??[],
      curbBays: detail.road?.bundle?.dressing?.curbBays?.length??0,
      fleet: detail.trees?.vehicles?.map(v=>v.body)??[],
      parkedVehicles: detail.trees?.vehicles?.length??0,
      trafficSignals: (detail.trees?.traffic??[]).filter(item=>item.model.startsWith('signal')).length,
      stopSigns: (detail.trees?.traffic??[]).filter(item=>item.model.startsWith('stop')).length,
      collidable: detail.hasWalls === true,
    }));
    window.__ZERANA_DISTRICT_DEBUG__ = { cells, residentBytes: this.bytes, maxGeometryBytes: this.geometryBudget,
      failedCells: this.failedCells,
      deferredCells:[...this.records.values()].filter(detail=>detail.stage==='deferred').length,
      unavailableKeys:[...this.records.values()].filter(detail=>detail.stage==='unavailable').map(({key,reason})=>({key,reason})),
      preparation:{workerAdoptions:this.preparedCells??0,fallbacks:this.preparationFallbacks??0,maxCommitMs:this.maxCommitMs??0,
        workerPlantCells:this.workerPlantCells??0,maxGreeneryStageMs:this.maxGreeneryStageMs??0},
      buildingMeshWorker:{completed:this.meshQueue.completed,maxMs:this.meshQueue.maxMs,fallbacks:this.meshQueue.fallbacks,
        reused:this.meshQueue.reused,retainedBytes:this.meshQueue.retained.bytes},
      importedFurnitureModels:this.greenery.furniture?.size??0,
      manhattanKitModels:this.greenery.manhattanModels?.size??0,
      detailedRefugeProps:this.shelter?.props.models.size??0,
      doorWood:this.doors?.visuals.textures.length?'poly-haven':'fallback',
      interiorWood:this.buildings.interiorWood?.zeranaInteriorWoodReady.value?'poly-haven':'fallback',
      prefetchedKeys:[...this.records].filter(([key,detail])=>detail.stage==='ready'&&!this.stream.shown?.has(key)).map(([key])=>key),
      facadeAssets: this.buildings.facadeAtlas?.zeranaFacadeReady.value === 1 ? 'poly-haven' : 'procedural',
      architectureMaterials: this.buildings.view.scans?.uniforms?.architectureScansReady?.value === 1 ? 'poly-haven' : 'base' };
  }
}
