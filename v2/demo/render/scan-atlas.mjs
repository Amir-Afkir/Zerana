import { randomSample } from './tile-noise.mjs';

export const SCAN_SIZE=256;

// Fine thatch between the individual 3D tufts. The grass colour layer is
// opaque, so its alpha can carry this relief through the same mip chain.
export function grassFibres(data,layer) {
  const size=SCAN_SIZE,offset=layer*size*size*4+3;
  for(let i=offset;i<offset+size*size*4;i+=4)data[i]=94;
  for(let i=0;i<7600;i++){
    const x=randomSample(i,0,9)*size,y=randomSample(i,1,9)*size;
    const wind=Math.sin(x*Math.PI*4/size)+Math.cos(y*Math.PI*6/size);
    const angle=wind+(randomSample(i,2,9)-.5)*3.2;
    const dx=Math.cos(angle),dy=Math.sin(angle),length=3+randomSample(i,3,9)*5;
    const light=50+randomSample(i,4,9)*177;
    for(let n=0;n<length;n++){
      const u=Math.floor(x+n*dx)&(size-1),v=Math.floor(y+n*dy)&(size-1);
      data[offset+4*(v*size+u)]=Math.round(light*(.76+.40*n/length));
    }
  }
}

export function extractScanRows(image,columns,canvas,grassLayer) {
  const size=SCAN_SIZE;
  if(image.width!==size*columns||image.height!==size*2)throw new Error('STREET_ATLAS_DIMENSIONS');
  canvas.width=size;
  canvas.height=size*columns;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  if(!context)throw new Error('STREET_ATLAS_CONTEXT');
  return [0,1].map(row=>{
    for(let i=0;i<columns;i++)context.drawImage(image,i*size,row*size,size,size,0,i*size,size,size);
    const data=new Uint8Array(context.getImageData(0,0,size,canvas.height).data.buffer);
    if(row===0&&grassLayer!==undefined)grassFibres(data,grassLayer);
    return data;
  });
}
