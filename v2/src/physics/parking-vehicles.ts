import type { CurbBay } from '../generation/dressing/curb-bays.js';
import { buildingSeed } from '../generation/buildings/model.js';
import type { BuildingPacket } from '../generation/buildings/model.js';
import { PARKING_PAINT } from '../generation/environment/parking-layout.js';
import { LAND_SURFACE_IDS } from '../generation/environment/land-cover.js';
import type { LandCoverTexture } from '../generation/environment/land-cover.js';
import type { TerrainCellPacket } from '../generation/terrain/terrain-builder.js';
import { sampleTerrainGrid } from '../generation/terrain/surface-query.js';
import { DISTRICT_GRID } from '../generation/buildings/synthetic.js';
import { metricAt } from '../generation/roads/footprint.js';
import { DEFAULT_ROAD_WIDTHS } from '../generation/roads/surface-style.js';
import { ROAD_SIDEWALK_WIDTH_METERS } from '../generation/roads/street-layout.js';
import { buildingOccupies } from '../generation/dressing/street-greenery.js';
import { add, cross, dot, rayTriangle, scale, sub, unit } from './geometry.js';
import type { TriangleIndex } from './geometry.js';
import type { Vec3 } from '../geo/linear.js';

const PAVING = new Set<number>([LAND_SURFACE_IDS.ASPHALT, LAND_SURFACE_IDS.CONCRETE, LAND_SURFACE_IDS.PAVERS]);
export const TYRE_RADIUS = .305;
export const PARKED_VEHICLES = Object.freeze({ maxPerCell: 6, trianglesPerVehicle: 32 });

export const VEHICLE_BODY = {
  cab: { width: 1.83, length: 4.65, roof: 1.53, wheelbase: 2.82, rearGlass: -1.62 },
  wreck: { width: 1.76, length: 4.12, roof: 1.47, wheelbase: 2.53, rearGlass: -1.53 },
  delivery: { width: 2.16, length: 6.25, roof: 3.04, wheelbase: 3.84, rearGlass: -3.08 },
  ambulance: { width: 2.18, length: 6.08, roof: 2.84, wheelbase: 3.68, rearGlass: -3.01 },
  bus: { width: 2.51, length: 10.3, roof: 3.24, wheelbase: 6.03, rearGlass: -5.08 },
  hatchback: { width: 1.76, length: 4.12, roof: 1.47, wheelbase: 2.53, rearGlass: -1.53 },
  estate: { width: 1.82, length: 4.46, roof: 1.55, wheelbase: 2.72, rearGlass: -1.89 },
} as const;
export type VehicleBody = keyof typeof VEHICLE_BODY;
export const passengerVehicle = (body:VehicleBody):boolean =>
  body==='estate'||body==='hatchback'||body==='cab';

type Coord = readonly [number, number];
type Entrance = { readonly hinge: Vec3; readonly dx: number; readonly dz: number; readonly width: number };
type Options = {
  readonly ground?: TriangleIndex;
  readonly buildings?: BuildingPacket['buildings'];
  readonly entrances?: readonly Entrance[];
  readonly obstacles?: readonly Vec3[];
};
export interface ParkedVehicle {
  readonly seed: number;
  readonly body: VehicleBody;
  readonly suspension?: readonly number[];
  readonly position: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly forward: Vec3;
}

function bayCoordinates(row: Float32Array): ((s:number,t:number)=>Coord) | undefined {
  const [offsetS, a, b,, offsetT, c, d]=row;
  const determinant=a!*d!-b!*c!;
  if(Math.abs(determinant)<1)return undefined;
  return (s,t)=>[((s-offsetS!)*d!-(t-offsetT!)*b!)/determinant,
    ((t-offsetT!)*a!-(s-offsetS!)*c!)/determinant];
}

