import { ecefToGeodetic } from '../../src/geo/ecef.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { frameTransform, transformDirection } from '../../src/geo/floating-origin.ts';
import { threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { add, scale, cross, dot } from '../../src/physics/geometry.ts';
import { MercatorCellScheme } from '../../src/geo/mercator-cell-scheme.ts';
import { LAND_SURFACE_IDS as S } from '../../src/generation/environment/land-cover.ts';

const scheme=new MercatorCellScheme();
const degrees=180/Math.PI;
const horizontal=heading=>[Math.sin(heading),0,-Math.cos(heading)];
const vertical=[0,1,0];
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b));

export function savedCar({id,pose,anchor,fuel,condition,cargo,battery,tyres}){
  const at=ecefToGeodetic(threeLocalToEcef(pose.position,anchor));
  const transform=frameTransform(anchor,createGeoAnchor(at));
  const forward=transformDirection(pose.forward,transform),right=transformDirection(pose.right,transform);
  const heading=Math.atan2(forward[0],-forward[2]);
  const flatRight=cross(vertical,horizontal(heading));
  const roll=Math.atan2(dot(right,cross(forward,flatRight)),dot(right,flatRight));
  return {id,body:pose.body,lon:at.longitudeRad*degrees,lat:at.latitudeRad*degrees,alt:at.ellipsoidHeightMeters,
    heading,tilt:Math.asin(clamp(forward[1],-1,1)),roll,fuel,condition,...(cargo?{cargo,battery,tyres}:{})};
}

export function restoredCar(row,level){
  const {id,body,lon,lat,alt,heading,tilt,roll,fuel,condition}=row;
  const point=geodeticDegrees(lon,lat,alt);
  const flat=horizontal(heading),flatRight=cross(vertical,flat);
  const forward=add(scale(flat,Math.cos(tilt)),scale(vertical,Math.sin(tilt)));
  const right=add(scale(flatRight,Math.cos(roll)),scale(cross(forward,flatRight),Math.sin(roll)));
  const pose={position:[0,0,0],right,up:cross(forward,right),forward,body,seed:Number(id.split(':')[1])};
  return {id,anchor:createGeoAnchor(point),key:scheme.getStableKey(scheme.getCellAt(point,level)),pose,fuel,condition,...(row.cargo?{cargo:row.cargo,battery:row.battery??1,tyres:row.tyres??1}:{})};
}

export function roadGrip(point,level,records){
  const {id,fractionX:x,fractionY:y}=scheme.locate(point,level);
  const record=records.get(scheme.getStableKey(id))?.road;
  if(!record)return 1;
  const terrain=record.bundle.landCover;
  if(!terrain)return 1;
  const {size,materialIds}=terrain;
  const surface=materialIds[(size-1-Math.floor(y*size))*size+Math.floor(x*size)];
  if([S.ASPHALT,S.CONCRETE,S.HARDSCAPE].includes(surface))return 1;
  // Land cover describes the base under road overlays. Give actual asphalt
  // priority over the underlying grass or soil. Sample at 5 Hz while driving.
  const mesh=record.packet;
  if(mesh){
    const {indices,uvs,paintCoordinates:paint}=mesh;
    const side=(a,b)=>(uvs[b]-uvs[a])*(1-y-uvs[a+1])-(uvs[b+1]-uvs[a+1])*(x-uvs[a]);
    for(let i=0;i<indices.length;i+=3){
      const a=indices[i]*2,b=indices[i+1]*2,c=indices[i+2]*2;
      if(x<Math.min(uvs[a],uvs[b],uvs[c])||x>Math.max(uvs[a],uvs[b],uvs[c])||
         1-y<Math.min(uvs[a+1],uvs[b+1],uvs[c+1])||1-y>Math.max(uvs[a+1],uvs[b+1],uvs[c+1]))continue;
      const p=side(a,b),q=side(b,c),r=side(c,a);
      if(Math.min(p,q,r)<0&&Math.max(p,q,r)>0)continue;
      const mode=paint[indices[i]*3+2];
      if([9,14,16,17].includes(mode))return .58;
      return [8,10,11,20,21].includes(mode) ? .84 : 1;
    }
  }
  if([S.ICE,S.SNOW].includes(surface))return .39;
  if([S.SAND,S.WETLAND,S.DIRT,S.WET_SAND].includes(surface))return .51;
  if([S.GRASS,S.GRAVEL,S.SCRUB,S.WOOD].includes(surface))return .72;
  return 1;
}

export function updateCondition(car,before,after,blocked,dt){
  const distance=(Math.abs(before)+Math.abs(after))*dt*.5;
  car.fuel=Math.max(0,car.fuel-distance/12500);
  if(blocked==='obstacle'&&Math.abs(before)>3){
    car.condition=Math.max(0,car.condition-Math.min(.45,(Math.abs(before)-3)**2*.0024));
  }
}
