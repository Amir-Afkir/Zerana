import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { frameTransform, transformDirection, transformPoint } from '../../src/geo/floating-origin.ts';
import { COLLISION } from '../../src/physics/terrain-physics.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { MAX_BROKEN_PANES, savedPanes, doorKey, insideRoom, MAX_DOOR_IMPACTS, MAX_SAVED_DOORS, normalizeDoorDamage, REINFORCEMENT_IMPACTS } from './portal-plan.mjs';
import { persistentKey } from './persistent-key.mjs';
import { DoorVisuals, doorKnobPose } from '../render/door-visuals.mjs';

const REACH = 2.45;
const APPROACH_REACH = 4.20;
const WINDOW_REACH = 1.65;
const WINDOW_APPROACH = 4.80;
const ROTATION = Math.PI * .52;
const DURATION = .42;
const CLEARANCE = .38;
const IMPACT_SECONDS = .30;
const COLLAPSE_SECONDS = .52;

const durability = (plan, reinforced) => (plan.loading ? MAX_DOOR_IMPACTS : plan.glass ? 4 : 6) +
  (reinforced ? REINFORCEMENT_IMPACTS : 0);
const isClosed = door => !door.broken && !door.target && door.progress < .30;

function indexFor(triangles) {
  if (!triangles.length) return null;
  const Indices = triangles.length>65536?Uint32Array:Uint16Array;
  return new TriangleIndex(Float32Array.from(triangles.flat()), Indices.from(triangles, (_, i) => i));
}

function leafPose(door, progress, side) {
  const { hinge, dx, dz, leafTop:top, leafBottom, width, loading } = door.plan;
  const eased = progress * progress * (3 - 2*progress);
  if(side!==undefined){
    const leafWidth=width/2;
    const shift=(side===0?-1:1)*leafWidth*eased+side*leafWidth;
    const inset=door.plan.passage?0:.042;
    const start=[hinge[0]+dx*shift-dz*inset,0,hinge[2]+dz*shift+dx*inset];
    return {start,x:dx,z:dz,width:leafWidth,base:leafBottom,top,
      end:[start[0]+dx*leafWidth,0,start[2]+dz*leafWidth]};
  }
  const angle = loading ? 0 : ROTATION*eased;
  const x = dx*Math.cos(angle)-dz*Math.sin(angle);
  const z = dz*Math.cos(angle)+dx*Math.sin(angle);
  const base = loading ? leafBottom+(top-leafBottom-.14)*eased : leafBottom;
  return { x, z, width, base, top, start:hinge, end:[hinge[0]+x*width,0,hinge[2]+z*width] };
}

function leafPoses(door,progress){
  return door.plan.sliding ? [leafPose(door,progress,0),leafPose(door,progress,1)] : [leafPose(door,progress)];
}

// Leaf motion and the search ray must agree even after the opening
// itself becomes traversable. All coordinates use the owner's cell.
export function leafBlocksReach(door,eye,point){
  if(door.broken||!Number.isFinite(door.progress))return false;
  return leafPoses(door,door.progress).some(({start,x,z,width,base,top})=>{
    const a=eye[0]-start[0],b=eye[2]-start[2];
    const u=point.x-eye[0],v=point.z-eye[2];
    const den=x*v-z*u;
    if(Math.abs(den)<1e-8)return false;
    const t=(z*a-x*b)/den;
    if(t<=0||t>=1)return false;
    const h=eye[1]+t*(point.y-eye[1]),s=(a+t*u)*x+(b+t*v)*z;
    return h>=base&&h<=top&&s>=-.015&&s<=width+.015;
  });
}

function leafTriangles(door) {
  if (door.broken) return [];
  return leafPoses(door,door.progress).flatMap(({start,end,base,top})=>{
    const a=[start[0],base,start[2]], b=[end[0],base,end[2]];
    const c=[end[0],top,end[2]], d=[start[0],top,start[2]];
    return [a,b,c,a,c,d];
  });
}

