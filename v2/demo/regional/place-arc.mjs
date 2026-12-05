import earcut from 'earcut';
import polygonClipping from 'polygon-clipping';
import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { meters } from '../../src/geo/units.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { fraction, value } from '../../src/generation/roads/exact.ts';
import { inRing } from '../../src/generation/hydro/conditioned-elevation.ts';
import { ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';
import { ROAD_SURFACE_LIMITS, validateRoadSurface } from '../../src/generation/roads/surface.ts';
import { cross, length, sub } from '../../src/physics/geometry.ts';
import { regionalMercator } from './contract.mjs';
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
const smooth=t=>{const s=clamp(t);return s*s*(3-2*s);};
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
    const [left,,,right]=ring;
    mesh.panel(high>=low?right:left,high>=low?left:right,Math.min(low,high),tread,material,false);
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
  const seams=ribbon(mesh,records,width,material);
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

const passageAxes=[...passageRoutes,{kind:'busway',controls:heightStations(survey.lower.roadUnderpass)}]
  .map(({kind,controls})=>{
    const [west,north,east,south]=areaBounds(controls.map(({at})=>at));
    return {kind,segments:routeSegments(controls),bounds:[west-3,north-3,east+3,south+3]};
  });
const tramApproaches=survey.lower.tramTracks.flatMap((track,i)=>[track[0],track.at(-1)].map((inner,j)=>{
  const outer=passages.tramApproaches[i][j];
  const axis=line(point(inner),point(outer));
  return {inner,outer,axis,bounds:areaBounds(rectangle(point(inner),point(outer),3.2))};
}));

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
    for(const {kind,segments,bounds} of passageAxes){
      if(!intersects(bounds,edgeBounds)||(kind==='cycleway'?!['CYCLEWAY','FOOTWAY'].includes(category):!matching))continue;
      const tolerance=kind==='busway'?2.05:1.53;
      for(const {axis,start:routeStart} of segments){
        const from=axis.along(start),to=axis.along(end);
        if(Math.abs(to-from)<length*.88)continue;
        const across=p=>(p[0]-routeStart.at[0])*axis.normal[0]+(p[1]-routeStart.at[1])*axis.normal[1];
        let low=0,high=1;
        for(const [a,b,min,max] of [[from,to,-.48,axis.distance+.48],[across(start),across(end),-tolerance,tolerance]]){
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

export function placeArcUnderpass(datum){
  if(datum===undefined)return null;
  const route=heightStations(survey.lower.roadUnderpass);
  const axis=line(route[0].at,route.at(-1).at);
  const {at:roadHeight}=elevationProfile(route,axis);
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
  // Share the bridge ramp pavement, its terrain joins and its road contact
  // triangles. The Place d’Arc deck already supplies the overhead structure.
  const profile={key:'ramp-v1/orleans-place-arc-busway',ramp:true,rampGroundStart:true,rampGroundEnd:true,
    widthMeters:underpassWidth,thicknessMeters:.15,surveyedCutMeters:12,stations,supports:[],
    attributes:{category:'TERTIARY',sourceClass:'busway',sourceType:'busway',structure:'tunnel',layer:-1,
      oneway:'both',surface:'paved',access:'restricted',widthMeters:null,widthProvenance:'unknown'}};
  const walls=survey.lower.underpassWalls.map(({side,stations},i)=>({
    key:`orleans-place-arc-underpass/${i}`,thicknessMeters:.38,
    stations:heightStations(stations).map(({at,height})=>({
      ...uv(offset(at,axis.normal,side*underpassWallOffset)),
      bottomMeters:roadHeight(at)+datum-.12,topMeters:roadHeight(at)+datum+height,guardHeightMeters:0,
    })),
  }));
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
  mesh.plane([rectangle(start,end,half*2)],roofTop,shell);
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

const transitPath=heightStations(survey.lower.transitWalk);
const busAxis=line(transitPath[0].at,[transitPath[0].at[0],transitPath.at(-1).at[1]]);
const busGrade=elevationProfile(transitPath,busAxis);
const busConcourse=survey.lower.busConcourse.map(point);

function compileBusStation(mesh,lower){
  const {at,limits}=busGrade;
  slopedPanels(mesh,[busConcourse],busAxis,limits,at,hallFloor,'surveyed');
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
  if(!tramApproaches.some(approach=>intersects(bounds,approach.bounds)))return [];
  const ready=tramApproachMeshes.get(source);
  if(ready?.datum===datum)return ready.rows;
  const mesh=faces();
  for(const {inner,outer} of tramApproaches){
    const height=source.heightAt(position(point(outer)))-datum+.016;
    const records=[inner,...[.25,.5,.75,1].map(t=>[
      ...mix(inner,outer,t),interpolate(inner[2],height,t+.35*t*(1-t)*(2*t-1)),
    ])];
    ribbon(mesh,records,2.38,stone);
    for(const side of [-.7175,.7175]){
      ribbon(mesh,records,.125,frame,{collision:false,cuts:false,side,rise:.022});
      ribbon(mesh,records,.051,rail,{collision:false,cuts:false,side,rise:.032});
    }
  }
  tramApproachMeshes.set(source,{datum,rows:mesh.rows});
  return mesh.rows;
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
  ribbon(mesh,lower.tramFloors,7.36,stone);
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
    mesh.plane(part.map(ring=>ring.slice(0,-1)),tramRoof,ceiling,true,false);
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
const tramStairWell=[closeRing(rectangle(tramStairAxis.at(.27),tramStairTop,2.76))];

const deckFootprints=polygons(survey.deck);
const deckThickness=.48;
const roadGradeLimit=.112;

function slabLimit(at,normal,width,clearance){
  let maximum=Infinity;
  for(const across of [-.5,0,.5]){
    const p=offset(at,normal,across*width);
    if(deckFootprints.some(([outer,...holes])=>inRing(p,outer)&&!holes.some(hole=>inRing(p,hole))))
      maximum=Math.min(maximum,deckAt(p)-deckThickness-clearance);
  }
  return maximum;
}

function compilePassages(){
  return passageRoutes.map(({id,width,ground,cover,kind,controls})=>{
    const segments=routeSegments(controls),end=segments.at(-1);
    const clearance=kind==='cycleway'?2.32:3.26;
    const stations=[];
    for(const {start,axis,from,height} of segments){
      const count=Math.ceil(axis.distance/4.5);
      for(let i=0;i<count;i++){
        const t=i/count,at=axis.at(t);
        const max=slabLimit(at,axis.normal,width,clearance);
        stations.push({at,height:Math.min(interpolate(start.height,height,t),max),distanceMeters:from+t*axis.distance});
      }
    }
    const lastHeight=kind==='busway'?busGrade.at(end.at):end.height;
    stations.push({at:end.at,height:Math.min(lastHeight,slabLimit(end.at,end.axis.normal,width,clearance)),
      distanceMeters:end.from+end.axis.distance});
    // Spread changes in headroom over the approach, using the same profile on both sides of each cell boundary.
    for(let i=1;i<stations.length;i++){
      const a=stations[i-1],b=stations[i];
      b.height=Math.min(b.height,a.height+roadGradeLimit*(b.distanceMeters-a.distanceMeters));
    }
    for(let i=stations.length-2;i>=0;i--){
      const a=stations[i],b=stations[i+1];
      a.height=Math.min(a.height,b.height+roadGradeLimit*(b.distanceMeters-a.distanceMeters));
    }
    let span={};
    if(cover){
      const {axis}=trenchFrames.find(frame=>frame.ways.includes(cover[0]));
      // Intersect each surveyed lane with the shared portal plane, including a slightly skewed junction.
      const limits=[0,axis.distance].map(portal=>{
        const segment=segments.find(({start,at})=>(axis.along(start.at)-portal)*(axis.along(at)-portal)<=0);
        if(!segment)return routeSample(segments,axis.at(portal/axis.distance)).along;
        const {start,at,from}=segment;
        const a=axis.along(start.at),b=axis.along(at);
        return from+segment.axis.distance*clamp((portal-a)/(b-a));
      }).sort((a,b)=>a-b);
      span={buriedSpan:limits};
    }
    const category=kind==='cycleway'?'CYCLEWAY':kind==='busway'?'TERTIARY':'PRIMARY';
    const sourceType=kind??'primary';
    return {key:`ramp-v1/orleans-place-arc/${id}`,ramp:true,rampGroundStart:ground[0],rampGroundEnd:ground[1],
      embeddedRoadway:true,widthMeters:width,thicknessMeters:.15,surveyedCutMeters:9,...span,supports:[],
      attributes:{category,sourceClass:sourceType,sourceType,structure:'tunnel',layer:-1,
        oneway:kind?'both':'forward',surface:'paved',access:kind==='busway'?'restricted':'unknown',widthMeters:null,widthProvenance:'unknown'},
      stations:stations.map(({at,height,distanceMeters})=>({...uv(at),heightMeters:height,distanceMeters}))};
  });
}

let compiledPassages,assembledRoads,coveredTrenches;
function trenchSections(){
  if(coveredTrenches)return coveredTrenches;
  compiledPassages??=compilePassages();
  return coveredTrenches=trenchFrames.map(frame=>{
    const lanes=frame.ways.map(way=>{
      const route=passageRoutes.find(({cover})=>cover?.[0]===way);
      const profile=compiledPassages.find(({key})=>key.endsWith(`/${route.id}`));
      const elevation=profile.stations.map(({u,v,heightMeters:height})=>({at:local([u,v]),height}))
        .sort((a,b)=>frame.axis.along(a.at)-frame.axis.along(b.at));
      const {axis}=frame;
      const knots=elevation.map(({at,height})=>{
        const along=axis.along(at),center=axis.at(along/axis.distance);
        return {along,across:(at[0]-center[0])*axis.normal[0]+(at[1]-center[1])*axis.normal[1],height};
      });
      const sample=along=>{
        let low=1,high=knots.length-1;
        while(low<high){
          const middle=(low+high)>>1;
          if(knots[middle].along<along)low=middle+1;
          else high=middle;
        }
        const a=knots[low-1],b=knots[low],t=clamp((along-a.along)/(b.along-a.along));
        return {across:interpolate(a.across,b.across,t),height:interpolate(a.height,b.height,t),half:profile.widthMeters/2};
      };
      return {first:knots[0].along,last:knots.at(-1).along,sample};
    });
    const at=along=>lanes.map(lane=>lane.sample(along));
    const floor=p=>Math.max(...at(frame.axis.along(p)).map(({height})=>height));
    const invert=p=>Math.min(...at(frame.axis.along(p)).map(({height})=>height));
    const ceiling=p=>floor(p)+frame.clearance+.045;
    return {...frame,floor,invert,ceiling,at,first:Math.max(...lanes.map(({first})=>first)),
      last:Math.min(...lanes.map(({last})=>last))};
  });
}

const vergeMeters=2.15;
function trenchAprons(){
  return trenchSections().flatMap(({axis,width,at,first,last})=>[[first,0,0],[axis.distance,last,axis.distance]]
    .map(([start,end,portal])=>{
      const bounds=areaBounds(rectangle(axis.at((start-4)/axis.distance),axis.at((end+4)/axis.distance),width+2*(vergeMeters+2.5)));
      return {axis,at,start,end,portal,bounds};
    }));
}

let aprons;
function localAprons(cell){
  aprons??=trenchAprons();
  const bounds=cellBounds(cell);
  return aprons.filter(apron=>intersects(bounds,apron.bounds));
}

/** Use the same geographic grade on either side of a streaming seam. */
export function placeArcTerrainSource(source,datum,cell){
  if(datum===undefined)return source;
  const work=localAprons(cell);
  if(!work.length)return source;
  return {...source,heightAt(geo){
    const existing=source.heightAt(geo),{u,v}=projectMercator(geo.longitudeRad,geo.latitudeRad),p=local([u,v]);
    let height=existing;
    for(const {axis,at,start,end,portal,bounds} of work){
      if(p[0]<bounds[0]||p[0]>bounds[2]||p[1]<bounds[1]||p[1]>bounds[3])continue;
      const along=axis.along(p);
      if(along<=start||along>=end)continue;
      const center=axis.at(along/axis.distance);
      const across=(p[0]-center[0])*axis.normal[0]+(p[1]-center[1])*axis.normal[1];
      const lanes=at(along);
      const left=Math.min(...lanes.map(lane=>lane.across-lane.half));
      const right=Math.max(...lanes.map(lane=>lane.across+lane.half));
      const outside=Math.max(left-across,across-right,0);
      if(outside>=vergeMeters)continue;
      const edge=across<left?left:across>right?right:across;
      const nearest=lanes.reduce((a,b)=>Math.abs(a.across-edge)<Math.abs(b.across-edge)?a:b);
      const grade=nearest.height+datum-.065+outside*.38;
      const strength=(1-smooth(outside/vergeMeters))*smooth((Math.abs(along-portal)-1.2)/2.8)*
        smooth((portal===start?end-along:along-start)/5.5);
      height=Math.min(height,existing-Math.max(0,existing-grade)*strength);
    }
    return meters(height);
  }};
}

export function placeArcRampCover(cell,datum){
  if(datum===undefined)return [];
  return localAprons(cell).map(({axis,at,start,end})=>{
    const boundsAt=(along,side)=>{
      const lanes=at(along),center=axis.at(along/axis.distance);
      const edge=side*Math.max(...lanes.map(({across,half})=>side*across+half));
      const {u,v}=uv(offset(center,axis.normal,edge+.08*side));
      return [u,v];
    };
    const count=Math.ceil((end-start)/4.5);
    const knots=Array.from({length:count+1},(_,i)=>interpolate(start,end,i/count));
    return {cover:'ASPHALT',rings:[[...knots.map(along=>boundsAt(along,-1)),...knots.reverse().map(along=>boundsAt(along,1))]]};
  });
}

function compileBuriedTrenches(mesh){
  for(const {axis,width,ways,floor,invert,at,first,last,ceiling:soffit} of trenchSections()){
    const edge=(t,side)=>offset(axis.at(t),axis.normal,side*width/2);
    const top=(t,side)=>{const p=edge(t,side);return [...p,soffit(p)];};
    const count=Math.ceil(axis.distance/4.5);
    for(let i=1;i<=count;i++){
      const a=(i-1)/count,b=i/count;
      mesh.quad([top(a,-1),top(b,-1),top(b,1),top(a,1)],ceiling,true,false,false);
      for(const side of [-1,1]){
        const start=edge(side<0?a:b,side),end=edge(side<0?b:a,side);
        mesh.panel(start,end,p=>floor(p)-.42,soffit,shell);
      }
    }
    for(const [t,side] of [[0,-1],[1,1]]){
      const a=edge(t,side),b=edge(t,-side);
      mesh.panel(a,b,soffit,p=>soffit(p)+.38,shell);
      for(const wing of [-1,1]){
        const inner=edge(t,wing),outer=offset(inner,axis.normal,1.42*wing);
        // Tie the face into the surrounding earth at the two exposed corners.
        const [from,to]=wing===side?[outer,inner]:[inner,outer];
        mesh.panel(from,to,p=>floor(p)-.55,p=>soffit(p)+.38,shell);
        const lip=offset(inner,axis.normal,.04*wing);
        const far=offset(edge(t+side*21/axis.distance,wing),axis.normal,-.16*wing);
        const grade=line(lip,far),height=p=>clamp(grade.along(p)/grade.distance);
        const toe=p=>invert(p)-.42;
        const crest=p=>Math.max(toe(p)+.1,interpolate(soffit(inner)+.30,toe(far)+.64,height(p)));
        const [near,away]=wing===side?[far,lip]:[lip,far];
        mesh.panel(near,away,toe,crest,shell);
      }
      if(ways.length===2){
        // Follow the shared edges of the two measured lanes through the whole approach.
        const run=side===1?last-axis.distance:-first,count=Math.ceil(run/4.5);
        const seam=distance=>{
          const along=t*axis.distance+side*distance;
          const [left,right]=at(along).sort((a,b)=>a.across-b.across);
          const center=axis.at(along/axis.distance);
          const a=Math.min(left.across+left.half,right.across-right.half)-.35;
          const b=Math.max(left.across+left.half,right.across-right.half)+.35;
          const height=Math.min(left.height,right.height)-.07;
          return [a,b].map(across=>[...offset(center,axis.normal,across),height]);
        };
        for(let i=1;i<=count;i++){
          const [a,b]=seam(run*(i-1)/count),[c,d]=seam(run*i/count);
          mesh.quad([a,b,d,c],lane,true,9,true);
        }
      }
    }
  }
}

export function placeArcRoadAssembly(datum){
  if(datum===undefined)return null;
  if(assembledRoads?.datum===datum)return assembledRoads;
  const busway=placeArcUnderpass(datum);
  compiledPassages??=compilePassages();
  const roads=compiledPassages.map(profile=>({...profile,stations:profile.stations.map(station=>
    ({...station,heightMeters:station.heightMeters+datum}))}));
  return assembledRoads={datum,profiles:[busway.profile,...roads],walls:busway.walls};
}

function compileSite(){
  const mesh=faces();
  const floor=survey.galleryFloor;
  const mall=polygons(survey.mall),gallery=polygons(survey.gallery);
  const deck=polygonClipping.difference(polygons(survey.deck).map(rings=>rings.map(closeRing)),tramStairWell)
    .map(rings=>rings.map(ring=>ring.slice(0,-1)));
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
  for(const outline of deck){
    slopedPanels(mesh,outline,deckLine,[-1,0,deckKnot/deckLine.distance,1,2],deckAt,stone);
    mesh.plane(outline,p=>deckAt(p)-deckThickness,parapet,true,false);
    walls(mesh,outline,p=>deckAt(p)-deckThickness,deckAt,parapet);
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

export function preparePlaceArc(terrain,source,datum){
  if(datum===undefined)return null;
  const bounds=cellBounds(terrain.id);
  const [x,z,e,s]=bounds;
  const positions=[],normals=[],colors=[],uvs=[],paint=[],indices=[],walkable=[],contacts=[];
  const verticesByAttributes=new Map();
  const project=(vertex,height)=>{
    const sample=position(vertex);
    return ecefToThreeLocal(geodeticToEcef(geodeticRadians(sample.longitudeRad,sample.latitudeRad,
      meters(height+datum))),terrain.anchor).map(Math.fround);
  };
  const shoulders=trenchSections().filter(frame=>intersects(bounds,frame.limits)).map(({axis,width,ceiling})=>{
    const boundsAt=t=>{const p=axis.at(t),[x,,z]=project(p,ceiling(p));return [x,z];};
    return {axis:line(boundsAt(0),boundsAt(1)),width};
  });
  const preserveGrade=shoulders.length?p=>shoulders.some(({axis,width})=>{
    const along=axis.along(p);
    if(along < -1.15 || along > axis.distance+1.15)return false;
    const a=axis.at(along/axis.distance);
    return horizontal(a,p)<width/2+.35;
  }):undefined;
  const ground=source.heightAt(position(deckStart))-datum+.025;
  const ramp=faces();
  stairs(ramp,deckStart,deckEnd,2.38,Math.min(deckAt(deckEnd)-.08,ground),deckAt(deckEnd),stone);
  for(const {vertices,material,collision,terrain:cuts,up,bounds:extent} of [...staticFaces(terrain.id),...ramp.rows,
    ...prepareTramApproaches(source,datum,bounds)]){
    if(!intersects(bounds,extent))continue;
    const polygon=clip(clip(clip(clip(vertices,0,x,1),0,e,-1),1,z,1),1,s,-1);
    const projected=polygon.map(vertex=>project(vertex,vertex[2]));
    for(let i=1;i+1<projected.length;i++){
      const a=projected[0],b=projected[i],c=projected[i+1];
      const normal=cross(sub(b,a),sub(c,a)),size=length(normal);
      if(size<1e-5)continue;
      const flip=up!==undefined&&(normal[1]>0)!==up;
      const points=flip?[a,c,b]:[a,b,c];
      if(cuts)contacts.push({points,...(cuts==='surveyed'?{surveyedCutMeters:4.5}:
        typeof cuts==='number'?{surveyedCutMeters:cuts}:{})});
      if(!material)continue;
      const order=flip?[0,i+1,i]:[0,i,i+1];
      const scale=(flip?-1:1)/size;
      const shade=normal.map(n=>Math.fround(n*scale));
      for(const [j,point] of points.entries()){
        const [px,pz]=polygon[order[j]];
        const tex=[clamp((px-x)/(e-x)),clamp((pz-z)/(s-z))].map(Math.fround);
        const detail=[Math.fround(px),Math.fround(pz),material.mode];
        const key=[...point,...shade,...material.color,...tex,...detail].join(',');
        let index=verticesByAttributes.get(key);
        if(index===undefined){
          index=positions.length/3;
          verticesByAttributes.set(key,index);
          positions.push(...point);normals.push(...shade);colors.push(...material.color);
          uvs.push(...tex);paint.push(...detail);
        }
        indices.push(index);
        if(collision)walkable.push(index);
      }
    }
  }
  if(!indices.length&&!contacts.length)return null;
  return {contacts,preserveGrade,appendTo(road){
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
