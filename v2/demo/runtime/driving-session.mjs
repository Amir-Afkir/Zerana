import * as THREE from 'three';
import { MetricPlayer, PLAYER } from '../../src/runtime/metric-player.ts';
import { add, sub, scale, dot, cross, length, unit } from '../../src/physics/geometry.ts';
import { VEHICLE_BODY, passengerVehicle, vehiclePoint } from '../../src/physics/parking-vehicles.ts';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { frameTransform, transformDirection, transformPoint } from '../../src/geo/floating-origin.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { streamCellKey } from '../../src/streaming/selection.ts';
import { animateBody, drivenBody, sampleCarHandle, swingDoor, updateDoor } from '../render/driven-car.mjs';
import { DriverCabin } from '../render/driver-cabin.mjs';
import { vehicleBatch } from '../render/vehicle-models.mjs';
import { MAX_SAVED_CARS, normalizeFleet } from '../game/fleet-save.mjs';
import { savedCar, restoredCar, roadGrip, updateCondition } from './vehicle-state.mjs';
import { loadKg } from '../game/fieldwork.mjs';
import { driveStep, forecastDriveSpeed, loadedChassis } from '../../src/runtime/vehicle-motion.ts';

const scheme = new MercatorCellScheme();
const hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
const vertical = [0, 1, 0];
const lerp = (a, b, t) => add(a, scale(sub(b, a), t));

function inFrame(pose, transform) {
  return { ...pose, position: transformPoint(pose.position, transform),
    right: transformDirection(pose.right, transform), up: transformDirection(pose.up, transform),
    forward: transformDirection(pose.forward, transform) };
}

export class DrivingSession {
  constructor(player, district) {
    this.player = player;
    this.district = district;
    this.taken = new Map();
    this.parked = new Map();
    // Keep the spotlight count fixed. Adding a light on entry would make
    // Three recompile every lit material encountered on the first night drive.
    this.headlights=new THREE.SpotLight(0xffe6bc,0,42,.49,.73,1.42);
    this.headlights.name='player-car-headlights';
    player.view.scene.add(this.headlights,this.headlights.target);
  }

  reset() {
    this.player.view?.districtField?.trackCar(null);
    for (const { mesh } of this.taken.values()) {
      if(!mesh)continue;
      mesh.removeFromParent();
      mesh.material.dispose();
      mesh.dispose();
    }
    if(this.cabin)this.player.view.cabinMirror=null;
    this.cabin?.dispose();
    this.cabin=null;
    this.transfer=null;
    this.taken.clear();
    this.parked.clear();
    this.active = null;
    this.candidate = null;
    this.nextPrompt = 0;
    this.headlights.intensity=0;
  }

  dispose() {
    this.reset();
    this.headlights.removeFromParent();
    this.headlights.target.removeFromParent();
    this.headlights.dispose();
  }

  snapshot() {
    return [...this.taken.values()].map(car=>car===this.active?.car
      ? {...savedCar(car),occupied:true} : savedCar(car));
  }

  restore(rows) {
    for(const entry of normalizeFleet(rows)){
      const car=this.ensureEquipment(restoredCar(entry,this.district.stream.config.level));
      this.taken.set(car.id,car);
      const foot=ecefToThreeLocal(this.player.player.state.ecefPosition,car.anchor);
      if(entry.occupied&&!this.active&&Math.hypot(foot[0],foot[2])<1.2&&Math.abs(foot[1])<1.5){
        this.mountCar(car);
        this.enter(car,1);
      }else this.park(car);
    }
    if(!this.taken.size)return;
    for(const detail of this.district.records.values())if(detail.stage==='ready')this.district.refreshVehicles(detail);
  }

