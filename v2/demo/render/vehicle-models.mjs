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
  for(const body of Object.keys(VEHICLE_BODY)){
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
  const exterior=new THREE.BufferGeometry();
  for(const [name,values] of [['position',position],['color',colors],['vehicleFinish',finishes]]) {
    exterior.setAttribute(name,new THREE.Float32BufferAttribute(values,3));
  }
  exterior.computeVertexNormals();
  const geometry=mergeGeometries([exterior,...parts]);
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

export function vehicleBatch(geometry,material,vehicles) {
  const mesh=new THREE.InstancedMesh(geometry,material,vehicles.length);
  const matrix=new THREE.Matrix4(), right=new THREE.Vector3(), up=new THREE.Vector3(), forward=new THREE.Vector3();
  for(const [index,vehicle] of vehicles.entries()){
    matrix.makeBasis(right.fromArray(vehicle.right),up.fromArray(vehicle.up),forward.fromArray(vehicle.forward));
    matrix.setPosition(...vehicle.position);
    mesh.setMatrixAt(index,matrix);
    mesh.setColorAt(index,palette[(vehicle.seed>>>5)%palette.length]);
  }
  mesh.name='procedural-parked-'+vehicles[0].body;
  mesh.castShadow=true;
  mesh.receiveShadow=true;
  mesh.computeBoundingSphere();
  return mesh;
}
