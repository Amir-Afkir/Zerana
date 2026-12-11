export const CONTRACTS = Object.freeze({
  courier:{label:'Livraison express',description:'Charge le colis, puis dépose-le à l’autre bout du quartier.',vehicle:true,
    distance:175,stops:2,seconds:108,reward:145,radius:8,stop:true},
  sprint:{label:'Chrono de quartier',description:'Enchaîne les balises au volant avant la fin du chrono.',vehicle:true,
    distance:235,stops:5,seconds:80,reward:220,radius:8},
  pickup:{label:'Collecte des ateliers',description:'Récupère les sacs des ateliers à pied, dans l’ordre.',vehicle:false,
    distance:120,stops:3,seconds:105,reward:95,radius:5},
  taxi:{label:'Taxi du quartier',description:'Prends un passager au bord de la rue et dépose-le à destination.',vehicle:true,
    distance:265,approach:30,stops:2,seconds:125,reward:170,radius:8,stop:true},
  rally:{label:'Défi de la Loire',description:'Traverse le quartier au volant en validant les sept balises.',vehicle:true,
    distance:380,stops:7,seconds:105,reward:550,radius:9},
});

export const GARAGE = Object.freeze({
  elan:{label:'Élan',detail:'Compacte · bonne en ville',body:'hatchback',seed:42,price:0,drive:'standard'},
  traverse:{label:'Traverse',detail:'Break · stable et plein de couple',body:'estate',seed:77,price:240,drive:'touring'},
  aster:{label:'Aster',detail:'Compacte sport · accélération vive',body:'hatchback',seed:14,price:510,drive:'sport'},
});

const count=(value,max=99999)=>Number.isInteger(value)&&value>=0?Math.min(value,max):0;
const finite=(value,min,max)=>Number.isFinite(value)&&value>=min&&value<=max;
const point=value=>Array.isArray(value)&&value.length===2&&value.every(n=>finite(n,0,1));
const has=(record,key)=>typeof key==='string'&&Object.hasOwn(record,key);
export const rallyUnlocked=state=>state.jobs>=3&&state.hunts>=1&&state.owned.length>=2;

function normalizeActive(raw) {
  const {kind,gates,route,index,remaining,meters,bumps}=raw??{};
  if(!has(CONTRACTS,kind)||!Array.isArray(gates)||gates.length!==CONTRACTS[kind].stops||!gates.every(point)||
    !Array.isArray(route)||route.length<2||route.length>160||!route.every(point)||
    !Number.isInteger(index)||index<0||index>=gates.length||!finite(remaining,0,CONTRACTS[kind].seconds)||
    !Number.isInteger(meters)||!finite(meters,1,1000))return undefined;
  return {kind,gates:gates.map(p=>[...p]),route:route.map(p=>[...p]),index,remaining,meters,
    ...(kind==='taxi'?{bumps:count(bumps,50)}:{})};
}

export function normalizeCareer(saved) {
  const owned=['elan',...Object.keys(GARAGE).filter(key=>key!=='elan'&&Array.isArray(saved?.owned)&&saved.owned.includes(key))];
  const active=normalizeActive(saved?.active);
  return {credits:saved?count(saved.credits,999999):75,reputation:count(saved?.reputation),jobs:count(saved?.jobs),
    kills:count(saved?.kills),hunts:count(saved?.hunts),bestStreak:count(saved?.bestStreak),
    nightCycle:count(saved?.nightCycle),nightKills:count(saved?.nightKills,999),
    owned,ride:owned.includes(saved?.ride)?saved.ride:'elan',finished:saved?.finished===true,
    camera:saved?.camera==='first'?'first':'third',...(active?{active}:{})};
}

export class CityCareer {
  constructor(saved) { this.state=normalizeCareer(saved); }

  start(kind,plan) {
    if(!has(CONTRACTS,kind)||this.state.active||kind==='rally'&&!rallyUnlocked(this.state))return false;
    const active=normalizeActive({...plan,kind,index:0,remaining:CONTRACTS[kind].seconds});
    if(!active)return false;
    this.state.active=active;
    return true;
  }

  cancel() { delete this.state.active; }

  reward(amount,reputation) {
    this.state.credits=count(this.state.credits+amount,999999);
    this.state.reputation=count(this.state.reputation+reputation);
  }

  tick(dt,{phase,distance,driving,speed}) {
    const active=this.state.active;
    if(!active||phase==='night')return null;
    const contract=CONTRACTS[active.kind];
    active.remaining=Math.max(0,active.remaining-Math.min(.25,Math.max(0,dt||0)));
    if(!active.remaining){this.cancel();return {expired:true};}
    if(distance>contract.radius||contract.vehicle!==driving||contract.stop&&speed>11)return null;
    active.index++;
    if(active.index<active.gates.length)return {passed:active.index};
    const bonus=active.kind==='taxi' ? (active.bumps===0?45:0) :
      active.remaining>contract.seconds*.45 ? Math.round(contract.reward*.20) : 0;
    this.reward(contract.reward+bonus,contract.vehicle?2:1);
    this.state.jobs=count(this.state.jobs+1);
    if(active.kind==='rally')this.state.finished=true;
    this.cancel();
    return {earned:contract.reward+bonus,bonus};
  }

  bumpPassenger() {
    const active=this.state.active;
    if(active?.kind!=='taxi'||active.index<1)return false;
    active.bumps=count(active.bumps+1,50);
    return active.bumps===1;
  }

  hunt(cycle) {
    if(cycle!==this.state.nightCycle){
      this.state.nightCycle=cycle;
      this.state.nightKills=0;
    }
    this.state.kills=count(this.state.kills+1);
    this.state.nightKills=count(this.state.nightKills+1,999);
    this.state.bestStreak=Math.max(this.state.bestStreak,this.state.nightKills);
    const bonus=this.state.nightKills%3===0?135:0;
    if(bonus)this.state.hunts=count(this.state.hunts+1);
    this.reward(45+bonus,bonus?3:1);
    return {earned:45+bonus,bonus};
  }

  garage(choice) {
    if(!has(GARAGE,choice))return false;
    if(!this.state.owned.includes(choice)){
      if(this.state.credits<GARAGE[choice].price)return false;
      this.state.credits-=GARAGE[choice].price;
      this.state.owned.push(choice);
    }
    this.state.ride=choice;
    return true;
  }

  snapshot() { return normalizeCareer(this.state); }
}
