import { BoxGeometry, Color, DynamicDrawUsage, InstancedMesh, MeshStandardMaterial, Object3D } from 'three';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { frameTransform, transformDirection, transformPoint } from '../../src/geo/floating-origin.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { doorKey, insideBuilding, MAX_SAVED_DOORS } from './portal-plan.mjs';

const REACH = 2.45;
const ROTATION = Math.PI * .52;
const DURATION = .42;
const CLEARANCE = .38;

function indexFor(triangles) {
  if (!triangles.length) return null;
  return new TriangleIndex(Float32Array.from(triangles.flat()), Uint16Array.from(triangles, (_, i) => i));
}

function leafPose(door, progress) {
  const { hinge, dx, dz, leafTop:top, leafBottom, width, loading } = door.plan;
  const eased = progress * progress * (3 - 2*progress);
  const angle = loading ? 0 : ROTATION*eased;
  const x = dx*Math.cos(angle)-dz*Math.sin(angle);
  const z = dz*Math.cos(angle)+dx*Math.sin(angle);
  const base = loading ? leafBottom+(top-leafBottom-.14)*eased : leafBottom;
  return { x, z, width, base, top, start:hinge, end:[hinge[0]+x*width,0,hinge[2]+z*width] };
}

function leafTriangles(door) {
  const { start, end, base, top } = leafPose(door,door.progress);
  const a=[start[0],base,start[2]], b=[end[0],base,end[2]];
  const c=[end[0],top,end[2]], d=[start[0],top,start[2]];
  return [a,b,c,a,c,d];
}

function leafClearance(door, progress, foot) {
  const { start, x, z, width, base, top } = leafPose(door,progress);
  if (foot[1]+1.8 < base || foot[1] > top) return Infinity;
  const dx=foot[0]-start[0], dz=foot[2]-start[2];
  // The leaf moves inside the room or upwards. A player resting against
  // the exterior face is outside its sweep.
  if (door.plan.dx*dz-door.plan.dz*dx < -.30) return Infinity;
  const t=Math.max(0,Math.min(width,x*dx+z*dz));
  return Math.hypot(dx-x*t,dz-z*t);
}

function obstructed(door, progress, foot) {
  const distance=leafClearance(door,progress,foot);
  return distance<CLEARANCE && distance<leafClearance(door,door.progress,foot)-1e-6;
}

export class DoorLayer {
  constructor() {
    this.open = new Set();
    this.animating = new Set();
    this.geometry = new BoxGeometry(1,1,1);
    this.slab = new MeshStandardMaterial({roughness:.72});
    this.inlay = new MeshStandardMaterial({roughness:.49});
    this.metal = new MeshStandardMaterial({color:0x9b8055,roughness:.44,metalness:.48});
    this.dark = new Color(0x302a25);
    this.placement = new Object3D();
  }

  restore(ids = [], interior, onPrompt, interiorHeight) {
    this.open = new Set(ids);
    this.resumeInterior = interior;
    this.resumeInteriorHeight = interiorHeight;
    this.onPrompt = onPrompt;
    this.prompt(null);
  }

  prompt(action) {
    if (this.lastPrompt === action) return;
    this.lastPrompt = action;
    this.onPrompt?.(action);
  }

  add(cell, plans, physics) {
    if (!plans.length || !physics) return null;
    const handle = { cell, doors:[], meshes:[], floors:indexFor(plans.flatMap(plan => plan.surfaces)), physics };
    for (const material of [this.slab,this.inlay,this.metal]) {
      const mesh = new InstancedMesh(this.geometry,material,plans.length);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      handle.meshes.push(mesh);
    }
    handle.doors = plans.map((plan,index) => {
      const target = this.open.has(plan.id);
      return {plan,index,target,progress:Number(target),handle};
    });
    for (const door of handle.doors) this.render(door);
    if (!this.collide(handle)) {
      for (const mesh of handle.meshes) mesh.dispose();
      return null;
    }
    cell.root.add(...handle.meshes);
    return handle;
  }

