import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import { unprojectMercator } from '../../geo/mercator.js';
import { geodeticRadians } from '../../geo/geodetic.js';
import { geodeticToEcef } from '../../geo/ecef.js';
import { ecefToThreeLocal,enuToThree } from '../../geo/three-frame.js';
import { rotate,vector } from '../../geo/linear.js';
import { meters } from '../../geo/units.js';
import { box,value,pointKey } from '../roads/exact.js';
import { area2,bounds,overlaps,rectangle,intersect,partition } from './geometry.js';
import type { Polygon } from './geometry.js';
import { pointInRing } from '../environment/kernel.js';
import { metricFactors } from '../hydro/conditioned-elevation.js';
import { hydroLevel,hydroGridPoint } from './hydro.js';
import { WATER_BANK_REACH_METERS,WATER_LIMITS as L,WATER_VERSION } from './model.js';
import type { HydroRegion,WaterAxisSegment,WaterBankSegment,WaterRead } from './model.js';

export interface WaterPacket {
  readonly schema:typeof WATER_VERSION; readonly cellKey:string;readonly terrainSourceId:string;
  readonly positions:Float32Array;readonly normals:Float32Array;readonly uvs:Float32Array;readonly indices:Uint16Array;
  /** Visual influence within eight metres of a mapped bank. */
  readonly shoreInfluence:Uint8Array;
  /** Signed double-angle direction and strength of the nearby mapped axis, for ripples only. */
  readonly flowAxis:Int8Array;
  /** Signed downstream direction where an oriented trace is available. */
  readonly flowCurrent?:Int8Array;
  /** Visual shallowness and stillness weights, independent of elevation. */
  readonly opticalFlow?:Uint8Array;
  readonly triangleCount:number;readonly areaSquareMeters:number;readonly regionKey:string;
  readonly enclosedLevels:number;readonly deferredWaterways:number;
  readonly minLevelMeters:number|null;readonly maxLevelMeters:number|null;
  readonly sourceTiles:readonly string[];readonly readSet:readonly WaterRead[];
  readonly verticalReference:TerrainCellPacket['verticalReference'];
  readonly heightAuthority:'estimated-not-hydraulically-qualified';readonly renderLiftMeters:0|0.03; readonly hydroRevision?:string;
  readonly terrainModified:boolean;readonly collidersAdded:0;readonly swimming:false;
}
export function waterPacketBytes(p:WaterPacket):number {
  return p.positions.byteLength+p.normals.byteLength+p.uvs.byteLength+p.indices.byteLength+p.shoreInfluence.byteLength+p.flowAxis.byteLength+
    (p.flowCurrent?.byteLength??0)+(p.opticalFlow?.byteLength??0)+
    p.readSet.length*256+p.sourceTiles.length*256+2048;
}

const MAX_SHORE_QUERY_TESTS=256;
const MAX_VISUAL_AXES=256;
type BankSegment=WaterBankSegment;
type BankIndex={west:number;north:number;east:number;south:number}&
  ({segments:BankSegment[]}|{children:readonly [BankIndex,BankIndex]});
type BankSamples={index:BankIndex|null;values:Map<string,number>};

function indexBanks(segments:BankSegment[]):BankIndex {
  let west=Infinity,north=Infinity,east=-Infinity,south=-Infinity;
  for (const [u0,v0,u1,v1] of segments) {
    west=Math.min(west,u0,u1);
    north=Math.min(north,v0,v1);
    east=Math.max(east,u0,u1);
    south=Math.max(south,v0,v1);
  }
  const bounds={west,north,east,south};
  if (segments.length<=8) return {...bounds,segments};
  const axis=east-west>=south-north?0:1;
  segments.sort((a,b)=>a[axis]!+a[axis+2]!-b[axis]!-b[axis+2]!);
  const middle=Math.floor(segments.length/2);
  return {...bounds,children:[indexBanks(segments.slice(0,middle)),indexBanks(segments.slice(middle))]};
}

