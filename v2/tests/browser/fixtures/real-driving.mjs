import { Box3, Mesh, Vector3 } from 'three';
import { geodeticDegrees } from '../../../src/geo/geodetic.ts';
import { ecefToGeodetic, geodeticToEcef } from '../../../src/geo/ecef.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../../src/geo/three-frame.ts';
import { MercatorCellScheme } from '../../../src/geo/mercator-cell-scheme.ts';
import { streamCellKey } from '../../../src/streaming/selection.ts';
import { degrees, meters } from '../../../src/geo/units.ts';
import { add, scale, unit } from '../../../src/physics/geometry.ts';
import { vehicleBatch, vehicleGeometry, vehicleMaterial } from '../../../demo/render/vehicle-models.mjs';
import { canRenderGroundPlants, prepareGroundPlantPlots } from '../../../demo/render/ground-plants.mjs';
import { drivenBody } from '../../../demo/render/driven-car.mjs';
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
    const {rig,material}=drivenBody(vehicleMaterial(),pose.body);
    const local={...pose,position:[0,0,0],right:[1,0,0],forward:[0,0,1]};
    const mesh=vehicleBatch(vehicleGeometry(pose.body),material,[local,{
      ...pose,position:[0,0,0],right:[1,0,0],forward:[0,0,1],
    }]);
    mesh.matrixAutoUpdate=false;
    session.view.scene.add(mesh);
    mesh.count=1;
    const car={id:'benchmark-vehicle',key,anchor:frame,pose,mesh,rig,condition:1,fuel:1};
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

  // Camera only. Reaching the point still requires normal movement.
  function aimAt({longitude,latitude,pitch=0,limit=Math.PI}){
    const {frame,state}=session.player;
    const [x,,z]=ecefToThreeLocal(state.ecefPosition,frame);
    const [u,,v]=ecefToThreeLocal(geodeticToEcef(position([longitude,latitude])),frame);
    const delta=Math.atan2(u-x,z-v)-state.headingRad;
    const angle=Math.atan2(Math.sin(delta),Math.cos(delta));
    const turn=n=>Math.min(limit,Math.max(-limit,n));
    session.player.look(turn(angle),turn(pitch-state.pitchRad),true);
    return {distance:Math.hypot(u-x,v-z),angle,grounded:state.grounded};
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

  // Only present in the driving-benchmark build. Return surveyed entrances
  // and generated interior targets in a stable frame for black-box input tests.
  function shelters(){
    return [...district.records.values()].flatMap(detail=>{
      if(!detail.road.cell.root.visible)return [];
      const anchor=detail.road.cell.packet.anchor;
      const location=point=>{
        const geo=ecefToGeodetic(threeLocalToEcef(point,anchor));
        return {longitude:geo.longitudeRad*180/Math.PI,latitude:geo.latitudeRad*180/Math.PI};
      };
      return (detail.building?.doors??[]).filter(p=>p.shelter).map(p=>{
        const {hinge:[x,y,z],width,dx,dz,shelter}=p;
        const id=doorKey(p.building);
        const point=(across,depth)=>location([x+dx*(width/2+across)-dz*depth,y,z+dz*(width/2+across)+dx*depth]);
        const heading=Math.atan2(-dz,-dx);
        const camp=shelter.camp&&location(shelter.camp);
        const room=district.shelter?.rooms.get(id);
        const floors=room&&[...room.floors.values()].filter(Boolean).map(f=>({
          level:f.level,paired:f.paired,bays:f.parking.length,passages:f.passages.map(g=>({id:g.id,label:g.label,open:g.door?.progress})),accessible:f.accessible,labels:f.zones.map(z=>z.label),ms:f.ms,
          fixtures:f.items.length,walkable:f.refresh(room.items),
        }));
        const panes=(p.panes??[]).map(glass=>{
          const {yaw,point:[u,v,w],height,width,clearSpan}=glass;
          const side=d=>({...location([u+Math.sin(yaw)*d,v,w+Math.cos(yaw)*d]),
            heading:Math.atan2(-Math.sign(d)*Math.sin(yaw),Math.sign(d)*Math.cos(yaw))});
          const ready=detail.building.geometry.getAttribute('buildingWindowBand').getY(glass.vertex)===1;
          return {id:glass.id,ready,inside:side(1),outside:side(-1),sill:v-height/2-y,height,width:glass.span??width,clearSpan};
        });
        const bounds=p.building.outer.map(([u,,v])=>[dx*(u-x)+dz*(v-z)-width/2,-dz*(u-x)+dx*(v-z)]);
        const span=[0,1].map(k=>Math.max(...bounds.map(p=>p[k]))-Math.min(...bounds.map(p=>p[k])));
        const garages=detail.building.doors.filter(d=>d.building===p.building&&d.loading&&d.width>=2.35).map(d=>({
          ...location([d.hinge[0]+d.dx*d.width/2+d.dz*2.15,d.floor,d.hinge[2]+d.dz*d.width/2-d.dx*2.15]),
          heading:Math.atan2(-d.dz,-d.dx),width:d.width,depth:d.approachDepth
        }));
        return {id,occupied:district.doors?.interiorAt(session.player.state.ecefPosition,district.records)?.interior===id,span,panes,garages,roof:p.building.roofStyle,mounts:room?.mounted?.map(i=>i.kind),campEcef:shelter.camp&&threeLocalToEcef(shelter.camp,anchor),
          roofAccess:p.roofAccess?.height,deckElevation:p.roofAccess&&p.roofAccess.height-p.floor,
          heightSource:p.building.heightAuthority,vertices:p.building.outer.length,wall:p.building.height,authority:p.building.roofAuthority,rows:p.building.floors,typology:p.building.typology,program:shelter.program,camp,heading,floors,storeys:p.storeys,entry:{...point(0,-1.7),heading},
          items:(room?.items??shelter.items).map((item,i)=>({id:item.id??item.slot??i,kind:item.kind,
            ...(item.kind==='chair'&&item.mesh?{restored:!!item.restored,top:new Box3().setFromBufferAttribute(item.mesh.geometry.attributes.position).max.y}:{}),
            ...(item.mesh&&['cabinet','cooler','linen'].includes(item.kind)?
              {depleted:item.mesh.geometry===district.shelter.geometry.get(item.kind+'Empty')}:{}),
            turn:-item.yaw-heading,level:item.level??0,zone:item.zone,visible:item.mesh?.visible,...location(item.position)}))};
      });
    });
  }
  // Only steer the view. Movement goes through the player's key bindings
  // and normal collision resolution, including on both stair flights.
  function aimInside(id,leg){
    const room=district.shelter.rooms.get(id);
    if(!room)throw Error('Missing floor plan');
    const {plan,handle}=room,routes=plan.room.interior.stairs.routes;
    const route=plan.roofAccess?routes.flat():routes[0];
    const {headingRad,pitchRad,ecefPosition}=session.player.state;
    const here=ecefToThreeLocal(ecefPosition,handle.cell.packet.anchor);
    const unit=room.floors.get(1)?.passages[1];
    const opening=d=>[unit.hinge[0]+unit.dx*.63-unit.dz*d,unit.floor,unit.hinge[2]+unit.dz*.63+unit.dx*d];
    const {hinge,dx,dz,width}=plan;
    const entry=d=>[hinge[0]+dx*width/2-dz*d,plan.floor,hinge[2]+dz*width/2+dx*d];
    const desk=room.items.find(i=>i.kind==='desk'&&i.zone===unit?.label);
    const chair=()=>[desk.position[0]+1.42*Math.sin(desk.yaw),desk.position[1],desk.position[2]+1.42*Math.cos(desk.yaw)];
    const top=leg==='top';
    const box=room.items.find(i=>i.kind==='toolbox'&&i.level===plan.roofAccess?.level);
    const point=()=>[box.position[0]+1.37*Math.sin(box.yaw),box.position[1],box.position[2]+1.37*Math.cos(box.yaw)];
    const goal=leg==='pad'?[plan.shelter.camp[0],plan.roofAccess.height,plan.shelter.camp[2]]:leg==='stand'?point():leg==='parts'?box.position:leg==='hall'?opening(-.95):leg==='inside'?opening(.95):leg==='chair'?chair():
      leg==='desk'?desk.position:leg==='lobby'?entry(1.35):leg==='street'?entry(-1.7):top?route.at(-1):route[leg];
    const floor=room.floors.get(top||leg==='stand'?plan.roofAccess?.level??1:leg==='hall'?1:0);
    const [x,y,z]=here;
    const d=Math.hypot(goal[0]-x,goal[2]-z);
    const via=(leg===0||leg==='stand'||leg==='hall'||top||leg==='lobby')&&d>.45&&floor.guide(here,goal);
    const [u,,v]=via||goal;
    const pitch=leg==='pad'?Math.atan2(1.33,Math.max(d,.2)):leg==='parts'?Math.atan2(1.02,Math.max(d,.2)):leg==='desk'?.37:typeof leg==='string'?.12:y>goal[1]+.2?.46:leg===0?.18:-.14;
    session.player.look(Math.atan2(u-x,z-v)-headingRad,pitch-pitchRad,true);
    return {d,h:y-goal[1],steps:route.length,via:!!via,level:y-plan.floor,inside:unit?.contains(here),indoors:district.shelter.inside,box:box?.id,offset:[x-u,z-v],ground:session.player.state.grounded};
  }
  function studio(id,level,index,side){
    const room=district.shelter.rooms.get(id);
    const gate=room?.floors.get(level)?.passages[index];
    if(!gate)return;
    const {dx,dz,hinge,width,floor:y}=gate;
    const cell=room.handle.cell.packet.anchor;
    const x=hinge[0]+dx*width/2,z=hinge[2]+dz*width/2;
    if(side){
      session.pause();
      const p=[x-dz*side,y,z+dx*side];
      const seated=session.reseatArrival([threeLocalToEcef(p,cell)],true);
      if(seated){
        const {headingRad,pitchRad}=session.player.state;
        session.player.look(Math.atan2(dz*side,dx*side)-headingRad,.1-pitchRad,true);
      }
      session.start();
      if(!seated)throw Error('No standing room by the studio door');
    }
    const [u,h,v]=ecefToThreeLocal(session.player.state.ecefPosition,cell);
    const geo=ecefToGeodetic(threeLocalToEcef([x+dz*.93,y+.025,z-dx*.93],cell));
    const zombie={longitude:geo.longitudeRad*180/Math.PI,latitude:geo.latitudeRad*180/Math.PI,
      altitudeMeters:geo.ellipsoidHeightMeters,yaw:Math.atan2(-dz,dx),health:3,kind:'walker'};
    return {depth:(v-z)*dx-(u-x)*dz,level:h-y,open:gate.door?.progress,key:gate.door?.plan.id,
      broken:gate.door?.broken,hits:room.handle.portals.layer.damage.get(gate.door?.plan.id)?.hits??0,zombie};
  }

  function faceItem(id,slot,side=0,back=1.22,pitch=.87,turn=0){
    const room=district.shelter.rooms.get(id);
    if(!room)throw new Error('Room not loaded');
    const {plan,handle}=room;
    const [x,y,z]=slot===null?plan.shelter.camp:room.items.find(i=>i.id===slot).position;
    const heading=Math.atan2(-plan.dz,-plan.dx)+turn;
    const point=[x+side*Math.cos(heading)-back*Math.sin(heading),y,z+side*Math.sin(heading)+back*Math.cos(heading)];
    if(slot!==null&&room.floors.get(room.heights.findIndex(h=>Math.abs(h-y)<.15))?.clear(point,[x,y,z])===false)return false;
    session.pause();
    const seated=session.reseatArrival([threeLocalToEcef(point,handle.cell.packet.anchor)],true);
    if(seated){
      const {headingRad,pitchRad}=session.player.state;
      session.player.look(heading-headingRad,pitch-pitchRad,true);
    }
    session.start();
    return seated;
  }
  // Use one paused scene, including identical camera, shadows and weather,
  // to compare the cost and actual raster output of the two depth orders.
  async function groundOrder(order,frames=1){
    const view=session.view;
    if(!view.idle||!view.profile)throw Error('Pause a profiled game before sampling');
    const cells=view.cellViews;
    const original=cells.map(c=>c.mesh.renderOrder);
    const gl=view.renderer.getContext();
    const frame=()=>new Promise(requestAnimationFrame);
    try{
      for(const cell of cells)cell.mesh.renderOrder=order;
      view.profile.reset();
      if(frames===1){
        view.renderScene();
        const width=gl.drawingBufferWidth,height=gl.drawingBufferHeight;
        const pixels=new Uint8Array(width*height*4);
        gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        let diffs=0,maxDelta=0,total=0;
        if(!groundOrder.reference)groundOrder.reference=pixels;
        for(let i=0;i<pixels.length;i+=4){
          let delta=0;
          for(let j=i;j<i+3;j++)delta=Math.max(delta,Math.abs(groundOrder.reference[j]-pixels[j]));
          if(delta)diffs++;
          maxDelta=Math.max(maxDelta,delta);
          total+=delta;
        }
        return {diffs,maxDelta,total,width,height};
      }
      const samples=[];
      for(let n=0;n<frames;n++){
        const t=await frame();
        samples.push(t);
        view.renderScene();
      }
      const profile=view.profile.snapshot();
      return {order,frames,ms:samples.at(-1)-samples[0],gpu:profile.gpuMs,cpu:profile.cpuMs,calls:profile.calls.p50,triangles:profile.triangles.p50};
    }finally{
      for(const [i,cell] of cells.entries())cell.mesh.renderOrder=original[i];
    }
  }
  // Same paused camera and meshes. Expand the kit only for the baseline.
  async function wingProfile(id){
    const room=district.shelter.rooms.get(id);
    const batches=room.batches;
    const expanded=[];
    for(const batch of batches)for(let i=0;i<batch.count;i++){
      const mesh=new Mesh(batch.geometry,batch.material);
      batch.getMatrixAt(i,mesh.matrix);
      mesh.matrixAutoUpdate=false;
      mesh.castShadow=mesh.receiveShadow=true;
      room.group.add(mesh);
      expanded.push(mesh);
    }
    const sample=async enabled=>{
      for(const mesh of expanded)mesh.visible=!enabled;
      for(const batch of batches)batch.visible=enabled;
      const view=session.view,gl=view.renderer.getContext();
      view.renderScene();
      const pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
      gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      const info=view.renderer.info.render;
      return {pixels,calls:info.calls,triangles:info.triangles};
    };
    try{
      const before=await sample(false),after=await sample(true),control=await sample(false);
      const compare=b=>{
        let diffs=0,total=0,max=0;
        for(let i=0;i<b.length;i+=4){
          let delta=0;
          for(let k=i;k<i+3;k++)delta=Math.max(delta,Math.abs(b[k]-before.pixels[k]));
          if(delta)diffs++;
          max=Math.max(max,delta);total+=delta;
        }
        return {diffs,max,total,pixels:b.length/4};
      };
      return {meshes:expanded.length,batches:batches.length,calls:[before.calls,after.calls],
        triangles:[before.triangles,after.triangles],delta:compare(after.pixels),control:compare(control.pixels)};
    }finally{
      for(const mesh of expanded)mesh.removeFromParent();
      for(const batch of batches)batch.visible=true;
    }
  }
  // Sample the post-IK heel and toe pads against the same treads as the
  // boots. Compare in one fixed frame, even when the map recentres.
  function traceSteps(){
    const fixed=session.player.frame;
    const rows=[];
    let next;
    const sample=t=>{
      const actor=session.gameCharacter,ik=actor?.footIK;
      if(rows.length>=2400)return;
      if(ik&&actor.root.visible&&session.root.visible&&session.characterUp){
        const {frame,state}=session.player;
        const pad=(marker,bone)=>{
          bone.updateWorldMatrix(true,false);
          const world=marker.clone().applyMatrix4(bone.matrixWorld);
          const local=ecefToThreeLocal(threeLocalToEcef(world.toArray(),frame),fixed);
          const point=world.clone(),normal=ik.up.clone();
          const clearance=session.sampleFoot(world,point,normal)?world.sub(point).dot(normal):null;
          return [...local,clearance];
        };
        rows.push({t,heading:state.headingRad,at:ecefToThreeLocal(state.ecefPosition,fixed),
          grounded:state.grounded,legs:ik.legs.map(leg=>({
            pressure:leg.contact.weight,heel:pad(leg.heelMarker,leg.ankle),toe:pad(leg.toeMarker,leg.forefoot),
          }))});
      }
      next=requestAnimationFrame(sample);
    };
    next=requestAnimationFrame(sample);
    return ()=>{cancelAnimationFrame(next);return rows;};
  }

  // Detailed traces are opt-in. Avoid wrapping all GL calls for ordinary runs.
  function traceInterior(street=false){
    const log=[],undo=[];
    const watch=(object,name,prefix="")=>{
      const run=object?.[name];
      if(!run)return;
      const wrapped=function(...args){
        const at=performance.now();
        try{return run.apply(this,args);}
        finally{
          const cost=performance.now()-at;
          if(cost>(street?3:1)||name==='commitInterior')log.push([prefix+name,Math.round(at),Math.round(cost*10)/10,
            ...(name==='renderBufferDirect'?[args[3]?.type,args[4]?.name,args[4]?.parent?.name,args[3]?.side,!!args[3]?.map]:
              name==='warmMeshes'?args[0].map(mesh=>mesh.name):
              name==='initTexture'?[args[0].name,args[0].image?.width,args[0].image?.height]:[])]);
        }
      };
      object[name]=wrapped;
      undo.push(()=>{if(object[name]===wrapped)object[name]=run;});
    };
    if(street){
      const hooks=[
        ['view',session.view,'onBeforeFrame onFrame warmMeshes render'],
        ['gl',session.view.renderer,'compile render setRenderTarget initTexture'],
        ['stream',district.stream,'update evict present followPlayerWindow'],
        ['roads',district.roads,'update prepare commit'],
        ['details',district,'update release prepareDistrict districtPrepared finish report'],
        ['buildings',district.buildings,'warm prepare commit compile release'],
        ['trees',district.greenery,'warmNext updateLod commit compile'],
        ['doors',district.doors,'stage commit collide update'],
        ['shelter',district.shelter,'update'],
        ['player',session,'update animateCharacter'],
      ];
      for(const [label,target,names] of hooks)for(const method of names.split(' '))watch(target,method,label+'.');
    }
    for(const name of ['stageInterior','compileInterior','commitInterior'])watch(district.buildings,name);
    watch(district,'updateInterior');
    for(const name of ['prepareLayout','furnish','collide','mount'])watch(district.shelter,name);
    for(const name of ['renderScene','warmMesh'])watch(session.view,name);
    watch(session.view.renderer,'renderBufferDirect');
    for(const name of ['linkProgram','getProgramParameter','useProgram','drawElements','drawArrays','texImage2D','getUniformLocation','getShaderInfoLog','getProgramInfoLog','getActiveUniform','getActiveAttrib','getExtension','texSubImage2D','drawElementsInstanced','bufferData','createProgram','shaderSource','compileShader','getError','getParameter'])
      watch(session.view.renderer.getContext(),name);
    return ()=>{undo.forEach(stop=>stop());return log;};
  }
  function traceAccess(exitSide){
    // Exercise both approaches at the same parking spot, without bypassing
    // the in-game clearance checks or forcing the result of the exit.
    if(exitSide===1||exitSide===-1) session.driving.active.side=exitSide;
    const log=[],palm=new Vector3(),target=new Vector3(),normal=new Vector3();
    let next;
    const frame=()=>{
      const t=session.driving.transfer,m=session.gameCharacter?.doorReach?.motion;
      if(t){
        const valid=m?.vehicle&&m.sample(target,normal);
        const gap=valid?m.arm.grip.getWorldPosition(palm).distanceTo(target):null;
        log.push({enter:t.entering,t:performance.now()-t.start,visible:session.root.visible,
          side:t.side,angle:t.car.rig.state.value.w,gap,arm:valid?m.arm.side:null});
      }
      next=requestAnimationFrame(frame);
    };
    next=requestAnimationFrame(frame);
    return ()=>{cancelAnimationFrame(next);return log;};
  }
  window.__ZERANA_REAL_DRIVE_FIXTURE__={traceAccess,traceSteps,traceInterior,wingProfile,groundOrder,park,compareGroundPlants,visit,inspectBuildings,shelters,faceItem,studio,aimInside,aimAt};
}
