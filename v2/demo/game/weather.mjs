import { gridPower } from './power-grid.mjs';

// Fixed-duration fronts follow the survival clock, including rest and resume.
// Weather names are also usable by the renderer's comparison harness.
const fronts={
  clear:[0,0,.10,0,0], breeze:[0,0,.86,0,0], haze:[0,.81,.21,0,0],
  drizzle:[.34,.16,.29,0,0], rain:[.86,.42,.55,0,0], storm:[1,.64,.92,0,0],
  heat:[0,.07,.07,1,0], snow:[0,.56,.45,0,1],
};
const sequences=[
  ['clear','breeze','drizzle','rain','storm','rain','haze','clear'],
  ['clear','heat','heat','breeze','clear','haze','drizzle','clear'],
  ['clear','haze','snow','snow','snow','haze','breeze','clear'],
];
const smooth=t=>t<=0?0:t>=1?1:t*t*(3-2*t);
export function weatherAt(seed,cycle,time,forced){
  const front=sequences[((seed>>>0)+cycle)%sequences.length];
  const i=Math.min(7,Math.max(0,Math.floor(time/100)));
  const override=Object.hasOwn(fronts,forced)?forced:null;
  const name=override??front[i],prior=override??front[Math.max(0,i-1)];
  const blend=smooth((time-100*i)/28);
  const a=fronts[prior],b=fronts[name];
  const [rain,fog,wind,heat,snow]=b.map((v,k)=>a[k]+(v-a[k])*blend);
  const wet=Math.max(rain,a[0]*(1-smooth((time-100*i)/80)));
  const phase=(time+(seed>>>0)%17)%21;
  const flash=name==='storm'?rain*(1-smooth(phase/.48)):0;
  return {name,rain,fog,wind,heat,snow,wet,flash,grid:gridPower(seed,cycle,time),
    grip:1-.24*wet-.43*snow,hearing:1-.48*rain-.16*snow,thunder:name==='storm'&&phase>1.3&&phase<2};
}
