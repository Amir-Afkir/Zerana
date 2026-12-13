import { createGeoAnchor } from '../geo/enu.js';
import type { GeoAnchor } from '../geo/enu.js';
import { ecefToGeodetic } from '../geo/ecef.js';
import { ecefPosition } from '../geo/geodetic.js';
import type { EcefPosition } from '../geo/geodetic.js';
import { ecefToThreeLocal, threeLocalToEcef, enuToThree, threeToEnu } from '../geo/three-frame.js';
import { rotate, transpose, vector } from '../geo/linear.js';
import type { Vec3 } from '../geo/linear.js';
import { meters, radians, normalizeLongitude } from '../geo/units.js';
import type { Radians } from '../geo/units.js';
import { add, sub, scale, dot, cross, length } from '../physics/geometry.js';
import type { Capsule, Motion, PhysicsWorld } from '../physics/terrain-physics.js';

export const PLAYER = Object.freeze({heightMeters:1.8,radiusMeters:.3,walkMetersPerSecond:4,
  sprintMetersPerSecond:7,gravityMetersPerSecondSquared:9.81,jumpMetersPerSecond:5,
  terminalMetersPerSecond:30,maxSlopeRadians:Math.PI/4,groundSnapMeters:.25,stepMeters:.22,
  cameraDistanceMeters:5.5,cameraTargetHeightMeters:1.35,cameraRadiusMeters:.15});
export interface PlayerGeoState {
  readonly ecefPosition: EcefPosition;
  readonly velocityEcefMetersPerSecond: Vec3;
  readonly headingRad: Radians;
  readonly pitchRad: Radians;
  readonly grounded: boolean;
  readonly boundaryBlocked: boolean;
  readonly collisionLimited: boolean;
}
export interface PlayerInput {readonly forward:number;readonly right:number;readonly sprint:boolean;readonly jump:boolean;}
interface BodyPose {footEcef:EcefPosition;foot:Vec3;up:Vec3;forward:Vec3;}
interface CameraPose extends BodyPose {eye:Vec3;target:Vec3;eyeEcef:EcefPosition;}
const IDLE: PlayerInput=Object.freeze({forward:0,right:0,sprint:false,jump:false});
const localVector=(global: Vec3,frame: GeoAnchor): Vec3=>enuToThree(rotate(frame.ecefToEnu,global));
const globalVector=(local: Vec3,frame: GeoAnchor): Vec3=>rotate(transpose(frame.ecefToEnu),threeToEnu(local));
const lerpEcef=(a: EcefPosition,b: EcefPosition,t:number): EcefPosition=>ecefPosition(
  meters(a.xMeters+(b.xMeters-a.xMeters)*t),meters(a.yMeters+(b.yMeters-a.yMeters)*t),meters(a.zMeters+(b.zMeters-a.zMeters)*t));

/** One authoritative ECEF pose. Local collision and rendering poses are derived.
 * Terrain and street collision use the same local cell frames as rendering.
 */
