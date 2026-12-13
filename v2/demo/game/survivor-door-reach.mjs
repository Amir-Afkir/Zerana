import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';

const approachSeconds=.28;
const ease=(time,start,end)=>MathUtils.smoothstep(time,start,end);
const worldY=new Vector3(0,1,0);

export class SurvivorDoorReach {
  constructor(model,actor,clip) {
    this.actor=actor;
    this.spine=model.getObjectByName('Spine02');
    this.arms=['Left','Right'].map(side=>{
      const [shoulder,elbow,wrist,grip]=['Arm','ForeArm','Hand','DoorGrip'].map(name=>model.getObjectByName(side+name));
      const fingers=clip?.tracks.flatMap(track=>{
        if(!track.name.startsWith(side))return [];
        const bone=model.getObjectByName(track.name.split('.')[0]);
        return bone?[{bone,open:bone.quaternion.clone(),closed:new Quaternion().fromArray(track.values,track.values.length-4)}]:[];
      })??[];
      return {side,shoulder,elbow,wrist,grip,fingers,pose:[new Quaternion(),new Quaternion(),new Quaternion()]};
    }).filter(arm=>arm.grip&&arm.fingers.length);
    this.point=new Vector3();
    this.normal=new Vector3();
    this.up=new Vector3();
    this.palmUp=new Vector3();
    this.palmSide=new Vector3();
    this.palmIn=new Vector3();
    this.heading=new Vector3();
    this.direction=new Vector3();
    this.pivot=new Vector3();
    this.middle=new Vector3();
    this.end=new Vector3();
    this.knee=new Vector3();
    this.target=new Vector3();
    this.axis=new Vector3();
    this.bend=new Vector3();
    this.scale=new Vector3();
    this.scratch=new Vector3();
    this.out=new Vector3();
    this.basis=new Matrix4();
    this.rotation=new Quaternion();
    this.local=new Quaternion();
    this.wristRotation=new Quaternion();
    this.parentRotation=new Quaternion();
    this.spinePose=new Quaternion();
  }

  begin(sample,hasBat,brace=false,vehicle=false) {
    if(!this.spine||!sample(this.point,this.normal))return 0;
    this.actor.getWorldPosition(this.pivot);
    this.up.copy(worldY).transformDirection(this.actor.matrixWorld);
    const offset=this.scratch.subVectors(this.point,this.pivot);
    const height=offset.dot(this.up);
    offset.addScaledVector(this.up,-height);
    if(height<.62||height>1.45||offset.length()>.72)return 0;
    const facing=this.heading.set(0,0,1).transformDirection(this.actor.matrixWorld);
    if(facing.dot(offset.normalize())<.24)return 0;
    let arm,distance=.76;
    for(const candidate of this.arms){
      if(hasBat&&candidate.side==='Right')continue;
      const d=candidate.shoulder.getWorldPosition(this.middle).distanceTo(this.point);
      if(d<distance){arm=candidate;distance=d;}
    }
    if(!arm)return 0;
    this.motion={sample,arm,brace,vehicle,elapsed:0,lastPoint:this.point.clone(),lastNormal:this.normal.clone()};
    return approachSeconds;
  }

  restore() {
    if(!this.applied)return;
    const {shoulder,elbow,wrist,pose,fingers}=this.applied;
    this.spine.quaternion.copy(this.spinePose);
    [shoulder,elbow,wrist].forEach((bone,i)=>bone.quaternion.copy(pose[i]));
    for(const {bone,open} of fingers)bone.quaternion.copy(open);
    this.applied=undefined;
  }

  reset() {
    this.restore();
    this.motion=undefined;
  }

