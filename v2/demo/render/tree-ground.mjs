import * as THREE from 'three';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { districtMapPoint } from './district-approaches.mjs';

// Only cells with trees need a mask. Store distance, not colour, so that
// the same planting pit can become a soft shadow on grass or soil on stone.
const SIZE=128;
export const treeGround=Symbol('ground around trunks');

export function treeContacts(packet,trees) {
  const {level,x,y}=packet.id, n=2**level;
  const contacts=[];
  for(const tree of trees){
    if(tree.variant==='scrub')continue;
    const [u,v]=districtMapPoint(packet,tree.position);
    const [east,south]=metricAt([u,v]);
    const radius=Math.min(1.16,Math.max(.63,.39*tree.radiusMeters));
    contacts.push({x:u*n-x,y:v*n-y,rx:radius*n/east,ry:radius*n/south});
  }
  return contacts;
}

// Rasterize in cell UV. Continue contacts over borders, including corners.
// Accumulate only the small bounding rectangle around each stem.
export function stampContacts(mask,contacts,east,south) {
  for(const tree of contacts){
    const cx=(tree.x-east)*SIZE-.5, cy=(1.-tree.y+south)*SIZE-.5;
    const rx=tree.rx*SIZE, ry=tree.ry*SIZE;
    const left=Math.max(0,Math.ceil(cx-rx*1.6)), right=Math.min(SIZE-1,Math.floor(cx+rx*1.6));
    const bottom=Math.max(0,Math.ceil(cy-ry*1.6)), top=Math.min(SIZE-1,Math.floor(cy+ry*1.6));
    if(left>right||bottom>top)continue;
    mask??=new Uint8Array(SIZE*SIZE);
    for(let row=bottom;row<=top;row++)for(let col=left;col<=right;col++){
      const dx=(col-cx)/rx,dy=(row-cy)/ry;
      const shade=Math.round(255-159*Math.sqrt(dx*dx+dy*dy));
      const index=row*SIZE+col;
      if(shade>mask[index])mask[index]=shade;
    }
  }
  return mask;
}

export function updateTreeMask(tile,mask) {
  const uniform=tile.trunks;
  if(!mask){
    uniform.value?.dispose();
    uniform.value=null;
    tile.hasTrunks.value=false;
    return;
  }
  if(!uniform.value){
    const texture=new THREE.DataTexture(mask,SIZE,SIZE,THREE.RedFormat);
    texture.name='tree-ground-contact';
    texture.magFilter=texture.minFilter=THREE.LinearFilter;
    uniform.value=texture;
  }else uniform.value.image.data=mask;
  uniform.value.needsUpdate=true;
  tile.hasTrunks.value=true;
}
