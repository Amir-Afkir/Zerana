// One lit instrument panel. Draw only when a visible digit or needle moves.
// The cabin looks down +Z, so screen left is positive X in body coordinates.
import * as THREE from 'three';
import { engineNote } from '../game/engine-note.mjs';

export const cabins={
  hatchback:{rim:0x9ca8a7,trim:0x3f5157,dash:0x41494b,accent:'#8edbd7',name:'compacte'},
  estate:{rim:0xb9a68c,trim:0x855b3d,dash:0x4c4944,accent:'#ffc87c',name:'break'},
  cab:{rim:0xb8b4a9,trim:0xd19c44,dash:0x3c4041,accent:'#c9df81',name:'taxi'},
};
const tau=2*Math.PI;
function text(c,value,x,y,h,color){
  c.fillStyle=color;
  c.font='600 '+h+'px monospace';
  c.fillText(value,x,y);
}
function dial(c,x,value,max,divisions,label,accent){
  c.save();
  c.translate(x,99);
  const a=f=>-3.85+4.56*f;
  const gradient=c.createRadialGradient(0,0,12,0,0,89);
  gradient.addColorStop(0,'#1c292d');gradient.addColorStop(1,'#080e10');
  c.beginPath();c.arc(0,0,88,0,tau);c.fillStyle=gradient;c.fill();
  c.lineWidth=3;c.strokeStyle='#768486';c.stroke();
  for(let i=0;i<=divisions*4;i++){
    const t=i/(divisions*4),u=Math.cos(a(t)),v=Math.sin(a(t)),r=i%4?77:68;
    c.lineWidth=i%4?1.8:3.4;c.strokeStyle=t>.84&&max===7?'#f56948':'#d6e5df';
    c.beginPath();c.moveTo(u*r,v*r);c.lineTo(u*83,v*83);c.stroke();
    if(!(i%4))text(c,Math.round(t*max),u*55,v*55,15,'#e1e9e3');
  }
  text(c,label,0,39,13,accent);
  c.rotate(a(Math.min(1,value/max)));
  c.beginPath();c.moveTo(-14,-4);c.lineTo(76,-1);c.lineTo(76,1);c.lineTo(-14,4);
  c.fillStyle='#ff623c';c.fill();
  c.beginPath();c.arc(0,0,8,0,tau);c.fillStyle='#586469';c.fill();
  c.restore();
}
export class Instruments{
  constructor(body){
    this.body=body;
    const canvas=document.createElement('canvas');
    canvas.width=640;canvas.height=200;
    this.ctx=canvas.getContext('2d',{alpha:false});
    this.map=new THREE.CanvasTexture(canvas);
    this.map.colorSpace=THREE.SRGBColorSpace;
    this.map.minFilter=THREE.LinearFilter;
    this.map.generateMipmaps=false;
    const material=new THREE.MeshBasicMaterial({map:this.map,toneMapped:false,fog:false});
    this.screen=new THREE.Mesh(new THREE.PlaneGeometry(.382,.119),material);
    this.screen.rotation.y=Math.PI;
    this.screen.position.set(.345,.983,.622);
  }
  update(active,night){
    const {car}=active;
    const speed=Math.round(Math.abs(active.speed)*3.6),fuel=Math.ceil(100*car.fuel);
    const gear=active.speed<-.08?'R':speed>0?'D':'N';
    const powered=car.battery>0&&car.condition>0&&car.fuel>0;
    const rpm=powered?engineNote(this.body,speed,active.input?.forward??0):0;
    const fault=car.battery<.12?'BAT':car.tyres<.2?'PNEUS':car.condition<.25?'MOTEUR':fuel<=12?'RÉSERVE':'';
    const key=[speed,gear,rpm,fuel,fault,night].join('/');
    if(this.last===key)return;
    this.last=key;
    const c=this.ctx,accent=cabins[this.body].accent;
    c.fillStyle='#081012';c.fillRect(0,0,640,200);
    c.textAlign='center';c.textBaseline='middle';
    if(this.body==='cab'){
      c.fillStyle='#162526';c.fillRect(12,14,616,170);
      text(c,'TAXI',124,63,26,accent);
      text(c,gear,124,122,56,'#e4f2dc');
      text(c,'TR/MIN',516,63,19,accent);
      text(c,rpm*30,516,122,36,'#eff7e7');
    }else{
      dial(c,106,rpm*.03,7,7,'×1000',accent);
      dial(c,534,speed,100,5,'km/h',accent);
    }
    const large=this.body==='cab';
    text(c,speed,large?306:315,77,large?120:82,'#eaf6f3');
    text(c,'km/h',large?429:398,98,19,accent);
    if(!large)text(c,gear,237,80,30,accent);
    for(let i=0;i<12;i++){
      c.fillStyle=i<Math.ceil(fuel*.12)?fuel<=12?'#ef5f39':accent:'#344146';
      c.fillRect(225+i*16,134,12,15);
    }
    text(c,fault||'ESSENCE  '+fuel+' %',320,173,19,fault?'#ff8555':accent);
    this.screen.material.color.setScalar(night?.62:1);
    this.map.needsUpdate=true;
  }
  dispose(){
    this.map.dispose();
    this.screen.geometry.dispose();
    this.screen.material.dispose();
  }
}
