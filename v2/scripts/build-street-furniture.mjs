import { writeFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// GLTFExporter uses FileReader for Blob access in the browser.
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
};

const palette = {
  iron: [0x303735,.52,.57], zinc: [0x8c9799,.67,.47], dark: [0x242b2b,.14,.83],
  oak: [0x92613d,0,.81], oakLight:[0xab774b,0,.75], cast:[0x454947,.48,.74],
  enamel: [0xf3efe4,.22,.46], cord: [0xdad7cb,0,.97], orange: [0xc65427,.25,.46],
  blue: [0x186c89,.12,.43], print: [0x28586d,0,.7], concrete: [0x8d8980,0,.91],
  stone: [0xbdb6a4,0,.81], bronze: [0x67513a,.62,.65], red:[0x8d443a,.42,.58],
  lens: [0xf0dfb8,0,.31], glass: [0x96aead,.05,.22,.36],
};
const materials=new Map(Object.entries(palette).map(([name,[color,metalness,roughness,opacity=1]])=>[
  name,new THREE.MeshStandardMaterial({name,color,metalness,roughness,opacity,
    transparent:opacity<1,depthWrite:opacity===1,side:opacity<1?THREE.DoubleSide:THREE.FrontSide,vertexColors:true}),
]));
const scene=new THREE.Scene();
const up=new THREE.Vector3(0,1,0);
const v=point=>new THREE.Vector3(...point);

function model(name,size,build) {
  const group=new THREE.Group(), parts=new Map();
  group.name=name;
  const put=(raw,finish)=>{
    const geometry=raw.index?raw.toNonIndexed():raw;
    if(geometry!==raw)raw.dispose();
    geometry.deleteAttribute('uv');
    const position=geometry.attributes.position;
    const color=new Float32Array(position.count*3);
    for(let i=0;i<position.count;i++){
      const x=position.getX(i), y=position.getY(i), z=position.getZ(i);
      const grain=finish.startsWith('oak') ? .88+.10*Math.sin(x*92+y*171)+.035*Math.sin(z*12+x*205) : .96+.04*Math.sin(z*51+x*73+y*37);
      color.fill(Math.max(.73,Math.min(1,grain)),i*3,i*3+3);
    }
    geometry.setAttribute('color',new THREE.BufferAttribute(color,3));
    if(!parts.has(finish))parts.set(finish,[]);
    parts.get(finish).push(geometry);
  };
  const box=(size,center,finish,rotation=0)=>put(new THREE.BoxGeometry(...size).rotateZ(rotation).translate(...center),finish);
  const bevel=(size,center,finish,r=.016,rotation=0)=>{
    const [w,h,d]=size;
    r=Math.min(r,w*.18,h*.18,d*.23);
    const shape=new THREE.Shape();
    shape.moveTo(-w/2+r,-h/2+r);shape.lineTo(w/2-r,-h/2+r);shape.lineTo(w/2-r,h/2-r);
    shape.lineTo(-w/2+r,h/2-r);shape.closePath();
    put(new THREE.ExtrudeGeometry(shape,{depth:d-2*r,bevelEnabled:true,bevelThickness:r,
      bevelSize:r,bevelSegments:1,curveSegments:2,steps:1}).translate(0,0,-d/2+r).rotateZ(rotation).translate(...center),finish);
  };
  const rod=(a,b,r,finish,sides=8,tip=r)=>{
    const start=v(a),end=v(b),axis=end.clone().sub(start);
    if(axis.lengthSq()<1e-8)return;
    const rotation=new THREE.Quaternion().setFromUnitVectors(up,axis.clone().normalize());
    put(new THREE.CylinderGeometry(tip,r,axis.length(),sides).applyQuaternion(rotation).translate(...start.lerp(end,.5)),finish);
  };
  const pipe=(points,r,finish,segments=12,sides=7)=>{
    put(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(v)),segments,r,sides,false),finish);
  };
  const ring=(radius,tube,center,finish,segments=24,tubeSides=5)=>{
    put(new THREE.TorusGeometry(radius,tube,tubeSides,segments).rotateX(-Math.PI/2).translate(...center),finish);
  };
  build({box,bevel,rod,pipe,ring,put});
  for(const [finish,geometries] of parts){
    const merged=mergeGeometries(geometries);
    for(const geometry of geometries)geometry.dispose();
    merged.scale(...size.map(value=>1/value));
    const indexed=mergeVertices(merged);
    merged.dispose();
    group.add(new THREE.Mesh(indexed,materials.get(finish)));
  }
  scene.add(group);
}

