import { warmUniforms } from '../render/stream-renderer.mjs';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { frameTransform, transformDirection } from '../../src/geo/floating-origin.ts';
import { BUILDING_LIMITS } from '../../src/generation/buildings/model.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { floorHeights, planZones, stageZones } from '../buildings/interior-zones.mjs';
import { doorKey, insideBuildingLevel, insideRoom } from '../buildings/portal-plan.mjs';
import { leafBlocksReach } from '../buildings/door-layer.mjs';
import { blocksStairClearance } from '../buildings/interior-stairs.mjs';
import { roofPad, roofEquipment, equipmentParts } from '../buildings/refuge-equipment.mjs';
import { furnishingShapes } from '../buildings/room-kits.mjs';
import { PROP } from '../buildings/shelter-layout.mjs';
import { tend, salvage, remainingBoards } from './fieldwork.mjs';
import { FINDS, ShelterMission, shelterTime } from './shelter-state.mjs';
import { advanceDay, awaitingRegister, baseFor, collectRegister, rememberDesk, expeditionState, registerBase, survey } from './expedition.mjs';
import { chalkLesson } from '../render/classroom.mjs';
import { plasterFinish,noticeMaterial } from '../render/refuge-wall.mjs';
import { RefugeFlashlight } from '../render/refuge-flashlight.mjs';

const UP=[0,1,0];
const REACH=2.65;
const CONTACT=.035;
const cabinetHinges={
  cooler:{hinge:.664,depth:.263,width:.657,grip:[.598/.657,.94,.061]},
  cabinet:{hinge:.516,depth:.182,width:1.032,grip:[.943/1.032,.855,.035]},
  linen:{hinge:.375,depth:.195,width:.75,grip:[.625/.75,.86,.039]},
};
const afterDoorActions = new Set(['empty','return', 'place-flashlight', 'prepare-night']);
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);
// Keep the original floor envelope so a repair can never narrow a passage.
const uprightChair={restored:true,size:[.46,.92,.68]};
const radiusOf=item=>Math.hypot(PROP[item.kind].size[0],PROP[item.kind].size[2])*.5;
function touches(item,p,radius) {
  const [x,y,z]=item.position,[w,,d]=item.size??PROP[item.kind].size;
  if(Math.abs(y-p[1])>.18)return false;
  const c=Math.cos(item.yaw),s=Math.sin(item.yaw);
  return Math.hypot(Math.max(0,Math.abs((p[0]-x)*c-(p[2]-z)*s)-w/2),
    Math.max(0,Math.abs((p[0]-x)*s+(p[2]-z)*c)-d/2))<radius+CONTACT;
}
// Segment from the eye to the target, tested in each tall fixture’s
// oriented bounds. Low clutter and the legs under a desk are not walls.
function blocksSearch(other,[x,y,z],target){
  const [w,h,d]=other.size??PROP[other.kind].size;
  if(h<1.35||other.kind==='partition')return false;
  const [u,v,t]=other.position;
  if(Math.min(y,target.y)>v+h||Math.max(y,target.y)<v)return false;
  const c=Math.cos(other.yaw),s=Math.sin(other.yaw);
  const a=(x-u)*c-(z-t)*s,b=(x-u)*s+(z-t)*c;
  const dx=(target.x-x)*c-(target.z-z)*s,dz=(target.x-x)*s+(target.z-z)*c;
  let lo=0,hi=1;
  for(const [p,delta,r] of [[a,dx,w/2],[b,dz,d/2],[y-v-h/2,target.y-y,h/2]]){
    if(Math.abs(delta)<1e-7){
      if(Math.abs(p)>r)return false;
      continue;
    }
    const l=(-r-p)/delta,m=(r-p)/delta;
    lo=Math.max(lo,Math.min(l,m));
    hi=Math.min(hi,Math.max(l,m));
    if(lo>hi)return false;
  }
  return true;
}
function currentFloor(room,point,tolerance=.28) {
  return room.heights.findIndex(y=>Math.abs(point[1]-y)<tolerance);
}
const campEcef=room=>threeLocalToEcef(room.plan.shelter.camp,room.handle.cell.packet.anchor);

function itemFits(layout,item,position) {
  const [width,,depth]=item.size??PROP[item.kind].size;
  const angle=item.yaw-layout.azimuth;
  const across=Math.abs(Math.cos(angle)), along=Math.abs(Math.sin(angle));
  return layout.canPlace(position,(width*across+depth*along)*.5+CONTACT,(width*along+depth*across)*.5+CONTACT);
}

