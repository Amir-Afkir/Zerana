import { BufferAttribute, BoxGeometry, Color, MeshStandardMaterial } from 'three';
import { buildingSeed } from '../../src/generation/buildings/model.ts';
import { buildingOccupies } from '../../src/generation/dressing/street-greenery.ts';
import { facadeLevels } from '../../src/generation/buildings/storeys.ts';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const assetURL=new URL('../assets/streets/manhattan/street-kit.glb',import.meta.url);
const shapes={
  'ny-lamp':[[.14,4.76,.14,0,2.38,0,0x899093],[.25,.085,1.30,0,4.73,.63,0x535b5c]],
  'ny-hydrant':[[.29,.80,.30,0,.40,0,0xb4442c],[.42,.15,.25,0,.48,0,0x746657]],
  'ny-rack':[[.045,.92,.05,-.32,.46,0,0x889393],[.045,.92,.05,.32,.46,0,0x889393],[.66,.054,.05,0,.95,0,0x889393]],
  'ny-newspaper':[[.54,.99,.57,0,.495,0,0x375d50],[.40,.30,.02,0,.698,-.29,0xa9a090]],
  'ny-grate':[[.82,.028,1.10,0,.012,0,0x343632]],
  'ny-wayfinding':[[.075,2.77,.075,0,1.385,0,0x8e9696],[.65,.154,.04,0,2.70,0,0x415e51],
    [.043,.12,.52,0,2.54,0,0x415e51]],
  'ny-fire-escape':[[2.4,.046,.85,0,.014,.46,0x384040],[2.43,.045,.035,0,.96,.91,0x384040],
    ...[-1.18,-.59,0,.59,1.18].map(x=>[.028,.92,.034,x,.49,.91,0x384040])],
  'ny-fire-stair':[
    ...[.28,.82].map(z=>[3.4,.034,.036,.02,-1.31,z,0x384040,Math.PI*.278]),
    ...Array.from({length:6},(_,i)=>[.16,.031,.545,.96-i*.359,-.23-i*.42,.55,0x384040]),
  ],
};
export const manhattanRanges={
  'ny-lamp':{enter:33,leave:41,distance:Infinity},
  'ny-wayfinding':{enter:25,leave:32,distance:Infinity},
  'ny-hydrant':{enter:21,leave:28,distance:74},
  'ny-rack':{enter:20,leave:27,distance:64},
  'ny-newspaper':{enter:22,leave:28,distance:74},
  'ny-grate':{enter:13,leave:17,distance:48},
  'ny-fire-escape':{enter:42,leave:51,distance:115},
  'ny-fire-stair':{enter:42,leave:51,distance:115},
};

function paint(geometry,color) {
  const part=geometry.index ? geometry.toNonIndexed() : geometry.clone();
  for(const name of Object.keys(part.attributes))if(name!=='position'&&name!=='normal')part.deleteAttribute(name);
  part.clearGroups();
  const colors=new Uint8Array(part.attributes.position.count*3);
  const rgb=color.toArray().map(value=>Math.round(Math.max(0,Math.min(1,value))*255));
  for(let i=0;i<colors.length;i+=3)colors.set(rgb,i);
  part.setAttribute('color',new BufferAttribute(colors,3,true));
  return part;
}

export function distantManhattanFixture(kind) {
  const parts=shapes[kind].map(([width,height,depth,x,y,z,tint,roll=0])=>{
    const box=new BoxGeometry(width,height,depth).rotateZ(roll).translate(x,y,z);
    const part=paint(box,new Color(tint));
    box.dispose();
    return part;
  });
  const result=mergeGeometries(parts);
  for(const part of parts)part.dispose();
  return result;
}

export function manhattanFireEscapes(buildings = []) {
  const placements=[];
  for (const building of buildings) {
    const {outer,baseY,wallMaterial,floors,height,kind}=building;
    const seed=buildingSeed(building.id);
    if (wallMaterial!=='brick'||floors<3||height>30||building.minHeightMeters!==undefined||
        building.typology==='garage'||building.typology==='place-of-worship'||
        (kind!=='residential'&&kind!=='commercial')||seed%3===0)continue;
    const winding=Math.sign(outer.reduce((sum,[x,,z],i)=>{
      const [u,,v]=outer[(i+1)%outer.length];
      return sum+x*v-z*u;
    },0));
    const candidates=outer.map((a,i)=>{
      const b=outer[(i+1)%outer.length];
      const dx=b[0]-a[0],dz=b[2]-a[2];
      return {i,a,length:Math.hypot(dx,dz),dx,dz};
    }).filter(({i,length})=>length>=5.2&&!building.partyWallEdges?.includes(i))
      .sort((a,b)=>Number(b.i===building.entryEdge)-Number(a.i===building.entryEdge)||b.length-a.length);
    for (const {a,length,dx,dz} of candidates) {
      const x=a[0]+dx*.5,z=a[2]+dz*.5;
      const ox=winding*dz/length,oz=-winding*dx/length;
      const position=[x+.022*ox,baseY,z+.022*oz];
      const outside=[x+.76*ox,baseY,z+.76*oz];
      const clear=[-1.25,0,1.25].every(offset=>!buildings.some(other=>other!==building&&buildingOccupies(
        [outside[0]+dx/length*offset,baseY,outside[2]+dz/length*offset],.27,other)));
      const floorsPlan=facadeLevels(building,height,building.groundFloorUse);
      if (!clear || floorsPlan.first<2.75 || floorsPlan.upper<2.30)continue;
      const count=Math.min(3,floorsPlan.rows-1);
      for (let floor=0;floor<count&&placements.length+(floor?2:1)<=12;floor++) {
        const point=[position[0],baseY+floorsPlan.first+floorsPlan.upper*floor+.26,position[2]];
        const bearingRad=Math.atan2(ox,oz);
        placements.push({kind:'ny-fire-escape',position:point,bearingRad});
        if(floor)placements.push({kind:'ny-fire-stair',position:point,bearingRad,verticalScale:floorsPlan.upper/2.61});
      }
      break;
    }
    if(placements.length>=12)break;
  }
  return placements;
}

export async function loadManhattanStreetKit() {
  const { GLTFLoader }=await import('three/addons/loaders/GLTFLoader.js');
  const {scene}=await new GLTFLoader().loadAsync(assetURL.href);
  scene.updateMatrixWorld(true);
  const material=new MeshStandardMaterial({vertexColors:true,metalness:.28,roughness:.63});
  const geometries=new Set(), finishes=new Set(), models=new Map();
  try {
    for(const node of scene.children) {
      if(!Object.hasOwn(shapes,node.name))continue;
      const parts=[];
      node.traverse(mesh=>{
        if(!mesh.isMesh)return;
        geometries.add(mesh.geometry);
        finishes.add(mesh.material);
        parts.push(paint(mesh.geometry,mesh.material.color).applyMatrix4(mesh.matrixWorld));
      });
      const geometry=mergeGeometries(parts);
      for(const part of parts)part.dispose();
      if(!geometry)throw Error('MANHATTAN_MODEL_MISSING');
      models.set(node.name,{geometry,material});
    }
    if(models.size!==Object.keys(shapes).length)throw Error('MANHATTAN_STREET_KIT_INCOMPLETE');
    return models;
  }catch(error) {
    for(const model of models.values())model.geometry.dispose();
    material.dispose();
    throw error;
  }finally {
    scene.traverse(mesh=>{
      if(!mesh.isMesh)return;
      geometries.add(mesh.geometry);
      finishes.add(mesh.material);
    });
    for(const geometry of geometries)geometry.dispose();
    for(const finish of finishes)finish.dispose();
  }
}
