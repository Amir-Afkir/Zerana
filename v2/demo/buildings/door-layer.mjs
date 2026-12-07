import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { frameTransform, transformDirection, transformPoint } from '../../src/geo/floating-origin.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { doorKey, insideBuildingLevel, MAX_SAVED_DOORS } from './portal-plan.mjs';
import { DoorVisuals } from '../render/door-visuals.mjs';

const REACH = 2.45;
const APPROACH_REACH = 4.20;
const ROTATION = Math.PI * .52;
const DURATION = .42;
const CLEARANCE = .38;

function indexFor(triangles) {
  if (!triangles.length) return null;
  return new TriangleIndex(Float32Array.from(triangles.flat()), Uint16Array.from(triangles, (_, i) => i));
}

function leafPose(door, progress, side) {
  const { hinge, dx, dz, leafTop:top, leafBottom, width, loading } = door.plan;
  const eased = progress * progress * (3 - 2*progress);
  if(side!==undefined){
    const leafWidth=width/2;
    const shift=(side===0?-1:1)*leafWidth*eased+side*leafWidth;
    const inset=.042;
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

function leafTriangles(door) {
  return leafPoses(door,door.progress).flatMap(({start,end,base,top})=>{
    const a=[start[0],base,start[2]], b=[end[0],base,end[2]];
    const c=[end[0],top,end[2]], d=[start[0],top,start[2]];
    return [a,b,c,a,c,d];
  });
}

function leafClearance(door, {start,x,z,width,base,top}, foot) {
  if (foot[1]+1.8 < base || foot[1] > top) return Infinity;
  const dx=foot[0]-start[0], dz=foot[2]-start[2];
  // The leaf moves inside the room or upwards. A player resting against
  // the exterior face is outside its sweep.
  if (door.plan.dx*dz-door.plan.dz*dx < -.30) return Infinity;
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
    this.animating = new Set();
    this.visuals=new DoorVisuals(view);
    this.interiorReady=interiorReady;
  }

  prepare(plans) {
    if(plans?.some(plan=>!plan.loading&&!plan.glass))return this.visuals.prepare();
  }

  restore(ids = [], interior, onPrompt, interiorHeight) {
    this.open = new Set(ids);
    this.resumeInterior = interior;
    this.resumeInteriorHeight = interiorHeight;
    this.onPrompt = onPrompt;
    this.approaching = null;
    this.probeTimer = 0;
    this.prompt(null);
  }

  prompt(action) {
    if (this.lastPrompt === action) return;
    this.lastPrompt = action;
    this.onPrompt?.(action);
  }

  add(cell, plans, physics) {
    return this.commit(this.stage(cell,plans,physics));
  }

  stage(cell, plans, physics) {
    if (!plans.length || !physics) return null;
    const floors=indexFor(plans.flatMap(plan => plan.surfaces));
    const {meshes,visuals}=this.visuals.stage(plans);
    const handle = { cell, doors:[], meshes, floors, physics };
    const rooms = new Map(plans.filter(plan=>plan.room).map(plan=>[plan.building,plan]));
    handle.doors = plans.map((plan,index)=>({plan,room:rooms.get(plan.building),visual:visuals[index],handle}));
    try { this.prepareTargets(handle); }
    catch(error) {
      this.discard(handle);
      throw error;
    }
    return handle;
  }

  prepareTargets(handle) {
    const savedAliases=new Map();
    let changed=false;
    for (const door of handle.doors) {
      const {plan}=door;
      let target = this.open.has(plan.id);
      if(plan.building.savedDoorAliases?.length){
        const base=doorKey(plan.building), suffix=plan.id.slice(base.length);
        for(const alias of plan.building.savedDoorAliases){
          const key=alias+suffix;
          if(!this.open.has(key))continue;
          savedAliases.set(key,plan.id);
          target=true;
        }
      }
      if(door.target===target)continue;
      door.target=target;
      door.progress=Number(target);
      this.render(door);
      changed=true;
    }
    if(changed)handle.initialLeaves=indexFor(handle.doors.flatMap(leafTriangles));
    return savedAliases;
  }

  commit(handle) {
    if(!handle)return null;
    const savedAliases=this.prepareTargets(handle);
    if (!handle.physics.setBuildingPortals(handle.cell.packet,handle.floors,handle.initialLeaves)) {
      this.discard(handle);
      return null;
    }
    delete handle.initialLeaves;
    for(const [alias,id] of savedAliases){this.open.delete(alias);this.open.add(id);}
    handle.cell.root.add(...handle.meshes);
    if(handle.cell.root.visible)this.visuals.invalidateShadows();
    return handle;
  }

  discard(handle) {
    for (const mesh of handle?.meshes??[]) { mesh.removeFromParent(); mesh.dispose(); }
  }

  render(door) {
    leafPoses(door,door.progress).forEach((pose,i)=>this.visuals.render(door.visual[i],door.plan,pose));
  }

  collide(handle) {
    const doors = indexFor(handle.doors.flatMap(leafTriangles));
    return handle.physics.setBuildingPortals(handle.cell.packet,handle.floors,doors);
  }

  release(handle) {
    if (!handle) return;
    if (this.approaching?.handle===handle) this.approaching=null;
    for (const door of handle.doors) this.animating.delete(door);
    handle.physics.setBuildingPortals(handle.cell.packet,null,null);
    this.discard(handle);
    if(handle.cell.root.visible)this.visuals.invalidateShadows();
  }

  dispose() {
    this.visuals.dispose();
    this.animating.clear();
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

  toggle(records, pose, frame) {
    const door=this.nearby(records,pose,frame)?.door;
    if (!door) return null;
    const foot=ecefToThreeLocal(pose.footEcef,door.handle.cell.packet.anchor);
    const target=!door.target;
    // Test the swept area around the hinge before a leaf starts to move.
    for (let i=1;i<=12;i++) {
      const progress=door.progress+(Number(target)-door.progress)*i/12;
      if (obstructed(door,progress,foot)) return 'blocked';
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

  update(dt, records, pose, frame, zombiePosition) {
    const changed = new Set();
    for (const door of this.animating) {
      if (door.target && door.room && this.interiorReady?.(door)===false) continue;
      const goal=Number(door.target);
      const advance=Math.min(Math.abs(goal-door.progress),Math.min(dt,.08)/DURATION);
      const progress=door.progress+Math.sign(goal-door.progress)*advance;
      const anchor=door.handle.cell.packet.anchor;
      if (obstructed(door,progress,ecefToThreeLocal(pose.footEcef,anchor)) ||
          (zombiePosition && obstructed(door,progress,ecefToThreeLocal(zombiePosition,anchor)))) continue;
      door.progress=progress;
      this.render(door);
      changed.add(door.handle);
      if (door.progress===goal) this.animating.delete(door);
    }
    for (const handle of changed) this.collide(handle);
    if(changed.size)this.visuals.invalidateShadows();
    this.probeTimer=(this.probeTimer ?? 0)-dt;
    if (this.probeTimer>0) return;
    this.probeTimer=.10;
    const nearby=this.nearby(records,pose,frame,true);
    this.approaching=nearby?.door.room ? nearby.door : null;
    this.prompt(nearby&&nearby.distance<REACH ? nearby.door.target?'close':'open' : null);
  }

  interiorAt(ecef, records) {
    for (const detail of records.values()) {
      const handle=detail.portals;
      if (!handle?.cell.root.visible) continue;
      const [x,y,z]=ecefToThreeLocal(ecef,handle.cell.packet.anchor);
      for (const {plan} of handle.doors) {
        if (plan.interiorTop!==undefined && y>=plan.floor-.2 && y<plan.interiorTop && insideBuildingLevel(x,y,z,plan.building)) {
          const height=Math.round(Math.max(0,y-plan.floor)*1000)/1000;
          return {interior:doorKey(plan.building),...(height>.04 ? {interiorHeight:height} : {})};
        }
      }
    }
    return undefined;
  }
}
