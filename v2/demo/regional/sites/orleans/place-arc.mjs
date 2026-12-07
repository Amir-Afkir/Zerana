import earcut from 'earcut';
import polygonClipping from 'polygon-clipping';
import { geodeticToEcef } from '../../../../src/geo/ecef.ts';
import { geodeticRadians } from '../../../../src/geo/geodetic.ts';
import { projectMercator, unprojectMercator } from '../../../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../../../src/geo/three-frame.ts';
import { meters } from '../../../../src/geo/units.ts';
import { metricAt } from '../../../../src/generation/roads/footprint.ts';
import { fraction, value } from '../../../../src/generation/roads/exact.ts';
import { inRing } from '../../../../src/generation/hydro/conditioned-elevation.ts';
import { ROAD_MATERIAL_MODE } from '../../../../src/generation/roads/surface-style.ts';
import { ROAD_SURFACE_LIMITS, validateRoadSurface } from '../../../../src/generation/roads/surface.ts';
import { cross, length, sub } from '../../../../src/physics/geometry.ts';
import { regionalMercator } from '../../contract.mjs';
import { alignMergedGrades, gradeSeparatedDivider, gradeSeparatedLane, gradeSeparatedSection, gradeSeparatedSlab } from '../../grade-separated-section.mjs';
import survey from './catalog/orleans-place-arc.json';
import passages from './catalog/orleans-place-arc-passages.json';
import hallSurvey from './catalog/orleans-station.json';

const origin=regionalMercator([1.905,47.907]);
const metric=metricAt(origin);
const local=([u,v])=>[(u-origin[0])*metric[0],(v-origin[1])*metric[1]];
const point=location=>local(regionalMercator(location));
const polygons=records=>records.map(rings=>rings.map(ring=>ring.map(point)));
const closeRing=ring=>[...ring,ring[0]];
const uv=([x,z])=>({u:origin[0]+x/metric[0],v:origin[1]+z/metric[1]});
const position=p=>{
  const {longitudeRad,latitudeRad}=unprojectMercator(uv(p));
  return geodeticRadians(longitudeRad,latitudeRad,meters(0));
};
const parcel=[1.90299,47.90622,1.9071,47.9097];
const [west,south,east,north]=parcel,cornerMin=point([west,north]),cornerMax=point([east,south]);
const horizontal=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const clamp=t=>Math.max(0,Math.min(1,t));
const interpolate=(a,b,t)=>a+(b-a)*t;
const mix=(a,b,t)=>[interpolate(a[0],b[0],t),interpolate(a[1],b[1],t)];
const offset=(p,n,d)=>[p[0]+n[0]*d,p[1]+n[1]*d];

export const PLACE_ARC_REVISION=survey.revision;
export const PLACE_ARC_HALL_FLOOR=survey.stationFloor;
const mallId=String(survey.sources.mall);
const passageWingId=String(survey.sources.passageWing);

export function placeArcBuildingFootprints(footprints,source,datum){
  return footprints.flatMap(footprint=>{
    if(footprint.featureId===mallId||footprint.featureId===passageWingId)return [];
    if(footprint.parentFeatureId!==mallId)return [footprint];
    if(footprint.heightMeters===null)return [];
    const [x,z,e,s]=areaBounds(footprint.outer.map(local));
    const grade=source.heightAt(position([(x+e)/2,(z+s)/2]));
    const minHeightMeters=Math.max(footprint.minHeightMeters??0,survey.mallRoof+datum-grade+.14);
    // The survey already supplies the lower envelope and galleries. Keep
    // the mapped upper wings above it without filling the public corridors.
    return footprint.heightMeters-minHeightMeters<.25?[]:[{...footprint,minHeightMeters}];
  });
}

const stone={color:[.37,.35,.32],mode:ROAD_MATERIAL_MODE.paving};
const hallFloor={color:[.44,.43,.40],mode:ROAD_MATERIAL_MODE.paving};
const frame={color:[.18,.21,.23],mode:0};
const parapet={color:[.41,.40,.36],mode:ROAD_MATERIAL_MODE.curb};
const shell={color:[.56,.53,.47],mode:ROAD_MATERIAL_MODE.curb};
const concrete={color:[.49,.48,.46],mode:ROAD_MATERIAL_MODE.curb};
const roof={color:[.25,.25,.24],mode:0};
const ceiling={color:[.57,.55,.49],mode:ROAD_MATERIAL_MODE.curb};
const storefront={color:[.235,.270,.277],mode:0};
const reveal={color:[.50,.49,.43],mode:0};
const lane={color:[.25,.25,.24],mode:0};
const rail={color:[.42,.44,.44],mode:0};
const tactile={color:[.63,.60,.49],mode:ROAD_MATERIAL_MODE.curb};
const enamel={color:[.76,.58,.20],mode:0};
const fixture={color:[.91,.89,.76],mode:0};
const underpassWidth=6.2;
const underpassWallOffset=underpassWidth/2+.24;
const underpassRoofClearance=4.37;

function cellBounds({level,x,y}){
  const n=2**level;
  return [...local([x/n,y/n]),...local([(x+1)/n,(y+1)/n])];
}

function overlapsSite([x,z,e,s]){
  return x<=cornerMax[0]&&e>=cornerMin[0]&&z<=cornerMax[1]&&s>=cornerMin[1];
}

function line(a,b){
  const distance=horizontal(a,b);
  const x=(b[0]-a[0])/distance,z=(b[1]-a[1])/distance;
  const along=p=>(p[0]-a[0])*x+(p[1]-a[1])*z;
  return {distance,along,normal:[-z,x],at:t=>mix(a,b,t)};
}

function signedRing(ring){
  return ring.reduce((sum,[x,z],i)=>{
    const [u,v]=ring[(i+1)%ring.length];
    return sum+x*v-z*u;
  },0);
}

function areaBounds(points){
  return points.reduce(([minX,minZ,maxX,maxZ],[x,z])=>[
    Math.min(minX,x),Math.min(minZ,z),Math.max(maxX,x),Math.max(maxZ,z),
  ],[Infinity,Infinity,-Infinity,-Infinity]);
}

function faces(){
  const rows=[];
  const pointHeight=(p,height)=>[...p,typeof height==='function'?height(p):height];
  const triangle=(vertices,material,collision,terrain=false,up)=>{
    rows.push({vertices,material,collision,terrain,up,bounds:areaBounds(vertices)});
  };
  const quad=(corners,material,collision,terrain,up)=>{
    const [a,b,c,d]=corners;
    triangle([a,b,c],material,collision,terrain,up);
    triangle([a,c,d],material,collision,terrain,up);
  };
  const plane=(rings,height,material,collision=true,up=true,terrain=false,bands)=>{
    const flat=[],holes=[];
    for(const ring of rings){
      if(flat.length)holes.push(flat.length);
      flat.push(...ring);
    }
    const indices=earcut(flat.flat(),holes,2);
    for(let i=0;i<indices.length;i+=3){
      const source=indices.slice(i,i+3).map(index=>flat[index]);
      for(const polygon of bands?.(source)??[source]){
        for(let j=1;j+1<polygon.length;j++)
          triangle([polygon[0],polygon[j],polygon[j+1]].map(p=>pointHeight(p,height)),material,collision,terrain,up);
      }
    }
  };
  const panel=(a,b,bottom,top,material,collision=true)=>{
    quad([pointHeight(a,bottom),pointHeight(b,bottom),pointHeight(b,top),pointHeight(a,top)],material,collision);
  };
  return {rows,plane,panel,quad};
}

/** Keep an opening within the exact boundary edge. The visible frame and the
 * movement shell both use these sections, including where a cell cuts them. */
