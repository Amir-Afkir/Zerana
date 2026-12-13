import { persistentKey } from './persistent-key.mjs';
import { parkingRamp } from './parking-ramp.mjs';
import { hillsideCellar } from './hillside-cellar.mjs';
import earcut from 'earcut';
import { FINISHED_FLOOR_OFFSET, MIN_CEILING_HEIGHT, PUBLIC_USES, SLAB_DEPTH } from '../../src/generation/buildings/storeys.ts';
import { buildStairs, chooseStairs } from './interior-stairs.mjs';
import { PROP, shelterLayout } from './shelter-layout.mjs';
import { splitStoreyStep } from '../../src/generation/buildings/storey-step.ts';
export { facadeLevels } from '../../src/generation/buildings/storeys.ts';

export const MAX_SAVED_DOORS = 1024;
export const doorKey = (building, garage = false, secondary) =>
  persistentKey(`${building.sourceKey}/${building.id}${garage ? '/garage' : secondary ? `/access/${secondary}` : ''}`);
export const matchesBuildingDoor = (building, key) =>
  persistentKey(key)===doorKey(building)||building.savedDoorAliases?.some(alias=>persistentKey(alias)===persistentKey(key));
export const validDoorKey = id => typeof id === 'string' && id.length > 0 && id.length <= 384 && !/[\u0000-\u001f\u007f]/.test(id);
export const MAX_BROKEN_PANES=1024;
export const savedPanes=entries=>Array.isArray(entries)?[...new Set(entries.slice(-MAX_BROKEN_PANES)
  .map(persistentKey).filter(id=>validDoorKey(id)&&/\/pane\/\d+\/\d+$/.test(id)))]:[];
export const MAX_DOOR_IMPACTS = 8;
export const REINFORCEMENT_IMPACTS = 4;

export function normalizeDoorDamage(entries) {
  const damage = new Map();
  if (!Array.isArray(entries)) return [];
  for (const entry of entries.slice(-MAX_SAVED_DOORS)) {
    if (!Array.isArray(entry) || !validDoorKey(entry[0]) || !Number.isInteger(entry[1])) continue;
    const [, hits, reinforced] = entry;
    const id=persistentKey(entry[0]);
    if (hits < (reinforced === true ? 0 : 1)) continue;
    const bounded = Math.min(MAX_DOOR_IMPACTS + (reinforced === true ? REINFORCEMENT_IMPACTS : 0), hits);
    if (bounded < (damage.get(id)?.[1] ?? 0)) continue;
    damage.set(id, reinforced === true ? [id, bounded, true] : [id, bounded]);
  }
  return [...damage.values()];
}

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

