import { AdditiveAnimationBlendMode, AnimationClip, AnimationMixer, BoxGeometry, CapsuleGeometry, Color, CylinderGeometry, DataTexture,
  Group, MathUtils, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Quaternion, QuaternionKeyframeTrack,
  SphereGeometry, TorusGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { FootContactShadows } from './foot-contact-shadows.mjs';
import { SurvivorFootIK } from './survivor-foot-ik.mjs';
import { SurvivorDoorReach } from './survivor-door-reach.mjs';
import { SurvivorPulsePose } from './survivor-pulse-pose.mjs';

const survivorUrl=new URL('../assets/characters/zerana-survivor.glb',import.meta.url).href;
let loading;
const warmed=new WeakMap();
const gaits={
  walk:{stride:1.55,plant:.175},
  back:{stride:1.29,plant:.55},
  left:{stride:.88,plant:.55},
  right:{stride:.88,plant:0},
  run:{stride:2.86,plant:.20},
};
const transitions=['jump','fall','land','walkStart','walkStop','walkStopOther'];
const walkStartPoseEnd=.69;
const firstStepPhase=.61;
const brakePhase=.42;
const attacks=['punch','swing'];
const upperRotation=/^(?:Spine(?:01|02)?|neck|Head|(?:Left|Right)(?:Shoulder|Arm|ForeArm|Hand))\.quaternion$/;
const maxLookYaw=Math.PI/4;
const wrappedAngle=angle=>Math.atan2(Math.sin(angle),Math.cos(angle));

function standingLook(model,mixer) {
  const tracks=[];
  for(const [name,share] of [['neck',.4],['Head',.6]]){
    const bone=model.getObjectByName(name);
    if(!bone)continue;
    // Convert up to each joint's bind frame so looking aside cannot roll the face.
    const up=new Vector3(0,1,0).applyQuaternion(bone.getWorldQuaternion(new Quaternion()).invert());
    const turn=new Quaternion().setFromAxisAngle(up,maxLookYaw*share);
    const values=[...turn.toArray(),0,0,0,1,...turn.invert().toArray()];
    tracks.push(new QuaternionKeyframeTrack(name+'.quaternion',[0,1,2],values));
  }
  if(!tracks.length)return;
  const action=mixer.clipAction(new AnimationClip('standing-look',2,tracks,AdditiveAnimationBlendMode));
  action.paused=true;
  action.time=1;
  return action.play();
}
let contactShadow, batGeometry, batMaterial, pulseTemplate;

function pedestrianShadow() {
  if(!contactShadow){
    const side=32, pixels=new Uint8Array(side*side*4);
    for(let y=0;y<side;y++)for(let x=0;x<side;x++){
      const radius=Math.min(1,Math.hypot((x+.5)/side*2-1,(y+.5)/side*2-1));
      const offset=(y*side+x)*4;
      pixels[offset]=pixels[offset+1]=pixels[offset+2]=255;
      pixels[offset+3]=Math.round(255*(1-radius)**1.7);
    }
    const map=new DataTexture(pixels,side,side);
    map.needsUpdate=true;
    contactShadow={geometry:new PlaneGeometry(.92,.67),material:new MeshBasicMaterial({map,color:0x141718,
      transparent:true,opacity:.59,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2})};
  }
  const mesh=new Mesh(contactShadow.geometry,contactShadow.material);
  mesh.rotation.x=-Math.PI/2;
  mesh.position.y=.018;
  return mesh;
}

function fetchCharacter() {
  return loading??=Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ]).then(([{GLTFLoader},{MeshoptDecoder}])=>
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(survivorUrl));
}

function warmCharacter(view,model) {
  if(!view||view.disposed)return undefined;
  if(!warmed.has(view)){
    const meshes=[];
    model.traverse(object=>{if(object.isSkinnedMesh)meshes.push(object);});
    const prepared=view.renderer.compileAsync(model,view.camera,view.scene).then(()=>{
      if(!view.disposed)view.warmMeshes(meshes);
    }).catch(()=>{warmed.delete(view);});
    warmed.set(view,prepared);
  }
  return warmed.get(view);
}

