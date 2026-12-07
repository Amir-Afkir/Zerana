import earcut from 'earcut';
import { FINISHED_FLOOR_OFFSET, MIN_CEILING_HEIGHT, PUBLIC_USES, SLAB_DEPTH } from '../../src/generation/buildings/storeys.ts';
import { buildStairs, chooseStairs } from './interior-stairs.mjs';
import { shelterLayout } from './shelter-layout.mjs';
import { splitStoreyStep } from '../../src/generation/buildings/storey-step.ts';
export { facadeLevels } from '../../src/generation/buildings/storeys.ts';

export const MAX_SAVED_DOORS = 1024;
export const doorKey = (building, garage = false, secondary) =>
  `${building.sourceKey}/${building.id}${garage ? '/garage' : secondary ? `/access/${secondary}` : ''}`;
export const matchesBuildingDoor = (building, key) =>
  key===doorKey(building)||building.savedDoorAliases?.includes(key);
export const validDoorKey = id => typeof id === 'string' && id.length > 0 && id.length <= 384 && !/[\u0000-\u001f\u007f]/.test(id);

const LEAF_FLOOR_GAP = .006;
const LEAF_HEAD_GAP = .012;
const MIN_ABOVE_LINTEL = .34;

function portalHeight(roomHeight, use, loading) {
  const target = loading ? 3.20 : PUBLIC_USES.has(use) ? 2.32 : 2.04;
  return Math.min(target,roomHeight-MIN_ABOVE_LINTEL-LEAF_FLOOR_GAP-LEAF_HEAD_GAP);
}

export function facadeDoorBand(storey, roomHeight, use, loading) {
  const leafHeight = portalHeight(roomHeight,use,loading);
  const head = FINISHED_FLOOR_OFFSET+Math.max(2.04,leafHeight)+LEAF_FLOOR_GAP+LEAF_HEAD_GAP;
  return { bottom:FINISHED_FLOOR_OFFSET, top:Math.min(storey-.20,head) };
}

export function facadeWindowBand(storey, {sill, lintel, domestic, tall, roomHeight, use, shop}) {
  const ground = roomHeight !== undefined;
  const headroom = ground && !tall ? Math.min(storey-.23,FINISHED_FLOOR_OFFSET+roomHeight-.18) : storey-.23;
  // Style ratios describe a typical storey. Only halls scale their windows
  // with the full wall height. Ground-floor glazing shares the entrance head.
  const reference = tall ? storey : 3.05;
  const head = ground && !tall ? facadeDoorBand(storey,roomHeight,use,false).top : reference*lintel;
  const top = Math.min(headroom,head);
  const preferredSill = shop ? .32 : Math.min(reference*sill,tall ? 3 : domestic ? 1.06 : 1.28);
  const maximumHeight = shop ? 2.35 : tall ? 2.6 : domestic ? 1.45 : 1.95;
  const bottom = Math.max(.26,top-maximumHeight,Math.min(preferredSill,top-.52));
  return top-bottom >= .50 ? { bottom, top } : null;
}

export function portalDimensions(baseY, roomHeight, bayWidth, nominalWidth, use, loading) {
  if (roomHeight < MIN_CEILING_HEIGHT) return null;
  const publicDoor = PUBLIC_USES.has(use);
  const wide = publicDoor || loading;
  const available = bayWidth-.14;
  const width = wide ? Math.min(available,Math.max(.93,nominalWidth)) : [.93,.83].find(size=>size<=available+1e-8);
  if (width === undefined || width < .83) return null;
  const height = portalHeight(roomHeight,use,loading);
  if (height < 2.04) return null;
  const floor = baseY+FINISHED_FLOOR_OFFSET;
  const leafBottom = floor+LEAF_FLOOR_GAP;
  const leafTop = leafBottom+height;
  return { floor, width, leafBottom, leafTop, lintel:leafTop+LEAF_HEAD_GAP, ceiling:floor+roomHeight,
    leafDepth:loading ? .06 : publicDoor ? .045 : .04 };
}

function inRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, , az] = ring[i], [bx, , bz] = ring[j];
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

export function insideBuilding(x, z, building) {
  return inRing(x, z, building.outer) && !building.holes.some(hole => inRing(x, z, hole));
}

export function insideBuildingLevel(x,y,z,building) {
  if(building.storeyStep&&y>=building.baseY+building.storeyStep.height-.08){
    return inRing(x,z,splitStoreyStep(building.outer,building.storeyStep).upper.ring);
  }
  return insideBuilding(x,z,building);
}

function quad(target, a, b, c, d) { target.push(a,b,c, a,c,d); }

function upward(a, b, c) {
  const normal = (b[2]-a[2])*(c[0]-a[0]) - (b[0]-a[0])*(c[2]-a[2]);
  return normal < 0 ? [a,c,b] : [a,b,c];
}

