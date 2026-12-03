import { fraction } from '../../src/generation/roads/exact.ts';
import { sampleTerrainPoint } from '../../src/generation/terrain/surface-query.ts';
import { districtApproach, districtMapPoint } from './district-paving.mjs';

const SAMPLE_SCALE=2**48;
const HALF_WALL=.19;

/** Surveyed vegetation is preserved. Estimated hedges also leave room for
 * the entrance chosen by the building generator, including wide garage bays. */
export function clearHedgeEntrances(furnishings,doors) {
  if (!doors.length) return furnishings;
  return furnishings.filter(item=>{
    if(item.kind!=='hedge'||item.origin!=='inferred'||!item.id.startsWith('mapped/hedge/parcel-hedge/'))return true;
    const [x,y,z]=item.position;
    const sin=Math.sin(item.bearingRad),cos=Math.cos(item.bearingRad);
    return !doors.some(({hinge,dx,dz,width,floor,loading})=>{
      if (y>floor+1.5||y+item.heightMeters<floor-.2) return false;
      const rx=x-hinge[0], rz=z-hinge[2];
      const along=rx*dx+rz*dz-width*.5;
      const outward=rx*dz-rz*dx;
      const lengthAlong=Math.abs(dx*sin+dz*cos),widthAlong=Math.abs(dx*cos-dz*sin);
      const halfAcross=(lengthAlong*item.lengthMeters+widthAlong*item.widthMeters)*.5;
      const halfDepth=(lengthAlong*item.widthMeters+widthAlong*item.lengthMeters)*.5;
      return outward+halfDepth>.08&&outward-halfDepth<(loading?9:5.8)&&Math.abs(along)<width*.5+.17+halfAcross;
    });
  });
}

/** Reuse the same street edge and threshold as the paving mask. Reserve every
 * opening along this facade before fitting any stonework or planting. */
export function districtGarden(terrain,building,approaches,seed) {
  const entrance=approaches.find(approach=>!approach.garage);
  if (!entrance || building.kind!=='residential' || seed%5===0) return [];
  const {edge,outward}=entrance;
  const {distance}=districtApproach(terrain,entrance);
  if (distance<1.38 || distance>6 || edge.length<3.25 || edge.partyWall) return [];
  const setback=Math.min(2.15,(distance-.32)*.74);
  const station=([x,,z])=>(x-edge.a[0])*edge.dx+(z-edge.a[2])*edge.dz;
  const gaps=approaches.filter(approach=>approach.edge.index===edge.index).map(approach=>{
    const center=station(approach.center);
    const radius=approach.width*.5+(approach.garage?.62:.52);
    return [center-radius,center+radius];
  }).sort((a,b)=>a[0]-b[0]);
  gaps.push([edge.length-.40,edge.length]);
  const scale=2**terrain.id.level;
  const {x,y}=terrain.id;
  const point=(along,away)=>{
    const p=[edge.a[0]+edge.dx*along+outward[0]*away,edge.a[1],edge.a[2]+edge.dz*along+outward[1]*away];
    const [u,v]=districtMapPoint(terrain,p);
    if (u*scale<x || u*scale>x+1 || v*scale<y || v*scale>y+1) return null;
    return [p[0],sampleTerrainPoint({
      u:fraction(Math.round(u*SAMPLE_SCALE),SAMPLE_SCALE),
      v:fraction(Math.round(v*SAMPLE_SCALE),SAMPLE_SCALE),
    },terrain)[1],p[2]];
  };
  const walls=[];
  let start=.40;
  for (const [gapStart,gapEnd] of gaps) {
    const end=Math.min(edge.length-.40,gapStart);
    if (end-start>=.92) {
      const front=setback+HALF_WALL,back=setback-HALF_WALL;
      const corners=[point(start,front),point(end,front),point(end,back),point(start,back)];
      const line=[point(start,setback),point(end,setback)];
      if (corners.every(Boolean) && line.every(Boolean)) {
        const height=.55+((seed>>>12)%23)*.01;
        const length=end-start;
        const bedWidth=Math.min(2.4,length-.16);
        const center=(start+end)*.5;
        const plant=length>1.3 && point(center,back-.32);
        const bed=plant && [point(center-bedWidth*.5,back-.31),point(center+bedWidth*.5,back-.31)];
        walls.push({corners,line,outward,height,seed,bed:bed&&bed.every(Boolean)?bed:null,
          plant:plant?{kind:'hedge',position:plant,bearingRad:Math.atan2(-edge.dz,edge.dx),
            widthMeters:bedWidth,heightMeters:.81+((seed>>>17)%45)*.01,lengthMeters:.75}:null});
      }
    }
    start=Math.max(start,gapEnd);
  }
  return walls;
}

/** Move an older checkpoint just clear of a boundary added in this revision. */
export function gardenArrival(walls, foot) {
  for (const {line:[a,b],outward,height} of walls) {
    if (foot[1]>Math.max(a[1],b[1])+height+.04) continue;
    const dx=b[0]-a[0],dz=b[2]-a[2],length=Math.hypot(dx,dz);
    const x=foot[0]-a[0],z=foot[2]-a[2],along=(x*dx+z*dz)/length,across=x*outward[0]+z*outward[1];
    if (along<-.35 || along>length+.35 || Math.abs(across)>HALF_WALL+.35) continue;
    const near=across<0 ? -1 : 1;
    return [near,-near].map(side=>{
      const shift=side*(HALF_WALL+.47)-across;
      return [foot[0]+outward[0]*shift,foot[1],foot[2]+outward[1]*shift];
    });
  }
  return null;
}