  mountCar(car) {
    const model=car.near??this.district.greenery.vehicleAppearance(car.pose.body);
    const {rig,material}=drivenBody(model.material,car.pose.body);
    car.rig=rig;
    const local={...car.pose,position:[0,0,0],right:[1,0,0],up:vertical,forward:[0,0,1]};
    car.mesh=vehicleBatch(model.geometry,material,[local,local]);
    car.mesh.count=1;
    car.mesh.customDepthMaterial=model.customDepthMaterial;
    car.mesh.matrixAutoUpdate=false;
    car.mesh.name='drivable-'+car.pose.body;
    car.mesh.visible=false;
    this.player.view.scene.add(car.mesh);
    delete car.near;
  }

  prepareParking(detail) {
    const vehicles = [];
    for (const { near, body, vehicles: batch } of detail.trees?.loadLevels ?? []) {
      if (!body) continue;
      for (const [index, vehicle] of batch.entries()) {
        if (this.taken.has(this.id(detail, vehicle))) {
          near.setMatrixAt(index, hiddenMatrix);
          near.instanceMatrix.needsUpdate = true;
        } else vehicles.push(vehicle);
      }
    }
    const anchor = detail.road.bundle.packet.anchor;
    for (const car of this.parked.get(detail.key) ?? []) {
      vehicles.push(inFrame(car.pose, frameTransform(car.anchor, anchor)));
    }
    return vehicles;
  }

  id(detail, vehicle) {
    return `${detail.key}:${vehicle.seed}`;
  }

  approach(car, point, limit) {
    const { player, physics } = this.player;
    const { width, length: size } = VEHICLE_BODY[car.pose.body];
    const relative = sub(point, car.pose.position);
    const gap = Math.max(0, Math.abs(dot(relative, car.pose.right)) - width / 2);
    const endGap = Math.max(0, Math.abs(dot(relative, car.pose.forward)) - size / 2);
    const score = Math.hypot(gap, endGap, dot(relative, car.pose.up) * 1.8);
    if (score >= limit) return null;
    const side = Math.sign(dot(relative, car.pose.right)) || 1;
    const along = Math.max(-size / 2 - .45, Math.min(size / 2 + .45, dot(relative, car.pose.forward)));
    const to = vehiclePoint(car.pose, [side * (width / 2 + .36), 0, along]);
    const delta = frameTransform(car.anchor, player.frame);
    const foot = ecefToThreeLocal(player.state.ecefPosition, player.frame);
    const access = transformPoint(to, delta);
    const up = transformDirection(vertical, delta);
    const travel = sub(access, foot);
    const move = physics.move({ foot: add(foot, scale(up, .04)), up, radius: PLAYER.radiusMeters,
      height: PLAYER.heightMeters }, sub(travel, scale(up, dot(travel, up))));
    return move.limited || length(sub(sub(move.position, foot), travel)) > .65 ? null : {car,side,score};
  }

  park(car) {
    let parked=this.parked.get(car.key);
    if(!parked)this.parked.set(car.key,parked=new Set());
    parked.add(car);
  }

  unpark(car) {
    const parked=this.parked.get(car.key);
    parked?.delete(car);
    if(!parked?.size)this.parked.delete(car.key);
  }

  assess() {
    const { player } = this.player;
    if (!player?.state.grounded || this.active) return null;
    let best = null, nearest = 2.2;
    const consider = (car, point) => {
      const candidate=this.approach(car,point,nearest);
      if(!candidate)return;
      nearest=candidate.score;
      best=candidate;
    };
    for (const detail of this.district.records.values()) {
      if (detail.stage !== 'ready' || !detail.road.cell.root.visible) continue;
      const anchor = detail.road.bundle.packet.anchor;
      const point = ecefToThreeLocal(player.state.ecefPosition, anchor);
      for (const { near, body, vehicles: batch } of detail.trees?.loadLevels ?? []) {
        if (!body||!passengerVehicle(body)) continue;
        for (const pose of batch) {
          const id = this.id(detail, pose);
          if (!this.taken.has(id)) consider({ id, anchor, pose, near, key: detail.key }, point);
        }
      }
      for (const car of this.parked.get(detail.key) ?? []) consider(car, ecefToThreeLocal(player.state.ecefPosition, car.anchor));
    }
    return best;
  }

