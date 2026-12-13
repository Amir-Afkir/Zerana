import { InstancedMesh, Matrix4, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';

// A soft, projected silhouette under the closest street light. Reuse
// the six lights already selected for the ground and reflection passes.
export class NightShadows {
  constructor(scene){
    const geometry=new PlaneGeometry(1,1).rotateX(-Math.PI/2);
    const material=new ShaderMaterial({
      transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,
      vertexShader:`
        varying vec2 p;
        void main(){
          p=vec2(uv.x-.5,1.-uv.y);
          gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
        }`,
      fragmentShader:`
        varying vec2 p;
        void main(){
          float legs=abs(abs(p.x)-.12)-.065;
          float width=abs(p.x)-mix(.19,.32,smoothstep(.32,.68,p.y));
          float d=mix(legs,width,smoothstep(.30,.49,p.y));
          float head=length((p-vec2(0.,.86))*vec2(.79,1.))-.09;
          d=min(head,max(d,p.y-.77));
          float fade=(1.-smoothstep(-.03,.08+p.y*.09,d))*(1.-.56*p.y);
          gl_FragColor=vec4(.008,.012,.018,.49*fade);
        }`,
    });
    this.mesh=new InstancedMesh(geometry,material,12);
    this.mesh.frustumCulled=this.mesh.visible=false;
    this.matrix=new Matrix4();
    this.side=new Vector3();
    this.axis=new Vector3();
    this.up=new Vector3(0,1,0);
    this.centre=new Vector3();
    scene.add(this.mesh);
  }

  update(encounters,field,physics){
    const {mesh}=this;
    mesh.count=0;
    const lamps=field?.uniforms;
    if(lamps)for(const e of encounters){
      if(!e.health||!e.model.visible||!e.position||e.onStairs)continue;
      const foot=e.model.position;
      let best,range=8;
      for(let i=0;i<lamps.zeranaLampCount.value;i++){
        if(lamps.zeranaLampPower.value[i]<.3)continue;
        const light=lamps.zeranaLamps.value[i];
        const d=Math.hypot(foot.x-light.x,foot.z-light.z);
        if(d<range&&light.y-foot.y>2&&light.y-foot.y<6){best=light;range=d;}
      }
      if(!best||range<.05)continue;
      const {axis,centre,side,up,matrix}=this;
      axis.subVectors(best,foot);
      centre.copy(foot);
      centre.y+=1.36;
      axis.y-=1.36;
      if(physics.raycast(centre.toArray(),axis.toArray(),axis.length()-.13))continue;
      axis.set(foot.x-best.x,0,foot.z-best.z).normalize();
      const distance=Math.min(3.8,Math.max(.45,1.62*range/(best.y-foot.y-1.62)));
      centre.copy(foot).addScaledVector(axis,distance*.5);
      const ground=physics.raycast([centre.x,centre.y+.35,centre.z],[0,-1,0],.65);
      if(!ground||ground.normal[1]<.9)continue;
      centre.y+=.367-ground.distance;
      up.fromArray(ground.normal);
      side.crossVectors(up,axis).normalize();
      axis.crossVectors(side,up).multiplyScalar(distance);
      mesh.setMatrixAt(mesh.count++,matrix.makeBasis(side,up,axis).setPosition(centre));
      if(mesh.count===12)break;
    }
    mesh.visible=mesh.count>0;
    if(mesh.visible)mesh.instanceMatrix.needsUpdate=true;
  }
  dispose(){
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
