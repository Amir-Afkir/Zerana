import * as THREE from 'three';
import { VEHICLE_BODY } from '../../src/physics/parking-vehicles.ts';

// Only player-owned cars get live uniforms. Shared parked geometry and
// textures stay immutable, even when two cars came from the same batch.
export function drivenBody(source,body){
  const material=source.clone();
  const {width,length,wheelbase}=VEHICLE_BODY[body];
  const rig={
    size:{value:new THREE.Vector3(width*.5,length*.5,wheelbase*.5)},
    wheels:{value:new THREE.Vector4()},
    motion:{value:new THREE.Vector2()},
    state:{value:new THREE.Vector4()},
  };
  // The scanned models have a single skin. During access, render the door
  // patch from a second instance with the same paint, glass and UVs.
  material.side=THREE.DoubleSide;
  material.customProgramCacheKey=()=>source.customProgramCacheKey()+'/driven-v2';
  material.onBeforeCompile=(shader,renderer)=>{
    source.onBeforeCompile(shader,renderer);
    Object.assign(shader.uniforms,{carMotion:rig.motion,carSize:rig.size,carWheels:rig.wheels,carState:rig.state});
    const header='uniform vec3 carSize; uniform vec4 carState; varying vec3 carPoint; flat varying int movingDoor;\n';
    shader.vertexShader=header+'uniform vec2 carMotion; uniform vec4 carWheels;\n'+shader.vertexShader.replace('#include <begin_vertex>',`
      #include <begin_vertex>
      movingDoor=gl_InstanceID;
      carPoint=position;
      float axle=step(0.,position.z), side=step(0.,position.x);
      float wheel=mix(mix(carWheels.x,carWheels.y,side),mix(carWheels.z,carWheels.w,side),axle);
      float reach=length(vec2(abs(position.z)-carSize.z,position.y-.31));
      float tire=(1.-smoothstep(.30,.38,reach))*smoothstep(.45,.69,abs(position.x));
      // Keep rotation inside the hub. Scanned wheel arches share vertices
      // with the body and must stay put during steering.
      vec2 hub=vec2(position.z-sign(position.z)*carSize.z,position.y-.31);
      float rim=(1.-smoothstep(.185,.24,reach))*tire;
      float c=cos(carMotion.x),s=sin(carMotion.x);
      vec2 spin=mat2(c,-s,s,c)*hub;
      transformed.zy+=(spin-hub)*rim;
      transformed.x+=axle*tire*carMotion.y*hub.x;
      transformed.y+=wheel*tire;
      float crushed=smoothstep(carSize.y-.73,carSize.y,position.z)*carState.x;
      transformed.z-=.36*crushed;
      transformed.y+=crushed*(.06+.086*sin(position.x*7.));
    `);
    shader.fragmentShader=header+shader.fragmentShader.replace('#include <opaque_fragment>',`
      if(abs(carState.w)>.001){
        // Taper the top edge towards the windscreen. Leave the sill,
        // A-pillar and wheel arches on the stationary part of the body.
        float y=carPoint.y;
        float z=carPoint.z;
        bool patchSide=carPoint.x*sign(carState.w)>carSize.x*.53;
        bool panel=patchSide&&y>.31&&y<carSize.x*1.52&&z>-.146&&
          z<min(carSize.z-.39,.92-.82*max(0.,y-.84));
        if(movingDoor!=0&&!panel)discard;
        if(movingDoor==0&&panel)outgoingLight*=.085;
        if(movingDoor!=0&&!gl_FrontFacing)outgoingLight*=.30;
      }
      float strip=abs(abs(carPoint.x)-carSize.x*.63);
      if(strip<.15 && abs(carPoint.y-.707)<.059 && carPoint.z<.11-carSize.y)
        outgoingLight+=vec3(2.4,.039,.006)*carState.y;
      if(strip<.15 && abs(carPoint.y-.608)<.057 && carPoint.z>carSize.y-.09)
        outgoingLight+=vec3(1.,.89,.64)*carState.z;
      if(carState.x>.26&&abs(carPoint.x)<.56&&abs(carPoint.y-1.11)<.205&&
          carPoint.z>.4&&carPoint.z<1.37){
        vec2 q=carPoint.xy-vec2(.17,1.10);
        float radius=length(q);
        float angle=atan(q.y,q.x);
        float vein=abs(sin(6.*angle+sin(angle*3.)+.15*sin(radius*84.)))*radius;
        float crack=(1.-smoothstep(.002,.011,vein))*(1.-smoothstep(.10,.36,radius));
        float hole=step(.51,carState.x)*(1.-smoothstep(.115,.124,radius+.032*sin(9.*angle)+.014*cos(21.*angle)));
        outgoingLight=mix(mix(outgoingLight,vec3(.39,.46,.53),crack*.63),vec3(.009,.013,.017),hole);
      }
      #include <opaque_fragment>
    `);
  };
  return {material,rig};
}

