// No wall clock and no escrow. Starting and cancelling an action changes no
// inventory. Completion checks the current stock, position and target again.
export const resources={
  water:'Eau',cannedFood:'Conserve',wood:'Planche',bandage:'Bandage',medicine:'Antidote',
  cloth:'Tissu',parts:'Pièces',cells:'Piles',fuel:'Carburant',seeds:'Graines',
};
const mass={water:.65,cannedFood:.36,wood:1.55,bandage:.05,medicine:.08,cloth:.12,parts:.45,cells:.18,fuel:1.27,seeds:.04};
export const loadKg=items=>Object.entries(mass).reduce((sum,[id,kg])=>sum+kg*(items[id]??0),0);
const clamp=v=>Math.min(1,Math.max(0,Number.isFinite(v)?v:0));
// Even in full heat a continuous sprint can reach the next district
// before thirst asks for a break. At rest the pressure is less severe.
export function thirstAfter(value,dt,heat,running){
  return clamp(value+dt*(heat*(running?.0021:.00095)+.00074+(running?.00027:0)));
}
export function needs(data){
  return Object.fromEntries(['hunger','sleep','cold','stress','wound'].map(k=>[k,clamp(data?.[k])]));
}
export function live(n,dt,{inside,driving,running,night,safe,weather,insulated=false}){
  const sheltered=inside||driving;
  const cold=sheltered?0:Math.min(1,weather.snow+.46*weather.rain+.15*weather.wind)*(insulated?.56:1);
  const old=condition(n);
  n.hunger=clamp(n.hunger+dt*(running?.00107:.00072));
  n.sleep=clamp(n.sleep+dt*(night&&safe?-.0028:running?.00099:.00068));
  n.cold=clamp(n.cold+(cold-n.cold)*dt*(sheltered?.055:.023));
  // A full night in the street crosses the warning threshold after
  // about four minutes. Enclosed cover slows the rise until secured.
  n.stress=clamp(n.stress+dt*(night&&!safe?(sheltered?.0014:.0032):-.009));
  n.wound=clamp(n.wound-dt*.00042);
  const next=condition(n);
  return old!==next?next:undefined;
}
// Use only events the survivor can perceive. An unseen, quiet target
// must never give away its position or proximity through the HUD.
export function alarmStress(n,kind,distance=0,muffled=false){
  if(!Number.isFinite(distance)||distance<0)return false;
  const summons=kind==='screamer';
  const power=kind==='breach'?.32:kind==='impact'?.075:summons?.24:.13;
  const range=summons?34:16;
  const gain=power*clamp(1-distance/range)*(muffled?.34:1);
  const old=n.stress;
  n.stress=clamp(old+gain);
  return old<=.76&&n.stress>.76;
}
export function condition(n){
  return n.wound>.58?'Blessure · utilise un bandage':n.cold>.62?'Froid · rentre à l’abri':
    n.hunger>.68?'Faim · mange une conserve':n.sleep>.76?'Sommeil · repose-toi au refuge':
    n.stress>.76?'Stress · mets-toi à couvert':'';
}
const recipes=[
  ['bandage','Coudre un bandage',{cloth:2},3],
  ['knit','Coudre un bonnet isolant',{cloth:2},4,'clothes'],
  ['harness','Coudre une sangle de portage',{cloth:2,parts:1},5,'clothes'],
  ['flashlight','Assembler une lampe torche',{parts:1,cells:1},5],
  ['repair','Réparer une vitre brisée',{wood:1,parts:1},4,'pane'],
  ['locker','Ajouter une étagère · 20 kg',{wood:2},5,'base'],
  ['cot','Installer un lit de camp',{wood:1,cloth:2},5,'base'],
  ['rain','Monter un récupérateur de pluie',{parts:1,cloth:1},6,'base'],
  ['lamp','Poser une veilleuse',{cells:1,parts:1},4,'base'],
  ['solar','Raccorder un panneau solaire',{parts:3,cells:1},8,'base'],
  ['alarm','Fabriquer un carillon d’alerte',{parts:1,wood:1},3,'base'],
  ['garden','Planter des légumes',{seeds:1,water:1},5,'base'],
  ['shutters','Protéger les fenêtres',{wood:2,parts:1},5,'base'],
  ['chair','Réparer la chaise',{parts:1},3,'chair'],
  ['rest','Reprendre son souffle',{},8,'base'],
  ['charge','Remplacer les piles',{cells:1},2,'base'],
  ['refuel','Ravitailler le véhicule',{fuel:1},4,'car'],
  ['service','Réviser le véhicule',{parts:1},5,'car'],
  ['battery','Remplacer la batterie',{cells:1,parts:1},5,'car'],
  ['tyre','Réparer les pneus',{parts:1},4,'car'],
  ['nap','Dormir dans le break',{},10,'car'],
];
export const crafts=Object.fromEntries(recipes.map(([id,label,cost,duration,where])=>[id,{id,label,cost,duration,where}]));
export const facilities=['locker','cot','rain','lamp','solar','alarm','garden','shutters'];
export function installations(raw){
  const data={};
  for(const id of facilities)if(raw?.[id]===true)data[id]=true;
  for(const id of ['water','charge','growth','wear'])data[id]=clamp(raw?.[id]);
  if(data.shutters){
    // Previous saves stored one durability for the entire house.
    data.wear=raw.wear===.5?.5:1;
    data.damage={};
    for(const [id,n] of Object.entries(raw.damage??{}).slice(0,16))
      if(id.length<=384&&/\/pane\/\d+\/\d+$/.test(id)&&(n===1||n===2))data.damage[id]=n;
  }
  return data;
}

