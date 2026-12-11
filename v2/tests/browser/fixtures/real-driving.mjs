import { geodeticDegrees } from '../../../src/geo/geodetic.ts';
import { ecefToGeodetic, geodeticToEcef } from '../../../src/geo/ecef.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../../src/geo/three-frame.ts';
import { MercatorCellScheme } from '../../../src/geo/mercator-cell-scheme.ts';
import { streamCellKey } from '../../../src/streaming/selection.ts';
import { degrees, meters } from '../../../src/geo/units.ts';
import { add, scale, unit } from '../../../src/physics/geometry.ts';
import { vehicleBatch, vehicleGeometry, vehicleMaterial } from '../../../demo/render/vehicle-models.mjs';
import { canRenderGroundPlants, prepareGroundPlantPlots } from '../../../demo/render/ground-plants.mjs';
import { doorKey } from '../../../demo/buildings/portal-plan.mjs';

const scheme = new MercatorCellScheme();
const up = [0,1,0];
const position = ([lon,lat]) => geodeticDegrees(degrees(lon),degrees(lat),meters(0));

export function installDrivingFixture(session,district) {
  function park({start,end}) {
    if(district.stream.config?.source!=='mapbox'||!session.active||session.driving.active||
      session.driving.taken.has('benchmark-vehicle'))
      throw new Error('DRIVE_FIXTURE_REQUIRES_PLAYABLE_REAL_WORLD');
    const {frame,state}=session.player;
    const key=streamCellKey(scheme.getCellAt(position(start),district.stream.config.level));
    const detail=district.records.get(key);
    if(detail?.stage!=='ready'||!detail.road.cell.root.visible)throw new Error('DRIVE_FIXTURE_CELL_NOT_READY');
    const startPoint=ecefToThreeLocal(geodeticToEcef(position(start)),frame);
    const endPoint=ecefToThreeLocal(geodeticToEcef(position(end)),frame);
    const foot=ecefToThreeLocal(state.ecefPosition,frame);
    const forward=unit([endPoint[0]-startPoint[0],0,endPoint[2]-startPoint[2]]);
    const right=[forward[2],0,-forward[0]];
    const top=foot[1]+3;
    const ground=session.physics.raycast([startPoint[0],top,startPoint[2]],[0,-1,0],6);
    if(!ground||ground.normal[1]<.9)throw new Error('DRIVE_FIXTURE_GROUND_NOT_FOUND');
    const pose={position:[startPoint[0],top-ground.distance,startPoint[2]],body:'hatchback',seed:42,forward,right,up};
    session.pause();
    const origins=[1.43,-1.43].map(offset=>threeLocalToEcef(add(pose.position,scale(right,offset)),frame));
    if(!session.reseatArrival(origins,true))throw new Error('DRIVE_FIXTURE_PLAYER_NOT_SEATED');
    const mesh=vehicleBatch(vehicleGeometry(pose.body),vehicleMaterial(),[{
      ...pose,position:[0,0,0],right:[1,0,0],forward:[0,0,1],
    }]);
    mesh.matrixAutoUpdate=false;
    session.view.scene.add(mesh);
    const car={id:'benchmark-vehicle',key,anchor:frame,pose,mesh};
    session.driving.taken.set(car.id,car);
    const parked=session.driving.parked.get(key)??new Set();
    parked.add(car);
    session.driving.parked.set(key,parked);
    district.refreshVehicles(detail);
    session.start();
    return {startEcef:threeLocalToEcef(pose.position,frame),endEcef:threeLocalToEcef(endPoint,frame)};
  }

  function compareGroundPlants() {
    let cells=0,roots=0;
    const mismatches=[];
    for(const detail of district.records.values()){
      const {bundle,cell,buildings,packet}=detail.road;
      if(detail.stage!=='ready'||!cell.root.visible||!canRenderGroundPlants(cell.packet,bundle.landCover))continue;
      const reference=prepareGroundPlantPlots(cell.packet,bundle.landCover,buildings,[packet,bundle.water].filter(Boolean),
        detail.building?.approaches);
      const actual=detail.trees?.groundPlants?.userData.selection.plots??new Float32Array();
      if(actual.length!==reference.length||!reference.every((value,index)=>Object.is(value,actual[index])))
        mismatches.push(detail.key);
      cells++;
      roots+=actual.length/4;
    }
    return {cells,roots,mismatches};
  }

  function visit({longitude,latitude,heading,pitch=0}) {
    if(district.stream.config?.source!=='mapbox'||!session.active||session.driving.active)
      throw new Error('STREET_FIXTURE_REQUIRES_PLAYABLE_REAL_WORLD');
    const {frame,state}=session.player;
    const [x,,z]=ecefToThreeLocal(geodeticToEcef(position([longitude,latitude])),frame);
    const top=ecefToThreeLocal(state.ecefPosition,frame)[1]+6;
    const floor=session.physics.raycast([x,top,z],[0,-1,0],14);
    if(!floor||floor.normal[1]<.9)throw new Error('STREET_FIXTURE_GROUND_NOT_FOUND');
    session.pause();
    const seated=session.reseatArrival([threeLocalToEcef([x,top-floor.distance,z],frame)],true);
    if(seated){
      const {headingRad,pitchRad}=session.player.state;
      session.player.look(heading-headingRad,pitch-pitchRad,true);
    }
    session.start();
    if(!seated)throw new Error('STREET_FIXTURE_PLAYER_NOT_SEATED');
  }

  function inspectBuildings(ids) {
    const occupied=district.doors?.interiorAt(session.player.state.ecefPosition,district.records)?.interior;
    return [...district.records.values()].flatMap(detail=>{
      const {road,building}=detail;
      return (building?.renderedBuildings??[]).filter(model=>ids.some(id=>model.id.includes(`/building/${id}/`)))
        .map(model=>{
          const toDegrees=point=>{
            const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(point,road.cell.packet.anchor));
            return [longitudeRad*180/Math.PI,latitudeRad*180/Math.PI];
          };
          const vertices=model.outer.map(toDegrees);
          const {id,kind,typology,groundFloorUse,storefrontCategory,entryEdge,shopFrontEdges,partyWallEdges,houseAccess,
            floors,minHeightMeters,windowlessShaft,publicCrossing,publicExit,garageAccess,storeyStep}=model;
          const plans=building.doors.filter(door=>door.building===model);
          const doors=plans.map(door=>door.collision.edge);
          const entrances=plans.map(({hinge,width,dx,dz,collision,id,storeys})=>{
            const [x,y,z]=hinge;
            const [longitude,latitude]=toDegrees([x+dx*width*.5+dz*1.65,y,z+dz*width*.5-dx*1.65]);
            const progress=detail.portals?.doors.find(door=>door.plan.id===id)?.progress;
            return {id,edge:collision.edge,longitude,latitude,heading:Math.atan2(-dz,-dx),storeys,progress};
          });
          const storefronts=building.stats.shopCornerFaces?.filter(face=>face.id===id)??[];
          const modularStreetFaces=building.stats.modularStreetFaces?.filter(face=>face.id===id)??[];
          const publicEntrances=building.stats.publicEntrances?.filter(entry=>entry.building===id)??[];
          return {id,vertices,kind,typology,groundFloorUse,storefrontCategory,entryEdge,shopFrontEdges,partyWallEdges,
            houseAccess:!!houseAccess,floors,minHeightMeters,windowlessShaft,publicCrossing,publicExit,garageAccess,storeyStep,
            doors,storefronts,modularStreetFaces,entrances,publicEntrances,occupied:occupied===doorKey(model)};
        });
    });
  }

  window.__ZERANA_REAL_DRIVE_FIXTURE__={park,compareGroundPlants,visit,inspectBuildings};
}
