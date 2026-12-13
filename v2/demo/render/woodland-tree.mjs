import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';

const TURN = Math.PI * (3 - Math.sqrt(5));
const HEIGHT = 2.8;

// Six main forks measured on the local oak scan, in fractions of trunk
// height (Y) and crown radius (XZ). The same outline appears in its atlas.
// Each row gives the attachment height, elbow, tip and upper leader.
const FORKS = [
  [.255, [.21,.35,.27], [.32,.45,.52], [.37,.60,.44]],
  [.288, [.28,.41,.06], [.52,.55,-.01], [.39,.69,-.10]],
  [.320, [.09,.48,-.14], [.06,.65,-.32], [.22,.77,-.38]],
  [.345, [-.20,.49,-.06], [-.36,.68,-.17], [-.28,.855,-.06]],
  [.368, [-.06,.45,.30], [-.10,.57,.46], [-.07,.72,.41]],
  [.386, [.05,.50,.17], [.07,.63,.24], [.12,.80,.20]],
];

const point = (x,y,z) => new Vector3(x,y*HEIGHT,z);
const trunkAt = y => point(.092*y+.012*Math.sin(16*y),y,.205*y+.014*Math.sin(17*y));

/** Built once per oak asset. Retain the two material slots of the local
 * scan, replacing its clipped leaf triangles and straight, open branches.
 * Build round sections in metric space before normalising for instancing. */
