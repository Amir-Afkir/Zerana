import { WaterSource } from '../water/source.mjs';
import { buildEnvironmentPacket } from '../../src/generation/environment/debug-packet.ts';
import { syntheticEnvironmentTile } from '../environment/synthetic.mjs';
import { RoadSource,syntheticRoadTiles } from './road-source.mjs';
import { buildRoadGraph,clipRoadGraph } from '../../src/generation/roads/kernel.ts';
import { buildRoadDebugPackets } from '../../src/generation/roads/debug-packet.ts';

import { buildRoadSurface } from '../../src/generation/roads/surface.ts';
import { buildBuildingPacket } from '../../src/generation/buildings/generator.ts';
import { applySemoyShopSurvey } from '../regional/sites/semoy/shop-survey.mjs';
import { mappedPedestrianPlazas, plazaNeighbourFootprints } from '../../src/generation/environment/street-frontages.ts';
import { catalogLandCover } from '../regional/assembly.mjs';
import { syntheticBuildingFootprints, syntheticDistrictCrossings } from '../../src/generation/buildings/synthetic.ts';
import { colliderArrays, TriangleIndex } from '../../src/physics/geometry.ts';
import { COLLISION } from '../../src/physics/terrain-physics.ts';

let current=null;const source=new RoadSource(),waterSource=new WaterSource();
self.onmessage=async({data})=>{
  if(data.kind==='cancel'){if(current?.revision===data.revision)current.controller.abort();return;}
  if(data.kind!=='build'||current)return;
  const {ticket,job}=data,controller=new AbortController();current={revision:ticket.revision,controller};let attempts=0;
  try{
    if(!['synthetic','mapbox'].includes(job.source)||!Array.isArray(job.terrains)||job.terrains.length<1||job.terrains.length>9)throw new Error('ROAD_JOB_CONTRACT');
    const ids=job.terrains.map(t=>t.id),started=performance.now();
    const result=job.source==='mapbox'?await source.load(ids,job.token,controller.signal,job.httpGrant,undefined,job.visuals===true):{tiles:syntheticRoadTiles(ids,job.profile),attempts:0,attribution:null,cacheHits:0,cacheBytes:0};
    attempts=result.attempts;
    const graph=buildRoadGraph(result.tiles);
    if(job.mode==='surface'){
      if(job.terrains.length!==1)throw new Error('ROAD_SURFACE_JOB');
      const terrain=job.terrains[0];
      let surface=null,streetCollider=null,surfaceError=null;
      try{
        const district=job.source==='synthetic'&&job.profile==='district'&&job.visuals===true;
        const detail=district?{streetDetails:true,inferPrimarySidewalks:true,crossingPoints:syntheticDistrictCrossings(terrain.id)}:undefined;
        surface=buildRoadSurface(graph,terrain,undefined,detail);
        if(surface.walkableIndices.length){
          if(surface.walkableIndices.length>COLLISION.maxWalkableTrianglesPerCell*3)
            throw new Error('ROAD_STREET_COLLISION_BUDGET');
          streetCollider=new TriangleIndex(surface.positions,surface.walkableIndices).snapshot();
        }
      }catch(e){surfaceError=/^ROAD_[A-Z_]+$/.test(e.message)?e.message:'ROAD_SURFACE_FAILURE';}
      let environment=null,environmentError=null;
      try{
        const id=job.terrains[0].id;
        const owners=result.tiles.filter(t=>Math.floor(id.x/2**(id.level-t.z))===t.x&&Math.floor(id.y/2**(id.level-t.z))===t.y);
        const tiles=owners.map(t=>job.source==='synthetic'?syntheticEnvironmentTile(t):t.environment);
        environmentError=owners.find(t=>t.environmentError)?.environmentError||null;
        if(!environmentError&&tiles.every(Boolean))environment=buildEnvironmentPacket(tiles,job.terrains[0]);
      }catch(e){environmentError=/^ENV_[A-Z_]+$/.test(e.message)?e.message:'ENV_BUILD_FAILED';}
      let water=null,waterError=null,waterCacheBytes=0,waterAttributions=[];
      if(job.water===true)try{
        const tiles=result.tiles.map(t=>job.source==='synthetic'?syntheticEnvironmentTile(t):t.environment);
        if(tiles.some(t=>!t))throw new Error('WATER_CONTEXT_INCOMPLETE');
        const w=await waterSource.build({tiles,terrain:job.terrains[0],source:job.source,profile:job.profile,token:job.token,
          evidence:job.terrainEvidence||[],signal:controller.signal,
          onAttempt:()=>{if(attempts>=job.httpGrant)throw new Error('WATER_HTTP_BUDGET');attempts++;}});
        water=w.packet;waterAttributions=w.attributions;waterCacheBytes=w.cacheBytes;
      }catch(e){waterError=/^WATER_[A-Z_]+$/.test(e.message)?e.message:'WATER_SOURCE_UNAVAILABLE';}
      let buildings=null;
      if(job.visuals)try{
        const footprints=job.profile==='district'?syntheticBuildingFootprints(terrain.id):result.tiles.flatMap(t=>t.buildings||[]);
        const owner=job.source==='mapbox' ? result.tiles.find(tile=>{
          const factor=2**(terrain.id.level-tile.z);
          return Math.floor(terrain.id.x/factor)===tile.x&&Math.floor(terrain.id.y/factor)===tile.y;
        }) : null;
        const catalog=job.source==='mapbox' ? catalogLandCover(terrain.id) : null;
        const plazas=mappedPedestrianPlazas(owner?.streetGround);
        const neighbours=owner&&(plazas.length||owner.buildings?.some(building=>building.mappedEntrances?.length)) ?
          plazaNeighbourFootprints(owner.streetGround??[],result.tiles.flatMap(tile=>tile===owner?[]:tile.buildings??[]),
            undefined,owner.buildings) : null;
        buildings=applySemoyShopSurvey(buildBuildingPacket(terrain,footprints,undefined,{
          roadGraph:graph,pedestrianAreas:catalog?.pedestrianAreas,pedestrianPlanting:catalog?.pedestrianPlanting,
          mappedPlazas:neighbours?plazas:[],plazaNeighbours:neighbours?.footprints??[],allowMappedEntrances:!!neighbours}),terrain.anchor);
      }catch(e){if(job.profile==='district')throw e;}
      if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');
      self.postMessage({kind:'result',ticket,surface,streetCollider,surfaceError,environment,environmentError,water,waterError,waterCacheBytes,waterAttributions,buildings,attribution:result.attribution,attempts,
        summary:{decodedSnapshots:result.decodedSnapshots||0,cacheBytes:result.cacheBytes,cacheHits:result.cacheHits,generationMs:performance.now()-started}},
        [...(surface?[surface.positions.buffer,surface.normals.buffer,surface.colors.buffer,surface.uvs.buffer,surface.paintCoordinates.buffer,surface.indices.buffer,surface.walkableIndices.buffer]:[]),
          ...(surface?.streetGuide?[surface.streetGuide.buffer]:[]),
          ...(streetCollider?colliderArrays(streetCollider).map(a=>a.buffer):[]),
          ...(environment?[environment.positions.buffer,environment.colors.buffer]:[]),...(water?[water.positions.buffer,water.normals.buffer,
            water.uvs.buffer,water.indices.buffer,water.shoreInfluence.buffer,water.flowAxis.buffer,
            ...(water.flowCurrent?[water.flowCurrent.buffer]:[]),...(water.opticalFlow?[water.opticalFlow.buffer]:[])]:[])]);
      return;
    }
    const fragments=clipRoadGraph(graph,ids),packets=buildRoadDebugPackets(graph,job.terrains);
    if(controller.signal.aborted)throw new DOMException('Cancelled','AbortError');
    const summary={schema:graph.schema,source:job.source,sourceZoom:result.tiles[0]?.z,
      topologyAuthority:graph.topologyAuthority,edges:graph.edges.length,nodes:graph.nodes.length,
      junctionCandidates:graph.nodes.filter(n=>n.edges.length>2).length,
      unresolvedSourcePorts:graph.unresolvedSourcePorts,duplicates:graph.duplicateSegments,
      fragments:fragments.length,debugSegments:packets.reduce((n,p)=>n+p.segmentCount,0),
      deferredStructures:graph.edges.filter(e=>!['ground','ford'].includes(e.attributes.structure)||e.attributes.category==='STEPS').length,
      sourceTiles:graph.sourceTiles,cacheHits:result.cacheHits,cacheBytes:result.cacheBytes,
      generationMs:performance.now()-started,packetBytes:packets.reduce((n,p)=>n+p.positions.byteLength+p.colors.byteLength,0)};
    self.postMessage({kind:'result',ticket,packets,summary,attribution:result.attribution,attempts},packets.flatMap(p=>[p.positions.buffer,p.colors.buffer]));
  }catch(error){
    const safe=String(error.message||'').match(/^ROAD_[A-Z_]+$/)?.[0];
    self.postMessage({kind:'error',ticket,code:error.name==='AbortError'?'ABORTED':safe||'ROAD_DECODE_FAILED',attempts:error.attempts??attempts});
  }finally{current=null;}
};
