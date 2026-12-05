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

/** Close the skewed sides of a fitted roof with whole planes. Gable ends
 * remain vertical where the wall is perpendicular to the ridge. */
function fittedEaves(outline,planes,length,width,rise) {
  const winding=Math.sign(ringArea(outline));
  const slope=Math.min(1.2,2.4*rise/width)/rise;
  const cuts=[];
  for(const [i,[u,v]] of outline.entries()){
    const [x,z]=outline[(i+1)%outline.length], dx=(x-u)*length,dz=(z-v)*width;
    const span=Math.hypot(dx,dz);
    if(span<2||Math.abs(dx)<span*.4)continue;
    const axisX=-dz/span*winding*length,axisZ=dx/span*winding*width;
    const offset=-axisX*u-axisZ*v;
    if(outline.some(([a,b])=>axisX*a+axisZ*b+offset<-.10))continue;
    const midpoint=[(u+x)/2,(v+z)/2];
    if(Math.min(...planes.map(plane=>planeAt(plane,midpoint)))<.26)continue;
    cuts.push({span,plane:[axisX*slope,axisZ*slope,offset*slope+.12]});
  }
  return cuts.sort((a,b)=>b.span-a.span).slice(0,4).map(cut=>cut.plane);
}

/** Clip the roof planes to the real outline. Both scene levels use the
 * same planes and the same gable margins, even on a footprint with extra nodes. */
export function fittedRoofFaces({outer,holes=[],roofAuthority,roofOrientation,roofStyle,roofHeight,roofDirectionDegrees,roofSection,roofFitted}, top) {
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
  if(roofFitted&&roofStyle!=='shed')planes.push(...fittedEaves(rings[0],planes,length,width,roofHeight));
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
