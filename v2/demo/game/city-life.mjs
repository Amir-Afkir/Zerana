import { MathUtils } from 'three';
import { ecefToGeodetic, geodeticToEcef } from '../../src/geo/ecef.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { unprojectMercator } from '../../src/geo/mercator.ts';
import { CityCharacter } from './city-character.mjs';
import { cityAxis, cityDistance, cityNodeKey, cityPoint, metricAtPoint, streetSegments } from './city-route.mjs';
import { mapPoint } from './city-play.mjs';
import { vehicleBatch } from '../render/vehicle-models.mjs';

const carLimit=3, walkerLimit=3;
const step=.135;
const tints=[0xc0ad9a,0x9badba,0xb7b9a2,0xa99091];
const up=[0,1,0];
const heading=(a,b)=>{const [x,z]=cityAxis(a,b);return Math.atan2(x,z);};
const yawDelta=(a,b)=>Math.atan2(Math.sin(b-a),Math.cos(b-a));

function laterally(point,yaw,distance) {
  const scale=distance/metricAtPoint(point);
  const u=point[0]+Math.cos(yaw)*scale;
  return [(u+1)%1,point[1]-Math.sin(yaw)*scale];
}

function roadIndex(guides) {
  const segments=streetSegments(guides);
  const links=new Map(),pedestrian=[];
  function add(from,to,width,oneway){
    const key=cityNodeKey(from);
    if(!links.has(key))links.set(key,[]);
    links.get(key).push({from,to,width,oneway,end:cityNodeKey(to),length:cityDistance(from,to),yaw:heading(from,to)});
  }
  for(const {a,b,mode,width,oneway} of segments){
    if(mode&2){
      add(a,b,width,oneway);
      if(!oneway)add(b,a,width,false);
    }
    if(!(mode&2)||width>=5.5)pedestrian.push({a,b,width,alongRoad:Boolean(mode&2),length:cityDistance(a,b)});
  }
  return {links,pedestrian,roads:[...links.values()].flat()};
}

function trafficPath(first,links,serial) {
  const path=[first],visited=new Set([cityNodeKey(first.from)]);
  let length=first.length;
  while(path.length<22&&length<158){
    const current=path.at(-1);
    visited.add(current.end);
    const edges=(links.get(current.end)??[]).filter(edge=>!visited.has(edge.end));
    if(!edges.length)break;
    edges.sort((a,b)=>Math.abs(yawDelta(current.yaw,a.yaw))-Math.abs(yawDelta(current.yaw,b.yaw)));
    const edge=edges[serial%4===0&&edges.length>1&&length>42?1:0];
    path.push(edge);
    length+=edge.length;
  }
  return {path,length};
}

function trafficPoint(path,distance) {
  let i=0;
  while(i<path.length-1&&distance>path[i].length)distance-=path[i++].length;
  const edge=path[i], remaining=edge.length-distance;
  const point=cityPoint(edge.from,edge.to,MathUtils.clamp(distance/edge.length,0,1));
  const before=path[i-1]?.yaw??edge.yaw, after=path[i+1]?.yaw??edge.yaw;
  const yaw=edge.yaw+.5*yawDelta(edge.yaw,before)*Math.max(0,1-distance/5)
    +.5*yawDelta(edge.yaw,after)*Math.max(0,1-remaining/5);
  const lane=edge.oneway?0:-Math.min(1.35,Math.max(0,edge.width/4));
  return {point:laterally(point,yaw,lane),yaw};
}

function grounded(point,elevation,frame,physics) {
  const {longitudeRad,latitudeRad}=unprojectMercator({u:point[0],v:point[1]});
  const [x,y,z]=ecefToThreeLocal(geodeticToEcef({longitudeRad,latitudeRad,ellipsoidHeightMeters:elevation}),frame);
  const hit=physics.raycast([x,y+3,z],[0,-1,0],9);
  return hit&&hit.normal[1]>.8?[x,y+3-hit.distance+.016,z]:null;
}

function clearStep(physics,from,to,radius,height) {
  const start=[from[0],from[1]+.09,from[2]];
  const travel=to.map((v,i)=>v-from[i]);
  const move=physics.move({foot:start,up,radius,height},travel);
  return !move.limited&&Math.hypot(...move.position.map((v,i)=>v-start[i]-travel[i]))<.09;
}