const colors = {
  jacket:0x51654e, seam:0x343e33, lining:0xaaa18b, metal:0x9c9b8e, pants:0x263743,
  stitch:0x51606d, leather:0x594434, skin:0xaf8066, hair:0x302721,
  boots:0x282624, rubber:0x171816, pack:0x755a41, patch:0xc2a170,
  cobalt:0x324466, porcelain:0xe6e1d3, copper:0xc48049,
};

function box(w,h,d,x,y,z,color) {
  return [new BoxGeometry(w,h,d),x,y,z,color];
}

function capsule(w,h,d,x,y,z,color) {
  const shape=new CapsuleGeometry(w/2,Math.max(0,h-w),4,8);
  shape.scale(1,1,d/w);
  return [shape,x,y,z,color];
}

function round(w,h,d,x,y,z,color) {
  const shape=new SphereGeometry(.5,10,7);
  shape.scale(w,h,d);
  return [shape,x,y,z,color];
}

function cylinder(top,bottom,h,x,y,z,color) {
  return [new CylinderGeometry(top,bottom,h,12),x,y,z,color];
}

let parts;
function buildPart(rows) {
  const components=rows.map(([geometry,x,y,z,key])=>{
    geometry.translate(x,y,z);
    const color=new Color(colors[key]), count=geometry.attributes.position.count;
    geometry.setAttribute('color',geometry.attributes.position.clone());
    const attr=geometry.attributes.color;
    for(let i=0;i<count;i++)attr.setXYZ(i,color.r,color.g,color.b);
    return geometry;
  });
  const result=mergeGeometries(components);
  for(const geometry of components)geometry.dispose();
  return result;
}

function characterParts() {
  if(parts)return parts;
  parts={
    torso:buildPart([
      round(.44,.55,.27,0,.25,0,'jacket'),round(.37,.24,.25,0,.075,0,'jacket'),
      cylinder(.11,.125,.11,0,.49,0,'seam'),cylinder(.069,.075,.09,0,.535,0,'skin'),
      box(.017,.28,.014,0,.20,.129,'seam'),box(.009,.17,.018,0,.30,.139,'metal'),
      box(.016,.039,.017,.007,.38,.147,'patch'),box(.12,.071,.021,-.11,.16,.126,'seam'),
      box(.12,.071,.021,.11,.16,.126,'seam'),box(.075,.035,.01,-.13,.34,.128,'patch'),
      round(.29,.38,.19,0,.26,-.215,'pack'),round(.27,.19,.075,0,.165,-.30,'leather'),
      box(.03,.31,.015,0,.245,-.309,'seam'),box(.056,.05,.014,0,.30,-.321,'patch'),
      box(.035,.31,.031,-.127,.29,.118,'leather'),box(.035,.31,.031,.127,.29,.118,'leather'),
    ]),
    hips:buildPart([round(.34,.22,.235,0,.026,-.008,'pants'),box(.31,.038,.227,0,.084,.013,'seam')]),
    head:buildPart([
      round(.173,.218,.173,0,.102,.008,'skin'),round(.145,.097,.129,0,.053,.041,'skin'),
      round(.19,.132,.18,0,.156,-.006,'hair'),round(.198,.09,.19,0,.192,-.012,'jacket'),
      round(.19,.023,.12,0,.16,.115,'jacket'),round(.033,.035,.038,0,.103,.096,'skin'),
      round(.035,.054,.03,-.084,.10,0,'skin'),round(.035,.054,.03,.084,.10,0,'skin'),
    ]),
    arm:buildPart([capsule(.122,.29,.137,0,-.116,0,'jacket'),round(.138,.13,.142,0,-.006,0,'jacket')]),
    forearm:buildPart([capsule(.099,.245,.102,0,-.1,0,'jacket'),cylinder(.049,.047,.045,0,-.207,0,'seam'),
      round(.086,.126,.069,0,-.279,.01,'skin')]),
    thigh:buildPart([capsule(.155,.46,.196,0,-.16,0,'pants'),box(.012,.11,.068,.071,-.142,-.006,'stitch')]),
    shin:buildPart([capsule(.117,.405,.136,0,-.15,0,'pants'),round(.139,.099,.258,0,-.384,.056,'boots'),
      box(.123,.025,.201,0,-.416,.056,'rubber')]),
  };
  return parts;
}