function surfacePoint(terrain:TerrainCellPacket, [u,v]:Coord, ground?: TriangleIndex): Vec3 | undefined {
  const n=terrain.subdivisions;
  const at=sampleTerrainGrid(u*n,(1-v)*n,terrain);
  if(terrain.wallStart===undefined)return at;
  if(!ground)return undefined;
  const [x,y,z]=at, top=y+.6;
  const triangles=ground.query({min:[x-.001,y-.6,z-.001],max:[x+.001,top,z+.001]});
  let distance=Infinity;
  for(const triangle of triangles){
    const [nx,ny,nz]=cross(sub(triangle.b,triangle.a),sub(triangle.c,triangle.a));
    if(ny<=Math.hypot(nx,nz))continue;
    const height=rayTriangle([x,top,z],[0,-1,0],triangle,1e-5);
    if(height!==null)distance=Math.min(distance,height);
  }
  return distance<=1.2 ? [x,top-distance,z] : undefined;
}

function groundFrame(points:readonly Vec3[], body:VehicleBody): Omit<ParkedVehicle,'body'|'seed'> | undefined {
  const [rearLeft,rearRight,frontLeft,frontRight]=points as readonly [Vec3,Vec3,Vec3,Vec3];
  const front=scale(add(frontLeft,frontRight),.5), rear=scale(add(rearLeft,rearRight),.5);
  const along=sub(front,rear), lateral=add(sub(frontRight,frontLeft),sub(rearRight,rearLeft));
  const uneven=Math.abs((frontRight[1]-frontLeft[1])-(rearRight[1]-rearLeft[1]));
  const {wheelbase,width}=VEHICLE_BODY[body];
  if(uneven>.15||Math.abs(along[1])>wheelbase*.17||Math.abs(lateral[1])>.47||
    Math.hypot(...along)<wheelbase*.75||Math.hypot(...lateral)<width)return undefined;
  const forward=unit(along), normal=cross(forward,lateral);
  const up=unit(scale(normal,Math.sign(normal[1])));
  const right=cross(up,forward);
  // Fit the chassis to both axles and seat it on the higher contacts.
  // The earlier unevenness limit keeps the other tyres close to the ground.
  const position=add(scale(add(front,rear),.5),scale(up,uneven*.25));
  return {position,right,up,forward};
}

/** Reuse the exact rows drawn on the terrain, with one owner for each
 * complete footprint. The central axes are stable through origin rebases. */
export function parkedVehicles(terrain:TerrainCellPacket, cover:LandCoverTexture | undefined, options:Options = {}): ParkedVehicle[] {
  const paint=cover?.parkingPaint;
  if(!paint?.length || !cover)return [];
  const {id}=terrain, {size}=cover;
  const worldScale=2**id.level, pitch=PARKING_PAINT.bayWidth;
  const pad=.55;
  const output:ParkedVehicle[]=[];
  const paved=([u,v]:Coord)=>u>0&&u<1&&v>0&&v<1&&
    PAVING.has(cover.materialIds[Math.floor((1-v)*size)*size+Math.floor(u*size)]!);
  for(let i=0;i<paint.length;i+=PARKING_PAINT.valuesPerRow){
    const row=paint.subarray(i,i+PARKING_PAINT.valuesPerRow), at=bayCoordinates(row);
    if(!at)continue;
    for(let s=pitch*.5;s<row[3]!;s+=pitch){
      const t=row[7]!*.5, [u,v]=at(s,t);
      if(u<=0||u>=1||v<=0||v>=1)continue;
      const seed=buildingSeed(`${Math.round((id.x+u)/worldScale*2**31)}/${Math.round((id.y+1-v)/worldScale*2**31)}`);
      if(seed%100>=38)continue;
      const body=(seed>>>9)%4===0 ? 'estate' : 'hatchback';
      const {width,length,wheelbase}=VEHICLE_BODY[body], halfWidth=width*.5, halfLength=length*.5;
      const inside=([x,y]:Coord)=>x>0&&x<1&&y>0&&y<1;
      // Leave space to recover an older checkpoint alongside a solid prop.
      if(![-1,1].every(side=>[-1,1].every(end=>inside(at(s+side*(halfWidth+pad),t+end*(halfLength+pad))))))continue;
      const corners=[at(s-halfWidth,t-halfLength),at(s-halfWidth,t+halfLength),
        at(s+halfWidth,t+halfLength),at(s+halfWidth,t-halfLength)];
      if(!paved([u,v])||!corners.every(paved))continue;
      const sign=(seed>>>18)&1 ? 1 : -1;
      const axle=wheelbase*.5*sign, track=halfWidth-.14;
      const wheels=[at(s-track,t-axle),at(s+track,t-axle),at(s-track,t+axle),at(s+track,t+axle)]
        .map(p=>surfacePoint(terrain,p,options.ground));
      if(!wheels.every((point):point is Vec3=>point!==undefined))continue;
      const frame=groundFrame(wheels,body);
      if(!frame)continue;
      const entry:ParkedVehicle={body,seed,...frame};
      const samples=[frame.position,...[-1,0,1].flatMap(a=>[-1,1].map(b=>vehiclePoint(entry,[a*halfWidth,0,b*halfLength])))];
      if(options.buildings?.some(b=>b.minHeightMeters===undefined&&samples.some(p=>buildingOccupies(p,.43,b))))continue;
      if(options.entrances?.some(({hinge,dx,dz,width})=>samples.some(p=>{
        const x=p[0]-hinge[0],z=p[2]-hinge[2];
        const forward=x*dz-z*dx, across=x*dx+z*dz;
        return Math.abs(p[1]-hinge[1])<2 && forward>-.3&&forward<3.6&&across>-.52&&across<width+.52;
      })))continue;
      if(options.obstacles?.some(p=>vehicleContains(entry,p,.25)))continue;
      output.push(entry);
      if(output.length===PARKED_VEHICLES.maxPerCell)return output;
    }
  }
  return output;
}