function models() {
  const box=(w,h,d,x,y,z,color,tilt=0)=>[new THREE.BoxGeometry(w,h,d).rotateZ(tilt).translate(x,y,z),color];
  const wood=0x6a4830, dark=0x493326, cardboard=0xb38553;
  const cloth=new THREE.SphereGeometry(1,20,12);
  const fabric=cloth.attributes.position;
  const round=(value,exponent)=>Math.sign(value)*Math.abs(value)**exponent;
  for(let i=0;i<fabric.count;i++){
    const x=fabric.getX(i), y=fabric.getY(i), z=fabric.getZ(i);
    const fold=1+.031*Math.sin(x*11+z*9)*Math.cos(y*7);
    fabric.setXYZ(i,.207*round(x,.53)*fold,Math.max(.008,.113+.102*round(y,.73)*fold),.161*round(z,.69)*fold);
  }
  cloth.computeVertexNormals();
  const strap=(points,radius)=>new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(point=>new THREE.Vector3(...point))),12,radius,6,false);
  const bag=[[cloth,0x646a4e],
    [strap([[-.17,.179,0],[-.086,.211,.003],[.034,.215,.001],[.15,.188,-.01]],.006),0x393e2d],
    ...[-.107,.11].flatMap(x=>[
      [strap([[x,.066,-.147],[x,.149,-.139],[x,.192,-.091],[x,.208,0],[x,.188,.095],[x,.121,.144],[x,.069,.151]],.007),0x454738],
      box(.028,.014,.025,x,.142,.135,0x757360),
    ]),
    [strap([[-.095,.203,0],[-.067,.226,.007],[-.006,.237,.013],[.057,.229,.011],[.099,.203,.004]],.008),0x3c3b2e],
    box(.023,.007,.010,.082,.211,-.004,0x8c836a),
  ];
  const shapes={
    ...furnishingShapes(box),
    ...equipmentParts(box),
    parkingBay:[...[-1,1].flatMap(sign=>[
      box(.068,.004,4.8,sign*1.14,0,0,0xc0bda0),
      box(.38,.004,.07,sign*.91,0,-2.36,0xc0bda0)]),
      box(2.2,.004,.072,0,0,2.36,0xc0bda0),
      ...[-1,1].map(s=>box(.54,.004,.12,s*.73,0,1.96,0xc3a24e))],
    register:[box(.283,.034,.364,0,.019,0,0x1354a1),box(.26,.021,.35,.013,.018,0,0xe2d6ad),
      box(.29,.006,.37,0,.036,0,0x1664ac),box(.025,.044,.371,-.132,.022,0,0x193753),
      box(.171,.003,.075,.014,.041,-.052,0xf5edce),box(.111,.003,.012,.014,.044,-.052,0x242819),
      box(.021,.004,.364,.099,.042,0,0xcf8832)],
    curtain:Array.from({length:15},(_,i)=>box(.072,1,.022,(i-7)/15,0,i%2?.012:-.012,i%2?0xa29379:0xb8ab95)),
    jamb:[box(.073,2.1,.163,0,1.05,0,0x806048),box(.032,2.1,.179,0,1.05,0,0xb69875)],
    pocketFrame:[box(1,1,.76,0,.5,0,0xcac0ac),box(1,.14,1,0,.07,0,0x684d37)],
    drawer:[box(.95,.11,.73,0,.06,-.34,0x443626),box(1,.17,.039,0,.087,0,0x775939),
      box(.29,.032,.047,0,.09,.04,0xbab5a4),box(.65,.022,.34,-.08,.125,-.29,0xc0ad85)],
    lid:[box(1,.035,1,0,0,.5,0xa1825c),box(.081,.007,1,0,.018,.5,0x65523b)],
    bolt:[box(.86,.119,.052,0,0,0,wood),box(.11,.132,.066,-.33,0,0,dark),box(.11,.132,.066,.33,0,0,dark)],
    bunk:[box(1.38,.107,.82,0,.057,0,0x697258),box(.32,.09,.58,-.48,.142,0,0xcac3a8),
      box(.81,.106,.827,.28,.133,0,0x565c46),box(.071,.11,.832,-.061,.132,0,0xc0ad85)],
    chime:[box(.234,.032,.066,0,0,0,wood),...[-.08,0,.08].map((x,i)=>box(.026,.13+i*.04,.028,x,-.093-i*.02,0,0xb7a675))],
    nightlight:[box(.31,.05,.22,0,-.045,0,0x685747),box(.23,.095,.14,0,.014,0,0xf5df9e)],
    repair:[box(.78,.093,.079,0,0,0,0x936440),box(.13,.129,.094,-.271,0,0,0x574432)],
    crate:[box(.64,.39,.48,0,.195,0,wood),box(.63,.044,.48,0,.411,0,0x92704c),
      ...[-.21,.21].map(x=>box(.067,.041,.49,x,.423,0,dark))],
    box:[box(.46,.29,.41,0,.145,0,cardboard),box(.48,.039,.41,0,.280,0,0xb99768),
      box(.061,.007,.416,-.045,.305,0,0x746848)],
    chair:[box(.42,.055,.41,0,.123,-.12,wood,-.20),box(.42,.055,.055,0,.21,.27,wood,-.20),
      ...[-.17,.17].flatMap(x=>[box(.052,.40,.051,x,.233,-.26,dark),box(.052,.065,.63,x,.175,.015,wood,-.22)])],
    restoredChair:[
      box(.446,.048,.424,0,.446,0,wood),
      ...[-.177,.177].flatMap(x=>[
        box(.047,.425,.047,x,.2125,.169,dark),box(.047,.425,.047,x,.2125,-.169,dark),
        box(.039,.039,.34,x,.176,0,wood),box(.047,.459,.048,x,.691,-.169,wood)]),
      ...[.182,.693,.862].map(y=>box(.34,y<.2?.04:.085,.032,0,y,-.169,wood)),
      box(.34,.04,.034,0,.205,.169,wood),
    ],
    bag,
    stool:[box(.38,.063,.38,0,.363,0,0x987959),
      ...[-.13,.13].flatMap(x=>[-.13,.13].map(z=>box(.059,.36,.059,x,.18,z,wood)))],
    camp:[box(1.47,.026,1.20,0,.015,0,0x818368),box(1.41,.006,.062,0,.03,.53,0xb3a47a),
      box(1.41,.006,.062,0,.03,-.53,0xb3a47a)],
    paper:[box(.33,.006,.24,0,.006,0,0xbdb6a0),box(.22,.009,.17,.19,.012,.09,0x9d8e78,.073)],
  };
  return new Map(Object.entries(shapes).map(([kind,parts])=>{
    const components=parts.map(([source,tint])=>{
      const geometry=source.index ? source.toNonIndexed() : source;
      if (geometry!==source) source.dispose();
      const {count}=geometry.getAttribute('position');
      const color=new THREE.Color(tint);
      const values=new Float32Array(count*3);
      for (let i=0;i<values.length;i+=3) color.toArray(values,i);
      geometry.setAttribute('color',new THREE.BufferAttribute(values,3));
      return geometry;
    });
    const geometry=mergeGeometries(components);
    if(kind.endsWith('Leaf')){
      const {hinge,depth,width}=cabinetHinges[kind.slice(0,-4)];
      geometry.translate(hinge,0,-depth).scale(1/width,1,1);
    }
    for (const part of components) part.dispose();
    geometry.computeBoundingSphere();
    return [kind,geometry];
  }));
}

// One batch per repeated shape and room, so a hidden classroom costs
// no triangles. Keep independent transforms for the drawer and hand IK.
function fitWingBatches(room,floor,material,geometry){
  for(const {kit} of floor.extensions){
    const groups=new Map();
    for(const item of kit){
      if(!item.anchor)continue;
      if(!groups.has(item.kind))groups.set(item.kind,[]);
      groups.get(item.kind).push(item.anchor);
      delete item.anchor;
    }
    for(const [kind,anchors] of groups){
      const batch=new THREE.InstancedMesh(geometry.get(kind),material,anchors.length);
      batch.castShadow=batch.receiveShadow=true;
      anchors.forEach((pivot,index)=>{
        pivot.updateMatrix();
        batch.setMatrixAt(index,pivot.matrix);
      });
      room.group.add(batch);
      (room.batches??=[]).push(batch);
    }
  }
}

function propIndex(rooms) {
  const points=[], indices=[];
  for (const room of rooms) for (const item of room.mounted?.length?[...room.items,...room.mounted]:room.items) {
    if (!item.mesh.visible || PROP[item.kind]?.litter) continue;
    const [w,h,d]=item.size??PROP[item.kind].size, [x,y,z]=item.position;
    const c=Math.cos(item.yaw), s=Math.sin(item.yaw), first=points.length/3;
    for (const high of [0,h]) for (const [u,v] of [[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]]) {
      points.push(x+c*u*w+s*v*d,y+high,z-s*u*w+c*v*d);
    }
    for (const [a,b,c,d] of [[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7],[4,5,6,7]]) {
      indices.push(first+a,first+b,first+c,first+a,first+c,first+d);
    }
  }
  return indices.length ? new TriangleIndex(new Float32Array(points),new Uint16Array(indices)) : null;
}

function roomLevel(room,x,y,z) {
  const {plan}=room;
  return insideRoom(plan,x,y,z,.23);
}

function clearCamp(room) {
  if(!room.camp)return 0;
  return room.items.filter(item=>item.mesh.visible && !PROP[item.kind].litter && Math.abs(item.position[1]-room.plan.floor)<.14 &&
    distance(item.position,room.plan.shelter.camp)<.85+radiusOf(item)*.35).length;
}

function isSecured(room) {
  return Boolean(room?.doors.every(door => !door.broken && !door.target && door.progress < .10));
}