model('bench',[.55,.85,1.55],({bevel,rod,pipe})=>{
  for(const z of [-.61,.61]){
    pipe([[-.215,.024,z],[-.17,.16,z],[-.03,.31,z],[.16,.41,z],[.227,.30,z],[.20,.15,z],[.232,.026,z]],.022,'cast',16);
    pipe([[-.173,.39,z],[-.154,.58,z],[-.22,.81,z]],.020,'cast');
    pipe([[-.18,.68,z],[-.039,.685,z],[.13,.64,z],[.193,.54,z],[.16,.426,z]],.018,'cast',16);
    for(const x of [-.215,.23])bevel([.09,.025,.073],[x,.025,z],'cast',.004);
    for(const x of [-.15,-.065,.02,.105,.19])rod([x,.445,z],[x,.450,z],.007,'zinc',6);
  }
  rod([.105,.32,-.61],[.105,.32,.61],.016,'cast');
  for(const [i,x] of [-.15,-.065,.02,.105,.19].entries())
    bevel([.073,.028,1.55],[x,.432+(2-Math.abs(2-i))*.002,0],i%2?'oakLight':'oak',.006);
  for(const [i,y] of [.56,.645,.728,.81].entries())
    bevel([.027,.073,1.55],[-.163-i*.022,y,0],i%2?'oakLight':'oak',.006,.25);
});

model('bus_stop',[.40,2.55,.18],({bevel,box,rod})=>{
  rod([0,0,0],[0,2.55,0],.030,'zinc',12,.024);
  rod([0,0,0],[0,.12,0],.056,'iron',12);
  bevel([.388,.275,.032],[0,2.32,0],'blue',.005);
  bevel([.338,.186,.011],[0,2.325,.022],'enamel',.002);
  // Raised bus pictogram and a separate route/timetable frame.
  bevel([.115,.078,.008],[-.09,2.324,.031],'print',.001);
  box([.081,.027,.005],[-.09,2.337,.036],'enamel');
  for(const x of [-.126,-.053])box([.020,.017,.007],[x,2.279,.035],'print');
  for(const [i,w] of [.084,.101,.063].entries())box([w,.009,.006],[.07,2.355-i*.022,.035],'print');
  bevel([.219,.345,.051],[0,1.61,.052],'iron',.007);
  bevel([.185,.31,.012],[0,1.61,.083],'enamel',.002);
  box([.162,.041,.004],[0,1.732,.092],'blue');
  for(let i=0;i<7;i++)box([.119-(i%3)*.016,.005,.004],[-.014,1.678-i*.029,.092],i%2?'print':'zinc');
});

model('soccer_goal',[7.32,2.44,1.9],({rod})=>{
  const x=3.60,front=.855,back=-.90,height=2.38;
  for(const side of [-1,1]){
    const u=side*x;
    rod([u,0,front],[u,height,front],.047,'enamel',12);
    rod([u,.047,front],[u,.047,back],.037,'enamel',10);
    rod([u,.047,back],[u,height,.18],.027,'zinc',8);
    rod([u,height,.18],[u,height,front],.025,'zinc',8);
    rod([u,.13,front],[u,.22,front],.049,'zinc',12);
  }
  rod([-x,height,front],[x,height,front],.047,'enamel',12);
  rod([-x,.05,back],[x,.05,back],.031,'enamel',8);
  const rows=12, cols=34, net=(i,j)=>{
    const u=i/cols,t=j/rows;
    return [-x+2*x*u,.075+t*(height-.075),back+(front-back)*t*.60-.06*Math.sin(u*Math.PI)*Math.sin(t*Math.PI)];
  };
  for(let i=0;i<=cols;i++)rod(net(i,0),net(i,rows),.006,'cord',4);
  for(let j=0;j<=rows;j++){
    const points=[0,.25,.5,.75,1].map(t=>net(t*cols,j));
    for(let i=1;i<points.length;i++)rod(points[i-1],points[i],.006,'cord',4);
    for(const side of [0,cols]){
      const p=net(side,j);
      rod(p,[p[0],p[1],front-.035],.006,'cord',4);
    }
  }
  for(const side of [0,cols])for(let i=1;i<9;i++){
    const f=i/9,a=net(side,0),b=net(side,rows);
    a[2]+=(front-a[2])*f;b[2]+=(front-b[2])*f;
    rod(a,b,.006,'cord',4);
  }
  for(let i=0;i<=cols;i++){
    const p=net(i,rows);
    rod(p,[p[0],height,front-.025],.006,'cord',4);
  }
});

