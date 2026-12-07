import { LANDMARKS, siteLocal } from '../../src/generation/landmarks/catalog.ts';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { decodeRoadLayer, MAX_MVT_BYTES } from '../roads/mvt-roads.mjs';
import { canonicalizeEnvironmentTile } from '../../src/generation/environment/kernel.ts';
import { ENV_LAYERS, ENV_LIMITS as L } from '../../src/generation/environment/model.ts';
import { normalizeMapboxEnvironment, normalizeMapboxSurface } from '../../src/providers/vectors/mapbox-environment.ts';
import { signedArea } from '../../src/generation/roads/convex.ts';
import { decodeBuildingLayer } from '../buildings/mapbox-buildings.mjs';
import { attachMappedEntrances } from '../../src/generation/buildings/mapped-entrances.ts';
import { withBuildingNeighborhoods } from '../buildings/neighborhood.mjs';
import { inferParkingSurfaces, inferStreetFrontages } from '../../src/generation/environment/street-frontages.ts';
import { inferParkingRows } from '../../src/generation/environment/parking-layout.ts';

const MAX_PEDESTRIAN_AREAS=96, MAX_PEDESTRIAN_POINTS=4096;
const PLAZA_APPROACH_COVERS=new Set(['ASPHALT','CONCRETE','PAVERS','GRAVEL','DIRT']);
const RESTRICTED_PLAZA_ACCESS=new Set(['restricted','private','no','customers','permit']);
function pedestrianSurfaces({z,x,y}){
  const areas=[],scale=2**z;
  let remaining=MAX_PEDESTRIAN_POINTS;
  return {areas,read(feature){
    if(areas.length>=MAX_PEDESTRIAN_AREAS||remaining<3)return;
    const {class:kind,type,structure,layer,surface,access,foot}=feature.properties;
    const plaza=kind==='pedestrian'&&type==='pedestrian';
    const sidewalk=kind==='path'&&type==='sidewalk', footway=kind==='path'&&type==='footway';
    if((!plaza&&!sidewalk&&!footway)||structure!=='none'||(layer!==undefined&&layer!==0&&layer!=='0'))return;
    const material=normalizeMapboxSurface(surface);
    const tagged=surface==='paved'||material!=='UNKNOWN';
    if(!tagged&&(surface||footway))return;
    try{
      const {paths,points}=environmentPaths(feature,remaining);
      remaining-=points;
      const polygons=[];
      for(const path of paths){
        const area=signedArea(path);
        if(area>0)polygons.push([path]);
        else if(area<0)polygons.at(-1)?.push(path);
      }
      const cover=material!=='UNKNOWN' ? material : plaza ? 'PAVERS' : 'CONCRETE';
      const pedestrianPlaza=plaza&&PLAZA_APPROACH_COVERS.has(cover)&&
        !RESTRICTED_PLAZA_ACCESS.has(access)&&!RESTRICTED_PLAZA_ACCESS.has(foot);
      const {extent}=feature;
      for(const [outer,...holes] of polygons){
        let west=Infinity,north=Infinity,east=-Infinity,south=-Infinity;
        for(const [u,v] of outer){
          west=Math.min(west,u);north=Math.min(north,v);east=Math.max(east,u);south=Math.max(south,v);
        }
        if(west>=extent||east<=0||north>=extent||south<=0)continue;
        const rings=[outer,...holes].map(ring=>ring.map(([u,v])=>[(x+u/extent)/scale,(y+v/extent)/scale]));
        const bounds=[(x+west/extent)/scale,(y+north/extent)/scale,(x+east/extent)/scale,(y+south/extent)/scale];
        areas.push({cover,rings,bounds,pavementAuthority:tagged ? 'surface-tag' : 'mapped-footprint',
          ...(pedestrianPlaza ? {pedestrianPlaza:true} : {})});
        if(areas.length===MAX_PEDESTRIAN_AREAS)break;
      }
    }catch(error){
      if(error.message==='ENV_POINT_BUDGET')remaining=0;
      // The land cover is optional. The road graph still uses its linework.
    }
  }};
}