  ensureEquipment(car) {
    car.fuel??=.35+.55*((car.pose.seed>>>8)%101)/100;
    car.condition??=1;
    car.battery??=.56+(car.pose.seed%37)/100;
    car.tyres??=.68+((car.pose.seed>>>6)%30)/100;
    car.cargo??={searched:false,stock:{}};
    return car;
  }

  cargoTarget(){
    const car=this.active?.car??this.assess()?.car;
    if(!car||!this.taken.has(car.id)&&this.taken.size>=MAX_SAVED_CARS)return;
    return this.ensureEquipment(car);
  }

  retain(car){
    if(!car||this.taken.has(car.id))return;
    this.taken.set(car.id,car);
    this.park(car);
    this.mountCar(car);
    const detail=this.district.records.get(car.key);
    if(detail?.stage==='ready')this.district.refreshVehicles(detail);
  }

  interact() {
    if (this.active) return this.exit();
    const candidate = this.assess();
    if (!candidate) return null;
    const { car, side } = candidate;
    if (!this.taken.has(car.id)&&this.taken.size>=MAX_SAVED_CARS)
      return {action:'blocked',message:'Limite de véhicules récupérés atteinte.'};
    this.ensureEquipment(car);
    if(!car.battery)return {action:'blocked',message:'Batterie vide. Ouvre le sac près du véhicule.'};
    if(car.fuel===0||car.condition===0)return {action:'blocked',message:car.fuel===0?'Réservoir vide.':'Moteur hors service.'};
    if (!this.taken.has(car.id)) {
      this.mountCar(car);
      this.taken.set(car.id,car);
    } else {
      this.unpark(car);
      if(!car.mesh)this.mountCar(car);
    }
    swingDoor(car,side);
    this.beginTransfer(car,side,true);
    return this.enter(car,side);
  }

  enter(car,side) {
    const { view } = this.player;
    // The trunk can only be loaded outside the vehicle.
    const chassis=loadedChassis(car.pose.body,loadKg(car.cargo?.stock??{}));
    this.active = { car, side, chassis, speed: 0, grip:1, sampleIn:0, lean:0, dive:0, previous: car.pose, yaw: 0, pitch: .37 };
    const detail = this.district.records.get(car.key);
    if (detail?.stage === 'ready') this.district.refreshVehicles(detail);
    view.renderer.shadowMap.needsUpdate = true;
    this.player.root.visible = false;
    this.updatePlayer();
    this.player.draw(1);
    this.candidate = null;
    return { action: 'entered' };
  }

  toggleView(){
    const active=this.active;
    if(!active)return;
    active.cabin=!active.cabin;
    if(this.cabin)this.cabin.mirror.next=0;
    active.yaw=0;
    active.pitch=active.cabin?.078:.37;
    return active.cabin?'cabin':'chase';
  }

  look(yaw, pitch) {
    const active = this.active;
    if(active.cabin){
      active.yaw=THREE.MathUtils.clamp(active.yaw+yaw,-.95,.95);
      active.pitch=THREE.MathUtils.clamp(active.pitch+pitch,-.24,.42);
      return;
    }
    active.yaw = (active.yaw + yaw) % (2 * Math.PI);
    active.pitch = THREE.MathUtils.clamp(active.pitch + pitch, .08, 1.22);
  }

