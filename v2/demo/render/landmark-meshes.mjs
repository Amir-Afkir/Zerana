import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { EIFFEL_FIRST_DECK, EIFFEL_FOOTING } from '../../src/generation/landmarks/catalog.ts';
import { makkahClock } from './makkah-clock.mjs';
import { makkahHaram } from './makkah-haram.mjs';
import { pasteurFountain } from './pasteur-fountain.mjs';
import { suaveBarge } from './suave.mjs';

const v=(x,y,z)=>new THREE.Vector3(x,y,z);
function builder() {
  const parts=[];
  const add=(geometry,hex)=>{
    const g=geometry.index ? geometry.toNonIndexed() : geometry;
    if (g!==geometry) geometry.dispose();
    g.deleteAttribute('uv');
    if(hex!==undefined||!g.hasAttribute('color')){
      const colors=new Float32Array(g.attributes.position.count*3), color=new THREE.Color(hex);
      for(let i=0;i<colors.length;i+=3) color.toArray(colors,i);
      g.setAttribute('color',new THREE.BufferAttribute(colors,3));
    }
    parts.push(g);
  };
  const beam=(a,b,width,color,depth=width)=>{
    const delta=b.clone().sub(a), g=new THREE.BoxGeometry(width,delta.length(),depth);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(v(0,1,0),delta.normalize()));
    const m=a.clone().lerp(b,.5);
    add(g.translate(m.x,m.y,m.z),color);
  };
  const box=(x,y,z,w,h,d,color)=>add(new THREE.BoxGeometry(w,h,d).translate(x,y,z),color);
  const chord=(a,b,thickness,height,color)=>{
    const d=b.clone().sub(a), m=a.clone().lerp(b,.5);
    add(new THREE.BoxGeometry(thickness,height,d.length()+.05)
      .rotateY(Math.atan2(d.x,d.z)).translate(m.x,m.y,m.z),color);
  };
  const finish=()=>{
    const geometry=mergeGeometries(parts,false);
    for(const part of parts)part.dispose();
    geometry.computeBoundingSphere();
    return geometry;
  };
  return {add,box,beam,chord,finish};
}

function tower(g,near) {
  const iron=0x776052, light=0x917969;
  const {offset,halfSpan,height}=EIFFEL_FOOTING, firstDeck=EIFFEL_FIRST_DECK;
  const decks=[[0,offset,halfSpan],[26,40,7],[firstDeck.height,29,5.7],[89,21,4.2],[115,16,3.2],
    [160,10.5,2.2],[210,6.5,1.55],[276,2.6,1.0],[300,1.5,.62]];
  for(const sx of [-1,1])for(const sz of [-1,1]){
    g.box(sx*offset,height/2,sz*offset,2*halfSpan,height,2*halfSpan,0x9c9180);
    for(let i=1;i<decks.length;i++){
      const [y,a,r]=decks[i-1],[yy,b,rr]=decks[i];
      const corners=(c,h,w)=>[[-1,-1],[-1,1],[1,1],[1,-1]].map(([dx,dz])=>v(sx*c+dx*w,h,sz*c+dz*w));
      const bottom=corners(a,y,r),top=corners(b,yy,rr);
      for(let j=0;j<4;j++){
        const k=(j+1)%4;
        g.beam(bottom[j],top[j],near?Math.max(.36,r*.24):Math.max(.65,r*.34),iron);
        const spans=near?Math.max(2,Math.ceil((yy-y)/9)):2;
        for(let n=0;n<spans;n++){
          const a0=bottom[j].clone().lerp(top[j],n/spans), a1=bottom[j].clone().lerp(top[j],(n+1)/spans);
          const b0=bottom[k].clone().lerp(top[k],n/spans), b1=bottom[k].clone().lerp(top[k],(n+1)/spans);
          g.beam(a0,b1,Math.max(.24,r*.095),light);
          if(near)g.beam(b0,a1,Math.max(.2,r*.085),iron);
        }
      }
    }
  }
  // The open iron arch between each pair of feet rises below the first deck.
  for(let side=0;side<4;side++){
    const angle=side*Math.PI/2;
    const point=t=>{const x=(t-.5)*100,y=7+36*Math.sin(Math.PI*t),z=49-18*Math.sin(Math.PI*t);
      return v(x*Math.cos(angle)-z*Math.sin(angle),y,x*Math.sin(angle)+z*Math.cos(angle));};
    for(let i=0,n=near?22:9;i<n;i++) g.beam(point(i/n),point((i+1)/n),1.35,iron);
  }
  for(const [y,width] of [[firstDeck.height,2*firstDeck.halfSpan],[115,40],[276,17]]){
    g.box(0,y,0,width,2.7,width,iron);
    g.box(0,y+1.7,0,width*1.03,.8,width*1.03,light);
  }
  g.beam(v(0,299,0),v(0,330,0),.85,0x807e75);
}