  update(dt,speed,visible) {
    // The usual render loop restores the previous IK before the animation mixer.
    // A view change can skip the mixer on a frame, so always clear that pose here.
    this.restore();
    const motion=this.motion;
    if(!motion)return;
    const {sample,arm}=motion;
    motion.elapsed+=Math.min(.10,dt)*(motion.vehicle?1.8:1);
    const t=motion.elapsed;
    if(!visible||(!motion.vehicle&&speed>1.2)||t>.97||!sample(this.point,this.normal)){
      this.reset();
      return;
    }
    const {shoulder,elbow,wrist,grip,pose,fingers}=arm;
    const blend=ease(t,.01,.23)*(1-ease(t,.55,.92));
    if(blend<.001)return;
    this.actor.getWorldPosition(this.pivot);
    this.up.copy(worldY).transformDirection(this.actor.matrixWorld);
    this.heading.set(0,0,1).transformDirection(this.actor.matrixWorld);
    const toHandle=this.direction.subVectors(this.point,this.pivot).projectOnPlane(this.up).normalize();
    const spineUp=this.palmSide.crossVectors(this.up,toHandle).normalize();
    const yaw=Math.atan2(this.scratch.crossVectors(this.heading,toHandle).dot(this.up),this.heading.dot(toHandle));
    this.spinePose.copy(this.spine.quaternion);
    [shoulder,elbow,wrist].forEach((bone,i)=>pose[i].copy(bone.quaternion));
    this.applied=arm;

    // Reach from the chest and roll the wrist as the fingers close.
    this.rotation.setFromAxisAngle(spineUp,.46*blend);
    this.local.setFromAxisAngle(this.up,MathUtils.clamp(yaw,-.45,.45)*.55*blend);
    this.setWorldRotation(this.spine,this.local.multiply(this.rotation).multiply(this.spine.getWorldQuaternion(this.parentRotation)));
    shoulder.getWorldPosition(this.pivot);
    elbow.getWorldPosition(this.middle);
    wrist.getWorldPosition(this.end);
    const sleeve=this.pivot.distanceTo(this.middle),forearm=this.middle.distanceTo(this.end);
    const roll=motion.brace ? 0 : .45*ease(t,.18,approachSeconds)*(1-ease(t,.40,.65))*(arm.side==='Left'?-1:1);
    wrist.getWorldScale(this.scale);
    const wanted=this.wristTarget(grip,this.point,this.normal,roll,.027*(1-ease(t,.1,.23)));
    if(motion.releasedAt===undefined && t>=approachSeconds &&
       (wanted.distanceTo(this.pivot)>sleeve+forearm-.008||t>.54)){
      motion.releasedAt=t;
    }
    // The leaf can move several centimetres per frame. Retract from the last
    // reachable pose so the returning arm is independent of the leaf's speed.
    const release=motion.releasedAt===undefined?0:t-motion.releasedAt;
    if(motion.releasedAt!==undefined){
      this.wristTarget(grip,motion.lastPoint,motion.lastNormal,roll,0);
    }else{
      motion.lastPoint.copy(this.point);
      motion.lastNormal.copy(this.normal);
    }
    const weight=blend*(1-ease(release,0,.24));
    wanted.lerp(this.end,1-weight);
    const axis=this.axis.subVectors(wanted,this.pivot);
    const extent=MathUtils.clamp(axis.length(),Math.abs(sleeve-forearm)+.012,sleeve+forearm-.004);
    axis.normalize();
    // Bend the elbow down and slightly away from the torso.
    const outward=this.out.set(arm.side==='Left'?1:-1,0,0).transformDirection(this.actor.matrixWorld);
    const bend=this.bend.copy(this.up).negate().addScaledVector(outward,.8).projectOnPlane(axis).normalize();
    const along=(sleeve*sleeve-forearm*forearm+extent*extent)/(2*extent);
    this.knee.copy(this.pivot).addScaledVector(axis,along).addScaledVector(bend,Math.sqrt(Math.max(0,sleeve*sleeve-along*along)));
    wanted.copy(this.pivot).addScaledVector(axis,extent);
    this.aim(shoulder,elbow,this.knee,weight);
    this.aim(elbow,wrist,wanted,weight);
    this.setWorldRotation(wrist,wrist.getWorldQuaternion(this.rotation).slerp(this.wristRotation,weight));
    for(const {bone,open,closed} of fingers){
      const delay=/Ring|Pinky/.test(bone.name)?.025:0;
      const gripWeight=motion.brace?0:ease(t,.10+delay,.25+delay)*(1-ease(release,0,.12));
      bone.quaternion.copy(open).slerp(closed,gripWeight);
    }
  }

  wristTarget(grip,point,normal,roll,gap) {
    const palmIn=this.palmIn.copy(normal).negate();
    const palmUp=this.palmUp.copy(this.up).negate().projectOnPlane(palmIn).normalize().applyAxisAngle(palmIn,roll);
    const palmSide=this.palmSide.crossVectors(palmUp,palmIn).normalize();
    this.wristRotation.setFromRotationMatrix(this.basis.makeBasis(palmSide,palmUp,palmIn))
      .multiply(this.local.copy(grip.quaternion).invert());
    const offset=this.scratch.copy(grip.position).multiply(this.scale).applyQuaternion(this.wristRotation);
    return this.target.copy(point).addScaledVector(normal,gap).sub(offset);
  }

  aim(bone,child,goal,weight) {
    const pivot=bone.getWorldPosition(this.scratch);
    const from=child.getWorldPosition(this.middle).sub(pivot).normalize();
    const to=this.direction.subVectors(goal,pivot).normalize();
    this.rotation.setFromUnitVectors(from,to).multiply(bone.getWorldQuaternion(this.local));
    this.setWorldRotation(bone,this.local.slerp(this.rotation,weight));
  }

  setWorldRotation(bone,rotation) {
    bone.parent.getWorldQuaternion(this.parentRotation).invert();
    bone.quaternion.copy(this.parentRotation.multiply(rotation));
    bone.updateWorldMatrix(false,true);
  }
}
