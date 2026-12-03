import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const LIGHT_HEIGHT=.224;
const REACH=4.8;

function frameGeometry() {
  const parts=[
    new THREE.CylinderGeometry(.107,.114,.032,20).translate(0,.016,0),
    new THREE.CylinderGeometry(.086,.098,.061,20).translate(0,.063,0),
    new THREE.CylinderGeometry(.098,.092,.019,20).translate(0,.113,0),
    new THREE.CylinderGeometry(.093,.098,.021,20).translate(0,.304,0),
    new THREE.CylinderGeometry(.058,.093,.044,20).translate(0,.335,0),
    new THREE.CylinderGeometry(.058,.058,.019,16).translate(0,.366,0),
    new THREE.TorusGeometry(.081,.0055,6,16,Math.PI).translate(0,.368,0),
    new THREE.SphereGeometry(.014,8,6).translate(.102,.070,0),
  ];
  for (let i=0;i<6;i++) {
    const angle=(i+.5)*Math.PI/3;
    parts.push(new THREE.CylinderGeometry(.005,.007,.183,6).translate(.088*Math.cos(angle),.207,.088*Math.sin(angle)));
  }
  const geometry=mergeGeometries(parts);
  for(const part of parts)part.dispose();
  return geometry;
}

export class RefugeLantern {
  constructor(view) {
    this.view=view;
    this.frame=frameGeometry();
    this.frameMaterial=new THREE.MeshStandardMaterial({color:0x575041,metalness:.42,roughness:.48});
    this.globe=new THREE.CylinderGeometry(.066,.077,.177,20).translate(0,.207,0);
    this.unlit=new THREE.MeshStandardMaterial({color:0x6a583b,roughness:.45,metalness:.08});
    this.glow=new THREE.MeshBasicMaterial({color:0xffae51});
    this.wick=new THREE.SphereGeometry(.041,12,8).scale(.82,1.56,.82).translate(0,.212,.025);
    this.wickMaterial=new THREE.MeshBasicMaterial({color:0xffe6a3});
    this.light=new THREE.PointLight(0xffc279,0,REACH,2);
    this.light.name='refuge-lantern-light';
    this.light.castShadow=true;
    this.light.shadow.autoUpdate=false;
    this.light.shadow.mapSize.set(192,192);
    this.light.shadow.camera.near=.06;
    this.light.shadow.camera.far=REACH;
    this.light.shadow.bias=-.00032;
    this.light.shadow.normalBias=.018;
    this.position=new THREE.Vector3();
    this.view.scene.add(this.light);
  }

  instance(position) {
    const group=new THREE.Group();
    group.name='refuge-lantern';
    group.position.fromArray(position);
    const frame=new THREE.Mesh(this.frame,this.frameMaterial);
    const glass=new THREE.Mesh(this.globe,this.unlit);
    const wick=new THREE.Mesh(this.wick,this.wickMaterial);
    frame.receiveShadow=true;
    wick.visible=false;
    group.add(frame,glass,wick);
    return {group,glass,wick};
  }

  invalidate() {
    this.light.shadow.needsUpdate=true;
    this.view.renderer.shadowMap.needsUpdate=true;
  }

  focus(target,phase,dt,doorMotion) {
    if (target!==this.target) {
      if (this.target) {
        this.target.glass.material=this.unlit;
        this.target.wick.visible=false;
      }
      this.target=target;
      if (target) {
        target.glass.material=this.glow;
        target.wick.visible=true;
        this.invalidate();
      }
    }
    if (target) {
      this.position.set(0,LIGHT_HEIGHT,0);
      target.group.localToWorld(this.position);
      if (this.light.position.distanceToSquared(this.position)>.0009) this.invalidate();
      this.light.position.copy(this.position);
      if (doorMotion!==this.doorMotion) this.invalidate();
      this.doorMotion=doorMotion;
    }
    const intensity=target ? phase==='day' ? 5.5 : 10.5 : 0;
    this.light.intensity=THREE.MathUtils.damp(this.light.intensity,intensity,6,Math.min(dt,.1));
    if (intensity===0 && this.light.intensity<.015) this.light.intensity=0;
  }

  dispose() {
    this.light.removeFromParent();
    this.light.shadow.dispose();
    for (const resource of [this.frame,this.frameMaterial,this.globe,this.unlit,this.glow,this.wick,this.wickMaterial]) resource.dispose();
  }
}
