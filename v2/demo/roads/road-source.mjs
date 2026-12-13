import { fixtureRoadPosition, ENGINEERING_FIXTURE } from '../../src/generation/roads/engineering-fixture.ts';
import { projectMercator } from '../../src/geo/mercator.ts';
import { normalizeMapboxRoad } from '../../src/providers/vectors/mapbox-roads.ts';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';
import { ROAD_LIMITS } from '../../src/generation/roads/model.ts';
import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { isPublicMapboxToken } from '../site-token.mjs';
import { MAX_MVT_BYTES } from './mvt-roads.mjs';
import { decodeVectorSnapshot } from '../environment/vector-snapshot.mjs';
import { stitchBuildingTiles } from '../buildings/building-seams.mjs';
import { syntheticDistrictRoadLines } from '../../src/generation/buildings/synthetic.ts';
import { applyRoofSurvey,loadRoofSurvey,ROOF_SURVEY_CREDIT } from '../regional/roof-survey.mjs';
import { STATION_OSM_CREDIT } from '../regional/sites/orleans/station-survey.mjs';
import { applyLoireTrailSurvey, LOIRE_TRAIL_CREDIT } from '../regional/trail-survey.mjs';
import { applyAccessLaneSurvey } from '../regional/access-lane-survey.mjs';

export const ROAD_HTTP_LIMIT=32;
const TILESET='mapbox.mapbox-streets-v8';
const MAX_BUILDING_BATCH_BYTES=2*1048576;
const MAX_BUILDING_BOUNDARY_BYTES=256*1024;
const MAX_VECTOR_BATCH_BYTES=32*1048576;
const tileKey=({z,x,y})=>`${z}/${x}/${y}`;
const withoutParkingPaint=t=>({...t,parkingRows:[],parkingRowsBytes:0,decodedBytes:t.decodedBytes-(t.parkingRowsBytes||0)});
const withoutTraffic=t=>({...t,controls:[],trafficBytes:0,roadDecodedBytes:t.roadDecodedBytes-t.trafficBytes,
  decodedBytes:t.decodedBytes-t.trafficBytes});
const withoutStreetGround=t=>({...withoutParkingPaint(t),streetGround:[],streetGroundBytes:0,
  decodedBytes:t.decodedBytes-(t.streetGroundBytes||0)-(t.parkingRowsBytes||0)});
const buildingCost=t=>(t.buildingBytes||0)+(t.buildingFragmentBytes||0);
const withoutBuildings=t=>({...withoutStreetGround(t),buildings:[],buildingBytes:0,buildingFragments:undefined,buildingFragmentBytes:0,roofSurveyRevision:undefined,
  roofSurveyMatches:0,facadeSurveyMatches:0,heightSurveyMatches:0,roofMaterialMatches:0,compoundRoofMatches:0,
  decodedBytes:t.decodedBytes-buildingCost(t)-(t.streetGroundBytes||0)-(t.parkingRowsBytes||0)});
const withoutEnvironment=t=>({...withoutBuildings(t),environment:null,environmentError:'ENV_BATCH_BUDGET',
  crossings:[],dressingFeatures:[],structureBytes:0,decodedBytes:t.roadDecodedBytes??t.decodedBytes});