function practiceBat() {
  if(!batGeometry){
    batGeometry=buildPart([
      cylinder(.034,.021,.41,0,.37,0,'patch'),
      cylinder(.021,.017,.26,0,.055,0,'leather'),
      cylinder(.028,.028,.025,0,-.085,0,'seam'),
      round(.067,.041,.067,0,.575,0,'patch'),
    ]);
    batMaterial=new MeshStandardMaterial({vertexColors:true,roughness:.72});
  }
  const bat=new Mesh(batGeometry,batMaterial);
  bat.name='Baseball bat';
  return bat;
}

function pulsePistol() {
  if(!pulseTemplate){
    const shell=buildPart([
      cylinder(.021,.017,.155,0,-.006,0,'rubber'),
      cylinder(.024,.022,.021,0,-.081,0,'copper'),
      round(.085,.091,.171,0,.098,.017,'cobalt'),
      box(.068,.025,.146,0,.141,.02,'porcelain'),
      box(.063,.018,.026,0,.14,-.046,'copper'),
      [new TorusGeometry(.051,.012,6,16),0,.098,.169,'copper'],
      [new TorusGeometry(.046,.014,6,16),0,.098,.088,'cobalt'],
      ...[-1,1].map(side=>box(.021,.041,.148,side*.046,.098,.094,'porcelain')),
    ]);
    pulseTemplate=new Mesh(shell,new MeshStandardMaterial({vertexColors:true,metalness:.28,roughness:.43}));
    pulseTemplate.name='Pistolet à impulsions';
    const core=new Mesh(new SphereGeometry(.032,12,8),new MeshBasicMaterial({color:0x52efff,toneMapped:false}));
    core.position.set(0,.098,.142);
    core.scale.z=1.98;
    pulseTemplate.add(core);
  }
  return pulseTemplate.clone();
}

class FallbackCharacter {
  constructor({shadow=true}={}) {
    const geometries=characterParts();
    this.root=new Group();
    this.root.name='Zerana character';
    this.material=new MeshStandardMaterial({vertexColors:true,roughness:.88});
    const joint=(part,parent,x,y,z)=>{
      const mesh=new Mesh(geometries[part],this.material);
      mesh.position.set(x,y,z);
      mesh.castShadow=shadow;
      mesh.receiveShadow=shadow;
      parent.add(mesh);
      return mesh;
    };
    this.hips=joint('hips',this.root,0,.88,0);
    this.torso=joint('torso',this.hips,0,.045,0);
    this.head=joint('head',this.torso,0,.555,0);
    this.legs=[-1,1].map(side=>{
      const upper=joint('thigh',this.hips,side*.084,-.027,0);
      return [upper,joint('shin',upper,0,-.412,0)];
    });
    this.arms=[-1,1].map(side=>{
      const upper=joint('arm',this.torso,side*.235,.405,0);
      return [upper,joint('forearm',upper,0,-.243,0)];
    });
    this.phase=0;
    this.strike=0;
  }

  swing() { this.strike=.36; }

  animate(dt,speed,grounded=true,pulse=false,firing=false) {
    if(!this.root.visible)return;
    const motion=Math.min(1,speed/1.6);
    const run=Math.min(1,Math.max(0,(speed-2.2)/2.8));
    this.phase=(this.phase+dt*(2+3.2*speed))%(Math.PI*2);
    this.strike=Math.max(0,this.strike-dt);
    const stride=Math.sin(this.phase);
    this.hips.position.y=.861+(grounded?Math.abs(stride)*(.023+run*.036)*motion:.015);
    this.torso.rotation.set(grounded?-.055-run*.13:.12,stride*.095*motion,0);
    this.head.rotation.x=this.torso.rotation.x*-.6;
    for (const [i,[thigh,shin]] of this.legs.entries()) {
      const cycle=i?stride:-stride;
      thigh.rotation.x=grounded?cycle*(.46+.33*run)*motion:(i ? .30 : .46);
      shin.rotation.x=grounded?Math.max(0,cycle)*(.23+.63*run)*motion:.58;
    }
    for (const [i,[arm,forearm]] of this.arms.entries()) {
      const cycle=i?-stride:stride;
      const hit=i?Math.sin(this.strike/.36*Math.PI):0;
      arm.rotation.set(grounded?cycle*(.32+.22*run)*motion-hit*1.72:-.2,hit*.42,i?-.12:.12);
      forearm.rotation.x=-.14-run*.93-hit*.51;
    }
    if(pulse){
      const [arm,forearm]=this.arms[0];
      arm.rotation.set(firing?-1.31:-.74,0,0);
      forearm.rotation.x=firing?-.33:-.64;
    }
  }