export function vehiclePoint(vehicle:ParkedVehicle,[x,y,z]:Vec3):Vec3 {
  return add(vehicle.position,add(scale(vehicle.right,x),add(scale(vehicle.up,y),scale(vehicle.forward,z))));
}

export function vehicleContains(vehicle:ParkedVehicle, point:Vec3, clearance:number):boolean {
  const local=sub(point,vehicle.position), {width,length,roof}=VEHICLE_BODY[vehicle.body];
  const height=dot(local,vehicle.up);
  return height>-.75 && height<roof+.12 && Math.abs(dot(local,vehicle.right))<width*.5+clearance &&
    Math.abs(dot(local,vehicle.forward))<length*.5+clearance;
}

/** A few parallel bays in the procedural district's setback between the sidewalk
 * and its parcels. The grid supports one stable car identity across terrain cells. */
export function districtParkedVehicles(terrain:TerrainCellPacket, options:Options = {}):ParkedVehicle[] {
  const {id}=terrain, {sourceLevel,extent,step,arterialStep}=DISTRICT_GRID;
  const period=extent*2**sourceLevel, span=period/2**id.level, west=id.x*span, north=id.y*span;
  const [east,south]=metricAt([(id.x+.5)/2**id.level,(id.y+.5)/2**id.level]);
  const unitX=east/period, unitY=south/period;
  const vehicles:ParkedVehicle[]=[];
  if(step*unitX<46 || step*unitY<46)return vehicles;
  for(let y=Math.floor(north/step)*step;y<=north+span+step;y+=step){
    if(y%arterialStep===0)continue;
    for(let x=Math.floor(west/step)*step;x<west+span;x+=step){
      const seed=buildingSeed(`district-parking/${x}/${y}`);
      if((seed>>>25)%3!==0)continue;
      const side=(seed>>>22)&1 ? 1 : -1;
      const setback=(DEFAULT_ROAD_WIDTHS.STREET??5.5)/2+ROAD_SIDEWALK_WIDTH_METERS+.99;
      const line=y+side*setback/unitY;
      if(line<=north||line>=north+span)continue;
      const body=(seed>>>9)%4===0 ? 'estate' : 'hatchback';
      const {width,length,wheelbase}=VEHICLE_BODY[body];
      const bays=[.175,.32,.49,.665,.83];
      for(let i=0;i<bays.length;i++){
        const center=x+step*bays[(i+(seed>>>5))%bays.length]!;
        const at=(dx:number,dy:number):Coord=>[(center+dx/unitX-west)/span,1-(line+dy/unitY-north)/span];
        const box=[-length/2,length/2].flatMap(a=>[-width/2,width/2].map(b=>at(a,b)));
        if(!box.every(([u,v])=>u>0&&v>0&&u<1&&v<1))continue;
        const wheels=[-1,1].flatMap(axle=>[-1,1].map(track=>surfacePoint(terrain,
          at(axle*side*wheelbase/2,track*width*.39),options.ground)));
        if(!wheels.every((point):point is Vec3=>point!==undefined))continue;
        const frame=groundFrame(wheels,body);
        if(!frame)continue;
        const car:ParkedVehicle={...frame,seed,body};
        const samples=[car.position,...box.map(p=>surfacePoint(terrain,p,options.ground)).filter((p):p is Vec3=>Boolean(p))];
        if(options.buildings?.some(b=>samples.some(p=>buildingOccupies(p,.32,b))) ||
          options.obstacles?.some(p=>vehicleContains(car,p,.4)))continue;
        if(options.entrances?.some(({hinge,dx,dz,width})=>samples.some(p=>{
          const x=p[0]-hinge[0],z=p[2]-hinge[2];
          const ahead=x*dz-z*dx, across=x*dx+z*dz;
          return ahead>-.3&&ahead<4&&across>-.45&&across<width+.45;
        })))continue;
        vehicles.push(car);
        if(vehicles.length>=PARKED_VEHICLES.maxPerCell)return vehicles;
        break;
      }
    }
  }
  return vehicles;
}

