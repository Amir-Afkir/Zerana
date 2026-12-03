import { cellId } from '../../src/geo/mercator-cell-scheme.ts';

const SOURCE_LEVEL=16;

export function hydroSourceRegion(id){
  const scale=2**(id.level-SOURCE_LEVEL);
  const x=Math.floor(id.x/scale),y=Math.floor(id.y/scale);
  return {id:cellId(SOURCE_LEVEL,x,y),key:`${SOURCE_LEVEL}/${x}/${y}`};
}
