import { AnimationMixer, BoxGeometry, CapsuleGeometry, Color, CylinderGeometry, DataTexture, Group, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, PlaneGeometry, Quaternion, SphereGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

const models={
  player:new URL('../assets/characters/zerana-walker.glb',import.meta.url).href,
  pedestrian:new URL('../assets/characters/zerana-pedestrian.glb',import.meta.url).href,
};
const loading=new Map();
const warmed=new WeakMap();
const xAxis=new Vector3(1,0,0);
let contactShadow, batGeometry, batMaterial;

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

function fetchCharacter(kind) {
  if(!loading.has(kind))loading.set(kind,Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ]).then(([{GLTFLoader},{MeshoptDecoder}])=>
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(models[kind])));
  return loading.get(kind);
}

function warmCharacter(view,kind,model) {
  if(!view||view.disposed)return undefined;
  let variants=warmed.get(view);
  if(!variants)warmed.set(view,variants=new Map());
  if(!variants.has(kind)){
    const meshes=[];
    model.traverse(object=>{if(object.isSkinnedMesh)meshes.push(object);});
    const prepared=view.renderer.compileAsync(model,view.camera,view.scene).then(()=>{
      if(!view.disposed)view.warmMeshes(meshes);
    }).catch(()=>{variants.delete(kind);});
    variants.set(kind,prepared);
  }
  return variants.get(kind);
}

const colors = {
  jacket:0x51654e, seam:0x343e33, lining:0xaaa18b, metal:0x9c9b8e, pants:0x263743,
  stitch:0x51606d, leather:0x594434, skin:0xaf8066, hair:0x302721,
  boots:0x282624, rubber:0x171816, pack:0x755a41, patch:0xc2a170,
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

  animate(dt,speed,grounded=true) {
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
  }

  dispose() {
    this.root.removeFromParent();
    this.material.dispose();
  }
}

export class CityCharacter {
  constructor({kind='player',tint,shadow=true,view}={}) {
    this.root=new Group();
    this.root.name='Zerana '+kind;
    this.fallback=new FallbackCharacter({shadow:false});
    this.root.add(this.fallback.root);
    if(shadow){
      this.contact=pedestrianShadow();
      this.root.add(this.contact);
    }
    this.angularOffset=new Quaternion();
    this.strike=0;
    this.t=0;
    this.ownedMaterials=[];
    this.kind=kind;
    this.tint=tint;
    this.view=view;
    if(kind!=='player')this.prepare();
  }

  prepare() {
    if(this.preparing||this.disposed)return;
    this.preparing=true;
    const {kind,tint}=this;
    fetchCharacter(kind).then(async ({scene,animations})=>{
      if(this.disposed)return;
      const idle=animations.find(clip=>clip.name==='idle'),walk=animations.find(clip=>clip.name==='walk');
      if(!idle||!walk)return;
      const model=clone(scene);
      await warmCharacter(this.view,kind,model);
      if(this.disposed){
        model.traverse(object=>{if(object.isSkinnedMesh)object.skeleton.dispose();});
        return;
      }
      model.traverse(object=>{
        if(!object.isSkinnedMesh)return;
        object.frustumCulled=false;
        object.receiveShadow=true;
        if(tint){
          object.material=object.material.clone();
          object.material.color.set(tint);
          this.ownedMaterials.push(object.material);
        }
      });
      this.model=model;
      this.mixer=new AnimationMixer(model);
      this.idle=this.mixer.clipAction(idle).play();
      this.walk=this.mixer.clipAction(walk).setEffectiveWeight(0).play();
      this.arms=['upperarm_R','forearm_R'].map(name=>model.getObjectByName(name));
      this.legs=['thigh_L','thigh_R','calf_L','calf_R'].map(name=>model.getObjectByName(name));
      this.spine=model.getObjectByName('spine1');
      this.hand=model.getObjectByName('hand_R');
      this.fallback.dispose();
      this.fallback=undefined;
      this.root.add(model);
      if(this.bat)this.attachBat();
      this.mixer.update(0);
    }).catch(()=>{});
  }

  swing() {
    this.swingDuration=this.bat?.visible ? .48 : .36;
    this.strike=this.swingDuration;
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
    const holder=this.hand??this.fallback?.arms[1][1];
    if(!holder)return;
    holder.add(this.bat);
    this.bat.position.set(0,this.hand ? .028 : -.28,.018);
    this.bat.rotation.set(this.hand ? 1.38 : -1.6,0,.35);
  }

  animate(dt,speed,grounded=true) {
    if(!this.root.visible)return;
    if(this.contact)this.contact.visible=grounded;
    if(!this.mixer){this.fallback?.animate(dt,speed,grounded);return;}
    this.strike=Math.max(0,this.strike-dt);
    const gait=grounded?Math.min(1,speed/.75):0;
    this.t+=(gait-this.t)*(1-Math.exp(-14*dt));
    const sprint=Math.min(1,Math.max(0,(speed-3.1)/3));
    this.idle.setEffectiveWeight(1-this.t);
    this.walk.setEffectiveWeight(this.t).setEffectiveTimeScale(Math.max(.45,Math.min(2.2,speed/1.48)));
    this.mixer.update(dt);
    const attack=this.strike ? Math.sin(this.strike/this.swingDuration*Math.PI) : 0;
    const rotate=(bone,angle)=>{
      if(bone&&angle)bone.quaternion.multiply(this.angularOffset.setFromAxisAngle(xAxis,angle));
    };
    rotate(this.spine,grounded?sprint*.16:-.12);
    rotate(this.arms[0],-.9*attack);
    rotate(this.arms[1],-.8*attack);
    if(!grounded)for(const [i,leg] of this.legs.entries())rotate(leg,i<2 ? .34 : -.52);
  }

  dispose() {
    this.disposed=true;
    this.fallback?.dispose();
    this.mixer?.stopAllAction();
    if(this.model){
      this.mixer.uncacheRoot(this.model);
      this.model.traverse(object=>{if(object.isSkinnedMesh)object.skeleton.dispose();});
    }
    for(const material of this.ownedMaterials)material.dispose();
    this.root.removeFromParent();
  }
}
