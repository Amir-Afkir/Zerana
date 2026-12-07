import { TriangleIndex } from '../../src/physics/geometry.ts';
import { streamCellKey } from '../../src/streaming/selection.ts';
import { exportBuildingMeshes, prepareBuildingMeshes } from './building-view.mjs';
import { prepareGroundPlantPlots } from './ground-plants.mjs';

function streetIndex(source) {
  if(!source)return;
  const {collider,positions,indices}=source;
  if(!collider)return new TriangleIndex(positions,indices);
  const adoption=TriangleIndex.adopt(collider,positions,indices);
  for(let result=adoption.next();;result=adoption.next())if(result.done)return result.value;
}

self.onmessage=({data})=>{
  if(data.kind!=='build')return;
  const {ticket,job}=data;
  try{
    const neighbours=new Map(job.neighbours.map(({packet,street})=>[streamCellKey(packet.id),{packet,street}]));
    const read=new Set();
    const findNeighbour=id=>{
      const key=streamCellKey(id);
      read.add(key);
      const neighbour=neighbours.get(key);
      if(neighbour)return {packet:neighbour.packet,street:streetIndex(neighbour.street)};
    };
    const started=performance.now();
    const result=job.buildings?.buildings.length
      ? prepareBuildingMeshes(job.buildings,job.terrain,job.options,streetIndex(job.street),findNeighbour) : null;
    const {prepared,buffers}=exportBuildingMeshes(result);
    const plots=job.plants && prepareGroundPlantPlots(job.plants.terrain,job.plants.cover,job.buildings,job.plants.surfaces,prepared?.approaches);
    if(plots)buffers.push(plots.buffer);
    self.postMessage({kind:'result',ticket,prepared,plots,neighboursRead:[...read],meshMs:performance.now()-started},buffers);
  }catch{
    self.postMessage({kind:'error',ticket,code:'BUILDING_MESH_WORKER'});
  }
};