  dispose() {
    this.root.removeFromParent();
    this.material.dispose();
  }
}

export class CityCharacter {
  constructor({shadow=true,view}={}) {
    this.root=new Group();
    this.root.name='Zerana player';
    this.fallback=new FallbackCharacter({shadow:false});
    this.root.add(this.fallback.root);
    if(shadow){
      this.contact=pedestrianShadow();
      this.root.add(this.contact);
    }
    this.lookYaw=0;
    this.phase=0;
    this.view=view;
  }

  prepare() {
    if(this.preparing||this.disposed)return this.preparing;
    this.preparing=fetchCharacter().then(async ({scene,animations})=>{
      if(this.disposed)return;
      const idle=animations.find(clip=>clip.name==='idle'),walk=animations.find(clip=>clip.name==='walk');
      if(!idle||!walk)return;
      const model=clone(scene);
      await warmCharacter(this.view,model);
      if(this.disposed){
        model.traverse(object=>{if(object.isSkinnedMesh)object.skeleton.dispose();});
        return;
      }
      model.traverse(object=>{
        if(!object.isSkinnedMesh)return;
        object.frustumCulled=false;
        object.receiveShadow=true;
        if(object.morphTargetDictionary?.RightGrip!==undefined){
          this.gripMesh=object;
          this.gripIndex=object.morphTargetDictionary.RightGrip;
        }
      });
      this.model=model;
      this.spine=model.getObjectByName('Spine01');
      this.spineRest=new Quaternion();
      this.gaits=model.userData.plantedGaits??gaits;
      this.mixer=new AnimationMixer(model);
      this.look=standingLook(model,this.mixer);
      this.batGrip=model.getObjectByName('BatGrip');
      this.actions=new Map();
      this.strikes=new Map();
      this.upperActions=new Map();
      for(const clip of animations.filter(item=>attacks.includes(item.name))){
        const tracks=clip.tracks.filter(track=>upperRotation.test(track.name));
        if(!tracks.length)continue;
        const action=this.mixer.clipAction(new AnimationClip(clip.name,clip.duration,tracks));
        action.paused=true;
        this.strikes.set(clip.name,action.setEffectiveWeight(0).play());
      }
      for(const clip of [idle,...animations.filter(item=>gaits[item.name]||transitions.includes(item.name))]){
        let base=clip;
        if(this.strikes.size){
          const upper=clip.tracks.filter(track=>upperRotation.test(track.name));
          const rest=clip.tracks.filter(track=>!upperRotation.test(track.name));
          base=new AnimationClip(clip.name,clip.duration,rest);
          const torso=this.mixer.clipAction(new AnimationClip(clip.name+'-upper',clip.duration,upper));
          torso.paused=clip!==idle;
          this.upperActions.set(clip.name,torso.setEffectiveWeight(clip===idle?1:0).play());
        }
        const action=this.mixer.clipAction(base).setEffectiveWeight(clip===idle?1:0).play();
        action.paused=clip!==idle;
        if(clip===idle)this.idle=action;
        else this.actions.set(clip.name,action);
      }
      this.fallback.dispose();
      this.fallback=undefined;
      this.root.add(model);
      this.mixer.update(0);
      this.footIK=new SurvivorFootIK(model,this.root);
      this.doorReach=new SurvivorDoorReach(model,this.root,animations.find(clip=>clip.name==='doorGrip'));
      if(this.contact){
        const grounded=this.contact.visible;
        this.contact.removeFromParent();
        this.contact=undefined;
        this.footShadows=new FootContactShadows(model);
        this.root.add(this.footShadows.mesh);
        this.footShadows.update(grounded);
      }
      if(this.bat)this.attachBat();
      if(this.pulse)this.attachPulse();
    }).catch(()=>{});
    return this.preparing;
  }

