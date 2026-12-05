import earcut from 'earcut';
import polygonClipping from 'polygon-clipping';
import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { meters } from '../../src/geo/units.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { ROAD_MATERIAL_MODE } from '../../src/generation/roads/surface-style.ts';
import { ROAD_SURFACE_LIMITS, validateRoadSurface } from '../../src/generation/roads/surface.ts';
import { cross, length, sub } from '../../src/physics/geometry.ts';
import { regionalMercator } from './contract.mjs';
import survey from './catalog/orleans-place-arc.json';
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
const parcel=[1.9038,47.90628,1.9071,47.9097];
const [west,south,east,north]=parcel,cornerMin=point([west,north]),cornerMax=point([east,south]);
const horizontal=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const clamp=t=>Math.max(0,Math.min(1,t));
const interpolate=(a,b,t)=>a+(b-a)*t;
const mix=(a,b,t)=>[interpolate(a[0],b[0],t),interpolate(a[1],b[1],t)];
const offset=(p,n,d)=>[p[0]+n[0]*d,p[1]+n[1]*d];

export const PLACE_ARC_REVISION=survey.revision;
export const PLACE_ARC_HALL_FLOOR=survey.stationFloor;
const mallId=String(survey.sources.mall);

export function placeArcBuildingFootprints(footprints,source,datum){
  return footprints.flatMap(footprint=>{
    if(footprint.featureId===mallId)return [];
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

const deckAxis=survey.deckAxis.map(([lon,lat,height])=>({at:point([lon,lat]),height}));
const deckLine=line(deckAxis[0].at,deckAxis[2].at);
const deckKnot=deckLine.along(deckAxis[1].at);
const deckAt=p=>{
  const d=deckLine.along(p);
  return d<=deckKnot ? interpolate(deckAxis[0].height,deckAxis[1].height,clamp(d/deckKnot)) :
    interpolate(deckAxis[1].height,deckAxis[2].height,clamp((d-deckKnot)/(deckLine.distance-deckKnot)));
};
const deckEnd=point(survey.rueStairs[1]),deckStart=point(survey.rueStairs[0]);
const entrance=point(survey.galleryEntrance);

function compileSite(){
  const mesh=faces();
  const floor=survey.galleryFloor;
  const mall=polygons(survey.mall),gallery=polygons(survey.gallery),deck=polygons(survey.deck);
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
    mesh.plane(outline,p=>deckAt(p)-.48,parapet,true,false);
    walls(mesh,outline,p=>deckAt(p)-.48,deckAt,parapet);
    const exits=[{at:deckEnd,reach:2.55},{at:entrance,reach:5.7}];
    walls(mesh,outline,deckAt,p=>deckAt(p)+1.04,parapet,exits,true);
    walls(mesh,outline,deckAt,p=>deckAt(p)+1.04,parapet,exits);
  }
  // The concrete portal leaves a full-width opening from the deck to the gallery.
  const approachNormal=line(deckAxis[1].at,entrance).normal;
  const left=offset(entrance,approachNormal,-4.65),right=offset(entrance,approachNormal,4.65);
  mesh.panel(left,right,floor+2.9,floor+3.65,reveal);
  mesh.panel(right,left,floor+2.9,floor+3.65,reveal);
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
export function preparePlaceArc(terrain,source,datum){
  if(datum===undefined)return null;
  const bounds=cellBounds(terrain.id);
  const [x,z,e,s]=bounds;
  const positions=[],normals=[],colors=[],uvs=[],paint=[],indices=[],walkable=[],contacts=[];
  const ground=source.heightAt(position(deckStart))-datum+.025;
  const ramp=faces();
  stairs(ramp,deckStart,deckEnd,2.38,Math.min(deckAt(deckEnd)-.08,ground),deckAt(deckEnd),stone);
  for(const {vertices,material,collision,terrain:cuts,up,bounds:extent} of [...(site??=compileSite()),...ramp.rows]){
    if(!intersects(bounds,extent))continue;
    const polygon=clip(clip(clip(clip(vertices,0,x,1),0,e,-1),1,z,1),1,s,-1);
    const projected=polygon.map(vertex=>{
      const sample=position(vertex);
      return ecefToThreeLocal(geodeticToEcef(geodeticRadians(sample.longitudeRad,sample.latitudeRad,
        meters(vertex[2]+datum))),terrain.anchor).map(Math.fround);
    });
    for(let i=1;i+1<projected.length;i++){
      const a=projected[0],b=projected[i],c=projected[i+1];
      const normal=cross(sub(b,a),sub(c,a)),size=length(normal);
      if(size<1e-5)continue;
      const flip=up!==undefined&&(normal[1]>0)!==up;
      const points=flip?[a,c,b]:[a,b,c];
      if(cuts)contacts.push({points});
      if(!material)continue;
      const order=flip?[0,i+1,i]:[0,i,i+1];
      const first=positions.length/3,scale=(flip?-1:1)/size;
      for(const [j,point] of points.entries()){
        const [px,pz]=polygon[order[j]];
        positions.push(...point); normals.push(...normal.map(n=>n*scale)); colors.push(...material.color);
        uvs.push(clamp((px-x)/(e-x)),clamp((pz-z)/(s-z))); paint.push(px,pz,material.mode);
        indices.push(first+j);
        if(collision)walkable.push(first+j);
      }
    }
  }
  if(!indices.length&&!contacts.length)return null;
  return {contacts, appendTo(road){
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
