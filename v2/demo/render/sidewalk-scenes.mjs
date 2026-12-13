import * as THREE from 'three';
import { SIDEWALK_SCENES } from '../../src/generation/dressing/sidewalk-scenes.ts';

const cube=new THREE.BoxGeometry(), sack=new THREE.SphereGeometry(.5,7,5);
const globe=new THREE.SphereGeometry(.5,6,4);
const rim=new THREE.TorusGeometry(.466,.034,4,14);
const steel=0x657077, dark=0x24272b, rust=0x874432, ivory=0xe1dcca, orange=0xe06823;
const styles=new Map();

// Build the local templates once. Sizes in metres, origin at pavement level.
// The negative Z side faces the pedestrian route, positive Z faces traffic.
function template(kind){
  if(styles.has(kind))return styles.get(kind);
  const parts=[];
  const box=(x,y,z,w,h,d,color,angle=0,shape=cube)=>parts.push({shape,color:new THREE.Color(color),
    local:new THREE.Matrix4().makeRotationZ(angle).scale(new THREE.Vector3(w,h,d)).setPosition(x,y,z)});
  const rod=(ax,ay,bx,by,z,r,c)=>box((ax+bx)/2,(ay+by)/2,z,Math.hypot(ax-bx,ay-by),r,r,c,Math.atan2(by-ay,bx-ax));
  const crate=(x,y,z,w,h,d,paint)=>{
    box(x,y+h/2,z,w,h,d,paint);
    box(x-.06,y+h*.51,z,.075,h+.006,d+.01,0x92724d);
    box(x+.095,y+h*.56,z-d*.5-.005,.116,.085,.014,ivory);
  };
  if(kind==='street-coffee'||kind==='street-waste'||kind==='street-delivery'){
    const y=kind==='street-coffee'?.776:.022,x=kind==='street-coffee'?-.142:.13;
    const z=kind==='street-coffee'?-.045:-.285;
    // The top edge can lift in a gust. Printed lines share the leaf's deformation.
    const paper=(dx,dz,w,d,c,dy)=>parts.push({shape:cube,color:new THREE.Color(c),paper:x,
      local:new THREE.Matrix4().makeScale(w,.002,d).setPosition(x+dx,y+dy,z+dz)});
    paper(0,0,.259,.175,ivory,0);
    paper(0,-.058,.222,.024,0x353639,.003);
    paper(-.067,.01,.081,.063,0x667277,.003);
    for(let i=0;i<5;i++)paper(.046,-.024+i*.018,.108,.006,0x454846,.003);
  }
  if(kind==='street-delivery'||kind==='street-aid'){
    crate(-.26,0,0,.68,.47,.59,0x986c45);
    crate(.35,0,.05,.46,.32,.5,0xc09862);
    crate(-.29,.47,.03,.43,.28,.4,0xc29d69);
    if(kind==='street-aid'){
      box(-.12,.92,.035,.43,.33,.31,ivory);
      for(const s of [-1,1])for(const w of [.06,.21])box(-.12,.92,.035+s*.16,w,.27-w,.018,0xa93429);
    }else{
      for(const s of [-1,1])box(.35+s*.26,.385,.05,.14,.012,.5,0xb68758,s*.9);
    }
  }else if(kind==='street-waste'){
    for(const [x,z,r,y,c] of [[-.41,.09,.58,0,0x313336],[.35,.04,.65,0,0x1d2729],[-.06,-.22,.39,0,0x343838],[0,.1,.46,.26,0x26282a]]){
      box(x,y+r*.48,z,r,r*1.08,r*.78,c,-.17,sack);
      box(x+.04,y+r,z,.11,.14,.1,c,.32,sack);
    }
    box(.53,.022,-.32,.21,.045,.095,0x88917d,.04);
  }else if(kind==='street-bike'||kind==='street-scooter'){
    const bike=kind==='street-bike',r=bike?.318:.104,x=bike?.565:.46;
    for(const s of [-1,1]){
      box(s*x,r,0,r*2,r*2,r*2,dark,0,rim);
      box(s*x,r,0,.09,.09,.08,steel,0,sack);
      if(bike)for(let i=0;i<4;i++)box(s*x,r,0,r*1.83,.009,.009,steel,i*.785);
    }
    if(bike){
      for(const segment of [[-x,r,-.12,.74],[-x,r,.02,.29],[.02,.29,-.16,.83],[-.12,.74,.404,.78],[.02,.29,.404,.78]])
        rod(...segment,0,.036,rust);
      box(-.16,.843,0,.22,.07,.155,dark);
    }else box(0,.1,0,.77,.057,.14,0x609894);
    rod(x,r,.35,1,0,.044,steel);
    box(.35,1,0,.041,.046,.414,dark);
    rod(-.1,.19,-.2,0,-.08,.026,steel);
  }else if(kind==='street-coffee'){
    box(0,.74,0,.74,.062,.72,0x955d3e);
    box(0,.36,0,.087,.72,.087,dark);
    box(0,.04,0,.44,.066,.44,dark);
    for(const s of [-1,1]){
      box(s*.742,.46,0,.43,.05,.435,0x375955);
      for(const t of [-1,1]){
        box(s*.94,.47,.18*t,.032,.94,.037,steel);
        box(s*.56,.23,.18*t,.032,.46,.037,steel);
      }
      box(s*.94,.83,0,.047,.18,.44,0x375955);
      box(.15*s,.84,.16*s,.091,.143,.091,ivory);
    }
  }else if(kind==='street-suitcase'){
    for(const [x,w,h,c] of [[-.21,.465,.67,0x704433],[.275,.39,.45,0x586579]]){
      box(x,h/2+.05,0,w,h,.32,c);
      for(const s of [-1,1]){
        box(x+s*.12,.063,0,.058,.12,.19,dark);
        box(x+s*.12,h+.18,.115,.019,.29,.025,steel);
        box(x+s*.14,h*.5+.05,0,.033,h+.006,.328,dark);
      }
      box(x,h+.332,.115,.274,.039,.037,dark);
    }
  }else if(kind==='street-works'||kind==='street-scaffold'){
    const high=kind==='street-scaffold', span=high?1.39:.88, height=high?3.12:1;
    for(const x of [-span,span]){
      box(x,.07,0,.21,.14,.69,dark);
      for(const s of [-1,1])box(x,height/2,s*(high?.46:.2),.069,height,.069,steel);
    }
    if(high){
      box(0,3.15,0,2.94,.18,1.08,0x275645);
      for(const s of [-1,1])rod(s*span,.15,-s*span,3,.46,.047,steel);
      for(const y of [.44,1.03,2.65])box(0,y,-.46,2.78,.061,.061,steel);
    }else{
      for(const y of [.4,.8]){
        box(0,y,0,1.99,.209,.081,ivory);
        for(let i=-3;i<=3;i++)box(i*.27,y,0,.122,.179,.093,orange,-.48);
      }
      for(const x of [-span,span])box(x,1.04,0,.172,.181,.14,orange,0,sack);
    }
  }else if(kind==='street-meter'){
    box(0,.6,0,.079,1.2,.079,steel);
    box(0,1.286,0,.304,.437,.287,0x374349);
    for(const s of [-1,1])box(0,1.36,s*.148,.193,.096,.018,0x89a6bd);
    box(0,.063,0,.19,.127,.19,dark);
  }else if(kind==='street-subway'){
    const green=0x15473a,paint=0x305d52;
    // Shuttered stairs. The gate is solid, so there is no apparent path
    // through the sidewalk into a tunnel that has not been generated.
    box(0,.068,0,3.53,.145,1.64,steel);
    box(0,.154,0,3.31,.043,1.48,dark);
    for(let i=-6;i<=6;i++)box(i*.247,.188,0,.172,.028,1.46,0x444a4a);
    for(const s of [-1,1]){
      const z=s*.755;
      for(const x of [-1.66,0,1.66])box(x,.65,z,.093,1.22,.093,green);
      for(const y of [.35,1.16])box(0,y,z,3.48,.083,.086,paint);
      for(let i=-5;i<=5;i++)if(i)box(i*.28,.75,z,.035,.80,.037,green);
      box(1.66,1.72,z,.075,1.34,.075,green);
      box(1.66,2.40,z,.243,.253,.243,ivory,0,globe);
      box(1.66,2.49,z,.248,.16,.248,green,0,globe);
      box(s*1.665,.73,0,.073,.96,1.47,green);
      box(s*1.71,.76,0,.034,.143,1.44,orange);
    }
    box(1.66,2.02,0,.101,.413,1.52,0x161b1f);
    box(1.66,2.16,0,.11,.029,1.52,ivory);
    for(let i=0;i<3;i++)box(1.66,1.99,i*.264-.264,.116,.166,.166,[orange,ivory,orange][i],0,globe);
  }else if(kind==='street-vending'){
    box(0,.936,0,1.022,1.872,.752,0x933429);
    box(-.09,1.21,-.38,.71,1.05,.033,dark);
    for(let i=0;i<5;i++)for(let j=0;j<4;j++)if((i+j)%3!==0)
      box(i*.13-.35,.826+j*.245,-.4,.09,.156,.025,[ivory,0x406984,0xcd6028][(i+j*2)%3]);
    box(.377,1.34,-.38,.143,.37,.036,steel);
    box(-.084,.335,-.38,.56,.18,.032,dark);
  }
  styles.set(kind,parts);
  return parts;
}