model('basket',[1.45,3.75,1.15],({bevel,box,rod,ring})=>{
  bevel([.38,.054,.37],[0,.027,-.47],'zinc',.012);
  for(const x of [-.13,.13])for(const z of [-.59,-.34])
    rod([x,.041,z],[x,.071,z],.013,'dark',6);
  rod([0,.045,-.47],[0,3.43,-.47],.055,'zinc',12,.048);
  rod([0,3.43,-.47],[0,3.43,.183],.035,'zinc',10);
  rod([0,2.54,-.47],[0,3.38,.12],.030,'zinc',8);
  const y=3.36,z=.206;
  box([1.37,.024,.027],[0,y-.377,z],'enamel');
  box([1.37,.024,.027],[0,y+.377,z],'enamel');
  for(const x of [-.673,.673])box([.024,.731,.027],[x,y,z],'enamel');
  box([1.32,.73,.011],[0,y,z],'glass');
  for(const x of [-.254,.254])box([.020,.308,.011],[x,3.239,z+.016],'enamel');
  for(const h of [3.091,3.386])box([.512,.021,.011],[0,h,z+.016],'enamel');
  bevel([.19,.13,.028],[0,3.107,.229],'orange',.004);
  rod([0,3.075,.237],[0,3.075,.277],.027,'orange',8);
  const rimY=3.075,rimZ=.477;
  ring(.227,.011,[0,rimY,rimZ],'orange',32);
  for(const f of [.06,.21,.38])ring(.209-f*.22,.004,[0,rimY-f,rimZ],'cord',16);
  for(let i=0;i<12;i++){
    const start=i*Math.PI/6;
    const knot=(layer,k)=>{
      const angle=start+(layer%2?.24:0)+k*Math.PI/6;
      const radius=.213-layer*.028;
      return [Math.cos(angle)*radius,rimY-.025-layer*.118,rimZ+Math.sin(angle)*radius];
    };
    for(let layer=0;layer<3;layer++)for(const turn of [-1,0])rod(knot(layer,0),knot(layer+1,turn),.004,'cord',4);
  }
});

model('lamp',[1,1,1],({bevel,rod,pipe})=>{
  rod([0,0,0],[0,.099,0],.155,'cast',12,.133);
  rod([0,.099,0],[0,.49,0],.098,'cast',12,.074);
  rod([0,.49,0],[0,3.06,0],.058,'iron',10,.041);
  pipe([[0,2.92,0],[0,3.28,.01],[0,3.59,.18],[0,3.64,.52]],.038,'iron',19);
  pipe([[0,3.05,.006],[0,3.21,.26],[0,3.37,.48],[0,3.61,.50]],.014,'cast',10);
  rod([0,3.29,.51],[0,3.37,.51],.089,'cast',8,.12);
  rod([0,3.37,.51],[0,3.56,.51],.111,'lens',8,.146);
  rod([0,3.55,.51],[0,3.64,.51],.166,'iron',8,.069);
  bevel([.055,.15,.014],[.014,.60,.056],'cast',.004);
});

model('bin',[.45,.82,.45],({bevel,rod,ring})=>{
  rod([0,0,0],[0,.096,0],.12,'cast',16,.145);
  rod([0,.08,0],[0,.69,0],.167,'dark',16,.174);
  for(let i=0;i<20;i++){
    const a=2*Math.PI*i/20;
    const x=Math.cos(a)*.187,z=Math.sin(a)*.187;
    rod([x,.12,z],[x,.67,z],.017,'iron',5);
  }
  for(const y of [.105,.685,.79])ring(.19,.019,[0,y,0],'cast',24);
  bevel([.40,.07,.29],[0,.78,-.056],'iron',.019);
  rod([0,.775,-.15],[0,.811,-.15],.011,'zinc',6);
});

model('bollard',[.18,.78,.18],({rod,ring})=>{
  rod([0,0,0],[0,.12,0],.074,'cast',12,.066);
  rod([0,.086,0],[0,.73,0],.053,'iron',12,.043);
  rod([0,.724,0],[0,.775,0],.056,'cast',12,.018);
  ring(.048,.005,[0,.64,0],'enamel',12);
});

