import { DAY_SECONDS, NIGHT_SECONDS } from './shelter-state.mjs';

// Street, shop and apartment lights share a feeder per level-17 square.
// Adjacent squares use different circuits. Keys survive rebasing and LOD.
export function circuitIndex(id){
  if(!id||id.level<17)return 0;
  const scale=2**(id.level-17);
  return (Math.floor(id.x/scale)&1)+2*(Math.floor(id.y/scale)&1);
}

export function gridPower(seed,cycle,time){
  const grid=[1,1,1,1];
  const elapsed=time-DAY_SECONDS;
  if(elapsed<0||elapsed>=NIGHT_SECONDS)return grid;
  // Two rolling cuts, staggered between nights. Reconstruct from the
  // survival clock so a reload or rest never resets the event.
  const key=((seed>>>0)+Math.imul(cycle,17))>>>0;
  for(let i=0;i<2;i++){
    const t=elapsed-(21+key%27+129*i);
    if(t<0||t>=78)continue;
    const power=t<1.2 ? Math.max(0,1-t/.8)+.68*Math.max(0,1-Math.abs(t-.94)*9)
      : Math.max(0,(t-75)/3);
    grid[(key+3*i)%4]=power;
  }
  return grid;
}
