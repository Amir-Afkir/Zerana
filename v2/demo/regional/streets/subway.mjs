import { stairs } from './subway-points.mjs';

export const subwayCredit='MTA · Subway Entrances and Exits 2024';
export function streetStairs({level,x,y}){
  if(level<16)return [];
  const scale=2**(level-16),step=2**(31-level);
  const rows=stairs[Math.floor(x/scale)+'/'+Math.floor(y/scale)]??[];
  return rows.filter(([u,v])=>Math.floor(u/step)===x&&Math.floor(v/step)===y)
    .map(([u,v])=>[u/2**31,v/2**31]);
}
