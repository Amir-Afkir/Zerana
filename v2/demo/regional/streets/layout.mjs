import earcut from 'earcut';
import { signedArea, cross2 } from '../../../src/generation/roads/convex.ts';
import { metricAt } from '../../../src/generation/roads/footprint.ts';
import { CURB_HEIGHT_METERS } from '../../../src/generation/roads/street-layout.ts';
import { ROAD_MATERIAL_MODE } from '../../../src/generation/roads/surface-style.ts';

const asphalt={material:'asphalt',color:[.065,.074,.085],paintMode:0,priority:5};
const slab={material:'paved-path',color:[.325,.307,.274],paintMode:8,priority:3};
const curb={material:'paved-path',color:[.42,.405,.365],paintMode:ROAD_MATERIAL_MODE.curb,priority:4};
const clamp=x=>Math.min(1,Math.max(0,x));
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
const offset=(p,a)=>[p[0]-a[0],p[1]-a[1]];
const metres=(p,a,m)=>[(p[0]-a[0])*m[0],(p[1]-a[1])*m[1]];
const along=(p,dir,m,d)=>[p[0]+dir[0]*d/m[0],p[1]+dir[1]*d/m[1]];
const projection=(origin,t,m,half=1)=>({origin,along:[t[0]*m[0],t[1]*m[1]],across:[-t[1]*m[0]/half,t[0]*m[1]/half]});

// Use the long sides of the actual block for the slab grid and paint. Both
// the axis and its origin are independent of the current terrain cell.
function alignment(ring,m){
  let longest=0,t=[1,0];
  for(let i=0;i<ring.length;i++){
    const d=metres(ring[(i+1)%ring.length],ring[i],m),length=Math.hypot(...d);
    if(length>longest){longest=length;t=[d[0]/length,d[1]/length];}
  }
  const normal=[-t[1],t[0]];
  let left=Infinity,right=-Infinity,start=Infinity,end=-Infinity;
  for(const p of ring){
    const d=metres(p,ring[0],m),side=dot(d,normal),s=dot(d,t);
    start=Math.min(start,s);end=Math.max(end,s);
    left=Math.min(left,side);right=Math.max(right,side);
  }
  const width=right-left;
  const fullness=Math.abs(signedArea(ring))*m[0]*m[1]/(width*(end-start));
  return {t,width,origin:along(ring[0],normal,m,(left+right)/2),straight:longest>width*.85&&fullness>.8};
}

// Merge adjacent ears only across an identical, reversed edge. Removing
// interior diagonals avoids repeatedly splitting the same terrain triangles.
export function surveyParts(rings,emit){
  const points=rings.flat(),holes=[];
  let at=rings[0].length;
  for(const hole of rings.slice(1)){holes.push(at);at+=hole.length;}
  const indices=earcut(points.flat(),holes);
  const edges=new Map(),parts=new Set();
  const edge=(a,b)=>a*points.length+b;
  for(let i=0;i<indices.length;i+=3){
    let face=indices.slice(i,i+3);
    for(let j=0;j<face.length;j++){
      const a=face[j],b=face[(j+1)%face.length],other=edges.get(edge(b,a));
      if(!other||other.length+face.length>12)continue;
      const k=other.indexOf(b);
      const joined=[...face.slice(j+1),...face.slice(0,j),...other.slice(k+1),...other.slice(0,k)];
      const n=joined.length;
      if(joined.some((v,l)=>cross2(points[v],points[joined[(l+1)%n]],points[joined[(l+2)%n]])<0))continue;
      parts.delete(other);
      other.forEach((v,l)=>edges.delete(edge(v,other[(l+1)%other.length])));
      face=joined;j=-1;
    }
    parts.add(face);
    face.forEach((v,l)=>edges.set(edge(v,face[(l+1)%face.length]),face));
  }
  for(const face of parts)emit(face.map(i=>points[i]));
}

// Return the actual distance to the first exit from the road polygon on
// the chosen side. Streets may have multiple islands or an offset centreline.
function exitDistance(rings,p,dir,m){
  let count=0,best=Infinity;
  const side=[-dir[1],dir[0]];
  for(const ring of rings){
    let a=metres(ring.at(-1),p,m),h=dot(a,side);
    for(const point of ring){
      const b=metres(point,p,m),k=dot(b,side);
      if((h>0)!==(k>0)){
        const d=dot(a,dir)+(dot(b,dir)-dot(a,dir))*h/(h-k);
        if(d>0){count++;best=Math.min(best,d);}
      }
      a=b;h=k;
    }
  }
  return count%2 ? best : undefined;
}

