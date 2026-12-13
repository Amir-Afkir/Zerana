// Offline experiment. Score authored stops against the walking cycle, without
// moving the root, time-warping the feet or touching the production graph.
import { readFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AnimationMixer, Vector3 } from 'three';

const loader=new GLTFLoader().register(parser=>({
  name:'geometry-only',
  beforeRoot(){for(const mesh of parser.json.meshes)for(const primitive of mesh.primitives)delete primitive.material;},
}));
const bytes=await readFile(new URL('../demo/assets/characters/zerana-survivor.glb',import.meta.url));
const {scene,animations}=await loader.parseAsync(Uint8Array.from(bytes).buffer,'');
const mixer=new AnimationMixer(scene);
const legs=['Left','Right'].flatMap(side=>['Foot','ToeBase','Leg','Hand'].map(part=>scene.getObjectByName(side+part)));
const vector=new Vector3();
function pose(name,phase){
  mixer.stopAllAction();
  const clip=animations.find(a=>a.name===name);
  const a=mixer.clipAction(clip).play();
  a.time=phase*clip.duration;
  mixer.update(0);
  scene.updateMatrixWorld(true);
  return legs.flatMap(bone=>bone.getWorldPosition(vector).toArray());
}
const stops=['walkStop','walkStopOther'];
const db=stops.flatMap(name=>Array.from({length:9},(_,i)=>pose(name,.08+i*.015)));
const gait=scene.userData.plantedGaits?.walk??{plant:.175,stride:1.55};
const samples=Array.from({length:120},(_,i)=>pose('walk',(i/120+gait.plant)%1));
function cost(a,b){
  let sum=0;
  for(let i=0;i<a.length;i++)sum+=(a[i]-b[i])**2;
  return sum;
}
const current=i=>{
  const angle=(i/120+1.35*.1/gait.stride-.42)*2*Math.PI;
  return Math.cos(angle)<0?13:4;
};
function match(i){
  let best=0;
  let error=Infinity;
  for(let j=0;j<db.length;j++){
    const d=cost(samples[i],db[j]);
    if(d<error){error=d;best=j;}
  }
  return best;
}
for(const fn of [current,match]){
  const choices=samples.map((_,i)=>fn(i));
  const rms=choices.map((pick,i)=>100*Math.sqrt(cost(samples[i],db[pick])/legs.length));
  let sum=0;
  const start=performance.now();
  for(let i=0;i<60000;i++)sum+=fn(i%120);
  const microseconds=(performance.now()-start)/60;
  console.log(JSON.stringify({method:fn.name,meanJointGapCm:rms.reduce((a,b)=>a+b)/120,
    maxJointGapCm:Math.max(...rms),changes:choices.filter((v,i)=>v!==choices[(i+119)%120]).length,
    microseconds,sum,poses:new Set(choices).size}));
}