function leafClearance(door, {start,x,z,width,base,top}, foot, sweeping = true) {
  if (foot[1]+1.8 < base || foot[1] > top) return Infinity;
  const dx=foot[0]-start[0], dz=foot[2]-start[2];
  // The leaf moves inside the room or upwards. A player resting against
  // the exterior face is outside its sweep.
  if (sweeping && door.plan.dx*dz-door.plan.dz*dx < -.30) return Infinity;
  const t=Math.max(0,Math.min(width,x*dx+z*dz));
  return Math.hypot(dx-x*t,dz-z*t);
}

function obstructed(door, progress, foot) {
  const clearance=poses=>Math.min(...poses.map(pose=>leafClearance(door,pose,foot)));
  const distance=clearance(leafPoses(door,progress));
  return distance<CLEARANCE && distance<clearance(leafPoses(door,door.progress))-1e-6;
}

export class DoorLayer {
  constructor(view,interiorReady) {
    this.open = new Set();
    this.damage = new Map();
    this.brokenPanes = new Set();
    this.handles = new Set();
    this.animating = new Set();
    this.impacts = new Set();
    this.visuals=new DoorVisuals(view);
    this.interiorReady=interiorReady;
  }

  restore(ids = [], interior, onPrompt, interiorHeight, doorDamage, brokenPanes) {
    this.brokenPanes=new Set(savedPanes(brokenPanes));
    this.open = new Set(ids);
    this.damage = new Map(normalizeDoorDamage(doorDamage).map(([id, hits, reinforced = false]) =>
      [id, { hits, reinforced }]));
    this.animating.clear();
    this.impacts.clear();
    for (const handle of this.handles) {
      const aliases = this.prepareTargets(handle, true);
      this.syncPanes(handle);
      this.collide(handle);
      this.adoptAliases(aliases);
      delete handle.initialLeaves;
    }
    if (this.handles.size) this.visuals.invalidateShadows();
    this.resumeInterior = interior;
    this.resumeInteriorHeight = interiorHeight;
    this.onPrompt = onPrompt;
    this.approaching = null;
    this.probeTimer = 0;
    this.prompt(null);
  }

  prompt(action, reinforcement = null) {
    if (this.lastPrompt === action && this.lastReinforcement === reinforcement) return;
    this.lastPrompt = action;
    this.lastReinforcement = reinforcement;
    this.onPrompt?.(action, reinforcement);
  }

  add(cell, plans, physics) {
    return this.commit(this.stage(cell,plans,physics));
  }

  stage(cell, plans, physics) {
    if (!plans.length || !physics) return null;
    const floors=indexFor(plans.flatMap(plan => plan.surfaces));
    const footSupport={
      treads:indexFor(plans.flatMap(plan => plan.treads??[])),
      ramps:indexFor(plans.flatMap(plan => plan.treadRamps??[])),
    };
    const {meshes,visuals}=this.visuals.stage(plans);
    const handle = { cell, doors:[], meshes, floors, footSupport, physics, layer:this };
    const rooms = new Map(plans.filter(plan=>plan.room).map(plan=>[plan.building,plan]));
    handle.doors = plans.map((plan,index)=>({plan,room:rooms.get(plan.building),visual:visuals[index],handle}));
    try { this.prepareTargets(handle); }
    catch(error) {
      this.discard(handle);
      throw error;
    }
    return handle;
  }

  // Upper floors are built on demand, after the exterior portals and
  // their immutable floor index are already live. Share their leaf index.
  mountPassages(handle,room,plans){
    if(!this.handles.has(handle)||!plans.length)return;
    const cost=handle.doors.reduce((n,d)=>n+(d.plan.sliding?4:2),0)+plans.length*4;
    if(cost>COLLISION.maxBuildingDoorTrianglesPerCell)return;
    const {meshes,visuals}=this.visuals.stage(plans);
    const group={meshes,doors:plans.map((plan,i)=>({plan,handle,room,visual:visuals[i]}))};
    const aliases=this.prepareTargets(group,true);
    handle.doors.push(...group.doors);
    if(!this.collide(handle)){
      handle.doors.splice(-plans.length);
      this.discard(group);
      return;
    }
    this.adoptAliases(aliases);
    for(const door of group.doors)door.plan.passage.door=door;
    handle.cell.root.add(...meshes);
    handle.meshes.push(...meshes);
    this.visuals.invalidateShadows();
    return ()=>{
      if(!this.handles.has(handle))return;
      for(const door of group.doors){
        this.animating.delete(door);
        this.impacts.delete(door);
        if(this.approaching===door)this.approaching=null;
        delete door.plan.passage.door;
      }
      handle.doors=handle.doors.filter(d=>!group.doors.includes(d));
      handle.meshes=handle.meshes.filter(m=>!meshes.includes(m));
      this.discard(group);
      this.collide(handle);
    };
  }