  swing() {
    const name=this.bat?.visible?'swing':'punch';
    this.strike={name,elapsed:0,duration:name==='swing' ? .48 : .40};
    this.fallback?.swing();
  }

  holdBat(equipped) {
    if(!this.bat&&!equipped)return;
    if(!this.bat){
      this.bat=practiceBat();
      this.attachBat();
    }
    this.bat.visible=equipped;
  }

  attachBat() {
    const holder=this.batGrip??this.fallback?.arms[1][1];
    if(!holder)return;
    holder.add(this.bat);
    if(this.batGrip){
      // The centre of the bat's handle is 5.5 cm above its modelling origin.
      this.bat.position.set(0,-.055,0);
      this.bat.quaternion.identity();
    }else{
      this.bat.position.set(0,-.28,.018);
      this.bat.rotation.set(-1.6,0,.35);
    }
  }

  holdPulse(equipped) {
    if(!this.pulse&&!equipped)return;
    if(!this.pulse){
      this.pulse=pulsePistol();
      this.attachPulse();
    }
    this.pulse.visible=equipped;
  }

  attachPulse() {
    const holder=this.batGrip??this.fallback?.arms[0][1];
    if(!holder)return;
    holder.add(this.pulse);
    if(this.batGrip){
      this.pulse.position.set(0,0,0);
      this.pulsePose=new SurvivorPulsePose(this.root,this.batGrip,this.pulse);
    }else{
      this.pulse.position.set(0,-.28,.018);
      this.pulse.rotation.set(Math.PI/2,0,0);
    }
  }

  firePulse() {
    this.holdPulse(true);
    this.strike={name:'pulse',elapsed:0,duration:.32};
  }

  resetFacing(heading) {
    this.bodyHeading=heading;
    this.lookYaw=0;
    this.resetWalkingInput();
    this.resetFootContacts();
  }

  resetWalkingInput() {
    this.walkForward=0;
    this.walkRequested=false;
    this.walkTransition=undefined;
    this.walkSpeedRamp=undefined;
  }

  walkingInput(input,dt,grounded) {
    const {forward,right,sprint,jump}=input;
    if(!this.actions?.has('walkStart')||!grounded||sprint||jump||forward<0||Math.abs(right)>.08){
      this.resetWalkingInput();
      this.walkForward=undefined;
      this.walkRequested=Math.hypot(forward,right)>.02;
      return input;
    }
    const requested=forward>.02;
    const previous=this.walkForward??(this.walkRequested?forward:0);
    if(requested!==Boolean(this.walkRequested)&&(requested||previous>.02)){
      const name=requested?'walkStart':'walkStop';
      this.walkTransition={name,elapsed:0};
      this.walkSpeedRamp={from:previous,elapsed:0};
    }
    this.walkRequested=requested;
    const ramp=this.walkSpeedRamp;
    if(ramp){
      ramp.elapsed+=dt;
      const duration=requested?.26:.16;
      this.walkForward=MathUtils.lerp(ramp.from,forward,MathUtils.smoothstep(ramp.elapsed,0,duration));
      if(ramp.elapsed>=duration)this.walkSpeedRamp=undefined;
    }else{
      const advance=2.45*dt;
      this.walkForward=previous+MathUtils.clamp(forward-previous,-advance,advance);
    }
    return {...input,forward:this.walkForward};
  }

