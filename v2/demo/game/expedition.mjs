import {restoredSectors} from './sector-horde.mjs';
import {broadcast, chapter, emergencySupply, journal, listen} from './channel-seven.mjs';
import { resources, installations, canStore, remainingBoards, loadKg } from './fieldwork.mjs';
import { persistentKey } from '../buildings/persistent-key.mjs';

// Persistent world state. The same room key owns its supplies after unloading,
// even when the player establishes a different primary shelter.
export const GOODS=resources;
const count=(n,max=999)=>Number.isInteger(n)&&n>=0&&n<=max?n:0;
const validKey=id=>typeof id==='string'&&id.length>0&&id.length<=384&&!/[\x00-\x1f]/.test(id);
const oneOf=(n,list)=>list.includes(n)?n:undefined;
const distance=(a,b)=>Math.hypot(a.xMeters-b.xMeters,a.yMeters-b.yMeters,a.zMeters-b.zMeters);
function point(p){
  if(!p)return;
  const {xMeters,yMeters,zMeters}=p;
  if(![xMeters,yMeters,zMeters].every(Number.isFinite))return;
  const r=Math.hypot(xMeters,yMeters,zMeters);
  if(r>=6354000&&r<=6381000)return {xMeters,yMeters,zMeters};
}
// A shelf on the map is not evidence that the player can get to it.
// Remember a public desk only after a successful ground-floor search.
const venues=['school','hospital','hotel','office','pharmacy','market'];
function deskSite(site){
  const at=point(site?.at);
  if(!at||!validKey(site.room)||!venues.includes(site.venue)||
     !['schoolDesk','counter','desk'].includes(site.kind)||
     !Number.isInteger(site.item)||site.item<0||site.item>=4096)return;
  return {room:persistentKey(site.room),item:site.item,kind:site.kind,venue:site.venue,at};
}
export function rememberDesk(state,site){
  if(state.day>=10)return;
  const next=deskSite(site);
  if(!next)return;
  state.desks=[next,...state.desks.filter(d=>d.room!==next.room)].slice(0,8);
}
export function awaitingRegister(state){
  return state.day===10&&state.journal.received!==10&&!state.journal.done.includes(10)&&state.centre;
}
export function collectRegister(state,room,item,kind){
  const site=awaitingRegister(state);
  if(!site||site.room!==room||site.item!==item||site.kind!==kind)return false;
  state.journal.received=10;
  state.target=undefined;
  state.original=true;
  return true;
}
export function requestCopy(state,at,home){
  if(!awaitingRegister(state)||!point(at)||!point(home))return false;
  return listen(state,distance(at,home),false);
}
function quantities(stock){
  return Object.fromEntries(Object.keys(GOODS).filter(id=>count(stock?.[id])).map(id=>[id,stock[id]]));
}
function baseState(id,at,data){
  const curtains=Array.isArray(data?.curtains)?[...new Set(data.curtains.filter(s=>validKey(s)&&s.startsWith(id+'/pane/')).slice(0,16))]:[];
  return {id,at,curtains,gear:installations(data?.gear),stock:quantities(data?.stock),braces:count(data?.braces,6),meals:count(data?.meals,3)};
}

export function expeditionState(data){
  const bases=new Map();
  if(Array.isArray(data?.bases))for(const base of data.bases.slice(0,32)){
    const at=point(base?.at);
    if(validKey(base?.id)&&at)bases.set(persistentKey(base.id),baseState(persistentKey(base.id),at,base));
  }
  return {version:2,sectors:restoredSectors(data?.sectors),journal:journal(data?.journal),bases:[...bases.values()],day:count(data?.day,10000),
    hits:count(data?.hits),breaches:count(data?.breaches),glass:count(data?.glass),
    report:{hits:count(data?.report?.hits),breaches:count(data?.report?.breaches),glass:count(data?.report?.glass)},
    outing:point(data?.outing),target:point(data?.target),
    trail:Array.isArray(data?.trail)?data.trail.slice(-10).map(point).filter(Boolean):[],
    station:point(data?.station),
    desks:Array.isArray(data?.desks)?data.desks.slice(0,8).map(deskSite).filter(Boolean):[],
    centre:deskSite(data?.centre),original:data?.original===true,
    choice:oneOf(data?.choice,['food','wood']),signal:oneOf(data?.signal,['relay','cache']),
    found:data?.found===true,claimed:count(data?.claimed,10000),rested:count(data?.rested,10000)};
}

