import { streamCellKey } from '../../src/streaming/selection.ts';
import { WeightedLru } from '../../src/streaming/weighted-lru.ts';
import { StreamWorkerPool } from '../streaming/worker-pool.mjs';
import { districtMapPoint } from './district-paving.mjs';
import { canRenderGroundPlants } from './ground-plants.mjs';

const QUEUE_LIMIT=2;

function ground({id,positions,anchor,sourceId,subdivisions}) {
  return {id,positions,anchor,sourceId,subdivisions};
}

function street(road) {
  const index=road?.streetIndex??road?.bundle.streetIndex;
  if(!index)return;
  const {positions,walkableIndices:indices}=road.packet;
  return {positions,indices,collider:road.streetCollider??road.bundle.streetCollider};
}

function plantInput(road,packet) {
  const {landCover,water}=road.bundle;
  if(!canRenderGroundPlants(packet,landCover))return;
  const {bounds,wallStart,uvs,indices,shoreMaterial}=packet;
  const surface=({positions,indices})=>({positions,indices});
  const cover=landCover&&{cellKey:landCover.cellKey,size:landCover.size,materialIds:landCover.materialIds,rgba:landCover.rgba};
  return {terrain:{...ground(packet),bounds,wallStart,uvs,indices,shoreMaterial},cover,
    surfaces:[surface(road.packet),...(water?[surface(water)]:[])]};
}

function neighbourBounds(packet,buildings) {
  let west=Infinity,north=Infinity,east=-Infinity,south=-Infinity;
  for(const building of buildings)for(const [x,,z] of building.outer){
    west=Math.min(west,x);north=Math.min(north,z);east=Math.max(east,x);south=Math.max(south,z);
  }
  // The foot of an entrance flight or its side can extend beyond the footprint.
  const corners=[west-3,east+3].flatMap(x=>[north-3,south+3].map(z=>districtMapPoint(packet,[x,0,z])));
  const scale=2**packet.id.level;
  const xs=corners.map(([u])=>Math.floor(u*scale)),ys=corners.map(([,v])=>Math.floor(v*scale));
  return {scale,west:Math.min(...xs),east:Math.max(...xs),north:Math.min(...ys),south:Math.max(...ys)};
}

export class BuildingMeshQueue {
  constructor(view,roads) {
    this.view=view;
    this.roads=roads;
    this.requests=new Map();
    this.retained=new WeightedLru(2*1024*1024,12);
    this.identities=new WeakMap();
    this.nextIdentity=0;
    this.serial=0;
    this.maxMs=0;
    this.completed=0;
    this.fallbacks=0;
    this.reused=0;
  }

  get enabled(){return typeof Worker==='function'&&Boolean(this.view.renderer);}
  get available(){return this.enabled&&this.requests.size<QUEUE_LIMIT&&this.pool?.available!==0;}

  needsPreparation(road){
    return !!road&&(!!road.buildings?.buildings.length||canRenderGroundPlants(road.cell.packet,road.bundle.landCover));
  }

  workerPool(){
    return this.pool??=new StreamWorkerPool(1,()=>new Worker(new URL('./building-mesh.worker.mjs',import.meta.url),{type:'module'}));
  }

  warm(){
    if(!this.enabled)return;
    try { this.workerPool().warm(); }
    catch { this.pool?.dispose();this.pool=null; }
  }

  identity(object){
    if(!object)return 0;
    let id=this.identities.get(object);
    if(id===undefined)this.identities.set(object,id=++this.nextIdentity);
    return id;
  }

  start(road,options,priority=false) {
    if(priority&&!this.requests.has(road)&&this.requests.size>=QUEUE_LIMIT){
      this.cancel([...this.requests.keys()].at(-1));
    }
    if(!this.available||this.requests.has(road))return;
    const pool=this.workerPool();
    const {packet}=road.cell;
    const {level}=packet.id;
    const dependencies=[];
    if(road.buildings?.buildings.length){
      const {scale,west,north,east,south}=neighbourBounds(packet,road.buildings.buildings);
      for(let cy=Math.max(0,north);cy<=Math.min(scale-1,south);cy++)for(let cx=west;cx<=east;cx++){
        const id={scheme:'web-mercator',level,x:(cx+scale)%scale,y:cy};
        if(id.x===packet.id.x&&id.y===packet.id.y)continue;
        const key=streamCellKey(id);
        dependencies.push({id,key,cell:this.view.findCell(id),road:this.roads.records.get(key)});
      }
    }
    const key=streamCellKey(packet.id);
    // Include the actual road, survey/footprint packet and every adjacent
    // surface queried by the approaches. The cache retains no source packets.
    const mode=Object.values(options).map(Boolean).join('/');
    const revision=[this.identity(packet),this.identity(road.buildings),this.identity(road.packet),
      this.identity(road.bundle.landCover),this.identity(road.bundle.water),mode,...dependencies.flatMap(dep=>[dep.key,
        this.identity(dep.cell?.packet),this.identity(dep.road?.packet)])].join('/');
    const cached=this.retained.get(key);
    if(cached?.revision===revision){
      this.requests.set(road,{state:'ready',dependencies:dependencies.filter(dep=>cached.read.has(dep.key)),
        mode,prepared:cached.prepared,plots:cached.plots});
      this.reused++;
      return;
    }
    if(cached)this.retained.delete(key);
    const neighbours=dependencies.flatMap(({cell,road})=>cell?[{packet:ground(cell.packet),street:street(road)}]:[]);
    const controller=new AbortController(),request={controller,dependencies,mode,state:'waiting'};
    this.requests.set(road,request);
    pool.run({key,revision:++this.serial},
      {buildings:road.buildings,terrain:ground(packet),options,street:street(road),neighbours,
        plants:plantInput(road,packet)},controller.signal).then(result=>{
      if(controller.signal.aborted)return;
      request.state='ready';
      request.prepared=result.prepared;
      request.plots=result.plots;
      const read=new Set(result.neighboursRead);
      request.dependencies=dependencies.filter(dep=>read.has(dep.key));
      const prepared=result.prepared;
      const bytes=(prepared?prepared.stats.bytes+prepared.doors.length*16384+4096:256)+(result.plots?.byteLength??0);
      this.retained.set(key,{revision,prepared,read,plots:result.plots},bytes);
      this.completed++;
      this.maxMs=Math.max(this.maxMs,result.meshMs);
    },()=>{
      if(controller.signal.aborted)return;
      request.state='failed';
    });
  }

  get(road,options) {
    const request=this.requests.get(road);
    if(request&&(request.mode!==Object.values(options).map(Boolean).join('/')||
      request.state==='ready'&&request.dependencies.some(dep=>this.view.findCell(dep.id)!==dep.cell||
      this.roads.records.get(dep.key)!==dep.road))){
      this.cancel(road);
      return;
    }
    return request;
  }

  cancel(road) {
    const request=this.requests.get(road);
    if(!request)return;
    this.requests.delete(road);
    if(request.state==='waiting')request.controller.abort();
  }

  reset() {
    for(const road of this.requests.keys())this.cancel(road);
    this.pool?.dispose();
    this.pool=null;
    this.retained.clear();
  }
}
