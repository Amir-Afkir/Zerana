import { LANDMARKS } from '../../src/generation/landmarks/catalog.ts';
import { landmarkGeometry } from './landmark-meshes.mjs';

self.onmessage=({data:{id,high}})=>{
  const site=LANDMARKS.find(s=>s.id===id);
  try{
    const geo=landmarkGeometry(site,high), {position,normal,color}=geo.attributes;
    self.postMessage({id,high,position:position.array,normal:normal.array,color:color.array},
      [position.array.buffer,normal.array.buffer,color.array.buffer]);
    geo.dispose();
  } catch {self.postMessage({id,high,failed:true});}
};
