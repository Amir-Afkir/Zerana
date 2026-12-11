import earcut from 'earcut';
import { pitchedRoofFrame,roofDownhill } from '../../src/generation/buildings/roof.ts';
import { profiledRoofStyles } from '../../src/generation/buildings/model.ts';
import { splitBuildingOutline,wallStationPoint } from '../../src/generation/buildings/storey-step.ts';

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
export { below as clipRoofPlane };

const ringArea=ring=>ring.reduce((sum,[x,y],i)=>{
  const [u,v]=ring[(i+1)%ring.length];
  return sum+x*v-y*u;
},0);

function crossSection(style,width,length,section){
  if(style==='shed')return [[0,-1,1]];
  if(style==='gambrel')return [[0,.72/.23,0],[0,.28/.27,1-.28/.27*.5],
    [0,-.28/.27,1+.28/.27*.5],[0,-.72/.23,.72/.23]];
  if(style==='barrel'){
    const points=Array.from({length:11},(_,i)=>{
      const angle=Math.PI*i/10;
      return [(1-Math.cos(angle))*.5,Math.sin(angle)];
    });
    return points.slice(1).map(([v,h],i)=>{
      const [a,b]=points[i], slope=(h-b)/(v-a);
      return [0,slope,b-slope*a];
    });
  }
  const [ridge,farEave]=style==='saltbox' ? [.64,.32] : section??[.5,0];
  const fall=(farEave-1)/(1-ridge);
  const planes=[[0,1/ridge,0],[0,fall,1-fall*ridge]];
  if(style==='hip'||style==='half-hip'){
    const inset=Math.min(.34,width/(2.4*length));
    const eave=style==='hip' ? 0 : .52, slope=(1-eave)/inset;
    planes.push([slope,0,eave],[-slope,0,eave+slope]);
  }
  return planes;
}

function convex(points){
  const turn=Math.sign(ringArea(points));
  return points.every(([u,v],i)=>{
    const [x,y]=points[(i+1)%points.length], [a,b]=points[(i+2)%points.length];
    return turn*((x-u)*(b-y)-(y-v)*(a-x))>=-EPS;
  });
}

