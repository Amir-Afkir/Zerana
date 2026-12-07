import earcut from 'earcut';
import polygonClipping from 'polygon-clipping';
import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { meters } from '../../src/geo/units.ts';
import { previewBuildingAllowed } from '../../src/generation/buildings/generator.ts';
import { BUILDING_LIMITS } from '../../src/generation/buildings/model.ts';
import { inRing } from '../../src/generation/hydro/conditioned-elevation.ts';
import { value } from '../../src/generation/roads/exact.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { DEFAULT_ROAD_WIDTHS, ROAD_MATERIAL_MODE, resolveRoadSurfaceStyle } from '../../src/generation/roads/surface-style.ts';
import { ROAD_SURFACE_LIMITS, roadSurfaceBytes, validateRoadSurface } from '../../src/generation/roads/surface.ts';
import { cross, length, sub } from '../../src/physics/geometry.ts';
import { signedArea } from './simplify-outline.mjs';

export const LARGE_BUILDING_REVISION = 'large-building-shell-v1';
const MAX_SHELLS_PER_REGION = 8;
const MAX_COLLIDER_INDICES = 8192*3;
const VEHICLE = new Set(['MOTORWAY','TRUNK','PRIMARY','SECONDARY','TERTIARY','STREET','SERVICE','TRACK','RAILWAY']);
const ROOF = [.18,.19,.19], WALL = [.50,.48,.43];
const mix = (a,b,t)=>a+(b-a)*t;
const close = ring=>[...ring,ring[0]];
const at = (a,b,t)=>[mix(a[0],b[0],t),mix(a[1],b[1],t)];
const wrap = (u,near)=>u+Math.round(near-u);
const bounds = ring=>ring.reduce(([w,n,e,s],[u,v])=>[Math.min(u,w),Math.min(v,n),Math.max(u,e),Math.max(v,s)],
  [Infinity,Infinity,-Infinity,-Infinity]);
const intersects = (a,b)=>a[0]<=b[2]&&b[0]<=a[2]&&a[1]<=b[3]&&b[1]<=a[3];
const cellBounds = ({level,x,y})=>{const scale=2**level;return [x/scale,y/scale,(x+1)/scale,(y+1)/scale];};
const rectangle = ([w,n,e,s])=>[[w,n],[e,n],[e,s],[w,s],[w,n]];
const geographicPoint = ([u,v],height=0)=>{
  const {longitudeRad,latitudeRad}=unprojectMercator({u:u-Math.floor(u),v});
  return geodeticRadians(longitudeRad,latitudeRad,meters(height));
};

function lineInterval(a,b,box) {
  let first=0,last=1;
  for(let axis=0;axis<2;axis++){
    const delta=b[axis]-a[axis];
    if(delta===0){if(a[axis]<box[axis]||a[axis]>box[axis+2])return null;continue;}
    const low=(box[axis]-a[axis])/delta,high=(box[axis+2]-a[axis])/delta;
    first=Math.max(first,Math.min(low,high));last=Math.min(last,Math.max(low,high));
  }
  return last-first>1e-8?[first,last]:null;
}

function routeTouchesInterior(route,rings){
  // Sample between all wall crossings, including a road wholly inside a court.
  const {a,b}=route,dx=b[0]-a[0],dy=b[1]-a[1],stations=[0,1];
  for(const ring of rings)for(let i=0;i<ring.length;i++){
    const p=ring[i],q=ring[(i+1)%ring.length],sx=q[0]-p[0],sy=q[1]-p[1];
    const den=dx*sy-dy*sx;if(den===0)continue;
    const ux=p[0]-a[0],uy=p[1]-a[1],along=(ux*sy-uy*sx)/den,across=(ux*dy-uy*dx)/den;
    if(along>0&&along<1&&across>=0&&across<=1)stations.push(along);
  }
  stations.sort((x,y)=>x-y);
  return stations.slice(1).some((end,i)=>{
    const start=stations[i];if(end-start<1e-8)return false;
    const p=at(a,b,(start+end)/2);
    // Isolate positive coverage, so a road running along the façade remains valid.
    const span=Math.hypot(dx,dy),eps=1e-9;
    const q=[p[0]+dy/span*eps,p[1]-dx/span*eps],r=[p[0]-dy/span*eps,p[1]+dx/span*eps];
    return [q,r].every(point=>inRing(point,rings[0])&&!rings.slice(1).some(ring=>inRing(point,ring)));
  });
}