  exit() {
    const { car, speed, side } = this.active;
    if (Math.abs(speed) > 1) return { action: 'blocked', message: 'Arrête la voiture pour descendre.' };
    const { player, physics } = this.player;
    const { width, length: size } = VEHICLE_BODY[car.pose.body];
    const toWorld = frameTransform(car.anchor, player.frame);
    const up = transformDirection(vertical, toWorld);
    const offsets = [[side, .32], [-side, .32], [side, -.85], [-side, -.85]];
    for (const [doorSide, z] of offsets) {
      const sill = transformPoint(vehiclePoint(car.pose, [doorSide * width / 2, .18, z]), toWorld);
      const delta = transformDirection(scale(car.pose.right, doorSide * .67), toWorld);
      const { position, limited } = physics.move({ foot: sill, up, radius: PLAYER.radiusMeters,
        height: PLAYER.heightMeters }, delta);
      if (limited || length(sub(position, add(sill, delta))) > .12) continue;
      const key = streamCellKey(scheme.getCellAt(ecefToGeodetic(player.state.ecefPosition), this.district.stream.config.level));
      const destination = this.district.records.get(key);
      if (destination?.stage !== 'ready') continue;
      let walking;
      try { walking = new MetricPlayer(threeLocalToEcef(position, player.frame), player.frame, physics, true); }
      catch { continue; }
      const next = ecefToThreeLocal(walking.state.ecefPosition, car.anchor);
      if (Math.abs(dot(sub(next, car.pose.position), car.pose.right)) < width / 2 + PLAYER.radiusMeters ||
          Math.abs(dot(sub(next, car.pose.position), car.pose.forward)) > size / 2) continue;
      walking.look(player.state.headingRad, -.15, true);
      car.key = key;
      if(z>0)swingDoor(car,doorSide,performance.now(),false);
      this.beginTransfer(car,doorSide,false,walking,z);
      this.park(car);
      this.active = null;
      car.drawnPose=null;
      this.player.touchBrake = false;
      this.player.view.renderer.shadowMap.needsUpdate = true;
      this.district.refreshVehicles(destination);
      this.player.player = walking;
      this.player.root.visible = !this.player.firstPerson;
      this.player.draw(1);
      this.nextPrompt = 0;
      return { action: 'exited' };
    }
    return { action: 'blocked', message: 'Aucun espace libre pour ouvrir une portière.' };
  }

  beginTransfer(car,side,entering,walker=this.player.player,along=.32){
    this.transfer=null;
    const {gameCharacter,gameCamera}=this.player;
    if(gameCamera!=='third'||!gameCharacter?.model||gameCharacter.strike||along<0)return;
    const foot=ecefToThreeLocal(walker.state.ecefPosition,car.anchor);
    const {width}=VEHICLE_BODY[car.pose.body];
    const across=vehiclePoint(car.pose,[side*(width/2+.36),0,.19]);
    // Never interpolate across a bonnet or a wall when entering from far away.
    if(length(sub(foot,across))>1.16)return;
    const frame=createGeoAnchor(ecefToGeodetic(walker.state.ecefPosition));
    const direction=transformDirection(scale(car.pose.right,side*(entering?-1:1)),frameTransform(car.anchor,frame));
    const heading=Math.atan2(direction[0],-direction[2]);
    const forward=transformDirection(car.pose.forward,frameTransform(car.anchor,frame));
    const road=Math.atan2(forward[0],-forward[2]);
    // Stay aft of the rotating panel. Check clearance for the extra step
    // using the player's capsule; the standing exit is already validated.
    const wait=vehiclePoint(car.pose,[side*(width/2+.41),0,-.32]);
    const toWorld=frameTransform(car.anchor,this.player.player.frame);
    const from=transformPoint(foot,toWorld);
    const delta=transformDirection(sub(wait,foot),toWorld);
    const move=this.player.physics.move({foot:from,up:transformDirection(car.pose.up,toWorld),
      radius:PLAYER.radiusMeters,height:PLAYER.heightMeters},delta);
    if(move.limited||length(sub(move.position,add(from,delta)))>.06)return;
    const facing=entering?(gameCharacter.bodyHeading??road):road;
    gameCharacter.resetFacing(facing);
    this.transfer={car,side,entering,heading,road,facing,foot,wait,across,start:car.doorSwing.start};
  }