export function woodlandTreeGeometry() {
  let seed = 193;
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
  const jitter = amount => (random()*2-1)*amount;
  const positions=[], normals=[], uvs=[], indices=[];
  function vertex(p,n,u,v) {
    positions.push(p.x,p.y/HEIGHT,p.z);
    normals.push(n.x,n.y*HEIGHT,n.z);
    uvs.push(u,v);
  }

  // Parallel transport keeps a single seam down the back of a curved limb.
  function limb(path,radii,sides) {
    const stride=sides+1;
    const axis=new Vector3(), tangent=new Vector3(1,0,0), other=new Vector3();
    const normal=new Vector3(), offset=new Vector3();
    const ridges=Array.from({length:sides},()=>1+jitter(.096));
    let distance=0;
    for(const [i,p] of path.entries()) {
      if(i)distance+=p.distanceTo(path[i-1]);
      axis.subVectors(path[Math.min(i+1,path.length-1)],path[Math.max(0,i-1)]).normalize();
      if(Math.abs(tangent.dot(axis))>.96)tangent.set(0,1,0);
      tangent.addScaledVector(axis,-axis.dot(tangent)).normalize();
      other.crossVectors(axis,tangent);
      const start=positions.length/3;
      for(let j=0;j<=sides;j++) {
        const angle=(j%sides)*Math.PI*2/sides;
        normal.copy(tangent).multiplyScalar(Math.cos(angle)).addScaledVector(other,Math.sin(angle));
        offset.copy(p).addScaledVector(normal,radii[i]*ridges[j%sides]);
        vertex(offset,normal,j/sides*Math.max(1,Math.round(radii[0]*22)),distance*2.35);
        if(!i||j===sides)continue;
        const k=start+j;
        indices.push(k-stride,k+1-stride,k,k+1-stride,k+1,k);
      }
    }
    if(path.at(-1).y<0)return;
    // Close the exposed end, including when a player looks up from below.
    const first=positions.length/3;
    for(let j=0;j<sides;j++){
      const angle=j*Math.PI*2/sides;
      const radius=radii.at(-1)*ridges[j];
      offset.copy(path.at(-1)).addScaledVector(tangent,radius*Math.cos(angle))
        .addScaledVector(other,radius*Math.sin(angle));
      vertex(offset,axis,.5+.16*Math.cos(angle),.5+.16*Math.sin(angle));
      if(j>=2)indices.push(first,first+j-1,first+j);
    }
  }

  // Root tips run under the ground instead of ending in visible spikes.
  limb([-.016,.005,.027,.063,.135,.215,.255,.288,.32,.345,.368,.386,.399].map(trunkAt),
    [.116,.107,.081,.069,.061,.059,.060,.055,.048,.045,.039,.034,.014],14);
  for(let i=0;i<6;i++) {
    const a=TURN*i+jitter(.22), reach=.164+random()*.066;
    const root=(t,y,angle)=>point(reach*t*Math.cos(angle),y,reach*t*Math.sin(angle));
    limb([root(.18,.034,a),root(.43,.014,a+.13),root(.71,.004,a),root(1,-.012,a-.15)],
      [.045,.036,.021,.011],6);
  }

  const shoots=[];
  for(const [i,[y,bend,tip,leader]] of FORKS.entries()){
    const origin=trunkAt(y), elbow=point(...bend), end=point(...tip);
    const bearing=Math.atan2(end.z-origin.z,end.x-origin.x);
    const side=new Vector3(-Math.sin(bearing),0,Math.cos(bearing));
    const joint=origin.clone().lerp(elbow,.44).addScaledVector(side,jitter(.034));
    joint.y+=jitter(.025);
    const knuckle=elbow.clone().lerp(end,.58).addScaledVector(side,jitter(.046));
    const width=i===5 ? .033 : .039;
    limb([origin,joint,elbow,knuckle,end],[width,width*.89,.024,.016,.009],8);
    for(const sign of [-1,0,1]) {
      const start=sign===-1?elbow:sign===1?knuckle:end;
      const direction=bearing+sign*(.87+jitter(.23));
      const reach=.22+jitter(.045);
      const bud=sign ? start.clone().add(point(reach*Math.cos(direction),.104+jitter(.04),reach*Math.sin(direction)))
        : point(...leader);
      const mid=start.clone().lerp(bud,.52).addScaledVector(side,jitter(.042));
      mid.y-=.036;
      limb([start,mid,bud],[.016,.009,.004],5);
      shoots.push([bud,direction],[mid.clone().lerp(bud,.35),direction+sign*1.35]);
    }
    shoots.push([end,bearing],[knuckle,bearing-.91]);
  }

  const woodCount=indices.length;
  // Each spray begins exactly at its twig. Two folded halves and a curved
  // midrib replace the cut triangles of the simplified scan. The oak's UV
  // origin lies at the top of the image, its stem at (0.5, 1).
  for(const [origin,bearing] of shoots) {
    for(let i=0;i<8;i++){
      const yaw=bearing+TURN*i+jitter(.35), pitch=.36+jitter(.98);
      const along=new Vector3(Math.cos(yaw)*Math.cos(pitch),Math.sin(pitch),Math.sin(yaw)*Math.cos(pitch));
      const across=new Vector3(-Math.sin(yaw),0,Math.cos(yaw)).applyAxisAngle(along,jitter(1.37));
      const fold=new Vector3().crossVectors(across,along);
      const span=.196+random()*.154;
      const first=positions.length/3;
      for(let row=0;row<3;row++){
        const t=row*.5;
        for(let col=-1;col<=1;col++){
          const p=origin.clone().addScaledVector(along,t*span)
            .addScaledVector(across,col*span*.44).addScaledVector(fold,span*((row===1 ? .12 : 0)-.14*col*col));
          const n=new Vector3(p.x,.43+Math.max(0,p.y/HEIGHT-.55),p.z)
            .addScaledVector(along,.38).addScaledVector(across,.27*col).normalize();
          vertex(p,n,.5+col*.5,1-t);
          if(row===0||col===-1)continue;
          const k=first+row*3+col+1;
          indices.push(k-4,k-3,k-1,k-3,k,k-1);
        }
      }
    }
  }
  let height=0,radius=1;
  for(let i=0;i<positions.length;i+=3){
    height=Math.max(height,positions[i+1]);
    radius=Math.max(radius,Math.hypot(positions[i],positions[i+2]));
  }
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
  geometry.setAttribute('normal',new Float32BufferAttribute(normals,3));
  geometry.setAttribute('uv',new Float32BufferAttribute(uvs,2));
  geometry.setIndex(indices);
  // BufferGeometry.scale uses the inverse transpose and normalises all
  // normals, including the volume normals shared by both sides of a leaf.
  geometry.scale(1/radius,1/height,1/radius);
  geometry.addGroup(0,woodCount,0);
  geometry.addGroup(woodCount,indices.length-woodCount,1);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