// Buffered point labels can represent a neighbouring cell. Use global coordinates for identity.
function mappedSigns(tile, id) {
  const features = [];
  for (const name of ['transit_stop_label','poi_label']) {
    const layer=tile.layers[name];
    if (!layer || layer.length>4096 || !(layer.extent>0 && layer.extent<=65536)) continue;
    const scale=2**id.z, span=layer.extent;
    for (let i=0;i<layer.length && features.length<256;i++) {
      try {
        const f=layer.feature(i), p=f.properties;
        if (f.type!==1) continue;
        const kind=name==='transit_stop_label' && p.mode==='bus' ? 'bus_stop' :
          name==='poi_label' && (p.maki==='monument' || ['Memorial','Monument'].includes(p.type)) ? 'memorial' : null;
        if (!kind) continue;
        const reader=f._pbf;
        reader.pos=f._geometry;
        const end=reader.readVarint()+reader.pos;
        if (end>reader.length || reader.readVarint()!==9) continue;
        const x=reader.readSVarint(), y=reader.readSVarint();
        if (reader.pos!==end || x < -span || y < -span || x>2*span || y>2*span) continue;
        const u=(id.x+x/span)/scale,v=(id.y+y/span)/scale;
        const label=typeof p.name==='string'?p.name.trim().slice(0,96):'';
        if(kind==='memorial' && LANDMARKS.some(site=>{
          if(Math.abs(site.u-u)>.000012 || Math.abs(site.v-v)>.000012)return false;
          const [east,south]=siteLocal(site,u,v);
          return Math.abs(east)<site.width*.55 && Math.abs(south)<site.depth*.55 &&
            (p.wikidata===site.id || /eiffel|colosse|colosseo|colisée|pyramid|piramid|هرم/i.test(label));
        }))continue;
        const direction=String(p.direction??'').slice(0,24);
        // Multiple routes can label one physical stop. Opposite platforms keep their own poles.
        const duplicate=features.find(item=>item.kind===kind && item.direction===direction &&
          !(item.label && label && item.label!==label) && Math.hypot((item.coordinates[0][0]-u)*scale*span,
            (item.coordinates[0][1]-v)*scale*span)<12);
        if (duplicate) { if (!duplicate.label) duplicate.label=label; continue; }
        features.push({kind,label,direction,id:[kind,id.z,(id.x*span+x+scale*span)%(scale*span),id.y*span+y,direction].join('/'),coordinates:[[u,v]]});
      } catch { /* Ignore one malformed optional point. */ }
    }
  }
  return features;
}

const MAPPED_ENTRANCE_TYPES=new Set(['main','yes','home','garage']);
const PRIVATE_ACCESS=new Set(['private','no','restricted']);
function decodeStreetStructure(tile,id,entrances){
  const layer=tile.layers.structure;
  const signs=mappedSigns(tile,id);
  const result={crossings:[],dressingFeatures:signs,structureBytes:signs.length*768};
  if(!layer||![1,2].includes(layer.version)||!Number.isInteger(layer.extent)||layer.extent<1||
    layer.extent>L.maxTileExtent||layer.length>4096)return result;
  const extent=layer.extent,n=2**id.z;
  const coordinate=([x,y])=>[(id.x+x/extent)/n,(id.y+y/extent)/n];
  let used=0;
  for(let index=0;index<layer.length&&used<8192;index++){
    try{
      const feature=layer.feature(index),props=feature.properties;
      const boundary=props.class==='fence' || props.type==='fence';
      const kind=boundary?(props.material==='wood' || props.fence_type==='wood'?'wood_fence':'fence'):props.class;
      if(kind==='entrance'&&feature.type===1){
        if(entrances.size>=1024||!MAPPED_ENTRANCE_TYPES.has(props.type)||props.access==='no'||
          props.type!=='garage'&&(PRIVATE_ACCESS.has(props.access)||PRIVATE_ACCESS.has(props.foot))||
          [props.layer,props.level].some(value=>value!==undefined&&value!==0&&value!=='0')||
          !Number.isSafeInteger(feature.id)||feature.id<=0||entrances.has(String(feature.id)))continue;
        const reader=feature._pbf;
        reader.pos=feature._geometry;
        const end=reader.readVarint()+reader.pos;
        if(end>reader.length||reader.readVarint()!==9)continue;
        const x=reader.readSVarint(),y=reader.readSVarint();
        if(reader.pos===end&&x>=-extent&&x<=2*extent&&y>=-extent&&y<=2*extent)
          entrances.set(String(feature.id),{id:String(feature.id),kind:props.type,position:coordinate([x,y])});
        continue;
      }
      if(!((feature.type===1&&kind==='crosswalk')||(feature.type===2&&(kind==='hedge'||boundary))))continue;
      if(kind==='hedge'||boundary){
        const path=environmentPaths(feature,8192-used);
        used+=path.points;
        for(const points of path.paths){
          result.dressingFeatures.push({kind,id:`mapbox/${kind}/${id.z}/${id.x}/${id.y}/${index}/${result.dressingFeatures.length}`,
            coordinates:points.map(coordinate)});
        }
        continue;
      }
      const p=feature._pbf;
      p.pos=feature._geometry;
      const end=p.readVarint()+p.pos,cmd=p.readVarint(),count=Math.floor(cmd/8);
      if(end>p.length||cmd%8!==1||count<1||count>64||used+count>8192)continue;
      let x=0,y=0;
      const points=[];
      for(let i=0;i<count;i++){
        x+=p.readSVarint();y+=p.readSVarint();
        if(x>=0&&x<extent&&y>=0&&y<extent){
          const [u,v]=coordinate([x,y]);points.push({u,v});
        }
      }
      used+=count;
      if(p.pos===end)result.crossings.push(...points);
    }catch{/* Skip a corrupt optional structure without rejecting the road. */}
  }
  result.structureBytes+=used*128+result.dressingFeatures.length*256+256;
  return result;
}

