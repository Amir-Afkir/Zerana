import { InstancedMesh, Matrix4, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';

const count=24;

// One terrain query per planted step. Keep the centre in ECEF so an origin
// shift does not drag prints with the camera. The orientation changes by
// less than a milliradian over the lifetime of a trail.
export class SnowTracks {
  constructor(scene){
    const geometry=new PlaneGeometry(.13,.29).rotateX(-Math.PI/2);
    const material=new ShaderMaterial({
      transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,
      uniforms:{amount:{value:0}},
      vertexShader:`
        varying vec2 p;
        void main(){
          p=2.*uv-1.;
          gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
        }`,
      fragmentShader:`
        varying vec2 p;
        uniform float amount;
        void main(){
          float sole=1.-smoothstep(.72,1.,length(p*vec2(.91+.15*p.y,.86)));
          float tread=.77+.23*sin(24.*p.y+4.*abs(p.x));
          gl_FragColor=vec4(.12,.16,.21,amount*sole*tread*.59);
        }`,
    });
    this.mesh=new InstancedMesh(geometry,material,count);
    this.mesh.name='snow-tracks';
    this.mesh.frustumCulled=this.mesh.visible=false;
    this.trail=[];
    this.clear();
    scene.add(this.mesh);
  }
  clear(){
    this.mesh.visible=false;
    this.trail.length=0;
    this.previous=null;
    this.serial=0;
  }
  update(snow,seconds,walking,pose,frame,physics){
    if(snow<.15){if(this.previous||this.trail.length)this.clear();return;}
    const {mesh,trail}=this;
    let dirty=frame!==this.frame;
    this.frame=frame;
    while(trail.length&&seconds-trail[0].at>16){trail.shift();dirty=true;}
    if(walking&&this.previous){
      const prev=ecefToThreeLocal(this.previous,frame);
      const forward=new Vector3().fromArray(pose.foot).sub(new Vector3(...prev));
      forward.y=0;
      const distance=forward.length();
      if(distance>.72){
        this.previous=pose.footEcef;
        if(distance<2){
          forward.normalize();
          const side=new Vector3(forward.z,0,-forward.x);
          const origin=new Vector3(...pose.foot).addScaledVector(side,(this.serial++%2?.105:-.105));
          origin.y+=.23;
          const hit=physics.raycast(origin.toArray(),[0,-1,0],.49);
          if(hit&&hit.normal[1]>.8){
            const up=new Vector3(...hit.normal);
            side.crossVectors(up,forward).normalize();
            forward.crossVectors(side,up);
            const matrix=new Matrix4().makeBasis(side,up,forward);
            const offset=origin.sub(new Vector3(...pose.foot));
            offset.y-=hit.distance-.009;
            if(trail.length===count)trail.shift();
            trail.push({at:seconds,matrix,offset,position:pose.footEcef});
            dirty=true;
          }
        }
      }
    }else this.previous=walking?pose.footEcef:null;
    mesh.visible=trail.length>0;
    mesh.material.uniforms.amount.value=snow;
    if(!dirty)return;
    mesh.count=trail.length;
    trail.forEach(({matrix,offset,position},i)=>{
      const centre=new Vector3(...ecefToThreeLocal(position,frame)).add(offset);
      mesh.setMatrixAt(i,matrix.setPosition(centre));
    });
    mesh.instanceMatrix.needsUpdate=true;
  }
  dispose(){
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