function triangulateFloor(rings, floor) {
  const points = [], flat = [], holes = [];
  for (const ring of rings) {
    if (points.length) holes.push(points.length);
    for (const [x,,z] of ring) { points.push([x,floor,z]); flat.push(x,z); }
  }
  const indices = earcut(flat, holes, 2), surface=[];
  for (let i=0;i<indices.length;i+=3) {
    const [a,b,c]=indices.slice(i,i+3).map(index=>points[index]);
    const dx=Math.fround(b[0])-Math.fround(a[0]), dz=Math.fround(b[2])-Math.fround(a[2]);
    const ex=Math.fround(c[0])-Math.fround(a[0]), ez=Math.fround(c[2])-Math.fround(a[2]);
    // Both the renderer and collision index store the outline as Float32.
    if (Math.abs(dx*ez-dz*ex)>1e-10) surface.push(...upward(a,b,c));
  }
  return surface;
}

export function planInterior(building, {at, width, floor, ceiling, use, levels, stairBudget = 0, furnish = true, shelter = false}) {
  const rings = [building.outer, ...building.holes];
  const upperRings=building.storeyStep ? [splitStoreyStep(building.outer,building.storeyStep).upper.ring] : rings;
  const perStorey=2*(upperRings.reduce((sum,ring)=>sum+ring.length,0)+2*building.holes.length+9)+40;
  const count=Math.max(0,Math.min((levels?.rows??1)-1,Math.floor(stairBudget/perStorey)));
  const elevations=[floor,...Array.from({length:count},(_,i)=>floor+levels.first+i*levels.upper)];
  const stair=chooseStairs(building,at,width,elevations,upperRings);
  const shelterPlan=shelter ? shelterLayout(building,{at,width,floor,stair,inside:insideBuilding}) : null;
  // The split between the two mouths is useful for the guardrail, but it is
  // collinear and adds no corner to the rectangular cutout in the slab.
  const cutout=stair?.kind==='u' ? stair.opening.filter((_,i)=>i!==1) : stair?.opening;
  const opening=cutout?.map(p=>stair.point(p,0));
  const opened=opening ? [...rings,opening] : rings;
  const upperOpened=rings===upperRings ? opened : opening ? [...upperRings,opening] : upperRings;
  const floors = [], solids = [], furniture = [];
  floors.push(...triangulateFloor(rings,floor));
  const ceilingAt = (outline,height) => triangulateFloor(outline,height).reverse();
  solids.push(...ceilingAt(opened,ceiling));
  const ceilingFaces = solids.length;
  const floorFaces = floors.length;

  // Keep the passage clear. A counter, a bench or a low cabinet is fitted to
  // the available room rather than assumed to fit every mapped outline.
  const publicRoom = ['public','lobby','office','retail'].includes(use);
  const itemWidth = publicRoom ? 1.65 : 1.1;
  const itemHeight = use==='retail' ? .94 : publicRoom ? .49 : .72;
  if (furnish && !shelterPlan && !building.holes.length) {
    const choices = [[width+.48,-1.7],[-itemWidth-.48,-1.7],[(width-itemWidth)/2,-3.6]];
    for (const [left,front] of choices) {
      const right=left+itemWidth, back=front-.48;
      const fits = [left-.12,(left+right)/2,right+.12].every(x => [front+.12,(front+back)/2,back-.12].every(z => {
        const point=at(x,floor,z);
        return insideBuilding(point[0],point[2],building);
      }));
      const corners = [[left,front],[right,front],[right,back],[left,back]];
      const [a,b,c,d] = corners.map(([x,z]) => at(x,floor,z));
      if (!fits || stair?.blocks([a,b,c,d])) continue;
      const [e,f,g,h] = corners.map(([x,z]) => at(x,floor+itemHeight,z));
      for (const face of [[a,b,f,e],[b,c,g,f],[c,d,h,g],[d,a,e,h]]) quad(furniture,...face);
      furniture.push(...upward(e,f,g),...upward(e,g,h));
      solids.push(...furniture);
      break;
    }
  }
  const upperFloors=[], upperCeilings=[], rims=[];
  let stairCollisionTriangles=0, stairs, interiorTop=ceiling;
  if (stair) {
    stairs=buildStairs(stair);
    const last=stair.elevations.length-1;
    for (let level=1;level<=last;level++) {
      const height=stair.elevations[level];
      const underside=level===1 ? ceiling : height-SLAB_DEPTH;
      // The stair meets the finished floor exactly at the clear opening.
      upperFloors.push(...triangulateFloor(upperOpened,height));
      for (const [i,a] of stair.opening.entries()) {
        const b=stair.opening[(i+1)%stair.opening.length];
        quad(rims,stair.point(a,underside),stair.point(b,underside),stair.point(b,height),stair.point(a,height));
      }
      const next=level===last
        ? level+1===levels.rows ? building.baseY+building.height-.08 : floor+levels.first+level*levels.upper-SLAB_DEPTH
        : stair.elevations[level+1]-SLAB_DEPTH;
      upperCeilings.push(...ceilingAt(level===last ? upperRings : upperOpened,next));
      interiorTop=next;
    }
    solids.push(...upperCeilings,...stairs.barriers);
    stairCollisionTriangles=(upperFloors.length+upperCeilings.length+stairs.ramps.length+stairs.barriers.length)/3+stair.opening.length+2;
  }
  return { floors, solids, ceilingFaces, floorFaces, furniture, upperFloors, upperCeilings, rims, stairs,
    stairCollisionTriangles, interiorTop, shelter:shelterPlan, storeys:stair?.elevations.length??1 };
}