/** Bounded command decoder. ClosePath is consumed, not materialized as an extra
 * point. No unbounded loadGeometry(), global prototype patch or raw-byte cache. */
export function environmentPaths(feature,remaining){
  const p=feature._pbf;if(!p||!Number.isInteger(feature._geometry)||feature._geometry<0)throw new Error('ENV_MVT_GEOMETRY');
  p.pos=feature._geometry;const end=p.readVarint()+p.pos;
  if(!Number.isSafeInteger(end)||end>p.length)throw new Error('ENV_MVT_TRUNCATED');
  let path=null,x=0,y=0,points=0,closed=true;const paths=[],polygon=feature.type===3;
  while(p.pos<end){
    const cmd=p.readVarint(),id=cmd%8,count=Math.floor(cmd/8);
    if(!Number.isSafeInteger(cmd)||cmd<0||cmd>0xffffffff||count<1)throw new Error('ENV_MVT_COMMAND');
    if(id===7){
      if(!polygon||count!==1||closed||!path||path.length<3)throw new Error('ENV_MVT_CLOSE');
      closed=true;continue;
    }
    if(![1,2].includes(id)||(id===1&&count!==1)||(id===2&&(!path||closed)))throw new Error('ENV_MVT_COMMAND');
    if(id===1){
      if(path&&((polygon&&!closed)||path.length<(polygon?3:2)))throw new Error('ENV_MVT_PATH');
      if(paths.length>=L.maxPaths)throw new Error('ENV_PATH_BUDGET');
      path=[];paths.push(path);closed=false;
    }
    if(points+count>remaining)throw new Error('ENV_POINT_BUDGET');
    for(let i=0;i<count;i++){
      x+=p.readSVarint();y+=p.readSVarint();points++;
      if(p.pos>end||![x,y].every(Number.isSafeInteger)||[x,y].some(v=>v < -feature.extent||v>2*feature.extent))throw new Error('ENV_MVT_COORDINATE');
      path.push([x,y]);
    }
  }
  if(p.pos!==end||!path||path.length<(polygon?3:2)||(polygon&&!closed))throw new Error('ENV_MVT_PATH');
  return {paths,points};
}
/** ONE protobuf tile and one shared immutable source snapshot for all layers.
 * Environmental corruption is isolated: a valid road tile remains usable. */
