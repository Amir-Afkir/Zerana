import { Vector3 } from 'three';
import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { frameTransform, transformDirection, transformPoint } from '../../src/geo/floating-origin.ts';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { buildingFoundationBottom } from '../../src/generation/buildings/model.ts';
import { overlapsFootprint } from '../../src/physics/building-walls.ts';

const scheme = new MercatorCellScheme();
const reach = 29;
// In the local axes of the wall, sleep and notice extend 0.61 m sideways
// and 0.84 m forward. Keep a little extra space for the animation blend.
const halfWidth = .68;
const halfDepth = .90;
const bounds = new WeakMap();

// Footprints can straddle cell boundaries. Cache only immutable, cell-local data.
function footprint(building) {
  let box = bounds.get(building);
  if (box) return box;
  let left = Infinity, right = -Infinity, near = Infinity, far = -Infinity, area = 0;
  const ring = building.outer;
  for (let i = 0; i < ring.length; i++) {
    const [x,,z] = ring[i], [u,,v] = ring[(i+1) % ring.length];
    left = Math.min(left,x); right = Math.max(right,x);
    near = Math.min(near,z); far = Math.max(far,z);
    area += x*v - z*u;
  }
  box = {left,right,near,far,winding:Math.sign(area)};
  bounds.set(building,box);
  return box;
}

function nearby(box,x,z,range) {
  return x >= box.left-range && x <= box.right+range && z >= box.near-range && z <= box.far+range;
}

// Project the whole standing silhouette onto ONE solid facade. A centre ray
// alone would allow a head, shoulder or foot to pop into view around a corner.
// Reject even closed doorways, since a leaf can open during the next frame.
export function behindFacade(wall, eye, [x,y,z]) {
  const {a,dx,dz,length,bottomA,bottomB,top,openings} = wall;
  const [ex,ey,ez] = eye;
  const depth = (ex-a[0])*dz - (ez-a[2])*dx;
  let left = 1, right = 0;
  for (const along of [-halfDepth,halfDepth]) for (const across of [-halfWidth,halfWidth]) {
    const px = x+along*dx+across*dz, pz = z+along*dz-across*dx;
    const other = (px-a[0])*dz - (pz-a[2])*dx;
    if (depth*other >= 0) return false;
    const t = depth/(depth-other);
    const u = ((ex+(px-ex)*t-a[0])*dx + (ez+(pz-ez)*t-a[2])*dz)/length;
    if (u <= 0 || u >= 1 || ey+(y-.005-ey)*t < bottomA+(bottomB-bottomA)*u ||
        ey+(y+2.10-ey)*t > top) return false;
    left = Math.min(left,u);
    right = Math.max(right,u);
  }
  return !openings.some(gap => gap.right >= left && gap.left <= right);
}