  sampleWalkTransition(dt,grounded,speed) {
    const transition=this.walkTransition;
    if(!transition)return {weight:0};
    const starting=transition.name==='walkStart';
    const duration=starting?.68:.48;
    if(!grounded||transition.elapsed>=duration){
      this.walkTransition=undefined;
      return {weight:0};
    }
    if(!transition.clip){
      transition.clip=transition.name;
      if(starting){
        // The take lifts the left boot first. Align the underlaid walk to
        // its swing so the incoming cycle does not pull that boot backward.
        if(this.actions.get('walk').getEffectiveWeight()<.27)this.phase=firstStepPhase;
      }else if(this.actions.has('walkStopOther')){
        // The first foot to settle in this take is the right foot. Mirror
        // the finish when the other foot is leading the live gait.
        const brakingAdvance=speed*.10/this.gaits.walk.stride;
        const delta=wrappedAngle((this.phase+brakingAdvance-brakePhase)*2*Math.PI);
        if(Math.abs(delta)>Math.PI/2)transition.clip='walkStopOther';
      }
    }
    transition.elapsed+=dt;
    const time=Math.min(1,transition.elapsed/duration);
    const progress=starting?time*walkStartPoseEnd:MathUtils.lerp(.14,.94,time);
    const weight=.88*MathUtils.smoothstep(time,0,.18)*(1-MathUtils.smoothstep(time,.58,1));
    return {name:transition.clip,progress,weight};
  }

  resetFootContacts() {
    this.footIK?.reset();
    this.doorReach?.reset();
  }

  wear(clothes,dt,speed){
    // Bone-local centimetres on the shipped rig. Build once on demand.
    if(!this.worn&&!clothes)return;
    const worn=this.worn??={};
    const attach=(id,bone,geometry,color)=>{
      const part=new Mesh(geometry,new MeshStandardMaterial({color,roughness:.96}));
      part.name='survival-'+id;
      part.castShadow=part.receiveShadow=true;
      bone.add(part);
      return worn[id]=part;
    };
    if(clothes?.knit&&!worn.knit){
      const head=this.model.getObjectByName('Head');
      if(head){
        const crown=new SphereGeometry(1,22,12,0,Math.PI*2,0,Math.PI*.56).scale(11.9,10.8,13.7).translate(0,15,3.8);
        const hem=new TorusGeometry(1,.126,7,24).rotateX(Math.PI/2).scale(11.1,13,12.95).translate(0,13.9,3.8);
        const joined=mergeGeometries([crown,hem]);
        attach('knit',head,joined,0x243b3d);
        crown.dispose();hem.dispose();
      }
    }
    if(clothes?.harness&&!worn.harness&&this.spine){
      const parts=[new BoxGeometry(31,4,8).translate(0,6,-31),new BoxGeometry(8,5.6,2).translate(6,6,-35),
        ...[-1,1].map(side=>new BoxGeometry(3,23,4).rotateZ(side*.086).translate(side*11,8,-33))];
      attach('harness',this.spine,mergeGeometries(parts),0x897047);
      parts.forEach(g=>g.dispose());
    }
    for(const id in worn)worn[id].visible=clothes?.[id]==='on';
    if(worn.harness?.visible){
      worn.harness.rotation.z=MathUtils.damp(worn.harness.rotation.z,
        Math.sin(this.phase*2*Math.PI)*Math.min(.066,speed*.014),13,dt);
    }
  }

  reachDoor(sample) {
    if(this.doorGrounded&&this.doorSpeed<.75&&!this.strike)
      return this.doorReach?.begin(sample,this.bat?.visible||this.pulse?.visible)??0;
    return 0;
  }

  reachVehicle(sample) {
    if(!this.strike&&this.doorReach&&!this.doorReach.motion)
      return this.doorReach.begin(sample,this.bat?.visible||this.pulse?.visible,false,true);
    return 0;
  }

  braceWall(sample) {
    if(this.doorGrounded&&this.doorSpeed<.65&&!this.strike&&this.doorReach&&!this.doorReach.motion)
      this.doorReach.begin(sample,this.bat?.visible||this.pulse?.visible,true);
  }

  finishDoorPose(dt,visible) {
    this.doorReach?.update(dt,this.doorSpeed,visible&&this.doorGrounded&&!this.strike);
  }

