import * as THREE from 'three';
import { circuitIndex } from '../game/power-grid.mjs';
import { lampHead, lampPhase, lampPower } from './street-lamp-glow.mjs';
import { VEHICLE_BODY } from '../../src/physics/parking-vehicles.ts';

// One bounded, world-aligned field shared by paving, roads and glass. RGBA
// holds ground occlusion, roof line, facade luminance and foliage density.
const SIZE=384, SPAN=96, SCALE=SIZE/SPAN;
export const LIGHTS=6;
const clamp=(value,lo,hi)=>Math.max(lo,Math.min(hi,value));
const pixel=x=>clamp(Math.ceil(x-.5),0,SIZE);

export const districtFieldShader=/* glsl */`
  uniform sampler2D zeranaDistrictField;
  uniform vec4 zeranaFieldFrame;
  uniform vec3 zeranaLamps[${LIGHTS}];
  uniform float zeranaLampPower[${LIGHTS}];
  uniform int zeranaLampCount;
`;

// Sweep a softened contact along an edge. Clip each scanline against its
// expanded interval so diagonal walls cost roughly as much as axial ones.
function stroke(data,a,b,width,strength,channel=0){
  const radius=width*SCALE;
  if(Math.max(a[0],b[0])<-radius||Math.min(a[0],b[0])>SIZE+radius||
     Math.max(a[1],b[1])<-radius||Math.min(a[1],b[1])>SIZE+radius)return;
  const start=a[1]<b[1]?a:b,end=start===a?b:a;
  const [x,z]=start,dx=end[0]-x,dz=end[1]-z;
  const inverse=1/Math.max(.00001,dx*dx+dz*dz);
  const rowEnd=pixel(end[1]+radius);
  for(let j=pixel(z-radius);j<rowEnd;j++){
    const v=j+.5-z;
    const p=dz?x+dx*clamp((v-radius)/dz,0,1):x;
    const q=dz?x+dx*clamp((v+radius)/dz,0,1):x+dx;
    const last=pixel(Math.max(p,q)+radius);
    for(let i=pixel(Math.min(p,q)-radius);i<last;i++){
      const u=i+.5-x,t=clamp((u*dx+v*dz)*inverse,0,1);
      const d2=((u-t*dx)**2+(v-t*dz)**2)/(radius*radius);
      if(d2>=1)continue;
      const offset=(j*SIZE+i)*4+channel;
      const falloff=channel===3 ? 1-d2*d2 : (1-Math.sqrt(d2))**2;
      data[offset]=Math.max(data[offset],Math.round(strength*falloff));
    }
  }
}

// Even-odd fill of all rings together leaves alleys and courtyards open.
function footprint(data,rings,top,tone){
  let low=SIZE,high=0;
  const edges=[];
  for(const ring of rings){
    let a=ring[ring.length-1];
    for(const b of ring){
      if(a[1]!==b[1]){
        const from=pixel(Math.min(a[1],b[1])),to=pixel(Math.max(a[1],b[1]));
        if(to>from){
          low=Math.min(low,from);high=Math.max(high,to);
          edges.push({from,to,x:a[0],z:a[1],slope:(b[0]-a[0])/(b[1]-a[1])});
        }
      }
      a=b;
    }
  }
  const hits=[];
  for(let j=low;j<high;j++){
    hits.length=0;
    for(const e of edges)if(j>=e.from&&j<e.to)hits.push(e.x+(j+.5-e.z)*e.slope);
    hits.sort((a,b)=>a-b);
    for(let h=1;h<hits.length;h+=2){
      const last=pixel(hits[h]);
      for(let i=pixel(hits[h-1]);i<last;i++){
        const at=(j*SIZE+i)*4;
        if(top>data[at+1]){
          data[at+1]=top;
          data[at+2]=tone;
        }
      }
    }
  }
}