  prepareTargets(handle, reset = false) {
    const openAliases=new Map();
    const damageAliases=new Map();
    let changed=false;
    for (const door of handle.doors) {
      const {plan}=door;
      let target = this.open.has(plan.id);
      let damage = this.damage.get(plan.id);
      if(plan.building.savedDoorAliases?.length){
        const base=doorKey(plan.building), suffix=plan.id.slice(base.length);
        for(const alias of plan.building.savedDoorAliases){
          const key=persistentKey(alias)+suffix;
          if (this.open.has(key)) {
            openAliases.set(key,plan.id);
            target=true;
          }
          const previous = this.damage.get(key);
          if (previous) {
            damageAliases.set(key,plan.id);
            if (!damage || previous.hits > damage.hits) damage = previous;
          }
        }
      }
      const reinforced = damage?.reinforced ?? false;
      const broken = (damage?.hits ?? 0) >= durability(plan, reinforced);
      target=target||broken;
      if(!reset&&door.target===target&&door.broken===broken&&door.reinforced===reinforced)continue;
      door.hits=damage?.hits??0;
      door.reinforced=reinforced;
      door.target=target;
      door.progress=Number(target);
      door.broken=broken;
      door.motion=broken ? COLLAPSE_SECONDS : undefined;
      this.render(door);
      changed=true;
    }
    if(changed&&!reset)handle.initialLeaves=indexFor(handle.doors.flatMap(leafTriangles));
    return {openAliases,damageAliases};
  }

  adoptAliases({openAliases,damageAliases}) {
    for(const [alias,id] of openAliases){this.open.delete(alias);this.open.add(id);}
    for(const [alias,id] of damageAliases){
      const previous = this.damage.get(alias);
      if (previous && previous.hits > (this.damage.get(id)?.hits ?? -1)) this.damage.set(id, previous);
      this.damage.delete(alias);
    }
  }

  commit(handle) {
    if(!handle)return null;
    const aliases=this.prepareTargets(handle);
    if (!handle.physics.setBuildingPortals(handle.cell.packet,handle.floors,handle.initialLeaves,handle.footSupport)) {
      this.discard(handle);
      return null;
    }
    delete handle.initialLeaves;
    this.adoptAliases(aliases);
    this.handles.add(handle);
    handle.cell.root.add(...handle.meshes);
    if(handle.cell.root.visible)this.visuals.invalidateShadows();
    return handle;
  }

  discard(handle) {
    handle?.shards?.removeFromParent();
    handle?.shards?.geometry.dispose();
    for (const mesh of handle?.meshes??[]) { mesh.removeFromParent(); mesh.dispose(); }
  }

  render(door) {
    const fall=door.broken ? Math.min(1,door.motion/COLLAPSE_SECONDS) : 0;
    const impulse=door.motion===undefined||door.broken ? 0 : door.motion/IMPACT_SECONDS;
    const tilt=door.broken ? fall*fall*(Math.PI/2-.022) :
      .041*Math.sin(impulse*Math.PI*4)*Math.exp(-5*impulse)*(1-impulse);
    leafPoses(door,door.broken ? 0 : door.progress).forEach((pose,i)=>
      this.visuals.render(door.visual[i],door.plan,pose,tilt,door.reinforced,door.hits));
  }

  collide(handle, replacement) {
    const doors = indexFor(handle.doors.flatMap(door =>
      leafTriangles(door.plan === replacement?.plan ? replacement : door)));
    return handle.physics.setBuildingPortals(handle.cell.packet,handle.floors,doors,handle.footSupport);
  }

  release(handle) {
    if (!handle) return;
    if (this.approaching?.handle===handle) this.approaching=null;
    this.handles.delete(handle);
    for (const door of handle.doors) {
      this.animating.delete(door);
      this.impacts.delete(door);
    }
    handle.physics.setBuildingPortals(handle.cell.packet,null,null);
    this.discard(handle);
    if(handle.cell.root.visible)this.visuals.invalidateShadows();
  }