function sections(a,b,openings){
  const axis=line(a,b), cuts=[];
  for(const {at,reach} of openings){
    const t=axis.along(at)/axis.distance,nearest=axis.at(clamp(t));
    const distance=horizontal(at,nearest);
    if(distance>=reach)continue;
    const half=Math.sqrt(reach*reach-distance*distance)/axis.distance;
    const left=clamp(t-half),right=clamp(t+half);
    if(right-left>1e-6)cuts.push([left,right]);
  }
  cuts.sort((p,q)=>p[0]-q[0]);
  const result=[];
  let end=0;
  for(const [a,b] of cuts){
    if(a>end)result.push([axis.at(end),axis.at(a)]);
    end=Math.max(end,b);
  }
  if(end<1)result.push([axis.at(end),axis.at(1)]);
  return result;
}

function walls(mesh,polygon,bottom,top,material,openings=[],inside=false){
  for(const [index,ring] of polygon.entries()){
    const reverse=(signedRing(ring)>0)!==(inside?index===0:index!==0);
    for(let i=0;i<ring.length;i++){
      const a=ring[i], b=ring[(i+1)%ring.length];
      if(horizontal(a,b)<.035)continue;
      for(const [left,right] of sections(a,b,openings)){
        if(horizontal(left,right)<.035)continue;
        mesh.panel(reverse?right:left,reverse?left:right,bottom,top,material);
      }
    }
  }
}

function rectangle(a,b,width){
  const {normal}=line(a,b), half=width/2;
  return [offset(a,normal,half),offset(b,normal,half),offset(b,normal,-half),offset(a,normal,-half)];
}

// A retained floor may close its lateral banks without closing the path at either end.
const retainingSides=(...sides)=>({sides});
function retainedEdges(triangle,{sides}){
  return [[0,1],[1,2],[2,0]].filter(([a,b])=>sides.some(([p,q])=>{
    const dx=q[0]-p[0],dz=q[1]-p[1],size=Math.hypot(dx,dz);
    if(size<1e-6)return false;
    return [triangle[a],triangle[b]].every(([x,z])=>{
      const along=((x-p[0])*dx+(z-p[1])*dz)/size;
      return along>=-1e-5&&along<=size+1e-5&&Math.abs(dx*(z-p[1])-dz*(x-p[0]))<size*1e-5;
    });
  }));
}

function slopedPanels(mesh,polygon,axis,limits,height,material,cuts=false){
  const bands=triangle=>limits.slice(1).map((end,i)=>{
    const clipped=clipDistance(triangle,p=>axis.along(p)-limits[i]*axis.distance);
    return clipDistance(clipped,p=>end*axis.distance-axis.along(p));
  });
  mesh.plane(polygon,height,material,true,true,cuts,bands);
}

/** Render the nosings above the common sloped collision surface. */
function stairs(mesh,a,b,width,bottom,top,material){
  const span=line(a,b), count=Math.max(1,Math.ceil(Math.abs(top-bottom)/.16));
  const surface=rectangle(a,b,width);
  const y=p=>interpolate(bottom,top,clamp(span.along(p)/span.distance));
  mesh.plane([surface],p=>y(p)-.018,material,true,true,true);
  if(count===1)return;
  for(let i=0;i<count;i++){
    const start=span.at(i/count),end=span.at((i+1)/count);
    const low=interpolate(bottom,top,i/count),high=interpolate(bottom,top,(i+1)/count);
    const tread=Math.max(low,high);
    const ring=rectangle(start,end,width);
    mesh.plane([ring],tread,material,false);
    const [left,toLeft,toRight,right]=ring;
    mesh.panel(high>=low?right:left,high>=low?left:right,Math.min(low,high),tread,material,false);
    const base=p=>y(p)-.08;
    mesh.panel(left,toLeft,base,tread,material,false);
    mesh.panel(toRight,right,base,tread,material,false);
  }
}

const heightStations=records=>records.map(([lon,lat,height])=>({at:point([lon,lat]),height}));

function ribbon(mesh,records,width,material,{collision=true,cuts='surveyed',side=0,rise=0}={}){
  const stations=heightStations(records);
  const tangents=stations.slice(1).map(({at},i)=>line(stations[i].at,at).normal);
  const seams=stations.map(({at,height},i)=>{
    const a=tangents[Math.max(0,i-1)], b=tangents[Math.min(i,tangents.length-1)];
    const dot=1+a[0]*b[0]+a[1]*b[1];
    const normal=dot>.15?[(a[0]+b[0])/dot,(a[1]+b[1])/dot]:b;
    return [-width/2,width/2].map(distance=>[...offset(at,normal,distance+side),height+rise]);
  });
  for(let i=1;i<seams.length;i++){
    const [a,b]=seams[i-1],[c,d]=seams[i];
    mesh.quad([a,b,d,c],material,collision,cuts,true);
  }
  return seams;
}

function corridor(mesh,records,width,material){
  const seams=ribbon(mesh,records,width,material,{cuts:'retained'});
  for(let i=1;i<seams.length;i++){
    const [a,b]=seams[i-1],[c,d]=seams[i];
    const lintel=([x,z,y])=>[x,z,y+3.06];
    mesh.quad([lintel(a),lintel(b),lintel(d),lintel(c)],ceiling,true,false,false);
  }
}

function elevationProfile(stations,axis){
  const limits=stations.map(({at})=>axis.along(at)/axis.distance);
  const at=p=>{
    const t=axis.along(p)/axis.distance;
    const end=limits.findIndex(limit=>limit>=t);
    const i=end===-1?limits.length-1:Math.max(1,end);
    return interpolate(stations[i-1].height,stations[i].height,clamp((t-limits[i-1])/(limits[i]-limits[i-1])));
  };
  return {at,limits:[limits[0]-1,...limits,limits.at(-1)+1]};
}

const coveredRoad=heightStations(survey.lower.coveredRoad);
const coveredRoadAxis=line(coveredRoad[0].at,coveredRoad[1].at);
const {at:coveredRoadHeight}=elevationProfile(coveredRoad,coveredRoadAxis);
const busTunnelCover={axis:coveredRoadAxis,width:underpassWallOffset*2,ceiling:coveredRoadHeight,
  innerHalf:underpassWidth/2,outerHalf:underpassWallOffset+.22,
  limits:areaBounds(rectangle(coveredRoadAxis.at(-.08),coveredRoadAxis.at(1.08),underpassWallOffset*2+2))};

const passageRoutes=passages.roads.map(road=>({...road,controls:heightStations(road.axis)}));
const mappedPortals=Object.fromEntries(Object.entries(passages.mappedPortals).map(([id,ends])=>[id,ends.map(point)]));
// The civil-engineering plan shows two frames, with two opposing roadways in the eastern frame.
const trenchFrames=[{ways:[53646158],width:6.74,clearance:3},
  {ways:[38592667,674036896],width:6.76,clearance:3.3}].map(frame=>{
  const lanes=frame.ways.map(id=>[...mappedPortals[id]].sort((a,b)=>a[0]-b[0]));
  const average=i=>lanes.map(lane=>lane[i]).reduce((sum,p)=>[sum[0]+p[0]/lanes.length,sum[1]+p[1]/lanes.length],[0,0]);
  const axis=line(average(0),average(1));
  return {...frame,axis,limits:areaBounds(rectangle(axis.at(-.15),axis.at(1.15),frame.width+27))};
});

function routeSegments(controls){
  let distance=0;
  return controls.slice(1).map(({at,height},i)=>{
    const start=controls[i],axis=line(start.at,at),from=distance;
    distance+=axis.distance;
    return {start,at,height,axis,from};
  });
}

const passageAxes=[...passageRoutes,{kind:'busway',ground:[true,true],controls:heightStations(survey.lower.roadUnderpass)}]
  .map(({kind,ground,controls})=>{
    const [west,north,east,south]=areaBounds(controls.map(({at})=>at));
    return {kind,ground,segments:routeSegments(controls),bounds:[west-3,north-3,east+3,south+3]};
  });
