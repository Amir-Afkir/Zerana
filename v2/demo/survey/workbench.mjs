import './workbench.css';
import * as THREE from 'three';
import earcut from 'earcut';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { splitStoreyStep } from '../../src/generation/buildings/storey-step.ts';
import { semoyShopFrame, semoyShopSurvey, semoyShopVolume, validSemoyShopSurvey } from '../regional/sites/semoy/shop-survey.mjs';
import { semoyShopRoof } from '../regional/sites/semoy/shop-roof.mjs';

const $=id=>document.getElementById(id);
const reference=createGeoAnchor(geodeticDegrees(1.94936,47.932035,110));
const frame=semoyShopFrame(reference);
const scene=new THREE.Scene();
scene.background=new THREE.Color(0x758586);
const camera=new THREE.PerspectiveCamera(42,1,.1,360);
const renderer=new THREE.WebGLRenderer({antialias:true});
renderer.setPixelRatio(Math.min(1.5,devicePixelRatio));
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.toneMapping=THREE.NeutralToneMapping;
renderer.domElement.setAttribute('aria-label','Maquette 3D de l’épicerie');
$('model').append(renderer.domElement);
const controls=new OrbitControls(camera,renderer.domElement);
controls.minDistance=10;controls.maxDistance=92;controls.maxPolarAngle=Math.PI*.5-.045;
controls.target.set(18,3,-26);
const sun=new THREE.DirectionalLight(0xffe6c6,2.4);
sun.position.set(-14,28,12);
scene.add(sun,new THREE.HemisphereLight(0xd1e8f4,0x596152,1.52));
const ground=new THREE.Mesh(new THREE.PlaneGeometry(200,200),new THREE.MeshStandardMaterial({color:0x7d8470}));
ground.rotation.x=-Math.PI/2;ground.position.y=-.065;
scene.add(ground);
const grid=new THREE.GridHelper(80,40,0x8b9084,0x8b9084);
grid.position.set(18,.005,-23);
scene.add(grid);

const materials=Object.fromEntries(Object.entries({plaster:0xe9e5d9,slate:0x43515b,deck:0x969185,
  glazing:0x475e67,timber:0x2d5870,trim:0xc2c0b3,metal:0x617478}).map(([kind,color])=>
  [kind,new THREE.MeshStandardMaterial({color,roughness:kind==='glazing'?.33:.79,side:THREE.DoubleSide})]));

function face(target,polygon){
  for(let i=1;i<polygon.length-1;i++)target.push(...polygon[0],...polygon[i],...polygon[i+1]);
}
const lift=([x,,z],y)=>[x,y,z];

function wall(target,a,b,low,high){
  face(target,[lift(a,low),lift(b,low),lift(b,high),lift(a,high)]);
}

function deck(target,ring,y){
  const indices=earcut(ring.flatMap(([x,,z])=>[x,z]));
  for(let i=0;i<indices.length;i+=3)face(target,indices.slice(i,i+3).map(index=>lift(ring[index],y)));
}

function facade(targets,points,edge,rows,low){
  const a=points[edge],b=points[(edge+1)%points.length];
  if(!a||!b)return;
  const length=Math.hypot(b[0]-a[0],b[2]-a[2]), dx=(b[0]-a[0])/length,dz=(b[2]-a[2])/length;
  const axis=edge===5?1:0,station0=frame.project(a)[axis],station1=frame.project(b)[axis];
  if(Math.abs(station1-station0)<.1)return;
  const at=(along,y,depth)=>[a[0]+along*dx+depth*dz,y,a[2]+along*dz-depth*dx];
  const panel=(target,left,right,bottom,top,depth)=>face(target,
    [at(left,bottom,depth),at(right,bottom,depth),at(right,top,depth),at(left,top,depth)]);
  for(const [station,width,sill,head,balcony] of rows){
    const middle=(station-station0)/(station1-station0)*length;
    const left=middle-width/2,right=middle+width/2;
    panel(targets.trim,left-.055,right+.055,low+sill-.04,low+head+.04,.018);
    panel(targets.glazing,left,right,low+sill,low+head,.024);
    panel(targets.trim,middle-.025,middle+.025,low+sill,low+head,.029);
    if(!balcony)continue;
    const [span,depth]=balcony,l=middle-span/2,r=middle+span/2;
    face(targets.trim,[at(l,low,.02),at(r,low,.02),at(r,low,depth),at(l,low,depth)]);
    panel(targets.trim,l,r,low-.14,low,depth);
    panel(targets.metal,l,r,low+.90,low+.95,depth);
    for(let d=l;d<=r;d+=.22)panel(targets.metal,d,d+.035,low+.04,low+.95,depth);
  }
}

