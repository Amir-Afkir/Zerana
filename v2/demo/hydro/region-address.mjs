import { cellId } from '../../src/geo/mercator-cell-scheme.ts';

const SOURCE_LEVEL=16;

export function hydroSourceRegion(id){
  const scale=2**(id.level-SOURCE_LEVEL);
  const x=Math.floor(id.x/scale),y=Math.floor(id.y/scale);
  return {id:cellId(SOURCE_LEVEL,x,y),key:`${SOURCE_LEVEL}/${x}/${y}`};
}

/** Project a 9×9 game window onto source regions without allocating game cells. */
export function hydroSourceHorizon(center, ahead) {
  const scale=2**(center.level-SOURCE_LEVEL), n=2**SOURCE_LEVEL;
  const y=Math.max(0,Math.min(n*scale-9,center.y-4));
  const regions=new Map();
  for(let row=Math.floor(y/scale);row<=Math.floor((y+8)/scale);row++)
    for(let col=Math.floor((center.x-4)/scale);col<=Math.floor((center.x+4)/scale);col++){
      const x=(col+n)%n,id=cellId(SOURCE_LEVEL,x,row),key=`${SOURCE_LEVEL}/${x}/${row}`;
      regions.set(key,{id,key});
    }
  const ordered=[];
  // The forecast is already ranked by the order in which rows enter view.
  for(const cell of [center,...ahead]){
    const {key}=hydroSourceRegion(cell),region=regions.get(key);
    if(region){ordered.push(region);regions.delete(key);}
  }
  const distance=({id})=>{
    const x=(id.x+.5)*scale-center.x-.5,dx=x-Math.round(x/(n*scale))*n*scale;
    return Math.hypot(dx,(id.y+.5)*scale-center.y-.5);
  };
  return [...ordered,...[...regions.values()].sort((a,b)=>distance(a)-distance(b))];
}
