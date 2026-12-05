import earcut from 'earcut';
import { pitchedRoofFrame,roofDownhill } from '../../src/generation/buildings/roof.ts';

const EPS=1e-8;
const interpolate=(a,b,t)=>a.map((value,i)=>value+(b[i]-value)*t);
const planeAt=([u,v,k],point)=>u*point[0]+v*point[1]+k;

function below(points,plane,other) {
  if(!points.length)return points;
  const result=[];
  let a=points.at(-1), da=planeAt(plane,a)-planeAt(other,a);
  for(const b of points){
    const db=planeAt(plane,b)-planeAt(other,b);
    if(da < -EPS && db > EPS || da > EPS && db < -EPS)result.push(interpolate(a,b,da/(da-db)));
    if(db<=EPS)result.push(b);
    a=b; da=db;
  }
  return result;
}

const ringArea=ring=>ring.reduce((sum,[x,y],i)=>{
  const [u,v]=ring[(i+1)%ring.length];
  return sum+x*v-y*u;
},0);

const flatPlane=[0,0,0];

function reliefPanels(outer,holes,top,grid) {
  const {columns,rows,heights}=grid, width=columns-1, depth=rows-1;
  const xs=outer.map(p=>p[0]),zs=outer.map(p=>p[2]);
  const west=Math.min(...xs),north=Math.min(...zs);
  const dx=(Math.max(...xs)-west)/width,dz=(Math.max(...zs)-north)/depth;
  if(!(Math.min(dx,dz)>.04))return null;
  const rings=[outer,...holes].map(ring=>ring.map(([x,,z])=>[(x-west)/dx,(z-north)/dz]));
  const points=rings.flat(), holeIndices=[];
  let start=rings[0].length;
  for(const ring of rings.slice(1)){holeIndices.push(start);start+=ring.length;}
  const indices=earcut(points.flat(),holeIndices,2);
  const cells=[], used=new Uint8Array(width*depth);
  const height=(x,z)=>heights[z*columns+x];
  const flat=(x,z,y)=>!used[z*width+x]&&height(x,z)===y&&height(x+1,z)===y&&height(x,z+1)===y&&height(x+1,z+1)===y;
  // Keep the flat deck as large panels wherever the measured rise is constant.
  for(let z=0;z<depth;z++)for(let x=0;x<width;x++){
    if(used[z*width+x])continue;
    const a=height(x,z),b=height(x+1,z),c=height(x+1,z+1),d=height(x,z+1);
    let right=x+1,back=z+1;
    if(a===b&&a===c&&a===d){
      while(right<width&&flat(right,z,a))right++;
      while(back<depth){
        let col=x;
        while(col<right&&flat(col,back,a))col++;
        if(col<right)break;
        back++;
      }
      for(let row=z;row<back;row++)used.fill(1,row*width+x,row*width+right);
    }
    cells.push({x,z,right,back,a,b,c,d});
  }
  const surface=[],walls=[];
  const perimeter=[outer,...holes].flatMap(ring=>ring.map(([x,,z],i)=>{
    const [u,,v]=ring[(i+1)%ring.length], a=u-x, b=v-z;
    return {x,z,a,b,squared:a*a+b*b};
  }));
  // A merged lidar outline can contain the ridge of its neighbour. Bring the
  // measured mass down to a short eave at the edge of each visitable shell.
  const at=([u,v],rise)=>{
    const x=west+u*dx,z=north+v*dz;
    let maximum=rise;
    if(rise>6)for(const edge of perimeter){
      const a=x-edge.x,b=z-edge.z;
      const t=edge.squared ? Math.max(0,Math.min(1,(a*edge.a+b*edge.b)/edge.squared)) : 0;
      maximum=Math.min(maximum,6+13*Math.hypot(a-t*edge.a,b-t*edge.b));
    }
    return [x,top+maximum/10,z];
  };
  const positive=(ring)=>ring.length>=3&&Math.abs(ringArea(ring))>EPS;
  for(let i=0;i<indices.length;i+=3){
    const panel=indices.slice(i,i+3).map(index=>points[index]);
    const x=panel.map(p=>p[0]),z=panel.map(p=>p[1]);
    const left=Math.min(...x),right=Math.max(...x),front=Math.min(...z),back=Math.max(...z);
    for(const cell of cells){
      const {x,z,right:limit,back:rear,a,b,c,d}=cell;
      if(limit<=left+EPS||x>=right-EPS||rear<=front+EPS||z>=back-EPS)continue;
      let box=below(panel,[-1,0,x],flatPlane);
      box=below(box,[1,0,-limit],flatPlane);
      box=below(box,[0,-1,z],flatPlane);
      box=below(box,[0,1,-rear],flatPlane);
      if(!positive(box))continue;
      const rising=([u,v])=>a+(b-a)*(u-x)+(c-b)*(v-z);
      const falling=([u,v])=>a+(c-d)*(u-x)+(d-a)*(v-z);
      if(a+c===b+d){surface.push(box.map(p=>at(p,rising(p))));continue;}
      const low=below(box,[-1,1,x-z],flatPlane), high=below(box,[1,-1,z-x],flatPlane);
      if(positive(low))surface.push(low.map(p=>at(p,rising(p))));
      if(positive(high))surface.push(high.map(p=>at(p,falling(p))));
    }
  }
  const heightAt=([u,v])=>{
    const x=Math.max(0,Math.min(width-1,Math.floor(u))),z=Math.max(0,Math.min(depth-1,Math.floor(v)));
    const k=x+z*columns, a=heights[k], b=heights[k+1], c=heights[k+columns+1], d=heights[k+columns];
    return u-x>=v-z ? a+(b-a)*(u-x)+(c-b)*(v-z) : a+(c-d)*(u-x)+(d-a)*(v-z);
  };
  // Split boundary walls at the same grid lines and diagonals as the roof.
  for(const [index,outline] of rings.entries()){
    const ring=(ringArea(outline)>0)===(index===0)?outline:[...outline].reverse();
    for(const [i,p] of ring.entries()){
      const q=ring[(i+1)%ring.length],cuts=[0,1];
      for(const [a,b] of [[p[0],q[0]],[p[1],q[1]],[p[0]-p[1],q[0]-q[1]]]){
        for(let k=Math.floor(Math.min(a,b))+1;k<Math.max(a,b)-EPS;k++)cuts.push((k-a)/(b-a));
      }
      cuts.sort((a,b)=>a-b);
      let start=p,low=heightAt(start);
      for(let j=1;j<cuts.length;j++){
        if(cuts[j]-cuts[j-1]<=EPS)continue;
        const end=interpolate(p,q,cuts[j]), high=heightAt(end);
        if(Math.max(low,high)>EPS){
          const wall=[at(start,0)];
          if(low>EPS)wall.push(at(start,low));
          if(high>EPS)wall.push(at(end,high));
          wall.push(at(end,0));
          walls.push(wall);
        }
        start=end;low=high;
      }
    }
  }
  return surface.length ? {axis:[1,0,0],surface,walls} : null;
}

