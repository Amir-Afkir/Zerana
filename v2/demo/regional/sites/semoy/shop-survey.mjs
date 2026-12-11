import { geodeticToEcef } from '../../../../src/geo/ecef.ts';
import { geodeticDegrees } from '../../../../src/geo/geodetic.ts';
import { ecefToThreeLocal } from '../../../../src/geo/three-frame.ts';
import defaultSurvey from './shop-survey.json';

export const SEMOY_SHOP_REVISION='semoy-place-shop-v2';
export { defaultSurvey as semoyShopSurvey };

// Approximate architectural survey from the street views and the two IGN
// height grids. Stations are metres east and north of the reference below.
const origin=[1.94936,47.932035];
const ecef=(east,north)=>geodeticToEcef(geodeticDegrees(origin[0]+east/74600,origin[1]+north/111200,0));
const samples=[ecef(0,0),ecef(1,0),ecef(0,1)];


export function semoyShopPart(id, survey=defaultSurvey){
  const feature=/^mapbox\.mapbox-streets-v8\/building\/(\d+)\//.exec(id)?.[1];
  return feature&&Object.hasOwn(survey.parts,feature)?survey.parts[feature]:undefined;
}

export function semoyStorefrontCategory(id){
  if(semoyShopPart(id)?.datum)return 'grocer';
  if(/^mapbox\.mapbox-streets-v8\/building\/345781527\//.test(id))return 'bakery';
}

function bounded(value,min,max){return Number.isFinite(value)&&value>=min&&value<=max;}
const tuple=(value,size)=>Array.isArray(value)&&value.length===size&&value.every(Number.isFinite);

export function validSemoyShopSurvey(plan){
  if(plan?.version!==1||!plan.height||!plan.roof||!plan.parts)return false;
  const {height:{eave,podium,rise},roof:{front,ridge,rear,west,returnRidge,inner,east,hipStart},parts}=plan;
  if(!bounded(podium,2.7,4.2)||!bounded(eave,podium+2.55,9)||!bounded(rise,1.8,6)||
     !bounded(front,14.4,15.28)||!bounded(ridge,21.1,24.5)||!bounded(rear,ridge+2.5,29)||
     !bounded(west,6.6,7.3)||!bounded(returnRidge,10.3,14.2)||!bounded(inner,returnRidge+1.4,18)||
     !bounded(hipStart,26.8,28.5)||!bounded(east,30.1,31.2))return false;
  const keys=Object.keys(defaultSurvey.parts);
  const shape=parts['345781177'];
  return Boolean(shape?.dormers?.[0]&&shape?.windows?.[4]?.[0]?.[4]&&shape?.windows?.[4]?.[1])&&
    Object.keys(parts).length===keys.length&&keys.every(id=>{
    const part=parts[id];
    if(!part||!tuple(part.start,2)||!tuple(part.end,2)||part.corner&&!tuple(part.corner,2)||
      !Array.isArray(part.dormers)||part.dormers.length>3||!Array.isArray(part.lights)||part.lights.length>4||
      !part.lights.every(light=>tuple(light,4)&&bounded(light[2],.3,2)&&bounded(light[3],.3,2))||
      !part.windows||!Array.isArray(part.outline)||part.outline.length<3||part.outline.length>16||
      !part.outline.every(point=>tuple(point,2)&&bounded(point[0],0,40)&&bounded(point[1],0,45)))return false;
    return part.dormers.every(d=>d&&bounded(d.x,8,28)&&bounded(d.width,.85,3.8)&&
      bounded(d.north,15.55,19.5)&&bounded(d.depth,1.2,ridge-d.north)&&bounded(d.head,1.9,3.8))&&
      Object.values(part.windows).every(rows=>Array.isArray(rows)&&rows.length<=7&&rows.every(row=>
        Array.isArray(row)&&row.length>=4&&row.length<=5&&row.slice(0,4).every(Number.isFinite)&&
        bounded(row[1],.45,3)&&bounded(row[2],0,1.5)&&bounded(row[3],row[2]+.6,eave-podium-.04)&&
        (row.length===4||tuple(row[4],2)&&bounded(row[4][0],1,4)&&bounded(row[4][1],.3,1.8))));
  });
}

export function semoyShopFrame(anchor){
  const [origin,east,north]=samples.map(point=>ecefToThreeLocal(point,anchor));
  const ex=east[0]-origin[0], ez=east[2]-origin[2], nx=north[0]-origin[0], nz=north[2]-origin[2];
  const determinant=ex*nz-ez*nx;
  return {
    project([x,,z]){
      const dx=x-origin[0],dz=z-origin[2];
      return [(dx*nz-dz*nx)/determinant,(ex*dz-ez*dx)/determinant];
    },
    at([x,n],y){return [origin[0]+ex*x+nx*n,y,origin[2]+ez*x+nz*n];},
  };
}

function nearestStation(outline, [x,n]){
  let nearest=1, station;
  for(const [index,[a,b]] of outline.entries()){
    const [c,d]=outline[(index+1)%outline.length], dx=c-a,dn=d-b;
    const length=dx*dx+dn*dn;
    if(length<.01)continue;
    const t=Math.max(0,Math.min(1,((x-a)*dx+(n-b)*dn)/length));
    const distance=Math.hypot(x-a-dx*t,n-b-dn*t);
    if(distance<nearest){nearest=distance;station=[index,t];}
  }
  return station;
}

/** Use the existing stepped volume for walls, interior slabs and collisions. */
export function semoyShopVolume(building,anchor,datum,survey=defaultSurvey){
  const part=semoyShopPart(building.id,survey);
  if(!part||building.minHeightMeters!==undefined||building.holes.length)return building;
  const frame=semoyShopFrame(anchor), outline=building.outer.map(frame.project);
  const winding=outline.reduce((sum,[x,n],index)=>{
    const [nextX,nextN]=outline[(index+1)%outline.length];
    return sum+x*nextN-nextX*n;
  },0);
  const [start,end]=(winding<0?[part.start,part.end]:[part.end,part.start]).map(point=>nearestStation(outline,point));
  if(!start||!end||start[0]===end[0])return building;
  const siteFloor=datum??building.baseY+(part.datum ? 0 : .22);
  const eave=siteFloor+survey.height.eave, podium=siteFloor+survey.height.podium;
  const corner=part.corner&&frame.at(part.corner,0);
  const fraction=(axis,value)=>{
    const values=building.outer.map(point=>point[axis]);
    const min=Math.min(...values), max=Math.max(...values);
    return (value-min)/(max-min);
  };
  return {...building,height:eave-building.baseY,floors:2,roofHeight:survey.height.rise,
    roofStyle:'gable',roofDirectionDegrees:180,roofAuthority:'estimated',roofFitted:true,
    roofWings:undefined,roofSection:undefined,roofProfile:undefined,
    storeyStep:{start,end,height:podium-building.baseY,...(corner?{corner:[fraction(0,corner[0]),fraction(2,corner[2])]}:{})},
    wallMaterial:'plaster',wallColor:0xe9e5d9,trimColor:0xd9d6cb,roofMaterial:'slate',roofColor:0x46525b};
}

export function applySemoyShopSurvey(packet,anchor){
  if(!packet?.buildings.some(building=>semoyShopPart(building.id)))return packet;
  const datum=packet.buildings.find(building=>semoyShopPart(building.id)?.datum)?.baseY;
  return {...packet,buildings:packet.buildings.map(building=>semoyShopVolume(building,anchor,datum))};
}
