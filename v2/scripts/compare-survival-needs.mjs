// Count prompts if the tester always eats and drinks at the warning.
// Fixed clock and supplies, not a real-time playthrough or a loot benchmark.
import {needs,live,thirstAfter} from '../demo/game/fieldwork.mjs';
import {weatherAt} from '../demo/game/weather.mjs';
import {DAY_SECONDS,NIGHT_SECONDS} from '../demo/game/shelter-state.mjs';

const previous=(v,dt,heat,run)=>Math.min(1,v+dt*(heat*(run?.012:.004)+.00074+(run?.00027:0)));
function attempts(drink,forced){
  const n=needs(),dt=.1,stats={drinks:0,meals:0,other:0};
  let water=0;
  for(let i=0;i<(forced?DAY_SECONDS:(DAY_SECONDS+NIGHT_SECONDS)*3)/dt;i++){
    const cycle=Math.floor(i*dt/(DAY_SECONDS+NIGHT_SECONDS));
    const time=i*dt-cycle*(DAY_SECONDS+NIGHT_SECONDS);
    const inside=time>=DAY_SECONDS;
    const weather=weatherAt(42,cycle,time,forced);
    const running=!inside&&(forced||time%60<20);
    const warning=live(n,dt,{inside,night:inside,safe:inside,driving:false,weather,running});
    if(warning){
      if(n.hunger>.68){stats.meals++;n.hunger=0;}
      else stats.other++;
    }
    water=drink(water,dt,inside?0:weather.heat,running);
    if(water>=.63){stats.drinks++;water=0;}
  }
  return stats;
}
for(const forced of [undefined,'heat','clear']){
  console.log(forced??'three cycles',{before:attempts(previous,forced),after:attempts(thirstAfter,forced)});
}
