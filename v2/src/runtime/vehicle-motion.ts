import { add, sub, scale, dot, cross, length, unit } from '../physics/geometry.js';
import { VEHICLE_BODY, vehiclePoint } from '../physics/parking-vehicles.js';
import type { ParkedVehicle } from '../physics/parking-vehicles.js';
import type { PhysicsWorld } from '../physics/terrain-physics.js';
import type { Vec3 } from '../geo/linear.js';

const approach = (value:number, target:number, amount:number) =>
  value + Math.sign(target - value) * Math.min(amount, Math.abs(target - value));

// Fictional tuning, with force in newtons and total running mass in kg.
// Keep the original compact as the reference for the streaming forecast.
const chassis={
  hatchback:{mass:1120,drive:4480,brake:11200,grip:1},
  estate:{mass:1490,drive:5340,brake:14200,grip:.96},
  cab:{mass:1370,drive:5600,brake:13100,grip:.98},
};
export function loadedChassis(body:ParkedVehicle['body'],cargoKg:number){
  const c=body==='estate'||body==='cab'?chassis[body]:chassis.hatchback;
  const mass=c.mass+(Number.isFinite(cargoKg)?Math.max(0,cargoKg):0);
  return {mass,thrust:c.drive/(4*mass),stopping:c.brake/(10*mass),grip:c.grip};
}

interface DriveInput { readonly forward:number; readonly right:number; readonly jump:boolean; }
interface DriveMotion { readonly pose:ParkedVehicle; readonly speed:number; readonly blocked:'obstacle'|'streaming'|null; }

const profiles={
  standard:{top:18,acceleration:4,brake:10},
  touring:{top:19,acceleration:4.7,brake:11},
  sport:{top:23,acceleration:6.1,brake:13},
};
type DriveProfile=keyof typeof profiles;

function longitudinalMotion(speed:number, input:DriveInput, profile:DriveProfile) {
  const throttle=input.forward;
  const braking=input.jump || (throttle && Math.sign(throttle)!==Math.sign(speed) && Math.abs(speed)>.05);
  const {top,acceleration,brake}=profiles[profile];
  return {target:braking?0:throttle*(throttle<0?5:top), acceleration:braking?brake:throttle?acceleration:2};
}

/** Use the average speed over the forecast, including the acceleration ramp. */
export function forecastDriveSpeed(speed:number, input:DriveInput, seconds:number, profile:DriveProfile='standard'):number {
  const {target,acceleration}=longitudinalMotion(speed,input,profile);
  // Briefly lifting the throttle or braking should keep the next band warm.
  if(Math.abs(target)<=Math.abs(speed)||target*speed<0)return speed;
  const ramp=Math.min(seconds,Math.abs(target-speed)/acceleration);
  const reached=approach(speed,target,acceleration*ramp);
  return ((speed+reached)*.5*ramp+reached*(seconds-ramp))/seconds;
}

function groundVehicle(physics:PhysicsWorld, pose:ParkedVehicle, center:Vec3, heading:Vec3, gravityUp:Vec3):ParkedVehicle|undefined {
  const {width,wheelbase}=VEHICLE_BODY[pose.body];
  const right=cross(gravityUp,heading),down=scale(gravityUp,-1);
  const wheels=[-1,1].flatMap(axle=>[-1,1].map(side=>{
    const point=add(center,add(scale(heading,axle*wheelbase/2),scale(right,side*width*.39)));
    const from=add(point,scale(gravityUp,.85));
    const hit=physics.raycast(from,down,1.7);
    return hit&&dot(hit.normal,gravityUp)>=.78?add(from,scale(down,hit.distance)):null;
  }));
  const [rearLeft,rearRight,frontLeft,frontRight]=wheels;
  if(!rearLeft||!rearRight||!frontLeft||!frontRight)return undefined;
  const rear=scale(add(rearLeft,rearRight),.5),front=scale(add(frontLeft,frontRight),.5);
  const forward=unit(sub(front,rear));
  const across=add(sub(rearRight,rearLeft),sub(frontRight,frontLeft));
  const up=unit(cross(forward,across));
  const position=scale(add(front,rear),.5);
  const suspension=[rearLeft,rearRight,frontLeft,frontRight].map((p,i)=>{
    const target=Math.max(-.09,Math.min(.09,dot(sub(p,position),up)));
    return .66*(pose.suspension?.[i]??0)+.34*target;
  });
  const grounded={...pose,position,forward,up,right:cross(up,forward)};
  if(suspension.some(d=>Math.abs(d)>.0001))return {...grounded,suspension};
  delete grounded.suspension;
  return grounded;
}