  render(door) {
    const [slab,inlay,handle] = door.handle.meshes;
    const {index,plan} = door;
    const {start,x,z,width,base,top} = leafPose(door,door.progress);
    const height=top-base, direction=Math.atan2(-z,x);
    const place = (mesh, along, y, w, h, depth, color) => {
      this.placement.position.set(start[0]+x*along,y,start[2]+z*along);
      this.placement.rotation.y=direction;
      this.placement.scale.set(w,h,depth);
      this.placement.updateMatrix();
      mesh.setMatrixAt(index,this.placement.matrix);
      mesh.instanceMatrix.needsUpdate = true;
      if (color) { mesh.setColorAt(index,color); mesh.instanceColor.needsUpdate = true; }
    };
    place(slab,width/2,(base+top)/2,width,height,plan.leafDepth,plan.color);
    if (plan.loading) {
      place(inlay,width/2,base+height*.50,width*.92,height*.72,plan.leafDepth+.009,plan.color);
      place(handle,width/2,base+height*.14,.12,.04,.12);
    } else {
      place(inlay,width/2,base+height*.68,width*.77,height*.47,plan.leafDepth+.009,plan.glass ?? this.dark);
      place(handle,width*.84,base+Math.min(height*.48,1.04),Math.min(.11,width*.12),.046,.16);
    }
  }

  collide(handle) {
    const doors = indexFor(handle.doors.flatMap(leafTriangles));
    return handle.physics.setBuildingPortals(handle.cell.packet,handle.floors,doors);
  }

  release(handle) {
    if (!handle) return;
    for (const door of handle.doors) this.animating.delete(door);
    handle.physics.setBuildingPortals(handle.cell.packet,null,null);
    for (const mesh of handle.meshes) { mesh.removeFromParent(); mesh.dispose(); }
  }

  dispose() {
    this.geometry.dispose();
    this.slab.dispose();
    this.inlay.dispose();
    this.metal.dispose();
    this.animating.clear();
  }

  nearby(records, pose, frame) {
    let best=null, nearest=REACH;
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
        if (distance<.04 || distance>=nearest || Math.abs(y-floor)>1.05 ||
            fx*ox+fz*oz<distance*.60) continue;
        const max = Math.max(0,(distance-.20)/distance);
        const target = transformPoint([x+ox*max,y+1,z+oz*max],frameTransform(handle.cell.packet.anchor,frame));
        const from = [pose.foot[0],pose.foot[1]+1,pose.foot[2]];
        const delta = target.map((value,i)=>value-from[i]);
        const trace = handle.physics.move({foot:from,up:pose.up,radius:.05,height:.10},delta);
        if (trace.limited || Math.hypot(...trace.position.map((value,i)=>value-target[i]))>.075) continue;
        best=door; nearest=distance;
      }
    }
    return best;
  }

  toggle(records, pose, frame) {
    const door=this.nearby(records,pose,frame);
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
    this.probeTimer=(this.probeTimer ?? 0)-dt;
    if (this.probeTimer>0) return;
    this.probeTimer=.10;
    const door=this.nearby(records,pose,frame);
    this.prompt(door ? door.target?'close':'open' : null);
  }

  interiorAt(ecef, records) {
    for (const detail of records.values()) {
      const handle=detail.portals;
      if (!handle?.cell.root.visible) continue;
      const [x,y,z]=ecefToThreeLocal(ecef,handle.cell.packet.anchor);
      for (const {plan} of handle.doors) {
        if (plan.interiorTop!==undefined && y>=plan.floor-.2 && y<plan.interiorTop && insideBuilding(x,z,plan.building)) {
          const height=Math.round(Math.max(0,y-plan.floor)*1000)/1000;
          return {interior:doorKey(plan.building),...(height>.04 ? {interiorHeight:height} : {})};
        }
      }
    }
    return undefined;
  }
}
