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

// Every member of a mixed 2x2 block has a different neighbour. Visiting each
// block once gives the same eight-neighbour flags without clamping nine reads
// per texel. Mask off flags already set by an overlapping block.
function markEdges(data,stride,left,bottom,right,top) {
  const pitch=stride*4;
  for(let y=bottom;y<top;y++){
    let at=y*pitch+left*4+3;
    for(let x=left;x<right;x++,at+=4){
      const a=data[at], b=data[at+4], c=data[at+pitch], d=data[at+pitch+4];
      if(((a^b)|(a^c)|(a^d))&SAMPLE_MASK){
        data[at]=a|COVER_EDGE_BIT;
        data[at+4]=b|COVER_EDGE_BIT;
        data[at+pitch]=c|COVER_EDGE_BIT;
        data[at+pitch+4]=d|COVER_EDGE_BIT;
      }
    }
  }
}

export function groundCoverTexture(source) {
  const {size,rgba}=source, stride=size+2, pitch=stride*4;
  const data=new Uint8Array(stride*pitch);
  // Start without neighbours. Extend each row, then the two rows including
  // their corners, so no extra stitching pass is needed at creation.
  for(let row=0;row<size;row++){
    const start=(row+1)*pitch;
    let at=start+4;
    for(let i=row*size,end=i+size;i<end;i++,at+=4){
      data[at]=rgba[i*4];
      data[at+1]=rgba[i*4+1];
      data[at+2]=rgba[i*4+2];
      data[at+3]=coverSample(source,i);
    }
    data.copyWithin(start,start+4,start+8);
    data.copyWithin(at,at-4,at);
  }
  data.copyWithin(0,pitch,2*pitch);
  data.copyWithin((size+1)*pitch,size*pitch,(size+1)*pitch);
  markEdges(data,stride,0,0,size+1,size+1);
  const texture=new THREE.DataTexture(data,stride,stride);
  texture.name='terrain-ground-cover';
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.minFilter=texture.magFilter=THREE.LinearFilter;
  texture.generateMipmaps=false;
  texture.needsUpdate=true;
  return {source,texture};
}

function copySide({source,texture},dx,dy,otherSource) {
  const {size}=source, stride=size+2, {data}=texture.image;
  const next=otherSource??source, rgba=next.rgba;
  const x=dx<0?0:dx>0?size+1:1, y=dy<0?0:dy>0?size+1:1;
  // A missing neighbour repeats the resident edge instead of the opposite edge.
  const col=(otherSource?-dx:dx)>0?size-1:0, row=(otherSource?-dy:dy)>0?size-1:0;
  let index=row*size+col, at=(y*stride+x)*4;
  const count=dx&&dy?1:size, step=dx?size:1, pitch=dx?stride*4:4;
  let changed=false, labelsChanged=false;
  for(let i=0;i<count;i++,index+=step,at+=pitch){
    const sample=coverSample(next,index);
    if((data[at+3]&SAMPLE_MASK)!==sample){
      data[at+3]=sample;
      labelsChanged=true;
    }
    const rgb=index*4;
    if(data[at]!==rgba[rgb]||data[at+1]!==rgba[rgb+1]||data[at+2]!==rgba[rgb+2]){
      data[at]=rgba[rgb];
      data[at+1]=rgba[rgb+1];
      data[at+2]=rgba[rgb+2];
      changed=true;
    }
  }
  if(labelsChanged){
    // Only the halo and its immediate neighbours can lose flags. Include
    // one more row in the scan to restore flags from the unchanged interior.
    const left=dx>0?size:0, right=dx<0?1:size+1;
    const bottom=dy>0?size:0, top=dy<0?1:size+1;
    for(let j=bottom;j<=top;j++){
      let offset=(j*stride+left)*4+3;
      for(let i=left;i<=right;i++,offset+=4)data[offset]&=SAMPLE_MASK;
    }
    markEdges(data,stride,Math.max(0,left-1),Math.max(0,bottom-1),Math.min(size+1,right+1),Math.min(size+1,top+1));
  }
  return changed||labelsChanged;
}

/** One neighbour supplies one strip or a single diagonal corner. Offsets point
 * east and north, so row zero still means south in the texture. */
export function stitchGroundSide(tile,dx,dy,otherSource) {
  if(copySide(tile,dx,dy,otherSource))tile.texture.needsUpdate=true;
}

export function stitchGroundCover(tile,neighbour) {
  let changed=false;
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
    if((dx||dy)&&copySide(tile,dx,dy,neighbour(dx,dy)))changed=true;
  }
  if(changed)tile.texture.needsUpdate=true;
}