  dispose() {
    this.visuals.dispose();
    this.animating.clear();
    this.impacts.clear();
    this.handles.clear();
  }

  nearby(records, pose, frame, includeApproach=false) {
    let best=null, nearest=includeApproach ? APPROACH_REACH : REACH;
    for (const detail of records.values()) {
      const handle=detail.portals;
      if (!handle?.cell.root.visible) continue;
      const transform=frameTransform(frame,handle.cell.packet.anchor);
      const [x,y,z]=transformPoint(pose.foot,transform);
      const [fx,,fz]=transformDirection(pose.forward,transform);
      for (const door of handle.doors) {
        if (door.broken&&!includeApproach) continue;
        const {hinge,dx,dz,width,floor}=door.plan;
        const ox=hinge[0]+dx*width/2-x, oz=hinge[2]+dz*width/2-z;
        const distance=Math.hypot(ox,oz);
        // Beyond interaction range, warm only an entrance the player is looking toward.
        const cone=distance<REACH ? .60 : .80;
        if (distance<.04 || distance>=nearest || Math.abs(y-floor)>1.05 ||
            fx*ox+fz*oz<distance*cone || (distance>=REACH&&!door.room)) continue;
        const max = Math.max(0,(distance-.20)/distance);
        const target = transformPoint([x+ox*max,y+1,z+oz*max],frameTransform(handle.cell.packet.anchor,frame));
        const from = [pose.foot[0],pose.foot[1]+1,pose.foot[2]];
        const delta = target.map((value,i)=>value-from[i]);
        const trace = handle.physics.move({foot:from,up:pose.up,radius:.05,height:.10},delta);
        if (trace.limited || Math.hypot(...trace.position.map((value,i)=>value-target[i]))>.075) continue;
        best=door; nearest=distance;
      }
    }
    return best&&{door:best,distance:nearest};
  }

  // Keep the frame and sill solid. Batch chipped edges once per damaged cell.
  syncPanes(handle) {
    const index=handle.detail?.building?.geometry?.index;
    if(!index)return;
    const damaged=[];
    for(const {plan} of handle.doors)for(const [i,pane] of (plan.panes??[]).entries()){
      const {index:start,vertex:v}=pane;
      const broken=this.brokenPanes.has(pane.id);
      if(broken&&pane.width&&pane.height)damaged.push(pane);
      if((index.array[start+1]===v)===broken)continue;
      if(broken)index.array.fill(v,start,start+6);
      else index.array.set([v,v+1,v+2,v,v+2,v+3],start);
      index.addUpdateRange(start,6);
      index.needsUpdate=true;
      const live=handle.detail.building.glassIndices?.get(plan.id);
      if(live){
        const j=i*4;
        if(broken)live.array.fill(j,i*6,i*6+6);
        else live.array.set([j,j+1,j+2,j,j+2,j+3],i*6);
        live.addUpdateRange(i*6,6);
        live.needsUpdate=true;
      }
    }
    const key=damaged.map(p=>p.index).join(',');
    if(key===(handle.shardKey??''))return;
    handle.shardKey=key;
    handle.shards?.removeFromParent();
    handle.shards?.geometry.dispose();
    handle.shards=damaged.length?this.visuals.glassEdges(damaged,handle.detail.building.geometry.getAttribute('position')):null;
    if(handle.shards)handle.cell.root.add(handle.shards);
  }

  breakPane(door,pane){
    if(!this.handles.has(door.handle)||!door.handle.cell.root.visible||
      this.brokenPanes.has(pane.id)||this.brokenPanes.size>=MAX_BROKEN_PANES)return false;
    this.brokenPanes.add(pane.id);
    this.syncPanes(door.handle);
    this.visuals.invalidateShadows();
    this.probeTimer=0;
    return true;
  }

  mendPane(id){
    if(!this.brokenPanes.delete(id))return false;
    for(const handle of this.handles)this.syncPanes(handle);
    this.visuals.invalidateShadows();
    return true;
  }

