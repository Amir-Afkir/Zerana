import { extractScanRows } from './scan-atlas.mjs';

self.onmessage=async({data:{id,url,columns,grassLayer}})=>{
  try {
    const response=await fetch(url,{credentials:'same-origin'});
    if(!response.ok)throw new Error('STREET_ATLAS_HTTP');
    const image=await createImageBitmap(await response.blob());
    try {
      const rows=extractScanRows(image,columns,new OffscreenCanvas(1,1),grassLayer);
      self.postMessage({id,rows},rows.map(row=>row.buffer));
    }finally{image.close();}
  }catch{self.postMessage({id,failed:true});}
};
