import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TYRE_RADIUS, VEHICLE_BODY } from '../../src/physics/parking-vehicles.ts';
import { disposeStreetModel } from './street-models.mjs';

const vehiclePack = new URL('../assets/streets/parked-cars.glb', import.meta.url);
const paint = { color: 0xffffff, roughness: .46, metalness: .20, paint: 1 };
const rubber = { color: 0x242521, roughness: .93 };
const trim = { color: 0x303437, roughness: .77 };
const glass = { color: 0x30414d, roughness: .21 };
const rim = { color: 0x757774, roughness: .58, metalness: .57 };
const plate = { color: 0xcecbb8, roughness: .72 };
const headlight = { color: 0xb7bdba, roughness: .25 };
const rearLight = { color: 0x973b37, roughness: .31 };
const palette = [0x788780,0xb0a99b,0x596a7b,0x7d4942,0x515453,0xa9aea8,0x646e58,0xb3ada0].map(hex=>new THREE.Color(hex));

function finishImportedVehicle(material) {
  material.onBeforeCompile=shader=>{
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>','#include <common>\nvarying float vVehicleHeight;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvVehicleHeight=position.y;');
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\nvarying float vVehicleHeight;')
      .replace('#include <color_fragment>',`
        // The opaque color texture stores the paint mask in its alpha channel.
        #ifdef USE_INSTANCING_COLOR
          float paintMask=smoothstep(.56,.94,diffuseColor.a);
          diffuseColor.rgb*=mix(vec3(1.),.24+2.25*vColor,paintMask);
        #endif
        float dust=(1.-smoothstep(.17,.73,vVehicleHeight))*.18;
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.105,.083,.061),dust);
      `)
      .replace('#include <opaque_fragment>',`
        vec3 viewer=normalize(vViewPosition);
        vec3 reflected=reflect(-viewer,normal);
        float horizon=smoothstep(-.10,.50,dot(reflected,vec3(viewMatrix[1])));
        float angle=1.-max(0.,dot(normal,viewer));
        float polish=1.-smoothstep(.15,.80,roughnessFactor);
        float daylight=.7;
        #if NUM_DIR_LIGHTS > 0
          daylight=clamp(length(directionalLights[0].color)*.50,.04,1.);
        #endif
        vec3 reflection=mix(vec3(.07,.08,.08),vec3(.26,.36,.48),horizon);
        outgoingLight+=reflection*daylight*polish*(.20+.40*angle*angle*angle);
        #include <opaque_fragment>
      `);
  };
  material.customProgramCacheKey=()=> 'parked-vehicle-import-v1';
}

export async function loadParkedVehicleModels() {
  const [response,{ GLTFLoader },{ MeshoptDecoder }]=await Promise.all([
    fetch(vehiclePack,{signal:AbortSignal.timeout(3500)}),
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ]);
  if(!response.ok)return null;
  const {scene}=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await response.arrayBuffer(),'');
  const models=new Map();
  for(const body of ['hatchback','estate']){
    const near=scene.getObjectByName(body+'-near');
    const distant=scene.getObjectByName(body+'-far');
    if(!near?.isMesh||!distant?.isMesh){
      const released=new Set();
      scene.traverse(mesh=>{if(mesh.isMesh)disposeStreetModel(mesh,released);});
      return null;
    }
    finishImportedVehicle(near.material);
    models.set(body,{near,distant});
  }
  return models;
}

export function disposeParkedVehicleModels(models) {
  const released=new Set();
  for(const {near,distant} of models?.values()??[]){
    disposeStreetModel(near,released);
    disposeStreetModel(distant,released);
  }
}

