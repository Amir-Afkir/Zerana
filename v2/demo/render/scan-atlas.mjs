export const SCAN_SIZE=256;

export function extractScanRows(image,columns,canvas) {
  const size=SCAN_SIZE;
  if(image.width!==size*columns||image.height!==size*2)throw new Error('STREET_ATLAS_DIMENSIONS');
  canvas.width=size;
  canvas.height=size*columns;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  if(!context)throw new Error('STREET_ATLAS_CONTEXT');
  return [0,1].map(row=>{
    for(let i=0;i<columns;i++)context.drawImage(image,i*size,row*size,size,size,0,i*size,size,size);
    return new Uint8Array(context.getImageData(0,0,size,canvas.height).data.buffer);
  });
}