export function streetLayout(pack,id,crossings,raised=true){
  if(!pack)return;
  const n=2**id.level,x=id.x/n,y=id.y/n;
  const metric=metricAt([x,y]),margin=22/Math.min(...metric);
  const rows=pack.query(id,margin);
  if(!rows.length)return;
  const primitives=[],roads=rows.filter(row=>row.kind!==2);
  const edgeDistance=(p,dir)=>{
    for(const road of roads){
      if(p[0]<road.west||p[0]>road.east||p[1]<road.north||p[1]>road.south)continue;
      const d=exitDistance(road.rings,p,dir,metric);
      if(d!==undefined)return d;
    }
  };
  // Point crossings originally span an estimated centreline width. Expand
  // only those traces. Explicit pedestrian paths retain their mapped ends.
  const marks=crossings.map(mark=>{
    if(!mark.key.startsWith('point/'))return mark;
    const center=[(mark.a[0]+mark.b[0])/2,(mark.a[1]+mark.b[1])/2];
    const d=metres(mark.b,mark.a,metric),length=Math.hypot(...d);
    const t=d.map(a=>a/length),r=edgeDistance(center,t),l=edgeDistance(center,t.map(a=>-a));
    if(!l||!r||l+r>38||Math.max(l,r)>22)return mark;
    const m=metricAt(center);
    const a=along(center,t,metric,-l),b=along(center,t,metric,r);
    const side=[-t[1],t[0]],v=(p,k)=>along(p,side,metric,k);
    return {...mark,a,b,polygon:[v(a,-1.4),v(b,-1.4),v(b,1.4),v(a,1.4)],projection:projection(a,t,m,1.4)};
  });
  const ramps=marks.map(({a,b,projection:p})=>({a,p,length:dot(offset(b,a),p.along),
    west:Math.min(a[0],b[0])-5/metric[0],east:Math.max(a[0],b[0])+5/metric[0],
    north:Math.min(a[1],b[1])-5/metric[1],south:Math.max(a[1],b[1])+5/metric[1]}));
  const height=p=>{
    let scale=1;
    for(const ramp of ramps){
      if(p[0]<ramp.west||p[0]>ramp.east||p[1]<ramp.north||p[1]>ramp.south)continue;
      const {a,p:axis,length}=ramp;
      const u=p[0]-a[0],v=p[1]-a[1];
      const s=u*axis.along[0]+v*axis.along[1],r=Math.abs(u*axis.across[0]+v*axis.across[1]);
      scale=Math.min(scale,clamp(Math.max(-s-1,s-length-1,(r-1)*1.4)/1.6));
    }
    return CURB_HEIGHT_METERS*scale;
  };
  const visible=polygon=>!polygon.every(p=>p[0]<x)&&!polygon.every(p=>p[0]>x+1/n)&&
    !polygon.every(p=>p[1]<y)&&!polygon.every(p=>p[1]>y+1/n);
  function add(polygon,style,paintProjection,heightAt){
    if(!visible(polygon))return;
    const area=signedArea(polygon);
    if(Math.abs(area)<1e-20)return;
    primitives.push({key:'survey/'+primitives.length,polygon:area>0?polygon:polygon.reverse(),
      style:{...style,widthMeters:0,widthProvenance:'surveyed',materialProvenance:'source-classification'},paintProjection,heightAt});
  }
  for(const {rings,kind} of rows){
    if(!visible(rings[0]))continue;
    const walk=kind===2,m=metricAt(rings[0][0]);
    const {t,width,origin,straight}=alignment(rings[0],m);
    // Keep intersections and irregular/shared spaces free from invented lanes.
    const painted=kind===0&&straight&&width>=11&&width<=26;
    const style=walk?slab:painted?{...asphalt,paintMode:ROAD_MATERIAL_MODE.boulevard}:asphalt;
    const uv=walk?projection(origin,t,m):painted?projection(origin,t,m,width/2):undefined;
    surveyParts(rings,part=>add(part,style,uv,walk&&raised?height:undefined));
    if(!walk||!raised)continue;
    for(const [index,ring] of rings.entries()){
      const sign=(signedArea(ring)>0?1:-1)*(index===0?1:-1);
      const normals=ring.map((a,i)=>{
        const d=metres(ring[(i+1)%ring.length],a,m),l=Math.hypot(...d);
        return [-sign*d[1]/l,sign*d[0]/l];
      });
      const inside=ring.map((a,i)=>{
        const u=normals.at(i-1),v=normals[i];
        return along(a,[u[0]+v[0],u[1]+v[1]],m,.18/Math.max(.5,1+dot(u,v)));
      });
      for(let i=0;i<ring.length;i++){
        const j=(i+1)%ring.length,a=ring[i],b=ring[j],normal=normals[i];
        const rise=p=>height(p)*clamp(dot(metres(p,a,m),normal)/.18);
        const frame=projection(a,[normal[1],-normal[0]],m);
        if(dot(offset(b,a),offset(inside[j],inside[i]))>0)
          add([a,b,inside[j],inside[i]],curb,frame,rise);
        else add([a,b,inside[j]],curb,frame,rise);
      }
    }
  }
  if(!primitives.length)return;
  primitives.sort((a,b)=>b.style.priority-a.style.priority);
  const contains=(row,p)=>!(p[0]<row.west||p[0]>row.east||p[1]<row.north||p[1]>row.south);
  const carriageways=roads.filter(row=>row.kind===0);
  const walks=rows.filter(row=>row.kind===2);
  const curbs={
    edges:carriageways.map(row=>row.rings[0]),
    sidewalk:p=>walks.some(row=>contains(row,p)&&exitDistance(row.rings,p,[1,0],metric)!==undefined),
    depth:(p,dir)=>{
      for(const row of carriageways){
        if(!contains(row,p))continue;
        const d=exitDistance(row.rings,p,dir,metric);
        if(d!==undefined)return d;
      }
    },
  };
  return {primitives,marks,edgeDistance,curbs};
}
