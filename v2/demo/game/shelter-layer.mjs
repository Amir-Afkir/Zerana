import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { frameTransform, transformDirection } from '../../src/geo/floating-origin.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { doorKey, insideBuilding } from '../buildings/portal-plan.mjs';
import { PROP } from '../buildings/shelter-layout.mjs';
import { FINDS, ShelterMission, shelterTime } from './shelter-state.mjs';
import { RefugeFlashlight } from '../render/refuge-flashlight.mjs';

const UP=[0,1,0];
const REACH=2.65;
const CONTACT=.035;
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);
const radiusOf=item=>Math.hypot(PROP[item.kind].size[0],PROP[item.kind].size[2])*.5;

function itemFits(layout,item,position) {
  const [width,,depth]=PROP[item.kind].size;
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
    crate:[box(.64,.39,.48,0,.195,0,wood),box(.63,.044,.48,0,.411,0,0x92704c),
      ...[-.21,.21].map(x=>box(.067,.041,.49,x,.423,0,dark))],
    box:[box(.46,.29,.41,0,.145,0,cardboard),box(.48,.039,.41,0,.280,0,0xb99768),
      box(.061,.007,.416,-.045,.305,0,0x746848)],
    chair:[box(.42,.055,.41,0,.123,-.12,wood,-.20),box(.42,.055,.055,0,.21,.27,wood,-.20),
      ...[-.17,.17].flatMap(x=>[box(.052,.40,.051,x,.233,-.26,dark),box(.052,.065,.63,x,.175,.015,wood,-.22)])],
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
    for (const part of components) part.dispose();
    geometry.computeBoundingSphere();
    return [kind,geometry];
  }));
}