function tintGeometry(geometry, finish) {
  const { count }=geometry.attributes.position;
  const color=new THREE.Color(finish.color);
  const colors=new Float32Array(count*3), finishes=new Float32Array(count*3);
  for(let i=0;i<count;i++){
    color.toArray(colors,i*3);
    finishes.set([finish.roughness,finish.metalness??0,finish.paint??0],i*3);
  }
  geometry.deleteAttribute('uv');
  geometry.setAttribute('color',new THREE.BufferAttribute(colors,3));
  geometry.setAttribute('vehicleFinish',new THREE.BufferAttribute(finishes,3));
  if(geometry.index){
    const expanded=geometry.toNonIndexed();
    geometry.dispose();
    return expanded;
  }
  return geometry;
}

export function vehicleGeometry(body, distant = false) {
  const {width,length,roof,wheelbase,rearGlass}=VEHICLE_BODY[body];
  const w=width*.5, l=length*.5;
  const parts=[];
  const position=[],colors=[],finishes=[];
  function panel(points,finish,direction) {
    const [a,b,c]=points.map(point=>new THREE.Vector3(...point));
    const normal=b.sub(a).cross(c.sub(a));
    const order=normal.dot(new THREE.Vector3(...direction))<0 ? [...points].reverse() : points;
    const color=new THREE.Color(finish.color);
    for(let i=2;i<order.length;i++)for(const p of [order[0],order[i-1],order[i]]){
      position.push(...p);
      colors.push(color.r,color.g,color.b);
      finishes.push(finish.roughness,finish.metalness??0,finish.paint??0);
    }
  }
  const part=(geometry,finish)=>parts.push(tintGeometry(geometry,finish));
  const box=(x,y,z,dx,dy,dz,finish)=>part(new THREE.BoxGeometry(dx,dy,dz).translate(x,y,z),finish);
  if(distant){
    const truck=body==='delivery'||body==='bus'||body==='ambulance';
    const bus=body==='bus';
    const axle=wheelbase*.5;
    const r=bus ? .468 : truck ? .374 : TYRE_RADIUS;
    box(0,.52,0,width-.06,.53,length-.05,paint);
    box(0,.28,0,width-.19,.28,length-.45,rubber);
    if(truck){
      box(0,1.05,0,width-.07,.60,length-.05,paint);
      box(0,(roof+1.35)/2,-1,width-.03,roof-1.35,length-2,paint);
      box(0,bus?2.16:1.75,l-1,width-.2,bus?1.66:1.03,bus?2:1.36,glass);
      if(bus)box(0,2.2,-1,width,1.08,length-2.1,glass);
      box(0,1.4,-1,width,.22,length-2.06,body==='ambulance'?rearLight:trim);
    }else{
      for(const side of [-1,1])box(side*w*.99,.90,.86,.155,.091,.20,trim);
      box(0,.35,-l,w*1.78,.075,.075,trim);
      box(0,.437,-l-.045,.36,.076,.013,plate);
      const rear=body==='estate' ? -1.73 : -1.4;
      const front=1.02,mid=(front+rear)/2;
      for(const side of [-1,1]){
        const v=side*w;
        panel([[v*.92,.78,rear],[v*.92,.78,front],[v*.72,roof,.47],[v*.72,roof,rear+.38]],glass,[side,0,0]);
      }
      for(const [z,end,side] of [[rear,rear+.38,-1],[front,.47,1]]){
        panel([[-w*.92,.78,z],[w*.92,.78,z],[w*.72,roof,end],[-w*.72,roof,end]],glass,[0,0,side]);
      }
      box(0,roof-.025,mid-.08,w*1.50,.068,front-rear-.86,paint);
      if(body==='cab')box(0,roof+.1,-.28,.70,.2,.29,plate);
    }
    for(const z of [-axle,axle])part(new THREE.CylinderGeometry(r,r,width,8).rotateZ(Math.PI/2).translate(0,r,z),rubber);
    for(const side of [-1,1]){
      box(side*w*.68,.66,l-.015,w*.38,.10,.045,headlight);
      box(side*w*.68,.66,-l+.015,w*.38,.10,.045,rearLight);
    }
  }else if(body==='delivery'||body==='bus'||body==='ambulance'){
    fleetBody(body,distant,{box,part,w,l,roof,wheelbase});
    const result=mergeGeometries(parts);
    for(const piece of parts)piece.dispose();
    result.computeBoundingSphere();
    return result;
  }
  if(!distant){
    if(body==='cab'){
      box(0,roof+.047,-.36,.74,.1,.34,trim);
      box(0,roof+.145,-.36,.67,.13,.29,{color:0xffe6a3,roughness:.5});
      for(const side of [-1,1]){
        box(side*w*.99,.69,-.02,.024,.10,2.1,trim);
        if(!distant)for(let i=0;i<14;i++)box(side*w*1.003,.665+.05*(i%2),-.925+i*.145,.01,.049,.142,plate);
      }
    }
    const wheelArch=.37;
    const stations=[-l,-l+.15,-l+.32,l-.36,l-.16,l];
    for(const z of [-wheelbase*.5,wheelbase*.5]){
      for(const offset of [-1,-.866,-.5,0,.5,.866,1])stations.push(z+wheelArch*offset);
    }
    stations.sort((a,b)=>a-b);
    const outline=stations.map(z=>{
      const end=Math.abs(z)/l, nose=z>0 ? .095 : .067;
      const x=w-nose*Math.max(0,(end-.70)/.30)**2;
      const top=.835-(z>0 ? .165 : .072)*Math.max(0,(end-.49)/.51)**1.55;
      const wheel=Math.abs(Math.abs(z)-wheelbase*.5)/wheelArch;
      const skirt=wheel<1 ? .285+.373*Math.sqrt(1-wheel*wheel) : .285;
      return {z,x,top,skirt};
    });
    for(let i=1;i<outline.length;i++){
      const [a,b]=outline.slice(i-1,i+1);
      if(b.z-a.z<1e-5)continue;
      for(const side of [-1,1]){
        const shoulder=p=>[side*p.x*.87,p.top,p.z];
        const waist=p=>[side*p.x,Math.max(p.top-.145,p.skirt+.004),p.z];
        const skirt=p=>[side*p.x*.915,p.skirt,p.z];
        const crown=p=>[side*p.x*.48,p.top+.047,p.z];
        panel([skirt(a),skirt(b),waist(b),waist(a)],paint,[side,0,0]);
        panel([waist(a),waist(b),shoulder(b),shoulder(a)],paint,[side,.45,0]);
        panel([shoulder(a),shoulder(b),crown(b),crown(a)],paint,[side,1,0]);
      }
      panel([[-a.x*.48,a.top+.047,a.z],[a.x*.48,a.top+.047,a.z],
        [b.x*.48,b.top+.047,b.z],[-b.x*.48,b.top+.047,b.z]],paint,[0,1,0]);
    }
    for(const sign of [-1,1]){
      const {x,top,z}=sign<0 ? outline[0] : outline.at(-1);
      panel([[-x*.915,.285,z],[-x,.49,z],[-x*.87,top,z],[-x*.48,top+.047,z],
        [x*.48,top+.047,z],[x*.87,top,z],[x,.49,z],[x*.915,.285,z]],paint,[0,0,sign]);
      box(0,.35,z,x*1.78,.075,.075,trim);
      box(0,.49,z+sign*.012,sign>0 ? .63 : .38,.12,.038,trim);
      box(0,.437,z+sign*.045,.36,.076,.013,plate);
      for(const side of [-1,1]){
        const light=sign>0 ? headlight : rearLight;
        const near=side*x*.49, far=side*x*.91, y=top-.114;
        panel([[near,y,z+sign*.012],[far,y+.032,z+sign*.009],
          [far,y+.119,z+sign*.004],[near,y+.085,z+sign*.005]],light,[0,0,sign]);
      }
    }

    const roofRing=(x,y,front,rear)=>[[-x,y,front],[x,y,front],[x,y,rear],[-x,y,rear]];
    const belt=roofRing(w*.835,.855,1.10,rearGlass);
    const eaves=roofRing(w*.645,roof-.065,.52,rearGlass+.30);
    const top=roofRing(w*.54,roof,.42,rearGlass+.43);
    panel(top,paint,[0,1,0]);
    if(body==='estate')for(const side of [-1,1])box(side*w*.46,roof+.013,-.27,.035,.038,1.12,trim);
    const mix=(a,b,t)=>a.map((value,i)=>value+(b[i]-value)*t);
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      const outward=i===0 ? [0,0,1] : i===1 ? [1,0,0] : i===2 ? [0,0,-1] : [-1,0,0];
      panel([eaves[i],eaves[j],top[j],top[i]],paint,[outward[0],1,outward[2]]);
      const edges=[belt[i],belt[j],eaves[j],eaves[i]];
      panel(edges,trim,outward);
      const divisions=i%2 ? [[.045,.56],[.595,.94]] : [[.04,.96]];
      for (const [start,end] of divisions) {
        const at=(s,t)=>mix(mix(edges[0],edges[1],s),mix(edges[3],edges[2],s),t)
          .map((value,k)=>value+outward[k]*.003);
        if(body==='wreck'&&(i===1||i===2))continue;
        panel([at(start,.065),at(end,.065),at(end,.925),at(start,.925)],glass,outward);
        if(i===0&&!distant)for(const offset of [.13,.52]){
          const wiper=(s,t)=>at(s,t).map((value,k)=>value+(k===2 ? .004 : 0));
          panel([wiper(offset,.080),wiper(offset+.31,.145),wiper(offset+.31,.164),wiper(offset,.102)],trim,outward);
        }
        if(body==='estate'&&i===2&&!distant){
          const from=at(.33,.56), to=at(.52,.38);
          const shift=([x,y,z])=>[x-.04,y+.012,z-.003];
          panel([from,to,shift(to),shift(from)],{color:0x737572,roughness:.65},outward);
        }
      }
    }
    for(const side of [-1,1]){
      box(side*w*.99,.90,.86,.155,.091,.20,trim);
      box(side*w*.994,.677,.27,.031,.023,.135,trim);
      box(side*w*.994,.673,-.73,.031,.023,.135,trim);
      if(!distant){
        for (const z of [-.64,.36]) {
          panel([[side*w*.937,.421,z-.013],[side*w*.992,.669,z],
            [side*w*.992,.670,z+.014],[side*w*.937,.425,z+.002]],
            {color:0x8c8274,roughness:.65,paint:1},[side,0,0]);
        }
      }
      for(const z of [-wheelbase*.5,wheelbase*.5]){
        const wheelCenter=side*(w-.14);
        const disc=(radius,depth,x,finish)=>part(new THREE.CylinderGeometry(radius,radius,depth,distant ? 8 : 16,1)
          .rotateZ(Math.PI*.5).translate(x,TYRE_RADIUS,z),finish);
        disc(TYRE_RADIUS,.174,wheelCenter,rubber);
        if(distant){
          disc(.137,.012,wheelCenter+side*.089,rim);
          continue;
        }
        disc(.253,.191,wheelCenter,rubber);
        disc(.179,.020,wheelCenter+side*.098,rim);
        const hub=wheelCenter+side*.112;
        disc(.139,.010,hub,trim);
        disc(.044,.018,hub+side*.010,rim);
        const spokes=body==='estate'&&z<0&&side<0 ? 3 : 5;
        for(let i=0;i<spokes;i++){
          const angle=(i+.45)*Math.PI*2/spokes;
          const spoke=new THREE.BoxGeometry(.012,.112,.026).translate(0,.094,0).rotateX(angle)
            .translate(hub+side*.008,TYRE_RADIUS,z);
          part(spoke,rim);
        }
      }
    }
    if(body==='wreck'){
      // A folded bonnet, a dark cabin and a partly open passenger door.
      box(0,1.04,-.16,w*1.53,.39,1.61,{color:0x151515,roughness:.95});
      part(new THREE.BoxGeometry(1.46,.09,.92).rotateX(-.37).translate(0,1.0,1.48),paint);
      const door=(x,y,z,dx,dy,dz,finish)=>part(new THREE.BoxGeometry(dx,dy,dz)
        .translate(x,y,z).rotateY(-.60).translate(w*.97,0,.81),finish);
      door(0,.596,-.49,.08,.54,1.01,paint);
      door(0,1.115,-.49,.038,.49,.94,glass);
      door(0,1.37,-.49,.07,.045,1.02,trim);
      for(const z of [-.965,-.02])door(0,1.12,z,.06,.5,.044,trim);
      if(!distant)for(let i=0;i<6;i++)part(new THREE.BoxGeometry(.024,.012,.09)
        .rotateY(i*1.23).translate(w+.28+.18*Math.cos(i),.012,.08+.29*Math.sin(i)),rim);
    }
  }
  const exterior=new THREE.BufferGeometry();
  for(const [name,values] of [['position',position],['color',colors],['vehicleFinish',finishes]]) {
    exterior.setAttribute(name,new THREE.Float32BufferAttribute(values,3));
  }
  exterior.computeVertexNormals();
  const geometry=mergeGeometries(position.length?[exterior,...parts]:parts);
  exterior.dispose();
  for(const shell of parts)shell.dispose();
  geometry.computeBoundingSphere();
  return geometry;
}

