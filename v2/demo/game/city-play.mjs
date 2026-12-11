import { BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, OctahedronGeometry, RingGeometry } from 'three';
import { geodeticToEcef, ecefToGeodetic } from '../../src/geo/ecef.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { CityCareer, CONTRACTS, GARAGE, rallyUnlocked } from './city-career.mjs';
import { cityDistance, planCityRoute, streetSegments } from './city-route.mjs';
import { CityCharacter } from './city-character.mjs';

export function mapPoint(ecef) {
  const {longitudeRad,latitudeRad}=ecefToGeodetic(ecef);
  const {u,v}=projectMercator(longitudeRad,latitudeRad);
  return [u,v];
}

export function localPoint([u,v],height,frame) {
  return ecefToThreeLocal(geodeticToEcef({...unprojectMercator({u,v}),ellipsoidHeightMeters:height}),frame);
}

export class CityPlay {
  constructor(view,saved,onEvent) {
    this.view=view;
    this.career=new CityCareer(saved);
    this.onEvent=onEvent;
    this.marker=new Group();
    this.marker.name='city-contract-gate';
    const ring=new Mesh(new RingGeometry(1.38,1.58,48),
      new MeshBasicMaterial({color:0xffc77a,transparent:true,opacity:.78,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2}));
    ring.rotation.x=-Math.PI/2;
    const gem=new Mesh(new OctahedronGeometry(.28),new MeshBasicMaterial({color:0xffdb94}));
    const parcel=new Mesh(new BoxGeometry(.44,.30,.34),new MeshStandardMaterial({color:0xba8948,roughness:.88}));
    parcel.position.y=.15;
    this.marker.add(ring,gem,parcel);
    this.marker.visible=false;
    view.scene.add(this.marker);
    this.gem=gem;
    this.parcel=parcel;
    this.time=0;
  }

  get ride() { return GARAGE[this.career.state.ride]; }
  get target() { return this.career.state.active?.gates[this.career.state.active.index]; }

  start(kind,guides,player,clock) {
    if(clock.phase==='night')return 'Les contrats reprennent à l’aube.';
    if(this.target)return 'Un contrat est déjà en cours.';
    if(!Object.hasOwn(CONTRACTS,kind))return 'Ce contrat est indisponible.';
    const {state}=this.career;
    if(kind==='rally'&&!rallyUnlocked(state))return 'Termine trois contrats, équipe une deuxième voiture et gagne une prime de nuit.';
    const route=planCityRoute(streetSegments(guides),mapPoint(player.state.ecefPosition),CONTRACTS[kind],state.jobs);
    if(!route||!this.career.start(kind,route))return 'Approche-toi d’une rue chargée pour trouver un trajet.';
    this.onEvent?.();
    return 'Suis les balises dorées.';
  }

  update(dt,clock,pose,frame,physics,driving) {
    const active=this.career.state.active;
    if (!active||clock.phase==='night') { this.hideMarker(); return; }
    if(driving?.impactCount!==this.lastImpact){
      if(this.lastImpact!==undefined&&driving&&this.career.bumpPassenger())this.onEvent?.('Commande brusque. Prime de confort perdue.');
      this.lastImpact=driving?.impactCount;
    }
    const result=this.career.tick(dt,{phase:clock.phase,distance:cityDistance(mapPoint(pose.footEcef),this.target),
      driving:Boolean(driving),speed:Math.abs(driving?.speed??0)*3.6});
    if(result)this.onEvent?.(result.earned?`${active.kind==='rally'?'Défi de la Loire réussi':'Contrat terminé'} · +${result.earned} €`:
      result.expired?'Temps écoulé.':active.kind==='taxi'?'Passager à bord.':'Balise validée.');
    if(!this.target){this.hideMarker();return;}
    this.time+=dt;
    if(this.anchor!==frame||this.point!==this.target||this.time>=this.nextGround){
      this.anchor=frame;
      this.point=this.target;
      this.nextGround=this.time+.45;
      const elevation=ecefToGeodetic(pose.footEcef).ellipsoidHeightMeters;
      const [x,y,z]=localPoint(this.point,elevation,frame);
      const hit=physics.raycast([x,y+8,z],[0,-1,0],24);
      this.marker.visible=Boolean(hit);
      if(hit)this.marker.position.set(x,y+8-hit.distance+.08,z);
      this.parcel.visible=active.kind==='pickup'||(active.kind==='courier'&&active.index===0);
      this.waitingPassenger(active,pose,frame,physics,elevation,Boolean(hit));
    }
    this.passenger?.animate(dt,0);
    this.gem.position.y=1.36+.14*Math.sin(this.time*3);
    this.gem.rotation.y=this.time*.9;
  }