function distanceXZ(a,b){return Math.hypot(a[0]-b[0],a[2]-b[2]);}

function shoulder(car,frame,physics) {
  const [x,y,z]=car.local;
  const [dx,dz]=[Math.sin(car.yaw),Math.cos(car.yaw)];
  const tx=x+3*dx-2.25*dz,tz=z+3*dz+2.25*dx;
  const hit=physics.raycast([tx,y+1.5,tz],[0,-1,0],3);
  if(!hit||hit.normal[1]<.90)return null;
  const to=[tx,y+1.515-hit.distance,tz];
  if(Math.abs(y-to[1])>.18||!clearStep(physics,car.local,to,.88,1.76))return null;
  const front=[tx+1.5*dx,to[1],tz+1.5*dz],rear=[tx-1.5*dx,to[1],tz-1.5*dz];
  if(!clearStep(physics,front,front,.79,1.58)||!clearStep(physics,rear,rear,.79,1.58))return null;
  return {from:car.position,to:threeLocalToEcef(to,frame),yaw:car.yaw,t:0};
}

export class CityLife {
  constructor(view,greenery,readGuides) {
    this.view=view;
    this.greenery=greenery;
    this.readGuides=readGuides;
    this.cars=[];
    this.walkers=[];
    this.time=0;
    this.serial=0;
    this.nextSpawn=1.6;
  }

  addTraffic(origin,elevation,frame,physics) {
    const serial=this.serial++;
    const candidates=this.index.roads.filter(road=> {
      const gap=cityDistance(origin,cityPoint(road.from,road.to,.25));
      return road.length>9&&gap>27&&gap<95;
    });
    for(let i=0;i<Math.min(5,candidates.length);i++){
      const edge=candidates[(serial*11+i*13)%candidates.length];
      const {path,length}=trafficPath(edge,this.index.links,serial);
      if(length<48)continue;
      const meters=Math.min(edge.length*.3,8);
      const {point,yaw}=trafficPoint(path,meters);
      const local=grounded(point,elevation,frame,physics);
      if(!local||this.cars.some(car=>distanceXZ(car.local,local)<12)||!clearStep(physics,local,local,.76,1.52))continue;
      const body=serial%3?'hatchback':'estate';
      const appearance=this.greenery.vehicleAppearance(body);
      const mesh=vehicleBatch(appearance.geometry,appearance.material,[{
        body,seed:serial*147,position:[0,0,0],up,forward:[0,0,1],right:[1,0,0],
      }]);
      this.greenery.applyModel(mesh,appearance);
      mesh.name='daytime-city-traffic';
      mesh.castShadow=false;
      mesh.material=mesh.material.clone();
      mesh.material.alphaHash=true;
      this.view.haze?.apply(mesh.material);
      const position=threeLocalToEcef(local,frame);
      const car={mesh,path,length,meters,yaw,local,position,previous:position,cruise:5.5+serial%4*.7,speed:2,blockedFor:0};
      this.cars.push(car);
      mesh.position.fromArray(local);
      mesh.rotation.y=yaw;
      this.view.renderer.compileAsync(mesh,this.view.camera,this.view.scene).then(()=>{
        if(car.remove||this.view.disposed)return;
        this.view.warmMesh(mesh);
        this.view.scene.add(mesh);
      }).catch(()=>{car.remove=true;});
      return;
    }
  }