function paintCell(cell,frame,data,lamps){
  // Storey and street meshes share the terrain's local coordinate frame.
  const m=cell.root.matrix.elements;
  const ox=SIZE*.5+(m[12]-frame.x)*SCALE,oz=SIZE*.5+(m[14]-frame.y)*SCALE;
  const project=([x,y,z])=>[ox+(x*m[0]+y*m[4]+z*m[8])*SCALE,oz+(x*m[2]+y*m[6]+z*m[10])*SCALE];
  const {buildingSurface:buildings,streetGreenery:street}=cell;
  for(const b of buildings?.renderedBuildings??[]){
    if(b.minHeightMeters>0)continue;
    const outer=b.outer.map(project);
    const margin=1.52*SCALE;
    if(outer.every(p=>p[0]<-margin)||outer.every(p=>p[0]>SIZE+margin)||
       outer.every(p=>p[1]<-margin)||outer.every(p=>p[1]>SIZE+margin))continue;
    const rings=[outer,...b.holes.map(ring=>ring.map(project))];
    const c=b.wallColor;
    const tone=Math.round(.21*(c>>16&255)+.72*(c>>8&255)+.07*(c&255));
    const height=m[13]+b.baseY+b.height+.35*b.roofHeight-frame.z;
    footprint(data,rings,clamp(Math.round(255*(height/64+.25)),1,255),tone);
    for(const ring of rings){
      let a=ring[ring.length-1];
      for(const b of ring){stroke(data,a,b,1.52,248);a=b;}
    }
  }
  for(const {line} of buildings?.gardenWalls??[])stroke(data,project(line[0]),project(line[1]),.86,205);
  for(const item of street?.trees??[]){
    const p=project(item.position),r=clamp(item.radiusMeters,.3,7);
    stroke(data,p,p,r,203,3);
    stroke(data,p,p,Math.min(2.4,.46+r*.54),174);
  }
  for(const lamp of street?.lamps??[]){
    const p=project(lamp.position);
    stroke(data,p,p,.72,240);
    const head=street.lampGlow&&lampHead(lamp);
    if(!head)continue;
    const [x,y,z]=head,tip=project(head);
    const dx=(tip[0]-SIZE*.5)/SCALE,dz=(tip[1]-SIZE*.5)/SCALE;
    if(dx*dx+dz*dz<42**2)lamps.push({circuit:circuitIndex(cell.packet?.id),phase:lampPhase(lamp),x:dx+frame.x,y:m[13]+m[1]*x+m[5]*y+m[9]*z,z:dz+frame.y,d2:dx*dx+dz*dz});
  }
  for(const item of street?.furnishings??[]){
    if(item.kind==='fence'||item.kind==='wood_fence'||item.kind==='garden_fence')continue;
    const p=project(item.position);
    stroke(data,p,p,item.kind==='bollard'?.48:.93,182);
  }
  for(const car of cell.parkedContacts??[]){
    const [x,y,z]=car.position,[dx,,dz]=car.forward;
    const {length,width}=VEHICLE_BODY[car.body];
    const half=(length-width)*.5;
    const a=project([x-dx*half,y,z-dz*half]),b=project([x+dx*half,y,z+dz*half]);
    stroke(data,a,b,width,255);
  }
}

export class DistrictField {
  constructor(){
    const texture=new THREE.DataTexture(new Uint8Array(SIZE*SIZE*4),SIZE,SIZE);
    texture.name='district-ground-and-reflection';
    texture.minFilter=texture.magFilter=THREE.LinearFilter;
    this.phases=new Uint8Array(LIGHTS);
    this.circuits=new Uint8Array(LIGHTS);
    this.uniforms={
      zeranaDistrictField:{value:texture},
      zeranaFieldFrame:{value:new THREE.Vector4(0,0,0,0)},
      zeranaCarFrame:{value:new THREE.Vector4()},
      zeranaCarSize:{value:new THREE.Vector3()},
      zeranaLampPower:{value:new Float32Array(LIGHTS).fill(1)},
      zeranaLampCount:{value:0},
      zeranaLamps:{value:Array.from({length:LIGHTS},()=>new THREE.Vector3())},
    };
  }
  reset(){
    this.uniforms.zeranaFieldFrame.value.w=0;
    this.uniforms.zeranaLampCount.value=0;
    this.trackCar(null);
  }
  trackCar(pose){
    const {zeranaCarFrame,zeranaCarSize}=this.uniforms;
    if(!pose){zeranaCarSize.value.z=0;return;}
    const {position:p,forward:f}=pose,{width,length}=VEHICLE_BODY[pose.body];
    zeranaCarFrame.value.set(p[0],p[2],f[0],f[2]);
    zeranaCarSize.value.set(p[1],width*.5,length*.5);
  }
  update(cells,eye,height,time=0,grid){
    this.refresh(cells,eye,height);
    const {zeranaLampPower,zeranaLampCount}=this.uniforms;
    for(let i=0;i<zeranaLampCount.value;i++)zeranaLampPower.value[i]=lampPower(this.phases[i],time)*(grid?.getComponent(this.circuits[i])??1);
  }
  refresh(cells,eye,height){
    const {zeranaFieldFrame,zeranaDistrictField,zeranaLampCount,zeranaLamps}=this.uniforms;
    const frame=zeranaFieldFrame.value;
    // Keep texels locked to the world while walking. Recenter in whole
    // 12 m steps, far beyond the region where the contact is visible.
    if(frame.w&&!this.dirty&&Math.abs(eye.x-frame.x)<10&&Math.abs(eye.z-frame.y)<10&&Math.abs(height-frame.z)<4)return;
    this.dirty=false;
    frame.set(Math.round(eye.x/12)*12,Math.round(eye.z/12)*12,Math.round(height),1/SPAN);
    const data=zeranaDistrictField.value.image.data,lamps=[];
    data.fill(0);
    for(const cell of cells)if(cell.root.visible)paintCell(cell,frame,data,lamps);
    lamps.sort((a,b)=>a.d2-b.d2);
    zeranaLampCount.value=Math.min(LIGHTS,lamps.length);
    for(let i=0;i<zeranaLampCount.value;i++){
      zeranaLamps.value[i].copy(lamps[i]);
      this.phases[i]=lamps[i].phase;
      this.circuits[i]=lamps[i].circuit;
    }
    zeranaDistrictField.value.needsUpdate=true;
  }
  dispose(){this.uniforms.zeranaDistrictField.value.dispose();}
}