function shoreIndex(rings:readonly Polygon[]):BankIndex|null {
  if (rings.reduce((count,ring)=>count+ring.length,0)>L.maxSourcePoints) return null;
  const segments:BankSegment[]=[];
  for (const ring of rings) for (let i=0;i<ring.length;i++) {
    const a=ring[i]!,b=ring[(i+1)%ring.length]!;
    segments.push([value(a.u),value(a.v),value(b.u),value(b.v)]);
  }
  return segments.length?indexBanks(segments):null;
}

function bankInfluence(index:BankIndex,u:number,v:number):number {
  const [east,south]=metricFactors(v);
  let nearestSquared=WATER_BANK_REACH_METERS**2,tests=0;
  const visit=(node:BankIndex):void=>{
    if (nearestSquared===0||++tests>MAX_SHORE_QUERY_TESTS) return;
    const dx=Math.max(node.west-u,u-node.east,0)*east;
    const dy=Math.max(node.north-v,v-node.south,0)*south;
    if (dx*dx+dy*dy>=nearestSquared) return;
    if ('children' in node) {
      for (const child of node.children) visit(child);
      return;
    }
    for (const [u0,v0,u1,v1] of node.segments) {
      if (++tests>MAX_SHORE_QUERY_TESTS) return;
      const x=(u-u0)*east,y=(v-v0)*south;
      const du=(u1-u0)*east,dv=(v1-v0)*south;
      const t=Math.max(0,Math.min(1,(x*du+y*dv)/(du*du+dv*dv||1)));
      nearestSquared=Math.min(nearestSquared,(x-t*du)**2+(y-t*dv)**2);
      if (nearestSquared===0) return;
    }
  };
  visit(index);
  if (tests>MAX_SHORE_QUERY_TESTS) return 0;
  return Math.round(255*(1-Math.sqrt(nearestSquared)/WATER_BANK_REACH_METERS));
}

type WaterFlow=readonly [axisX:number,axisY:number,currentX:number,currentY:number,shallowness:number,stillness:number];
const OPEN_WATER:WaterFlow=[0,0,0,0,0,0];
const STILL_WATER:WaterFlow=[0,0,0,0,0,255];

function rippleAxes(axes:readonly WaterAxisSegment[],u:number,v:number):WaterFlow {
  let xx=0, xy=0, total=0, strength=0;
  let eastward=0,southward=0,directedTotal=0,directedStrength=0;
  let opticalTotal=0,shallow=0,slow=0;
  const [east,south]=metricFactors(v);
  for(const [a,b,c,d,reach,power,directed,optics] of axes){
    const x=(u-a)*east, y=(v-b)*south, dx=(c-a)*east, dy=(d-b)*south;
    const length=dx*dx+dy*dy;
    if(length<.0001)continue;
    const t=Math.max(0,Math.min(1,(x*dx+y*dy)/length));
    const distance=Math.hypot(x-dx*t,y-dy*t);
    if(distance>=reach)continue;
    const edge=Math.min(1,(1-distance/reach)*2.5);
    const falloff=edge*edge*(3-2*edge);
    const influence=power*falloff;
    const proximity=falloff/(4+distance*distance);
    const weight=power*proximity;
    // At a junction the closest mapped reach controls the appearance.
    // Fade back to the neutral profile near the edge of a trace's reach.
    opticalTotal+=proximity;
    if(optics==='stream')shallow+=proximity*falloff;
    if(optics==='canal')slow+=proximity*falloff;
    // Double the angle so reversed source lines do not flip the field at joins.
    xx+=(dx*dx-dy*dy)/length*weight;
    xy+=2*dx*dy/length*weight;
    total+=weight;
    strength=Math.max(strength,influence);
    if(directed){
      const factor=weight/Math.sqrt(length);
      eastward+=dx*factor;
      southward+=dy*factor;
      directedTotal+=weight;
      directedStrength=Math.max(directedStrength,influence);
    }
  }
  if(total<=1e-8)return OPEN_WATER;
  const factor=directedTotal>1e-8?127*directedStrength/directedTotal:0;
  return [Math.round(127*strength*xx/total),Math.round(127*strength*xy/total),
    Math.round(eastward*factor),Math.round(southward*factor),
    Math.round(255*shallow/opticalTotal),Math.round(153*slow/opticalTotal)];
}
export function validateWaterReadSet(reads:readonly WaterRead[]):void {
  if(!Array.isArray(reads)||reads.length>128)throw new Error('WATER_READSET_CONTRACT');
  const found=new Map<string,string>();
  for(const r of reads){
    if(!r||!['elevation','vector'].includes(r.layer)||!/^\d{1,2}\/\d{1,8}\/\d{1,8}$/.test(r.tile)||!(/^[a-f0-9]{64}$/.test(r.sha256)))throw new Error('WATER_READSET_CONTRACT');
    const [z=0,x=0,y=0]=r.tile.split('/').map(Number);if(z>24||x>=2**z||y>=2**z)throw new Error('WATER_READSET_CONTRACT');
    const key=`${r.layer}/${r.tile}`,old=found.get(key);if(old&&old!==r.sha256)throw new Error('WATER_SOURCE_REVISION_CONFLICT');found.set(key,r.sha256);
  }
}
export function assertWaterReadSets(reads:readonly WaterRead[],sets:readonly (readonly WaterRead[])[]):void {
  validateWaterReadSet(reads);const found=new Map(reads.map(r=>[`${r.layer}/${r.tile}`,r.sha256]));
  for(const set of sets){validateWaterReadSet(set);for(const r of set){const digest=found.get(`${r.layer}/${r.tile}`);if(digest&&digest!==r.sha256)throw new Error('WATER_SOURCE_REVISION_CONFLICT');}}
}
/** Union inside exact global hydro triangles. Areas precede line ribbons;
 * holes and source-core ownership survive triangulation and WorldCell clipping.
 * No duplicated coplanar surfaces, late terrain edits or water-floor collider. */