  drawTransfer(dt){
    const t=this.transfer;
    if(!t)return false;
    const {player,gameCharacter,root,gameCamera,view}=this.player;
    const {car,foot,across,entering,heading,road,facing,wait,side}=t;
    const age=(performance.now()-t.start)*.001;
    const smooth=THREE.MathUtils.smoothstep;
    const approach=entering?smooth(age,0,.32):1-smooth(age,.43,.84);
    const progress=entering?smooth(age,.33,.655):1-smooth(age,.17,.48);
    if(age>(entering?.655:.84)||this.active?.cabin||gameCamera!=='third'||Math.abs(this.active?.speed??0)>.48||
       (!entering&&length(sub(ecefToThreeLocal(player.state.ecefPosition,car.anchor),foot))>.16)){
      this.transfer=null;
      return false;
    }
    // On exit wait behind the closed panel until there is an opening.
    if(!entering&&age<.17){root.visible=false;return true;}
    const bend=smooth(progress,.05,.97);
    const pivot=lerp(foot,wait,approach);
    const p=add(lerp(pivot,across,progress),scale(car.pose.right,-side*bend*.36));
    const towards=entering?heading:road;
    const angle=(a,b,k)=>a+Math.atan2(Math.sin(b-a),Math.cos(b-a))*k;
    const look=entering?angle(angle(facing,towards,smooth(age,0,.135)),road,bend*.70):
      angle(angle(road,heading,1-bend),towards,1-approach);
    const footEcef=threeLocalToEcef(p,car.anchor);
    const body=ecefToThreeLocal(footEcef,player.frame);
    if(view.camera.position.distanceToSquared(new THREE.Vector3(...body))<1.6**2)return false;
    root.visible=true;
    this.player.drawBody({footEcef});
    this.player.characterUp=transformDirection(car.pose.up,frameTransform(car.anchor,player.frame));
    const velocity=t.last&&dt>.001?scale(sub(p,t.last),1/dt):[0,0,0];
    t.last=p;
    const north=dot(velocity,car.pose.forward),left=dot(velocity,car.pose.right);
    const rel=look-road;
    const pace=1.6/Math.max(1.6,Math.hypot(north,left));
    gameCharacter.animate(dt,{heading:look,followLook:true,grounded:true,crouch:bend,
      forward:pace*(north*Math.cos(rel)-left*Math.sin(rel)),right:-pace*(left*Math.cos(rel)+north*Math.sin(rel)),
      exertion:this.player.exertion,sampleFoot:this.player.sampleFoot});
    if(entering&&!t.grasp&&age<.22){
      t.grasp=gameCharacter.reachVehicle((point,normal)=>
        this.transfer===t&&sampleCarHandle(car,side,point,normal));
    }
    return true;
  }

  updatePlayer(dt) {
    const { car, previous, blocked } = this.active;
    const position = threeLocalToEcef(car.pose.position, car.anchor);
    const gravityFrame = createGeoAnchor(ecefToGeodetic(position));
    const forward = transformDirection(car.pose.forward, frameTransform(car.anchor, gravityFrame));
    const last = dt ? threeLocalToEcef(previous.position, car.anchor) : position;
    const velocity = dt ? [(position.xMeters - last.xMeters) / dt, (position.yMeters - last.yMeters) / dt,
      (position.zMeters - last.zMeters) / dt] : [0, 0, 0];
    this.player.player.followVehicle(position, Math.atan2(forward[0], -forward[2]), velocity,
      blocked === 'streaming', blocked === 'obstacle');
  }