function collectCorners(cell, building, pose, serial, corners) {
  const {fromCell,toCell,foot,eye,player,doors} = cell;
  const ring = building.outer;
  const {winding} = footprint(building);
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i+1)%ring.length];
    const length = Math.hypot(b[0]-a[0],b[2]-a[2]);
    if (length < 3.5 || building.partyWallEdges?.includes(i)) continue;
    const dx = (b[0]-a[0])/length, dz = (b[2]-a[2])/length;
    const nx = dz*winding, nz = -dx*winding;
    if ((foot[0]-a[0])*nx + (foot[2]-a[2])*nz >= -.5) continue;
    const inset = Math.min(length*.46, 2.35 + (serial+i*3)%6*.43);
    const wall = {a,dx,dz,length,
      bottomA:buildingFoundationBottom(building,0,i,a[1],.02),
      bottomB:buildingFoundationBottom(building,0,i,b[1],.02),
      top:building.baseY+(building.storeyStep?.height ?? building.height),
      openings:doors.filter(plan=>plan.building.id===building.id && plan.collision?.edge===i).map(plan=>plan.collision)};
    const covered = point => behindFacade(wall,eye,point) && behindFacade(wall,player,point);
    for (const end of [0,1]) {
      const along = end ? length-inset : inset;
      const gap = .98 + (serial+i)%3*.21;
      const x = a[0]+dx*along+nx*gap, z = a[2]+dz*along+nz*gap;
      const distance = Math.hypot(x-foot[0], z-foot[2]);
      if (distance < 10 || distance > reach) continue;
      const base = a[1]+(b[1]-a[1])*along/length;
      const local = [x,base,z];
      if (!covered(local)) continue;
      const point = new Vector3().fromArray(transformPoint(local,fromCell));
      const ahead = ((point.x-pose.foot[0])*pose.forward[0]+(point.z-pose.foot[2])*pose.forward[2])/distance;
      const facing = transformDirection([end ? dx : -dx,0,end ? dz : -dz],fromCell);
      // Prefer the next side street. Face the nearer exit instead of the wall.
      const towards = ((foot[0]-x)*dx+(foot[2]-z)*dz)*(end ? 1 : -1);
      corners.push({point,yaw:Math.atan2(facing[0],facing[2]),
        score:12*ahead-Math.abs(distance-17)-(towards<0 ? 6 : 0),
        covered:landing=>covered(transformPoint(landing.toArray(),toCell))});
    }
  }
}

// Built on a spawn attempt only. Never retain a streamed mesh or a world-space
// point across a floating-origin change.
export function streetAmbush(records, frame, pose, camera, serial, reveal, roads) {
  const cells = [], corners = [];
  let level = roads?.values().next().value?.bundle.packet.id.level;
  const cameraEye = camera.getWorldPosition(new Vector3()).toArray();
  const head = [pose.foot[0],pose.foot[1]+1.56,pose.foot[2]];
  for (const detail of records.values()) {
    if (detail.stage !== 'ready' || !detail.road.cell.root.visible) continue;
    const {id,anchor} = detail.road.bundle.packet;
    level = id.level;
    const toCell = frameTransform(frame,anchor);
    const foot = transformPoint(pose.foot,toCell);
    const buildings = detail.road.buildings?.buildings ?? detail.building?.renderedBuildings ?? [];
    const nearbyBuildings = buildings.filter(b=>nearby(footprint(b),foot[0],foot[2],reach+1));
    if (!nearbyBuildings.length) continue;
    const cell = {toCell,foot,fromCell:frameTransform(anchor,frame),buildings:nearbyBuildings,
      eye:transformPoint(cameraEye,toCell),player:transformPoint(head,toCell),doors:detail.building?.doors ?? []};
    cells.push(cell);
    if (!detail.hasWalls || !detail.building?.mesh?.visible || (reveal && !reveal.settled(detail))) continue;
    for (const building of detail.building.renderedBuildings) {
      if (building.minHeightMeters !== undefined || building.publicCrossing ||
          !nearby(footprint(building),foot[0],foot[2],reach+2)) continue;
      collectCorners(cell,building,pose,serial,corners);
    }
  }
  corners.sort((a,b)=>b.score-a.score);
  function outside(point) {
    if (level === undefined) return false;
    const position = ecefToGeodetic(threeLocalToEcef(point.toArray(),frame));
    const key = scheme.getStableKey(scheme.getCellAt(position,level));
    const owner = records.get(key);
    if (owner) {
      if (owner.stage !== 'ready' || !owner.road.cell.root.visible || (reveal && !reveal.settled(owner))) return false;
    } else {
      // Bare terrain can be fully streamed without ever producing a detail record.
      const road = roads?.get(key);
      if (!road?.cell.root.visible || road.buildings || road.bundle.dressing || road.bundle.landCover?.parkingPaint) return false;
    }
    for (const cell of cells) {
      const foot = transformPoint(point.toArray(),cell.toCell);
      if (cell.buildings.some(b=>nearby(footprint(b),foot[0],foot[2],halfDepth) && overlapsFootprint(b,foot,halfDepth))) return false;
    }
    return true;
  }
  return {corners,outside};
}