function routesIn(graph,rings,box,metric){
  const passages=[],cuts=[];
  for(const {a:p,b:q,attributes} of graph.edges){
    const {category,structure,layer}=attributes;
    const groundRoute=(structure==='ground'||structure==='ford')&&(layer??0)===0&&VEHICLE.has(category);
    const aperture=structure==='tunnel'||structure==='ground'&&['FOOTWAY','PEDESTRIAN','STEPS','CYCLEWAY'].includes(category);
    if(!groundRoute&&!aperture)continue;
    const a=[wrap(value(p.u),box[0]),value(p.v)],b=[wrap(value(q.u),a[0]),value(q.v)];
    const width=resolveRoadSurfaceStyle(attributes)?.widthMeters??DEFAULT_ROAD_WIDTHS[category]??(category==='STEPS'?2.4:3.5);
    const reach=width/2+.5,[w,n,e,s]=bounds([a,b]);
    if(!intersects(box,[w-reach/metric[0],n-reach/metric[1],e+reach/metric[0],s+reach/metric[1]]))continue;
    const crossing=groundRoute&&routeTouchesInterior({a,b},rings);
    if(!aperture&&!crossing)continue;
    const x=(b[0]-a[0])*metric[0],z=(b[1]-a[1])*metric[1],run=Math.hypot(x,z);
    if(run<.1)continue;
    if(crossing){
      cuts.push([rectangle([-reach,-reach,run+reach,reach]).map(([along,across])=>[
        a[0]+(along*x-across*z)/(run*metric[0]),a[1]+(along*z+across*x)/(run*metric[1]),
      ])]);
      continue;
    }
    const project=([u,v])=>{
      const du=(u-a[0])*metric[0],dv=(v-a[1])*metric[1];
      return [(du*x+dv*z)/run,(dv*x-du*z)/run];
    };
    passages.push({project,limits:[-.45,-reach,run+.45,reach],headroom:VEHICLE.has(category)?4.5:2.6});
  }
  return {passages,cuts};
}

/** Use one roof elevation and one set of perimeter samples for all render cells. */
export function prepareLargeBuildingShells(tiles,region,graph,source,waterFootprints){
  const regionBox=cellBounds(region),shells=[];
  for(const tile of tiles)for(const building of tile.buildings??[]){
    if(shells.length>=MAX_SHELLS_PER_REGION)return shells;
    if(!building.heightMeters||building.heightMeters<3||building.minHeightMeters!==undefined||
      building.roofHint&&!['flat','terrace'].includes(building.roofHint)||building.roofHeightMeters>0||building.roofSurveyed)continue;
    const original=bounds(building.outer),shift=Math.round(regionBox[0]-original[0]);
    const box=[original[0]+shift,original[1],original[2]+shift,original[3]];
    if(!intersects(box,regionBox))continue;
    const tileBox=cellBounds({level:tile.z,x:tile.x,y:tile.y});
    if(!building.stitchedEnvelope&&original.some((value,i)=>i<2?value<=tileBox[i]:value>=tileBox[i]))continue;
    const metric=metricAt([(box[0]+box[2])/2,(box[1]+box[3])/2]);
    if(Math.max((box[2]-box[0])*metric[0],(box[3]-box[1])*metric[1])<=BUILDING_LIMITS.maxFootprintSpanMeters)continue;
    const rings=[building.outer,...building.holes].map(ring=>ring.map(([u,v])=>[u+shift,v]));
    if(!previewBuildingAllowed(building,rings[0],rings.slice(1),waterFootprints))continue;
    try{
      const {passages,cuts}=routesIn(graph,rings,box,metric);
      const outline=rings.map(close);
      let roof;
      try{roof=cuts.length?polygonClipping.difference(outline,...cuts):[outline];}
      catch{continue;}
      if(!roof.length)continue;
      const ground=point=>source.heightAt(geographicPoint(point));
      const edges=roof.flatMap(polygon=>polygon.flatMap((path,index)=>{
        const ring=path.slice(0,-1);
        const oriented=(signedArea(ring)>0)===(index===0)?ring:[...ring].reverse();
        return oriented.map((a,i)=>{
          const b=oriented[(i+1)%oriented.length];
          const run=Math.hypot((a[0]-b[0])*metric[0],(a[1]-b[1])*metric[1]);
          const openings=passages.flatMap(({project,limits,headroom})=>{
            const interval=lineInterval(project(a),project(b),limits);
            return interval?[{interval,headroom}]:[];
          });
          const divisions=Math.max(1,Math.ceil(run/5));
          const stations=[...new Set([...Array.from({length:divisions+1},(_,j)=>j/divisions),
            ...openings.flatMap(({interval})=>interval)])].sort((x,y)=>x-y);
          const floors=stations.map(t=>ground(at(a,b,t)));
          const panels=stations.slice(1).map((end,j)=>{
            const start=stations[j],mid=(start+end)/2;
            const opening=Math.max(-.18,...openings.filter(({interval:[s,e]})=>mid>s&&mid<e).map(o=>o.headroom));
            return {a:at(a,b,start),b:at(a,b,end),low:[floors[j]+opening,floors[j+1]+opening]};
          });
          return {panels,floors};
        });
      }));
      const floors=[...rings[0].map(ground),...edges.flatMap(edge=>edge.floors)].sort((a,b)=>a-b);
      const high=floors.at(-1),low=floors[0];
      if(!Number.isFinite(high)||!Number.isFinite(low)||high-low>BUILDING_LIMITS.maxFoundationDropMeters)continue;
      // Elevated ground at a plaza or ramp can meet a facade well above its
      // base. Infer one roof from the lower perimeter, still above local grade.
      const base=floors[Math.floor((floors.length-1)*.15)];
      const top=Math.max(base+building.heightMeters,high+.35);
      const panels=edges.flatMap(edge=>edge.panels);
      shells.push({box,top,roof,panels,bytes:1024+64*(floors.length+panels.length)});
    }catch(error){
      if(!(error instanceof RangeError)&&!/(?:Elevation nodata|RASTER_SAMPLE_UNAVAILABLE|HYDRO_CONTEXT_INCOMPLETE)/.test(error.message))throw error;
    }
  }
  return shells;
}