  addWalker(origin,elevation,frame,physics) {
    const serial=this.serial++;
    const candidates=this.index.pedestrian.filter(edge=>edge.length>11&&cityDistance(origin,cityPoint(edge.a,edge.b,.5))>15&&
      cityDistance(origin,cityPoint(edge.a,edge.b,.5))<46);
    candidates.sort((a,b)=>Number(a.alongRoad)-Number(b.alongRoad));
    for(let i=0;i<Math.min(6,candidates.length);i++){
      const edge=candidates[(serial+i)%Math.min(16,candidates.length)];
      const yaw=heading(edge.a,edge.b);
      const side=edge.alongRoad?(edge.width/2+.92)*(serial%2?1:-1):0;
      const distance=edge.length*(.20+.13*(serial%4));
      const positionAt=meters=>laterally(cityPoint(edge.a,edge.b,meters/edge.length),yaw,side);
      const local=grounded(positionAt(distance),elevation,frame,physics);
      if(!local||this.walkers.some(walker=>distanceXZ(walker.local,local)<7)||!clearStep(physics,local,local,.26,1.72))continue;
      const actor=new CityCharacter({kind:'pedestrian',tint:tints[serial%tints.length],shadow:false,view:this.view});
      actor.root.scale.setScalar(.91+.027*(serial%5));
      const position=threeLocalToEcef(local,frame);
      const direction=serial%2?1:-1;
      this.walkers.push({mesh:actor.root,actor,edge,positionAt,meters:distance,direction,yaw:yaw+(direction<0?Math.PI:0),
        local,position,previous:position,cruise:.95+(serial%4)*.13,speed:0,blockedFor:0});
      this.view.scene.add(actor.root);
      return;
    }
  }

  simulate(pose,frame,physics,daytime) {
    const origin=mapPoint(pose.footEcef);
    const elevation=ecefToGeodetic(pose.footEcef).ellipsoidHeightMeters;
    for(const car of this.cars){
      if(car.remove||!car.mesh.parent)continue;
      car.local=ecefToThreeLocal(car.position,frame);
      const distance=distanceXZ(pose.foot,car.local);
      if(distance>116||car.meters>car.length-.35&&distance>38||car.blockedFor>18&&distance>36){car.remove=true;continue;}
      if(car.parked){
        car.previous=car.position;
        if(distance>42)car.remove=true;
        continue;
      }
      const waiting=car.yieldAt===undefined?0:this.time-car.yieldAt;
      if(waiting>.65&&!car.pullingOver&&!car.queriedShoulder){
        car.queriedShoulder=true;
        car.pullingOver=shoulder(car,frame,physics);
      }
      if(car.pullingOver){
        const move=car.pullingOver;
        move.t=Math.min(1,move.t+step/1.35);
        const ease=move.t**2*(3-2*move.t);
        const from=ecefToThreeLocal(move.from,frame),to=ecefToThreeLocal(move.to,frame);
        car.previous=car.position;
        car.local=from.map((part,i)=>MathUtils.lerp(part,to[i],ease));
        car.position=threeLocalToEcef(car.local,frame);
        car.yaw=move.yaw-Math.sin(move.t*Math.PI)*.42;
        car.speed=0;
        car.parked=move.t>=1;
        continue;
      }
      if(waiting>2.65){
        car.mesh.material.opacity=Math.max(0,1-(waiting-2.65)/.42);
        if(!car.mesh.material.opacity){car.remove=true;this.nextSpawn=Math.max(this.nextSpawn,this.time+3);}
        continue;
      }
      const ahead=trafficPoint(car.path,Math.min(car.length,car.meters+Math.max(4,car.speed)));
      const [x,y,z]=car.local;
      const near=[x+Math.sin(ahead.yaw)*3,y,z+Math.cos(ahead.yaw)*3];
      const blocked=distanceXZ(pose.foot,near)<3.15&&Math.abs(pose.foot[1]-y)<2||
        this.cars.some(other=>other!==car&&!other.remove&&distanceXZ(other.local,near)<3.6);
      const pace=blocked?0:Math.min(car.cruise,(car.length-car.meters)*1.3);
      car.speed=Math.max(0,car.speed+MathUtils.clamp(pace-car.speed,-8*step,2*step));
      const meters=Math.min(car.length,car.meters+car.speed*step);
      const {point,yaw}=trafficPoint(car.path,meters);
      const local=car.speed&&grounded(point,Math.max(elevation-5,ecefToGeodetic(car.position).ellipsoidHeightMeters),frame,physics);
      car.previous=car.position;
      if(local&&clearStep(physics,car.local,local,.8,1.6)){
        car.meters=meters;
        car.yaw+=yawDelta(car.yaw,yaw)*.50;
        car.local=local;
        car.position=threeLocalToEcef(local,frame);
        car.blockedFor=0;
        if(distance>12){car.yieldAt=undefined;car.queriedShoulder=false;}
      }else{
        car.speed=0;
        car.blockedFor+=step;
      }
    }
    for(const walker of this.walkers){
      walker.local=ecefToThreeLocal(walker.position,frame);
      if(distanceXZ(pose.foot,walker.local)>76){walker.remove=true;continue;}
      const {edge}=walker;
      const next=MathUtils.clamp(walker.meters+step*walker.cruise*walker.direction,1,edge.length-1);
      const local=grounded(walker.positionAt(next),elevation,frame,physics);
      walker.previous=walker.position;
      if(local&&distanceXZ(pose.foot,local)>1.12&&clearStep(physics,walker.local,local,.26,1.72)){
        if(Math.abs(walker.meters-next)<.02)walker.direction*=-1;
        walker.meters=next;
        walker.local=local;
        walker.position=threeLocalToEcef(local,frame);
        walker.speed=walker.cruise;
        walker.blockedFor=0;
      }else{
        walker.speed=0;
        if((walker.blockedFor+=step)>1.7){walker.direction*=-1;walker.blockedFor=0;}
      }
      const target=heading(edge.a,edge.b)+(walker.direction<0?Math.PI:0);
      walker.yaw+=yawDelta(walker.yaw,target)*.36;
    }
    this.cars=this.retire(this.cars);
    this.walkers=this.retire(this.walkers);
    if(!daytime||this.time<this.nextSpawn||this.cars.length>=carLimit&&this.walkers.length>=walkerLimit)return;
    this.nextSpawn=this.time+1.55;
    const guides=this.readGuides();
    if(!this.guides||guides.length!==this.guides.length||guides.some((guide,i)=>guide!==this.guides[i])){
      this.index=roadIndex(guides);
      this.guides=guides;
    }
    if(this.cars.length<carLimit)this.addTraffic(origin,elevation,frame,physics);
    if(this.walkers.length<walkerLimit)this.addWalker(origin,elevation,frame,physics);
  }