export function baseFor(state,id){
  return state.bases.find(b=>b.id===id);
}

export function registerBase(state,id,at){
  const saved=baseFor(state,id);
  if(saved)return saved;
  const position=point(at);
  if(!validKey(id)||!position||state.bases.length>=32)return;
  const base=baseState(id,position);
  state.bases.push(base);
  return base;
}

// Inventory can contain legacy stacks above 999. Allow taking from them,
// but never write an oversized stack into cargo or shelter storage.
export function transferable(from,to,id,limit=Infinity){
  if(!Object.hasOwn(GOODS,id)||!from||!to||from===to)return 0;
  const n=from[id],stored=to[id]??0;
  if(!Number.isSafeInteger(n)||n<1||!Number.isInteger(stored)||stored<0||stored>=999)return 0;
  const space=limit===Infinity?Infinity:Math.floor((limit-loadKg(to)+1e-8)/loadKg({[id]:1}));
  return space>0?Math.min(n,999-stored,space):0;
}

export function transfer(from,to,id,amount=1,limit=Infinity){
  // Recheck at activation. A stale UI cannot move a partial stack.
  if(!Number.isInteger(amount)||amount<1||amount>transferable(from,to,id,limit))return false;
  to[id]=(to[id]??0)+amount;
  from[id]-=amount;
  if(!from[id])delete from[id];
  return true;
}

export function advanceDay(state,day,primary){
  if(day<=state.day)return false;
  state.report={hits:state.hits,breaches:state.breaches,glass:state.glass};
  state.hits=state.breaches=state.glass=0;
  if(state.day&&day>3){
    if(chapter(day)?.[3]==='route'){
      const home=baseFor(state,primary)?.at;
      const candidates=state.trail.filter(p=>!home||distance(p,home)>17);
      // A stop used on foot can become a fictional evacuation rendezvous.
      // No claim about the use of the actual building is made.
      const pick=candidates.length?candidates[day%candidates.length]:state.outing;
      if(day===10){
        const choices=state.desks.filter(d=>d.room!==primary&&home&&distance(home,d.at)<350);
        state.centre=choices.sort((a,b)=>venues.indexOf(a.venue)-venues.indexOf(b.venue))[0];
        state.station=state.centre?.at??pick;
      }
      state.target=day===10?state.station:pick;
    }else state.target=undefined;
    if(state.journal.outcome==='beacon'&&day>30){
      const base=baseFor(state,primary)??state.bases.at(-1);
      const id=day%2?'water':'cannedFood';
      if(canStore(base,id))base.stock[id]=(base.stock[id]??0)+1;
    }
  }
  state.day=day;
  return true;
}

export function recordBreak(state,door){
  if(door.interior||!baseFor(state,door.building))return;
  const key=door.window?'glass':'breaches';
  state[key]=Math.min(999,state[key]+1);
}

export function damageSummary({hits,breaches,glass}){
  const parts=[];
  if(hits)parts.push(hits+(hits===1?' impact':' impacts'));
  if(breaches)parts.push(breaches+(breaches===1?' porte brisée':' portes brisées'));
  if(glass)parts.push(glass+(glass===1?' vitre brisée':' vitres brisées'));
  return parts.join(' · ')||'Aucun impact signalé';
}

export function takeImpact(state,building,pane){
  const base=baseFor(state,building);
  if(!base)return false;
  if(pane!==undefined&&(!validKey(pane)||!pane.startsWith(building+'/pane/')||!/\/pane\/\d+\/\d+$/.test(pane)))return false;
  state.hits=Math.min(999,state.hits+1);
  if(pane!==undefined){
    if(!remainingBoards(base.gear,pane))return false;
    const damage=base.gear.damage??={};
    damage[pane]=(damage[pane]??0)+1;
    return true;
  }
  if(!base.braces)return false;
  base.braces--;
  return true;
}

