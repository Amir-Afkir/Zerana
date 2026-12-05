import polygonClipping from 'polygon-clipping';

const clamp=t=>Math.max(0,Math.min(1,t));
const smooth=t=>{const s=clamp(t);return s*s*(3-2*s);};
const interpolate=(a,b,t)=>a+(b-a)*t;
const offset=(p,n,d)=>[p[0]+n[0]*d,p[1]+n[1]*d];
const unique=distances=>distances.sort((a,b)=>a-b).filter((along,i,all)=>i===0||along-all[i-1]>1e-7);
const close=ring=>[...ring,ring[0]];
const open=polygon=>polygon.map(ring=>ring.slice(0,-1));
const rectangle=(axis,start,end,left,right)=>[
  offset(axis.at(start/axis.distance),axis.normal,left),offset(axis.at(end/axis.distance),axis.normal,left),
  offset(axis.at(end/axis.distance),axis.normal,right),offset(axis.at(start/axis.distance),axis.normal,right),
];

/** A surveyed slab in local metres. Both faces and the road constraints use these same planar bands. */
export function gradeSeparatedSlab({outlines,openings=[],axis,breaks,top,thickness}){
  const footprint=outlines.map(polygon=>polygon.map(close));
  const shape=openings.length?polygonClipping.difference(footprint,...openings.map(polygon=>polygon.map(close))):footprint;
  const points=shape.flat(2),across=p=>p[0]*axis.normal[0]+p[1]*axis.normal[1];
  const alongValues=points.map(axis.along),crossValues=points.map(across);
  const first=Math.min(...alongValues)-1,last=Math.max(...alongValues)+1;
  const center=across(axis.at(0)),left=Math.min(...crossValues)-center-1,right=Math.max(...crossValues)-center+1;
  const limits=[first,...breaks.filter(d=>d>first&&d<last),last];
  const slabs=(points.length?limits.slice(1):[]).flatMap((end,i)=>polygonClipping.intersection(shape,
    [close(rectangle(axis,limits[i],end,left,right))]));
  const soffit=p=>top(p)-thickness;
  const edges=shape.map(polygon=>open(polygon).map(ring=>ring.flatMap((a,i)=>{
    const b=ring[(i+1)%ring.length],from=axis.along(a),to=axis.along(b);
    const knots=breaks.map(d=>(d-from)/(to-from)).filter(t=>t>1e-8&&t<1-1e-8).sort((a,b)=>a-b);
    return [a,...knots.map(t=>[interpolate(a[0],b[0],t),interpolate(a[1],b[1],t)])];
  })));
  return {top,soffit,bands:slabs.map(open),edges,roadLimits(axis,width){
    const path=[close(rectangle(axis,0,axis.distance,-width/2,width/2))];
    // Include each intersection vertex, where the minimum headroom can change between regular samples.
    const rings=slabs.flatMap(slab=>polygonClipping.intersection(slab,path).flatMap(open));
    const profiles=rings.map(ring=>ring.map(p=>({along:axis.along(p),height:soffit(p)})));
    return {knots:profiles.flatMap(ring=>ring.map(p=>p.along)),at(along){
      let height=Infinity;
      for(const ring of profiles)for(let i=0;i<ring.length;i++){
        const a=ring[i],b=ring[(i+1)%ring.length];
        if(along<Math.min(a.along,b.along)-1e-7||along>Math.max(a.along,b.along)+1e-7)continue;
        const run=b.along-a.along;
        const candidate=Math.abs(run)<1e-7?Math.min(a.height,b.height):
          interpolate(a.height,b.height,clamp((along-a.along)/run));
        height=Math.min(height,candidate);
      }
      return height;
    }};
  }};
}

/** Keep the lowest surveyed/structural constraint and carry it into the approaches continuously. */
export function gradeSeparatedLane(segments,{width,clearance,slab,maxGrade,spacing=4.5}){
  const stations=[];
  for(const [i,{axis,start,from,height}] of segments.entries()){
    const limit=slab.roadLimits(axis,width),count=Math.ceil(axis.distance/spacing);
    const distances=[0,axis.distance,...limit.knots.map(d=>Math.max(0,Math.min(axis.distance,d)))];
    for(let j=1;j<count;j++)distances.push(j*axis.distance/count);
    distances.sort((a,b)=>a-b);
    if(i>0)stations.at(-1).height=Math.min(stations.at(-1).height,limit.at(0)-clearance);
    let previous=i===0?-Infinity:0;
    for(const along of distances){
      if(along-previous<1e-7)continue;
      const t=along/axis.distance;
      stations.push({at:axis.at(t),height:Math.min(interpolate(start.height,height,t),limit.at(along)-clearance),
        distanceMeters:from+along});
      previous=along;
    }
  }
  for(let i=1;i<stations.length;i++)lowerStation(stations[i],stations[i-1],maxGrade);
  for(let i=stations.length-2;i>=0;i--)lowerStation(stations[i],stations[i+1],maxGrade);
  return stations;
}