// The same low-resolution ray is used on glass and in puddles.
export const districtReflectionShader=/* glsl */`
  ${districtFieldShader}
  vec3 reflectedStreet(vec3 origin, vec3 ray, vec3 outward, float reach, vec3 background) {
    if(reach<=.001 || zeranaFieldFrame.w<=0.)return background;
    vec3 local=origin-zeranaFieldFrame.xzy+.58*outward;
    vec3 reflected=vec3(0.);
    float visibility=1., obstruction=32.;
    for(int i=0;i<7;i++){
      float stepIndex=float(i);
      float travel=1.6+stepIndex*(1.9+.38*stepIndex);
      vec3 p=local+travel*ray;
      vec2 uv=p.xz*zeranaFieldFrame.w;
      float border=max(abs(uv.x),abs(uv.y));
      if(border>=.5 || p.y<-.4)break;
      vec4 field=textureLod(zeranaDistrictField,uv+.5,0.);
      float fade=(1.-smoothstep(.41,.5,border))*smoothstep(-.4,.45,p.y);
      float top=(field.g-.25)*64.;
      float wall=smoothstep(-.85,.65,top-p.y)*smoothstep(.08,.27,field.g);
      float canopy=field.a*smoothstep(1.3,3.8,p.y)*(1.-smoothstep(5.,9.,p.y));
      float cover=max(wall,canopy)*fade*(1.-smoothstep(15.,32.,travel));
      if(cover>.48)obstruction=min(obstruction,travel);
      vec3 facade=vec3(.39,.345,.294)*field.b*field.b+vec3(.038,.044,.054);
      vec3 color=mix(facade,vec3(.048,.092,.054),canopy);
      reflected+=color*cover*visibility;
      visibility*=1.-cover;
      if(visibility<.025)break;
    }
    reflected*=mix(vec3(1.),vec3(.08,.115,.18),districtSkyNight);
    if(districtSkyNight>.15 && zeranaLampCount>0){
      float glow=0.;
      for(int i=0;i<${LIGHTS};i++){
        if(i>=zeranaLampCount)break;
        vec3 delta=zeranaLamps[i]-origin;
        float distanceAlongRay=dot(ray,delta);
        if(distanceAlongRay<=0.||distanceAlongRay>=obstruction)continue;
        vec3 offAxis=delta-ray*distanceAlongRay;
        float d2=dot(offAxis,offAxis);
        float bulb=1.-smoothstep(.012,.053,d2);
        float halo=max(0.,1.-d2);
        glow+=zeranaLampPower[i]*(bulb*1.72+.39*halo*halo/(1.+12.*d2))*(1.-smoothstep(12.,28.,distanceAlongRay));
      }
      reflected+=vec3(1.,.69,.34)*glow*smoothstep(.15,.55,districtSkyNight);
    }
    return background+reach*(reflected-background*(1.-visibility));
  }
`;
