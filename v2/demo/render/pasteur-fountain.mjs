import * as THREE from 'three';
import { MarchingCubes } from 'three/addons/objects/MarchingCubes.js';

// The protected composition has a projecting rock shelf, the figure above
// it and two low marble groups beside the cave entrance. These shapes are
// modelled from the public views and the mapped outline (PA45000050).
const clamp = (x,lo,hi) => Math.max(lo,Math.min(hi,x));
const V = (x,y,z) => new THREE.Vector3(x,y,z);

function stone(g,near,center,radii,seed,moss=false) {
  const mesh=new THREE.IcosahedronGeometry(1,near?9:3);
  const position=mesh.getAttribute('position');
  const colors=new Float32Array(position.count*3);
  const shade=new THREE.Color(), dark=new THREE.Color(0x555750), light=new THREE.Color(0xa6a090);
  const green=new THREE.Color(0x6c7051);
  const angle=seed*1.873, c=Math.cos(angle),s=Math.sin(angle);
  for(let i=0;i<position.count;i++){
    const u=position.getX(i),v=position.getY(i),w=position.getZ(i);
    const x=(u*c+w*s),z=(-u*s+w*c);
    const fracture=Math.sin(seed+6.9*x+2.7*v)*Math.cos(5.5*z-3.1*v);
    const grain=Math.sin(9.*x-7.*z+v*11.+seed);
    const radius=1.+.105*fracture+.033*grain;
    const shelf=clamp(v*1.32,-.87,.79)+.11*fracture-.086*x+.024*grain;
    const px=center[0]+x*radii[0]*radius,py=center[1]+shelf*radii[1];
    const pz=center[2]+z*radii[2]*radius;
    position.setXYZ(i,px,py,pz);
    const band=Math.sin(py*11.7+px*.57+pz*.31+1.5*fracture);
    shade.copy(dark).lerp(light,clamp(.53+.19*fracture+.13*band+.13*grain+.08*v,0,1));
    if(moss&&v>.22)shade.lerp(green,clamp((v-.22)*(.65+.57*grain),0,.87));
    if(py<.27)shade.multiplyScalar(.79+.69*Math.max(0,py));
    shade.toArray(colors,i*3);
  }
  mesh.computeVertexNormals();
  mesh.setAttribute('color',new THREE.BufferAttribute(colors,3));
  g.add(mesh);
}

function oval(parts,x,y,z,rx,ry,rz) {
  const inverse=[1/rx,1/ry,1/rz],scale=Math.min(rx,ry,rz);
  parts.push((a,b,c)=>{
    const dx=(a-x)*inverse[0],dy=(b-y)*inverse[1],dz=(c-z)*inverse[2];
    return (Math.sqrt(dx*dx+dy*dy+dz*dz)-1.)*scale;
  });
}

function limb(parts,origin,tip,startRadius,endRadius) {
  const [x,y,z]=origin,dx=tip[0]-x,dy=tip[1]-y,dz=tip[2]-z;
  const inverse=1/(dx*dx+dy*dy+dz*dz);
  parts.push((a,b,c)=>{
    const px=a-x,py=b-y,pz=c-z;
    const t=clamp((px*dx+py*dy+pz*dz)*inverse,0,1);
    const ex=px-t*dx,ey=py-t*dy,ez=pz-t*dz;
    return Math.sqrt(ex*ex+ey*ey+ez*ez)-startRadius-(endRadius-startRadius)*t;
  });
}

function robes(parts,x,z,bottom,top,width,depth,lean=.0) {
  parts.push((a,y,c)=>{
    const t=clamp((y-bottom)/(top-bottom),0,1),height=Math.max(bottom-y,y-top);
    const dx=a-x+lean*(1.-t),dz=(c-z)/depth;
    const radius=width*(1.-.52*t),nx=dx/radius;
    const raw=Math.sqrt(nx*nx+dz*dz);
    if(raw>1.3||height>.09)return Math.max((raw-1.)*radius,height);
    const fold=Math.sin(7.*Math.atan2(dz,nx)+2.5*t)*.075*(1.-.55*t);
    return Math.max((raw-1.-fold)*radius,height);
  });
}