const tramApproaches=survey.lower.tramTracks.flatMap((track,i)=>[track[0],track.at(-1)].map((inner,j)=>{
  const outer=passages.tramApproaches[i][j];
  return {inner,outer,axis:line(point(inner),point(outer))};
}));
const westToEastApproaches=[...tramApproaches].sort((a,b)=>a.inner[0]-b.inner[0]);
const trackPairs=[westToEastApproaches.slice(0,2),westToEastApproaches.slice(2)];
const tramApproachBounds=trackPairs.map(pair=>pair.reduce((bounds,{inner,outer})=>{
  const [x,z,e,s]=areaBounds(rectangle(point(inner),point(outer),7.2));
  return [Math.min(bounds[0],x),Math.min(bounds[1],z),Math.max(bounds[2],e),Math.max(bounds[3],s)];
},[Infinity,Infinity,-Infinity,-Infinity]));

function routeSample(segments,p){
  let best={offset:Infinity,along:0};
  for(const {axis,from} of segments){
    const along=clamp(axis.along(p)/axis.distance);
    const offset=horizontal(p,axis.at(along));
    if(offset<best.offset)best={offset,along:from+along*axis.distance};
  }
  return best;
}

export const placeArcRoadObservations={
  excludes(trace){
    const points=trace.map(local);
    const [a,b]=[points[0],points.at(-1)];
    if(Object.values(mappedPortals).some(([start,end])=>
      horizontal(a,start)<1.25&&horizontal(b,end)<1.25||horizontal(a,end)<1.25&&horizontal(b,start)<1.25))return true;
    return passageAxes.some(({kind,segments})=>points.every(p=>routeSample(segments,p).offset<(kind==='busway'?2.2:1.55)));
  },
  clearanceAt:()=>undefined,
};

export function placeArcDrapedRoads(graph){
  const scale=2**49;
  const fixed=at=>{
    const {u,v}=uv(at);
    return {u:fraction(Math.round(u*scale),scale),v:fraction(Math.round(v*scale),scale)};
  };
  const edges=graph.edges.flatMap(edge=>{
    const {a,b,attributes:{category,structure}}=edge;
    if(structure!=='ground')return [edge];
    const start=local([value(a.u),value(a.v)]),end=local([value(b.u),value(b.v)]);
    const [x,z]=start,[e,s]=end;
    const edgeBounds=[Math.min(x,e),Math.min(z,s),Math.max(x,e),Math.max(z,s)];
    if(!overlapsSite(edgeBounds))return [edge];
    if(category==='RAILWAY')return tramApproaches.some(({axis})=>[start,end].every(p=>{
      const nearest=axis.at(clamp(axis.along(p)/axis.distance));
      return horizontal(nearest,p)<1.17;
    }))?[]:[edge];
    const length=horizontal(start,end),taken=[];
    const matching=['PRIMARY','SECONDARY','TERTIARY','SERVICE'].includes(category);
    for(const {kind,ground,segments,bounds} of passageAxes){
      if(!intersects(bounds,edgeBounds)||(kind==='cycleway'?!['CYCLEWAY','FOOTWAY'].includes(category):!matching))continue;
      const tolerance=kind==='busway'?2.05:1.53;
      for(const [index,{axis,start:routeStart}] of segments.entries()){
        const from=axis.along(start),to=axis.along(end);
        if(Math.abs(to-from)<length*.88)continue;
        const across=p=>(p[0]-routeStart.at[0])*axis.normal[0]+(p[1]-routeStart.at[1])*axis.normal[1];
        let low=0,high=1;
        // The draped approach meets the pavement at the surveyed endpoint. Keep a little overlap
        // at ground joins for the road compositor to trim against the actual bridge triangles.
        const fromCut=index===0&&ground[0] ? .25 : -.48;
        const toCut=axis.distance+(index===segments.length-1&&ground[1] ? -.25 : .48);
        for(const [a,b,min,max] of [[from,to,fromCut,toCut],[across(start),across(end),-tolerance,tolerance]]){
          if(Math.abs(b-a)<1e-6){if(a<min||a>max)high=-1;continue;}
          const first=(min-a)/(b-a),last=(max-a)/(b-a);
          low=Math.max(low,Math.min(first,last)); high=Math.min(high,Math.max(first,last));
        }
        if((high-low)*length>.06)taken.push([low,high]);
      }
    }
    if(!taken.length)return [edge];
    const remaining=[];
    const append=(from,to)=>{
      if((to-from)*length<.08)return;
      remaining.push({...edge,key:`${edge.key}/place-arc/${Math.round(from*scale)}`,a:from===0?a:fixed(mix(start,end,from)),
        b:to===1?b:fixed(mix(start,end,to))});
    };
    let remainingFrom=0;
    for(const [from,to] of taken.sort((a,b)=>a[0]-b[0])){
      append(remainingFrom,from);
      remainingFrom=Math.max(remainingFrom,to);
    }
    append(remainingFrom,1);
    return remaining;
  });
  return {...graph,edges};
}

const busUnderpassRoute=heightStations(survey.lower.roadUnderpass);
const {at:busUnderpassGrade}=elevationProfile(busUnderpassRoute,coveredRoadAxis);
const busSection=gradeSeparatedSection(coveredRoadAxis,[{width:underpassWidth,stations:busUnderpassRoute}],{clearance:0});

function portalSpan(segments,axis){
  // Intersect each surveyed lane with the shared portal plane, including skewed junctions.
  return [0,axis.distance].map(portal=>{
    const segment=segments.find(({start,at})=>(axis.along(start.at)-portal)*(axis.along(at)-portal)<=0);
    if(!segment)return routeSample(segments,axis.at(portal/axis.distance)).along;
    const {start,at,from}=segment;
    const a=axis.along(start.at),b=axis.along(at);
    return from+segment.axis.distance*clamp((portal-a)/(b-a));
  }).sort((a,b)=>a-b);
}

export function placeArcUnderpass(datum){
  if(datum===undefined)return null;
  const route=busUnderpassRoute;
  let distanceMeters=0;
  const stations=[{...uv(route[0].at),heightMeters:route[0].height+datum,distanceMeters}];
  for(let i=1;i<route.length;i++){
    const a=route[i-1],b=route[i],segment=line(a.at,b.at),steps=Math.ceil(segment.distance/4);
    for(let j=1;j<=steps;j++){
      const progress=j/steps;
      stations.push({...uv(segment.at(progress)),heightMeters:interpolate(a.height,b.height,progress)+datum,
        distanceMeters:distanceMeters+segment.distance*progress});
    }
    distanceMeters+=segment.distance;
  }
  const profile={key:'ramp-v1/orleans-place-arc-busway',ramp:true,rampGroundStart:true,rampGroundEnd:true,
    widthMeters:underpassWidth,thicknessMeters:.15,retainedEarthwork:true,
    buriedSpan:portalSpan(routeSegments(route),coveredRoadAxis),stations,supports:[],
    attributes:{category:'TERTIARY',sourceClass:'busway',sourceType:'busway',structure:'tunnel',layer:-1,
      oneway:'both',surface:'paved',access:'restricted',widthMeters:null,widthProvenance:'unknown'}};
  const walls=[];
  for(const side of [-1,1])walls.push({
    key:`orleans-place-arc-underpass/covered-${side}`,thicknessMeters:.48,
    stations:coveredRoad.map(({at,height})=>({
      ...uv(offset(at,coveredRoadAxis.normal,side*underpassWallOffset)),
      bottomMeters:height+datum-.17,topMeters:height+datum+underpassRoofClearance,guardHeightMeters:0,
    })),
  });
  return {profile,walls};
}

