import { blocksStairClearance, extraDoorClearances } from './interior-stairs.mjs';

import { FIXTURES, roomFixtures, roomProgram } from './room-kits.mjs';

const PROP = Object.freeze({
  ...FIXTURES,
  crate: { size: [.64,.43,.48], label: 'la caisse', search: true },
  box: { size: [.48,.30,.42], label: 'le carton', search: true },
  chair: { size: [.46,.47,.68], label: 'la chaise', search: false },
  bag: { size: [.43,.25,.34], label: 'le sac', search: true },
  stool: { size: [.40,.40,.42], label: 'le tabouret', search: false },
  paper: { size: [.42,.014,.30], label: 'les papiers', litter: true },
  flashlight: { size: [.28,.095,.095], label: 'la lampe torche' },
});

export { PROP };

export function shelterPlacement(building, {at,width,floor,stairClearance,inside,lane}) {
  const origin=at(width/2,floor,0), right=at(width/2+1,floor,0), back=at(width/2,floor,-1);
  const point=(x,z)=>at(width/2+x,floor,-z);
  const extraDoors=extraDoorClearances(building);
  const local=([x,,z])=>[(x-origin[0])*(right[0]-origin[0])+(z-origin[2])*(right[2]-origin[2]),
    (x-origin[0])*(back[0]-origin[0])+(z-origin[2])*(back[2]-origin[2])];
  const fits=(x,z,rx,rz)=>{
    if (z-rz<.32 || z-rz<1.6 && Math.abs(x)<width/2+rx+.28) return false;
    if(lane&&x+rx>lane[0]&&x-rx<lane[2]&&z+rz>lane[1]&&z-rz<lane[3])return false;
    if(extraDoors.length){
      const [gx,,gz]=point(x,z);
      if(extraDoors.some(door=>door.includes(gx,gz,Math.hypot(rx,rz))))return false;
    }
    const corners=[[-rx,-rz],[-rx,rz],[rx,rz],[rx,-rz]].map(([u,v])=>point(x+u,z+v));
    return !(stairClearance&&blocksStairClearance(stairClearance,corners)) && [-rx,0,rx].every(u=>[-rz,0,rz].every(v=>{
      const [a,,b]=point(x+u,z+v);
      return inside(a,b,building);
    }));
  };
  return {origin,right,point,local,fits};
}

export function shelterLayout(building, {at,width,floor,stair,inside,lane}) {
  const program=roomProgram(building);
  if(!program)return null;
  const stairClearance=stair?.clearance;
  const placement=shelterPlacement(building,{at,width,floor,stairClearance,inside,lane});
  const {origin,right,point,local,fits}=placement;
  const yaw=Math.atan2(-(right[2]-origin[2]),right[0]-origin[0]);
  if(program!=='apartment'){
    const items=roomFixtures(program,placement,yaw,PROP);
    return items.length?{program,azimuth:yaw,items,stairClearance}:null;
  }
  const bounds=building.outer.map(local);
  const x=bounds.map(p=>p[0]), z=bounds.map(p=>p[1]);
  const options=[];
  for (let a=Math.ceil(Math.max(-14,Math.min(...x))*2);a<=Math.min(14,Math.max(...x))*2;a++) {
    for (let b=2;b<=Math.min(16,Math.max(...z))*2;b++) options.push([a*.5,b*.5]);
  }
  options.sort((a,b)=>Math.hypot(a[0],a[1]-3.2)-Math.hypot(b[0],b[1]-3.2));
  const camp=options.find(([x,z])=>fits(x,z,.94,.83));
  if (!camp) return null;
  const placements=[['box',camp[0]-.43,camp[1]-.12],['chair',camp[0]+.43,camp[1]+.05]];
  const kinds=['crate','bag','stool','box','chair','bag'];
  // Scatter clutter away from the mat and the centre aisle. Prefer edges
  // without moving the two mission items or changing their save slots.
  const scattered=options.filter(([x,z])=>Math.abs(x)>1.35&&Math.hypot(x-camp[0],z-camp[1])>=2.15);
  for (const [x,z] of [...scattered,...options]) {
    if (!kinds.length) break;
    if (z>camp[1]&&z<camp[1]+4.3&&Math.abs(x-camp[0])<2.1)continue;
    if (Math.hypot(x-camp[0],z-camp[1])<1.65 || placements.some(([,px,pz])=>Math.hypot(x-px,z-pz)<.98)) continue;
    if (kinds.length<=4&&placements.some(([,px,pz])=>Math.hypot(x-px,z-pz)<1.76))continue;
    if (fits(x,z,.43,.43)) placements.push([kinds.shift(),x,z]);
  }
  const azimuth=yaw;
  const litter=placements.slice(0,4).flatMap(([,x,z])=>fits(x+.31,z+.32,.19,.15) ? [['paper',x+.31,z+.32]] : []);
  const items=[...placements,...litter].map(([kind,x,z],i)=>({kind,position:point(x,z),yaw:azimuth+((i*17%11)-5)*.084}));
  if(building.typology==='apartment')items.push(...roomFixtures(program,placement,yaw,PROP,items));
  return {program,camp:point(...camp),azimuth,items,stairClearance};
}