export function vehicleMaterial() {
  const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.7,metalness:.18});
  material.onBeforeCompile=shader=>{
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>',`#include <common>
        attribute vec3 vehicleFinish;
        varying vec3 vVehicleFinish;
        varying vec3 vVehicleLocal;`)
      .replace('#include <color_vertex>',`${THREE.ShaderChunk.color_vertex.replace('vColor.xyz *= instanceColor.xyz;', 'vColor.xyz *= mix(vec3(1.),instanceColor.xyz,vehicleFinish.z);')}
        vVehicleFinish=vehicleFinish;
        vVehicleLocal=position;`);
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>',`#include <common>
        varying vec3 vVehicleFinish;
        varying vec3 vVehicleLocal;
        float vehicleDust(vec3 p){
          return fract(dot(fract(p*vec3(.1031,.11369,.13787)),fract(p.zxy*vec3(.1099,.151,.173)))*47.31);
        }`)
      .replace('#include <color_fragment>',`#include <color_fragment>
        float dust=vehicleDust(floor(vVehicleLocal*vec3(19.,23.,13.)));
        dust=mix(dust,.5,smoothstep(.011,.044,length(fwidth(vVehicleLocal))));
        float dirt=(1.-smoothstep(.19,.88,vVehicleLocal.y))*(.21+.30*dust);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.115,.095,.073),dirt*.68);
        diffuseColor.rgb*=1.-vVehicleFinish.z*max(0.,dust-.52)*.21;`)
      .replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
        roughnessFactor=clamp(vVehicleFinish.x+dirt*.34,0.12,1.);`)
      .replace('#include <metalnessmap_fragment>',`#include <metalnessmap_fragment>
        metalnessFactor=vVehicleFinish.y*(1.-dirt);`)
      .replace('#include <opaque_fragment>',`
        if(vVehicleFinish.x<.24){
          vec3 viewer=normalize(vViewPosition);
          vec3 reflected=reflect(-viewer,normal);
          vec3 up=vec3(viewMatrix[1]);
          float horizon=smoothstep(-.14,.47,dot(reflected,up));
          float fresnel=pow(1.-max(0.,dot(normal,viewer)),3.);
          float brightness=.8;
          #if NUM_DIR_LIGHTS > 0
            brightness=clamp(length(directionalLights[0].color)*.50,.08,1.);
          #endif
          vec3 reflectedSky=mix(vec3(.104,.118,.123),vec3(.29,.40,.52),horizon);
          outgoingLight=mix(outgoingLight,reflectedSky*brightness,.23+.46*fresnel);
        }
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey=()=> 'parked-vehicle-paint-v1';
  return material;
}

const fleetColors={cab:new THREE.Color(0xf7a908),bus:new THREE.Color(0xd0d5d4),
  ambulance:new THREE.Color(0xe0ded2),delivery:new THREE.Color(0xc4bfb1),wreck:new THREE.Color(0x75463b)};

// Low-frequency body panels stay common to both LODs. Lenses, mouldings,
// handrails, vents and hubs are discarded beyond the interaction band.
function fleetBody(body,distant,{box,part,w,l,roof,wheelbase}){
  const bus=body==='bus',medic=body==='ambulance';
  const blue={color:0x235182,roughness:.61},red={color:0xb53524,roughness:.62};
  const accent=bus?blue:medic?red:{color:0x886544,roughness:.64};
  const cabRoof=bus?roof-.12:2.39,front=l-(bus?0:.56),cabLength=bus?2.16:1.55;
  const z0=front-cabLength;
  box(0,.56,0,2*w-.33,.48,2*l-.16,rubber);
  box(0,1.025,0,2*w-.05,.56,2*l-.05,paint);
  box(0,(roof+1.26)/2,(z0-l)/2,2*w-.03,roof-1.26,z0+l,paint);
  box(0,(cabRoof+1.29)/2,front-cabLength/2,2*w-.2,cabRoof-1.29,cabLength,glass);
  box(0,cabRoof-.03,front-cabLength/2,2*w-.13,.15,cabLength+.04,paint);
  box(0,.55,l-.02,2*w-.11,.28,.13,trim);
  box(0,.53,-l+.02,2*w-.11,.22,.11,trim);
  box(0,.88,l-.009,w*.91,.30,.05,rubber);
  for(const y of [.785,.865,.945])box(0,y,l+.025,w*.83,.018,.023,rim);
  box(0,.91,l+.043,.106,.106,.017,plate);
  if(!bus){
    box(0,1.305,l-.30,w*1.94,.08,.54,paint);
    box(0,1.355,front+.011,w*1.84,.074,.064,trim);
    for(const s of [-1,1]){
      part(new THREE.BoxGeometry(.697,.022,.037).rotateZ(.22).translate(.46*s,1.486,front+.028),trim);
      box(s*(w-.2),1.061,l,.16,.065,.044,{color:0xd67427,roughness:.37});
      box(s*(w-.135),1.802,front+.017,.069,1.047,.048,rim);
      box(s*(w-.13),1.227,l-.27,.052,.025,.5,trim);
      box(s*(w-.139),1.073,l-.23,.074,.086,.36,plate);
      box(s*(w-.23),roof-.133,z0+.686,.164,.071,.052,{color:0xd67427,roughness:.37});
    }
    box(0,roof-.172,z0+.69,1.28,.19,.031,accent);
  }
  box(0,.55,l+.055,.52,.13,.02,plate);
  box(0,.55,-l-.05,.52,.13,.02,plate);
  if(bus){
    box(0,cabRoof-.27,front+.012,1.9,.27,.043,rubber);
    box(0,cabRoof-.27,front+.04,1.1,.064,.012,{color:0xad742c,roughness:.66});
    box(0,2,front+.019,.058,1.13,.052,trim);
    box(0,roof+.06,-.8,1.85,.19,4.7,rim);
    box(0,2.19,-l,1.87,.93,.05,glass);
  }else{
    box(0,(roof+cabRoof)/2,z0+.32,w*1.96,roof-cabRoof,.70,paint);
    if(medic)box(0,cabRoof+.092,front-.36,1.45,.14,.31,red);
    for(const side of [-1,1]){
      box(side*.48,1.85,-l,.85,1.94,.035,plate);
      box(side*.48,1.46,-l-.032,.86,.27,.03,accent);
      if(medic)box(side*.48,2.11,-l-.033,.62,.56,.035,glass);
      if(!distant)box(side*.11,1.11,-l-.05,.075,.29,.052,trim);
    }
  }
  for(const side of [-1,1]){
    box(side*(w-.12),(cabRoof+1.21)/2,front-.016,.085,cabRoof-1.21,.085,paint);
    box(side*(w-.1),(cabRoof+1.21)/2,z0+.05,.10,cabRoof-1.21,.13,paint);
    box(side*(w-.26),.91,l,.35,.17,.055,headlight);
    box(side*(w-.14),.88,-l,.17,.39,.06,rearLight);
    box(side*w,bus?1.39:1.54,-.03,.04,.26,2*l-.13,accent);
    if(bus){
      const size=(z0+l-.24)/6;
      box(side*w,2.22,(z0-l)/2,.048,1.26,z0+l-.18,trim);
      for(let j=0;j<6;j++){
        const z=z0-.12-size*(j+.5);
        box(side*(w+.026),2.22,z,.018,1.14,size-.086,glass);
        if(!distant)box(side*(w+.044),2.49,z,.016,.034,size-.092,rim);
      }
      if(side<0)for(const z of [1.01,front-.77]){
        box(side*(w+.06),1.58,z,.09,2.39,1.21,trim);
        for(const d of [-.27,.27])box(side*(w+.11),1.72,z+d,.02,1.84,.46,glass);
      }
    }else if(medic){
      box(side*w,2.17,-1.15,.048,.22,.78,red);
      box(side*w,2.17,-1.15,.048,.78,.22,red);
    }
    for(const z of [-wheelbase/2,wheelbase/2]){
      const r=bus?.468:.374;
      const wheel=(radius,depth,x,finish)=>part(new THREE.CylinderGeometry(radius,radius,depth,distant?8:16)
        .rotateZ(Math.PI/2).translate(side*x,r,z),finish);
      wheel(r,.248,w-.128,rubber);
      wheel(.60*r,.046,w+.006,rim);
      if(!distant)wheel(.31*r,.054,w+.038,trim);
    }
    if(distant)continue;
    box(side*(w+.072),1.71,front-.29,.38,.045,.055,trim);
    box(side*(w+.235),1.69,front-.29,.13,.32,.11,trim);
    box(side*w,1.05,z0+.23,.05,.05,.21,trim);
    box(side*w,roof-.09,(z0-l)/2,.05,.066,z0+l,rim);
    box(side*(w-.18),roof-.19,-l,.15,.082,.046,rearLight);
    if(bus)for(let j=0;j<6;j++)box(side*w,.78+j*.076,-l+.67,.022,.037,1.02,trim);
    else for(let j=0;j<5;j++)box(side*w,1.93+j*.13,-2.62,.022,.022,.49,rim);
  }
}

export function vehicleBatch(geometry,material,vehicles) {
  const mesh=new THREE.InstancedMesh(geometry,material,vehicles.length);
  const matrix=new THREE.Matrix4(), right=new THREE.Vector3(), up=new THREE.Vector3(), forward=new THREE.Vector3();
  for(const [index,vehicle] of vehicles.entries()){
    matrix.makeBasis(right.fromArray(vehicle.right),up.fromArray(vehicle.up),forward.fromArray(vehicle.forward));
    matrix.setPosition(...vehicle.position);
    mesh.setMatrixAt(index,matrix);
    const swatch=fleetColors[vehicle.body];
    mesh.setColorAt(index,swatch??palette[(vehicle.seed>>>5)%palette.length]);
  }
  mesh.name='procedural-parked-'+vehicles[0].body;
  mesh.castShadow=true;
  mesh.receiveShadow=true;
  mesh.computeBoundingSphere();
  return mesh;
}