function compileUnderpassCeiling(mesh){
  const [start,end]=coveredRoad.map(({at})=>at);
  const axis=coveredRoadAxis;
  const roofTop=p=>coveredRoadHeight(p)+underpassRoofClearance;
  const half=underpassWallOffset+.22;
  const edge=(at,t)=>offset(at,axis.normal,t*half);
  const underside=(at,t)=>[...edge(at,t),coveredRoadHeight(at)+3.8+.26*(1-t*t)];
  const bays=[-1,-.72,-.36,0,.36,.72,1];
  for(let i=1;i<bays.length;i++){
    const left=bays[i-1],right=bays[i];
    mesh.quad([underside(start,left),underside(end,left),underside(end,right),underside(start,right)],
      ceiling,true,false,false);
  }
  const roofOutline=[rectangle(start,end,half*2)];
  mesh.plane(roofOutline,roofTop,concrete);
  // Open approaches own the excavation beyond the portal planes.
  const floor=p=>busUnderpassGrade(p)-.085;
  mesh.plane(roofOutline,floor,null,false,true,underpassRoofClearance);
  for(const side of [-1,1]){
    const gutter=(t,width)=>{
      const p=axis.at(t);
      return [...offset(p,axis.normal,side*width),busUnderpassGrade(p)-.052];
    };
    const inner=underpassWidth/2-.27,outer=underpassWallOffset+.09;
    mesh.quad([gutter(0,inner),gutter(1,inner),gutter(1,outer),gutter(0,outer)],concrete,true,false,true);
  }
  for(const at of [start,end]){
    const portalOnStart=at===start;
    for(let i=1;i<bays.length;i++){
      const left=bays[i-1],right=bays[i];
      const first=portalOnStart?left:right,last=portalOnStart?right:left;
      mesh.quad([underside(at,first),underside(at,last),[...edge(at,last),roofTop(at)],[...edge(at,first),roofTop(at)]],
        shell,true);
    }
  }
  for(const t of [.12,.29,.46,.63,.8,.94]){
    const middle=axis.at(t);
    for(const side of [-1,1]){
      const base=offset(middle,axis.normal,side*half*.74);
      const lamp=rectangle(offset(base,axis.normal,-.62),offset(base,axis.normal,.62),.13);
      mesh.plane([lamp],p=>coveredRoadHeight(p)+3.88,fixture,false,false);
    }
  }
}

const portalApproachLength=4;

/** Use the same jamb, verge and excavation boundary on either side of a portal. */
function compilePortalApproaches(mesh,tunnel,section,groundAt){
  const {axis,innerHalf,outerHalf,roofAt}=tunnel;
  for(const {portal,knots} of section.approaches){
    const direction=portal===0?-1:1;
    const far=direction<0?knots[0]:knots.at(-1);
    const length=Math.min(Math.abs(far-portal),portalApproachLength);
    if(length<.1)continue;
    const distances=[0,length/2,length,...knots.map(along=>direction*(along-portal))]
      .filter(distance=>distance>=0&&distance<=length).sort((a,b)=>a-b)
      .filter((distance,i,all)=>!i||distance-all[i-1]>1e-5);
    const stations=distances.map(distance=>{
      const along=portal+direction*distance,center=axis.at(along/axis.distance),t=distance/length;
      const lanes=section.at(along);
      return [-1,1].map(side=>{
        const outerEdge=lane=>side*lane.across+lane.half;
        const lane=lanes.reduce((a,b)=>outerEdge(a)>outerEdge(b)?a:b);
        const verge=outerEdge(lane);
        const locate=across=>offset(center,axis.normal,side*across);
        const inner=locate(interpolate(innerHalf,verge-.04,t));
        const outer=locate(interpolate(outerHalf,verge+.09,t));
        const asphalt=locate(verge-.17);
        const height=lane.height;
        const crest=Math.max(height+.045,groundAt(outer)+.045,interpolate(roofAt(inner),height-.1,t));
        return {inner,outer,asphalt,height,crest};
      });
    });
    const toe=({height})=>height-.22;
    for(let i=1;i<stations.length;i++){
      const start=stations[i-1],end=stations[i];
      const cut=station=>[...station.outer,station.height-.075];
      mesh.quad([cut(start[0]),cut(end[0]),cut(end[1]),cut(start[1])],null,false,'retained',true);
      for(let side=0;side<2;side++){
        const a=start[side],b=end[side];
        const forward=(side===0)===(direction>0);
        const [left,right]=forward?[a,b]:[b,a];
        mesh.quad([[...left.inner,toe(left)],[...right.inner,toe(right)],[...right.inner,right.crest],[...left.inner,left.crest]],concrete,true);
        mesh.quad([[...right.outer,toe(right)],[...left.outer,toe(left)],[...left.outer,left.crest],[...right.outer,right.crest]],concrete,true);
        mesh.quad([[...a.inner,a.crest],[...b.inner,b.crest],[...b.outer,b.crest],[...a.outer,a.crest]],concrete,true,false,true);
        mesh.quad([[...a.asphalt,a.height-.036],[...b.asphalt,b.height-.036],
          [...b.inner,b.height-.036],[...a.inner,a.height-.036]],concrete,true,false,true);
      }
    }
    // Close the concrete ends while keeping the open roadway clear.
    for(const [side,end] of stations.at(-1).entries()){
      const forward=(side===0)===(direction>0);
      const [a,b]=forward?[end.inner,end.outer]:[end.outer,end.inner];
      mesh.panel(a,b,toe(end),end.crest,concrete);
    }
  }
}

function compileAlbertArcadeSupports(mesh,groundAt){
  const {footprint,clearance}=passages.albertArcade;
  const [northWest,northEast,southEast,southWest]=footprint.map(point);
  const west=line(northWest,southWest),east=line(northEast,southEast);
  const bearing=west.normal;
  const soffit=Math.max(...footprint.map(at=>groundAt(point(at))))+clearance+.06;
  for(const station of [.08,.29,.50,.71,.92]){
    // Keep the colonnade inside the mapped overhang, away from the street edge.
    const center=mix(west.at(station),east.at(station),.34);
    const pier=rectangle(offset(center,bearing,-.36),offset(center,bearing,.36),.72);
    walls(mesh,[pier],p=>groundAt(p)-.08,soffit,shell);
  }
}

const groundFittedMeshes=new WeakMap();
function prepareGroundFittedWorks(source,datum){
  const ready=groundFittedMeshes.get(source);
  if(ready?.datum===datum)return ready.rows;
  const mesh=faces();
  const groundAt=p=>source.heightAt(position(p))-datum;
  compilePortalApproaches(mesh,{...busTunnelCover,roofAt:p=>coveredRoadHeight(p)+underpassRoofClearance},busSection,groundAt);
  for(const trench of placeArcSection().trenches)compilePortalApproaches(mesh,trench,trench,groundAt);
  compileAlbertArcadeSupports(mesh,groundAt);
  groundFittedMeshes.set(source,{datum,rows:mesh.rows});
  return mesh.rows;
}

const transitPath=heightStations(survey.lower.transitWalk);
const busAxis=line(transitPath[0].at,[transitPath[0].at[0],transitPath.at(-1).at[1]]);
const busGrade=elevationProfile(transitPath,busAxis);
const busConcourse=survey.lower.busConcourse.map(point);

function compileBusStation(mesh,lower){
  const {at,limits}=busGrade;
  // The perimeter is shared with the ramps and access from the tram platforms.
  // End edges at those openings are left clear even when the terrain is higher.
  const bankEdges=[1,2,4,7,10,12,13,14,15,16].map(i=>[busConcourse[i],busConcourse[(i+1)%busConcourse.length]]);
  slopedPanels(mesh,[busConcourse],busAxis,limits,at,hallFloor,retainingSides(...bankEdges));
  const eastLane=passages.roads.find(({id})=>id==='centre-bus-east').axis.at(-1);
  for(const busLane of [...lower.busLanes,[eastLane,lower.busLanes[0].at(-1)]])
    ribbon(mesh,busLane.map(([lon,lat])=>[lon,lat,at(point([lon,lat]))]),3.55,lane,
      {collision:false,cuts:false,rise:.013});
  for(const wall of lower.busServiceWalls){
    const points=wall.map(point);
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i];
      mesh.panel(a,b,at,119.18,shell);
      mesh.panel(b,a,at,119.18,shell);
    }
  }
  const walkingSide=lower.busConcourse.slice(12).map(point);
  for(const position of [...walkingSide.slice(1,5),...transitPath.slice(1,4).map(({at})=>offset(at,[1,0],2.65))]){
    const ring=rectangle(offset(position,[0,1],-.28),offset(position,[0,1],.28),.56);
    walls(mesh,[ring],at,119.18,shell);
  }
}