function mergedIntervals(intervals){
  const merged=[];
  for(const [a,b] of intervals.filter(([a,b])=>b-a>EPS).sort(([a],[b])=>a-b)){
    const last=merged.at(-1);
    if(last&&a<last[1]+EPS)last[1]=Math.max(last[1],b);
    else merged.push([a,b]);
  }
  return merged;
}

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
export function fittedRoofFaces({outer,holes=[],roofAuthority,roofOrientation,roofStyle,roofHeight,roofDirectionDegrees,
  roofSection,roofProfile,roofFitted,roofTower,roofRim,height}, top, part) {
  const flat=!!part&&roofStyle==='flat', wallOffset=(part?.wallBase??top)-top;
  const profiled=flat||profiledRoofStyles.includes(roofStyle);
  if(!Number.isFinite(roofDirectionDegrees)||!flat&&roofHeight<.12||
    !profiled&&!['gable','hip'].includes(roofStyle))return null;
  if(!profiled&&roofAuthority!=='surveyed'&&pitchedRoofFrame(outer,roofOrientation,roofDirectionDegrees))return null;
  const [dx,dz]=roofDownhill(roofDirectionDegrees), axis=[-dz,0,dx];
  const [ox,,oz]=outer[0];
  const project=([x,,z])=>[(x-ox)*axis[0]+(z-oz)*axis[2],(x-ox)*dx+(z-oz)*dz];
  const projected=[outer,...holes].map(ring=>ring.map(project));
  const eaves=projected[0];
  const u=eaves.map(p=>p[0]), v=eaves.map(p=>p[1]);
  const a=Math.min(...u), b=Math.min(...v), length=Math.max(...u)-a, width=Math.max(...v)-b;
  if(Math.min(length,width)<.4)return null;
  const normalize=([u,v])=>[(u-a)/length,(v-b)/width];
  const rings=projected.map(ring=>ring.map(normalize));
  const rim=roofRim?.map(point=>normalize(project(point)));
  const onRim=([u,v])=>{
    if(!rim)return false;
    const [[a,b],[c,d]]=rim;
    const dx=c-a,dz=d-b,px=u-a,pz=v-b,width=dx*dx+dz*dz;
    const station=px*dx+pz*dz;
    return Math.abs(dx*pz-dz*px)<EPS&&station>=-EPS&&station<=width+EPS;
  };
  const points=rings.flat(), holeIndices=[];
  let start=rings[0].length;
  for(const ring of rings.slice(1)){holeIndices.push(start);start+=ring.length;}
  const panels=[];
  if(!holes.length&&convex(rings[0]))panels.push(rings[0]);
  else {
    const indices=earcut(points.flat(),holeIndices,2);
    for(let i=0;i<indices.length;i+=3)panels.push(indices.slice(i,i+3).map(index=>points[index]));
  }
  const cut=(panel,v)=>panel.flatMap(([u,w])=>Math.abs(v-w)<EPS?[u]:[]);
  const bands=[];
  if(roofStyle==='barrel'&&roofProfile){
    const count=roofProfile.length-1;
    for(let i=0;i<count;i++){
      const min=i/count, max=(i+1)/count, slope=(roofProfile[i+1]-roofProfile[i])*count;
      bands.push({min,max,planes:[[0,slope,roofProfile[i]-slope*min]]});
    }
  }else if(roofStyle==='sawtooth'){
    const count=Math.max(2,Math.min(5,Math.round(width/7)));
    for(let i=0;i<count;i++)bands.push({min:i/count,max:(i+1)/count,planes:[[0,count,-i]]});
  }else if(roofStyle==='butterfly'){
    bands.push({min:0,max:.5,planes:[[0,-2,1]]},{min:.5,max:1,planes:[[0,2,-1]]});
  }else{
    const planes=flat?[[0,0,0]]:crossSection(roofStyle,width,length,roofStyle==='gable'?roofSection:undefined);
    if(roofFitted&&['gable','hip'].includes(roofStyle))planes.push(...fittedEaves(rings[0],planes,length,width,roofHeight));
    bands.push({min:0,max:1,planes});
  }
  const raised=(point,plane)=>Math.max(0,planeAt(plane,point))*roofHeight;
  const at=([u,v],rise)=>[ox+(a+u*length)*axis[0]+(b+v*width)*dx,top+rise,
    oz+(a+u*length)*axis[2]+(b+v*width)*dz];
  const surface=[], walls=[], clerestories=[], towerOpenings=[];
  for(const {planes,min,max} of bands)for(const plane of planes)for(const face of panels){
    let panel=bands.length===1 ? face : below(below(face,[0,1,0],[0,0,max]),[0,0,min],[0,1,0]);
    for(const other of planes)if(plane!==other)panel=below(panel,plane,other);
    if(panel.length>=3&&Math.abs(ringArea(panel))>EPS)surface.push(panel.map(point=>at(point,raised(point,plane))));
  }
  if(roofStyle==='sawtooth'){
    for(const {max} of bands.slice(0,-1)){
      const intervals=(blocks,limits)=>mergedIntervals(blocks.flatMap(face=>{
        const panel=below(face,...limits);
        const values=cut(panel,max);
        return values.length>=2&&Math.abs(ringArea(panel))>EPS?[[Math.min(...values),Math.max(...values)]]:[];
      }));
      const backs=intervals(panels,[[0,1,0],[0,0,max]]), fronts=intervals(panels,[[0,0,max],[0,1,0]]);
      for(const [a,b] of backs)for(const [c,d] of fronts){
        const start=Math.max(a,c),end=Math.min(b,d);
        if(end-start>EPS)clerestories.push([at([start,max],0),at([start,max],roofHeight),
          at([end,max],roofHeight),at([end,max],0)]);
      }
    }
  }
  for(const [index, outline] of rings.entries()){
    // The (parallel, downhill) projection reverses the x/z orientation.
    const ring=(ringArea(outline)<0)===(index===0)?outline:[...outline].reverse();
    for(const [i,p] of ring.entries())for(const {planes,min,max} of bands)for(const [planeIndex,plane] of planes.entries()){
      if(part?.edge&&i===ring.length-1)continue;
      const q=ring[(i+1)%ring.length];
      if(roofRim&&onRim(p)&&onRim(q))continue;
      let first=0,last=1;
      if(bands.length>1){
        const dv=q[1]-p[1];
        if(Math.abs(dv)<EPS){
          if(p[1]<min-EPS||p[1]>max+EPS||
            min>0&&Math.abs(p[1]-min)<EPS&&q[0]>p[0]||
            max<1&&Math.abs(p[1]-max)<EPS&&q[0]<p[0])continue;
        }else{
          const a=(min-p[1])/dv,b=(max-p[1])/dv;
          first=Math.max(first,Math.min(a,b)); last=Math.min(last,Math.max(a,b));
        }
      }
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
      if(Math.max(ha,hb)-wallOffset<.003)continue;
      const face=[at(a,wallOffset)];
      if(ha-wallOffset>.003)face.push(at(a,ha));
      if(hb-wallOffset>.003)face.push(at(b,hb));
      face.push(at(b,wallOffset));
      walls.push(face);
    }
  }
  if(roofTower){
    const [u,v]=roofTower.center, half=roofTower.width*.5;
    const du=half/length,dv=half/width, eave=roofTower.eave-height, peak=roofTower.peak-height;
    const shoulder=eave+(peak-eave)*.22;
    const corners=[[u-du,v-dv],[u-du,v+dv],[u+du,v+dv],[u+du,v-dv]];
    const taper=point=>interpolate(point,[u,v],.40);
    for(const [i,p] of corners.entries()){
      const q=corners[(i+1)%corners.length];
      walls.push([at(p,0),at(p,eave),at(q,eave),at(q,0)]);
      surface.push([at(p,eave),at(taper(p),shoulder),at(taper(q),shoulder),at(q,eave)],
        [at(taper(p),shoulder),at([u,v],peak),at(taper(q),shoulder)]);
      const middle=interpolate(p,q,.5), outU=(middle[0]-u)*.004,outV=(middle[1]-v)*.004;
      const onWall=(station,rise)=>{
        const [a,b]=interpolate(p,q,station);
        return at([a+outU,b+outV],rise);
      };
      const opening=Math.min(1.7,(roofTower.eave-height)*.34);
      if(opening>.55){
        const sill=eave-opening-.62, head=eave-.62;
        towerOpenings.push([onWall(.38,sill),onWall(.38,head-opening*.21),onWall(.43,head-opening*.06),
          onWall(.5,head),onWall(.57,head-opening*.06),onWall(.62,head-opening*.21),onWall(.62,sill)]);
      }
    }
  }
  const boundary=part?.edge?roofEdgeTrace(part.edge.map(p=>normalize(project(p))),bands[0].planes,top,roofHeight):null;
  return surface.length ? {axis,surface,walls,clerestories,towerOpenings,boundary,flat} : null;
}