/** Clip the roof planes to the real outline. Both scene levels use the
 * same planes and the same gable margins, even on a footprint with extra nodes. */
export function fittedRoofFaces({outer,holes=[],roofAuthority,roofOrientation,roofStyle,roofHeight,roofDirectionDegrees,roofSection,roofRelief}, top) {
  if(roofRelief)return reliefPanels(outer,holes,top,roofRelief);
  if(!Number.isFinite(roofDirectionDegrees)||roofHeight<.12||!['gable','hip','shed'].includes(roofStyle))return null;
  if(roofAuthority!=='surveyed'&&(roofStyle==='shed'||pitchedRoofFrame(outer,roofOrientation,roofDirectionDegrees)))return null;
  const [dx,dz]=roofDownhill(roofDirectionDegrees), axis=[-dz,0,dx];
  const [ox,,oz]=outer[0];
  const projected=[outer,...holes].map(ring=>ring.map(([x,,z])=>[(x-ox)*axis[0]+(z-oz)*axis[2],(x-ox)*dx+(z-oz)*dz]));
  const eaves=projected[0];
  const u=eaves.map(p=>p[0]), v=eaves.map(p=>p[1]);
  const a=Math.min(...u), b=Math.min(...v), length=Math.max(...u)-a, width=Math.max(...v)-b;
  if(Math.min(length,width)<.4)return null;
  const rings=projected.map(ring=>ring.map(([u,v])=>[(u-a)/length,(v-b)/width]));
  const points=rings.flat(), holeIndices=[];
  let start=rings[0].length;
  for(const ring of rings.slice(1)){holeIndices.push(start);start+=ring.length;}
  const indices=earcut(points.flat(),holeIndices,2);
  const [ridge,farEave]=roofStyle==='gable'&&roofSection ? roofSection : [.5,0];
  const fall=(farEave-1)/(1-ridge);
  const planes=roofStyle==='shed' ? [[0,-1,1]] : [[0,1/ridge,0],[0,fall,1-fall*ridge]];
  if(roofStyle==='hip'){
    const slope=1/Math.min(.34,width/(2.4*length));
    planes.push([slope,0,0],[-slope,0,slope]);
  }
  const raised=(point,plane)=>Math.max(0,planeAt(plane,point))*roofHeight;
  const at=([u,v],rise)=>[ox+(a+u*length)*axis[0]+(b+v*width)*dx,top+rise,
    oz+(a+u*length)*axis[2]+(b+v*width)*dz];
  const surface=[], walls=[];
  for(const plane of planes)for(let i=0;i<indices.length;i+=3){
    let panel=[points[indices[i]],points[indices[i+1]],points[indices[i+2]]];
    for(const other of planes)if(plane!==other)panel=below(panel,plane,other);
    if(panel.length>=3&&Math.abs(ringArea(panel))>EPS)surface.push(panel.map(point=>at(point,raised(point,plane))));
  }
  for(const [index, outline] of rings.entries()){
    // The (parallel, downhill) projection reverses the x/z orientation.
    const ring=(ringArea(outline)<0)===(index===0)?outline:[...outline].reverse();
    for(const [i,p] of ring.entries())for(const [planeIndex,plane] of planes.entries()){
      const q=ring[(i+1)%ring.length];
      let first=0,last=1;
      for(const [otherIndex,other] of planes.entries()){
        if(plane===other)continue;
        const from=planeAt(plane,p)-planeAt(other,p), to=planeAt(plane,q)-planeAt(other,q);
        if(from>EPS&&to>EPS){last=-1;break;}
        if(otherIndex<planeIndex&&Math.abs(from)<EPS&&Math.abs(to)<EPS){last=-1;break;}
        if(from>EPS)first=Math.max(first,from/(from-to));
        if(to>EPS)last=Math.min(last,from/(from-to));
      }
      if(last-first<EPS)continue;
      const a=interpolate(p,q,first),b=interpolate(p,q,last);
      const ha=raised(a,plane),hb=raised(b,plane);
      if(Math.max(ha,hb)<.003)continue;
      const face=[at(a,0)];
      if(ha>.003)face.push(at(a,ha));
      if(hb>.003)face.push(at(b,hb));
      face.push(at(b,0));
      walls.push(face);
    }
  }
  return surface.length ? {axis,surface,walls} : null;
}