const tramApproachMeshes=new WeakMap();
function prepareTramApproaches(source,datum,bounds){
  if(!tramApproachBounds.some(extent=>intersects(bounds,extent)))return [];
  const ready=tramApproachMeshes.get(source);
  if(ready?.datum===datum)return ready.rows;
  const mesh=faces();
  const fractions=[0,.25,.5,.75,1];
  for(const pair of trackPairs){
    const tracks=pair.map(({inner,outer})=>{
      const height=source.heightAt(position(point(outer)))-datum+.016;
      return fractions.map(t=>[...mix(inner,outer,t),interpolate(inner[2],height,t+.35*t*(1-t)*(2*t-1))]);
    });
    // Both tracks share one concrete apron, so no terrain strip separates them at the portal.
    const shoulders=fractions.map((t,i)=>{
      const [a,b]=tracks.map(rows=>rows[i]),left=point(a),right=point(b);
      const width=horizontal(left,right),direction=[(right[0]-left[0])/width,(right[1]-left[1])/width];
      const shoulder=interpolate(3.2,1.42,t);
      return [[...offset(left,direction,-shoulder),a[2]-.043],[...offset(right,direction,shoulder),b[2]-.043]];
    });
    for(let i=1;i<shoulders.length;i++){
      const [a,b]=shoulders[i-1],[c,d]=shoulders[i];
      mesh.quad([a,b,d,c],concrete,true,retainingSides([a,c],[b,d]),true);
    }
    for(const records of tracks){
      ribbon(mesh,records,2.38,stone,{cuts:false});
      for(const side of [-.7175,.7175]){
        ribbon(mesh,records,.125,frame,{collision:false,cuts:false,side,rise:.022});
        ribbon(mesh,records,.051,rail,{collision:false,cuts:false,side,rise:.032});
      }
    }
  }
  tramApproachMeshes.set(source,{datum,rows:mesh.rows});
  return mesh.rows;
}

function compileTramStairThreshold(mesh,lower,d,c,apronGrade){
  const plazaLevel=lower.tramStairAccess.at(-1)[2];
  const plazaEdge=lower.tramStairPlaza.slice(4,7).map(point);
  const plazaBank=line(d,c);
  const project=p=>plazaBank.at(clamp(plazaBank.along(p)/plazaBank.distance));
  const across=p=>(p[0]-d[0])*plazaBank.normal[0]+(p[1]-d[1])*plazaBank.normal[1];
  // The stair landing and the tram apron meet along a skew edge. Fit the small
  // threshold to both surveyed floors before either surface is clipped to cells.
  for(let i=1;i<plazaEdge.length;i++){
    let [from,to]=plazaEdge.slice(i-1,i+1);
    const start=across(from),end=across(to);
    if(start>=0&&end>=0)continue;
    if(start>0)from=mix(from,to,start/(start-end));
    if(end>0)to=mix(from,to,start/(start-end));
    const joinFrom=project(from),joinTo=project(to);
    mesh.quad([[...from,plazaLevel],[...to,plazaLevel],[...joinTo,apronGrade(joinTo)],
      [...joinFrom,apronGrade(joinFrom)]],stone,true,'surveyed',true);
  }
}

function compileLowerStation(mesh){
  const lower=survey.lower;
  const rails=heightStations(lower.tramFloors);
  const axis=line(rails[0].at,rails[2].at), breakpoint=axis.along(rails[1].at);
  const grade=p=>{
    const distance=axis.along(p);
    return distance<=breakpoint
      ? interpolate(rails[0].height,rails[1].height,clamp(distance/breakpoint))
      : interpolate(rails[1].height,rails[2].height,clamp((distance-breakpoint)/(axis.distance-breakpoint)));
  };
  const cuts=[-1,0,breakpoint/axis.distance,1,2];
  const apron=rectangle(rails[0].at,rails[2].at,11.9);
  const [a,b,c,d]=apron;
  const apronGrade=p=>grade(p)-.038;
  slopedPanels(mesh,[apron],axis,cuts,apronGrade,concrete,retainingSides([a,b],[d,c]));
  compileTramStairThreshold(mesh,lower,d,c,apronGrade);
  corridor(mesh,lower.copernic,4.7,hallFloor);
  const [approach,,,exit]=heightStations(lower.copernic);
  const wing=lower.passageWing.map(point);
  const passage=closeRing(rectangle(approach.at,exit.at,4.85));
  // The mapped annex contains an open passage at ground level.
  mesh.plane([wing],120.2,roof);
  mesh.plane([wing],119.88,ceiling,true,false);
  walls(mesh,[wing],119.88,120.2,shell);
  for(const part of polygonClipping.difference([closeRing(wing)],[passage]))
    walls(mesh,part.map(ring=>ring.slice(0,-1)),115.3,119.88,shell);
  compileBusStation(mesh,lower);
  compileUnderpassCeiling(mesh);
  ribbon(mesh,lower.tramAccess,2.38,hallFloor);
  ribbon(mesh,lower.tramFloors,7.36,stone,{cuts:false});
  for(const track of lower.tramTracks){
    for(const side of [-.7175,.7175]){
      ribbon(mesh,track,.125,frame,{collision:false,cuts:false,side,rise:.022});
      ribbon(mesh,track,.051,rail,{collision:false,cuts:false,side,rise:.032});
    }
  }
  const [north,south]=lower.tramCrossing.map(point);
  const crossingOutline=rectangle(north,south,2.38);
  const crossingCut=[closeRing(crossingOutline)];
  for(const [i,ends] of lower.tramPlatforms.entries()){
    const [a,b]=ends.map(point).sort((a,b)=>a[0]-b[0]);
    const edge=line(a,b);
    const outside=i===0?1:-1;
    const center=i===0?.45:1.04;
    const from=offset(a,edge.normal,outside*center),to=offset(b,edge.normal,outside*center);
    const outline=rectangle(from,to,2.38);
    const platformAt=p=>grade(p)+.275;
    for(const part of polygonClipping.difference([closeRing(outline)],crossingCut))
      slopedPanels(mesh,part.map(ring=>ring.slice(0,-1)),axis,cuts,platformAt,hallFloor,'surveyed');
    const crossingEnd=i===0?south:north;
    const access=[{at:crossingEnd,reach:2.35}];
    if(i===1)access.push({at:point(lower.tramAccess.at(-1)),reach:1.55});
    walls(mesh,[outline],grade,platformAt,shell,[{at:from,reach:1.18},{at:to,reach:1.18},...access]);
    const edgeOffset=outside*(center-1.08);
    const stripe=rectangle(offset(a,edge.normal,edgeOffset),offset(b,edge.normal,edgeOffset),.18);
    mesh.plane([stripe],p=>platformAt(p)+.009,tactile,false);
    for(const [landing,fraction] of [[from,-.12],[to,1.12]]){
      const end=line(from,to).at(fraction);
      const transition=line(landing,end);
      const ramp=p=>grade(p)+.275*(1-clamp(transition.along(p)/transition.distance));
      mesh.plane([rectangle(landing,end,2.38)],ramp,hallFloor,true,true,'surveyed');
    }
  }
  const crossing=line(north,south);
  const threshold=1.6/crossing.distance;
  const crossingGrade=p=>{
    const distance=crossing.along(p);
    return grade(p)+interpolate(.275,.036,clamp(Math.min(distance,crossing.distance-distance)/1.6));
  };
  slopedPanels(mesh,[crossingOutline],crossing,[0,threshold,1-threshold,1],crossingGrade,stone,'surveyed');
  const tramRoof=p=>Math.max(grade(p)+3.6,deckAt(p)-.53);
  const roofFrom=axis.at(.04),roofTo=axis.at(.93);
  for(const part of polygonClipping.difference([closeRing(rectangle(roofFrom,roofTo,13.4))],tramStairWell))
    mesh.plane(part.map(ring=>ring.slice(0,-1)),tramRoof,concrete,true,false);
  const northRoof=offset(roofFrom,axis.normal,-6.7),northEnd=offset(roofTo,axis.normal,-6.7);
  mesh.panel(northRoof,northEnd,tramRoof,p=>tramRoof(p)+.44,shell);
  for(const t of [.09,.32,.55,.78]){
    for(const side of [-5.95,5.8]){
      if(t===.09&&side<0)continue;
      const base=offset(axis.at(t),axis.normal,side);
      const ring=rectangle(offset(base,axis.normal,-.29),offset(base,axis.normal,.29),.57);
      walls(mesh,[ring],grade,tramRoof,shell);
    }
  }
  const bannerFrom=offset(axis.at(.1),axis.normal,-5.7),bannerTo=offset(axis.at(.68),axis.normal,-5.7);
  mesh.panel(bannerTo,bannerFrom,p=>tramRoof(p)-.51,p=>tramRoof(p)-.07,enamel,false);
  for(const t of [.18,.27,.39,.49,.59,.70,.81]){
    const middle=axis.at(t);
    for(const side of [-4.62,4.58]){
      const base=offset(middle,axis.normal,side);
      const lamp=rectangle(offset(base,axis.normal,-.53),offset(base,axis.normal,.53),.14);
      mesh.plane([lamp],p=>tramRoof(p)-.036,fixture,false,false);
    }
  }
}