export class MetricPlayer {
  private current: PlayerGeoState;
  private previous: EcefPosition;
  private jumpHeld=false;
  private assistTime=0;
  private impact=0;
  private duck=0;
  private landing=0;
  get crouch():number {return this.duck;}
  get landingShock():number {return this.landing;}
  setCrouch(wanted:boolean,dt:number):void{
    if(!this.current.grounded)return;
    const target=Math.max(0,Math.min(1,this.duck+(wanted?1:-1)*dt*4));
    if(target<this.duck){
      const foot=ecefToThreeLocal(this.current.ecefPosition,this.frame);
      const {up}=this.basis(this.current.ecefPosition,this.current.headingRad);
      const clearance=(this.duck-target)*.39;
      const probe=this.physics.move(this.capsule(foot,up),scale(up,clearance));
      if(probe.limited||dot(sub(probe.position,foot),up)<clearance-.001)return;
    }
    this.duck=target;
  }
  private passage:{points:EcefPosition[];tick:number}|undefined;
  get mantling():boolean {return Boolean(this.passage);}
  get vaulting():boolean { return this.mantling||this.assistTime>0; }
  // Waypoints are supplied by the opening planner after both capsule sweeps.
  beginPassage(route:readonly Vec3[]):boolean {
    if(this.passage||!this.current.grounded||route.length!==3)return false;
    const points=[this.current.ecefPosition,...route.map(p=>threeLocalToEcef(p,this.frame))];
    if(points.slice(1).some((p,i)=>length(sub(ecefToThreeLocal(p,this.frame),ecefToThreeLocal(points[i]!,this.frame)))>1.75))return false;
    this.passage={points,tick:0};
    return true;
  }
  private advancePassage():void {
    const path=this.passage!;
    const tick=++path.tick,leg=Math.floor((tick-1)/15),t=(tick-leg*15)/15;
    const end=tick===45;
    this.duck=Math.min(1,tick/8,(45-tick)/6);
    this.previous=this.current.ecefPosition;
    const position=lerpEcef(path.points[leg]!,path.points[leg+1]!,t*t*(3-2*t));
    this.current=Object.freeze({...this.current,ecefPosition:position,grounded:end,
      velocityEcefMetersPerSecond:vector(0,0,0),boundaryBlocked:false,collisionLimited:false});
    if(end){this.passage=undefined;this.landing=.37;}
  }
  get wallImpact():number { return this.impact; }
  // An assisted jump still uses the normal capsule sweep on every tick.
  // Reserve headroom and an actual landing before committing to the lift.
  private lowBarrier(position:Vec3,up:Vec3,forward:Vec3):boolean {
    const ray=(height:number)=>this.physics.raycast(add(position,scale(up,height)),forward,.88);
    const barrier=ray(.54);
    if(!barrier||Math.abs(dot(barrier.normal,up))>.32||ray(1.33))return false;
    const raised=this.physics.move(this.capsule(position,up),scale(up,1.48));
    if(raised.limited||dot(sub(raised.position,position),up)<1.46)return false;
    const stride=barrier.distance+.83;
    const across=this.physics.move(this.capsule(raised.position,up),scale(forward,stride));
    if(across.limited||dot(sub(across.position,raised.position),forward)<stride-.02)return false;
    const target=add(position,scale(forward,stride));
    if(!this.physics.hasSupport(target,up,PLAYER.radiusMeters))return false;
    const ground=this.physics.raycast(across.position,scale(up,-1),1.92);
    return !!ground&&ground.distance>1.09&&dot(ground.normal,up)>.74;
  }
  private floorNormalEcef: Vec3 | undefined;
  frame: GeoAnchor;
  readonly physics: PhysicsWorld;
  constructor(origin: EcefPosition,frame: GeoAnchor,physics: PhysicsWorld,nearSurface=false){
    this.frame=frame;this.physics=physics;
    const base=ecefToThreeLocal(origin,frame),basis=this.basis(origin,0),up=basis.up;
    const height=nearSurface ? .35 : 10;
    const floor=physics.raycast(add(base,scale(up,height)),scale(up,-1),nearSurface ? 2*height : 128);
    if(!floor || dot(floor.normal,up)<Math.cos(PLAYER.maxSlopeRadians)) throw new Error('SPAWN_REQUIRES_WALKABLE_TERRAIN');
    const floorPoint=add(base,scale(up,height-floor.distance));
    if(!physics.hasSupport(floorPoint,up,PLAYER.radiusMeters)) throw new Error('SPAWN_OUTSIDE_SAFE_PATCH');
    let seated: Motion | undefined;
    for (const lift of [1,PLAYER.groundSnapMeters]) {
      // The usual drop can start inside a ceiling even if the standing
      // capsule fits below it. A shorter drop still verifies floor contact.
      const probe = physics.move(this.capsule(add(floorPoint,scale(up,lift)),up),scale(up,-lift-.5));
      if (!probe.limited && probe.normals.some(n=>dot(n,up)>=Math.cos(PLAYER.maxSlopeRadians))) {
        seated=probe;
        break;
      }
    }
    if(!seated) throw new Error('SPAWN_COLLISION_UNRESOLVED');
    this.floorNormalEcef=globalVector(floor.normal,frame);
    const position=threeLocalToEcef(seated.position,frame);
    this.current=Object.freeze({ecefPosition:position,velocityEcefMetersPerSecond:vector(0,0,0),
      headingRad:radians(0),pitchRad:radians(.35),grounded:true,boundaryBlocked:false,collisionLimited:false});
    this.previous=position;
  }
  get state(): PlayerGeoState {return this.current;}
  get groundNormalEcef(): Vec3 | undefined {return this.floorNormalEcef;}
  freezeInterpolation(): void {this.previous=this.current.ecefPosition;this.jumpHeld=false;}
  private capsule(foot: Vec3,up: Vec3): Capsule {
    return {foot,up,height:PLAYER.heightMeters-this.duck*.39,radius:PLAYER.radiusMeters};
  }
  private basis(position: EcefPosition,heading:number): {up:Vec3;forward:Vec3;right:Vec3}{
    const r=createGeoAnchor(ecefToGeodetic(position)).ecefToEnu;
    const east: Vec3=[r[0],r[1],r[2]],north: Vec3=[r[3],r[4],r[5]],up: Vec3=[r[6],r[7],r[8]];
    return {up:localVector(up,this.frame),
      forward:localVector(add(scale(north,Math.cos(heading)),scale(east,Math.sin(heading))),this.frame),
      right:localVector(add(scale(east,Math.cos(heading)),scale(north,-Math.sin(heading))),this.frame)};
  }
  private stepOver(position: Vec3, up: Vec3, advance: Vec3, blocked: Motion): Motion | null {
    const walkable = Math.cos(PLAYER.maxSlopeRadians);
    if (!blocked.normals.some(n=>dot(n,up)<walkable)) return null;
    const lift=this.physics.move(this.capsule(position,up),scale(up,PLAYER.stepMeters));
    if(lift.limited||dot(sub(lift.position,position),up)<PLAYER.stepMeters-1e-5)return null;
    const moved=this.physics.move(this.capsule(lift.position,up),advance);
    if(moved.limited||dot(sub(moved.position,position),advance)<dot(advance,advance)*.95)return null;
    const body=this.capsule(moved.position,up);
    const seated=this.physics.stepSupport
      ? this.physics.stepSupport(body,PLAYER.stepMeters+.02,walkable)
      : this.physics.move(body,scale(up,-PLAYER.stepMeters-.02));
    if(!seated)return null;
    const rise=dot(sub(seated.position,position),up);
    return !seated.limited&&rise>1e-6&&rise<=PLAYER.stepMeters+1e-5&&
      seated.normals.some(n=>dot(n,up)>=walkable)?seated:null;
  }
  look(deltaHeading:number,deltaPitch:number,firstPerson=false): void {
    if(!Number.isFinite(deltaHeading)||!Number.isFinite(deltaPitch)) throw new RangeError('Invalid look input');
    this.current=Object.freeze({...this.current,headingRad:normalizeLongitude(radians(this.current.headingRad+deltaHeading)),
      pitchRad:radians(Math.max(firstPerson ? -1.45 : -.15,Math.min(1.2,this.current.pitchRad+deltaPitch)))});
  }
  followVehicle(position:EcefPosition, heading:number, velocity:Vec3, boundaryBlocked:boolean, collisionLimited:boolean): void {
    this.floorNormalEcef=undefined;
    this.previous=this.current.ecefPosition;
    this.assistTime=this.impact=0;
    this.current=Object.freeze({...this.current,ecefPosition:position,headingRad:normalizeLongitude(radians(heading)),
      velocityEcefMetersPerSecond:velocity,grounded:true,boundaryBlocked,collisionLimited});
  }
  step(dt:number,input:PlayerInput=IDLE): void {
    if(!Number.isFinite(dt)||Math.abs(dt-1/60)>1e-12) throw new RangeError('Player requires a fixed 1/60 second step');
    if(!Number.isFinite(input.forward)||!Number.isFinite(input.right)||Math.abs(input.forward)>1||Math.abs(input.right)>1)
      throw new RangeError('Invalid movement input');
    if(this.passage)return this.advancePassage();
    const state=this.current,position=ecefToThreeLocal(state.ecefPosition,this.frame),{up,forward,right}=this.basis(state.ecefPosition,state.headingRad);
    const speed=input.sprint?PLAYER.sprintMetersPerSecond:PLAYER.walkMetersPerSecond;
    const magnitude=Math.max(1,Math.hypot(input.forward,input.right));
    let horizontal=scale(add(scale(forward,input.forward),scale(right,input.right)),speed/magnitude);
    const jump=input.jump&&!this.jumpHeld&&state.grounded;this.jumpHeld=input.jump;
    let vertical=state.grounded?0:dot(localVector(state.velocityEcefMetersPerSecond,this.frame),up);
    this.assistTime=Math.max(0,this.assistTime-dt);
    this.impact=Math.max(0,this.impact-dt*3.1);
    if(jump){
      const vault=input.forward>.18&&Math.abs(input.right)<.15&&this.lowBarrier(position,up,forward);
      vertical=vault?5.39:PLAYER.jumpMetersPerSecond;
      this.assistTime=vault ? .77 : 0;
    }
    if(this.assistTime>0&&input.forward>0){
      const speedLimit=this.assistTime>.37?1.05:3.85;
      horizontal=scale(horizontal,Math.min(1,speedLimit/Math.max(.01,length(horizontal))));
    }
    vertical=Math.max(-PLAYER.terminalMetersPerSecond,vertical-PLAYER.gravityMetersPerSecondSquared*dt);
    let delta=scale(add(horizontal,scale(up,vertical)),dt);
    const boundaryBlocked=!this.physics.hasSupport(add(position,delta),up,PLAYER.radiusMeters);
    if(boundaryBlocked){horizontal=[0,0,0];delta=scale(up,vertical*dt);}
    let result=this.physics.move(this.capsule(position,up),delta);
    // Do not convert forward motion into uphill climbing on a steep surface.
    // Retest vertical motion from the original safe pose, rather than accepting it then snapping back.
    const steep=result.normals.some(n=>dot(n,up)>.01 && dot(n,up)<Math.cos(PLAYER.maxSlopeRadians));
    const step=state.grounded&&!jump&&length(horizontal)>0?this.stepOver(position,up,scale(horizontal,dt),result):null;
    if(step)result=step;
    else if(steep && length(horizontal)>0) result=this.physics.move(this.capsule(position,up),scale(up,vertical*dt));
    const walkable=(n:Vec3)=>dot(n,up)>=Math.cos(PLAYER.maxSlopeRadians);
    let support=vertical<=0 ? result.normals.find(walkable) : undefined;
    if(state.grounded&&!jump&&!support&&vertical<=0&&!result.limited){
      const snapped=this.physics.move(this.capsule(result.position,up),scale(up,-PLAYER.groundSnapMeters));
      const normal=snapped.normals.find(walkable);
      if(!snapped.limited && normal){result=snapped;support=normal;}
    }
    // Sweep/sliding and snap may add displacement beyond the input endpoint
    // checked above. Never commit an unsupported result at a streaming edge.
    // Hold the previous safe pose; no synthetic floor or water collider.
    if(!this.physics.hasSupport(result.position,up,PLAYER.radiusMeters)){
      this.previous=state.ecefPosition;
      this.current=Object.freeze({...state,velocityEcefMetersPerSecond:vector(0,0,0),boundaryBlocked:true,collisionLimited:true});
      return;
    }
    this.landing=Math.max(0,this.landing-dt*3.4);
    if(support&&!state.grounded)this.landing=Math.min(1,Math.max(0,(-vertical-4.8)/6));
    if(support)this.assistTime=0;
    if(support&&!step&&!boundaryBlocked&&length(horizontal)>1.1&&
       result.normals.some(n=>Math.abs(dot(n,up))<.2&&dot(n,forward)<-.7)&&
       dot(sub(result.position,position),forward)<.24*dt)
      this.impact=Math.max(this.impact,Math.min(1,length(horizontal)/5));
    const velocity=globalVector(scale(sub(result.position,position),1/dt),this.frame);
    this.floorNormalEcef=support?globalVector(support,this.frame):undefined;
    this.previous=state.ecefPosition;
    this.current=Object.freeze({...state,ecefPosition:threeLocalToEcef(result.position,this.frame),
      velocityEcefMetersPerSecond:vector(...velocity),grounded:Boolean(support),boundaryBlocked,collisionLimited:result.limited});
  }
  rebase(next:GeoAnchor): void {
    this.physics.rebase(next);this.frame=next;
    // ECEF positions, velocity, heading and interpolation history are deliberately untouched.
  }
  private renderBodyPose(alpha:number): BodyPose {
    if(!Number.isFinite(alpha)||alpha<0||alpha>1) throw new RangeError('Invalid interpolation alpha');
    const footEcef=lerpEcef(this.previous,this.current.ecefPosition,alpha),foot=ecefToThreeLocal(footEcef,this.frame);
    const {up,forward}=this.basis(footEcef,this.current.headingRad);
    return {footEcef,foot,up,forward};
  }
  renderFirstPersonPose(alpha:number): CameraPose {
    const body=this.renderBodyPose(alpha),{foot,up,forward}=body,pitch=this.current.pitchRad;
    const eye=add(foot,scale(up,PLAYER.heightMeters-.16-this.duck*.39-this.landing*.12));
    const target=add(add(scale(forward,Math.cos(pitch)),scale(up,-Math.sin(pitch))),eye);
    return {...body,eye,target,eyeEcef:threeLocalToEcef(eye,this.frame)};
  }
  renderPose(alpha:number, pitchOffset=0, shoulder=0): CameraPose {
    const body=this.renderBodyPose(alpha),{foot,up,forward}=body;
    const pitch=Math.max(-1.45,Math.min(1.2,this.current.pitchRad+pitchOffset));
    const center=add(foot,scale(up,PLAYER.cameraTargetHeightMeters-this.duck*.32-this.landing*.08)),right=cross(forward,up);
    const offset=add(add(scale(forward,-PLAYER.cameraDistanceMeters*Math.cos(pitch)),
      scale(up,PLAYER.cameraDistanceMeters*Math.sin(pitch))),scale(right,shoulder));
    const radius=PLAYER.cameraRadiusMeters;
    const camera=this.physics.move({foot:sub(center,scale(up,radius)),up,height:radius*2,radius},offset);
    const eye=add(camera.position,scale(up,radius));
    const target=add(center,scale(right,shoulder*.78));
    return {...body,eye,target,eyeEcef:threeLocalToEcef(eye,this.frame)};
  }
}
