import { SIDEWALK_SCENES } from '../../src/generation/dressing/sidewalk-scenes.ts';
import * as THREE from 'three';
import { cross, rayTriangle, sub } from '../../src/physics/geometry.ts';
import { TRAFFIC_FIXTURES } from '../../src/generation/roads/traffic-layout.ts';

const steel=new THREE.Color(0x696d69), dark=new THREE.Color(0x292d2a);
const zinc=new THREE.Color(0x7d8178), white=new THREE.Color(0xdcd9c8), red=new THREE.Color(0x9e302b);
const stops={
  S:[[.89,1],[.19,1],[0,.85],[0,.59],[.16,.5],[.74,.5],[.89,.38],[.89,.16],[.73,0],[.02,0]],
  T:[[0,1],[1,1],[.52,1],[.52,0]],
  O:[[.23,1],[.77,1],[1,.78],[1,.22],[.77,0],[.23,0],[0,.22],[0,.78],[.23,1]],
  P:[[0,0],[0,1],[.74,1],[.91,.84],[.91,.65],[.74,.52],[0,.52]],
};

/** Metric parts use +Z for the face looking back towards the approach lane. */
export function trafficModelParts(model) {
  const horizontal=model==='signal-horizontal', signal=model.startsWith('signal');
  const height=signal ? horizontal ? 3.55 : 3.23 : 2.42;
  const parts=[];
  const box=(x,y,z,dx,dy,dz,color)=>parts.push([new THREE.BoxGeometry(dx,dy,dz).translate(x,y,z),color]);
  const cylinder=(x,y,z,a,b,h,color,turn=false)=>{
    const body=new THREE.CylinderGeometry(a,b,h,10);
    if(turn)body.rotateX(Math.PI*.5);
    parts.push([body.translate(x,y,z),color]);
  };
  const plate=(points,z,color,back=false)=>{
    const shape=new THREE.Shape(points.map(([x,y])=>new THREE.Vector2(x,y)));
    const geometry=new THREE.ShapeGeometry(shape);
    if(back)geometry.rotateY(Math.PI);
    parts.push([geometry.translate(0,0,z),color]);
  };
  const stroke=([ax,ay],[bx,by],width,depth,z,color)=>{
    const dx=bx-ax,dy=by-ay;
    parts.push([new THREE.BoxGeometry(Math.hypot(dx,dy)+width*.28,width,depth)
      .rotateZ(Math.atan2(dy,dx)).translate((ax+bx)*.5,(ay+by)*.5,z),color]);
  };
  cylinder(0,height*.5,0,signal?.052:.036,signal?.073:.047,height,zinc);
  if(signal){
    cylinder(0,.026,0,.101,.105,.052,steel);
    box(0,.50,.041,.046,.16,.022,dark);
    const x=horizontal?.72:-.09,y=horizontal?3.44:2.99;
    if(horizontal)box(.39,3.54,0,.84,.05,.06,zinc);
    else box(0,2.77,.093,.092,.068,.25,steel);
    box(x,y,.155,horizontal?.88:.293,horizontal?.293:.88,.206,dark);
    const lenses=[0x642e2d,0x765523,0x284736];
    for(let i=0;i<3;i++){
      const ox=x+(horizontal ? (1-i)*.266 : 0),oy=y+(horizontal ? 0 : (1-i)*.266);
      cylinder(ox,oy,.263,.102,.107,.04,steel,true);
      cylinder(ox,oy,.288,.080,.086,.029,new THREE.Color(lenses[i]),true);
      const hood=new THREE.CylinderGeometry(.104,.102,.142,14,1,true,Math.PI*.56,Math.PI*.88);
      hood.rotateX(Math.PI*.5).translate(ox,oy,.306);
      const inner=hood.clone().scale(-1,1,1).translate(2*ox,0,0);
      parts.push([hood,dark],[inner,dark]);
    }
    return parts;
  }
  const japanese=model==='stop-jp', center=2.14;
  const ring=(radius)=>Array.from({length:japanese?3:8},(_,i)=>{
    const angle=(japanese ? -Math.PI*.5 : Math.PI/8)+i*Math.PI*2/(japanese?3:8);
    return [Math.cos(angle)*radius,center+Math.sin(angle)*radius];
  });
  const back=ring(japanese?.43:.385);
  plate(back,.051,steel,true);
  plate(back,.061,steel);
  plate(ring(japanese?.414:.374),.068,white);
  plate(ring(japanese?.382:.335),.074,red);
  box(0,center,.029,.127,.073,.038,steel);
  const textWidth=japanese?.082:.112, heightText=japanese?.103:.172, origin=-(textWidth+.026)*2+.009;
  for(const [i,letter] of Object.keys(stops).entries()){
    const points=stops[letter].map(([x,y])=>[origin+i*(textWidth+.026)+x*textWidth,center-heightText*.5+y*heightText]);
    for(let j=1;j<points.length;j++)stroke(points[j-1],points[j],japanese?.015:.023,.002,.078,white);
  }
  for (const y of [center-.14,center+.14]) cylinder(0,y,.077,.009,.009,.008,steel,true);
  return parts;
}

