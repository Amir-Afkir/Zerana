import * as THREE from 'three';

// One rear camera for all three mirrors. Trim the two outer strips for
// the door mirrors. Facing the driver rotates the plane by 180 degrees.
// Flip U as well so objects on the driver’s left stay on their left.
export class CabinMirror {
  constructor(root) {
    this.root=root;
    this.viewport=new THREE.Vector4();
    this.scissor=new THREE.Vector4();
    this.texture=this.allocate(384,112);
    this.camera=new THREE.PerspectiveCamera(33,384/112,.26,56);
    this.material=new THREE.MeshBasicMaterial({map:this.texture,fog:false,toneMapped:false,color:0xd7e3df});
    // WebGL cannot copy an RGBA drawing buffer into SRGB8_ALPHA8.
    // Copy raw bytes and decode once before applying the glass tint.
    this.material.defines={DECODE_VIDEO_TEXTURE:1};
    this.panels=[];
    const panel=(w,h,x,y,z,offset,width)=>{
      const geo=new THREE.PlaneGeometry(w,h);
      const uv=geo.attributes.uv;
      const height=width*this.camera.aspect/(w/h);
      for(let i=0;i<4;i++)uv.setXY(i,offset+(1-uv.getX(i))*width,.5+(uv.getY(i)-.5)*height);
      const mesh=new THREE.Mesh(geo,this.material);
      mesh.rotation.y=Math.PI;
      mesh.position.set(x,y,z);
      this.panels.push(mesh);
      root.add(mesh);
    };
    panel(.224,.062,.007,1.355,.747,.18,.64);
    for(const s of [-1,1])panel(.186,.107,s*.97,1,.577,s>0?.68:0,.32);
    this.next=0;
    this.cost=16;
  }
  allocate(width,height){
    const map=new THREE.FramebufferTexture(width,height);
    map.minFilter=map.magFilter=THREE.LinearFilter;
    return map;
  }
  trackFrame(ms){
    this.cost+=(Math.min(ms,60)-this.cost)*.08;
    if(this.cost>23)this.slow=true;
    else if(this.cost<18)this.slow=false;
  }
  render(renderer,scene,now){
    if(!this.root.visible||renderer.getRenderTarget())return;
    if(this.moving!==this.wasMoving||this.night!==this.wasNight){
      this.next=0;this.wasMoving=this.moving;this.wasNight=this.night;
    }
    if(now<this.next)return;
    // The street is static in daylight. At night an approaching infected
    // must keep moving in the mirror even when the driver has stopped.
    this.next=now+(this.moving?this.slow?165:90:this.night?200:1000);
    const {camera,root}=this;
    root.updateWorldMatrix(true,false);
    camera.position.set(0,1.23,.58).applyMatrix4(root.matrixWorld);
    camera.quaternion.setFromRotationMatrix(camera.matrix.extractRotation(root.matrixWorld));
    const shadow=renderer.shadowMap,auto=shadow.autoUpdate,refresh=shadow.needsUpdate;
    const scissorTest=renderer.getScissorTest(),ratio=renderer.getPixelRatio();
    renderer.getViewport(this.viewport);
    renderer.getScissor(this.scissor);
    // Use the display framebuffer, like the water reflection. Changing the
    // output colour space mid-frame compiles fresh variants of every new
    // street material as it enters the mirror. Limit the copy on small screens.
    const {width:w,height:h}=renderer.domElement;
    const factor=Math.min(16,Math.floor(w/24),Math.floor(h/7));
    if(factor<1)return;
    const width=24*factor,height=7*factor;
    if(this.texture.image.width!==width){
      this.texture.dispose();
      this.texture=this.material.map=this.allocate(width,height);
    }
    root.visible=false;
    try{
      shadow.autoUpdate=false;
      shadow.needsUpdate=false;
      renderer.setViewport(0,0,width/ratio,height/ratio);
      renderer.setScissor(0,0,width/ratio,height/ratio);
      renderer.setScissorTest(true);
      renderer.render(scene,camera);
      renderer.copyFramebufferToTexture(this.texture);
      return {calls:renderer.info.render.calls,triangles:renderer.info.render.triangles};
    }finally{
      renderer.setViewport(this.viewport);
      renderer.setScissor(this.scissor);
      renderer.setScissorTest(scissorTest);
      shadow.autoUpdate=auto;
      shadow.needsUpdate=refresh;
      root.visible=true;
    }
  }
  dispose(){
    for(const mesh of this.panels)mesh.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
