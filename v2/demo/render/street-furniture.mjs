import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// All fittings are authored in metres. Only the lamp is placed at 1:1.
// The other instance transforms already carry the full fixture dimensions.
const sizes={
  lamp:[1,1,1],bench:[.55,.85,1.55],bin:[.45,.82,.45],bollard:[.18,.78,.18],
  memorial:[1.15,1.90,1.15],bus_stop:[.40,2.55,.18],bus_shelter:[1.25,2.35,2.80],
};
const palette={
  iron:0x282f30,cast:0x393e3d,lens:0xf0dfb8,zinc:0x859195,dark:0x171d1d,
  oak:0x936741,oakLight:0xab774b,enamel:0xe6e1d3,
};
export const furnitureRanges={
  lamp:{enter:26,leave:32,distance:Infinity},bench:{enter:20,leave:25,distance:Infinity},
  bin:{enter:14,leave:19,distance:Infinity},bollard:{enter:14,leave:19,distance:Infinity},
};
const brass=[2.6,1.57,.72];
const up=new THREE.Vector3(0,1,0);

function fittings(kind,near){
  const [width,height,length]=sizes[kind];
  const pieces=new Map();
  function add(raw,finish,tint){
    raw.deleteAttribute('uv');
    raw.scale(1/width,1/height,1/length);
    const position=raw.attributes.position;
    const colors=new Float32Array(position.count*3);
    const color=new THREE.Color(near?0xffffff:palette[finish]);
    if(tint)color.multiply(new THREE.Color(...tint));
    for(let i=0;i<position.count;i++)color.toArray(colors,3*i);
    raw.setAttribute('color',new THREE.BufferAttribute(colors,3));
    if(!pieces.has(finish))pieces.set(finish,[]);
    pieces.get(finish).push(raw);
  }
  function box(w,h,d,x,y,z,finish,rotation=0,tint){
    add(new THREE.BoxGeometry(w,h,d).rotateZ(rotation).translate(x,y,z),finish,tint);
  }
  function post(lo,hi,bottom,top,finish,z=0,tint,x=0,sides=near?12:7){
    add(new THREE.CylinderGeometry(top,bottom,hi-lo,sides).translate(x,(lo+hi)/2,z),finish,tint);
  }
  function rod(a,b,r,finish,tint){
    const from=new THREE.Vector3(...a),to=new THREE.Vector3(...b);
    const axis=to.clone().sub(from);
    const rotation=new THREE.Quaternion().setFromUnitVectors(up,axis.clone().normalize());
    add(new THREE.CylinderGeometry(r,r,axis.length(),near?6:4,1,true)
      .applyQuaternion(rotation).translate(...from.lerp(to,.5)),finish,tint);
  }
  function tube(points,r,segments,finish,tint){
    const path=new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)));
    add(new THREE.TubeGeometry(path,segments,r,near?7:4,false),finish,tint);
  }

  if(kind==='lamp'){
    // Both LODs and the light pool use the same lantern centre (0,3.465,.51).
    const z=.51;
    post(0,.115,.157,.129,'cast');
    post(.097,.59,.109,.081,'cast');
    post(.55,3.12,.061,.043,'iron');
    tube([[0,3.07,0],[0,3.44,0],[0,3.765,.19],[0,3.777,.43],[0,3.69,z]],
      .039,near?16:6,'iron');
    tube([[0,3.02,0],[0,3.17,.145],[0,3.42,.235],[0,3.68,.112]],.016,near?10:4,'cast');
    // The additive halo is biased 15 cm toward the camera. Keep the centre
    // of the lens and its glazing bars inside that depth in either LOD.
    post(3.345,3.585,.111,.151,'lens',z);
    post(3.565,3.716,.226,.06,'iron',z);
    post(3.29,3.35,.067,.153,'cast',z);
    post(3.198,3.302,.018,.059,'cast',z);
    if(near){
      for(const [lo,hi,r1,r2] of [[.095,.139,.135,.113],[.476,.57,.099,.114],
        [.56,.633,.114,.066],[2.975,3.025,.052,.072],[3.02,3.083,.072,.052]]){
        post(lo,hi,r1,r2,'cast');
      }
      for(const [y,r] of [[.148,.111],[.546,.118],[3.018,.076]])post(y,y+.018,r,r,'cast',0,brass);
      for(let i=0;i<8;i++){
        const a=i*Math.PI/4,x=Math.cos(a),v=Math.sin(a);
        rod([x*.102,.159,v*.102],[x*.086,.488,v*.086],.012,'cast');
      }
      for(let i=0;i<6;i++){
        const a=i*Math.PI/3,x=Math.cos(a),v=Math.sin(a);
        rod([x*.115,3.344,z+v*.115],[x*.157,3.573,z+v*.157],.009,'iron');
        rod([x*.218,3.569,z+v*.218],[x*.059,3.717,z+v*.059],.008,'cast');
      }
      post(3.556,3.579,.227,.225,'cast',z,brass);
      post(3.337,3.356,.155,.155,'cast',z,brass);
      post(3.248,3.279,.055,.055,'cast',z,brass);
      post(3.67,3.766,.054,.041,'cast',z);
      tube([[0,3.28,.208],[0,3.29,.125],[0,3.36,.096],[0,3.389,.15],[0,3.35,.164]],
        .012,10,'cast',brass);
      box(.068,.165,.016,0,.802,.056,'cast');
    }
  }
  if(kind==='bench'){
    for(const z of [-.61,.61]){
      if(near){
        // Tie the five seat boards to the existing curved cast-iron legs.
        box(.45,.031,.034,.021,.402,z,'cast');
        tube([[-.17,.40,z],[-.045,.18,z],[.105,.18,z],[.206,.33,z]],.014,9,'cast');
        for(const y of [.56,.645,.728,.81]){
          const x=-.163-(y-.56)*.264;
          rod([x+.006,y,z],[x+.021,y,z],.011,'zinc');
          box(.013,.015,.013,x+.021,y,z,'zinc');
        }
        for(const x of [-.215,.23])post(0,.021,.043,.039,'cast',z,undefined,x,8);
      }else{
        rod([-.215,.017,z],[.17,.40,z],.026,'cast');
        rod([.23,.004,z],[.17,.40,z],.025,'cast');
        rod([-.16,.39,z],[-.22,.81,z],.021,'cast');
        tube([[-.18,.68,z],[.118,.64,z],[.16,.43,z]],.02,3,'cast');
      }
    }
    if(near){
      rod([-.11,.258,-.61],[-.11,.258,.61],.017,'cast');
      for(const z of [-.61,.61])rod([-.11,.26,z],[.014,.39,z],.015,'cast');
    }else{
      for(const [i,x] of [-.15,-.065,.02,.105,.19].entries())box(.073,.028,1.55,x,.433,0,i%2?'oakLight':'oak');
      for(const [i,y] of [.56,.645,.728,.81].entries())box(.027,.073,1.55,-.163-i*.022,y,0,i%2?'oakLight':'oak',.25);
    }
  }
  if(kind==='bollard'){
    post(0,.102,.084,.071,'cast');
    post(.084,.646,.057,.048,'iron');
    post(.604,.659,.055,.055,'enamel');
    post(.651,.708,.065,.052,'cast');
    post(.704,.776,.064,.023,'cast');
    if(near){
      post(.081,.134,.076,.059,'cast');
      post(.14,.158,.061,.061,'cast',0,brass);
      post(.573,.605,.048,.061,'cast');
      post(.659,.673,.069,.069,'cast',0,brass);
      post(.694,.728,.064,.063,'cast');
      for(let i=0;i<6;i++){
        const a=i*Math.PI/3,x=Math.cos(a),z=Math.sin(a);
        rod([x*.055,.152,z*.055],[x*.048,.58,z*.048],.005,'cast');
      }
    }
  }
  if(kind==='bin'){
    post(0,.112,.14,.164,'cast');
    post(.087,.676,.166,.175,'dark');
    post(.654,.689,.208,.212,'cast');
    for(const x of [-.175,.175])box(.026,.13,.105,x,.735,0,'iron');
    post(.785,.818,.213,.16,'iron');
    if(near){
      for(let i=0;i<18;i++){
        const a=i*Math.PI/9;
        add(new THREE.BoxGeometry(.046,.556,.023).translate(0,.382,.186).rotateY(a),
          'iron',i%3?[1.56,1.52,1.47]:[1.19,1.2,1.19]);
      }
      for(const y of [.104,.622])post(y,y+.024,.206,.206,'cast',0,brass);
      post(.776,.794,.212,.213,'cast');
      box(.104,.092,.012,0,.51,.201,'zinc');
      for(const x of [-.033,.033])box(.013,.046,.006,x,.51,.21,'iron');
    }else post(.112,.656,.193,.193,'iron');
  }
  if(kind==='memorial'){
    // The shaft of the original obelisk is a tapered diamond. Seat the
    // medallion past its front ridge, with two recessed bronze rings.
    const ledge=(y,h,a,b,finish)=>add(new THREE.CylinderGeometry(b/Math.SQRT2,a/Math.SQRT2,h,4)
      .rotateY(Math.PI/4).translate(0,y,0),finish);
    ledge(.318,.041,.89,.76,'stone');
    ledge(.639,.071,.58,.735,'stone');
    ledge(.683,.022,.74,.74,'bronze');
    ledge(.725,.064,.73,.664,'stone');
    ledge(1.692,.046,.53,.589,'stone');
    ledge(1.724,.018,.59,.59,'bronze');
    ledge(1.752,.038,.593,.494,'stone');
    add(new THREE.CylinderGeometry(.131,.103,.119,20).rotateX(Math.PI/2).translate(0,1.31,.24),'stone');
    add(new THREE.CylinderGeometry(.122,.122,.017,20).rotateX(Math.PI/2).translate(0,1.31,.306),'bronze');
    for(const r of [.077,.111])add(new THREE.TorusGeometry(r,.007,4,20).translate(0,1.31,.317),'bronze',brass);
    for(const side of [-1,1]){
      for(let i=0;i<4;i++)box(.043,.013,.01,side*(.014+.005*i),1.269+i*.022,.321,'bronze',side*.62,brass);
    }
    for(const x of [-.158,.158])for(const y of [.374,.566])box(.018,.018,.013,x,y,.298,'bronze',0,brass);
  }
  if(kind==='bus_stop'){
    post(.108,.151,.059,.032,'iron');
    for(const y of [1.525,1.698,2.156,2.458])post(y,y+.021,.038,.038,'zinc');
    post(2.51,2.548,.037,.019,'blue');
    for(const x of [-.183,.183])box(.015,.257,.059,x,2.32,.006,'blue');
    for(const y of [2.196,2.443])box(.39,.024,.062,0,y,.006,'blue');
    for(const x of [-.154,.154])for(const y of [2.251,2.398])
      add(new THREE.CylinderGeometry(.007,.007,.006,6).rotateX(Math.PI/2).translate(x,y,.031),'zinc');
    box(.388,.275,.023,0,2.32,-.033,'blue');
    box(.334,.174,.006,0,2.32,-.048,'enamel');
    box(.184,.072,.006,0,2.322,-.054,'print');
    box(.248,.016,.112,0,1.781,.051,'iron');
    for(const x of [-.101,.101])box(.012,.325,.025,x,1.61,.083,'zinc');
    box(.226,.023,.064,0,1.443,.064,'iron');
    for(let i=0;i<5;i++)box(.018,.012,.006,.064,1.678-i*.029,.093,'blue');
  }
  if(kind==='bus_shelter'){
    // The rear panes of the source model project past the left frame.
    // Refit them between the posts, with a matching safety stripe.
    for(const z of [-.89,0,.89]){
      box(.014,1.68,.862,-.548,1.185,z,'glass');
      box(.015,.057,.862,-.536,1.11,z,'enamel');
    }
    for(const z of [-.443,.443])box(.029,1.81,.045,-.55,1.15,z,'zinc');
    for(const y of [.285,2.086])box(.055,.039,2.71,-.534,y,0,'zinc');
    for(const z of [-1.34,1.34]){
      box(.99,1.66,.018,-.023,1.17,z,'glass');
      box(.99,.062,.025,-.023,1.11,z,'enamel');
      rod([-.54,1.865,z],[-.125,2.238,z],.019,'iron');
      rod([.5,1.861,z],[.15,2.215,z],.019,'iron');
    }
    for(const z of [-.81,0,.81]){
      tube([[-.52,.62,z],[-.285,.675,z],[-.195,.634,z],[-.195,.49,z]],.018,7,'iron');
    }
    box(.055,.108,2.832,-.598,2.274,0,'zinc');
    box(.062,.103,2.832,.594,2.196,0,'blue');
    box(.009,.61,.35,-.482,1.43,.93,'enamel');
    for(const x of [-.41,-.296,-.18])box(.101,.016,1.858,x,.505,0,'oak');
  }
  return pieces;
}

// Merge into the existing finishes once at import. Details add no new
// material groups or scene nodes, even on multi-material street fixtures.
export function refineFurniture(kind,parts,materials){
  if(!Object.hasOwn(sizes,kind))return;
  const additions=fittings(kind,true);
  const replace=kind==='lamp'||kind==='bin'||kind==='bollard';
  for(const [i,material] of materials.entries()){
    const batch=additions.get(material.name);
    if(!batch)continue;
    const source=parts[i];
    const refit=kind==='bus_shelter'&&['glass','enamel','zinc'].includes(material.name);
    if(!replace&&!refit)batch.push(source);
    else source.dispose();
    parts[i]=mergeGeometries(batch);
    for(const piece of batch)piece.dispose();
  }
}

export function distantFurniture(kind){
  const parts=[...fittings(kind,false).values()].flat();
  const geometry=mergeGeometries(parts);
  for(const part of parts)part.dispose();
  geometry.computeBoundingSphere();
  return geometry;
}
