import * as THREE from 'three';
import { LAND_COVER_TEXEL, LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';

// The top bit identifies where the material or its moisture needs interpolation.
export const COVER_ID_MASK=LAND_COVER_TEXEL.surfaceMask;
export const COVER_EDGE_BIT=128;
export const groundCover=Symbol('ground cover samples');
const SAMPLE_MASK=LAND_COVER_TEXEL.sampleMask;

function coverSample(source,index) {
  const sample=source.rgba[index*4+3];
  if(sample!==LAND_COVER_TEXEL.opaque&&sample<=SAMPLE_MASK)return sample;
  const id=source.materialIds[index];
  return id===LAND_SURFACE_IDS.WET_SAND
    ? LAND_SURFACE_IDS.SAND|(LAND_COVER_TEXEL.maxMoisture<<LAND_COVER_TEXEL.moistureShift) : id;
}

function texel(data,stride,source,x,y,col,row) {
  const at=(y*stride+x)*4, index=row*source.size+col, rgba=source.rgba;
  data[at]=rgba[index*4];
  data[at+1]=rgba[index*4+1];
  data[at+2]=rgba[index*4+2];
  data[at+3]=coverSample(source,index);
}

function flagEdge(data,stride,x,y) {
  const at=(y*stride+x)*4+3, id=data[at]&SAMPLE_MASK;
  for (let dy=-1;dy<=1;dy++) for (let dx=-1;dx<=1;dx++) {
    const u=Math.max(0,Math.min(stride-1,x+dx)), v=Math.max(0,Math.min(stride-1,y+dy));
    if ((data[(v*stride+u)*4+3]&SAMPLE_MASK)!==id) {
      data[at]=id|COVER_EDGE_BIT;
      return;
    }
  }
  data[at]=id;
}

export function groundCoverTexture(source) {
  const {size}=source, stride=size+2;
  const data=new Uint8Array(stride*stride*4);
  for (let row=0;row<size;row++) for (let col=0;col<size;col++) {
    texel(data,stride,source,col+1,row+1,col,row);
  }
  for (let row=2;row<size;row++) for (let col=2;col<size;col++) flagEdge(data,stride,col,row);
  const texture=new THREE.DataTexture(data,stride,stride);
  texture.name='terrain-ground-cover';
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.minFilter=texture.magFilter=THREE.LinearFilter;
  texture.generateMipmaps=false;
  const tile={source,texture};
  stitchGroundCover(tile,()=>null);
  return tile;
}

/** Copy just the halo. Offsets point east and north, so row zero still means
 * south in the texture. Missing neighbours extend the owner edge. */
export function stitchGroundCover({source,texture},neighbour) {
  const {size}=source, stride=size+2, {data}=texture.image;
  const siblings=Array.from({length:9},(_,i)=>i===4?source:neighbour(i%3-1,Math.floor(i/3)-1));
  let changed=texture.version===0;
  const copy=(x,y)=>{
    const dx=x===0?-1:x===size+1?1:0, dy=y===0?-1:y===size+1?1:0;
    const next=siblings[(dy+1)*3+dx+1];
    const col=next?(x+size-1)%size:Math.min(size-1,Math.max(0,x-1));
    const row=next?(y+size-1)%size:Math.min(size-1,Math.max(0,y-1));
    const tile=next??source, index=row*size+col, offset=(y*stride+x)*4;
    if ((data[offset+3]&SAMPLE_MASK)!==coverSample(tile,index) || data[offset]!==tile.rgba[index*4] ||
        data[offset+1]!==tile.rgba[index*4+1] || data[offset+2]!==tile.rgba[index*4+2]) {
      texel(data,stride,tile,x,y,col,row);
      changed=true;
    }
  };
  for (let x=0;x<stride;x++) {copy(x,0);copy(x,size+1);}
  for (let y=1;y<=size;y++) {copy(0,y);copy(size+1,y);}
  if (!changed) return;
  const borders=[0,1,size,size+1];
  for (let x=0;x<stride;x++) for(const y of borders) flagEdge(data,stride,x,y);
  for (let y=2;y<size;y++) for(const x of borders) flagEdge(data,stride,x,y);
  texture.needsUpdate=true;
}