function roofEdgeTrace([start,end],planes,top,rise){
  const endpoints=planes.map(plane=>[planeAt(plane,start),planeAt(plane,end)]);
  const stations=[0,1];
  for(const [i,[a,b]] of endpoints.entries())for(const [c,d] of endpoints.slice(i+1)){
    if((a-c)*(b-d)<0)stations.push((a-c)/((a-c)-(b-d)));
  }
  return stations.sort((a,b)=>a-b).filter((t,i,order)=>i===0||t-order[i-1]>EPS).map(t=>
    [t,top+rise*Math.max(0,Math.min(...endpoints.map(([a,b])=>a+(b-a)*t)))]);
}

export function lowerStoreyRoof(building,ring) {
  const roof=building.storeyStep.lowerRoof;
  return {...building,outer:ring,holes:[],roofStyle:roof?.style??'flat',roofHeight:roof?.rise??0,
    roofDirectionDegrees:roof?.direction,roofSection:undefined,roofProfile:undefined,roofWings:roof?.wings,
    roofEaveOffset:roof?.eave??0,roofRim:roof?[ring[0],ring.at(-1)]:undefined};
}

/** Form the overlap between the two roofs from their exact edge heights.
 * Only the exposed strip becomes a wall, including where the profiles cross. */
export function buildingRoofFaces(building,top){
  const roof=building.roofWings;
  if(!roof){
    const faces=fittedRoofFaces(building,top+(building.roofEaveOffset??0),building.roofRim?{wallBase:top}:undefined);
    return faces?[faces]:null;
  }
  const {outer}=building, [a,b]=[roof.start,roof.end].map(station=>wallStationPoint(outer,station));
  const dx=b[0]-a[0],dz=b[2]-a[2],span=Math.hypot(dx,dz);
  if(span<.4)return null;
  const parts=splitBuildingOutline(outer,roof.start,roof.end);
  const part={wallBase:top,edge:[a,b]};
  const roofs=parts.map(({ring},i)=>{
    const wing=roof.wings[i];
    return fittedRoofFaces({outer:ring,roofStyle:wing.style,roofHeight:wing.rise,
      roofRim:building.roofRim,
      roofDirectionDegrees:wing.direction,roofAuthority:'surveyed'},top+wing.eave,part);
  });
  if(roofs.some(faces=>!faces))return null;
  const traces=roofs.map(faces=>faces.boundary);
  const stations=traces.flatMap(points=>points.map(([t])=>t)).sort((a,b)=>a-b);
  const heightAt=(points,t)=>{
    const i=points.findIndex(([value])=>value>=t-EPS);
    if(i===-1)return points.at(-1)[1];
    if(i===0)return points[0][1];
    const [s,y]=points[i-1],[u,z]=points[i];
    return y+(z-y)*(t-s)/(u-s);
  };
  const forward=ringArea(parts[0].ring.map(([x,,z])=>[x,z]))>0;
  const point=(t,y)=>[a[0]+t*dx,y,a[2]+t*dz];
  for(let i=1;i<stations.length;i++){
    const s=stations[i-1],t=stations[i];
    if(t-s<EPS)continue;
    const [y0,z0]=traces.map(points=>heightAt(points,s)),[y1,z1]=traces.map(points=>heightAt(points,t));
    const d0=y0-z0,d1=y1-z1;
    const ranges=d0*d1<0?[s,s+(t-s)*d0/(d0-d1),t]:[s,t];
    for(let j=1;j<ranges.length;j++){
      const u=ranges[j-1],v=ranges[j], h0=traces.map(points=>heightAt(points,u)),h1=traces.map(points=>heightAt(points,v));
      const firstHigher=h0[0]+h1[0]>h0[1]+h1[1];
      const bottom=firstHigher?1:0, above=1-bottom;
      const face=[point(u,h0[bottom])];
      if(h0[above]-h0[bottom]>.003)face.push(point(u,h0[above]));
      if(h1[above]-h1[bottom]>.003)face.push(point(v,h1[above]));
      face.push(point(v,h1[bottom]));
      if(face.length<3)continue;
      if(firstHigher===forward)face.reverse();
      roofs[above].walls.push(face);
    }
  }
  return roofs;
}
