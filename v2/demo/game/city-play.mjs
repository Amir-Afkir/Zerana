import { Group, Mesh, MeshBasicMaterial, OctahedronGeometry, RingGeometry } from 'three';
import { geodeticToEcef, ecefToGeodetic } from '../../src/geo/ecef.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { CityCareer, CONTRACTS, GARAGE, rallyUnlocked } from './city-career.mjs';
import { cityDistance, planCityRoute, streetSegments } from './city-route.mjs';

export function mapPoint(ecef) {
  const {longitudeRad,latitudeRad}=ecefToGeodetic(ecef);
  const {u,v}=projectMercator(longitudeRad,latitudeRad);
  return [u,v];
}

export function localPoint([u,v],height,frame) {
  return ecefToThreeLocal(geodeticToEcef({...unprojectMercator({u,v}),ellipsoidHeightMeters:height}),frame);
}

export class CityPlay {
  constructor(scene,saved,onEvent) {
    this.career=new CityCareer(saved);
    this.onEvent=onEvent;
    this.marker=new Group();
    this.marker.name='city-contract-gate';
    const ring=new Mesh(new RingGeometry(1.38,1.58,48),
      new MeshBasicMaterial({color:0xffc77a,transparent:true,opacity:.78,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2}));
    ring.rotation.x=-Math.PI/2;
    const gem=new Mesh(new OctahedronGeometry(.28),new MeshBasicMaterial({color:0xffdb94}));
    this.marker.add(ring,gem);
    this.marker.visible=false;
    scene.add(this.marker);
    this.gem=gem;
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
    if (!active||clock.phase==='night') { this.marker.visible=false; return; }
    const result=this.career.tick(dt,{phase:clock.phase,distance:cityDistance(mapPoint(pose.footEcef),this.target),
      driving:Boolean(driving),speed:Math.abs(driving?.speed??0)*3.6});
    if(result)this.onEvent?.(result.earned?`${active.kind==='rally'?'Défi de la Loire réussi':'Contrat terminé'} · +${result.earned} €`:
      result.expired?'Temps écoulé.':'Balise validée.');
    if(!this.target){this.marker.visible=false;return;}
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
    }
    this.gem.position.y=1.36+.14*Math.sin(this.time*3);
    this.gem.rotation.y=this.time*.9;
  }

  map(frame,ecef,clock) {
    const active=this.career.state.active;
    if(!active||clock.phase==='night')return undefined;
    const height=ecefToGeodetic(ecef).ellipsoidHeightMeters;
    return {path:active.route.map(point=>localPoint(point,height,frame)),target:localPoint(this.target,height,frame)};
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
    this.marker.removeFromParent();
    for (const mesh of this.marker.children) { mesh.geometry.dispose(); mesh.material.dispose(); }
  }
}
