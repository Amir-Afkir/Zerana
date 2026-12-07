import polygonClipping from 'polygon-clipping';

const clamp=t=>Math.max(0,Math.min(1,t));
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
  limitGrade(stations,maxGrade);
  return stations;
}

function lowerStation(target,neighbor,grade){
  target.height=Math.min(target.height,neighbor.height+grade*Math.abs(target.distanceMeters-neighbor.distanceMeters));
}

function limitGrade(stations,grade){
  for(let i=1;i<stations.length;i++)lowerStation(stations[i],stations[i-1],grade);
  for(let i=stations.length-2;i>=0;i--)lowerStation(stations[i],stations[i+1],grade);
}

function sectionLanes(axis,lanes){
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
  const knots=profiles.flatMap(({knots})=>knots.map(({along})=>along));
  return {first,last,at,knots};
}

/** Where two carriageways converge, bring the upper edge to the lower grade before
 * the pavements overlap at walking distance from the center of the lower lane. */
export function alignMergedGrades(axis,lanes,maxGrade){
  const {first,last,at}=sectionLanes(axis,lanes);
  const overlapAtMerge=1.55,stepAtMerge=.055;
  for(const {stations} of lanes){
    for(const station of stations){
      const along=axis.along(station.at);
      if(along<first||along>last)continue;
      const [a,b]=at(along);
      const lower=Math.min(a.height,b.height),difference=Math.abs(a.height-b.height);
      const clearance=Math.abs(a.across-b.across)-a.half-b.half;
      const separation=clamp(1+clearance/overlapAtMerge);
      const allowance=stepAtMerge+Math.max(0,difference-stepAtMerge)*separation;
      station.height=Math.min(station.height,lower+allowance);
    }
    limitGrade(stations,maxGrade);
  }
}

/** Pave the strips between adjacent surveyed carriageways in the same cut. */
export function gradeSeparatedDivider(axis,lanes,width,{from=-Infinity,to=Infinity,overlap=.10}={}){
  const {first:laneStart,last:laneEnd,at,knots}=sectionLanes(axis,lanes);
  const first=Math.max(from,laneStart),last=Math.min(to,laneEnd);
  if(first>=last)return [];
  const distances=unique([first,last,...knots.filter(d=>d>first&&d<last)]);
  const section=along=>{
    const [left,right]=at(along).sort((a,b)=>a.across-b.across);
    const a=left.across+left.half,b=right.across-right.half;
    const middle=(a+b)/2;
    const center=axis.at(along/axis.distance);
    return {along,gap:b-a,edges:[offset(center,axis.normal,Math.min(a,middle)),offset(center,axis.normal,Math.max(b,middle))],
      outline:[offset(center,axis.normal,Math.min(a,b)-.12),offset(center,axis.normal,Math.max(a,b)+.12)],
      heights:[left.height,right.height]};
  };
  const sections=distances.map(section);
  const rows=[];
  for(let i=1;i<sections.length;i++){
    let a=sections[i-1],b=sections[i];
    const min=-overlap;
    if(Math.min(a.gap,b.gap)>width||Math.max(a.gap,b.gap)<min)continue;
    const clampGap=(outside,inside)=>{
      const gap=Math.max(min,Math.min(width,outside.gap));
      if(outside.gap===gap)return outside;
      return section(interpolate(outside.along,inside.along,(gap-outside.gap)/(inside.gap-outside.gap)));
    };
    a=clampGap(a,b);b=clampGap(b,a);
    if(b.along-a.along<1e-5)continue;
    rows.push({a,b,outline:[a.outline[0],b.outline[0],b.outline[1],a.outline[1]]});
  }
  return rows;
}

/** One road section describes the carriageway, its cover and the open approaches on either end. */
export function gradeSeparatedSection(axis,lanes,{clearance,wallLip=.045,spacing=4.5}){
  const {first,last,at,knots:surveyed}=sectionLanes(axis,lanes);
  const floor=p=>Math.max(...at(axis.along(p)).map(({height})=>height));
  const edge=(lanes,side)=>side*Math.max(...lanes.map(({across,half})=>side*across+half));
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
      return {portal,knots,pavement};
    });
  return {at,floor,ceiling:p=>floor(p)+clearance+wallLip,covered:stations(0,axis.distance),approaches};
}