/** Emit only the roof and the original perimeter. Shared cuts carry no walls. */
export function appendLargeBuildingShells(road,terrain,shells){
  if(!shells.length)return road;
  const box=cellBounds(terrain.id),positions=[],normals=[],colors=[],uvs=[],paint=[],indices=[];
  const project=(point,height)=>ecefToThreeLocal(geodeticToEcef(geographicPoint(point,height)),terrain.anchor);
  const emit=(points,heights,color,up)=>{
    const vertices=points.map((point,i)=>project(point,heights[i]));
    const normal=cross(sub(vertices[1],vertices[0]),sub(vertices[2],vertices[0])),size=length(normal);
    if(size<1e-6)return;
    const reverse=up&&normal[1]<0;
    for(const i of reverse?[0,2,1]:[0,1,2]){
      indices.push(positions.length/3);
      positions.push(...vertices[i]);normals.push(...normal.map(n=>(reverse?-n:n)/size));colors.push(...color);
      const [u,v]=points[i];
      uvs.push(Math.max(0,Math.min(1,(wrap(u,box[0])-box[0])/(box[2]-box[0]))),Math.max(0,Math.min(1,(v-box[1])/(box[3]-box[1]))));
      paint.push(0,0,ROAD_MATERIAL_MODE.curb);
    }
  };
  for(const shell of shells){
    const shift=Math.round(box[0]-shell.box[0]);
    const localBox=[box[0]-shift,box[1],box[2]-shift,box[3]];
    if(!intersects(localBox,shell.box))continue;
    let roof;
    try{roof=polygonClipping.intersection(shell.roof,[rectangle(localBox)]);}
    catch{continue;}
    for(const polygon of roof){
      const paths=polygon.map(ring=>ring.slice(0,-1)),holes=[];
      let offset=paths[0].length;
      for(const path of paths.slice(1)){holes.push(offset);offset+=path.length;}
      const vertices=paths.flat(),faces=earcut(vertices.flat(),holes);
      for(let i=0;i<faces.length;i+=3)emit(faces.slice(i,i+3).map(index=>vertices[index]),Array(3).fill(shell.top),ROOF,true);
    }
    for(const {a,b,low:[loA,loB]} of shell.panels){
      if(a[0]===localBox[2]&&b[0]===localBox[2]||a[1]===localBox[3]&&b[1]===localBox[3])continue;
      const interval=lineInterval(a,b,localBox);if(!interval)continue;
      const [from,to]=interval,p=at(a,b,from),q=at(a,b,to),u=shell.top;
      const bottom=Math.min(u,mix(loA,loB,from)),end=Math.min(u,mix(loA,loB,to));
      emit([p,p,q],[bottom,u,end],WALL,false);
      emit([q,p,q],[end,u,u],WALL,false);
    }
  }
  const start=road.positions.length/3;
  if(!indices.length||start+positions.length/3>ROAD_SURFACE_LIMITS.maxVertices||
    road.indices.length+indices.length>ROAD_SURFACE_LIMITS.maxTriangles*3||
    road.walkableIndices.length+indices.length>MAX_COLLIDER_INDICES||
    roadSurfaceBytes(road)+positions.length/3*48+indices.length*4>ROAD_SURFACE_LIMITS.maxBytes)return road;
  function extend(base,extra){const result=new base.constructor(base.length+extra.length);result.set(base);result.set(extra,base.length);return result;}
  const extra=indices.map(index=>index+start);
  const packet={...road,positions:extend(road.positions,positions),normals:extend(road.normals,normals),
    colors:extend(road.colors,colors),uvs:extend(road.uvs,uvs),paintCoordinates:extend(road.paintCoordinates,paint),
    indices:extend(road.indices,extra),walkableIndices:extend(road.walkableIndices,extra),
    triangleCount:road.triangleCount+extra.length/3,buildingShellTriangles:extra.length/3};
  validateRoadSurface(packet,terrain);
  return packet;
}