  waitingPassenger(active,pose,frame,physics,height,groundReady) {
    if(active.kind!=='taxi'||active.index!==0||!groundReady){
      if(this.passenger)this.passenger.root.visible=false;
      return;
    }
    const {position}=this.marker;
    const nearby=active.route.reduce((closest,point,index,route)=>{
      if(index===route.length-1)return closest;
      const distance=cityDistance(point,this.target)+cityDistance(route[index+1],this.target);
      return distance<closest.distance?{index,distance}:closest;
    },{index:0,distance:Infinity});
    const [x,,z]=localPoint(active.route[nearby.index],height,frame);
    const [ex,,ez]=localPoint(active.route[nearby.index+1],height,frame);
    const heading=Math.atan2(ex-x,ez-z);
    const offset=[Math.cos(heading)*-3.1,0,Math.sin(heading)*3.1];
    const [px,pz]=[position.x+offset[0],position.z+offset[2]];
    const hit=physics.raycast([px,position.y+1.5,pz],[0,-1,0],3);
    if(!hit){
      if(this.passenger)this.passenger.root.visible=false;
      return;
    }
    const foot=[px,position.y+1.52-hit.distance,pz];
    const {limited}=physics.move({foot,up:[0,1,0],radius:.26,height:1.75},[0,0,0]);
    if(limited){
      if(this.passenger)this.passenger.root.visible=false;
      return;
    }
    if(!this.passenger){
      this.passenger=new CityCharacter({kind:'pedestrian',tint:0xb6b9c9,shadow:false,view:this.view});
      this.marker.parent.add(this.passenger.root);
    }
    this.passenger.root.position.fromArray(foot);
    this.passenger.root.rotation.y=Math.atan2(pose.foot[0]-px,pose.foot[2]-pz);
    this.passenger.root.visible=true;
  }

  hideMarker() {
    this.marker.visible=false;
    if(this.passenger)this.passenger.root.visible=false;
  }

  map(frame,ecef,clock) {
    const active=this.career.state.active;
    if(!active||clock.phase==='night')return undefined;
    if(this.mapFrame!==frame||this.mapRoute!==active.route){
      this.mapFrame=frame;
      this.mapRoute=active.route;
      const height=ecefToGeodetic(ecef).ellipsoidHeightMeters;
      this.pathLocal=active.route.map(point=>localPoint(point,height,frame));
      this.gatesLocal=active.gates.map(point=>localPoint(point,height,frame));
    }
    return {path:this.pathLocal,target:this.gatesLocal[active.index]};
  }

  status(clock,position) {
    const {state}=this.career;
    const active=state.active;
    return {credits:state.credits,reputation:state.reputation,jobs:state.jobs,kills:state.kills,
      nightKills:state.nightCycle===clock.cycle?state.nightKills:0,ride:state.ride,owned:[...state.owned],
      camera:state.camera,hunts:state.hunts,rallyReady:rallyUnlocked(state),finished:state.finished,
      ...clock,...(active?{contract:{kind:active.kind,index:active.index+1,
        seconds:Math.ceil(active.remaining),distance:Math.round(cityDistance(mapPoint(position),this.target))}}:{})};
  }

  dispose() {
    this.passenger?.dispose();
    this.marker.removeFromParent();
    for (const mesh of this.marker.children) { mesh.geometry.dispose(); mesh.material.dispose(); }
  }
}