  nearbyPane(records,pose,frame,damaged=false,approach=false) {
    let best,nearest=approach?WINDOW_APPROACH:WINDOW_REACH;
    for(const detail of records.values()){
      const handle=detail.portals;
      if(!handle?.cell.root.visible||!detail.building?.geometry?.index)continue;
      const {anchor}=handle.cell.packet;
      const from=frameTransform(frame,anchor);
      const [x,y,z]=transformPoint(pose.foot,from);
      const [fx,,fz]=transformDirection(pose.forward,from);
      for(const door of handle.doors)for(const pane of door.plan.panes??[]){
        const [px,py,pz]=pane.point;
        const dx=px-x,dz=pz-z,d=Math.hypot(dx,dz);
        if(d<.05||d>=nearest||Math.abs(py-y-1.42)>.79||fx*dx+fz*dz<.94*d||
           this.brokenPanes.has(pane.id)!==damaged)continue;
        // A distant look may only warm the room. Keep interaction at arm's reach.
        if(d>=WINDOW_REACH&&(!door.room||this.interiorReady?.(door)!==false))continue;
        const target=transformPoint([px,py,pz],frameTransform(anchor,frame));
        const start=pose.foot.map((v,i)=>v+pose.up[i]*1.42);
        const delta=target.map((v,i)=>v-start[i]);
        const distance=Math.hypot(...delta);
        if(distance>.23&&handle.physics.raycast?.(start,delta.map(v=>v/distance),distance-.23))continue;
        nearest=d;
        best={pane,door,distance:d};
      }
    }
    return best;
  }

  toggle(records, pose, frame, reachHandle) {
    const window=this.nearbyPane(records,pose,frame);
    if(window&&!this.boarded?.(window.door.plan.id,window.pane.id)){
      const {pane,door}=window;
      this.approaching=door;
      if(this.interiorReady?.(door)===false)return 'preparing';
      if(!this.breakPane(door,pane))return 'limit';
      this.prompt(null);
      return 'glass';
    }
    const door=this.nearby(records,pose,frame)?.door;
    if (!door) return null;
    const foot=ecefToThreeLocal(pose.footEcef,door.handle.cell.packet.anchor);
    const target=!door.target;
    // Test the swept area around the hinge before a leaf starts to move.
    for (let i=1;i<=12;i++) {
      const progress=door.progress+(Number(target)-door.progress)*i/12;
      if (obstructed(door,progress,foot)) return 'blocked';
    }
    door.reachDelay=0;
    if(target&&reachHandle&&!door.plan.loading&&!door.plan.sliding){
      const {hinge,dx,dz}=door.plan;
      const side=dx*(foot[2]-hinge[2])-dz*(foot[0]-hinge[0])>=0?1:-1;
      const root=door.handle.cell.root;
      const sample=(point,normal)=>{
        if(!root.parent||!root.visible||door.broken)return false;
        const handle=doorKnobPose(door.plan,leafPose(door,door.progress),side);
        root.updateWorldMatrix(true,false);
        point.fromArray(handle.point).applyMatrix4(root.matrixWorld);
        normal.fromArray(handle.normal).transformDirection(root.matrixWorld);
        return true;
      };
      door.reachDelay=reachHandle(sample);
    }
    door.target=target;
    if (target) {
      this.open.add(door.plan.id);
      if (this.open.size>MAX_SAVED_DOORS) this.open.delete(this.open.values().next().value);
    } else this.open.delete(door.plan.id);
    this.animating.add(door);
    this.prompt(target?'close':'open');
    return target?'open':'close';
  }

  reinforcementAction(door) {
    if (!door?.room || door.plan.balcony || this.animating.has(door)) return null;
    if (door.broken) return 'repair';
    if (!isClosed(door)) return null;
    if (!door.reinforced) return 'reinforce';
    return this.damage.get(door.plan.id)?.hits ? 'repair' : null;
  }