model('bus_shelter',[1.25,2.35,2.8],({bevel,box,rod})=>{
  for(const z of [-1.34,1.34])for(const x of [-.54,.50]){
    bevel([.18,.03,.17],[x,.017,z],'concrete',.006);
    bevel([.063,2.23,.062],[x,1.138,z],'iron',.007);
  }
  bevel([1.27,.072,2.84],[0,2.28,0],'iron',.012,-.065);
  for(const z of [-.92,0,.92]){
    box([.029,1.81,.045],[-.55,1.15,z],'zinc');
    box([.014,1.68,.846],[-.548,1.185,z-.425],'glass');
    box([.015,.057,.846],[-.536,1.11,z-.425],'enamel');
  }
  for(const z of [-1.335,1.335]){
    box([.99,1.66,.018],[-.023,1.17,z],'glass');
    box([.99,.062,.025],[-.023,1.11,z],'enamel');
  }
  for(const y of [.285,2.086])bevel([.055,.039,2.71],[-.534,y,0],'zinc',.008);
  bevel([.351,.061,1.86],[-.322,.468,0],'oak',.008);
  for(const z of [-.73,.73])rod([-.29,.028,z],[-.29,.45,z],.027,'iron');
  bevel([.037,.70,.43],[-.506,1.43,.93],'iron',.008);
  box([.009,.61,.35],[-.482,1.43,.93],'enamel');
  box([.012,.11,.35],[-.476,1.68,.93],'blue');
  for(let i=0;i<8;i++)box([.012,.008,.28-(i%3)*.04],[-.475,1.58-i*.052,.91],'print');
});

model('memorial',[1.15,1.9,1.15],({bevel,rod})=>{
  bevel([1.15,.146,1.15],[0,.073,0],'concrete',.035);
  bevel([.928,.18,.928],[0,.226,0],'stone',.026);
  bevel([.534,.32,.534],[0,.477,0],'stone',.022);
  rod([0,.62,0],[0,1.73,0],.35,'stone',4,.245);
  rod([0,1.73,0],[0,1.90,0],.245,'stone',4,.014);
  bevel([.37,.24,.026],[0,.47,.282],'bronze',.004);
  for(let i=0;i<5;i++)bevel([.232-(i%3)*.027,.006,.003],[0,.55-i*.038,.299],'dark',.001);
});

for(const name of ['fence','wood_fence'])model(name,[.1,1.11,1.7],({bevel,rod})=>{
  const timber=name==='wood_fence';
  const finish=timber?'oak':'iron';
  for(const z of [-.80,.80]){
    bevel([.064,1.10,.061],[0,.55,z],finish,.006);
    bevel([.081,.036,.082],[0,1.08,z],finish,.006);
  }
  for(const y of [.205,.809])bevel([.040,.041,1.65],[.014,y,0],finish,.003);
  for(let i=0;i<10;i++){
    const z=-.684+i*.152;
    if(timber)bevel([.025,.904,.102],[-.011,.529,z],i%3===0?'oakLight':'oak',.005);
    else rod([0,.14,z],[0,.98,z],.009,'cast',5);
    for(const y of [.21,.81])rod([-.013,y,z],[-.020,y,z],.005,'zinc',6);
  }
});

model('swing',[2.10,2.30,1.60],({bevel,rod,ring})=>{
  for(const x of [-.934,.934])for(const z of [-.68,.68]){
    rod([x,0,z],[x*.86,2.249,0],.053,'zinc',10,.043);
    rod([x,0,z],[x,.12,z],.059,'dark',10);
    rod([x,.965,z*.57],[x*.84,1.68,0],.026,'red',8);
  }
  rod([-1.01,2.249,0],[1.01,2.249,0],.051,'red',12);
  for(const x of [-.253,.253]){
    ring(.026,.008,[x,2.192,0],'zinc',10);
    rod([x,2.177,0],[x*.85,.51,0],.0065,'zinc',5);
    for(let y=.61;y<2.17;y+=.066){
      const a=x*(.85+(y-.51)*.15/1.667);
      ring(.009,.0023,[a,y,0],'zinc',6,3);
    }
  }
  bevel([.48,.047,.236],[0,.498,.007],'dark',.013);
});

const result=await new GLTFExporter().parseAsync(scene,{binary:true});
await writeFile(new URL('../demo/assets/streets/street-furniture.glb',import.meta.url),Buffer.from(result));
