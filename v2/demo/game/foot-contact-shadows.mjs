import { DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, MathUtils, Matrix4,
  PlaneGeometry, ShaderMaterial, Vector3 } from 'three';

// Heel and toe pads measured on the boot soles in each bone's bind space (cm).
export const bootSoleMarkers=[
  ['Left',[-9.267,6.224,11.578],[5.427,9.171,-4.425]],
  ['Right',[9.178,6.175,11.925],[-4.583,9.420,-4.138]],
];

export class FootContactShadows {
  constructor(model) {
    this.feet=bootSoleMarkers.map(([side,heel,pad])=>({
      ankle:model.getObjectByName(side+'Foot'),toe:model.getObjectByName(side+'ToeBase'),
      heelPoint:new Vector3(...heel),toePoint:new Vector3(...pad),
    }));
    this.strength=new InstancedBufferAttribute(new Float32Array(2),1).setUsage(DynamicDrawUsage);
    const geometry=new PlaneGeometry(1,1).rotateX(-Math.PI/2);
    geometry.setAttribute('strength',this.strength);
    const material=new ShaderMaterial({
      transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2,
      vertexShader:`
        attribute float strength;
        varying float darkness;
        varying vec2 offset;
        void main() {
          darkness=strength;
          offset=uv*2.0-1.0;
          gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);
        }`,
      fragmentShader:`
        varying float darkness;
        varying vec2 offset;
        void main() {
          float falloff=1.0-smoothstep(0.0,1.0,dot(offset,offset));
          gl_FragColor=vec4(vec3(.016,.019,.02),darkness*falloff*falloff);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh=new InstancedMesh(geometry,material,2);
    this.mesh.name='Boot contact shadows';
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled=false;
    this.mesh.visible=false;
    this.inverse=new Matrix4();
    this.placement=new Matrix4();
    this.heel=new Vector3();
    this.toe=new Vector3();
    this.center=new Vector3();
    this.forward=new Vector3();
    this.side=new Vector3();
    this.normal=new Vector3();
    this.fallbackNormal=new Vector3();
    this.support=new Vector3();
  }

  update(grounded,groundNormal,slopeClearance=0,contacts) {
    this.mesh.visible=grounded;
    if(!grounded)return;
    const root=this.mesh.parent;
    // The controller supplies an ENU normal. Convert to the actor's turned local frame.
    const fallbackNormal=this.fallbackNormal.set(0,1,0);
    if(groundNormal){
      const [east,north,up]=groundNormal, c=Math.cos(root.rotation.y), s=Math.sin(root.rotation.y);
      fallbackNormal.set(c*east+s*north,up,s*east-c*north).normalize();
    }
    // Only the two leg ancestor chains are needed. Recompute from the current root so
    // a floating-origin rebase, a camera switch or a paused frame leaves no stale anchor.
    for(const foot of this.feet)foot.toe.updateWorldMatrix(true,false);
    this.inverse.copy(root.matrixWorld).invert();
    for(let i=0;i<this.feet.length;i++){
      const contact=contacts?.[i];
      if(contact&&!contact.valid){
        this.strength.setX(i,0);
        continue;
      }
      const normal=contact?this.normal.copy(contact.normal).transformDirection(this.inverse):fallbackNormal;
      const support=contact?this.support.copy(contact.point).applyMatrix4(this.inverse).dot(normal):-slopeClearance;
      const foot=this.feet[i];
      const heel=this.heel.copy(foot.heelPoint).applyMatrix4(foot.ankle.matrixWorld).applyMatrix4(this.inverse);
      const toe=this.toe.copy(foot.toePoint).applyMatrix4(foot.toe.matrixWorld).applyMatrix4(this.inverse);
      const heelHeight=heel.dot(normal)-support, toeHeight=toe.dot(normal)-support;
      const lift=Math.max(0,Math.min(heelHeight,toeHeight));
      const fade=MathUtils.smoothstep(lift,.012,.22);
      this.strength.setX(i,.52*(1-fade));
      const forward=this.forward.subVectors(toe,heel).projectOnPlane(normal);
      const padLength=forward.length();
      if(padLength<.001)forward.set(0,0,1).projectOnPlane(normal);
      forward.normalize();
      const center=this.center.lerpVectors(heel,toe,MathUtils.clamp(.50+(heelHeight-toeHeight)*2,.20,.80));
      // The road mesh has a small visual offset above its collision surface.
      center.projectOnPlane(normal).addScaledVector(normal,support+.018);
      this.side.crossVectors(normal,forward).multiplyScalar(.20+.10*fade);
      forward.multiplyScalar(.16+padLength+.035*fade);
      this.placement.makeBasis(this.side,normal,forward).setPosition(center);
      this.mesh.setMatrixAt(i,this.placement);
    }
    this.strength.needsUpdate=true;
    this.mesh.instanceMatrix.needsUpdate=true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
