import { AnimationClip, AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

/** Continue the source stumble into a full fall. The last source pose is
 * still halfway down, with the head a metre above the ground. */
export function zombieFall(scene, source, side) {
  const rig = clone(scene);
  const mixer = new AnimationMixer(rig);
  const action = mixer.clipAction(source).setLoop(LoopOnce,1).play();
  mixer.setTime(.67);
  rig.updateMatrixWorld(true);
  const joints = new Map();
  rig.traverse(object => { if (object.isBone) joints.set(object.name,object); });
  const hip = joints.get('Hips');
  if (!hip) return source;
  const hipTurn = new Quaternion().setFromAxisAngle(new Vector3(0,0,1),side*.23);
  hip.quaternion.premultiply(hipTurn);
  hip.position.set(side*.09,.23,-.52);
  rig.updateMatrixWorld(true);
  const a = new Vector3(), b = new Vector3(), direction = new Vector3();
  const world = new Quaternion(), parent = new Quaternion(), rotation = new Quaternion();
  function aim(from, to, target) {
    const bone = joints.get(from), child = joints.get(to);
    if (!bone || !child) return;
    bone.getWorldPosition(a);
    child.getWorldPosition(b);
    direction.fromArray(target).normalize();
    rotation.setFromUnitVectors(b.sub(a).normalize(),direction);
    bone.getWorldQuaternion(world);
    bone.parent.getWorldQuaternion(parent).invert();
    bone.quaternion.copy(parent.multiply(rotation).multiply(world));
    bone.updateWorldMatrix(false,true);
  }
  aim('Hips','Spine',[side*.09,0,-1]);
  aim('Spine','Chest',[side*.10,-.04,-1]);
  aim('Chest','Neck',[side*.14,.015,-1]);
  aim('Neck','Head',[side*.16,-.075,-1]);
  for (const [label,sign] of [['Left',1],['Right',-1]]) {
    aim(label+'UpperLeg',label+'LowerLeg',[sign*.16,.05,1]);
    aim(label+'LowerLeg',label+'Foot',[sign*.10,-.17,1]);
    aim(label+'UpperArm',label+'LowerArm',[sign*.75,-.10,.66]);
    aim(label+'LowerArm',label+'Hand',[sign*.46,-.08,.88]);
  }
  // Settle after impact. Retaining the source transform up to the stumble
  // lets the previous animation blend before the pelvis drops.
  const tracks = source.tracks.map(track => {
    const [name, property] = track.name.split('.');
    const bone = joints.get(name);
    if (!bone || (property!=='quaternion' && property!=='position')) return track.clone();
    const count = track.getValueSize();
    const times=[], values=[];
    for (let index=0; index<track.times.length && track.times[index]<.67; index++) {
      times.push(track.times[index]);
      values.push(...track.values.subarray(index*count,(index+1)*count));
    }
    const from = Array.from(track.createInterpolant().evaluate(.67));
    const target = bone[property].toArray();
    if (property==='quaternion' && target.reduce((sum,value,i)=>sum+value*from[i],0)<0) {
      for (let i=0;i<target.length;i++) target[i] *= -1;
    }
    const at = (time,pose) => { times.push(time); values.push(...pose); };
    at(.67,from);
    at(.81,from.map((value,i)=>value+(target[i]-value)*.26));
    at(1.04,target);
    at(1.17,property==='position' && name==='Hips' ? [target[0],target[1]+.026,target[2]] : target);
    at(1.48,target);
    return new track.constructor(track.name,times,values);
  });
  mixer.uncacheRoot(rig);
  return new AnimationClip(side>0?'fall-right':'fall-left',1.48,tracks);
}

// Near-camera landing. Find a supported direction for the body, letting the
// authored animation absorb yaw over the fall. Project the back and pelvis
// onto a common slope, not onto the first stair nosing below the feet.
export function landingPlane(foot,yaw,physics,side=1){
  if(!physics?.raycast)return;
  for(const delta of [0,.68*side,-.68*side,1.36*side,-1.36*side,Math.PI]){
    const x=-Math.sin(yaw+delta),z=-Math.cos(yaw+delta);
    const origin=[foot.x,foot.y+.34,foot.z];
    if(physics.raycast(origin,[x,0,z],1.53))continue;
    const support=length=>{
      const hit=physics.raycast([foot.x+x*length,foot.y+.73,foot.z+z*length],[0,-1,0],1.56);
      if(hit?.normal?.[1]>=.7)return .73-hit.distance;
    };
    const pelvis=support(.51),head=support(1.25);
    if(pelvis===undefined||head===undefined)continue;
    const pitch=Math.atan2(head,1.25);
    if(Math.abs(pitch)>.51||Math.abs(pelvis-.408*head)>.215)continue;
    return {delta,pitch,rise:Math.max(0,pelvis-.408*head)};
  }
}

// Vertical spring with a unilateral floor constraint. dt is subdivided to
// keep contact stable during a long frame or when the game resumes.
export function settleBody(body,dt){
  if(body.rest)return;
  let time=Math.min(.09,dt);
  while(time>0){
    const h=Math.min(time,1/120);
    body.speed-=9.81*h;
    body.y+=body.speed*h;
    if(body.y<=0){
      body.y=0;
      body.speed*=-.19;
      if(body.speed<.15){body.rest=true;body.speed=0;return;}
    }
    time-=h;
  }
}

export function settleFall(actor,physics,dt,distance){
  const rig=actor.model;
  const clip=actor.actions.get(actor.state);
  if(!clip||!actor.state.startsWith('fall-')||!physics?.raycast)return;
  if(!actor.fallContact){
    if(distance>17||clip.time>.78)return;
    const plane=landingPlane(rig.position,actor.yaw,physics,actor.serial%2?1:-1);
    actor.fallContact=plane?{...plane,y:.083,speed:0}:{blocked:true};
  }
  const motion=actor.fallContact;
  if(motion.blocked)return;
  const t=clip.time;
  const ramp=(a,b)=>{
    const v=Math.max(0,Math.min(1,(t-a)/(b-a)));
    return v*v*(3-2*v);
  };
  if(t>.885)settleBody(motion,dt);
  const tilt=ramp(.66,1.03);
  rig.rotation.set(motion.pitch*tilt,actor.yaw+motion.delta*ramp(.14,.97),0,'YXZ');
  rig.position.y+=motion.rise*tilt+motion.y*ramp(.74,.884);
}