const aborted=signal=>{if(signal.aborted)throw new DOMException('Cancelled','AbortError');};
const sha=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
export function planRoadTiles(cells,maxzoom){
  if(!Number.isInteger(maxzoom)||maxzoom<0||maxzoom>24||!cells.length||cells.length>9)throw new Error('ROAD_PLAN_CONTRACT');
  const level=cells[0].level,z=Math.min(level,maxzoom),n=2**z,scale=2**(level-z),ids=new Map();
  for(const c of cells){
    if(c.scheme!=='web-mercator'||c.level!==level||c.level<15||c.level>24)throw new Error('ROAD_CELL_CONTRACT');
    cellId(c.level,c.x,c.y);
    const x=Math.floor(c.x/scale),y=Math.floor(c.y/scale);
    // One source-tile context ring, not a claimed metric road-width halo.
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      if(y+dy<0||y+dy>=n)continue;
      const xx=((x+dx)%n+n)%n,key=`${z}/${xx}/${y+dy}`;
      ids.set(key,{z,x:xx,y:y+dy});
      if(ids.size>ROAD_LIMITS.maxTiles)throw new Error('ROAD_TILE_BUDGET');
    }
  }
  return [...ids].sort(([a],[b])=>a.localeCompare(b)).map(([,id])=>id);
}
export function parseRoadMetadata(json){
  if(!json||!Number.isInteger(json.maxzoom)||json.maxzoom<0||json.maxzoom>24||
     (json.scheme&&json.scheme!=='xyz')||!Array.isArray(json.vector_layers)||!json.vector_layers.some(l=>l.id==='road')||
     typeof json.attribution!=='string'||!json.attribution.trim()||json.attribution.length>16384)throw new Error('ROAD_TILEJSON_CONTRACT');
  return {maxzoom:json.maxzoom,attribution:json.attribution,
    version:typeof json.modified==='number'&&Number.isFinite(json.modified)?String(json.modified):'live-unversioned'};
}
/** Fixed allowlisted endpoint. Both tile caches are bounded, worker-local and token-scoped. */
export class RoadSource {
  // Native WorkerGlobalScope.fetch requires its global receiver, unlike Node mocks.
  constructor(fetcher=(url,init)=>globalThis.fetch(url,init)){
    this.fetcher=fetcher;this.cache=new WeightedLru(16*1048576,16);
    this.encoded=new WeightedLru(8*1048576,64);
    this.token=null;this.metadata=null;this.decodedSnapshots=0;
  }
  get accountedBytes(){return this.cache.bytes+this.encoded.bytes;}
  async load(cells,token,signal,grant,onHttpAttempt=()=>{},includeBuildings=false,concurrency=1,encodedOnly=false){
    if(!isPublicMapboxToken(token)||!Number.isInteger(grant)||grant<0||grant>ROAD_HTTP_LIMIT||
      ![1,2].includes(concurrency))throw new Error('ROAD_REQUEST_CONTRACT');
    if(this.token!==token){this.cache.clear();this.encoded.clear();this.metadata=null;this.token=token;this.decodedSnapshots=0;}
    let attempts=0;
    const batch=new AbortController(),batchSignal=AbortSignal.any([signal,batch.signal]);
    const pending=new Map();
    const request=async path=>{
      aborted(batchSignal);if(attempts>=grant)throw new Error('ROAD_HTTP_BUDGET');onHttpAttempt();attempts++;
      const controller=new AbortController(),abort=()=>controller.abort();batchSignal.addEventListener('abort',abort,{once:true});
      let timedOut=false;const timer=setTimeout(()=>{timedOut=true;controller.abort();},12000);
      try{
        const response=await this.fetcher(`https://api.mapbox.com/v4/${path}?access_token=${encodeURIComponent(token)}`,{signal:controller.signal,credentials:'omit',redirect:'error'});
        if(!response.ok){
          const status=response.status;
          if(status===401||status===403)throw new Error('ROAD_PROVIDER_AUTH');
          if(status===429)throw new Error('ROAD_RATE_LIMIT');
          // A server-specified delay must never be shortened by the scheduler.
          if((status===408||status>=500&&status<=599)&&!response.headers.has('retry-after'))
            throw new Error('ROAD_TEMPORARILY_UNAVAILABLE');
          throw new Error('ROAD_PROVIDER_HTTP');
        }
        if(Number(response.headers.get('content-length'))>MAX_MVT_BYTES)throw new Error('ROAD_RESPONSE_BUDGET');
        const reader=response.body.getReader(),parts=[];let size=0;
        try{while(true){aborted(controller.signal);const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>MAX_MVT_BYTES)throw new Error('ROAD_RESPONSE_BUDGET');parts.push(value);}}
        catch(error){await reader.cancel().catch(()=>{});throw error;}finally{reader.releaseLock();}
        const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}return bytes;
      }catch(error){if(batchSignal.aborted)throw new DOMException('Cancelled','AbortError');if(timedOut)throw new Error('ROAD_TIMEOUT');if(error instanceof TypeError)throw new Error('ROAD_NETWORK_OR_CORS');throw error;}
      finally{clearTimeout(timer);batchSignal.removeEventListener('abort',abort);}
    };
    const download=async key=>{
      const bytes=await request(`${TILESET}/${key}.vector.pbf`);
      return {bytes,digest:await sha(bytes)};
    };
    try{
      if(!this.metadata){const bytes=await request(`${TILESET}.json`);this.metadata=parseRoadMetadata(JSON.parse(new TextDecoder().decode(bytes)));}
      const ids=planRoadTiles(cells,this.metadata.maxzoom),tiles=[];
      if(encodedOnly){
        // Warm the same byte cache that the terrain worker reads. Leave
        // decoding and stitching to the actual terrain job.
        for(const id of ids){
          const key=tileKey(id);
          if(this.encoded.get(key))continue;
          const encoded=await download(key);
          aborted(signal);
          this.encoded.set(key,encoded,encoded.bytes.byteLength+256);
        }
        return {attempts};
      }
      const z=ids[0].z, scale=2**(cells[0].level-z);
      // A requested cell needs its own building footprints. Context tiles can
      // only spend the remaining budget after the requested owners are read.
      const owners=includeBuildings?new Set(cells.map(({x,y})=>tileKey({z,x:Math.floor(x/scale),y:Math.floor(y/scale)}))):null;
      const ordered=owners?[...ids.filter(id=>owners.has(tileKey(id))),...ids.filter(id=>!owners.has(tileKey(id)))]:ids;
      // Keep this batch's warm tiles available even if inserting a miss evicts one from the LRU.
      const warm=new Map();
      for(const id of ordered){
        const cacheKey=`${tileKey(id)}:${Number(includeBuildings)}`,tile=this.cache.get(cacheKey);
        if(tile){warm.set(cacheKey,tile);this.encoded.get(tileKey(id));}
      }
      const roofs=new Map();
      if(includeBuildings)for(const id of ordered){
        const key=tileKey(id);
        if(warm.has(`${key}:1`))continue;
        const survey=loadRoofSurvey(id);
        if(survey)roofs.set(key,survey);
      }
      let payload=0,environmentDropped=false,buildingBytes=0;
      let boundaryBytes=0;
      const boundaryContext=new Map();
      const dropBuildings=tile=>{
        if(tile.buildingBytes&&tile.buildingFragments?.length){
          const bytes=tile.buildingFragments.reduce((sum,{building})=>sum+640+48*(building.outer.length+
            building.holes.reduce((total,hole)=>total+hole.length,0)),0);
          if(boundaryBytes+bytes<=MAX_BUILDING_BOUNDARY_BYTES){
            boundaryContext.set(`${tile.x}/${tile.y}`,{providerId:tile.providerId,version:tile.version,
              buildingBytes:tile.buildingBytes,buildingError:tile.buildingError,buildingFragments:tile.buildingFragments});
            boundaryBytes+=bytes;
          }
        }
        return withoutBuildings(tile);
      };
      const prefetch=index=>{
        const key=tileKey(ordered[index]);
        if(warm.has(`${key}:${Number(includeBuildings)}`)||this.encoded.peek(key))return;
        const task=download(key);
        task.catch(()=>{});
        pending.set(key,task);
      };
      if(concurrency===2)prefetch(0);
      for(const [index,id] of ordered.entries()){
        aborted(signal);const key=tileKey(id),cacheKey=`${key}:${Number(includeBuildings)}`;let tile=warm.get(cacheKey);
        warm.delete(cacheKey);
        if(concurrency===2&&index+1<ordered.length&&attempts<grant)prefetch(index+1);
        if(!tile){
          let encoded=this.encoded.get(key);
          const needsDownload=!encoded;
          if(needsDownload){
            encoded=await (pending.get(key)??download(key));
            pending.delete(key);
          }
          tile=applyAccessLaneSurvey(applyLoireTrailSurvey(decodeVectorSnapshot(encoded.bytes,id,{providerId:TILESET,
            version:this.metadata.version,digest:encoded.digest},includeBuildings)));
          if(tile.buildings?.length&&roofs.has(key)){
            const {observations,revision}=await roofs.get(key);
            tile=applyRoofSurvey(tile,observations,revision);
          }
          aborted(signal);
          if(needsDownload)this.encoded.set(key,encoded,encoded.bytes.byteLength+256);
          this.decodedSnapshots++;this.cache.set(cacheKey,tile,tile.decodedBytes);
        }
        if(environmentDropped)tile=withoutEnvironment(tile);
        if(buildingBytes+buildingCost(tile)>MAX_BUILDING_BATCH_BYTES)tile=dropBuildings(tile);
        buildingBytes+=buildingCost(tile);
        tiles.push(tile);payload+=tile.decodedBytes;
        for(let i=tiles.length-1;i>=0&&payload>MAX_VECTOR_BATCH_BYTES;i--){
          const bytes=tiles[i].parkingRowsBytes||0;
          if(!bytes)continue;
          tiles[i]=withoutParkingPaint(tiles[i]);payload-=bytes;
        }
        for(let i=tiles.length-1;i>=0&&payload>MAX_VECTOR_BATCH_BYTES;i--){
          const bytes=tiles[i].trafficBytes||0;
          if(!bytes)continue;
          tiles[i]=withoutTraffic(tiles[i]);payload-=bytes;
        }
        for(let i=tiles.length-1;i>=0&&payload>MAX_VECTOR_BATCH_BYTES;i--){
          const bytes=tiles[i].streetGroundBytes||0;
          if(!bytes)continue;
          tiles[i]=withoutStreetGround(tiles[i]);payload-=bytes;
        }
        for(let i=tiles.length-1;i>=0&&payload>MAX_VECTOR_BATCH_BYTES&&buildingBytes;i--){
          const bytes=buildingCost(tiles[i]);
          if(!bytes)continue;
          payload-=bytes+(tiles[i].streetGroundBytes||0);buildingBytes-=bytes;
          tiles[i]=dropBuildings(tiles[i]);
        }
        if(payload>MAX_VECTOR_BATCH_BYTES){
          // Do not turn environmental complexity into a regression for roads.
          // Drop only this job's environmental views, never mutate cached tiles.
          environmentDropped=true;payload=0;buildingBytes=0;
          for(let i=0;i<tiles.length;i++){tiles[i]=withoutEnvironment(tiles[i]);payload+=tiles[i].decodedBytes;}
          if(payload>MAX_VECTOR_BATCH_BYTES)throw new Error('ROAD_DECODED_BUDGET');
        }
      }
      if(owners)tiles.sort((a,b)=>tileKey(a).localeCompare(tileKey(b)));
      const attribution=[this.metadata.attribution,...(tiles.some(tile=>tile.roofSurveyRevision)?[ROOF_SURVEY_CREDIT]:[]),
        ...(tiles.some(tile=>tile.stationMatches)?[STATION_OSM_CREDIT]:[]),
        ...(tiles.some(tile=>tile.trailSurveyRevision)?[LOIRE_TRAIL_CREDIT]:[])].join(' · ');
      const assembled=includeBuildings ? stitchBuildingTiles(tiles,boundaryContext) : tiles;
      return {tiles:assembled.reduce((sum,tile)=>sum+tile.decodedBytes,0)<=MAX_VECTOR_BATCH_BYTES?assembled:tiles,
        attribution,attempts,sourceZoom:z,
        cacheBytes:this.accountedBytes,cacheHits:this.cache.hits,decodedSnapshots:this.decodedSnapshots};
    }catch(error){
      batch.abort();
      await Promise.allSettled(pending.values());
      error.attempts=attempts;throw error;
    }
  }
}
/** Deterministic, explicitly fictitious centerlines for geometry regression. */
export function syntheticRoadTiles(cells,profile='flat'){
  if(profile==='district')return planRoadTiles(cells,16).map(id=>({
    ...id,extent:4096,providerId:'zerana-synthetic-district',version:'1',digest:'2'.repeat(64),
    features:syntheticDistrictRoadLines().map(({lines,primary})=>({lines,attributes:normalizeMapboxRoad({
      class:primary?'primary':'street',type:primary?'primary':'residential',structure:'none',layer:0,oneway:'false',surface:'paved'
    })}))
  }));
  if(['engineering','engineering-raw'].includes(profile)) {
    // Quantize ONCE on the source lattice, then translate into each source tile.
    // An explicitly fictitious arc; not data inferred from satellite imagery.
    const z=Math.min(16,cells[0].level),extent=4096,scale=extent*2**z,points=[];
    for(let s=0;s<=ENGINEERING_FIXTURE.lengthMeters;s+=ENGINEERING_FIXTURE.stepMeters){
      const p=fixtureRoadPosition(s),m=projectMercator(p.longitudeRad,p.latitudeRad);
      points.push([Math.round(m.u*scale),Math.round(m.v*scale)]);
    }
    return planRoadTiles(cells,z).map(id=>{
      const local=points.map(p=>[p[0]-id.x*extent,p[1]-id.y*extent]),lines=[];
      for(let i=1;i<local.length;i++)if([local[i-1],local[i]].every(p=>p.every(v=>v>=-extent&&v<=2*extent)))lines.push([local[i-1],local[i]]);
      return {...id,extent,providerId:'zerana-engineering-fixture',version:'1',digest:'1'.repeat(64),
        features:lines.length?[{attributes:normalizeMapboxRoad({class:'primary',type:'primary',structure:'none',layer:0,oneway:'false',surface:'paved'}),lines}]:[]};
    });
  }
  return planRoadTiles(cells,Math.min(16,cells[0].level)).map(id=>{
    const features=[],extent=4096;
    const append=(points,c='street',t='residential',structure='none',layer=0)=>features.push({attributes:normalizeMapboxRoad({class:c,type:t,structure,layer,oneway:'false',surface:'paved'}),lines:[points]});
    for(const q of [1024,2048,3072]){
      append([[-1024,q],[2048,q],[5120,q]]);
      append([[q,-1024],[q,2048],[q,5120]],'path','footway');
    }
    append([[0,0],[2048,2048],[4096,4096]],'street','residential','bridge',1);
    return {...id,extent,providerId:'zerana-synthetic-roads',version:'1',digest:'0'.repeat(64),features};
  });
}