export function placeVehicle(physics:PhysicsWorld, candidate:ParkedVehicle):ParkedVehicle|undefined {
  const gravityUp=candidate.up;
  const pose=groundVehicle(physics,candidate,candidate.position,candidate.forward,gravityUp);
  if(!pose||dot(pose.up,gravityUp)<.91)return undefined;
  const {width,length:bodyLength,roof}=VEHICLE_BODY[pose.body];
  const radius=width*.46, overhang=bodyLength*.5-radius;
  const across=scale(pose.right,.32);
  for(const z of [-overhang,0,overhang]){
    const foot=vehiclePoint(pose,[0,.25,z]);
    if(!physics.hasSupport(foot,gravityUp,radius))return undefined;
    const start=sub(foot,scale(across,.5)),end=add(start,across);
    const move=physics.move({foot:start,up:gravityUp,radius,height:Math.max(radius*2,roof-.15)},across);
    if(move.limited||length(sub(move.position,end))>.045)return undefined;
  }
  return pose;
}

export function driveStep(physics:PhysicsWorld, pose:ParkedVehicle, gravityUp:Vec3, speed:number, input:DriveInput, dt:number,
  profile:DriveProfile='standard',grip=1,power=1,chassis?:ReturnType<typeof loadedChassis>):DriveMotion {
  const {target,acceleration}=longitudinalMotion(speed,input,profile);
  const traction=Math.max(.25,Math.min(1,grip*(chassis?.grip??1)));
  const output=Math.max(0,Math.min(1,power));
  const desired=target*output*Math.sqrt(traction);
  const braking=input.jump||input.forward*speed<0&&Math.abs(speed)>.05;
  const response=braking?(chassis?.stopping??1):desired?Math.max(.35,output)*(chassis?.thrust??1):1;
  speed=approach(speed,desired,acceleration*dt*traction*response);
  if (!speed) return { pose, speed, blocked: null };

  const { width, length: bodyLength, roof, wheelbase } = VEHICLE_BODY[pose.body];
  const turn = input.right * speed * dt * Math.sqrt(traction) / (wheelbase + .085 * speed * speed);
  const horizontal = unit(sub(pose.forward, scale(gravityUp, dot(pose.forward, gravityUp))));
  const side = cross(gravityUp, horizontal);
  const heading = add(scale(horizontal, Math.cos(turn)), scale(side, -Math.sin(turn)));
  const center = add(pose.position, scale(unit(add(horizontal, heading)), speed * dt));
  const next=groundVehicle(physics,pose,center,heading,gravityUp);
  if (!next) {
    const supported = physics.hasSupport(center, gravityUp, width / 2);
    return { pose, speed: 0, blocked: supported ? 'obstacle' : 'streaming' };
  }
  if (dot(next.up, gravityUp) < .82) return { pose, speed: 0, blocked: 'obstacle' };

  // Sweep the front, cabin and rear, including the lateral motion during a turn.
  const radius = width * .48;
  const overhang = bodyLength / 2 - radius;
  for (const z of [-overhang, 0, overhang]) {
    const from = vehiclePoint(pose, [0, .23, z]);
    const to = vehiclePoint(next, [0, .23, z]);
    const delta = sub(to, from);
    const motion = physics.move({ foot: from, up: gravityUp, radius, height: Math.max(radius * 2, roof - .15) }, delta);
    if (motion.limited || length(sub(motion.position, to)) > .022)
      return { pose, speed: 0, blocked: 'obstacle' };
  }
  return { pose: next, speed, blocked: null };
}