export function vehicleArrival(vehicles:readonly ParkedVehicle[], foot:Vec3):Vec3[] | undefined {
  const vehicle=vehicles.find(entry=>vehicleContains(entry,foot,.35));
  if(!vehicle)return undefined;
  const {width,length}=VEHICLE_BODY[vehicle.body], delta=sub(foot,vehicle.position);
  const x=dot(delta,vehicle.right),z=dot(delta,vehicle.forward);
  const side=Math.sign(x)||1, end=Math.sign(z)||1;
  const exits:Vec3[]=[[side*(width*.5+.48),0,z],[-side*(width*.5+.48),0,z],
    [x,0,end*(length*.5+.48)],[x,0,-end*(length*.5+.48)]];
  return exits.map(point=>vehiclePoint(vehicle,point));
}

export function vehicleSolids(vehicles:readonly ParkedVehicle[]):Vec3[] {
  const solids:Vec3[]=[];
  const shell=(low:Vec3[],top:Vec3[])=>{
    for(let i=0;i<low.length;i++){
      const next=(i+1)%low.length;
      solids.push(low[i]!,low[next]!,top[next]!,low[i]!,top[next]!,top[i]!);
    }
    for(let i=2;i<top.length;i++)solids.push(top[0]!,top[i-1]!,top[i]!);
  };
  for(const vehicle of vehicles) {
    const {width,length,roof,rearGlass}=VEHICLE_BODY[vehicle.body], w=width*.5, l=length*.5;
    const {body}=vehicle;
    if(body==='bus'||body==='delivery'||body==='ambulance'){
      const corners=(height:number)=>([[-w,height,l],[w,height,l],[w,height,-l],[-w,height,-l]] satisfies Vec3[])
        .map(p=>vehiclePoint(vehicle,p));
      shell(corners(.16),corners(roof));
      continue;
    }
    const ring:Coord[]=[[-w+.23,l],[w-.23,l],[w,l-.27],[w,-l+.27],
      [w-.23,-l],[-w+.23,-l],[-w,-l+.27],[-w,l-.27]];
    // A squared-off corner under the wreck's folded hood frees three
    // triangles for the swinging door, within the same collision budget.
    if(body==='wreck')ring.splice(1,2,[w,l]);
    const low=ring.map(([x,z])=>vehiclePoint(vehicle,[x,TYRE_RADIUS*.54,z]));
    const top=ring.map(([x,z])=>vehiclePoint(vehicle,[x*.87,.81,z*.95]));
    if(body==='wreck'){
      const door=(x:number,y:number,z:number)=>vehiclePoint(vehicle,[x,y,z]);
      const a=door(w*.97,.31,.81),b=door(w*.97+.56,.31,-.02);
      const c=door(w*.97+.56,1.37,-.02),d=door(w*.97,1.37,.81);
      solids.push(a,b,c,a,c,d);
    }
    shell(low,top);
    const corners=(x:number,y:number,front:number,rear:number)=>
      ([[-x,y,front],[x,y,front],[x,y,rear],[-x,y,rear]] satisfies Vec3[]).map(p=>vehiclePoint(vehicle,p));
    const cabin=corners(w*.79,.79,1.10,rearGlass);
    shell(cabin,corners(w*.62,roof-.045,.52,rearGlass+.30));
  }
  return solids;
}