// Use the very same hinge transform as the visible second instance.
// This is an estimated grip point, not an annotation on the scans.
export function sampleCarHandle(car,side,point,normal){
  if(!car.doorSwing||car.doorSwing.side!==side||!car.mesh.visible)return false;
  const {mesh}=car;
  mesh.updateWorldMatrix(true,false);
  const x=side*car.rig.size.value.x*.976;
  point.set(x,.957,-.033);
  normal.set(side,0,0);
  if(mesh.count===2){
    mesh.getMatrixAt(1,leaf);
    point.applyMatrix4(leaf);
    normal.transformDirection(leaf);
  }
  point.applyMatrix4(mesh.matrixWorld);
  normal.transformDirection(mesh.matrixWorld);
  return true;
}

const leaf=new THREE.Matrix4();
const swing=new THREE.Matrix4();

export function swingDoor(car,side,now=performance.now(),entering=true){
  car.doorSwing={side,start:now,entering};
}

export function updateDoor(car,now=performance.now()){
  if(!car.doorSwing)return;
  const {start,side,entering}=car.doorSwing;
  const t=(now-start)/820;
  if(t>=1){
    car.mesh.count=1;
    car.rig.state.value.w=0;
    car.doorSwing=null;
    return;
  }
  // Leave time to step clear of the panel before it opens.
  const openness=THREE.MathUtils.smoothstep(t,entering?.29:0,entering?.55:.27)*
    (1-THREE.MathUtils.smoothstep(t,entering?.78:.56,1));
  const angle=side*.91*openness;
  const x=side*car.rig.size.value.x*.93, z=car.rig.size.value.z-.39;
  swing.makeRotationY(-angle);
  const c=Math.cos(angle), s=Math.sin(angle);
  swing.setPosition(x*(1-c)+z*s,0,z*(1-c)-x*s);
  car.mesh.setMatrixAt(1,swing);
  car.mesh.instanceMatrix.needsUpdate=true;
  car.mesh.count=Math.abs(angle)>.001?2:1;
  car.rig.state.value.w=angle;
}

export function animateBody(car,active,night){
  const {state,wheels,motion}=car.rig;
  motion.value.set(car.rollAngle??0,active?.steering??0);
  const brake=active&&(active.input?.jump||active.input?.forward*active.speed<0);
  state.value.set(1-car.condition,brake?1:active&&night?.23:0,active&&night?1:0,state.value.w);
  const {width,wheelbase}=VEHICLE_BODY[car.pose.body];
  // Cancel the chassis dive and roll at the four tyre contacts.
  const roll=(active?.lean??0)*width*.39, dive=(active?.dive??0)*wheelbase*.5;
  wheels.value.set(-roll-dive,roll-dive,-roll+dive,roll+dive);
  const suspension=car.pose.suspension;
  if(suspension)for(let i=0;i<4;i++)wheels.value.setComponent(i,
    THREE.MathUtils.clamp(wheels.value.getComponent(i)+suspension[i],-.092,.092));
}