export function refitStreetFixtures(fixtures, street, doors) {
  return fixtures.flatMap(entry=>{
    const [x,y,z]=entry.position;
    const blocksDoor=doors.some(({hinge,dx,dz,width,floor,loading})=>{
      if(Math.abs(y-floor)>1.2)return false;
      const a=x-hinge[0],b=z-hinge[2], along=a*dx+b*dz, outward=a*dz-b*dx;
      return outward>-.18&&outward<(loading?8:3.3)&&along>-.39&&along<width+.39;
    });
    if(blocksDoor)return [];
    if(!street)return [entry];
    const top=y+.17;
    const nearby=street.query({min:[x-.002,y-.025,z-.002],max:[x+.002,top,z+.002]});
    let height=y;
    for (const triangle of nearby) {
      if(cross(sub(triangle.b,triangle.a),sub(triangle.c,triangle.a))[1]<=0)continue;
      const hit=rayTriangle([x,top,z],[0,-1,0],triangle);
      if(hit!==null)height=Math.max(height,top-hit);
    }
    return [{...entry,position:[x,height,z]}];
  });
}
export const refitTraffic=refitStreetFixtures;

function fixtureSolids(fixtures, sink=.14) {
  const triangles=[];
  for(const {position:[x,y,z],height,halfWidth,radius, bearingRad=0} of fixtures){
    const sin=Math.sin(bearingRad),cos=Math.cos(bearingRad);
    const bottom=[[-halfWidth,-radius],[-halfWidth,radius],[halfWidth,radius],[halfWidth,-radius]]
      .map(([u,v])=>[x+u*cos+v*sin,y-sink,z-u*sin+v*cos]);
    const top=bottom.map(([a,,b])=>[a,y+height,b]);
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      triangles.push(bottom[i],bottom[j],top[j],bottom[i],top[j],top[i]);
    }
  }
  return triangles;
}

export function trafficSolids(fixtures) {
  const radius=TRAFFIC_FIXTURES.postRadius;
  return fixtureSolids(fixtures.map(({position,model})=>({
    position, radius, halfWidth:radius,
    height:model==='signal-horizontal'?3.55:model==='signal'?3.23:2.42,
  })),.05);
}

const cityObstacles={
  ...Object.fromEntries(Object.entries(SIDEWALK_SCENES).map(([kind,[height,width,depth]])=>
    [kind,{height,halfWidth:width/2,radius:depth/2}])),
  'ny-hydrant':{height:.82,halfWidth:.20,radius:.19},
  'ny-newspaper':{height:1,halfWidth:.28,radius:.29},
  'ny-wayfinding':{height:2.77,halfWidth:.055,radius:.055},
  'ny-rack':{height:.97,halfWidth:.35,radius:.05},
};

export function cityStreetObstacles(furnishings,lamps) {
  const boxes=furnishings.flatMap(({kind,position,bearingRad})=>
    Object.hasOwn(cityObstacles,kind)?[{position,bearingRad,...cityObstacles[kind]}]:[]);
  for(const {variant,position} of lamps)
    if(variant==='manhattan')boxes.push({position,height:2.4,halfWidth:.12,radius:.12});
  return boxes;
}

export const cityStreetSolids=fixtureSolids;

export function cityStreetArrival(fixtures,[x,y,z]) {
  for(const {position:[px,py,pz],halfWidth,radius,bearingRad=0} of fixtures){
    if(Math.abs(y-py)>.7)continue;
    const sin=Math.sin(bearingRad),cos=Math.cos(bearingRad),dx=x-px,dz=z-pz;
    const u=dx*cos-dz*sin,v=dx*sin+dz*cos;
    if(Math.abs(u)>halfWidth+.28||Math.abs(v)>radius+.28)continue;
    return [1,-1].map(side=>{
      const shift=(radius+.40)*side-v;
      return [x+sin*shift,y,z+cos*shift];
    });
  }
}

export function trafficArrival(fixtures,[x,y,z]) {
  const fixture=fixtures.find(({position:[px,py,pz]})=>Math.abs(y-py)<.7&&Math.hypot(x-px,z-pz)<.40);
  if(!fixture)return undefined;
  const {position:[px,py,pz],bearingRad}=fixture;
  const dx=Math.sin(bearingRad)*.54,dz=Math.cos(bearingRad)*.54;
  return [[px+dx,py,pz+dz],[px-dx,py,pz-dz]];
}
