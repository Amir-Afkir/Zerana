import { buildBuildingWallBuffers } from '../../src/physics/building-walls.ts';
import { TriangleIndex, colliderArrays } from '../../src/physics/geometry.ts';
import { districtApproachPixels } from './district-approaches.mjs';

self.onmessage=({data})=>{
  if(data.kind!=='build')return;
  const {ticket,job}=data;
  try {
    const {terrain,packet,omissions,entries,gardenSolids,soffits,traffic,frontage}=job;
    const buffers=buildBuildingWallBuffers(terrain,packet,omissions,entries,gardenSolids,soffits,traffic);
    const walls=buffers&&{...buffers,index:new TriangleIndex(buffers.positions,buffers.indices).snapshot()};
    const pixels=frontage&&districtApproachPixels(terrain,frontage.approaches,packet.buildings,frontage.gardens,frontage.trees);
    const transfer=[
      ...(walls?[walls.positions.buffer,walls.indices.buffer,...colliderArrays(walls.index).map(a=>a.buffer)]:[]),
      ...(pixels?[pixels.buffer]:[]),
    ];
    self.postMessage({kind:'result',ticket,walls,pixels},transfer);
  } catch {
    self.postMessage({kind:'error',ticket,code:'DISTRICT_PREPARATION_WORKER'});
  }
};