export function buildWaterSurface(r:HydroRegion,t:TerrainCellPacket,readSet:readonly WaterRead[]=[],options:{
  readonly hydroRevision?:string;
  /** Report the provenance of each emitted triangle, after clipping and union. */
  readonly onTriangle?:(isOpenWater:boolean)=>void;
  readonly onFace?:(points:readonly [Polygon[number],Polygon[number],Polygon[number]],ids:readonly [number,number,number])=>void;
}={}):WaterPacket {
  const conditioned=options.hydroRevision!==undefined, lift=conditioned?0:.03;
  const n=r?.gridDivisions??L.gridDivisions;
  if(n!==16&&n!==64)throw new Error('WATER_REGION_CONTRACT');
  if(conditioned&&!/^[a-f0-9]{64}$/.test(options.hydroRevision!))throw new Error('HYDRO_REVISION_CONTRACT');
  if(!r||r.heightAuthority!=='estimated-not-hydraulically-qualified'||r.verticalReference!==t.verticalReference||
    !(r.levels instanceof Float64Array)||r.levels.length!==(n+1)**2||r.levels.some(v=>!Number.isFinite(v)||Math.abs(v)>100000)||
    r.geometry.z!==r.z||r.geometry.x!==r.x||r.geometry.y!==r.y||r.geometry.primitives.length>L.maxSourceTriangles)throw new Error('WATER_REGION_CONTRACT');
  if(t.id.level<r.z||t.id.level>21||t.id.level<15)throw new Error('WATER_CELL_LEVEL');
  const cellBox=box(t.id.level,t.id.x,t.id.y),cell=rectangle(cellBox),period=2**r.z*n;
  if(!overlaps(cellBox,r.geometry.core))throw new Error('WATER_REGION_MISMATCH');
  const primitives=r.geometry.primitives.filter(p=>overlaps(p.bounds,cellBox));
  const positions:number[]=[],normals:number[]=[],uvs:number[]=[],indices:number[]=[],shoreVisuals:number[]=[],flowVisuals:number[]=[],heights:number[]=[];
  const vertices=new Map<string,number>(),banks=new Map<string,BankSamples>();
  const basinRings=new Map(r.geometry.basins.map(basin=>[basin.key,basin.rings]));
  const west=value(cellBox.west),north=value(cellBox.north),east=value(cellBox.east),south=value(cellBox.south);
  const [mx,my]=metricFactors(Math.abs(north-.5)>Math.abs(south-.5)?north:south);
  const close=([u,v,x,y]:BankSegment|WaterAxisSegment,reach:number)=>Math.max(u,x)>=west-reach/mx && Math.min(u,x)<=east+reach/mx &&
    Math.max(v,y)>=north-reach/my && Math.min(v,y)<=south+reach/my;
  const shore=r.geometry.visualBanks?.filter(bank=>close(bank,WATER_BANK_REACH_METERS))??[];
  const openBanks=shore.length?indexBanks(shore):null;
  const axes=r.geometry.visualAxes?.filter(axis=>close(axis,axis[4]))??[];
  if(axes.length>MAX_VISUAL_AXES){
    const distance=([u,v,x,y]:WaterAxisSegment)=>Math.hypot((u+x-west-east)*mx,(v+y-north-south)*my);
    axes.sort((a,b)=>Number(!!b[6])-Number(!!a[6])||distance(a)-distance(b)).length=MAX_VISUAL_AXES;
  }
  const currentVisuals:number[]|null=axes.some(axis=>axis[6])?[]:null;
  const opticalVisuals:number[]|null=r.basinLevels.size||axes.some(axis=>axis[7])?[]:null;
  const flowCache=new Map<string,WaterFlow>();
  let operations=0,area=0,minLevel=Infinity,maxLevel=-Infinity;
  const uOffset=Math.floor(t.id.x*2**(20-t.id.level)/256)*256,vOffset=Math.floor(t.id.y*2**(20-t.id.level)/256)*256;
  const vertex=(p:Polygon[number],basinKey:string|null):number=>{
    const u=value(p.u),v=value(p.v);let h=basinKey?r.basinLevels.get(basinKey):undefined;
    // A waterway entering an enclosed footprint uses its shared boundary level.
    if(h===undefined)for(const b of r.geometry.basins)if(pointInRing(p,b.rings[0]!)!=='outside'&&b.rings.slice(1).every(ring=>pointInRing(p,ring)==='outside')){
      h=r.basinLevels.get(b.key);
      if(h!==undefined)basinKey=b.key;
      break;
    }
    h??=hydroLevel(r,u,v);if(!Number.isFinite(h))throw new Error('WATER_HEIGHT_UNRESOLVED');
    // Use source banks, including islands. Cell cuts and estimated ribbon
    // outlines do not contribute to the bank shading.
    const point=pointKey(p);
    let shore=0;
    const still=basinKey!==null&&r.basinLevels.has(basinKey);
    if (still || openBanks) {
      const bankKey=basinKey??'';
      let bank=banks.get(bankKey);
      if (!bank) {
        bank={index:still?shoreIndex(basinRings.get(bankKey)??[]):openBanks,values:new Map()};
        banks.set(bankKey,bank);
      }
      if (bank.index) {
        const cached=bank.values.get(point);
        shore=cached??bankInfluence(bank.index,u,v);
        if (cached===undefined) bank.values.set(point,shore);
      }
    }
    let flow=still?STILL_WATER:OPEN_WATER;
    if(!still&&axes.length){
      flow=flowCache.get(point)??rippleAxes(axes,u,v);
      flowCache.set(point,flow);
    }
    const k=`${point}/${h}/${shore}/${flow[0]}/${flow[1]}/${flow[2]}/${flow[3]}/${flow[4]}/${flow[5]}`;
    const old=vertices.get(k);if(old!==undefined)return old;
    if(vertices.size>=L.maxVertices)throw new Error('WATER_VERTEX_BUDGET');
    const geo=unprojectMercator({u,v}),local=ecefToThreeLocal(geodeticToEcef(geodeticRadians(geo.longitudeRad,geo.latitudeRad,meters(h+lift))),t.anchor);
    const cl=Math.cos(geo.longitudeRad),sl=Math.sin(geo.longitudeRad),cp=Math.cos(geo.latitudeRad),sp=Math.sin(geo.latitudeRad);
    const normal=enuToThree(rotate(t.anchor.ecefToEnu,vector(cp*cl,cp*sl,sp)));
    const index=vertices.size;vertices.set(k,index);positions.push(...local.map(Math.fround));normals.push(...normal);
    shoreVisuals.push(shore);flowVisuals.push(flow[0],flow[1]);currentVisuals?.push(flow[2],flow[3]);heights.push(h);
    opticalVisuals?.push(flow[4],flow[5]);
    uvs.push(u*2**20-uOffset,v*2**20-vOffset);return index;
  };
  const emit=(p:Polygon,basinKey:string|null):void=>{
    for(let i=1;i+1<p.length;i++){
      if(area2([p[0]!,p[i]!,p[i+1]!]).n===0n)continue;
      if(indices.length>=L.maxTriangles*3)throw new Error('WATER_TRIANGLE_BUDGET');
      const a=vertex(p[0]!,basinKey),b=vertex(p[i+1]!,basinKey),c=vertex(p[i]!,basinKey);
      const ab=[0,1,2].map(j=>positions[b*3+j]!-positions[a*3+j]!),ac=[0,1,2].map(j=>positions[c*3+j]!-positions[a*3+j]!);
      // Source clipping can create a sliver that collapses in Float32.
      // Keep it out of both rendering and the ground/water certificate.
      if(Math.abs(ab[0]!*ac[2]!-ab[2]!*ac[0]!)<1e-12)continue;
      indices.push(a,b,c);
      minLevel=Math.min(minLevel,heights[a]!,heights[b]!,heights[c]!);
      maxLevel=Math.max(maxLevel,heights[a]!,heights[b]!,heights[c]!);
      options.onTriangle?.(basinKey===null);
      options.onFace?.([p[0]!,p[i]!,p[i+1]!],[a,c,b]);
      area+=Math.hypot(ab[1]!*ac[2]!-ab[2]!*ac[1]!,ab[2]!*ac[0]!-ab[0]!*ac[2]!,ab[0]!*ac[1]!-ab[1]!*ac[0]!)/2;
    }
  };
  const startX=Math.max(0,Math.floor(value(cellBox.west)*period-r.x*n)),endX=Math.min(n,Math.ceil(value(cellBox.east)*period-r.x*n));
  const startY=Math.max(0,Math.floor(value(cellBox.north)*period-r.y*n)),endY=Math.min(n,Math.ceil(value(cellBox.south)*period-r.y*n));
  for(let y=startY;y<endY;y++)for(let x=startX;x<endX;x++){
    const a=hydroGridPoint(r,x,y),b=hydroGridPoint(r,x+1,y),c=hydroGridPoint(r,x,y+1),d=hydroGridPoint(r,x+1,y+1);
    for(const triangle of [[a,b,c],[b,d,c]]){
      const clipped=intersect(triangle,cell);if(!clipped.length)continue;const bb=bounds(clipped);
      let uncovered:Polygon[]=[clipped];
      for(const primitive of primitives){
        if(!overlaps(primitive.bounds,bb))continue;
        const clip=intersect(primitive.polygon,clipped);if(!clip.length)continue;
        const next:Polygon[]=[];
        for(const piece of uncovered){
          if(++operations>L.maxOperations)throw new Error('WATER_OPERATION_BUDGET');
          const part=partition(piece,clip);if(part.inside.length)emit(part.inside,primitive.basinKey);next.push(...part.outside);
          if(next.length>L.maxPieces)throw new Error('WATER_COMPLEXITY_BUDGET');
        }
        uncovered=next;if(!uncovered.length)break;
      }
    }
  }
  const packet:WaterPacket={schema:WATER_VERSION,cellKey:`web-mercator/${t.id.level}/${t.id.x}/${t.id.y}`,terrainSourceId:t.sourceId,
    positions:new Float32Array(positions),normals:new Float32Array(normals),uvs:new Float32Array(uvs),indices:new Uint16Array(indices),
    shoreInfluence:new Uint8Array(shoreVisuals),
    flowAxis:new Int8Array(flowVisuals),
    ...(currentVisuals?.some(Boolean)?{flowCurrent:new Int8Array(currentVisuals)}:{}),
    ...(opticalVisuals?.some(Boolean)?{opticalFlow:new Uint8Array(opticalVisuals)}:{}),
    triangleCount:indices.length/3,areaSquareMeters:area,regionKey:r.key,enclosedLevels:r.basinLevels.size,
    deferredWaterways:r.geometry.deferredWaterways,minLevelMeters:minLevel===Infinity?null:minLevel,maxLevelMeters:maxLevel===-Infinity?null:maxLevel,
    sourceTiles:r.sourceTiles,readSet,verticalReference:r.verticalReference,heightAuthority:r.heightAuthority,renderLiftMeters:lift,...(conditioned?{hydroRevision:options.hydroRevision!}:{}),
    terrainModified:conditioned,collidersAdded:0,swimming:false};validateWaterPacket(packet,t);return packet;
}
export function validateWaterPacket(p:WaterPacket,t:TerrainCellPacket):void {
  if(p?.schema!==WATER_VERSION||p.cellKey!==`web-mercator/${t.id.level}/${t.id.x}/${t.id.y}`||p.terrainSourceId!==t.sourceId||
    p.heightAuthority!=='estimated-not-hydraulically-qualified'||p.verticalReference!==t.verticalReference||typeof p.terrainModified!=='boolean'||p.collidersAdded!==0||p.swimming!==false||
    (p.terrainModified?(p.renderLiftMeters!==0||!p.hydroRevision||!(/^[a-f0-9]{64}$/.test(p.hydroRevision))||!p.terrainSourceId.endsWith(p.hydroRevision)):(p.renderLiftMeters!==.03||p.hydroRevision!==undefined))||
    !(p.positions instanceof Float32Array)||!(p.normals instanceof Float32Array)||!(p.uvs instanceof Float32Array)||!(p.indices instanceof Uint16Array)||
    !(p.shoreInfluence instanceof Uint8Array)||p.shoreInfluence.length!==p.positions.length/3||
    !(p.flowAxis instanceof Int8Array)||p.flowAxis.length!==p.positions.length/3*2||
    (p.flowCurrent!==undefined&&(!(p.flowCurrent instanceof Int8Array)||p.flowCurrent.length!==p.flowAxis.length))||
    (p.opticalFlow!==undefined&&(!(p.opticalFlow instanceof Uint8Array)||p.opticalFlow.length!==p.flowAxis.length))||
    p.positions.length%3||p.normals.length!==p.positions.length||p.uvs.length!==p.positions.length/3*2||p.positions.length/3>L.maxVertices||
    p.indices.length%3||p.triangleCount!==p.indices.length/3||p.triangleCount>L.maxTriangles||p.indices.some(i=>i>=p.positions.length/3)||
    ![p.positions,p.normals,p.uvs].every(b=>b.every(Number.isFinite))||!Number.isFinite(p.areaSquareMeters)||p.areaSquareMeters<0||
    (p.triangleCount===0&&(p.minLevelMeters!==null||p.maxLevelMeters!==null))||
    typeof p.regionKey!=='string'||p.regionKey.length>512||p.sourceTiles.length>16||p.sourceTiles.some(s=>typeof s!=='string'||s.length>128)||
    !Number.isInteger(p.enclosedLevels)||p.enclosedLevels<0||!Number.isInteger(p.deferredWaterways)||p.deferredWaterways<0||
    (p.triangleCount>0&&(!Number.isFinite(p.minLevelMeters)||!Number.isFinite(p.maxLevelMeters)||p.minLevelMeters!>p.maxLevelMeters!))||waterPacketBytes(p)>L.packetBytes)throw new Error('WATER_PACKET_CONTRACT');
  validateWaterReadSet(p.readSet);
}
