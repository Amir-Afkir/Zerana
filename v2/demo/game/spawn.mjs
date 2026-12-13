import { vehicleContains } from '../../src/physics/parking-vehicles.ts';
import { ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { insideBuilding, matchesBuildingDoor } from '../buildings/portal-plan.mjs';

const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1], [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2], [-Math.SQRT1_2, -Math.SQRT1_2]];

function overWater(x, z, surface) {
  if (!surface) return false;
  const { positions, indices } = surface;
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2];
    const ax = positions[a], az = positions[a + 2], bx = positions[b], bz = positions[b + 2], cx = positions[c], cz = positions[c + 2];
    if (x < Math.min(ax, bx, cx) || x > Math.max(ax, bx, cx) || z < Math.min(az, bz, cz) || z > Math.max(az, bz, cz)) continue;
    if (Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) < 1e-8) continue;
    const ab = (bx - ax) * (z - az) - (bz - az) * (x - ax);
    const bc = (cx - bx) * (z - bz) - (cz - bz) * (x - bx);
    const ca = (ax - cx) * (z - cz) - (az - cz) * (x - cx);
    if ((ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0)) return true;
  }
  return false;
}

// Only rank provisional outdoor starts. A saved interior or a subsequently
// restored exact surface checkpoint must keep its own camera placement.
function closeToWall(origin,bundles,radius){
  for(const {packet,buildings,vehicles} of bundles){
    const point=ecefToThreeLocal(origin,packet.anchor);
    if(vehicles?.some(car=>vehicleContains(car,point,Math.min(radius,1.3))))return true;
    if(!buildings?.buildings.length)continue;
    const [x,,z]=point;
    for(const building of buildings.buildings)for(const ring of [building.outer,...building.holes]){
      for(let i=0,j=ring.length-1;i<ring.length;j=i++){
        const [ax,,az]=ring[j],dx=ring[i][0]-ax,dz=ring[i][2]-az;
        const t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz||1)));
        if((ax+t*dx-x)**2+(az+t*dz-z)**2<radius*radius)return true;
      }
    }
  }
  return false;
}

export function spawnOrigins(frame, bundles = [], interior, heading) {
  const offsets = [[0, 0], ...[5, 12, 24].flatMap(distance => DIRECTIONS.map(([x, z]) => [x * distance, z * distance]))];
  function dry(origin,index) {
    for (const { packet, buildings, water } of bundles) {
      const [x, , z] = ecefToThreeLocal(origin, packet.anchor);
      if (overWater(x, z, water)) return false;
      if (buildings?.buildings.some(b => insideBuilding(x,z,b) && !(index===0 && matchesBuildingDoor(b,interior)))) return false;
    }
    return true;
  }
  const clearView=origin=>{
    if(closeToWall(origin,bundles,2.4))return false;
    if(!Number.isFinite(heading))return true;
    const [x,y,z]=ecefToThreeLocal(origin,frame);
    for(const d of [3,6,9]){
      const ahead=threeLocalToEcef([x+Math.sin(heading)*d,y,z-Math.cos(heading)*d],frame);
      if(!dry(ahead,-1)||closeToWall(ahead,bundles,1.52))return false;
    }
    return true;
  };
  const origins=offsets.map(([x,z])=>threeLocalToEcef([x,0,z],frame));
  const available=origins.filter(dry);
  if(available.length){
    const first=available[0];
    const exact=first===origins[0];
    // Refine only a genuinely obstructed opening view. Do not shift a
    // checkpoint or a good address simply to gain a longer sight line.
    if(exact){
      if(interior)return available;
      const front=Number.isFinite(heading)
        ? threeLocalToEcef([Math.sin(heading)*2.65,0,-Math.cos(heading)*2.65],frame):undefined;
      if(!closeToWall(first,bundles,1.1)&&(!front||dry(front,-1)&&!closeToWall(front,bundles,.44)))return available;
    }
    const open=available.filter(clearView);
    if(open.length)return [...open,...available.filter(origin=>!open.includes(origin))];
  }

  // Deep blocks can contain every radial probe. Search actual pavement
  // triangles in the loaded patch, preferring sidewalks over carriageways.
  // MetricPlayer still verifies floor support, slope and capsule clearance.
  const candidates=[];
  for(const {packet,roadSurface} of bundles){
    if(!roadSurface?.walkableIndices?.length)continue;
    const {positions:p,walkableIndices:indices,paintCoordinates:paint}=roadSurface;
    for(let i=0;i<indices.length;i+=3){
      const a=3*indices[i],b=3*indices[i+1],c=3*indices[i+2];
      const mode=paint[a+2];
      const path=mode===ROAD_MATERIAL_MODE.paving||mode===ROAD_MATERIAL_MODE.stoneSetts;
      if(!path&&mode>8&&mode!==ROAD_MATERIAL_MODE.boulevard)continue;
      if(Math.abs((p[b]-p[a])*(p[c+2]-p[a+2])-(p[c]-p[a])*(p[b+2]-p[a+2]))<.24)continue;
      const center=[0,1,2].map(j=>(p[a+j]+p[b+j]+p[c+j])/3);
      const origin=threeLocalToEcef(center,packet.anchor);
      const [x,,z]=ecefToThreeLocal(origin,frame);
      const distance=Math.hypot(x,z);
      if(distance<=75)candidates.push({origin,score:distance+(path?0:12)});
    }
  }
  candidates.sort((a,b)=>a.score-b.score);
  const clear=[];
  for(const {origin} of candidates.slice(0,256)){
    if(!dry(origin,-1))continue;
    if(clearView(origin))clear.push(origin);
    else if(available.length<24)available.push(origin);
    if(clear.length===24)break;
  }
  return [...clear,...available];
}
