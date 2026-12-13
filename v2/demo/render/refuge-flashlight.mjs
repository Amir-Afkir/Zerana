import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const REACH=8;
const LENS_HEIGHT=.055;
const LENS_FORWARD=.141;

function flashlightBody() {
  const tube=(front,back,length,x,segments=16)=>
    new THREE.CylinderGeometry(front,back,length,segments).rotateZ(-Math.PI/2).translate(x,LENS_HEIGHT,0);
  const parts=[
    tube(.028,.028,.177,-.038),
    tube(.032,.032,.031,-.127),
    tube(.043,.027,.063,.078),
    tube(.046,.046,.039,.123),
    ...[-.093,-.064,-.035,-.006].map(x=>tube(.030,.030,.007,x)),
    new THREE.BoxGeometry(.033,.011,.021).translate(.028,.082,0),
  ];
  const geometry=mergeGeometries(parts);
  for(const part of parts)part.dispose();
  return geometry;
}

export class RefugeFlashlight {
  constructor(view) {
    this.view=view;
    this.body=flashlightBody();
    this.casing=new THREE.MeshStandardMaterial({color:0x444c3c,metalness:.34,roughness:.48});
    this.lens=new THREE.CircleGeometry(.033,18).rotateY(Math.PI/2).translate(LENS_FORWARD,LENS_HEIGHT,0);
    this.emitter=new THREE.MeshBasicMaterial({color:0xfff0cc});
    this.light=new THREE.SpotLight(0xffebcc,0,REACH,.58,.67,2);
    this.light.name='refuge-flashlight-beam';
    this.light.castShadow=true;
    this.light.shadow.autoUpdate=false;
    this.light.shadow.mapSize.set(384,384);
    this.light.shadow.camera.near=.04;
    this.light.shadow.camera.far=REACH;
    this.light.shadow.bias=-.00015;
    this.light.shadow.normalBias=.012;
    this.origin=new THREE.Vector3();
    this.target=new THREE.Vector3();
    view.scene.add(this.light,this.light.target);
  }

  instance(position,yaw) {
    const group=new THREE.Group();
    group.name='refuge-flashlight';
    group.position.fromArray(position);
    group.rotation.y=yaw;
    const body=new THREE.Mesh(this.body,this.casing);
    body.receiveShadow=true;
    group.add(body,new THREE.Mesh(this.lens,this.emitter));
    return group;
  }

  invalidate() {
    this.light.shadow.needsUpdate=true;
    this.view.renderer.shadowMap.needsUpdate=true;
  }

  focus(group,doorMotion,ceiling=false) {
    this.light.intensity=group ? (ceiling?41:24) : 0;
    this.light.angle=ceiling?1.09:.58;
    if (!group) return;
    group.localToWorld(ceiling?this.origin.set(0,-.14,0):this.origin.set(LENS_FORWARD+.018,LENS_HEIGHT,0));
    group.localToWorld(ceiling?this.target.set(.06,-2,0):this.target.set(2,.35,0));
    if (this.light.position.distanceToSquared(this.origin)>.0009 ||
        this.light.target.position.distanceToSquared(this.target)>.0009 || doorMotion!==this.doorMotion)
      this.invalidate();
    this.light.position.copy(this.origin);
    this.light.target.position.copy(this.target);
    this.doorMotion=doorMotion;
  }

  dispose() {
    this.light.removeFromParent();
    this.light.target.removeFromParent();
    this.light.shadow.dispose();
    for (const resource of [this.body,this.casing,this.lens,this.emitter]) resource.dispose();
  }
}