  animate(dt,{exertion,crouch=0,landing=0,impact=0,vault=false,forward=0,right=0,vertical=0,grounded=true,heading=0,followLook=false,groundNormal,slopeClearance=0,sampleFoot}={}) {
    if(!this.root.visible)return;
    if(this.contact)this.contact.visible=grounded;
    const speed=Math.hypot(forward,right);
    this.doorSpeed=speed;
    this.doorGrounded=grounded;
    const sprint=grounded?MathUtils.smoothstep(speed,2.4,4.2):0;
    const response=dt?1-Math.exp(-dt*15):1;
    this.bodyHeading??=heading;
    if(this.strike||followLook||(grounded&&speed>.12)){
      const desired=heading+(this.strike?0:Math.atan2(right,forward)*sprint);
      const delta=wrappedAngle(desired-this.bodyHeading);
      const step=this.strike?dt*18:Math.min(dt*8,Math.abs(delta)*response);
      this.bodyHeading=wrappedAngle(this.bodyHeading+MathUtils.clamp(delta,-step,step));
    }
    this.root.rotation.y=Math.PI-this.bodyHeading;
    if(!this.mixer){
      this.fallback?.animate(dt,speed,grounded,this.pulse?.visible,this.strike?.name==='pulse');
      this.advanceStrike(dt);
      return;
    }
    const relative=wrappedAngle(this.bodyHeading-heading);
    if(this.look){
      // When the camera passes behind the head it stops attracting the gaze.
      const facingView=1-MathUtils.smoothstep(Math.abs(relative),Math.PI*.56,Math.PI*.85);
      const atRest=grounded&&!this.strike?1-MathUtils.smoothstep(speed,.12,1.8):0;
      const gaze=MathUtils.clamp(-relative,-maxLookYaw,maxLookYaw)*facingView*atRest;
      this.lookYaw+=(gaze-this.lookYaw)*(1-Math.exp(-dt*10));
      this.look.time=1+this.lookYaw/maxLookYaw;
    }
    const jump=this.updateAir(dt,grounded,vertical);
    const walkTransition=this.sampleWalkTransition(dt,grounded,speed);
    const along=forward*Math.cos(relative)+right*Math.sin(relative);
    const across=right*Math.cos(relative)-forward*Math.sin(relative);
    const running=sprint*MathUtils.smoothstep(along/Math.max(.001,speed),.25,.9);
    const movement=Math.min(1,speed/.6)*(1-jump.weight);
    // A lateral cycle covers less ground than a forward one. Blend by the
    // cycles each velocity component needs so the planted foot tracks both axes.
    const cycles={walk:Math.max(0,along)*(1-running)/this.gaits.walk.stride,
      back:Math.max(0,-along)*(1-running)/this.gaits.back.stride,
      left:Math.max(0,-across)*(1-running)/this.gaits.left.stride,
      right:Math.max(0,across)*(1-running)/this.gaits.right.stride,
      run:speed*running/this.gaits.run.stride};
    let cadence=0,total=0;
    for(const [name,rate] of Object.entries(cycles))if(this.actions.has(name))cadence+=rate;
    if(movement>.01)this.phase=(this.phase+dt*Math.min(3.1,cadence))%1;
    for(const [name,action] of this.actions){
      const {duration}=action.getClip();
      let weight=0;
      if(this.gaits[name]){
        action.time=((this.phase+this.gaits[name].plant)%1)*duration;
        weight=cadence>0?movement*cycles[name]/cadence:0;
        total+=weight;
      }
      else if(name===jump.name){
        weight=jump.weight;
        action.time=jump.progress*duration;
        total+=weight;
      }
      if(name===walkTransition.name){
        weight=walkTransition.weight;
        action.time=walkTransition.progress*duration;
      }else weight*=1-walkTransition.weight;
      const current=action.getEffectiveWeight();
      action.setEffectiveWeight(weight+(current-weight)*(1-response));
    }
    const idle=Math.max(0,1-total)*(1-walkTransition.weight);
    this.idle.setEffectiveWeight(idle+(this.idle.getEffectiveWeight()-idle)*(1-response));
    this.blendUpperBody();
    this.doorReach?.restore();
    this.footIK?.restore();
    this.pulsePose?.restore();
    if(this.spineOffset)this.spine.quaternion.copy(this.spineRest);
    this.spineOffset=false;
    this.mixer.update(dt);
    this.wear(exertion?.clothes,dt,speed);
    if(this.spine&&exertion&&!this.strike){
      this.spineRest.copy(this.spine.quaternion);
      this.spineOffset=true;
      const {effort,injury}=exertion;
      const load=grounded?Math.min(1,speed*.73):0;
      this.spine.rotateX(-.36*crouch-.21*(exertion.searching??0)-.18*landing-.068*effort-.047*injury+.105*impact-(vault?.23:0));
      this.spine.rotateZ(load*injury*(.091+.078*Math.sin(this.phase*Math.PI*2)));
    }
    this.pulsePose?.update(dt,sprint,this.strike);
    // The clips blend over several frames after sprint release. Use the
    // displayed gait to time stance so the trailing toe cannot plant twice.
    const runWeight=this.actions.get('run')?.getEffectiveWeight()??running;
    this.footIK?.update(dt,{grounded,speed,crouch,landing,phase:this.phase,running:runWeight,sampleFoot,transitionWeight:walkTransition.weight,
      forwardWalk:this.actions.get('walk')?.getEffectiveWeight()??0});
    this.footShadows?.update(grounded,groundNormal,slopeClearance,sampleFoot?this.footIK?.contacts:undefined);
    this.advanceStrike(dt);
    this.motion=jump.name??(running>.5?'run':speed<.12?'idle':
      Math.abs(along)>=Math.abs(across)?(along>=0?'walk':'back'):(across>=0?'right':'left'));
  }