  reinforce(records, pose, frame, occupants = []) {
    const nearby = this.nearby(records, pose, frame, true);
    if (!nearby || nearby.distance >= REACH) return null;
    const { door } = nearby;
    const action = this.reinforcementAction(door);
    if (!action) return null;
    if (door.broken) {
      const anchor = door.handle.cell.packet.anchor;
      const leaves = leafPoses(door, 0);
      for (const position of [pose.footEcef, ...occupants]) {
        const foot = ecefToThreeLocal(position, anchor);
        if (leaves.some(leaf => leafClearance(door, leaf, foot, false) < CLEARANCE)) return { blocked: true };
      }
      if (!this.collide(door.handle, { ...door, broken: false, progress: 0 })) return { blocked: true };
      door.broken = false;
      door.progress = 0;
      door.target = false;
      this.open.delete(door.plan.id);
    }
    this.impacts.delete(door);
    door.motion = undefined;
    door.reinforced = true;
    this.recordDamage(door, 0);
    this.render(door);
    this.visuals.invalidateShadows();
    this.prompt('open');
    const total = durability(door.plan, true);
    return { remaining: total, total, repaired: action === 'repair' };
  }

  update(dt, records, pose, frame, zombiePositions) {
    const occupants=Array.isArray(zombiePositions) ? zombiePositions : zombiePositions ? [zombiePositions] : [];
    const changed = new Set();
    for (const door of this.animating) {
      if(door.reachDelay>0){
        door.reachDelay=Math.max(0,door.reachDelay-dt);
        continue;
      }
      if (door.target && door.room && this.interiorReady?.(door)===false) continue;
      const goal=Number(door.target);
      const advance=Math.min(Math.abs(goal-door.progress),Math.min(dt,.08)/DURATION);
      const progress=door.progress+Math.sign(goal-door.progress)*advance;
      const anchor=door.handle.cell.packet.anchor;
      if (obstructed(door,progress,ecefToThreeLocal(pose.footEcef,anchor)) ||
          occupants.some(position=>obstructed(door,progress,ecefToThreeLocal(position,anchor)))) continue;
      door.progress=progress;
      this.render(door);
      changed.add(door.handle);
      if (door.progress===goal) this.animating.delete(door);
    }
    for (const handle of changed) this.collide(handle);
    const impactActive=this.impacts.size>0;
    for (const door of this.impacts) {
      const duration=door.broken ? COLLAPSE_SECONDS : IMPACT_SECONDS;
      door.motion=Math.min(duration,door.motion+dt);
      this.render(door);
      if (door.motion===duration) this.impacts.delete(door);
    }
    if(changed.size||impactActive)this.visuals.invalidateShadows();
    this.probeTimer=(this.probeTimer ?? 0)-dt;
    if (this.probeTimer>0) return;
    this.probeTimer=.10;
    const window=this.nearbyPane(records,pose,frame,false,true);
    if(window&&window.distance<WINDOW_REACH&&!this.boarded?.(window.door.plan.id,window.pane.id)){
      this.approaching=window.door;
      this.prompt('glass');
      return;
    }
    const nearby=this.nearby(records,pose,frame,true);
    this.approaching=nearby?.door.room ? nearby.door : window?.door??null;
    const door = nearby && nearby.distance < REACH ? nearby.door : null;
    this.prompt(door && !door.broken ? door.target ? 'close' : 'open' : null, this.reinforcementAction(door));
  }

  interiorDoor(ecef, records) {
    for (const detail of records.values()) {
      const handle=detail.portals;
      if (!handle?.cell.root.visible) continue;
      const [x,y,z]=ecefToThreeLocal(ecef,handle.cell.packet.anchor);
      for (const door of handle.doors) {
        const {plan}=door;
        if (insideRoom(plan,x,y,z)) {
          return {door,height:Math.round((y-plan.floor)*1000)/1000};
        }
      }
    }
    return undefined;
  }

  interiorAt(ecef, records) {
    const room=this.interiorDoor(ecef,records);
    if (!room) return undefined;
    return {interior:doorKey(room.door.plan.building),...(room.height>.04||room.height<-.22&&room.door.plan.cellarAccess ? {interiorHeight:room.height} : {})};
  }

