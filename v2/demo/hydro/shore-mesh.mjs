import { value } from '../../src/generation/roads/exact.ts';
import { cross2, partitionConvex, signedArea } from '../../src/generation/roads/convex.ts';
import { HYDRO_POLICY } from '../../src/generation/hydro/conditioned-elevation.ts';
import { vector } from '../../src/geo/linear.ts';

const EPS = 1e-8; // Numerical tolerance for local polygon operations.
const MAX_TRIANGLES = 7200;
const MAX_OPERATIONS = 90000;

function blendAt(points, p, values) {
  const [a, b, c] = points;
  const area = cross2(a, b, c);
  const weights = [cross2(b,c,p)/area, cross2(c,a,p)/area, cross2(a,b,p)/area];
  return values[0].map((_, axis) => weights.reduce((sum, w, i) => sum + w * values[i][axis], 0));
}

function edgeInterval(a, b, c, d, tolerance = EPS) {
  const dx=b[0]-a[0], dy=b[1]-a[1];
  const length=Math.hypot(dx,dy);
  if (length<=EPS || Math.abs(cross2(a,b,c))>tolerance*length || Math.abs(cross2(a,b,d))>tolerance*length) return null;
  const t=p=>((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(length*length);
  const c0=t(c), d0=t(d);
  const start=Math.max(0,Math.min(c0,d0)), end=Math.min(1,Math.max(c0,d0));
  return (end-start)*length>EPS?[start,end]:null;
}

const at=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
const horizontal=p=>[p[0],p[2]];
const read=(buffer,i)=>[buffer[i*3],buffer[i*3+1],buffer[i*3+2]];
const pairs=polygon=>polygon.map((p,i)=>[p,polygon[(i+1)%polygon.length]]);

/** Use the reconstructed slope for restored samples. Outside samples come
 * from the same world lattice, so a cell edge has the same normal either way. */
export function restoredShoreNormals(terrain,positions,outside){
  const {subdivisions:n}=terrain,width=n+1;
  const normal=terrain.normals.slice(),halo=new Map();
  const at=(x,y)=>{
    if(x>=0&&x<=n&&y>=0&&y<=n)return read(positions,y*width+x);
    const key=`${x}/${y}`;
    if(!halo.has(key))halo.set(key,outside(x,y));
    return halo.get(key);
  };
  for(let y=0;y<=n;y++)for(let x=0;x<=n;x++){
    const index=y*width+x;
    if(positions[index*3+1]===terrain.positions[index*3+1])continue;
    const [west,east,north,south]=[at(x-1,y),at(x+1,y),at(x,y-1),at(x,y+1)];
    const ex=east[0]-west[0],ey=east[1]-west[1],ez=east[2]-west[2];
    const sx=south[0]-north[0],sy=south[1]-north[1],sz=south[2]-north[2];
    const cross=[sy*ez-sz*ey,sz*ex-sx*ez,sx*ey-sy*ex];
    const size=Math.hypot(...cross);
    if(size>EPS)normal.set(cross.map(value=>value/size),index*3);
  }
  return normal;
}

function toCell(t,u,v) {
  const n=t.subdivisions, scale=2**t.id.level*n;
  return [(u-t.id.x/2**t.id.level)*scale,(v-t.id.y/2**t.id.level)*scale];
}
export function shoreFace(t, points, ids) {
  return {points:points.map(p=>toCell(t,value(p.u),value(p.v))),ids};
}
export function mappedBanks(t,footprints,region){
  const n=t.subdivisions,z=2**region.z;
  return footprints.filter(f=>(f.kind==='FLOWING_WATER'||f.kind==='COASTAL_OPEN_WATER'||f.kind==='COMPACT_STANDING_WATER')&&
    f.core[0]===region.x/z&&f.core[1]===region.y/z).flatMap(f=>f.rings.flatMap(r=>pairs(r)
    .filter(([a,b])=>!(a[0]===b[0]&&(a[0]===f.core[0]||a[0]===f.core[2]))&&
      !(a[1]===b[1]&&(a[1]===f.core[1]||a[1]===f.core[3])))
    .map(([a,b])=>[toCell(t,...a),toCell(t,...b)])
    .filter(([a,b])=>[0,1].every(axis=>Math.min(a[axis],b[axis])<=n+EPS&&Math.max(a[axis],b[axis])>=-EPS))));
}

/** Cut the existing ground lattice against the same faces emitted by water.
 * Dry faces keep the evaluated bank top; wet faces keep the certified bed.
 * A connected hard bank inserts its face through the actual rendered waterline. */
export function cutShore(t, water, faces, dryPositions, banks, bedPositions=t.positions, islandRim=null,dryNormals=t.normals) {
  const n=t.subdivisions, width=n+1;
  const bins=Array.from({length:n*n},()=>[]);
  for (const face of faces) {
    const {points}=face;
    if (signedArea(points)<=EPS*EPS) continue;
    face.xyz=face.ids.map(i=>read(water.positions,i));
    face.projected=face.xyz.map(horizontal);
    if(signedArea(face.projected)<=EPS*EPS)continue;
    face.edges=pairs(points).map(([a,b],i)=>{
      const p=face.projected[i],q=face.projected[(i+1)%3];
      return {p,q,mapped:banks.some(([c,d])=>edgeInterval(a,b,c,d))};
    });
    const lo=axis=>Math.max(0,Math.floor(Math.min(...points.map(p=>p[axis]))-.002));
    const hi=axis=>Math.min(n-1,Math.floor(Math.max(...points.map(p=>p[axis]))+.002));
    for(let y=lo(1);y<=hi(1);y++)for(let x=lo(0);x<=hi(0);x++)bins[y*n+x].push(face);
  }
  const positions=Array.from(t.positions), normals=Array.from(t.normals), uvs=Array.from(t.uvs);
  const ground=[], walls=[], contacts=[], dryPanels=new Map(), vertices=new Map();
  let operations=0, wallSegments=0, contactGapMeters=0, changed=false;
  const spend=()=>{if(++operations>MAX_OPERATIONS)throw Error('HYDRO_SHORE_BUDGET');};
  const emit=(xyz, uv, output, shading)=>{
    const [a,b,c]=xyz.map(p=>p.map(Math.fround));
    const ab=b.map((v,i)=>v-a[i]),ac=c.map((v,i)=>v-a[i]);
    const normal=[ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]];
    const size=Math.hypot(...normal);
    if(size<=1e-10||(output===ground&&Math.abs(normal[1])<=1e-11))return false;
    if((ground.length+walls.length)/3>=MAX_TRIANGLES)throw Error('HYDRO_SHORE_BUDGET');
    for(let i=0;i<3;i++){
      const p=[a,b,c][i], tex=uv[i];
      const direction=shading?.[i]??normal.map(x=>x/size);
      const key=shading?[...p,...tex,...direction.map(Math.fround)].join(','):null;
      let id=key===null?undefined:vertices.get(key);
      if(id===undefined){
        id=positions.length/3;
        if(key!==null)vertices.set(key,id);
        positions.push(...p);normals.push(...direction);uvs.push(...tex);
      }
      output.push(id);
    }
    return true;
  };
  const supportVertices=new Map();
  const bedVertex=id=>{
    if(!islandRim?.vertices.has(id))return id;
    const existing=supportVertices.get(id);
    if(existing!==undefined)return existing;
    const index=positions.length/3;
    positions.push(...read(bedPositions,id));
    normals.push(...read(t.normals,id));
    uvs.push(t.uvs[id*2],t.uvs[id*2+1]);
    supportVertices.set(id,index);
    return index;
  };
  const unchanged=(ids)=>ground.push(bedVertex(ids[0]),bedVertex(ids[2]),bedVertex(ids[1]));
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const i=y*width+x, candidates=bins[y*n+x];
    const halves=[
      {points:[[x,y],[x+1,y],[x,y+1]],ids:[i,i+1,i+width]},
      {points:[[x+1,y],[x+1,y+1],[x,y+1]],ids:[i+1,i+width+1,i+width]},
    ];
    for(let half=0;half<2;half++){
      const {points,ids}=halves[half];
      const touchesIsland=ids.some(id=>islandRim?.vertices.has(id));
      const dryGrid=touchesIsland?islandRim.dryPositions:dryPositions;
      const bed=ids.map(id=>read(bedPositions,id)),top=ids.map(id=>read(dryGrid,id));
      const restored=touchesIsland||ids.some(id=>dryPositions[id*3+1]!==t.positions[id*3+1]);
      if(!restored){unchanged(ids);continue;}
      const land=top.map(horizontal);
      let dry=[land], wet=[];
      for(const face of candidates){
        const next=[];
        for(const p of dry){
          spend();
          const cut=partitionConvex(p,face.projected);
          if(signedArea(cut.inside)>EPS)wet.push(cut.inside);
          next.push(...cut.outside.filter(q=>signedArea(q)>EPS));
        }
        if(next.length>80)throw Error('HYDRO_SHORE_BUDGET');
        dry=next;
        if(!dry.length)break;
      }
      // A numerically thin void between water faces belongs to the bed.
      // Treating it as dry would extrude a retaining wall inside the river.
      if(wet.length)dry=dry.filter(p=>{
        const perimeter=pairs(p).reduce((sum,[a,b])=>sum+Math.hypot(b[0]-a[0],b[1]-a[1]),0);
        if(signedArea(p)>perimeter*.00004)return true;
        wet.push(p);
        return false;
      });
      const parentKey=(y*n+x)*2+half;
      const gridAt=p=>blendAt(land,p,points);
      if(wet.length)dryPanels.set(parentKey,dry.map(p=>p.map(gridAt)));
      if(!dry.length){unchanged(ids);continue;}
      changed=true;
      const area=[...dry,...wet].reduce((sum,p)=>sum+signedArea(p),0);
      if(Math.abs(area-signedArea(land))>1e-6)throw Error('HYDRO_SHORE_COVERAGE');
      const topAt=p=>[p[0],blendAt(land,p,top)[1],p[1]];
      const bedAt=p=>[p[0],blendAt(land,p,bed)[1],p[1]];
      const waterUv=p=>{const [x,y]=gridAt(p);return [x/n,1-y/n];};
      const emitPanel=(p,positionAt,gridNormals)=>{
        const normals=ids.map(id=>read(gridNormals,id));
        for(let k=1;k+1<p.length;k++){
          const triangle=[p[0],p[k+1],p[k]];
          const shading=triangle.map(point=>{
            const blended=blendAt(land,point,normals),length=Math.hypot(...blended);
            return length>EPS?blended.map(value=>value/length):normals[0];
          });
          emit(triangle.map(positionAt),triangle.map(waterUv),ground,shading);
        }
      };
      for(const p of wet)emitPanel(p,bedAt,t.normals);
      for(const p of dry){
        emitPanel(p,topAt,touchesIsland?(islandRim.normals??dryNormals):dryNormals);
        if(!candidates.length)continue;
        for(const [a,b] of pairs(p)){
          const intervals=[];
          for(const face of candidates)for(const {p:c,q:d,mapped} of face.edges){
            spend();
            // A real contact has dry and wet interiors on opposite sides.
            if((b[0]-a[0])*(d[0]-c[0])+(b[1]-a[1])*(d[1]-c[1])>=0)continue;
            // The clipped dry outline and tessellated water are derived
            // independently. Sub-mm drift can otherwise leave a full panel open.
            const range=edgeInterval(a,b,c,d,HYDRO_POLICY.boundaryProjectionToleranceMeters);
            if(range)intervals.push({range,face,mapped});
          }
          intervals.sort((l,r)=>l.range[0]-r.range[0]||l.range[1]-r.range[1]);
          let covered=0;
          for(const {range:[start,end],face,mapped} of intervals){
            const from=Math.max(covered,start);
            if(end-from<=EPS)continue;
            covered=end;
            const p0=at(a,b,from),p1=at(a,b,end);
            const top0=topAt(p0),top1=topAt(p1);
            const bed0=bedAt(p0),bed1=bedAt(p1);
            const line0=blendAt(face.projected,p0,face.xyz),line1=blendAt(face.projected,p1,face.xyz);
            const length=Math.hypot(line1[0]-line0[0],line1[2]-line0[2]);
            const uv=(p,line,distance)=>[distance,p[1]-line[1]];
            // Put the wall's wet edge on the rendered water face itself.
            // Between bed and surface the side remains closed for collision.
            const strip=(a0,b0,a1,b1)=>{
              emit([a0,b0,a1],[uv(a0,line0,0),uv(b0,line1,length),uv(a1,line0,0)],walls);
              emit([b0,b1,a1],[uv(b0,line1,length),uv(b1,line1,length),uv(a1,line0,0)],walls);
            };
            if(top0[1]>line0[1]+.01 && top1[1]>line1[1]+.01){
              strip(top0,top1,line0,line1);
              strip(line0,line1,bed0,bed1);
              if(mapped)wallSegments++;
              for(const p of [line0,line1])contactGapMeters=Math.max(contactGapMeters,Math.hypot(...p.map(v=>v-Math.fround(v))));
            } else strip(top0,top1,bed0,bed1);
            contacts.push([[line0[0],line0[2]],[line1[0],line1[2]]]);
          }
        }
      }
    }
  }
  if(!changed)return null;
  const wallStart=ground.length;
  const xy=positions.reduce((bounds,x,i)=>{
    const axis=i%3;
    bounds.min[axis]=Math.min(bounds.min[axis],x);
    bounds.max[axis]=Math.max(bounds.max[axis],x);
    return bounds;
  },{min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]});
  return {packet:{...t,positions:new Float32Array(positions),normals:new Float32Array(normals),
    uvs:new Float32Array(uvs),indices:new Uint16Array([...ground,...walls]),wallStart,
    bounds:{min:vector(...xy.min),max:vector(...xy.max)}}, dryPanels, contacts, wallSegments,contactGapMeters};
}
