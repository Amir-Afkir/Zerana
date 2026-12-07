import { geodeticDegrees } from '../../../src/geo/geodetic.ts';
import { geodeticToEcef } from '../../../src/geo/ecef.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../../src/geo/three-frame.ts';
import { MercatorCellScheme } from '../../../src/geo/mercator-cell-scheme.ts';
import { streamCellKey } from '../../../src/streaming/selection.ts';
import { degrees, meters } from '../../../src/geo/units.ts';
import { add, scale, unit } from '../../../src/physics/geometry.ts';
import { vehicleBatch, vehicleGeometry, vehicleMaterial } from '../../../demo/render/vehicle-models.mjs';
import { canRenderGroundPlants, prepareGroundPlantPlots } from '../../../demo/render/ground-plants.mjs';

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
  window.__ZERANA_REAL_DRIVE_FIXTURE__={park,compareGroundPlants};
}