function compileStationPlatforms(mesh){
  for(const platform of survey.railPlatforms){
    const stations=heightStations(platform.axis);
    const axis=line(stations[0].at,stations.at(-1).at);
    const {at:surface,limits:cuts}=elevationProfile(stations,axis);
    const outline=platform.outline.map(ring=>ring.map(point));
    const [start,end]=platform.approach.map(point);
    slopedPanels(mesh,[rectangle(start,end,platform.width)],axis,cuts,surface,hallFloor,true);
    slopedPanels(mesh,outline,axis,cuts,surface,hallFloor,true);
    walls(mesh,outline,p=>surface(p)-.55,surface,parapet,[{at:point(platform.gate),reach:platform.width*.55}]);
    const canopy=rectangle(axis.at(.027),axis.at(.72),platform.width+.68);
    mesh.plane([canopy],120.08,ceiling,true,false);
    mesh.plane([canopy],120.24,roof);
    walls(mesh,[canopy],120.08,120.24,frame);
    for(const t of [.16,.33,.50,.67]){
      const base=offset(axis.at(t),axis.normal,.55);
      const ring=rectangle(offset(base,axis.normal,-.09),offset(base,axis.normal,.09),.18);
      walls(mesh,[ring],surface,120.08,frame);
    }
  }
}

const deckAxis=heightStations(survey.deckAxis);
const deckLine=line(deckAxis[0].at,deckAxis[2].at);
const deckKnot=deckLine.along(deckAxis[1].at);
const deckAt=p=>{
  const d=deckLine.along(p);
  return d<=deckKnot ? interpolate(deckAxis[0].height,deckAxis[1].height,clamp(d/deckKnot)) :
    interpolate(deckAxis[1].height,deckAxis[2].height,clamp((d-deckKnot)/(deckLine.distance-deckKnot)));
};
const deckEnd=point(survey.rueStairs[1]),deckStart=point(survey.rueStairs[0]);
const entrance=point(survey.galleryEntrance);
const [tramStairBottom,tramStairTop]=survey.lower.tramDeckStair.map(point);
const tramStairAxis=line(tramStairBottom,tramStairTop);
const tramStairWell=[rectangle(tramStairAxis.at(.27),tramStairTop,2.76)];
const roadGradeLimit=.112;

function compilePassages(slab){
  const lanes=new Map();
  const routes=passageRoutes.map(({id,width,ground,cover,kind,controls})=>{
    const segments=routeSegments(controls),end=segments.at(-1);
    if(kind==='busway')end.height=busGrade.at(end.at);
    const frame=cover&&trenchFrames.find(frame=>frame.ways.includes(cover[0]));
    const clearance=kind==='cycleway'?2.32:Math.max(3.26,(frame?.clearance??0)+.045);
    const stations=gradeSeparatedLane(segments,{width,clearance,slab,maxGrade:roadGradeLimit});
    const lane={width,stations};
    lanes.set(id,lane);
    if(cover)lanes.set(cover[0],lane);
    const span=frame?{buriedSpan:portalSpan(segments,frame.axis)}:{};
    const category=kind==='cycleway'?'CYCLEWAY':kind==='busway'?'TERTIARY':'PRIMARY';
    const sourceType=kind??'primary';
    return {id,key:`ramp-v1/orleans-place-arc/${id}`,ramp:true,rampGroundStart:ground[0],rampGroundEnd:ground[1],
      embeddedRoadway:true,widthMeters:width,thicknessMeters:.15,surveyedCutMeters:9,
      retainedEarthwork:true,...span,supports:[],
      attributes:{category,sourceClass:sourceType,sourceType,structure:'tunnel',layer:-1,
        oneway:kind?'both':'forward',surface:'paved',access:kind==='busway'?'restricted':'unknown',widthMeters:null,widthProvenance:'unknown'}};
  });
  alignMergedGrades(trenchFrames[1].axis,[lanes.get('alexandre-westbound'),lanes.get('albert-westbound')],roadGradeLimit);
  const profiles=routes.map(({id,...route})=>({...route,stations:lanes.get(id).stations.map(({at,height,distanceMeters})=>
    ({...uv(at),heightMeters:height,distanceMeters}))}));
  return {lanes,profiles};
}

let section,assembledRoads;
function placeArcSection(){
  if(section)return section;
  const slab=gradeSeparatedSlab({outlines:polygons(survey.deck),openings:[tramStairWell],axis:deckLine,
    breaks:[0,deckKnot,deckLine.distance],top:deckAt,thickness:.48});
  const {lanes,profiles}=compilePassages(slab);
  const trenches=trenchFrames.map(frame=>{
    const section=gradeSeparatedSection(frame.axis,frame.ways.map(way=>lanes.get(way)),frame);
    return {...frame,...section,innerHalf:frame.width/2,outerHalf:frame.width/2+.16,roofAt:p=>section.ceiling(p)+.36};
  });
  const cover=(rings,surface)=>({bounds:areaBounds(rings.flat()),area:{cover:surface,rings:rings.map(ring=>ring.map(p=>{
    const {u,v}=uv(p);return [u,v];
  }))}});
  const paving=trenchFrames.flatMap(frame=>frame.ways.flatMap(id=>
    gradeSeparatedSection(frame.axis,[lanes.get(id)],frame).approaches.map(({pavement})=>cover([pavement],'ASPHALT'))));
  const axis=trenchFrames[1].axis;
  const divide=(left,right,width,limits)=>gradeSeparatedDivider(axis,[lanes.get(left),lanes.get(right)],width,limits);
  const dividers=[...divide('alexandre-westbound','albert-westbound',7,{overlap:2.55}),
    ...divide('alexandre-eastbound','albert-eastbound',7),...divide('albert-eastbound','cycle-south',7)];
  // The Alexandre lanes share a narrow median at their portals. Once they diverge, each cut
  // has its own bank and the intervening terrain stays at its original level.
  dividers.push(...divide('alexandre-westbound','alexandre-eastbound',2.4,{to:0}),
    ...divide('alexandre-westbound','alexandre-eastbound',2.4,{from:axis.distance}));
  const dividerCover=dividers.map(({outline})=>cover([outline],'CONCRETE'));
  return section={slab,profiles,trenches,dividers,surfaces:[...paving,...dividerCover]};
}

/** Bind the shared survey to one cell. Clip each layer only when its job needs it. */
export function placeArcCell(cell,datum){
  if(datum===undefined)return null;
  const bounds=cellBounds(cell);
  const {surfaces,trenches}=placeArcSection();
  const cover=surfaces.filter(surface=>intersects(bounds,surface.bounds)).map(({area})=>area);
  return {roads:placeArcRoadAssembly(datum),cover,
    trenches:trenches.filter(trench=>intersects(bounds,trench.limits))};
}