// The basement occupies only the dry downhill subset of a foundation.
export function insideRoom(plan,x,y,z,margin=.2){
  if(plan.interiorTop===undefined||y>=plan.interiorTop)return false;
  if(y>=plan.floor-margin)return insideBuildingLevel(x,y,z,plan.building);
  const lower=plan.cellarAccess;
  return !!lower&&y>=lower.height-margin&&inRing(x,z,lower.ring);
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

// Only cut estimated low decks. A surveyed roof, a split volume or a
// partially generated stair stack must never acquire a guessed opening.
function terraceStairs(b,at,width,levels,elevations,shelter,budget,cost){
  if(!shelter?.camp||!levels||levels.rows!==elevations.length||levels.rows>2||
     !['flat','terrace'].includes(b.roofStyle)||b.roofAuthority!=='estimated'||
     b.roofFitted||b.roofTower||b.roofWings||b.roofProfile||b.storeyStep||b.holes.length||
     b.minHeightMeters!==undefined||b.outer.length>16||b.height>=7||
     budget<cost*levels.rows+2*b.outer.length+32)return;
  const height=b.baseY+b.height+(b.roofStyle==='terrace'?0:b.roofHeight);
  const rise=height-elevations.at(-1);
  if(rise<2.32||rise>4.6)return;
  const square=([x,y,z],r)=>[[x-r,y,z-r],[x+r,y,z-r],[x+r,y,z+r],[x-r,y,z+r]];
  const keep=[square(shelter.camp,1.52)];
  for(const item of shelter.items){
    const [w,,d]=PROP[item.kind].size;
    keep.push(square(item.position,Math.hypot(w,d)*.5+.09));
  }
  const extended=chooseStairs(b,at,width,[...elevations,height],[b.outer],keep);
  if(extended?.elevations.length===elevations.length+1)return extended;
}

export function planInterior(building, {at, width, floor, ceiling, use, levels, terrain, loading=false, stairBudget = 0, furnish = true, shelter = false}) {
  const rings = [building.outer, ...building.holes];
  const upperRings=building.storeyStep ? [splitStoreyStep(building.outer,building.storeyStep).upper.ring] : rings;
  const perStorey=2*(upperRings.reduce((sum,ring)=>sum+ring.length,0)+2*building.holes.length+9)+40;
  const count=Math.max(0,Math.min((levels?.rows??1)-1,Math.floor(stairBudget/perStorey)));
  const elevations=[floor,...Array.from({length:count},(_,i)=>floor+levels.first+i*levels.upper)];
  const ramp=loading&&shelter?parkingRamp(building,at,width,levels,elevations,stairBudget-perStorey*count):undefined;
  let stair=ramp?.stair??chooseStairs(building,at,width,elevations,upperRings);
  const shelterPlan=shelter ? shelterLayout(building,{at,width,floor,stair,inside:insideBuilding,lane:ramp?.layout.lane}) : null;
  const terrace=terraceStairs(building,at,width,levels,elevations,shelterPlan,stairBudget,perStorey);
  if(terrace){
    stair=terrace;
    shelterPlan.stairClearance=stair.clearance;
  }
  const cellar=!stair&&levels?.rows===1?hillsideCellar(building,at,width,floor,shelterPlan,terrain,stairBudget):undefined;
  if(cellar){
    stair=cellar.stair;
    shelterPlan.stairClearance=stair.clearance;
  }
  // The split between the two mouths is useful for the guardrail, but it is
  // collinear and adds no corner to the rectangular cutout in the slab.
  const cutout=stair?.kind==='u' ? stair.opening.filter((_,i)=>i!==1) : stair?.opening;
  const opening=cutout?.map(p=>stair.point(p,0));
  const opened=opening ? [...rings,opening] : rings;
  const upperOpened=rings===upperRings ? opened : opening ? [...upperRings,opening] : upperRings;
  const floors = [], solids = [], furniture = [];
  floors.push(...triangulateFloor(cellar?opened:rings,floor));
  const ceilingAt = (outline,height) => triangulateFloor(outline,height).reverse();
  const garageOpened=ramp?[...opened,ramp.opening]:opened;
  solids.push(...ceilingAt(cellar?rings:garageOpened,ceiling));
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
  let stairCollisionTriangles=0, stairs, roofAccess, interiorTop=ceiling;
  let cellarAccess;
  if(cellar){
    const {ring,height}=cellar;
    cellarAccess={ring,height};
    stairs=buildStairs(stair);
    const underside=floor-SLAB_DEPTH;
    upperFloors.push(...triangulateFloor([ring],height));
    upperCeilings.push(...ceilingAt([ring,opening],underside));
    for(const [i,a] of ring.entries()){
      const b=ring[(i+1)%ring.length];
      quad(rims,a,b,[b[0],underside,b[2]],[a[0],underside,a[2]]);
    }
    for(const [i,a] of opening.entries()){
      const b=opening[(i+1)%opening.length];
      quad(rims,[a[0],underside,a[2]],[a[0],floor,a[2]],[b[0],floor,b[2]],[b[0],underside,b[2]]);
    }
    solids.push(...upperCeilings,...stairs.barriers,...rims);
    stairCollisionTriangles=(upperFloors.length+upperCeilings.length+stairs.ramps.length+stairs.barriers.length+rims.length)/3+12;
  }else if (stair) {
    stairs=buildStairs(stair);
    if(ramp){
      floors.push(...ramp.geometry.road);
      solids.push(...ramp.geometry.walls);
    }
    const last=stair.elevations.length-1;
    for (let level=1;level<=last;level++) {
      const height=stair.elevations[level];
      const underside=level===1 ? ceiling : height-SLAB_DEPTH;
      // The stair meets the finished floor exactly at the clear opening.
      if(terrace&&level===last){
        const deck=triangulateFloor(upperOpened,height);
        roofAccess={height,deck,opening,level};
        // The exterior mesh owns the deck, including when the rest of the
        // interior is deferred. Its triangles also support the character.
        floors.push(...deck);
        interiorTop=height+2.6;
        for(const [i,[x,,z]] of building.outer.entries()){
          const [u,,v]=building.outer[(i+1)%building.outer.length];
          quad(stairs.barriers,[x,height,z],[u,height,v],[u,height+1.54,v],[x,height+1.54,z]);
        }
      }else upperFloors.push(...triangulateFloor(ramp&&level===1?garageOpened:upperOpened,height));
      if(ramp&&level===1)for(const [i,[x,,z]] of ramp.opening.entries()){
        const [u,,v]=ramp.opening[(i+1)%ramp.opening.length];
        if(i===1||i===3)continue;
        quad(rims,[x,underside,z],[u,underside,v],[u,height,v],[x,height,z]);
      }
      for (const [i,a] of stair.opening.entries()) {
        const b=stair.opening[(i+1)%stair.opening.length];
        quad(rims,stair.point(a,underside),stair.point(b,underside),stair.point(b,height),stair.point(a,height));
      }
      if(roofAccess)break;
      const next=level===last
        ? level+1===levels.rows ? building.baseY+building.height-.08 : floor+levels.first+level*levels.upper-SLAB_DEPTH
        : stair.elevations[level+1]-SLAB_DEPTH;
      upperCeilings.push(...ceilingAt(level===last ? upperRings : upperOpened,next));
      interiorTop=next;
    }
    solids.push(...upperCeilings,...stairs.barriers);
    stairCollisionTriangles=(floors.length-floorFaces+upperFloors.length+upperCeilings.length+stairs.ramps.length+stairs.barriers.length)/3+stair.opening.length+2+(ramp?14:0);
  }
  return { floors, solids, ceilingFaces, floorFaces, furniture, upperFloors, upperCeilings, rims, stairs,
    ramp:ramp?.geometry,parkingRamp:ramp?.layout,
    stairCollisionTriangles, interiorTop, roofAccess, cellarAccess, shelter:shelterPlan,
    storeys:cellar?1:roofAccess?.level??stair?.elevations.length??1 };
}