function head(parts,x,y,z,size) {
  oval(parts,x,y,z,size*.72,size,size*.69);
  oval(parts,x+.01,y-.027,z+size*.36,size*.47,size*.63,size*.50);
  oval(parts,x,y+.015,z+size*.72,size*.18,size*.34,size*.24);
  oval(parts,x-.018,y+size*.65,z-size*.08,size*.61,size*.47,size*.65);
  oval(parts,x-.023,y+size*.39,z-size*.49,size*.43,size*.64,size*.39);
}

function fountainFigure(parts) {
  robes(parts,-.12,.15,2.77,4.14,.55,.31,.16);
  oval(parts,-.12,3.98,.12,.27,.39,.20);
  oval(parts,-.22,4.31,.10,.27,.40,.19);
  oval(parts,-.25,4.61,.12,.33,.32,.23);
  limb(parts,[-.28,4.74,.11],[-.31,5.08,.12],.132,.122);
  head(parts,-.32,5.22,.13,.237);
  // One arm is lifted above the head. The other supports the narrow vessel.
  limb(parts,[.015,4.64,.10],[.27,5.05,.10],.131,.103);
  limb(parts,[.27,5.05,.10],[.19,5.51,.17],.103,.075);
  limb(parts,[.19,5.51,.17],[.01,5.66,.25],.078,.074);
  limb(parts,[-.54,4.60,.07],[-.77,4.91,.28],.133,.096);
  limb(parts,[-.77,4.91,.28],[-.47,5.18,.32],.096,.075);
  oval(parts,-.31,5.60,.15,.25,.13,.22);
  limb(parts,[-.45,5.54,.12],[-.24,5.72,.15],.105,.10);
  oval(parts,-.25,5.72,.16,.17,.08,.15);
  limb(parts,[-.01,4.03,.22],[.35,3.34,.43],.132,.085);
  oval(parts,.37,3.28,.48,.12,.12,.24);
}

function seatedGroup(parts,side) {
  const x=2.63*side,z=2.19;
  // Broad plinth and the interleaved bodies prevent the groups from reading
  // as detached ornaments above the basin.
  oval(parts,x,.22,z,1.05,.31,.72);
  oval(parts,x-.59*side,.48,z-.18,.55,.44,.53);
  oval(parts,x+.69*side,.43,z-.24,.51,.38,.48);
  robes(parts,x,z,.17,1.08,.65,.52,-.22*side);
  oval(parts,x-.19*side,.91,z-.13,.31,.48,.25);
  oval(parts,x-.32*side,1.20,z-.12,.31,.37,.22);
  limb(parts,[x-.31*side,1.37,z-.09],[x-.36*side,1.57,z-.06],.113,.104);
  head(parts,x-.38*side,1.73,z-.05,.205);
  limb(parts,[x-.54*side,1.34,z],[x-.82*side,1.12,z+.31],.105,.083);
  limb(parts,[x-.82*side,1.12,z+.31],[x-.64*side,.85,z+.58],.084,.06);
  limb(parts,[x-.07*side,1.36,z-.12],[x+.25*side,1.16,z+.29],.103,.073);
  oval(parts,x+.23*side,.45,z+.30,.32,.29,.49);
  limb(parts,[x+.22*side,.60,z+.12],[x+.63*side,.54,z+.42],.18,.126);
  limb(parts,[x+.63*side,.54,z+.42],[x+.49*side,.18,z+.63],.128,.074);
  oval(parts,x+.48*side,.73,z-.20,.32,.27,.38);
  limb(parts,[x+.43*side,.79,z-.19],[x+.66*side,1.05,z-.19],.105,.085);
  head(parts,x+.71*side,1.15,z-.15,.17);
  limb(parts,[x+.24*side,.83,z-.21],[x+.12*side,1.02,z+.36],.105,.073);
  limb(parts,[x+.12*side,1.02,z+.36],[x-.12*side,1.14,z+.38],.074,.06);
}

