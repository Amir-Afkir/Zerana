import { RENDERED_LANDMARKS } from '../../src/generation/landmarks/catalog.ts';
import { landmarkGeometry } from './landmark-meshes.mjs';

self.onmessage=({data:{id,high}})=>{
  const site=RENDERED_LANDMARKS.find(s=>s.id===id);
  try{
    const geo=landmarkGeometry(site,high), {position,normal,color}=geo.attributes;
    const index=geo.index?.array;
    self.postMessage({id,high,position:position.array,normal:normal.array,color:color.array,index},
      [position.array.buffer,normal.array.buffer,color.array.buffer,...(index?[index.buffer]:[])]);
    geo.dispose();
  } catch {self.postMessage({id,high,failed:true});}
};