// The transmitter is on a route actually covered by the player. A signal
// can also be acquired on a new route if the previous street is now blocked.
export function survey(state,day,at,home,walking=true){
  if(!home||!at||day<2)return false;
  const range=distance(at,home);
  if(walking&&range>18&&range<140&&state.trail.length<10&&state.trail.every(p=>distance(p,at)>19)){
    const stop=point(at);
    if(stop)state.trail.push(stop);
  }
  if(day>3){
    if(awaitingRegister(state))return false;
    if(listen(state,range,state.target&&distance(state.target,at)<5)){
      if(day===10&&walking)state.station=point(at);
      return true;
    }
    if(walking&&range>=21&&range<95&&(!state.outing||distance(state.outing,at)>27))state.outing=point(at);
    return false;
  }
  if(walking&&day===2&&range>=18&&range<=90&&(!state.outing||range>distance(state.outing,home)+5)){
    state.outing=point(at);
  }
  if(day>=3&&!state.signal&&!state.found){
    state.target??=state.outing;
    if((state.target&&distance(state.target,at)<5)||range>=45){
      state.found=true;
      state.target=undefined;
      return true;
    }
  }
  return false;
}

export function dailyCache(state,day,at,home,id,items){
  if(day<2||state.claimed>=day||!at||!home||distance(at,home)<18||
     !Object.hasOwn(GOODS,id)||!['wood','cannedFood','water',emergencySupply(day)].includes(id)||(items[id]??0)>=999)return false;
  state.claimed=day;
  items[id]=(items[id]??0)+1;
  return true;
}

export function improve(state,base,kind){
  if(!base||state.day<2)return false;
  const id=kind==='wood'?'wood':kind==='food'?'cannedFood':null;
  if(!id||!base.stock[id]||(id==='wood'?base.braces>=6:base.meals>=3))return false;
  if(--base.stock[id]===0)delete base.stock[id];
  if(id==='wood')base.braces=Math.min(6,base.braces+3);
  else base.meals++;
  state.choice??=kind;
  return true;
}

export function tune(state,base,choice){
  if(!base||!state.found||state.signal||state.day<3||!['relay','cache'].includes(choice))return false;
  if(choice==='cache'&&!canStore(base,'medicine'))return false;
  state.signal=choice;
  if(choice==='cache')base.stock.medicine=(base.stock.medicine??0)+1;
  return true;
}

export function radioBrief(state,home,at,items){
  if(!home||state.day<2)return;
  const base=baseFor(state,home);
  const local=at===home;
  if(state.day>3)return broadcast(state,base,items,local,GOODS);
  if(!state.choice&&state.day===2){
    const ready=items.wood||items.cannedFood||base?.stock.wood||base?.stock.cannedFood;
    return {title:'Les réserves',voice:'On est encore là. Pour la prochaine, mets de côté de quoi manger ou cale les accès.',
      objective:ready?(local?'Ouvre le sac, dépose une planche ou une conserve puis améliore le refuge.':'Rapporte une planche ou une conserve au refuge.'):
        'Fouille une autre maison ou pars à 18 m du refuge et ouvre le sac pour récupérer un colis.'};
  }
  if(state.day===2)return {title:'Avant la deuxième nuit',voice:'J’ai entendu trois notes sur le canal 7. Demain, retourne sur tes pas.',
    objective:'Prépare la nuit. Explore les rues pour repérer un point d’écoute.'};
  if(!state.signal)return {title:'Trois notes',voice:'Je reconnais ce signal. C’est le relais des équipes de secours. Trouve un point dégagé.',
    objective:state.found?(local?'Ouvre le sac pour décoder le signal de Nadir.':'Signal capté. Rentre au refuge pour le décoder.'):
      state.target?'Rejoins le losange bleu ou éloigne-toi de 45 m du refuge à ciel ouvert.':'Sors à pied ou en voiture à 45 m du refuge pour capter le signal.'};
  return {title:'Canal 7',voice:'Le message parle d’un dispensaire. Les pharmacies ont encore des réserves.',
    objective:'Cherche un antidote et ramène-le au refuge.'};
}