function propIndex(rooms) {
  const points=[], indices=[];
  for (const room of rooms) for (const item of room.items) {
    if (!item.mesh.visible || PROP[item.kind].litter) continue;
    const [w,h,d]=PROP[item.kind].size, [x,y,z]=item.position;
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
  return y>=plan.floor-.23 && y<plan.interiorTop && insideBuilding(x,z,plan.building);
}

function clearCamp(room) {
  return room.items.filter(item=>item.mesh.visible && !PROP[item.kind].litter && Math.abs(item.position[1]-room.plan.floor)<.14 &&
    distance(item.position,room.plan.shelter.camp)<.85+radiusOf(item)*.35).length;
}

export class ShelterLayer {
  constructor(view, initial, onUpdate, getInventory, props) {
    this.view=view;
    this.mission=new ShelterMission(initial);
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

  mount(detail,only) {
    const portals=detail.portals;
    if (!portals) return;
    const plans=only?[only]:portals.doors.map(door=>door.plan)
      .filter(plan=>detail.building?.interiors.has(plan.id));
    const rooms=plans.filter(plan=>plan.shelter&&!this.rooms.has(doorKey(plan.building)));
    if(!rooms.length)return;
    const handle=detail.shelter?.owner===this&&this.handles.has(detail.shelter)?detail.shelter :
      {cell:portals.cell,physics:portals.physics,rooms:[],owner:this};
    for (const plan of rooms) {
      const id=doorKey(plan.building), group=new THREE.Group();
      group.name='shelter-interior';
      const place=(kind,pos,yaw)=>{
        const model=this.props.models.get(kind);
        const mesh=new THREE.Mesh(model?.geometry??this.geometry.get(kind),model?.material??this.material);
        mesh.position.fromArray(pos);
        mesh.rotation.y=yaw;
        mesh.receiveShadow=true;
        group.add(mesh);
        return mesh;
      };
      const items=plan.shelter.items.map((item,itemId)=>{
        const changed=this.mission.get(id,itemId), saved=changed?.position;
        const position=saved && itemFits(plan.shelter,item,saved) && Math.abs(saved[1]-plan.floor)<.14 ? saved : item.position;
        const mesh=place(item.kind,position,item.yaw);
        mesh.castShadow=!PROP[item.kind].litter;
        const carried=this.mission.state.carried;
        mesh.visible=!changed?.removed && !(carried?.room===id && carried.item===itemId);
        return {...item,id:itemId,position,mesh};
      });
      const yaw=plan.shelter.azimuth;
      const camp=place('camp',plan.shelter.camp,yaw);
      const shadows=this.props.contactShadows(items);
      group.add(shadows);
      const room={id,handle,plan,group,items,camp,shadows,detailed:true,
        doors:portals.doors.filter(door=>door.plan.building===plan.building)};
      const placed=this.mission.flashlights.get(id);
      if (placed && Math.abs(placed.position[1]-plan.floor)<.14 &&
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

  collide(handle) { handle.physics.setInteriorProps(handle.cell.packet,propIndex(handle.rooms)); }

  refreshAppearance() {
    for (const room of this.rooms.values()) this.applyAppearance(room);
  }

  applyAppearance({items,camp,detailed}) {
    for (const {kind,mesh} of [...items,{kind:'camp',mesh:camp}]) {
      const model=detailed?this.props.models.get(kind):null;
      mesh.geometry=model?.geometry??this.geometry.get(kind);
      mesh.material=model?.material??this.material;
    }
  }

  release(handle) {
    if (!this.handles.delete(handle)) return;
    handle.physics.setInteriorProps(handle.cell.packet,null);
    for (const room of handle.rooms) {
      room.group.removeFromParent();
      room.shadows.dispose();
      this.rooms.delete(room.id);
    }
  }

  dispose() {
    for (const handle of this.handles) this.release(handle);
    this.flashlight.dispose();
    for (const geometry of this.geometry.values()) geometry.dispose();
    this.material.dispose();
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

  dropLocation(room, point, direction, physics, frame, item) {
    const measured=Math.hypot(direction[0],direction[2]);
    if (measured<.1) return null;
    const reach=direction[1]<-.21 ? THREE.MathUtils.clamp(1.4*measured/-direction[1],.82,1.9) : 1.38;
    const cell=room.handle.cell.packet.anchor;
    const pos=[point[0]+direction[0]*reach/measured,room.plan.floor,point[2]+direction[2]*reach/measured];
    const radius=radiusOf(item);
    if (!itemFits(room.plan.shelter,item,pos) || distance(point,pos)<radius+.35 ||
        (room.flashlight && distance(room.flashlight.position,pos)<radius+radiusOf(room.flashlight)+CONTACT) ||
        room.items.some(other=>other!==item && other.mesh.visible && !PROP[other.kind].litter &&
          distance(other.position,pos)<radius+radiusOf(other)+CONTACT)) return null;
    const goal=ecefToThreeLocal(threeLocalToEcef([pos[0],pos[1]+.24,pos[2]],cell),frame);
    const from=ecefToThreeLocal(threeLocalToEcef([point[0],point[1]+.24,point[2]],cell),frame);
    const delta=goal.map((value,i)=>value-from[i]);
    const test=physics.move({foot:from,up:UP,height:.10,radius:.05},delta);
    if (test.limited || Math.hypot(...test.position.map((value,i)=>value-goal[i]))>.06) return null;
    return pos;
  }

  suggest(pose, frame, physics, current=this.roomAt(pose.footEcef)) {
    const carried=this.mission.state.carried;
    if (!current || Math.abs(current.point[1]-current.room.plan.floor)>.27) {
      return carried ? {kind:'return',label:'Reposer l’objet à sa place'} : null;
    }
    const {room,point}=current;
    const anchor=room.handle.cell.packet.anchor;
    const direction=transformDirection(this.view.camera.getWorldDirection(this.direction).toArray(),frameTransform(frame,anchor));
    if (carried) {
      const item=room.id===carried.room && room.items[carried.item];
      if (!item) return {kind:'return',label:'Reposer l’objet à sa place'};
      const position=this.dropLocation(room,point,direction,physics,frame,item);
      return {kind:'place',label:position ? `Poser ${PROP[item.kind].label}` : 'Chercher un endroit libre',room,item,position};
    }
    const camera=ecefToThreeLocal(threeLocalToEcef(this.view.camera.position.toArray(),frame),anchor);
    this.ray.origin.fromArray(camera);
    this.ray.direction.fromArray(direction).normalize();
    let best=null, nearest=Infinity;
    const items=room.flashlight ? [...room.items,room.flashlight] : room.items;
    for (const item of items) {
      this.point.fromArray(item.position);
      this.point.y+=PROP[item.kind].size[1]*.55;
      const meters=this.ray.origin.distanceTo(this.point);
      if (!item.mesh.visible || meters>REACH || meters>=nearest || this.ray.distanceSqToPoint(this.point)>(.14+radiusOf(item))**2) continue;
      nearest=meters;
      best=item;
    }
    if ((!best || PROP[best.kind].litter) && distance(point,room.plan.shelter.camp)<1.9 &&
        this.mission.state.refuge!==room.id && !clearCamp(room)) {
      return {kind:'choose',label:'Établir le refuge',room};
    }
    if (best) {
      if (best.kind==='flashlight') return {room,kind:'take-flashlight',label:'Reprendre la lampe torche'};
      const {search,label,litter}=PROP[best.kind];
      if (litter) return {room,item:best,kind:'clean',label:`Ramasser ${label}`};
      const searched=this.mission.get(room.id,best.id)?.searched;
      return {room,item:best,kind:search&&!searched?'search':'carry',label:`${search&&!searched?'Fouiller':'Prendre'} ${label}`};
    }
    const inventory=this.getInventory?.();
    if (!this.mission.flashlights.has(room.id) && inventory?.equipped==='flashlight' && inventory.items.flashlight>0) {
      const item={kind:'flashlight',yaw:Math.atan2(-direction[2],direction[0])};
      const position=this.dropLocation(room,point,direction,physics,frame,item);
      if (position) return {kind:'place-flashlight',label:'Poser la lampe torche',room,item,position};
    }
    return null;
  }

  interact(pose, frame, physics, afterDoor=false) {
    const action=this.suggest(pose,frame,physics);
    if (!action || (!afterDoor && ['return','place-flashlight'].includes(action.kind))) return null;
    const {room,item,position}=action;
    switch(action.kind) {
      case 'search': {
        const result=this.mission.search(room.id,item.id);
        if (!result) return {message:'Fouille indisponible.'};
        return {loot:result.item,message:result.item ? `${FINDS[result.item]} dans le sac.` : 'Rien à récupérer.'};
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
        if (!position || !this.mission.place(position)) return {message:'Vise un espace libre dans la pièce.'};
        this.returnItem(room,item,position);
        return {noise:pose.footEcef,message:'Objet posé.'};
      case 'return': {
        const {room:id,item:index}=this.mission.state.carried;
        const home=this.rooms.get(id), source=home?.items[index];
        if (source && home.items.some(other=>other!==source && other.mesh.visible && !PROP[other.kind].litter &&
            distance(other.position,source.position)<radiusOf(other)+radiusOf(source))) {
          return {message:'La place d’origine est occupée. Déplace l’objet dans la pièce.'};
        }
        delete this.mission.state.carried;
        if (source) this.returnItem(home,source,source.position);
        return {message:'Objet reposé à sa place.'};
      }
      case 'choose':
        this.mission.choose(room.id);
        return {message:'Refuge établi. Ferme les accès avant la nuit.'};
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

  update(dt, pose, frame, physics) {
    const here=this.roomAt(pose.footEcef);
    this.inside=Boolean(here);
    const refuge=this.rooms.get(this.mission.state.refuge);
    const cleared=refuge ? !clearCamp(refuge) : false;
    const secured=Boolean(refuge?.doors.every(door=>!door.target&&door.progress<.10));
    const clock=this.mission.tick(dt,Boolean(here?.room===refuge && cleared && secured));
    let nearest, range=10;
    for (const room of this.rooms.values()) {
      if (!room.flashlight || !room.handle.cell.root.visible) continue;
      const player=ecefToThreeLocal(pose.footEcef,room.handle.cell.packet.anchor);
      const meters=distance(room.flashlight.position,player);
      if (meters<range) {nearest=room;range=meters;}
    }
    const doorMotion=nearest?.doors.map(door=>Math.round(door.progress*8)).join('/');
    this.flashlight.focus(nearest?.flashlight.mesh,doorMotion);
    this.nextPrompt=(this.nextPrompt??0)-dt;
    if (this.nextPrompt<=0) {
      this.nextPrompt=.12;
      for (const handle of this.handles) {
        const player=ecefToThreeLocal(pose.footEcef,handle.cell.packet.anchor);
        for (const room of handle.rooms) {
          const meters=distance(room.plan.hinge,player);
          room.group.visible=meters<27;
          const detailed=room===here?.room||meters<(room.detailed?16:12);
          if(detailed!==room.detailed){
            room.detailed=detailed;
            this.applyAppearance(room);
          }
        }
      }
      const action=this.suggest(pose,frame,physics,here);
      this.preview.visible=Boolean(action?.position);
      if (action?.position) {
        this.preview.geometry=action.item.kind==='flashlight' ? this.flashlight.body : action.item.mesh.geometry;
        this.preview.position.fromArray(ecefToThreeLocal(threeLocalToEcef(action.position,action.room.handle.cell.packet.anchor),frame));
        const direction=transformDirection([Math.cos(action.item.yaw),0,-Math.sin(action.item.yaw)],
          frameTransform(action.room.handle.cell.packet.anchor,frame));
        this.preview.rotation.y=Math.atan2(-direction[2],direction[0]);
      }
      this.onUpdate?.({...clock,room:here?.room.id,remaining:here ? clearCamp(here.room) : null,
        refuge: this.mission.state.refuge, secured, sheltered: this.mission.state.sheltered,
        complete:this.mission.state.complete,carrying:Boolean(this.mission.state.carried),action:action?.label,
        actionAfterDoor:action?.kind==='return'||action?.kind==='place-flashlight'});
    }
    return clock;
  }

  nightEntry(pose, frame) {
    const room=this.rooms.get(this.mission.state.refuge) ?? this.roomAt(pose.footEcef)?.room;
    if (!room) return undefined;
    if (distance(room.plan.hinge,ecefToThreeLocal(pose.footEcef,room.handle.cell.packet.anchor))>31) return undefined;
    const {hinge,dx,dz,width}=room.plan;
    const at=(along,away)=>threeLocalToEcef([hinge[0]+dx*along+dz*away,hinge[1],hinge[2]+dz*along-dx*away],room.handle.cell.packet.anchor);
    return { position:ecefToThreeLocal(at(width/2-3,3),frame), target:at(width/2+3,1.8) };
  }

  get time() { return shelterTime(this.mission.state.elapsed); }
  snapshot() { return this.mission.snapshot(); }
}
