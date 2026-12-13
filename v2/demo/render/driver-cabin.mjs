import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { cabins, Instruments } from './cabin-instruments.mjs';
import { CabinMirror } from './cabin-mirror.mjs';

// Hide the exterior scan in this perspective. Its opaque windows are baked in.
const rubber=0x1d2123,graphite=0x343b3c;
function parts(list,material){
  const sections=[];
  for(const [shape,color,x,y,z,angle=0] of list){
    const g=shape.index?shape.toNonIndexed():shape;
    if(g!==shape)shape.dispose();
    g.rotateZ(angle).translate(x,y,z);
    const attr=new THREE.BufferAttribute(new Float32Array(g.attributes.position.count*3),3);
    const c=new THREE.Color(color);
    for(let i=0;i<attr.count;i++)attr.setXYZ(i,c.r,c.g,c.b);
    g.setAttribute('color',attr);
    g.deleteAttribute('uv');
    sections.push(g);
  }
  const combined=mergeGeometries(sections);
  sections.forEach(g=>g.dispose());
  return new THREE.Mesh(combined,material);
}
const box=(x,y,z,w,h,d,color,angle)=>[new THREE.BoxGeometry(w,h,d),color,x,y,z,angle];
const ring=(r,t,x,y,z,color)=>[new THREE.TorusGeometry(r,t,6,36),color,x,y,z];

export class DriverCabin {
  constructor(scene,body){
    this.body=body;
    const {rim,trim,dash}=cabins[body];
    const estate=body==='estate',taxi=body==='cab';
    const bevel=(x,y,z,w,h,d,r,color)=>[new RoundedBoxGeometry(w,h,d,1,r),color,x,y,z];
    this.root=new THREE.Group();
    this.root.matrixAutoUpdate=false;
    this.root.name='survival-cabin';
    this.material=new THREE.MeshStandardMaterial({roughness:.72,vertexColors:true});
    const dashboard=[
      bevel(0,.745,.984,1.77,.338,.68,.044,dash),
      bevel(0,.84,.638,1.66,.047,.03,.009,trim),
      box(0,.811,.629,1.66,.006,.02,rim),
      bevel(0,.853,1.65,1.54,.12,.89,.053,0x535a5a),
      box(0,1.523,.3,1.57,.14,.95,rubber),
      box(0,1.407,.781,.027,.108,.021,rubber),
      bevel(.007,1.355,.769,.245,.083,.038,.015,rubber),
      bevel(.345,.97,.755,.507,.212,.231,taxi?.012:.047,rubber),
      bevel(.345,.981,.65,.46,.159,.05,.019,0x101513),
      bevel(.345,1.061,.737,.504,.035,.267,.015,graphite),
      box(.345,1.048,.603,.438,.005,.006,rim),
      bevel(-.029,.835,.622,.254,.166,.065,.021,rubber),
      ...[-1,1].flatMap(s=>[
        [new RoundedBoxGeometry(.078,.803,.081,1,.022).rotateX(-.67),dash,s*.734,1.183,.885,s*.155],
        box(s*.847,.71,.21,.115,.56,1.76,dash),
        box(s*.817,.915,.21,.125,.061,1.76,rubber),
        box(s*.786,.852,.21,.022,.037,1.76,trim),
        bevel(s*.97,1,.62,.212,.133,.071,.029,rubber),
        box(s*.88,.961,.62,.18,.027,.045,graphite),
        box(.345+s*.163,.931,1.02,.224,.011,.036,rubber),
        ...(estate?[box(.345+s*.194,1.097,.803,.062,.032,.13,rubber)]:[]),
      ]),
      ...Array.from({length:6},(_,i)=>box(-.027,.827+.014*i,.586,.225,.005,.012,rim)),
      box(-.027,.861,.585,.012,.09,.015,graphite),
      ...(taxi?[
        bevel(-.07,.963,.779,.25,.108,.139,.017,graphite),
        box(-.07,.962,.706,.214,.066,.007,0x131e18),
        ...Array.from({length:5},(_,i)=>box(-.122+i*.029,.961,.7,.018,.024,.006,0xc7994e)),
      ]:[]),
      ...(estate?[
        bevel(-.44,.853,.635,.48,.12,.064,.024,trim),
        box(-.44,.852,.6,.116,.018,.018,rim),
      ]:[ring(.056,.006,-.291,.838,.626,rim)]),
    ];
    this.dash=parts(dashboard,this.material);
    this.wheel=parts([ring(.18,.016,0,0,0,estate?0x664332:rubber),
      ring(.18,.002,0,0,-.015,estate?0x977154:0x434d52),
      box(0,.18,-.016,.009,.025,.004,trim),
      bevel(0,0,0,.148,.105,.07,.029,graphite),box(0,0,-.037,.041,.018,.009,rim),
      ...[-1,1].flatMap(s=>[box(s*.105,.003,0,.145,.035,.038,rubber,s*.21),
        box(s*.108,.004,-.02,.061,.012,.006,trim,s*.21)]),
      box(0,-.098,0,.047,.141,.029,rim)],this.material);
    this.wheel.position.set(.345,.964,.367);
    this.wheel.rotation.x=.33;
    this.instruments=new Instruments(body);
    this.root.add(this.dash,this.wheel,this.instruments.screen);
    this.mirror=new CabinMirror(this.root);
    this.wipers=[-.41,.19].map(x=>{
      const blade=parts([box(.267,0,0,.53,.009,.012,rubber),
        box(.123,-.01,0,.27,.005,.01,graphite)],this.material);
      blade.position.set(x,.94,1.18);
      const pivot=new THREE.Group();
      pivot.position.copy(blade.position);pivot.rotation.x=-.67;
      blade.position.setScalar(0);pivot.add(blade);this.root.add(pivot);
      return blade;
    });
    this.scale=new THREE.Vector3();
    scene.add(this.root);
  }
  update(matrix,active,width,roof,night,sweep){
    this.root.visible=true;
    this.root.matrix.copy(matrix).scale(this.scale.set(width/1.76,roof/1.47,1));
    this.root.matrixWorldNeedsUpdate=true;
    this.wheel.rotation.z=(active.steering??0)*5;
    this.mirror.moving=Math.abs(active.speed)>.3;
    this.mirror.night=night;
    this.instruments.update(active,night);
    for(const blade of this.wipers)blade.rotation.z=.036+.72*(1-Math.cos(sweep));
  }
  dispose(){
    this.root.removeFromParent();
    this.mirror.dispose();
    this.instruments.dispose();
    for(const mesh of [this.dash,this.wheel,...this.wipers])mesh.geometry.dispose();
    this.material.dispose();
  }
}