  retire(agents) {
    return agents.filter(agent=>{
      if(!agent.remove)return true;
      if(agent.actor)agent.actor.dispose();
      else {agent.mesh.removeFromParent();agent.mesh.dispose();agent.mesh.material.dispose();}
      return false;
    });
  }

  update(dt,pose,frame,physics,daytime) {
    this.time+=Math.min(.066,dt);
    this.frameAverage=(this.frameAverage??dt)*.96+dt*.04;
    if(!this.lastStep||this.time>=this.lastStep+step){
      this.lastStep=this.time;
      if(daytime||this.cars.length||this.walkers.length)this.simulate(pose,frame,physics,daytime&&this.frameAverage<.027);
    }
    const alpha=MathUtils.clamp((this.time-this.lastStep)/step,0,1);
    for(const agent of [...this.cars,...this.walkers]){
      const from=ecefToThreeLocal(agent.previous,frame);
      const to=ecefToThreeLocal(agent.position,frame);
      agent.mesh.position.set(...from.map((v,i)=>MathUtils.lerp(v,to[i],alpha)));
      agent.mesh.rotation.y+=yawDelta(agent.mesh.rotation.y,agent.yaw)*Math.min(1,dt*11);
      agent.actor?.animate(dt,agent.speed);
    }
  }

  blocks(from,to,frame) {
    return this.cars.some(car=>{
      if(!car.mesh.parent||car.remove||car.mesh.material.opacity<.85)return false;
      const [x,y,z]=ecefToThreeLocal(car.position,frame);
      const ahead=Math.sin(car.yaw),along=Math.cos(car.yaw);
      const gap=point=>{
        const dx=point[0]-x,dz=point[2]-z;
        return Math.hypot((dx*ahead+dz*along)*.55,dx*along-dz*ahead);
      };
      const intersects=Math.abs(to[1]-y)<1.9&&gap(to)<1.9&&gap(to)+.001<gap(from);
      if(intersects&&!car.parked)car.yieldAt??=this.time;
      return intersects;
    });
  }

  dispose() {
    for(const agent of [...this.cars,...this.walkers])agent.remove=true;
    this.cars=this.retire(this.cars);
    this.walkers=this.retire(this.walkers);
  }
}
