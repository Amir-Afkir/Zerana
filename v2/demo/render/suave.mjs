import * as THREE from 'three';
import { SUAVE_HULL } from '../../src/generation/landmarks/catalog.ts';

const point=(x,y,z)=>new THREE.Vector3(x,y,z);
const paint={steel:0x96948c,shade:0x656963,rim:0xd9d3c7,cream:0xcaa971,red:0x744a37,
  timber:0x84745a,rubber:0x282926,rail:0xb1b5b4,glass:0x475956};
const deckHeight=.91;

function hull(g,near){
  const stations=near?SUAVE_HULL:SUAVE_HULL.filter((_,i)=>[0,2,4,5,6,8,10,11].includes(i));
  const bands=[[-.58,.78,paint.shade],[-.07,.97,paint.red],[.11,1,paint.steel],
    [.62,1,paint.steel],[.84,.996,paint.shade],[deckHeight,.995,paint.rim]];
  const positions=[],colors=[];
  const quad=(corners,color,reverse=false)=>{
    const tint=new THREE.Color(color);
    for(const i of reverse?[0,2,1,0,3,2]:[0,1,2,0,2,3]){
      positions.push(...corners[i]);
      colors.push(tint.r,tint.g,tint.b);
    }
  };
  const at=([z,width,raise],layer,side)=>{
    const [y,scale]=bands[layer];
    return [side*width*scale,y+raise*Math.max(0,y)/deckHeight,z];
  };
  for(let i=0;i<stations.length-1;i++){
    const previous=stations[i],next=stations[i+1];
    for(const side of [-1,1])for(let row=1;row<bands.length;row++){
      const color=row===3&&i%3===0?0xa09d93:bands[row][2];
      quad([at(previous,row-1,side),at(next,row-1,side),at(next,row,side),at(previous,row,side)],color,side===1);
    }
    const top=bands.length-1;
    quad([at(previous,top,-1),at(next,top,-1),at(next,top,1),at(previous,top,1)],paint.timber);
  }
  for(const [station,stern] of [[stations[0],true],[stations.at(-1),false]]){
    for(let row=1;row<bands.length;row++){
      quad([at(station,row-1,-1),at(station,row-1,1),at(station,row,1),at(station,row,-1)],bands[row][2],stern);
    }
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geometry.computeVertexNormals();
  g.add(geometry);
}

function wheelhouse(g,near){
  const z=-10.55;
  g.box(0,1.20,z,1.89,.50,1.99,paint.rim);
  g.box(0,1.79,z,1.78,.72,1.85,paint.glass);
  g.box(0,2.18,z,2.01,.135,2.10,paint.cream);
  g.box(0,2.255,z,1.93,.035,2.01,paint.shade);
  if(!near)return;
  for(const x of [-.90,.90])for(const offset of [-.91,-.30,.33,.92])
    g.box(x,1.78,z+offset,.058,.74,.048,paint.rim);
  for(const end of [-.93,.93])for(const x of [-.88,-.30,.30,.88])
    g.box(x,1.78,z+end,.046,.74,.055,paint.rim);
  for(const side of [-1,1])g.box(side*.905,1.48,z,.040,.072,1.95,paint.rim);
  g.box(-.65,2.32,z+.60,.16,.15,.16,paint.rubber);
  g.box(-.65,2.43,z+.60,.205,.065,.205,paint.shade);
}

function nameplate(g){
  const letters=[
    [[[.82,1],[.12,1],[.12,.52],[.82,.52],[.82,0],[.12,0]]],
    [[[.12,1],[.12,0],[.82,0],[.82,1]]],
    [[[.09,0],[.46,1],[.88,0]],[[.23,.43],[.69,.43]]],
    [[[.06,1],[.46,0],[.89,1]]],
    [[[.82,1],[.12,1],[.12,0],[.82,0]],[[.12,.52],[.74,.52]]],
  ];
  for(const side of [-1,1]){
    g.box(side*1.275,1.008,-12.02,.04,.205,.84,0xddc395);
    for(const [index,paths] of letters.entries()){
      const at=([x,y])=>point(side*1.298,.944+.122*y,-12.02+side*((index-2+x-.46)*.132));
      for(const path of paths)for(let i=1;i<path.length;i++)g.beam(at(path[i-1]),at(path[i]),.011,0x443b31);
    }
  }
}

function mast(g,near) {
  g.beam(point(.86,1.05,1.48),point(.86,3.56,1.48),.043,paint.rail);
  const flag=[],segments=near?7:3;
  const corner=(index,top)=>{
    const t=index/segments;
    return [.86+.089*Math.sin(t*8)*t,3.03+(top?.45-.03*t:.08*t)-.066*t,1.48+.59*t];
  };
  for(let i=0;i<segments;i++){
    const a=corner(i,false),b=corner(i+1,false),c=corner(i+1,true),d=corner(i,true);
    flag.push(...a,...b,...c,...a,...c,...d,...a,...c,...b,...a,...d,...c);
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(flag,3));
  geometry.computeVertexNormals();
  g.add(geometry,0x3c5a77);
}

export function suaveBarge(g,near){
  hull(g,near);
  wheelhouse(g,near);
  // Low rolling hatch covers and the open deck for the stage amidships.
  for(const [z,length] of [[-5.3,6.7],[5.3,7.36]]){
    g.box(0,.965,z,2.19,.115,length,paint.shade);
    g.box(0,1.043,z,1.99,.083,length-.15,paint.steel);
    if(near)for(let seam=z-length/2+.63;seam<z+length/2-.2;seam+=.73)
      g.box(0,1.087,seam,2.03,.026,.047,paint.shade);
  }
  g.box(0,.958,-.29,2.22,.082,3.98,paint.timber);
  for(const side of [-1,1]){
    const x=side*1.245;
    for(const z of [-8.65,9.3])g.box(x,1.02,z,.14,.22,.21,paint.rubber);
    for(const y of near?[1.23,1.49,1.74]:[1.66])
      g.beam(point(x,y,-9.22),point(x,y,11.02),.033,paint.rail);
    for(let z=-9.2;z<11.06;z+=near?1.11:4.04)
      g.beam(point(x,.89,z),point(x,1.76,z),.036,paint.rail);
  }
  mast(g,near);
  if(!near)return;
  nameplate(g);
  for(const z of [-11.9,-4.5,4.2,11.5]){
    for(const side of [-1,1]){
      g.box(side*.83,1.088,z,.16,.22,.21,paint.shade);
      g.box(side*1.286,.65,z,.10,.55,.13,paint.rubber);
    }
  }
  for(const [x,z] of [[.42,-12.76],[-.43,11.69]]){
    const rope=new THREE.TorusGeometry(.24,.026,5,15).rotateX(-Math.PI/2).scale(1,1,.76);
    g.add(rope.translate(x,1.09,z),0x6c6451);
  }
  const lifebuoy=new THREE.TorusGeometry(.235,.056,6,18).rotateY(Math.PI/2);
  g.add(lifebuoy.translate(1.237,1.49,4.02),0xa44b2e);
  g.beam(point(-.1,-.28,-13.80),point(-.1,1.53,-13.80),.051,paint.shade);
}