  step(dt, input) {
    const active = this.active;
    const { car } = active;
    const { physics, player } = this.player;
    active.previous = car.pose;
    const position = threeLocalToEcef(car.pose.position, car.anchor);
    const gravityFrame = createGeoAnchor(ecefToGeodetic(position));
    const gravityUp = transformDirection(vertical, frameTransform(gravityFrame, player.frame));
    const toWorld = frameTransform(car.anchor, player.frame);
    const pose = inFrame(car.pose, toWorld);
    active.sampleIn-=dt;
    if(active.sampleIn<=0){
      active.grip=roadGrip(gravityFrame.geodetic,this.district.stream.config.level,this.district.records);
      active.sampleIn=.20;
    }
    const power=car.fuel>0&&car.condition>0&&car.battery>0 ? (.48+.52*car.condition) : 0;
    car.battery=Math.max(0,car.battery-dt*(this.headlights.intensity>0?.00042:.00009));
    car.tyres=Math.max(0,car.tyres-dt*Math.abs(active.speed)*.000014);
    const next=driveStep(physics,pose,gravityUp,active.speed,input,dt,'standard',active.grip*(this.weatherGrip??1)*(.78+.22*car.tyres),power,active.chassis);
    updateCondition(car,active.speed,next.speed,next.blocked,dt);
    const acceleration=(next.speed-active.speed)/Math.max(dt,.001);
    active.lean=THREE.MathUtils.damp(active.lean,input.right*Math.min(.055,active.speed**2*.00085),7,dt);
    active.dive=THREE.MathUtils.damp(active.dive,THREE.MathUtils.clamp(-.004*acceleration,-.04,.065),9,dt);
    if (next.pose !== pose) {
      car.pose = inFrame(next.pose, frameTransform(player.frame, car.anchor));
    }
    car.rollAngle=((car.rollAngle??0)+next.speed*dt/.31)%(Math.PI*2);
    active.steering=THREE.MathUtils.damp(active.steering??0,input.right*.32,9,dt);
    active.speed = next.speed;
    active.blocked = next.blocked;
    const wet=this.precipitation??0;
    if(wet>.08||active.sweep){
      const phase=(active.sweep??0)+dt*(3.25+wet*3.1);
      active.sweep=phase>=Math.PI*2&&wet<=.08?0:phase%(Math.PI*2);
    }
    active.input = input;
    this.updatePlayer(dt);
  }

  forecastSpeed(seconds) {
    const active=this.active;
    if(!active)return null;
    // Predict at least the dry, empty-car acceleration so collisions and
    // terrain stay ahead even when leaving a slippery section.
    const profile=active.chassis?.thrust>1?'touring':'standard';
    return active.input?forecastDriveSpeed(active.speed,active.input,seconds,profile):active.speed;
  }

  setNight(night) {
    this.night=night;
    if(!night)this.headlights.intensity=0;
  }

  lightRoad(pose) {
    if(!this.night)return;
    this.headlights.intensity=105;
    const origin=vehiclePoint(pose,[0,.64,1.94]);
    this.headlights.position.fromArray(origin);
    this.headlights.target.position.fromArray(add(origin,add(scale(pose.forward,20),scale(pose.up,-.72))));
  }