export function sidewalkGeometry(items){
  const vertices=[],colors=[],normals=[],indices=[],paperMotion=[];
  const root=new THREE.Matrix4(), matrix=new THREE.Matrix4(), normal=new THREE.Matrix3(), v=new THREE.Vector3();
  for(const item of items){
    if(!Object.hasOwn(SIDEWALK_SCENES,item.kind))continue;
    root.makeRotationY(item.bearingRad).setPosition(...item.position);
    for(const {shape,color,local,paper} of template(item.kind)){
      matrix.multiplyMatrices(root,local);
      normal.getNormalMatrix(matrix);
      const {position,normal:n}=shape.attributes, start=vertices.length/3;
      for(let i=0;i<position.count;i++){
        v.fromBufferAttribute(position,i);
        paperMotion.push(paper===undefined?0:Math.round(255*THREE.MathUtils.clamp(
          .5+(v.applyMatrix4(local).x-paper)/.259,0,1)));
        v.fromBufferAttribute(position,i).applyMatrix4(matrix);
        vertices.push(v.x,v.y,v.z);
        v.fromBufferAttribute(n,i).applyNormalMatrix(normal);
        normals.push(Math.round(v.x*127),Math.round(v.y*127),Math.round(v.z*127));
        colors.push(Math.round(color.r*255),Math.round(color.g*255),Math.round(color.b*255));
      }
      for(const index of shape.index.array)indices.push(start+index);
    }
  }
  if(!indices.length)return null;
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
  geometry.setAttribute('normal',new THREE.Int8BufferAttribute(normals,3,true));
  geometry.setAttribute('color',new THREE.Uint8BufferAttribute(colors,3,true));
  geometry.setAttribute('paperMotion',new THREE.Uint8BufferAttribute(paperMotion,1,true));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

export function sidewalkMaterial(wind){
  const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.79,metalness:.085});
  material.customProgramCacheKey=()=> 'sidewalk-paper-v1';
  material.onBeforeCompile=shader=>{
    shader.uniforms.streetWindTime=wind;
    shader.vertexShader='attribute float paperMotion; uniform float streetWindTime;\n'+shader.vertexShader
      .replace('#include <begin_vertex>',`
        #include <begin_vertex>
        if(paperMotion>0.){
          float gust=smoothstep(.31,.96,sin(streetWindTime*1.38+modelMatrix[3].x*.19));
          transformed.y+=paperMotion*(.006+gust*(.038+.026*sin(streetWindTime*8.6)));
        }
      `);
  };
  return material;
}