export class ShelterLayer {
  constructor(view, initial, onUpdate, getInventory, props) {
    this.view=view;
    this.mission=new ShelterMission(initial);
    const state=this.mission.state;
    this.expedition=state.expedition??=expeditionState();
    if(state.refugeEcef)registerBase(this.expedition,state.refuge,state.refugeEcef);
    this.handles=new Set();
    this.rooms=new Map();
    this.onUpdate=onUpdate;
    this.getInventory=getInventory;
    this.props=props;
    this.geometry=models();
    this.flashlight=new RefugeFlashlight(view);
    this.material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.89});
    this.previewMaterial=new THREE.MeshBasicMaterial({color:0xc2e2ad,transparent:true,opacity:.46,depthWrite:false});
    this.preview=new THREE.Mesh(this.geometry.get('box'),this.previewMaterial);
    this.preview.name='shelter-placement-preview';
    this.preview.visible=false;
    this.view.scene.add(this.preview);
    this.direction=new THREE.Vector3();
    this.ray=new THREE.Ray();
    this.point=new THREE.Vector3();
  }

  // Compile the actual vertex-coloured and instanced variants with the
  // launch scene. Compiling the downloaded props alone misses both.
  warm(){
    if(!this.view.renderer?.compileAsync||!this.props?.contactPlane)return;
    const group=new THREE.Group();
    const partition=this.geometry.get('partition');
    const wood=new THREE.Mesh(partition,this.material);
    const repeated=new THREE.InstancedMesh(partition,this.material,1);
    const contact=new THREE.InstancedMesh(this.props.contactPlane,this.props.contactFinish,1);
    group.add(wood,repeated,contact);
    this.plaster??=plasterFinish();
    group.add(new THREE.Mesh(partition,this.plaster));
    if(typeof document!=='undefined'){
      this.notices??=new Map();
      if(!this.notices.has(0))this.notices.set(0,noticeMaterial(0));
      this.noticePlane??=new THREE.PlaneGeometry(.375,.50);
      group.add(new THREE.Mesh(this.noticePlane,this.notices.get(0)));
    }
    const {renderer,camera,scene}=this.view;
    renderer.initTexture(this.props.contactFinish.map);
    if(this.props.template)for(const model of this.props.models.values()){
      const mesh=new THREE.Mesh(model.geometry,model.material);
      mesh.receiveShadow=mesh.castShadow=true;
      group.add(mesh);
    }
    renderer.compileAsync(group,camera,scene).then(()=>{
      if(this.disposed)return;
      // Shader linking alone leaves the driver lookup on the first frame.
      // Resolve only resident, already-linked programs during world startup.
      for(const child of group.children)warmUniforms(renderer,child.material);
      this.view.warmMeshes?.(group.children);
    }).catch(()=>{}).finally(()=>{
      repeated.dispose();
      contact.dispose();
    });
  }

  // Plan the ground floor while its mesh is still uploading. The result
  // belongs to this staged approach only, including when it is cancelled.
  prepareLayout(detail,plan) {
    return this.beginLayout(detail,plan)?.advance(Infinity);
  }

  beginLayout(detail,plan){
    if(!plan.shelter||!detail.portals)return;
    const id=doorKey(plan.building);
    if(this.rooms.has(id)||plan.shelter.items.some((item,i)=>this.mission.get(id,item.slot??i)?.position))return;
    const capacity=BUILDING_LIMITS.extraInteriorPropsPerCell-(detail.shelter?.extras??0);
    const doors=detail.portals.doors.filter(d=>d.plan.building===plan.building).map(d=>d.plan);
    const task=stageZones(plan,doors,0,plan.shelter.items,true,{capacity,searched:slot=>this.mission.get(id,slot)?.searched});
    let ms=0;
    return {
      advance(budget){
        const start=performance.now();
        let step;
        do step=task.next();while(!step.done&&performance.now()-start<budget);
        ms+=performance.now()-start;
        if(step.done)return {floor:step.value,capacity,ms};
      },
      cancel(){task.return();},
    };
  }

  mount(detail,only,layout) {
    const portals=detail.portals;
    if (!portals) return;
    const plans=only?[only]:portals.doors.map(door=>door.plan)
      .filter(plan=>detail.building?.interiors.has(plan.id));
    const rooms=plans.filter(plan=>plan.shelter&&!this.rooms.has(doorKey(plan.building)));
    if(!rooms.length)return;
    const handle=detail.shelter?.owner===this&&this.handles.has(detail.shelter)?detail.shelter :
      {cell:portals.cell,physics:portals.physics,rooms:[],owner:this,portals};
    for (const plan of rooms) {
      const id=doorKey(plan.building), group=new THREE.Group();
      group.name='shelter-interior';
      const place=(kind,pos,yaw)=>{
        const model=this.props.model?.(kind)??this.props.models.get(kind);
        const mesh=new THREE.Mesh(model?.geometry??this.geometry.get(kind),model?.material??this.material);
        mesh.position.fromArray(pos);
        mesh.rotation.y=yaw;
        mesh.receiveShadow=true;
        group.add(mesh);
        return mesh;
      };
      const heights=floorHeights(plan);
      const items=plan.shelter.items.map((item,index)=>{
        const itemId=item.slot??index;
        const changed=this.mission.get(id,itemId), saved=changed?.position;
        const yaw=changed?.yaw??item.yaw;
        const position=!PROP[item.kind].fixed&&saved && itemFits(plan.shelter,{...item,yaw},saved) && heights.some(y=>Math.abs(saved[1]-y)<.14)&&insideBuildingLevel(...saved,plan.building) ? saved : item.position;
        const restored=item.kind==='chair'&&changed?.restored;
        const mesh=place(restored?'restoredChair':item.kind,position,yaw);
        if(changed?.searched&&cabinetHinges[item.kind])mesh.geometry=this.geometry.get(item.kind+'Empty');
        mesh.castShadow=!PROP[item.kind].litter;
        const carried=this.mission.state.carried;
        mesh.visible=!changed?.removed && !(carried?.room===id && carried.item===itemId);
        return {...item,...(restored?uprightChair:{}),id:itemId,position,yaw,mesh};
      });
      const kit=items.find(item=>item.kind==='bag') ?? items.find(item=>item.kind==='crate');
      if (kit&&plan.shelter.camp) kit.medicine=true;
      const yaw=plan.shelter.azimuth;
      const camp=plan.shelter.camp&&place('camp',plan.shelter.camp,yaw);
      const shadows=this.props.contactShadows(items);
      group.add(shadows);
      const room={id,handle,plan,group,items,camp,shadows,detailed:true,place,heights,floors:new Map(),
        doors:portals.doors.filter(door=>door.plan.building===plan.building)};
      plan.shelter.guide=(from,to)=>{
        const level=currentFloor(room,from,.4);
        const floor=room.floors.get(level);
        if(!floor||Math.abs(to[1]-floor.y)>.48)return;
        return floor.guide(from,to);
      };
      this.lineSharedWalls(room);
      this.furnish(room,0,true,only===plan?layout:undefined);
      if (camp&&id===this.mission.state.refuge) {
        this.mission.choose(id,campEcef(room));
        registerBase(this.expedition,id,campEcef(room));
      }
      if(plan.roofAccess&&roofPad(plan)&&(handle.extras??0)+roofEquipment.length<=BUILDING_LIMITS.extraInteriorPropsPerCell){
        handle.extras=(handle.extras??0)+roofEquipment.length;
        room.mounted=[];
      }
      room.wear=[];
      room.installations=new THREE.Group();
      room.group.add(room.installations);
      this.fixtures(room);
      const placed=this.mission.flashlights.get(id);
      if (placed && heights.some(y=>Math.abs(placed.position[1]-y)<.14)&&insideBuildingLevel(...placed.position,plan.building) &&
          itemFits(plan.shelter,{kind:'flashlight',yaw:placed.yaw},placed.position))
        this.mountFlashlight(room,placed.position,placed.yaw);
      handle.rooms.push(room);
      this.rooms.set(id,room);
      portals.cell.root.add(group);
    }
    this.handles.add(handle);
    this.collide(handle);
    detail.shelter=handle;
  }

  lineSharedWalls(room){
    // Adjacent lots can share exactly the same plane. Recess each room's
    // plaster to its own side instead of rendering both exterior finishes
    // at equal depth. Only windowless, surveyed party segments are eligible.
    const {plan}=room;
    const {outer,partyWallEdges=[],partyWallHeights=[]}=plan.building;
    if(!partyWallEdges.length)return;
    const heights=new Map(partyWallHeights);
    const offsets=[],uv=[],colors=[];
    let notice;
    let seed=0;
    for(const c of room.id)seed=Math.imul(seed^c.charCodeAt(0),16777619)>>>0;
    const quad=(a,b,c,d,side,width,height,tone)=>{
      const order=side>0?[0,1,2,0,2,3]:[0,3,2,0,2,1];
      for(const index of order){
        offsets.push(...[a,b,c,d][index]);
        uv.push(index===1||index===2?width/1.82:0,index>1?height/1.82:0);
        const light=tone*(index>1?1:.86);
        colors.push(light,light,light);
      }
    };
    for(const i of partyWallEdges){
      const [x,,z]=outer[i], [u,,v]=outer[(i+1)%outer.length];
      const length=Math.hypot(u-x,v-z);
      if(length<.12)continue;
      const dx=(u-x)/length,dz=(v-z)/length;
      const y=plan.floor;
      const top=Math.min(plan.interiorTop,plan.building.baseY+(heights.get(i)??plan.building.height),
        plan.building.baseY+(plan.building.storeyStep?.height??Infinity));
      if(top-y<.22)continue;
      const side=insideBuildingLevel((x+u)/2-dz*.045,y,(z+v)/2+dx*.045,plan.building)?1:-1;
      const line=(t,h)=>[x+t*dx-side*dz*.028,h,z+t*dz+side*dx*.028];
      if(![.1,.5,.9].every(t=>insideBuildingLevel(...line(t*length,y),plan.building)))continue;
      const levels=room.heights.filter(h=>h>=y&&h<top-.12);
      for(const [index,bottom] of levels.entries()){
        const end=levels[index+1]??top;
        for(const [low,high,tint] of [[bottom,bottom+.102,.24],[bottom+.102,end,.98]]){
          quad(line(.008,low),line(length-.008,low),line(length-.008,high),line(.008,high),
            side,length,high-low,tint);
        }
      }
      if(!room.shelf&&length>2.6&&Math.min(top,plan.ceiling)-y>2.55){
        room.shelf={position:line(length*.5,y+2.28),yaw:Math.atan2(-side*dz,side*dx)};
      }
      if(length>2.6&&top-y>2.2&&!notice){
        const position=line(length*(.34+.3*((seed>>>8)%97)/97),y+1.52);
        position[0]-=side*dz*.012;
        position[2]+=side*dx*.012;
        notice={position,yaw:Math.atan2(-side*dz,side*dx)};
      }
    }
    if(!offsets.length)return;
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(offsets,3));
    geometry.computeVertexNormals();
    geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    this.plaster??=plasterFinish();
    if(notice&&typeof document!=='undefined'&&seed%5!==0){
      this.notices??=new Map();
      const choice=(seed>>>5)%4;
      if(!this.notices.has(choice))this.notices.set(choice,noticeMaterial(choice));
      this.noticePlane??=new THREE.PlaneGeometry(.375,.50);
      const poster=new THREE.Mesh(this.noticePlane,this.notices.get(choice));
      poster.position.fromArray(notice.position);
      poster.rotation.y=notice.yaw;
      poster.rotateZ((seed%11-5)*.021);
      room.group.add(poster);
    }
    room.lining=new THREE.Mesh(geometry,this.plaster);
    room.lining.receiveShadow=true;
    room.group.add(room.lining);
  }

  furnish(room,level,allowStudios=true,layout) {
    if(room.floors.has(level)||level<0||level>=room.heights.length)return false;
    const {plan,doors}=room;
    const start=performance.now();
    const capacity=BUILDING_LIMITS.extraInteriorPropsPerCell-(room.handle.extras??0);
    const blockers=room.items.filter(item=>item.mesh.visible&&this.mission.get(room.id,item.id)?.position);
    const prepared=layout?.capacity===capacity&&!blockers.length;
    const floor=prepared?layout.floor:planZones(plan,doors.map(d=>d.plan),level,level?[]:plan.shelter.items,allowStudios,{capacity,blockers,searched:slot=>this.mission.get(room.id,slot)?.searched});
    room.floors.set(level,floor);
    if(!floor)return false;
    if(floor.omit.size)for(const item of room.items){
      if(floor.omit.has(item.id)&&!this.mission.get(room.id,item.id)?.position)
        item.mesh.visible=false;
    }
    const prior=room.items.filter(item=>!PROP[item.kind].litter);
    // A partial pair of studios would leave an open apartment or a wall
    // around saved furniture. Never publish only half the plan.
    if(floor.paired&&((room.handle.extras??0)+floor.items.length>BUILDING_LIMITS.extraInteriorPropsPerCell||
      prior.some(other=>this.mission.get(room.id,other.id)?.position&&floor.items.some(item=>touches(item,other.position,radiusOf(other)))))){
      room.floors.delete(level);
      return this.furnish(room,level,false);
    }
    for(const item of floor.items){
      // Never mount uncollidable sets or borrow slots from unopened rooms.
      if((room.handle.extras??0)>=BUILDING_LIMITS.extraInteriorPropsPerCell)break;
      // A legacy save can predate the floor plan. Never bury a moved box.
      if(prior.some(other=>this.mission.get(room.id,other.id)?.position&&touches(item,other.position,radiusOf(other))))continue;
      const repeat=item.wing&&PROP[item.kind].fixed&&['partition','schoolDesk','schoolSeat','bed','desk','shelving','toilet','diningTable','basin'].includes(item.kind);
      const mesh=repeat?new THREE.Object3D():room.place(item.kind,item.position,item.yaw);
      if(repeat){
        mesh.position.fromArray(item.position);
        mesh.rotation.y=item.yaw;
        room.group.add(mesh);
      }
      if(cabinetHinges[item.kind]&&this.mission.get(room.id,item.slot)?.searched)
        mesh.geometry=this.geometry.get(item.kind+'Empty');
      if(item.size)mesh.scale.fromArray(item.size);
      mesh.castShadow=true;
      room.items.push({...item,id:item.slot,mesh});
      if(repeat)item.anchor=mesh;
      if(item.kind==='blackboard'&&typeof document!=='undefined'){
        this.lessons??=new Map();
        const variant=(Math.floor(item.slot/16)+level)%3;
        if(!this.lessons.has(variant))this.lessons.set(variant,chalkLesson(variant));
        const lesson=new THREE.Mesh(this.lessonPlane??=new THREE.PlaneGeometry(2.14,1.08),this.lessons.get(variant));
        lesson.position.set(0,1.34,.039);
        mesh.add(lesson);
      }
      room.handle.extras=(room.handle.extras??0)+1;
    }
    fitWingBatches(room,floor,this.material,this.geometry);
    for(const bay of floor.parking){
      if(floor.accessible&&!room.items.some(i=>i.mesh.visible&&!PROP[i.kind].litter&&
        Math.abs(i.position[1]-floor.y)<.2&&floor.blocksParking(i))){
        room.place('parkingBay',bay.position,bay.yaw);
      }
    }
    if(floor.passages.length){
      const portals=room.handle.portals;
      const plans=floor.passages.map((passage,index)=>({
        passage,building:plan.building,id:room.id+'/'+passage.id,
        dx:passage.dx,dz:passage.dz,hinge:passage.hinge,width:passage.width,floor:floor.y,
        sliding:true,leafDepth:.045,leafBottom:floor.y+.008,leafTop:floor.y+2.10,
        color:new THREE.Color(index?0x608777:0xb78a60),
      }));
      floor.detach=portals.layer?.mountPassages(portals,plan,plans);
      if(floor.detach)for(const {dx,dz,hinge,width,passage} of plans){
        const trim=room.place('pocketFrame',[hinge[0]+dx*width/2,floor.y+2.10,hinge[2]+dz*width/2],Math.atan2(-dz,dx));
        trim.scale.set(width,passage.height-2.10,.15);
        for(const x of [-.034,width+.034])
          room.place('jamb',[hinge[0]+dx*x,floor.y,hinge[2]+dz*x],trim.rotation.y);
        if(typeof document!=='undefined'){
          const canvas=document.createElement('canvas');
          canvas.width=256;canvas.height=96;
          const ctx=canvas.getContext('2d');
          ctx.fillStyle='#242926';ctx.fillRect(0,0,256,96);
          ctx.strokeStyle='#e2c487';ctx.lineWidth=3;ctx.strokeRect(6,6,244,84);
          ctx.font='bold 59px sans-serif';ctx.textAlign='center';ctx.fillStyle='#f6ead1';
          if(!floor.paired)ctx.font='bold 34px sans-serif';
          ctx.fillText(floor.paired?passage.label.split(' ')[1]:passage.label,128,floor.paired?69:60,224);
          const map=new THREE.CanvasTexture(canvas);
          map.colorSpace=THREE.SRGBColorSpace;
          const plate=new THREE.Mesh(this.plate??=new THREE.PlaneGeometry(.31,.116),new THREE.MeshStandardMaterial({map}));
          if(!floor.paired)plate.scale.set(1.7,1.7,1);
          plate.position.copy(trim.position);
          plate.translateY(1.48-2.10);
          plate.rotation.y=trim.rotation.y+Math.PI;
          plate.translateX(-width*.5-(floor.paired?.24:.42)).translateZ(.066);
          (room.plates??=[]).push(plate);
          room.group.add(plate);
        }
      }
    }
    room.shadows.removeFromParent();
    room.shadows.dispose();
    room.shadows=this.props.contactShadows(room.items);
    room.group.add(room.shadows);
    floor.ms=performance.now()-start+(prepared?layout.ms:0);
    return floor.items.length>0;
  }

  collide(handle) {
    handle.physics.setInteriorProps(handle.cell.packet,propIndex(handle.rooms));
    for(const room of handle.rooms)for(const floor of room.floors.values())floor?.refresh(room.items);
  }

  fixtures(room){
    const base=baseFor(this.expedition,room.id);
    if(!base||!room.camp)return;
    const g=base.gear;
    const key=[...base.curtains,base.braces,g.shutters,g.wear,...Object.entries(g.damage??{}),g.alarm,g.lamp,g.cot,g.solar,g.garden,g.rain,g.locker,g.charge>0,...room.doors.map(d=>d.broken)].join('/');
    if(room.gearKey===key)return;
    room.gearKey=key;
    const group=room.installations;
    group.clear();
    room.wear.length=0;
    const add=(kind,pos,yaw)=>{
      const mesh=new THREE.Mesh(this.geometry.get(kind),this.material);
      mesh.position.fromArray(pos);
      mesh.rotation.y=yaw;
      mesh.receiveShadow=true;
      group.add(mesh);
      return mesh;
    };
    if(g.locker){
      // High rail on an unbroken wall or interior partition, clear of the capsule.
      const shelf=room.shelf;
      if(shelf)add('storage',shelf.position,shelf.yaw);
      else{
        const wall=room.items.find(i=>i.kind==='partition'&&i.mesh.visible&&!i.level&&i.size[1]>2.52&&i.size[0]>1.45);
        if(wall){
          const mount=add('storage',wall.position,wall.yaw);
          mount.translateZ(.06).translateY(2.26);
        }
      }
    }
    const pad=(g.rain||g.garden||g.solar)&&roofPad(room.plan);
    const oldMounts=room.mounted?.map(i=>i.kind).join('/');
    if(room.mounted)room.mounted.length=0;
    if(pad&&(!room.plan.roofAccess||room.mounted)){
      const yaw=room.plan.shelter.azimuth;
      for(const {gear,kind,x,z,size} of roofEquipment){
        if(!g[gear])continue;
        const mesh=add(kind,pad,yaw).translateX(x).translateZ(z);
        room.mounted?.push({mesh,kind,position:mesh.position.toArray(),yaw,size});
      }
    }
    if(room.mounted&&oldMounts!==room.mounted.map(i=>i.kind).join('/')&&this.rooms.has(room.id))
      this.collide(room.handle);
    if(g.cot)add('bunk',room.plan.shelter.camp,room.plan.shelter.azimuth);
    for(const {plan,broken} of room.doors){
      const {hinge:[x,y,z],width,dx,dz}=plan;
      const at=(u,h,depth)=>[x+dx*u-dz*depth,y+h,z+dz*u+dx*depth];
      const yaw=Math.atan2(-dz,dx);
      if(g.alarm)add('chime',at(.14,2.1,.145),yaw);
      if(!broken&&base.braces){
        for(let i=0;i<Math.ceil(base.braces/3);i++){
          const bolt=add('bolt',at(width/2,.83+.4*i,.115),yaw);
          bolt.scale.x=(width+.13)/.86;
          bolt.rotation.z=i===1?-.115:.04;
          room.wear.push({bolt,plan});
        }
      }
      if(broken)for(const s of [-1,1]){
        const chip=add('repair',at(width/2+s*.21,.055,s*.34),yaw+s*.8);
        chip.scale.set(.64,.38,.76);
      }
    }
    for(const pane of room.plan.panes??[]){
      if(!pane.width)continue;
      if(base.curtains.includes(pane.id)){
        const drape=add('curtain',pane.point,pane.yaw);
        drape.translateZ(.27);
        drape.scale.set(pane.width+.065,pane.height+.08,1);
      }
      const boards=remainingBoards(g,pane.id);
      for(let i=0;i<boards;i++){
        const s=i?1:-1;
        const p=pane.point.slice();
        p[1]+=s*Math.min(.213,pane.height*.155);
        const board=add('bolt',p,pane.yaw);
        board.translateZ(.115);
        board.scale.x=(pane.width+.064)/.86;
        board.scale.y=.74;
        board.rotation.z=s*.064;
      }
    }
    room.lamp=undefined;
    if(g.lamp){
      const point=room.plan.shelter.camp.slice();
      point[1]=room.plan.ceiling-.086;
      const lamp=add('nightlight',point,room.plan.shelter.azimuth);
      if(g.charge>0)room.lamp=lamp;
    }
  }

  // A single temporary articulating part, shared geometry. Never move
  // the collision mesh, and never write an intermediate pose to a save.
  inspect(item,actor){
    const {mesh,kind}=item;
    const [w,h,d]=PROP[kind].size;
    const lid=['box','crate','bag'].includes(kind);
    const swing=cabinetHinges[kind];
    const part=new THREE.Mesh(this.geometry.get(lid?'lid':swing?kind+'Leaf':'drawer'),this.material);
    const closed=mesh.geometry;
    if(lid){
      part.position.set(0,h,-d*.47);
      part.scale.set(w,.8,d*.94);
    }else if(swing){
      mesh.geometry=this.geometry.get(kind+'Open');
      part.position.set(-swing.hinge,0,swing.depth);
      part.scale.x=swing.width;
      part.castShadow=part.receiveShadow=true;
    }else{
      part.position.set(0,Math.min(.94,h*.65)-.075,d*.49);
      part.scale.set(Math.min(.67,w*.76),1,d*.62);
    }
    // Keep an opening panel away from the first-person camera. Work in
    // furniture space so the limit also follows a rotated cell or object.
    const eye=mesh.worldToLocal(this.view.camera.getWorldPosition(new THREE.Vector3()));
    const clearance=eye.z>0&&Math.abs(eye.x)<w*.5+.17?Math.max(0,eye.z-d*.5-.19):Infinity;
    const angle=swing?Math.asin(Math.min(Math.sin(.95),clearance/swing.width)):0;
    mesh.add(part);
    actor?.reachDoor((point,normal)=>{
      if(!part.parent||!mesh.visible)return false;
      part.updateWorldMatrix(true,false);
      if(swing)point.set(...swing.grip);
      else point.set(0,lid?0:.09,lid?.96:.04);
      point.applyMatrix4(part.matrixWorld);
      normal.set(0,0,1).transformDirection(part.matrixWorld);
      return true;
    });
    return {
      move(t){
        const open=THREE.MathUtils.smoothstep(t,.12,.48)*(1-THREE.MathUtils.smoothstep(t,.62,1));
        if(lid)part.rotation.x=-open*1.05;
        else if(swing)part.rotation.y=-open*angle;
        else part.position.z=d*.49+open*Math.min(clearance,d*.34);
      },
      close(){
        if(!part.parent)return;
        part.removeFromParent();
        if(swing)mesh.geometry=closed;
      },
    };
  }

  refreshAppearance() {
    for (const room of this.rooms.values()) this.applyAppearance(room);
  }

  applyAppearance({items,camp,detailed}) {
    for (const {kind,mesh,restored} of camp?[...items,{kind:'camp',mesh:camp}]:items) {
      if(!mesh.isMesh)continue;
      const shape=restored?'restoredChair':kind;
      const model=detailed?(this.props.model?.(shape)??this.props.models.get(shape)):null;
      // Cabinet variants own their active pose, including when a late
      // texture upload changes the appearance of other objects in the room.
      if(cabinetHinges[kind])continue;
      mesh.geometry=model?.geometry??this.geometry.get(shape);
      mesh.material=model?.material??this.material;
    }
  }

  release(handle) {
    if (!this.handles.delete(handle)) return;
    handle.physics.setInteriorProps(handle.cell.packet,null);
    for (const room of handle.rooms) {
      if(this.register&&room.register===this.register){
        this.register.removeFromParent();
        this.register=undefined;
      }
      for(const floor of room.floors.values())floor?.detach?.();
      delete room.plan.shelter.guide;
      for(const batch of room.batches??[])batch.dispose();
      for(const plate of room.plates??[]){plate.material.map.dispose();plate.material.dispose();}
      room.lining?.geometry.dispose();
      room.group.removeFromParent();
      room.shadows.dispose();
      this.rooms.delete(room.id);
    }
  }

  dispose() {
    this.disposed=true;
    for (const handle of this.handles) this.release(handle);
    this.flashlight.dispose();
    for (const geometry of this.geometry.values()) geometry.dispose();
    this.material.dispose();
    this.plaster?.map.dispose();
    this.plaster?.dispose();
    this.noticePlane?.dispose();
    this.plate?.dispose();
    this.lessonPlane?.dispose();
    for(const material of this.lessons?.values()??[]){
      material.map.dispose();
      material.dispose();
    }
    for(const material of this.notices?.values()??[]){
      material.map.dispose();
      material.dispose();
    }
    this.previewMaterial.dispose();
    this.preview.removeFromParent();
  }

  roomAt(ecef, visibleOnly=true) {
    for (const handle of this.handles) {
      if (visibleOnly && !handle.cell.root.visible) continue;
      const point=ecefToThreeLocal(ecef,handle.cell.packet.anchor);
      for (const room of handle.rooms) if (roomLevel(room,...point)) return {room,point};
    }
    return null;
  }

  mountFlashlight(room,position,yaw) {
    const mesh=this.flashlight.instance(position,yaw);
    room.group.add(mesh);
    room.flashlight={kind:'flashlight',position,yaw,mesh};
    this.flashlight.invalidate();
  }

  repairChair(room,item) {
    if(this.rooms.get(room.id)!==room||!room.items.includes(item)||item.kind!=='chair'||
        item.restored||!item.mesh.visible||this.mission.state.carried||
        !this.mission.updateItem(room.id,item.id,{restored:true}))return false;
    Object.assign(item,uprightChair);
    this.applyAppearance({items:[item],detailed:room.detailed});
    this.props.updateContacts(room.shadows,room.items);
    this.collide(room.handle);
    this.flashlight.invalidate();
    this.nextPrompt=0;
    return true;
  }

  modify(action,pose) {
    const carried=this.mission.state.carried;
    if(!carried)return;
    const home=this.rooms.get(carried.room);
    const item=home?.items.find(i=>i.id===carried.item);
    if(!item||PROP[item.kind].fixed||this.roomAt(pose.footEcef)?.room!==home)return;
    if(action==='rotateProp'){
      const value=(this.turn??item.yaw)+Math.PI/2;
      this.turn=Math.atan2(Math.sin(value),Math.cos(value));
      this.nextPrompt=0;
      return {message:'Rotation de 90°.'};
    }
    const loot=item.kind==='bag'||item.kind==='box'?'cloth':'wood';
    if(action!=='salvageProp'||(this.getInventory()?.items[loot]??0)>=999)return;
    if(!this.mission.updateItem(home.id,item.id,{removed:true}))return;
    delete this.mission.state.carried;
    this.turn=undefined;
    this.preview.visible=false;
    return {loot,message:FINDS[loot]+' récupéré.'};
  }

  dropLocation(room, point, direction, physics, frame, item) {
    this.placementError='Vise une surface libre.';
    const measured=Math.hypot(direction[0],direction[2]);
    if (measured<.1) return null;
    const reach=direction[1]<-.21 ? THREE.MathUtils.clamp(1.4*measured/-direction[1],.82,1.9) : 1.38;
    const cell=room.handle.cell.packet.anchor;
    const level=currentFloor(room,point);
    const floor=room.floors.get(level);
    if(level<0||level>0&&!floor?.accessible)return null;
    const pos=[point[0]+direction[0]*reach/measured,room.heights[level],point[2]+direction[2]*reach/measured];
    const radius=radiusOf(item);
    this.candidate=pos;
    if(level===0&&item.kind!=='flashlight'&&room.camp&&distance(room.plan.shelter.camp,pos)<.86+radius*.35){
      this.placementError='Laisse le tapis dégagé.';
      return null;
    }
    this.placementError='Libère les portes, les murs et les marches.';
    if (!itemFits(room.plan.shelter,item,pos)||distance(point,pos)<radius+.35)return null;
    if(floor?.blocksParking({...item,position:pos})){
      this.placementError='Laisse libre la place de stationnement.';
      return null;
    }
    if(level>0&&!floor.allows({...item,position:pos}))return null;
    this.placementError='Un autre objet occupe cette place.';
    if (
        (room.flashlight && touches(room.flashlight,pos,radius)) ||
        room.items.some(other=>other!==item && other.mesh.visible && !PROP[other.kind].litter &&
          touches(other,pos,radius))) return null;
    this.placementError='Garde un passage vers les accès et les meubles.';
    if(floor?.accessible&&item.kind!=='flashlight'){
      const possible=floor.refresh([...room.items,{...item,position:pos,mesh:undefined}]);
      floor.refresh(room.items);
      if(!possible)return null;
    }
    const goal=ecefToThreeLocal(threeLocalToEcef([pos[0],pos[1]+.24,pos[2]],cell),frame);
    const from=ecefToThreeLocal(threeLocalToEcef([point[0],point[1]+.24,point[2]],cell),frame);
    const delta=goal.map((value,i)=>value-from[i]);
    const test=physics.move({foot:from,up:UP,height:.10,radius:.05},delta);
    if (test.limited || Math.hypot(...test.position.map((value,i)=>value-goal[i]))>.06) return null;
    return pos;
  }

  showRegister(){
    const site=awaitingRegister(this.expedition);
    const room=site&&this.rooms.get(site.room);
    if(this.register?.parent){
      if(room&&room.register===this.register&&this.register.parent.parent===room.group)return;
      this.register.removeFromParent();
      this.register=undefined;
    }
    if(!room)return;
    const item=room.items.find(i=>i.id===site.item&&i.kind===site.kind&&i.mesh.visible&&!i.level);
    if(!item)return;
    const book=new THREE.Mesh(this.geometry.get('register'),this.material);
    book.name='evacuation-ledger';
    book.position.set(item.kind==='schoolDesk'?.21:-.387,item.kind==='counter'?.99:.76,0);
    book.rotation.y=-.12;
    item.mesh.add(book);
    this.register=room.register=book;
  }

  suggest(pose, frame, physics, current=this.roomAt(pose.footEcef)) {
    const carried=this.mission.state.carried;
    const level=current?currentFloor(current.room,current.point):-1;
    if (level<0) {
      return carried ? {kind:'return',label:'Reposer l’objet à sa place'} : null;
    }
    const {room,point}=current;
    const anchor=room.handle.cell.packet.anchor;
    const direction=transformDirection(this.view.camera.getWorldDirection(this.direction).toArray(),frameTransform(frame,anchor));
    if (carried) {
      const item=room.id===carried.room && room.items.find(entry=>entry.id===carried.item);
      if (!item) return {kind:'return',label:'Reposer l’objet à sa place'};
      this.candidate=undefined;
      const preview={...item,yaw:this.turn??item.yaw};
      const position=this.dropLocation(room,point,direction,physics,frame,preview);
      return {kind:'place',label:position ? `Poser ${PROP[item.kind].label}` : this.placementError,room,item,position,
        trial:this.candidate,yaw:preview.yaw};
    }
    const floor=room.floors.get(level);
    const camera=ecefToThreeLocal(threeLocalToEcef(this.view.camera.position.toArray(),frame),anchor);
    this.ray.origin.fromArray(camera);
    this.ray.direction.fromArray(direction).normalize();
    let best=null, nearest=Infinity;
    const items=room.flashlight ? [...room.items,room.flashlight] : room.items;
    for (const item of items) {
      if(Math.abs(item.position[1]-room.heights[level])>.2)continue;
      if(PROP[item.kind].fixed&&!PROP[item.kind].search)continue;
      this.point.fromArray(item.position);
      this.point.y+=(item.size??PROP[item.kind].size)[1]*.55;
      const meters=this.ray.origin.distanceTo(this.point);
      if (!item.mesh.visible || meters>REACH || meters>=nearest || this.ray.distanceSqToPoint(this.point)>(.14+radiusOf(item))**2) continue;
      if(floor&&!floor.clear(point,item.position))continue;
      if(room.doors?.some(door=>leafBlocksReach(door,camera,this.point)))continue;
      if(items.some(other=>other!==item&&other.mesh.visible&&blocksSearch(other,camera,this.point)))continue;
      nearest=meters;
      best=item;
    }
    const nearCamp = level===0&&room.camp&&distance(point,room.plan.shelter.camp)<1.9&&
      (!floor||floor.clear(point,room.plan.shelter.camp));
    if ((!best || PROP[best.kind].litter) && nearCamp &&
        this.mission.state.refuge!==room.id && !clearCamp(room)) {
      return {kind:'choose',label:baseFor(this.expedition,room.id)?'Définir comme refuge principal':'Établir le refuge',room};
    }
    const inventory=this.getInventory?.();
    const meal = nearCamp && (!best || (PROP[best.kind].litter && inventory?.items.water && inventory.items.cannedFood)) &&
      this.mission.canPrepareNight(room.id, isSecured(room) && !this.invaded && !clearCamp(room));
    if (best && !meal) {
      if (best.kind==='flashlight') return {room,kind:'take-flashlight',label:'Reprendre la lampe torche'};
      const {search,label,litter}=PROP[best.kind];
      if (litter) return {room,item:best,kind:'clean',label:`Ramasser ${label}`};
      if(this.register&&this.register.parent===best.mesh&&awaitingRegister(this.expedition))
        return {room,item:best,kind:'search',register:true,label:'Récupérer le registre bleu'};
      const searched=this.mission.get(room.id,best.id)?.searched;
      if(PROP[best.kind].fixed&&searched)return {room,item:best,kind:'empty',label:'Déjà fouillé · vide'};
      if(best.kind==='chair'&&!best.restored)return {room,item:best,kind:'carry',label:'Prendre la chaise · Réparable dans le sac'};
      const caption = best.medicine ? 'la trousse de secours' : label;
      return {room,item:best,kind:search&&!searched?'search':'carry',label:`${search&&!searched?'Fouiller':'Prendre'} ${caption}`};
    }
    if (!this.mission.flashlights.has(room.id) && inventory?.equipped==='flashlight' && inventory.items.flashlight>0) {
      const item={kind:'flashlight',yaw:Math.atan2(-direction[2],direction[0])};
      const position=this.dropLocation(room,point,direction,physics,frame,item);
      if (position) return {kind:'place-flashlight',label:'Poser la lampe torche',room,item,position};
    }
    if (meal) {
      return {kind:'prepare-night',label:'Préparer la nuit · 1 eau + 1 conserve',room};
    }
    return null;
  }

  interact(pose, frame, physics, afterDoor=false) {
    const action=this.suggest(pose,frame,physics);
    if (!action || (!afterDoor && afterDoorActions.has(action.kind))) return null;
    const {room,item,position}=action;
    switch(action.kind) {
      case 'empty':return {message:'Ce rangement est vide.'};
      case 'search': {
        if(action.register){
          if(!collectRegister(this.expedition,room.id,item.id,item.kind))return null;
          this.showRegister();
          return {message:'Registre récupéré · Rapporte-le au refuge.',noise:pose.footEcef};
        }
        const supply=item.supply??salvage(this.mission.state.seed,room.id,item.id,item.kind,room.plan.shelter.program,
          this.expedition.day,this.mission.changes.size);
        const result=this.mission.search(room.id,item.id,item.kind,item.medicine,supply);
        if (!result) return {message:'Fouille indisponible.'};
        if(cabinetHinges[item.kind])item.mesh.geometry=this.geometry.get(item.kind+'Empty');
        if(!item.level&&!room.camp)rememberDesk(this.expedition,{room:room.id,item:item.id,kind:item.kind,
          venue:room.plan.shelter.program,at:threeLocalToEcef(item.position,room.handle.cell.packet.anchor)});
        const noise = this.time.phase === 'night' ? pose.footEcef : undefined;
        return {loot:result.item,noise,message:result.item ? `${FINDS[result.item]} dans le sac.` : 'Rien à récupérer.'};
      }
      case 'place-flashlight':
        if (!this.mission.placeFlashlight(room.id,position,item.yaw)) return {message:'Impossible de poser la lampe ici.'};
        this.mountFlashlight(room,position,item.yaw);
        return {spent:'flashlight',message:'Lampe posée et allumée.'};
      case 'take-flashlight':
        this.mission.flashlights.delete(room.id);
        room.flashlight.mesh.removeFromParent();
        room.flashlight=undefined;
        this.flashlight.invalidate();
        return {loot:'flashlight',message:'Lampe torche remise dans le sac.'};
      case 'carry':
        if (!this.mission.carry(room.id,item.id)) return {message:'Impossible de prendre cet objet.'};
        item.mesh.visible=false;
        this.props.updateContacts(room.shadows,room.items);
        this.collide(room.handle);
        this.flashlight.invalidate();
        return {noise:pose.footEcef,message:`Tu portes ${PROP[item.kind].label}. Vise un espace libre pour le poser.`};
      case 'clean':
        if (!this.mission.updateItem(room.id,item.id,{removed:true})) return {message:'Impossible de ramasser ces papiers.'};
        item.mesh.visible=false;
        return {message:'Papiers ramassés.'};
      case 'place':
        if (!position || !this.mission.place(position,action.yaw)) return {message:this.placementError};
        item.yaw=item.mesh.rotation.y=action.yaw;
        this.turn=undefined;
        this.returnItem(room,item,position);
        return {noise:pose.footEcef,message:'Objet posé.'};
      case 'return': {
        const {room:id,item:index}=this.mission.state.carried;
        const home=this.rooms.get(id), source=home?.items.find(entry=>entry.id===index);
        if (source && home.items.some(other=>other!==source && other.mesh.visible && !PROP[other.kind].litter &&
            touches(other,source.position,radiusOf(source)))) {
          return {message:'La place d’origine est occupée. Déplace l’objet dans la pièce.'};
        }
        delete this.mission.state.carried;
        this.turn=undefined;
        if (source) this.returnItem(home,source,source.position);
        return {message:'Objet reposé à sa place.'};
      }
      case 'choose':
        if(!registerBase(this.expedition,room.id,campEcef(room)))return {message:'Limite de 32 refuges atteinte.'};
        this.mission.choose(room.id,campEcef(room));
        return {message:'Refuge établi. Ferme les accès avant la nuit.'};
      case 'prepare-night':
        return this.mission.prepareNight(room.id,isSecured(room) && !this.invaded && !clearCamp(room),this.getInventory?.()?.items);
      default: return null;
    }
  }

  returnItem(room,item,position) {
    item.position=position;
    item.mesh.position.fromArray(position);
    item.mesh.visible=true;
    this.props.updateContacts(room.shadows,room.items);
    this.collide(room.handle);
    this.flashlight.invalidate();
  }

  update(dt, pose, frame, physics, occupants,walking=true) {
    const here=this.roomAt(pose.footEcef);
    const deck=here?.room.plan.roofAccess;
    const exposed=!!deck&&here.point[1]>=deck.height-.18;
    this.inside=!!here&&!exposed;
    this.opening=!!here&&here.room.doors.some(d=>d.broken||d.progress>.5);
    this.indoorSurface=exposed||here?.room.plan.cellarAccess&&here.point[1]<here.room.plan.floor-.22?'stone':here&&(['industrial','parking','hospital','school','pharmacy','market'].includes(
      here.room.plan.shelter.program)?'stone':'wood');
    const stairs=here?.room.plan.shelter.stairClearance;
    this.onStairs=Boolean(stairs&&blocksStairClearance(stairs,[here.point]));
    // Only the occupied building can protect this player. Keep the primary
    // checkpoint separate so another mat cannot complete the first mission.
    const room=here?.room;
    const base=room?.camp&&baseFor(this.expedition,room.id);
    const primary=!!room&&room.id===this.mission.state.refuge;
    this.threatProbe = (this.threatProbe??0)-dt;
    if(this.threatProbe<=0||this.checkedRefuge!==room){
      this.threatProbe=.20;
      this.checkedRefuge=room;
      this.invaded=!!room?.camp&&!!occupants?.().some(position=>{
        const [x,y,z]=ecefToThreeLocal(position,room.handle.cell.packet.anchor);
        return roomLevel(room,x,y,z);
      });
    }
    const secured=(primary||!!base)&&!exposed&&isSecured(room)&&!this.invaded;
    const safe=secured&&!clearCamp(room);
    const clock=this.mission.tick(dt,primary&&safe);
    let nearest, range=10;
    for (const room of this.rooms.values()) {
      if (!room.flashlight || !room.handle.cell.root.visible) continue;
      const player=ecefToThreeLocal(pose.footEcef,room.handle.cell.packet.anchor);
      const meters=distance(room.flashlight.position,player);
      if (meters<range) {nearest=room;range=meters;}
    }
    const doorMotion=nearest?.doors.map(door=>Math.round(door.progress*8)).join('/');
    const lit=here?.room.lamp&&(clock.phase!=='day'||this.blackout);
    this.flashlight.focus(lit?here.room.lamp:nearest?.flashlight.mesh,doorMotion,lit);
    this.nextPrompt=(this.nextPrompt??0)-dt;
    if (this.nextPrompt<=0) {
      this.nextPrompt=.12;
      for (const handle of this.handles) {
        const player=ecefToThreeLocal(pose.footEcef,handle.cell.packet.anchor);
        for (const room of handle.rooms) {
          const meters=distance(room.plan.hinge,player);
          room.group.visible=room===here?.room||meters<27;
          if(room.group.visible&&room.camp){
            this.fixtures(room);
            for(const {bolt,plan} of room.wear)bolt.visible=room.doors.find(d=>d.plan===plan).progress<.03;
          }
          const detailed=room===here?.room||meters<(room.detailed?16:12);
          if(detailed!==room.detailed){
            room.detailed=detailed;
            this.applyAppearance(room);
          }
        }
      }
      if(here){
        const {room,point}=here;
        // Stage the next storey before a climber reaches its landing.
        const level=room.plan.cellarAccess?1:room.heights.findLastIndex(y=>y<=point[1]+.3);
        for(const candidate of [level,level+1,level-1]){
          if(candidate<1||candidate>=room.heights.length||room.floors.has(candidate))continue;
          if(this.furnish(room,candidate))this.collide(room.handle);
          break;
        }
      }
      const {complete,refugeEcef}=this.mission.state;
      const dayChanged=advanceDay(this.expedition,clock.cycle+1,this.mission.state.refuge);
      const signal=complete&&!here&&clock.phase==='day'&&survey(this.expedition,clock.cycle+1,pose.footEcef,refugeEcef,walking);
      if(this.register||this.expedition.day===10)this.showRegister();
      const action=this.suggest(pose,frame,physics,here);
      const preview=action?.position??action?.trial;
      this.preview.visible=Boolean(preview);
      if (preview) {
        this.previewMaterial.color.setHex(action.position?0xb7ecac:0xf37869);
        const yaw=action.yaw??action.item.yaw;
        this.preview.geometry=action.item.kind==='flashlight' ? this.flashlight.body : action.item.mesh.geometry;
        this.preview.position.fromArray(ecefToThreeLocal(threeLocalToEcef(preview,action.room.handle.cell.packet.anchor),frame));
        const direction=transformDirection([Math.cos(yaw),0,-Math.sin(yaw)],
          frameTransform(action.room.handle.cell.packet.anchor,frame));
        this.preview.rotation.y=Math.atan2(-direction[2],direction[0]);
      }
      const supper=Boolean(base?.meals&&safe&&clock.phase==='night'&&
        this.expedition.rested!==clock.cycle+1);
      if(supper){base.meals--;this.expedition.rested=clock.cycle+1;}
      const atBase=here?.room.camp&&distance(here.point,here.room.plan.shelter.camp)<2.6&&currentFloor(here.room,here.point)===0;
      const roofLoot=exposed&&here.room.items.some(i=>i.kind==='toolbox'&&i.level===deck.level&&i.mesh.visible&&!this.mission.get(here.room.id,i.id)?.searched);
      const inCellar=!!here?.room.plan.cellarAccess&&here.point[1]<here.room.plan.floor-1.95;
      this.onUpdate?.({...clock,atBase,dayChanged,signal,supper,secondary:!!base&&!primary,exposed,roofLoot,inCellar,expedition:this.expedition,room:here?.room.camp?here.room.id:undefined,venue:here?.room.plan.shelter.program,remaining:here ? clearCamp(here.room) : null,
        refuge: this.mission.state.refuge, secured, invaded:this.invaded, sheltered: this.mission.state.sheltered,
        complete:this.mission.state.complete,carrying:Boolean(this.mission.state.carried),action:action?.label,
        actionAfterDoor:afterDoorActions.has(action?.kind)});
    }
    return clock;
  }

  tend(dt,weather,clock){
    this.blackout=weather.blackout;
    this.production=(this.production??0)+dt;
    if(this.production<.75)return;
    for(const base of this.expedition.bases)tend(base,weather,clock.phase==='day',this.production);
    this.production=0;
  }

  context(pose){
    const state=this.mission.state;
    const here=this.roomAt(pose.footEcef);
    const base=here?.room.camp&&distance(here.point,here.room.plan.shelter.camp)<2.6&&
      Math.abs(here.point[1]-here.room.plan.floor)<.3 ? baseFor(this.expedition,here.room.id) : undefined;
    const home=state.refugeEcef;
    const seat=!!base&&here.room.items.some(i=>i.restored&&i.mesh.visible&&
      Math.abs(here.point[1]-i.position[1])<.3&&distance(here.point,i.position)<2.1&&
      here.room.floors.get(0)?.clear(here.point,i.position)!==false);
    return {state:this.expedition,base,seat,paneCount:here?.room.plan.panes?.length??0,home:state.refuge,foot:pose.footEcef,origin:home,
      safe:!!(base&&this.checkedRefuge===here.room&&isSecured(here.room)&&!this.invaded&&!clearCamp(here.room)),
      zone:here&&here.room.floors.get(currentFloor(here.room,here.point))?.label(here.point),
      outside:!here||!!here.room.plan.roofAccess&&here.point[1]>=here.room.plan.roofAccess.height-.18,daytime:this.time.phase==='day',room:here?.room.id};
  }

  get time() { return shelterTime(this.mission.state.elapsed); }
  snapshot() { return this.mission.snapshot(); }
}