/** One complete footprint per owner cell. All four wheels follow the committed
 * terrain, including the cut mesh at shorelines. Overlap checks include bays
 * already populated by explicit parking markings. */
export function addCurbVehicles(vehicles:ParkedVehicle[],bays:readonly CurbBay[],
  terrain:TerrainCellPacket,options:Options):void {
  const {id}=terrain,n=2**id.level;
  const [mx,my]=metricAt([(id.x+.5)/n,(id.y+.5)/n]);
  for(const {body,seed,u,v,heading} of bays){
    if(vehicles.length>=PARKED_VEHICLES.maxPerCell)break;
    const {length,width,wheelbase}=VEHICLE_BODY[body];
    const tx=Math.sin(heading),ty=-Math.cos(heading);
    const uv=(x:number,z:number):Coord=>[u+(ty*x+tx*z)*n/mx,1-v-(-tx*x+ty*z)*n/my];
    const corners=[-1,1].flatMap(a=>[-1,1].map(b=>uv(a*(width*.5+(body==='wreck'?.63:.32)),b*(length*.5+.44))));
    if(corners.some(([s,t])=>s<=0||s>=1||t<=0||t>=1))continue;
    const wheels=[-1,1].flatMap(axle=>[-1,1].map(side=>surfacePoint(terrain,
      uv(side*(width*.5-.14),axle*wheelbase*.5),options.ground)));
    if(!wheels.every((point):point is Vec3=>point!==undefined))continue;
    const frame=groundFrame(wheels,body);
    if(!frame)continue;
    const car={...frame,seed,body};
    if(vehicles.some(other=>{
      const delta=sub(other.position,car.position),size=VEHICLE_BODY[other.body];
      const extent=(p:ParkedVehicle,d:Vec3,w:number,l:number)=>
        (Math.abs(dot(p.right,d))*w+Math.abs(dot(p.forward,d))*l)*.5;
      return other.seed===seed||[car.right,car.forward,other.right,other.forward].every(d=>
        Math.abs(dot(delta,d))<extent(car,d,width,length)+extent(other,d,size.width,size.length)+.7);
    }))continue;
    if(options.obstacles?.some(p=>vehicleContains(car,p,.45)))continue;
    const samples=[car.position,...[-1,0,1].flatMap(a=>[-1,1].map(b=>vehiclePoint(car,[a*width*.5,0,b*length*.5])))];
    if(body==='wreck')samples.push(vehiclePoint(car,[width*.5+.56,0,0]));
    if(options.buildings?.some(b=>b.minHeightMeters===undefined&&samples.some(p=>buildingOccupies(p,.35,b))))continue;
    if(options.entrances?.some(({hinge,dx,dz,width:w})=>samples.some(p=>{
      const x=p[0]-hinge[0],z=p[2]-hinge[2],d=x*dz-z*dx,t=x*dx+z*dz;
      return Math.abs(p[1]-hinge[1])<2&&d>-.3&&d<3.6&&t>-.65&&t<w+.65;
    })))continue;
    vehicles.push(car);
  }
}