  advanceStrike(dt) {
    if(this.strike&&(this.strike.elapsed+=dt)>=this.strike.duration)this.strike=undefined;
  }

  blendUpperBody() {
    // Both layers use the same gait phase. A strike replaces the animated
    // shoulders and wrists while the pelvis and feet continue their stride.
    let strikeWeight=0;
    for(const [name,action] of this.strikes){
      let weight=0;
      if(name===this.strike?.name){
        const progress=Math.min(1,this.strike.elapsed/this.strike.duration);
        weight=MathUtils.smoothstep(progress,0,.18)*(1-MathUtils.smoothstep(progress,.70,1));
        action.time=progress*action.getClip().duration;
      }
      action.setEffectiveWeight(weight);
      strikeWeight+=weight;
    }
    for(const [name,upper] of this.upperActions){
      const base=name==='idle'?this.idle:this.actions.get(name);
      upper.time=base.time;
      upper.setEffectiveWeight(base.getEffectiveWeight()*(1-strikeWeight));
    }
    if(this.gripMesh){
      const gripping=this.bat?.visible||this.pulse?.visible;
      this.gripMesh.morphTargetInfluences[this.gripIndex]=gripping?1:Math.min(1,strikeWeight*1.6);
    }
  }

  updateAir(dt,grounded,vertical) {
    if(!this.actions.has('jump'))return {weight:0};
    if(!grounded){
      this.inAir=(this.inAir??0)+dt;
      const takeoff=this.inAir<.26&&vertical>0;
      return takeoff?{name:'jump',progress:.18+this.inAir*.9,weight:1}:
        {name:'fall',progress:.26+Math.min(.58,this.inAir*.31),weight:1};
    }
    if(this.inAir>.18)this.landing=0;
    this.inAir=0;
    if(this.landing===undefined)return {weight:0};
    this.landing+=dt;
    const progress=this.landing/.24;
    if(progress>=1){this.landing=undefined;return {weight:0};}
    return {name:'land',progress:.16+progress*.27,weight:1-progress};
  }

  dispose() {
    this.disposed=true;
    for(const part of Object.values(this.worn??{})){
      part.geometry.dispose();
      part.material.dispose();
    }
    this.footShadows?.dispose();
    this.fallback?.dispose();
    this.mixer?.stopAllAction();
    if(this.model){
      this.mixer.uncacheRoot(this.model);
      this.model.traverse(object=>{if(object.isSkinnedMesh)object.skeleton.dispose();});
    }
    this.root.removeFromParent();
  }
}