function compileBuriedTrenches(mesh){
  for(const {axis,innerHalf,outerHalf,floor,at,covered,clearance,ceiling:soffit,roofAt} of placeArcSection().trenches){
    const edge=(t,side,half=innerHalf)=>offset(axis.at(t),axis.normal,side*half);
    const top=(t,side)=>{const p=edge(t,side);return [...p,soffit(p)];};
    const gutter=(t,side)=>{
      const course=at(t*axis.distance),outer=lane=>lane.across+side*(lane.half-.14);
      const road=course.reduce((a,b)=>side*outer(a)>side*outer(b)?a:b);
      const center=axis.at(t),wall=side*(innerHalf+.07);
      const join=side*Math.min(side*outer(road),side*wall);
      return [join,wall].map(distance=>[...offset(center,axis.normal,distance),road.height-.023]);
    };
    for(let i=1;i<covered.length;i++){
      const a=covered[i-1]/axis.distance,b=covered[i]/axis.distance;
      mesh.quad([top(a,-1),top(b,-1),top(b,1),top(a,1)],ceiling,true,false,false);
      const cap=[edge(a,-1,outerHalf),edge(b,-1,outerHalf),edge(b,1,outerHalf),edge(a,1,outerHalf)];
      mesh.quad(cap.map(p=>[...p,roofAt(p)]),concrete,true,false,true);
      // Remove only ground inside the vault. Above the soffit the original terrain is still walkable.
      mesh.quad(cap.map(p=>[...p,floor(p)-.08]),null,false,clearance+.10,true);
      for(const side of [-1,1]){
        const start=edge(side<0?a:b,side),end=edge(side<0?b:a,side);
        mesh.panel(start,end,p=>floor(p)-.60,soffit,concrete);
        const outerStart=edge(side<0?a:b,side,outerHalf),outerEnd=edge(side<0?b:a,side,outerHalf);
        mesh.panel(outerEnd,outerStart,p=>floor(p)-.60,roofAt,concrete);
        const [innerA,wallA]=gutter(a,side),[innerB,wallB]=gutter(b,side);
        mesh.quad([innerA,wallA,wallB,innerB],concrete,true,false,true);
      }
    }
  }
}

export function placeArcRoadAssembly(datum){
  if(datum===undefined)return null;
  if(assembledRoads?.datum===datum)return assembledRoads;
  const busway=placeArcUnderpass(datum);
  const roads=placeArcSection().profiles.map(profile=>({...profile,stations:profile.stations.map(station=>
    ({...station,heightMeters:station.heightMeters+datum}))}));
  return assembledRoads={datum,profiles:[busway.profile,...roads],walls:busway.walls};
}

function compileRoadDivider(mesh,{a,b,outline}){
  const bed=({heights})=>Math.min(...heights)-.045;
  const floor=(section,side)=>[...section.outline[side],bed(section)];
  const banks=retainingSides(...outline.map((p,i)=>[p,outline[(i+1)%outline.length]]));
  mesh.quad([floor(a,0),floor(b,0),floor(b,1),floor(a,1)],concrete,true,banks,true);
  for(let side=0;side<2;side++){
    const [start,end]=side===0?[a,b]:[b,a];
    if(Math.max(start.heights[side]-bed(start),end.heights[side]-bed(end))<.09)continue;
    const top=row=>[...row.edges[side],row.heights[side]+.012];
    const bottom=row=>[...row.edges[side],bed(row)-.10];
    mesh.quad([bottom(start),bottom(end),top(end),top(start)],concrete,true);
  }
}

function compileSite(){
  const mesh=faces();
  const floor=survey.galleryFloor;
  const mall=polygons(survey.mall),gallery=polygons(survey.gallery);
  const slab=placeArcSection().slab;
  const connection=polygons([survey.stationConnection])[0];
  const [approach,landing]=survey.transferAxis.map(point);
  const transfer=line(approach,landing);
  const rampEnd=transfer.distance-.78;
  const atTransfer=p=>interpolate(PLACE_ARC_HALL_FLOOR,floor,clamp(transfer.along(p)/rampEnd));
  const transferOpening=[{at:approach,reach:5.8}];
  const voidCut=[closeRing(rectangle(transfer.at(-.65),transfer.at(1.12),11.2))];
  // The mapped threshold is a shared surveyed level. Keep the terrain below
  // the hall floor, which the portal layer supplies on entry.
  mesh.plane([hallSurvey.stations[0].hallOutline.map(point)],PLACE_ARC_HALL_FLOOR-.035,null,false,true,true);
  for(const outline of mall){
    mesh.plane(outline,survey.mallRoof,roof,true);
    const soffit=polygonClipping.difference(outline.map(closeRing),voidCut);
    for(const part of soffit)
      mesh.plane(part.map(ring=>ring.slice(0,-1)),floor-.31,shell,true,false);
    walls(mesh,outline,floor-.31,survey.mallRoof,shell,[{at:entrance,reach:5.7},...transferOpening]);
  }
  for(const outline of gallery){
    mesh.plane(outline,floor,hallFloor);
    mesh.plane(outline,floor+3.65,ceiling,true,false);
    walls(mesh,outline,floor,floor+3.65,storefront,[{at:entrance,reach:5.7},{at:landing,reach:5.8}],true);
  }
  slopedPanels(mesh,connection,transfer,[-1,0,rampEnd/transfer.distance,2],atTransfer,hallFloor,true);
  walls(mesh,connection,atTransfer,p=>atTransfer(p)+1.04,frame,[
    {at:mix(connection[0][0],connection[0].at(-1),.5),reach:5.3},{at:landing,reach:5.8},
  ],true);
  for(const band of slab.bands){
    mesh.plane(band,slab.top,stone);
    mesh.plane(band,slab.soffit,concrete,true,false);
  }
  for(const outline of slab.edges){
    walls(mesh,outline,slab.soffit,slab.top,parapet);
    const exits=[{at:deckEnd,reach:2.55},{at:entrance,reach:5.7},{at:tramStairTop,reach:1.43}];
    walls(mesh,outline,deckAt,p=>deckAt(p)+1.04,parapet,exits,true);
    walls(mesh,outline,deckAt,p=>deckAt(p)+1.04,parapet,exits);
  }
  // The concrete portal leaves a full-width opening from the deck to the gallery.
  const approachNormal=line(deckAxis[1].at,entrance).normal;
  const left=offset(entrance,approachNormal,-4.65),right=offset(entrance,approachNormal,4.65);
  mesh.panel(left,right,floor+2.9,floor+3.65,reveal);
  mesh.panel(right,left,floor+2.9,floor+3.65,reveal);
  const stairBase=survey.lower.tramStairAccess.at(-1)[2],stairTop=deckAt(tramStairTop);
  mesh.plane([survey.lower.tramStairPlaza.map(point)],stairBase,hallFloor,true,true,'surveyed');
  stairs(mesh,tramStairBottom,tramStairTop,2.76,stairBase,stairTop,stone);
  const stairAt=p=>interpolate(stairBase,stairTop,clamp(tramStairAxis.along(p)/tramStairAxis.distance));
  for(const side of [-1.4,1.4]){
    const a=offset(tramStairAxis.at(.18),tramStairAxis.normal,side);
    const b=offset(tramStairTop,tramStairAxis.normal,side);
    mesh.panel(a,b,p=>stairAt(p)-.14,p=>stairAt(p)+.96,parapet);
    mesh.panel(b,a,p=>stairAt(p)-.14,p=>stairAt(p)+.96,parapet);
  }
  compileLowerStation(mesh);
  compileBuriedTrenches(mesh);
  for(const divider of placeArcSection().dividers)compileRoadDivider(mesh,divider);
  compileStationPlatforms(mesh);
  return mesh.rows;
}

function clip(vertices,axis,bound,sign){
  const output=[];
  for(let i=0;i<vertices.length;i++){
    const a=vertices[i],b=vertices[(i+1)%vertices.length];
    const da=(a[axis]-bound)*sign,db=(b[axis]-bound)*sign;
    if(da>=0)output.push(a);
    if((da<0&&db>0)||(da>0&&db<0)){
      const p=a.map((value,j)=>interpolate(value,b[j],da/(da-db)));
      p[axis]=bound;
      output.push(p);
    }
  }
  return output;
}

