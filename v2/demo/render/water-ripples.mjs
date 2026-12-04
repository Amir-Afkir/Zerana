import * as THREE from 'three';
import { randomSample } from './tile-noise.mjs';

const SIZE=192;
const TAU=2*Math.PI;
export const WATER_RIPPLE_SCALE=Object.freeze({broad:.066,fine:.074,axisStretch:.28,mirror:.52});

export function mirrorRipplePadding(maxSlope){
  // Signed axis components are each bounded by one. The stretch matrix
  // has spectral norm at most 1 + axisStretch * sqrt(2).
  return maxSlope*(1+WATER_RIPPLE_SCALE.axisStretch*Math.SQRT2)*WATER_RIPPLE_SCALE.mirror+.0025;
}

function wavePackets(grid,wavelength,seed){
  const field=new Float32Array(SIZE*SIZE), spacing=SIZE/grid;
  for(let row=0;row<grid;row++)for(let col=0;col<grid;col++){
    const sample=offset=>randomSample(col,row,seed+offset);
    const centerX=(col+sample(1))*spacing, centerY=(row+sample(2))*spacing;
    const angle=TAU*sample(3), xDirection=Math.cos(angle), yDirection=Math.sin(angle);
    const period=wavelength*(.68+.72*sample(4));
    const crossCrest=period*(1.03+.48*sample(5));
    const alongCrest=period*(.94+.95*sample(6));
    const radius=Math.max(crossCrest,alongCrest), phase=TAU*sample(7);
    const amplitude=.23+.64*sample(8);
    for(let y=Math.floor(centerY-radius);y<=centerY+radius;y++){
      const offsetY=y-centerY, line=(y+SIZE)%SIZE*SIZE;
      for(let x=Math.floor(centerX-radius);x<=centerX+radius;x++){
        const offsetX=x-centerX;
        const across=offsetX*xDirection+offsetY*yDirection;
        const along=offsetY*xDirection-offsetX*yDirection;
        const envelope=1.-(across/crossCrest)**2-(along/alongCrest)**2;
        if(envelope>0)field[line+(x+SIZE)%SIZE]+=amplitude*envelope**2*Math.sin(TAU*across/period+phase);
      }
    }
  }
  return field;
}

/** Float height fields only exist during the bake. The texture stores their
 * two signed gradients, which can be filtered together as a pixel gets larger. */
export function createWaterRippleTexture(maxAnisotropy){
  const broad=wavePackets(8,18,37), fine=wavePackets(19,7,121);
  const data=new Uint8Array(SIZE*SIZE*4);
  let maxSlopeSquared=0;
  const encode=value=>Math.round(128+127*Math.max(-1,Math.min(1,value)));
  for(let row=0;row<SIZE;row++){
    const down=(row+SIZE-1)%SIZE*SIZE, up=(row+1)%SIZE*SIZE;
    const line=row*SIZE;
    for(let col=0;col<SIZE;col++){
      const left=line+(col+SIZE-1)%SIZE, right=line+(col+1)%SIZE;
      const offset=(line+col)*4;
      data[offset]=encode((broad[left]-broad[right])*.75);
      data[offset+1]=encode((broad[down+col]-broad[up+col])*.75);
      data[offset+2]=encode((fine[left]-fine[right])*.52);
      data[offset+3]=encode((fine[down+col]-fine[up+col])*.52);
      const x=(data[offset]-128)*WATER_RIPPLE_SCALE.broad;
      const y=(data[offset+1]-128)*WATER_RIPPLE_SCALE.broad;
      const combinedX=x+(data[offset+2]-128)*WATER_RIPPLE_SCALE.fine;
      const combinedY=y+(data[offset+3]-128)*WATER_RIPPLE_SCALE.fine;
      // Linear texture filtering and the shader's rotating blend preserve
      // this bound. Fine waves fade between the two tested endpoints.
      maxSlopeSquared=Math.max(maxSlopeSquared,x*x+y*y,combinedX*combinedX+combinedY*combinedY);
    }
  }
  const texture=new THREE.DataTexture(data,SIZE,SIZE);
  texture.name='procedural-water-slope';
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  texture.magFilter=THREE.LinearFilter;
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.anisotropy=Math.min(8,maxAnisotropy);
  texture.userData.mirrorRipplePadding=mirrorRipplePadding(Math.sqrt(maxSlopeSquared)*2/255);
  texture.generateMipmaps=true;
  texture.needsUpdate=true;
  return texture;
}