export function remainingBoards(gear,id){
  return gear?.shutters?Math.max(0,Math.round(gear.wear*2)-(gear.damage?.[id]??0)):0;
}
export function accessible(recipe,ctx){
  const {base,pane,car,driving,safe}=ctx;
  const id=recipe.id;
  if(recipe.where==='clothes')return !driving&&!ctx.clothes?.[id];
  if(recipe.where==='base'){
    if(id==='shutters'&&base?.gear.shutters)return !driving&&
      (base.gear.wear<1||Object.keys(base.gear.damage??{}).length>0);
    if(id==='shutters'&&ctx.paneCount===0)return false;
    if(!base||driving||id!=='charge'&&base.gear[id])return false;
    if(id==='rest')return safe;
    if(id==='charge')return base.gear.lamp&&base.gear.charge<.9;
  }
  if(recipe.where==='chair')return !driving&&ctx.room!=null&&ctx.chair!=null;
  if(recipe.where==='pane')return !driving&&Boolean(pane);
  if(recipe.where==='car'){
    if(!car)return false;
    if(id==='nap')return car.pose.body==='estate'&&driving&&ctx.still;
    return !driving&&({refuel:car.fuel,service:car.condition,battery:car.battery,tyre:car.tyres})[id]<.99;
  }
  return !driving;
}
export function enough(recipe,items){
  return Object.entries(recipe.cost).every(([id,n])=>(items[id]??0)>=n);
}
export function begin(recipe,ctx,items){
  if(!recipe||!accessible(recipe,ctx)||!enough(recipe,items))return;
  return {id:recipe.id,origin:{...ctx.foot},room:ctx.room,chair:ctx.chair,base:ctx.base?.id,pane:ctx.pane,car:ctx.car?.id,
    duration:recipe.duration,left:recipe.duration};
}
export function complete(job,ctx,record){
  if(!job||job.closed||job.left>0)return false;
  job.closed=true;
  const recipe=crafts[job.id],items=record.inventory.items;
  if(!recipe||!accessible(recipe,ctx)||!enough(recipe,items))return false;
  const {id,where}=recipe;
  if(where==='base'&&job.base!==ctx.base?.id||where==='car'&&job.car!==ctx.car?.id)return false;
  if(where==='chair'&&(ctx.room!==job.room||ctx.chair!==job.chair||!ctx.fixChair?.()))return false;
  if(where==='pane'&&(job.pane!==ctx.pane||!ctx.fixPane?.(job.pane)))return false;
  if(where==='car'){
    const car=ctx.car;
    if(id==='refuel')car.fuel=clamp(car.fuel+.42);
    if(id==='service'){
      car.condition=clamp(car.condition+.52);
      ctx.state.journal.serviced=true;
    }
    if(id==='battery')car.battery=1;
    if(id==='tyre')car.tyres=1;
    if(id==='nap'){record.needs.sleep=0;record.needs.stress=0;}
  }else if(where==='base'){
    const gear=ctx.base.gear;
    if(id==='rest'){record.needs.sleep=clamp(record.needs.sleep-(gear.cot?1:ctx.seat?.75:.45));record.needs.stress=0;}
    else if(id==='charge')gear.charge=1;
    else{
      gear[id]=true;
      if(id==='lamp')gear.charge=1;
      if(id==='shutters'){gear.wear=1;gear.damage={};}
    }
  }else if(where==='clothes'){
    if(record.clothes?.[id])return false;
    (record.clothes??={})[id]='on';
  }else if(!where){
    if((items[id]??0)>=999)return false;
    items[id]=(items[id]??0)+1;
  }
  for(const [key,n] of Object.entries(recipe.cost))if(!(items[key]-=n))delete items[key];
  return true;
}
export function workTick(job,dt,foot){
  const p=job.origin;
  if(!foot||Math.hypot(p.xMeters-foot.xMeters,p.yMeters-foot.yMeters,p.zMeters-foot.zMeters)>.55)return 'cancel';
  job.left=Math.max(0,job.left-Math.min(.25,Math.max(dt,0)));
  return job.left===0?'done':'busy';
}
export const capacity=base=>base.gear.locker?32:12;
export function canStore(base,id,spent){
  return !!base&&Object.hasOwn(mass,id)&&(base.stock[id]??0)<999&&
    loadKg(base.stock)+mass[id]-(base.stock[spent]?mass[spent]:0)<=capacity(base)+1e-8;
}
export function tend(base,weather,daytime,dt){
  const {gear:g,stock}=base;
  if(g.lamp){
    g.charge=clamp(g.charge+dt*((g.solar&&daytime?.004*(1-weather.fog*.7-weather.rain*.26):0)-
      (!daytime||weather.blackout?.00185:0)));
  }
  if(g.rain)g.water=clamp(g.water+dt*weather.rain/80);
  if(g.garden&&daytime)g.growth=clamp(g.growth+dt*(.0011+.0017*weather.rain));
  const harvest=(meter,id)=>{
    if(g[meter]<1||(stock[id]??0)>=999||loadKg(stock)+mass[id]>capacity(base))return;
    stock[id]=(stock[id]??0)+1;
    g[meter]=0;
  };
  if(g.rain)harvest('water','water');
  if(g.garden)harvest('growth','cannedFood');
}
export function salvage(seed,room,slot,kind,program,day,visits){
  const types={
    cooler:['water','cannedFood','water','cannedFood'],
    sink:['water','cloth','seeds'],desk:['cells','parts','cloth'],dresser:['cloth','cloth','cells'],
    basin:['bandage','cloth','water'],linen:['cloth','cloth','bandage'],mailboxes:['seeds','cells'],
    schoolDesk:['cells','cloth','bandage'],cabinet:['medicine','bandage','cloth'],toolbox:['parts','fuel','cells'],
    workbench:['parts','parts','fuel'],counter:['cells','water','seeds'],shelving:['cannedFood','seeds','parts'],
  };
  const options=program==='industrial'&&['shelving','crate','box'].includes(kind)?
    ['wood','parts','wood','cloth']:types[kind];
  if(!options)return;
  let hash=seed^slot;
  for(const c of room+'/'+program)hash=Math.imul(hash^c.charCodeAt(0),16777619)>>>0;
  const depleted=Math.min(.48,.012*Math.max(0,day-1)+.004*visits);
  if((hash%100)<depleted*100)return;
  return options[(hash>>>12)%options.length];
}