  zombieEntrances(records, pose, frame, protectedHome) {
    const owner=this.interiorDoor(pose.footEcef,records)?.door;
    if (!owner) return [];
    const transform=frameTransform(owner.handle.cell.packet.anchor,frame);
    const building=doorKey(owner.plan.building);
    const layer=this;
    const guide=owner.room?.shelter?.guide;
    const inverse=frameTransform(frame,owner.handle.cell.packet.anchor);
    const navigate=guide&&((from,to)=>{
      const via=guide(transformPoint(from,inverse),transformPoint(to,inverse));
      return via&&transformPoint(via,transform);
    });
    const stairs=owner.room?.room?.interior?.stairs?.routes?.map(route=>route.map(point=>transformPoint(point,transform))) ?? [];
    const contains=position=>{
      const [x,y,z]=ecefToThreeLocal(position,owner.handle.cell.packet.anchor);
      return insideRoom(owner.plan,x,y,z,.12);
    };
    const entries=owner.handle.doors.filter(door=>door.plan.building===owner.plan.building&&!door.plan.balcony).map(door=>{
      const {id,hinge,dx,dz,width,floor,sliding,loading,approachDepth=0}=door.plan;
      const x=hinge[0]+dx*width*.5, z=hinge[2]+dz*width*.5;
      const offset=sliding||loading ? 0 : Math.max(0,Math.min(width*.16,width/2-.28));
      const point=(distance, shift=0)=>transformPoint([x-dz*distance+dx*shift,floor,z+dx*distance+dz*shift],transform);
      return {
        id, building, threshold:point(0), outside:point(-.72), inside:point(.88,offset),
        interior:door.plan.passage ? p=>door.plan.passage.contains(transformPoint(p,inverse)) : undefined,
        toe:point(-Math.max(.94,approachDepth+.34),offset), entry:point(0,offset), stairs, navigate,
        contains,
        get closed(){return layer.handles.has(door.handle)&&isClosed(door);},
        get passable(){
          return layer.handles.has(door.handle)&&door.handle.cell.root.visible&&
            (door.broken || door.target&&door.progress>=.93) && layer.interiorReady?.(door)!==false;
        },
        get broken(){return door.broken;},
        hit:()=>this.hit(door),
      };
    });
    // A ground-floor window is an impact target only. Never route a walker
    // through a sill or through the solid mullions left after a break.
    if(protectedHome?.(building))for(const pane of owner.room?.panes??[]){
      const [x,y,z]=pane.point,floor=owner.room.floor;
      if(y-pane.height/2>floor+1.29||y+pane.height/2<floor+1.18)continue;
      const at=d=>transformPoint([x+Math.sin(pane.yaw)*d,floor,z+Math.cos(pane.yaw)*d],transform);
      const target={
        id:pane.id,window:true,building,threshold:at(0),inside:at(.5),outside:at(-.68),
        get closed(){return layer.handles.has(owner.handle)&&owner.handle.cell.root.visible&&
          (!!layer.boarded?.(building,pane.id)||!layer.brokenPanes.has(pane.id)&&layer.brokenPanes.size<MAX_BROKEN_PANES);},
        hit:()=>this.breakPane(owner,pane)?{broken:true,window:true}:null,
      };
      if(target.closed)entries.push(target);
    }
    return entries;
  }

  hit(door) {
    const {handle,plan}=door;
    if (!this.handles.has(handle)||!handle.cell.root.visible||!isClosed(door)) return null;
    const total=durability(plan,door.reinforced);
    const hits=Math.min(total,(this.damage.get(plan.id)?.hits??0)+1);
    if(hits===total){
      if (!this.collide(handle, { ...door, broken: true })) return null;
      door.broken=true;
      door.target=true;
      door.progress=1;
      this.animating.delete(door);
      this.open.delete(plan.id);
      if(this.approaching===door)this.approaching=null;
      this.probeTimer=0;
    }
    this.recordDamage(door, hits);
    door.motion=0;
    this.impacts.add(door);
    return {remaining:total-hits,total,broken:door.broken};
  }

  recordDamage(door, hits) {
    const {plan,reinforced}=door;
    door.hits=hits;
    this.damage.delete(plan.id);
    this.damage.set(plan.id, { hits, reinforced });
    if (this.damage.size > MAX_SAVED_DOORS) this.damage.delete(this.damage.keys().next().value);
  }

  damageSnapshot() {
    return Array.from(this.damage, ([id, { hits, reinforced }]) => reinforced ? [id, hits, true] : [id, hits]);
  }
}