export function decodeVectorSnapshot(bytes,id,metadata,includeBuildings=false){
  if(!(bytes instanceof Uint8Array)||bytes.byteLength>MAX_MVT_BYTES)throw new Error('ROAD_RESPONSE_BUDGET');
  const tile=new VectorTile(new Pbf(bytes));
  const pedestrian=includeBuildings&&id.z>=15 ? pedestrianSurfaces(id) : null;
  const road=decodeRoadLayer(tile,id,metadata,includeBuildings,pedestrian?.read);
  let buildings=includeBuildings?decodeBuildingLayer(tile,id,metadata,environmentPaths):null;
  const entrances=new Map();
  const structure=includeBuildings?decodeStreetStructure(tile,id,entrances):null;
  if(entrances.size&&buildings?.buildings.length)try{
    const scale=2**id.z;
    const result=attachMappedEntrances(buildings.buildings,[...entrances.values()],[(id.x+.5)/scale,(id.y+.5)/scale]);
    buildings={...buildings,buildings:result.buildings,buildingBytes:buildings.buildingBytes+result.bytes};
  }catch{ /* Ambiguous optional entrance evidence leaves the original outlines. */ }
  try{
    let points=0,features=0,ignored=0;const layers=[];
    for(const name of ENV_LAYERS){
      const layer=tile.layers[name],decoded=[];
      if(!layer){layers.push({name,extent:4096,features:decoded,state:'absent'});continue;}
      if(![1,2].includes(layer.version)||!Number.isInteger(layer.extent)||layer.extent<1||layer.extent>L.maxTileExtent)throw new Error('ENV_MVT_LAYER');
      features+=layer.length;if(features>L.maxFeatures)throw new Error('ENV_FEATURE_BUDGET');
      for(let i=0;i<layer.length;i++){
        const f=layer.feature(i),expected=name==='waterway'?2:3;
        if(f.type!==expected){ignored++;continue;}
        const geometry=environmentPaths(f,L.maxPoints-points);points+=geometry.points;
        decoded.push({sourceIndex:i,attributes:normalizeMapboxEnvironment(name,f.properties),geometry:expected===3?'polygon':'line',paths:geometry.paths});
      }
      layers.push({name,extent:layer.extent,features:decoded,state:'present'});
    }
    const decodedBytes=road.decodedBytes+points*192+features*1024+1024;
    if(decodedBytes>16*1048576)throw new Error('ENV_SOURCE_CACHE_BUDGET');
    const environment=canonicalizeEnvironmentTile({...metadata,...id,layers});
    let neighborhoodBuildings=buildings;
    let frontageBuildings=buildings?.buildings??[];
    if(buildings)try{
      const buffered=buildings.buildingFragments?.filter(fragment=>!fragment.owned).map(fragment=>fragment.building)??[];
      frontageBuildings=withBuildingNeighborhoods([...buildings.buildings,...buffered],road,layers);
      neighborhoodBuildings={...buildings,buildings:frontageBuildings.slice(0,buildings.buildings.length)};
    }catch{ /* Optional architecture cannot invalidate the shared environment. */ }
    const streetGround=pedestrian?.areas??[];
    let parkingRows=[];
    if(includeBuildings)try{
      streetGround.push(...inferStreetFrontages(frontageBuildings,road),...inferParkingSurfaces(road,layers));
    }catch{ /* The cartographic surfaces still render when inference is unavailable. */ }
    if(includeBuildings)try{
      parkingRows=inferParkingRows(road,layers,neighborhoodBuildings?.buildings??[]);
    }catch{ /* Optional paint leaves valid surfaces intact. */ }
    const streetGroundBytes=streetGround.reduce((sum,area)=>sum+128+area.rings.reduce((bytes,ring)=>bytes+ring.length*48,0),0);
    const parkingRowsBytes=parkingRows.length*320;
    return {...road,...neighborhoodBuildings,...structure,roadDecodedBytes:road.decodedBytes,environment,environmentError:null,ignoredEnvironmentGeometries:ignored,
      ...(streetGroundBytes?{streetGround,streetGroundBytes}:{}),...(parkingRowsBytes?{parkingRows,parkingRowsBytes}:{}),
      decodedBytes:decodedBytes+(buildings?.buildingBytes||0)+(buildings?.buildingFragmentBytes||0)+(structure?.structureBytes||0)+streetGroundBytes+parkingRowsBytes};
  }catch(error){
    return {...road,...buildings,...structure,decodedBytes:road.decodedBytes+(buildings?.buildingBytes||0)+(buildings?.buildingFragmentBytes||0)+(structure?.structureBytes||0),roadDecodedBytes:road.decodedBytes,environment:null,environmentError:/^ENV_[A-Z_]+$/.test(error.message)?error.message:'ENV_DECODE_FAILED'};
  }
}