  draw(alpha) {
    const { player, view, physics } = this.player;
    if(this.cabin)this.cabin.root.visible=false;
    let activePose;
    for (const car of this.taken.values()) {
      const active = car === this.active?.car;
      const visible=active||Boolean(this.district.records.get(car.key)?.road.cell.root.visible);
      if(!car.mesh){
        if(!visible)continue;
        this.mountCar(car);
      }
      if(car.doorSwing)updateDoor(car);
      car.mesh.visible=visible;
      if (!car.mesh.visible) continue;
      if (!active && car.drawnFrame === player.frame && car.drawnPose === car.pose) continue;
      const pose = inFrame(car.pose, frameTransform(car.anchor, player.frame));
      if (active && this.active.previous !== car.pose) {
        const previous = inFrame(this.active.previous, frameTransform(car.anchor, player.frame));
        pose.position = lerp(previous.position, pose.position, alpha);
        pose.forward = unit(lerp(previous.forward, pose.forward, alpha));
        pose.up = unit(lerp(previous.up, pose.up, alpha));
        pose.right = unit(lerp(previous.right, pose.right, alpha));
      }
      car.mesh.matrix.makeBasis(new THREE.Vector3(...pose.right), new THREE.Vector3(...pose.up),
        new THREE.Vector3(...pose.forward)).setPosition(...pose.position);
      if(active){
        car.mesh.matrix.multiply(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(
          this.active.dive,0,-this.active.lean)));
      }
      animateBody(car,active?this.active:null,this.night);
      car.mesh.matrixWorldNeedsUpdate = true;
      car.drawnFrame = player.frame;
      car.drawnPose = car.pose;
      if (active) activePose = pose;
    }
    view.districtField?.trackCar(activePose);
    if (activePose) {
      const pose = activePose;
      this.lightRoad(pose);
      const up = transformDirection(vertical, frameTransform(createGeoAnchor(ecefToGeodetic(
        player.state.ecefPosition)), player.frame));
      if(this.active.cabin){
        const {car,yaw,pitch}=this.active;
        const {width,roof}=VEHICLE_BODY[car.pose.body];
        if(this.cabin?.body!==car.pose.body){
          this.cabin?.dispose();
          this.cabin=new DriverCabin(view.scene,car.pose.body);
          view.cabinMirror=this.cabin.mirror;
        }
        this.cabin.update(car.mesh.matrix,this.active,width,roof,this.night,this.active.sweep??0);
        car.mesh.visible=false;
        const eye=vehiclePoint(pose,[.345*width/1.76,1.193*roof/1.47,.012]);
        const horizontal=add(scale(pose.forward,Math.cos(yaw)),scale(pose.right,-Math.sin(yaw)));
        const forward=unit(add(scale(horizontal,Math.cos(pitch)),scale(pose.up,-Math.sin(pitch))));
        const target=add(eye,forward);
        view.camera.up.fromArray(pose.up);
        view.camera.position.fromArray(eye);
        view.controls.target.fromArray(target);
        view.camera.lookAt(view.controls.target);
        view.camera.updateMatrixWorld(true);
        return {foot:pose.position,footEcef:threeLocalToEcef(pose.position,player.frame),up,
          forward,target,eye,eyeEcef:threeLocalToEcef(eye,player.frame)};
      }
      const target = add(pose.position, scale(up, 1.55));
      const { yaw, pitch } = this.active;
      const forward = unit(sub(pose.forward, scale(up, dot(pose.forward, up))));
      const heading = add(scale(forward, Math.cos(yaw)), scale(cross(forward, up), Math.sin(yaw)));
      const chase=7.4+Math.min(1.65,Math.abs(this.active.speed)*.095);
      const offset=add(scale(heading,-chase*Math.cos(pitch)),scale(up,chase*Math.sin(pitch)));
      const camera = physics.move({ foot: target, up, height: .3, radius: .15 }, offset);
      const eye = camera.position;
      view.camera.up.fromArray(up);
      view.camera.position.fromArray(eye);
      view.controls.target.fromArray(target);
      view.camera.lookAt(view.controls.target);
      view.camera.updateMatrixWorld(true);
      return { foot: pose.position, footEcef: threeLocalToEcef(pose.position, player.frame), up,
        forward: pose.forward, target, eye, eyeEcef: threeLocalToEcef(eye, player.frame) };
    }
    this.headlights.intensity=0;
    return null;
  }

  status() {
    const now = performance.now();
    if (!this.active && now >= (this.nextPrompt ?? 0)) {
      this.nextPrompt = now + 130;
      this.candidate = this.assess();
    }
    const car=this.active?.car;
    return { driving: Boolean(this.active),transferring:!!this.transfer&&now-this.transfer.start<840,cabin:!!this.active?.cabin,body:car?.pose.body,
      powered:!!car&&car.condition>0&&car.battery>0&&car.fuel>0,nearby: Boolean(this.candidate),
      fuel:Math.ceil((this.active?.car.fuel??0)*100),condition:Math.ceil((this.active?.car.condition??0)*100),
      speedKmh: Math.round(Math.abs(this.active?.speed ?? 0) * 3.6), throttle:this.active?.input?.forward??0,
      blocked: this.active?.blocked ?? null };
  }
}