function lowerStation(target,neighbor,grade){
  target.height=Math.min(target.height,neighbor.height+grade*Math.abs(target.distanceMeters-neighbor.distanceMeters));
}

/** One road section describes the carriageway, its cover and the open approaches on either end. */
export function gradeSeparatedSection(axis,lanes,{clearance,wallLip=.045,verge=2.15,spacing=4.5}){
  const profiles=lanes.map(({stations,width})=>({half:width/2,knots:stations.map(({at,height})=>{
    const along=axis.along(at),center=axis.at(along/axis.distance);
    return {along,across:(at[0]-center[0])*axis.normal[0]+(at[1]-center[1])*axis.normal[1],height};
  }).sort((a,b)=>a.along-b.along)}));
  const first=Math.max(...profiles.map(({knots})=>knots[0].along));
  const last=Math.min(...profiles.map(({knots})=>knots.at(-1).along));
  const at=along=>profiles.map(({half,knots})=>{
    let low=1,high=knots.length-1;
    while(low<high){
      const middle=(low+high)>>1;
      if(knots[middle].along<along)low=middle+1;
      else high=middle;
    }
    const a=knots[low-1],b=knots[low],run=b.along-a.along;
    const t=run>0?clamp((along-a.along)/run):0;
    return {across:interpolate(a.across,b.across,t),height:interpolate(a.height,b.height,t),half};
  });
  const floor=p=>Math.max(...at(axis.along(p)).map(({height})=>height));
  const invert=p=>Math.min(...at(axis.along(p)).map(({height})=>height));
  const edge=(lanes,side)=>side*Math.max(...lanes.map(({across,half})=>side*across+half));
  const surveyed=profiles.flatMap(({knots})=>knots.map(({along})=>along));
  const stations=(start,end)=>{
    const count=Math.ceil((end-start)/spacing);
    const regular=Array.from({length:count+1},(_,i)=>interpolate(start,end,i/count));
    return unique([...regular,...surveyed.filter(along=>along>start+1e-7&&along<end-1e-7)]);
  };
  const approaches=[[first,0,0],[axis.distance,last,axis.distance]].filter(([start,end])=>end>start)
    .map(([start,end,portal])=>{
      const knots=stations(start,end);
      const boundsAt=(along,side)=>offset(axis.at(along/axis.distance),axis.normal,edge(at(along),side)+.08*side);
      const pavement=[...knots.map(along=>boundsAt(along,-1)),...[...knots].reverse().map(along=>boundsAt(along,1))];
      const boundary=[...rectangle(axis,start,end,0,0),...pavement].reduce(([x,z,e,s],p)=>[
        Math.min(x,p[0]),Math.min(z,p[1]),Math.max(e,p[0]),Math.max(s,p[1]),
      ],[Infinity,Infinity,-Infinity,-Infinity]);
      const margin=verge+.5;
      return {start,end,portal,knots,pavement,bounds:[boundary[0]-margin,boundary[1]-margin,boundary[2]+margin,boundary[3]+margin],
        groundAt(p,existing,datum){
          const along=axis.along(p),fromPortal=Math.abs(along-portal);
          if(along<=start||along>=end||fromPortal<=1.2)return existing;
          const center=axis.at(along/axis.distance);
          const across=(p[0]-center[0])*axis.normal[0]+(p[1]-center[1])*axis.normal[1];
          const lanes=at(along),left=edge(lanes,-1),right=edge(lanes,1);
          const outside=Math.max(left-across,across-right,0);
          if(outside>=verge)return existing;
          const side=across>right?right:left;
          const nearest=lanes.reduce((a,b)=>Math.abs(a.across-side)<Math.abs(b.across-side)?a:b);
          const grade=nearest.height+datum-.065+outside*.38;
          const strength=(1-smooth(outside/verge))*smooth((fromPortal-1.2)/2.8)*
            smooth((portal===start?end-along:along-start)/5.5);
          return existing-Math.max(0,existing-grade)*strength;
        }};
    });
  return {at,floor,invert,ceiling:p=>floor(p)+clearance+wallLip,covered:stations(0,axis.distance),approaches};
}