function amphitheatre(g,near){
  const stone=0xc4aa88, ledge=0xb09a7c, n=80;
  const at=(i,y,r)=>{const a=i*2*Math.PI/n;return v(94.5*r*Math.cos(a),y,78*r*Math.sin(a));};
  for(let i=0;i<n;i++){
    // The standing outer wall is tallest to the north. The exposed southern tiers recede.
    const intact=Math.sin((i+.5)*2*Math.PI/n)<.10;
    for(let level=0;level<(intact?3:2);level++){
      const r=intact?1:.86, y=level*12, start=at(i,y,r), next=at(i+1,y,r);
      const pierTop=at(i,y+8.2,r);
      g.beam(start,pierTop,near?1.7:2.1,stone,2.05);
      const arch=t=>start.clone().lerp(next,t).add(v(0,7.7+3.1*Math.sin(Math.PI*t),0));
      for(let j=0,k=near?6:3;j<k;j++) g.beam(arch(j/k),arch((j+1)/k),1.15,stone,1.8);
      g.chord(at(i,y+11.6,r),at(i+1,y+11.6,r),2.2,1.4,ledge);
    }
    if(intact)g.chord(at(i,41.8,1),at(i+1,41.8,1),2.6,11.8,stone);
    const levels=near?12:6;
    for(let k=0;k<levels;k++){
      const f=k/levels,r=.48+.34*f;
      g.chord(at(i,1+21*f,r),at(i+1,1+21*f,r),near?2.8:4.8,near?1.2:2,ledge);
    }
  }
}

function pyramid(g,site,near) {
  const courses=near?92:13;
  const positions=[],colors=[], shades=[0xb99a69,0xc3a579,0xcab188,0xc6a976];
  const tri=(a,b,c,hex)=>{const shade=new THREE.Color(hex);positions.push(...a,...b,...c);for(let i=0;i<3;i++)colors.push(shade.r,shade.g,shade.b);};
  const corners=(w,d,y)=>[[-w,y,-d],[-w,y,d],[w,y,d],[w,y,-d]];
  for(let i=0;i<courses;i++){
    const t=i/courses,nt=(i+1)/courses, w=site.width/2,d=site.depth/2;
    const radius=t=>1-.989*t;
    const lower=corners(w*radius(t),d*radius(t),t*site.height);
    const upper=corners(w*radius(nt),d*radius(nt),nt*site.height);
    const riser=corners(w*radius(t),d*radius(t),nt*site.height);
    const casing=site.id==='Q208358' && t>.79;
    for(let j=0;j<4;j++){
      const k=(j+1)%4,shade=casing?0xd8c6a2:shades[(i*7+j)%shades.length];
      const mid=near&&!casing?riser:upper;
      tri(lower[j],lower[k],mid[k],shade);tri(lower[j],mid[k],mid[j],shade);
      if(mid!==upper){tri(mid[j],mid[k],upper[k],shade);tri(mid[j],upper[k],upper[j],shade);}
    }
    if(i===courses-1){tri(upper[0],upper[1],upper[2],0xc6aa79);tri(upper[0],upper[2],upper[3],0xc6aa79);}
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  geo.computeVertexNormals();geo.computeBoundingSphere();return geo;
}

export function landmarkGeometry(site,near=true) {
  if (site.form==='pyramid') return pyramid(null,site,near);
  const g=builder();
  if(site.form==='tower')tower(g,near);
  else if(site.form==='haram')makkahHaram(g,near);
  else if(site.form==='clock-complex')makkahClock(g,near);
  else if(site.form==='fountain')pasteurFountain(g,near);
  else if(site.form==='barge')suaveBarge(g,near);
  else amphitheatre(g,near);
  const geometry=g.finish();
  if(site.form!=='barge')return geometry;
  const indexed=mergeVertices(geometry);
  geometry.dispose();
  indexed.computeBoundingSphere();
  return indexed;
}
