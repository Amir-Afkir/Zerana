import { MathUtils, Quaternion, Vector3 } from 'three';

const pitchAxis=new Vector3(1,0,0);
const forearmTwist=new Quaternion().setFromAxisAngle(new Vector3(0,1,0),-.24);

export class SurvivorPulsePose {
  constructor(actor,grip,prop) {
    this.actor=actor;
    this.prop=prop;
    this.core=prop.children[0];
    const wrist=grip.parent, elbow=wrist.parent;
    this.joints=[elbow.parent,elbow,wrist].map(bone=>({bone,base:new Quaternion()}));
    const alongHand=new Vector3(0,1,0).applyQuaternion(grip.quaternion.clone().invert());
    prop.rotation.set(0,Math.atan2(alongHand.x,alongHand.z),0);
    this.palm=grip.quaternion.clone().multiply(prop.quaternion).invert();
    this.sleeve=this.palm.clone().multiply(forearmTwist);
    this.world=new Quaternion();
    this.local=new Quaternion();
    this.pitch=new Quaternion();
    this.weight=0;
  }

  restore() {
    if(!this.weight)return;
    for(const {bone,base} of this.joints)bone.quaternion.copy(base);
  }

  update(dt,sprint,strike) {
    const equipped=this.prop.visible;
    if(!equipped&&!this.weight)return;
    const firing=equipped&&strike?.name==='pulse';
    const elapsed=firing?strike.elapsed:1;
    const lift=MathUtils.smoothstep(elapsed,0,.06)*(1-MathUtils.smoothstep(elapsed,.12,.32));
    const flash=1-MathUtils.smoothstep(elapsed,.04,.16);
    this.core.scale.set(1+flash*.35,1+flash*.35,1.98+flash*1.6);
    const target=equipped?1:0;
    this.weight=MathUtils.damp(this.weight,target,18,dt);
    if(this.weight<.001){this.weight=0;return;}
    this.actor.getWorldQuaternion(this.world);
    const rest=.16+sprint*.32;
    this.poseJoint(this.joints[0],.92+sprint*.22-(.57+sprint*.22)*lift,this.sleeve);
    this.poseJoint(this.joints[1],rest*(1-lift)-.075*flash,this.sleeve);
    this.poseJoint(this.joints[2],rest*(1-lift)-.16*flash,this.palm);
  }

  poseJoint({bone,base},angle,orientation) {
    base.copy(bone.quaternion);
    bone.parent.getWorldQuaternion(this.local).invert().multiply(this.world);
    this.local.multiply(this.pitch.setFromAxisAngle(pitchAxis,angle)).multiply(orientation);
    bone.quaternion.slerp(this.local,this.weight);
  }
}