function marble(g,parts,minimum,maximum,resolution,elevation=0) {
  const material=new THREE.MeshBasicMaterial();
  const surface=new MarchingCubes(resolution,material,false,false,20000);
  const [dx,dy,dz]=maximum.map((value,i)=>value-minimum[i]);
  let index=0;
  surface.isolation=0;
  for(let z=0;z<resolution;z++)for(let y=0;y<resolution;y++)for(let x=0;x<resolution;x++){
    let distance=Infinity;
    const px=minimum[0]+dx*x/resolution,py=minimum[1]+dy*y/resolution,pz=minimum[2]+dz*z/resolution;
    for(const shape of parts){
      const other=shape(px,py,pz);
      const blend=Math.max(.069-Math.abs(other-distance),0)/.069;
      distance=Math.min(distance,other)-blend*blend*.01725;
    }
    surface.field[index++]=-distance;
  }
  surface.update();
  const geometry=new THREE.BufferGeometry();
  for(const name of ['position','normal']){
    const array=surface.geometry.getAttribute(name).array.slice(0,surface.count*3);
    geometry.setAttribute(name,new THREE.BufferAttribute(array,3));
  }
  geometry.scale(dx/2,dy/2,dz/2).translate(minimum[0]+dx/2,minimum[1]+dy/2+elevation,minimum[2]+dz/2);
  geometry.normalizeNormals();
  const position=geometry.getAttribute('position'),colors=new Float32Array(position.count*3);
  const shade=new THREE.Color(),stain=new THREE.Color(0x9e9a86),white=new THREE.Color(0xebe8dd);
  for(let i=0;i<position.count;i++){
    const x=position.getX(i),y=position.getY(i),z=position.getZ(i);
    const grain=Math.sin(x*11+y*15-z*17)*Math.cos(x*7-y*12+z*13);
    const moisture=Math.max(0,1.04-y)*.34;
    shade.copy(white).lerp(stain,moisture+.10+.10*grain).toArray(colors,i*3);
  }
  geometry.setAttribute('color',new THREE.BufferAttribute(colors,3));
  surface.geometry.dispose();
  material.dispose();
  g.add(geometry);
}

export function pasteurFountain(g,near) {
  // Deep, shaded opening beneath the ledge. The stone banks support the
  // shelf rather than filling the mouth of the grotto.
  const pieces=[
    [[-.50,.35,-.65],[3.57,.72,2.28],.8],
    [[.11,1.18,-1.37],[3.20,1.34,1.40],1.7],
    [[-2.37,1.19,.48],[1.16,1.28,1.56],3.1],
    [[2.34,1.08,.13],[1.21,1.24,1.70],4.6],
    [[-1.11,1.88,-.08],[1.75,.48,1.77],2.7],
    [[1.52,1.81,-.43],[1.45,.52,1.61],4.1],
    [[-.28,2.57,.15],[3.31,.68,1.94],2.1,true],
    [[.97,2.71,-.79],[2.30,.65,1.35],6.1,true],
    [[-3.64,.45,1.25],[1.00,.64,.65],3.8,true],
    [[3.48,.55,1.10],[1.31,.77,.94],1.7,true],
    [[-1.26,.38,1.96],[.82,.47,.51],3.9],
    [[.73,.28,2.05],[.88,.36,.46],5.2],
    [[-2.67,.37,2.18],[1.08,.51,.73],3.3],
    [[2.61,.39,2.17],[1.18,.54,.75],1.2],
    [[-4.1,.22,1.74],[.69,.31,.57],2.2],
    [[4.29,.17,1.64],[.58,.27,.48],4.4],
  ];
  for (const [center,radii,seed,moss] of pieces)stone(g,near,center,radii,seed,moss);
  const figure=[];
  fountainFigure(figure);
  marble(g,figure,[-1.28,2.55,-.56],[.83,6.1,.95],near?49:29);
  for(const side of [-1,1]){
    const group=[];
    seatedGroup(group,side);
    const x=2.63*side;
    marble(g,group,[x-1.32,-.26,1.28],[x+1.32,2.12,3.14],near?42:25,.41);
  }
}