function clipDistance(vertices,distance){
  const output=[];
  for(let i=0;i<vertices.length;i++){
    const a=vertices[i],b=vertices[(i+1)%vertices.length],da=distance(a),db=distance(b);
    if(da>=0)output.push(a);
    if((da<0&&db>0)||(da>0&&db<0))output.push(mix(a,b,da/(da-db)));
  }
  return output;
}

const intersects=(a,b)=>a[0]<=b[2]&&a[2]>=b[0]&&a[1]<=b[3]&&a[3]>=b[1];
function append(base,Type,extra,offset=0){
  const array=new Type(base.length+extra.length);
  array.set(base);
  if(offset)for(let i=0;i<extra.length;i++)array[base.length+i]=extra[i]+offset;
  else array.set(extra,base.length);
  return array;
}

export function placeArcDatum(source,cell){
  return overlapsSite(cellBounds(cell))&&source.id?.includes('orleans-station-lidar/')&&
    Number.isFinite(source.surveyDatumOffsetMeters) ? source.surveyDatumOffsetMeters : undefined;
}

let site;
const siteBuckets=new Map();
function staticFaces({level,x,y}){
  site??=compileSite();
  if(level!==19&&level!==21)return site;
  let buckets=siteBuckets.get(level);
  if(!buckets){
    buckets=new Map();
    const scale=2**level;
    for(const face of site){
      const [west,north,east,south]=face.bounds;
      const a=uv([west,north]),b=uv([east,south]);
      for(let row=Math.floor(a.v*scale-1e-7);row<=Math.floor(b.v*scale+1e-7);row++){
        for(let column=Math.floor(a.u*scale-1e-7);column<=Math.floor(b.u*scale+1e-7);column++){
          const key=`${column}/${row}`;
          const bucket=buckets.get(key)??[];
          bucket.push(face);
          buckets.set(key,bucket);
        }
      }
    }
    siteBuckets.set(level,buckets);
  }
  return buckets.get(`${x}/${y}`)??[];
}

export function preparePlaceArc(terrain,source,datum,section=placeArcCell(terrain.id,datum)){
  if(!section)return null;
  const bounds=cellBounds(terrain.id);
  const [x,z,e,s]=bounds;
  const positions=[],normals=[],colors=[],uvs=[],paint=[],indices=[],walkable=[],contacts=[];
  const verticesByAttributes=new Map();
  const project=(vertex,height)=>{
    const sample=position(vertex);
    return ecefToThreeLocal(geodeticToEcef(geodeticRadians(sample.longitudeRad,sample.latitudeRad,
      meters(height+datum))),terrain.anchor).map(Math.fround);
  };
  const covered=intersects(bounds,busTunnelCover.limits)?[...section.trenches,busTunnelCover]:section.trenches;
  const shoulders=covered.map(({axis,width,ceiling})=>{
    const boundsAt=t=>{const p=axis.at(t),[x,,z]=project(p,ceiling(p));return [x,z];};
    return {axis:line(boundsAt(0),boundsAt(1)),width};
  });
  const preserveGrade=shoulders.length?p=>shoulders.some(({axis,width})=>{
    const along=axis.along(p);
    if(along < -1.15 || along > axis.distance+1.15)return false;
    const a=axis.at(along/axis.distance);
    return horizontal(a,p)<width/2+.35;
  }):undefined;
  const emit=(points,detail,material,collision,up)=>{
    const [a,b,c]=points,normal=cross(sub(b,a),sub(c,a)),size=length(normal);
    if(size<1e-5)return;
    const flip=up!==undefined&&(normal[1]>0)!==up;
    const order=flip?[0,2,1]:[0,1,2],scale=(flip?-1:1)/size;
    const shade=normal.map(n=>Math.fround(n*scale));
    for(const j of order){
      const p=points[j],[px,pz]=detail[j];
      const tex=[clamp((px-x)/(e-x)),clamp((pz-z)/(s-z))].map(Math.fround);
      const paintAt=[Math.fround(px),Math.fround(pz),material.mode];
      const key=[...p,...shade,...material.color,...tex,...paintAt].join(',');
      let index=verticesByAttributes.get(key);
      if(index===undefined){
        index=positions.length/3;
        verticesByAttributes.set(key,index);
        positions.push(...p);normals.push(...shade);colors.push(...material.color);
        uvs.push(...tex);paint.push(...paintAt);
      }
      indices.push(index);
      if(collision)walkable.push(index);
    }
  };
  const ground=source.heightAt(position(deckStart))-datum+.025;
  const ramp=faces();
  stairs(ramp,deckStart,deckEnd,2.38,Math.min(deckAt(deckEnd)-.08,ground),deckAt(deckEnd),stone);
  for(const {axis,width,ceiling:soffit} of section.trenches)for(const [t,side] of [[0,-1],[1,1]]){
    const center=axis.at(t),half=width/2+.16;
    const a=offset(center,axis.normal,half*side),b=offset(center,axis.normal,-half*side);
    if(!intersects(bounds,areaBounds([a,b])))continue;
    const crest=p=>Math.max(soffit(p)+.36,source.heightAt(position(p))-datum+.06);
    ramp.panel(a,b,soffit,crest,concrete);
  }
  const clipTo=(vertices,[west,north,east,south])=>clip(clip(clip(clip(vertices,0,west,1),0,east,-1),1,north,1),1,south,-1);
  const collar=[x-.22,z-.22,e+.22,s+.22];
  for(const {vertices,material,collision,terrain:cuts,up,bounds:extent} of [...staticFaces(terrain.id),...ramp.rows,...prepareGroundFittedWorks(source,datum),
    ...prepareTramApproaches(source,datum,bounds)]){
    if(!intersects(bounds,extent))continue;
    const polygon=clipTo(vertices,bounds),projected=polygon.map(vertex=>project(vertex,vertex[2]));
    if(cuts){
      const retained=cuts==='retained'||typeof cuts==='object';
      const overlapsSeam=retained&&(extent[0]<x||extent[1]<z||extent[2]>e||extent[3]>s);
      const aperture=overlapsSeam?clipTo(vertices,collar):polygon;
      const points=overlapsSeam?aperture.map(vertex=>project(vertex,vertex[2])):projected;
      for(let i=1;i+1<aperture.length;i++){
        const order=[0,i,i+1];
        contacts.push({points:order.map(j=>points[j]),...(retained?{retained:true,
          retainingEdges:cuts==='retained'?[]:retainedEdges(order.map(j=>aperture[j]),cuts)}:
          cuts==='surveyed'?{surveyedCutMeters:4.5}:typeof cuts==='number'?{surveyedCutMeters:cuts}:{})});
      }
    }
    if(material)for(let i=1;i+1<polygon.length;i++)
      emit([projected[0],projected[i],projected[i+1]],[polygon[0],polygon[i],polygon[i+1]],material,collision,up);
  }
  return {contacts,preserveGrade,appendTo(road){
    if(!indices.length)return road;
    const vertexOffset=road.positions.length/3;
    if(vertexOffset+positions.length/3>ROAD_SURFACE_LIMITS.maxVertices||
      road.indices.length+indices.length>ROAD_SURFACE_LIMITS.maxTriangles*3||
      road.walkableIndices.length+walkable.length>8192*3)throw new Error('ROAD_PLACE_ARC_BUDGET');
    const packet={...road,positions:append(road.positions,Float32Array,positions),normals:append(road.normals,Float32Array,normals),
      colors:append(road.colors,Float32Array,colors),uvs:append(road.uvs,Float32Array,uvs),
      paintCoordinates:append(road.paintCoordinates,Float32Array,paint),
      indices:append(road.indices,Uint16Array,indices,vertexOffset),
      walkableIndices:append(road.walkableIndices,Uint16Array,walkable,vertexOffset),
      triangleCount:road.triangleCount+indices.length/3};
    validateRoadSurface(packet,terrain);
    return packet;
  }};
}