function assemble(plan){
  const targets=Object.fromEntries(Object.keys(materials).map(name=>[name,[]]));
  for(const [feature,part] of Object.entries(plan.parts)){
    const ground=part.outline.map(point=>frame.at(point,0));
    const building=semoyShopVolume({id:`mapbox.mapbox-streets-v8/building/${feature}/preview`,outer:ground,
      holes:[],baseY:0},reference,0,plan);
    if(!building.storeyStep)throw new Error('Un raccord doit rejoindre chaque rive du bâtiment.');
    const {upper,lower}=splitStoreyStep(ground,building.storeyStep);
    const podium=building.storeyStep.height;
    for(const [i,p] of ground.entries())wall(targets.plaster,p,ground[(i+1)%ground.length],0,podium);
    for(const [i,p] of upper.ring.entries())wall(targets.plaster,p,upper.ring[(i+1)%upper.ring.length],podium,building.height);
    deck(targets.deck,lower.ring,podium);
    const [roof]=semoyShopRoof({...building,outer:upper.ring},building.height,reference,plan);
    for(const polygon of roof.surface)face(targets.slate,polygon);
    for(const polygon of roof.walls)face(targets.plaster,polygon);
    for(const polygon of roof.clerestories)face(targets.glazing,polygon);
    for(const [edge,rows] of Object.entries(part.windows))facade(targets,ground,Number(edge),rows,podium);
    const entry=part.datum?4:1;
    const a=ground[entry],b=ground[entry+1];
    const dx=b[0]-a[0],dz=b[2]-a[2],length=Math.hypot(dx,dz);
    const at=(t,y,offset)=>[a[0]+dx*t+dz/length*offset,y,a[2]+dz*t-dx/length*offset];
    if(part.datum){
      for(let i=0;i<5;i++){
        const start=i/5+.012,end=(i+1)/5-.012;
        wall(targets.timber,at(start,0,.03),at(end,0,.03),.2,2.62);
        wall(targets.glazing,at(start+.012,0,.042),at(end-.012,0,.042),i===2?.23:.53,2.25);
      }
    }else wall(targets.timber,at(.45,0,.025),at(.56,0,.025),0,2.13);
  }
  const group=new THREE.Group();
  for(const [kind,positions] of Object.entries(targets)){
    if(!positions.length)continue;
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.computeVertexNormals();
    group.add(new THREE.Mesh(geometry,materials[kind]));
  }
  return group;
}

const fields=[
  ['volumes','eave','Hauteur à l’égout',5.9,8.4,p=>p.height,'eave'],
  ['volumes','podium','Hauteur de l’aile basse',2.8,3.8,p=>p.height,'podium'],
  ['volumes','rise','Hauteur du toit',2.4,5.5,p=>p.height,'rise'],
  ['volumes','ridge','Faîtage principal (nord)',21.3,24.3,p=>p.roof,'ridge'],
  ['volumes','rear-north','Limite de l’aile basse (nord)',26.3,28.9,p=>p.roof,'rear'],
  ['volumes','return-ridge','Faîtage de l’aile (est)',10.7,13.7,p=>p.roof,'returnRidge'],
  ['openings','dormer','Largeur de la lucarne',1.25,2.95,p=>Object.values(p.parts)[0].dormers[0],'width'],
  ['openings','window','Fenêtre centrale (est)',13.7,16.9,p=>Object.values(p.parts)[0].windows[4][1],0],
  ['openings','balcony','Largeur du balcon gauche',1.5,3.2,p=>Object.values(p.parts)[0].windows[4][0][4],0],
];
let current=structuredClone(semoyShopSurvey), model;
const draw=()=>renderer.render(scene,camera);
function status(message,error=false){
  $('status').textContent=message;
  $('status').toggleAttribute('data-error',error);
}
function display(plan){
  if(!validSemoyShopSurvey(plan))throw new Error('Les mesures de ce relevé dépassent les limites du modèle.');
  const replacement=assemble(plan);
  if(model){
    scene.remove(model);
    for(const mesh of model.children)mesh.geometry.dispose();
  }
  model=replacement;current=plan;
  scene.add(model);draw();
}
function loadInputs(){
  for(const [,id,,,,get,key] of fields)$(id).value=get(current)[key];
}
for(const [group,id,label,min,max] of fields){
  const wrapper=document.createElement('label'),input=document.createElement('input');
  input.id=id;input.type='number';input.min=min;input.max=max;input.step='.01';input.required=true;
  wrapper.textContent=label;wrapper.append(input);$(group).append(wrapper);
}
$('survey-form').addEventListener('submit',event=>event.preventDefault());
$('survey-form').addEventListener('input',()=>{
  try{
    if(!$('survey-form').checkValidity())throw new Error('Vérifie les mesures saisies.');
    const edited=structuredClone(current);
    for(const [,id,,,,get,key] of fields)get(edited)[key]=$(id).valueAsNumber;
    const a=edited.parts['345781177'],b=edited.parts['345781180'],rear=edited.roof.rear;
    a.corner[1]=a.end[1]=b.start[1]=b.end[1]=rear;
    display(edited);status('Aperçu actualisé.');
  }catch(error){status(error.message,true);}
});
$('export').addEventListener('click',()=>{
  const link=document.createElement('a');
  const url=URL.createObjectURL(new Blob([JSON.stringify(current,null,2)+'\n'],{type:'application/json'}));
  link.href=url;link.download='shop-survey.json';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
  status('Relevé exporté.');
});
$('import').addEventListener('change',async event=>{
  const file=event.target.files?.[0];
  if(!file)return;
  try{
    if(file.size>50000)throw new Error('Le fichier dépasse 50 ko.');
    display(JSON.parse(await file.text()));loadInputs();status('Relevé chargé.');
  }catch(error){status(error.message,true);}
  finally{event.target.value='';}
});
$('reset').addEventListener('click',()=>{display(structuredClone(semoyShopSurvey));loadInputs();status('Relevé initial rétabli.');});
function orient(rear){
  camera.position.set(rear?47:39,rear?24:16,rear?-61:16);
  controls.update();draw();
}
$('front').addEventListener('click',()=>orient(false));
$('rear').addEventListener('click',()=>orient(true));
controls.addEventListener('change',draw);
new ResizeObserver(()=>{
  const {clientWidth:w,clientHeight:h}=$('model');
  if(!w||!h)return;
  camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h,false);draw();
}).observe($('model'));
display(current);loadInputs();orient(false);
