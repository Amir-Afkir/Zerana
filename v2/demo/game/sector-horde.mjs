// One count per mobile sector. A local encounter leases a member until
// killed or returned. Positions stay in ECEF even when rendering rebases.
const sq=(a,b)=>(a.xMeters-b.xMeters)**2+(a.yMeters-b.yMeters)**2+(a.zMeters-b.zMeters)**2;
const vector=p=>p&&[p.xMeters,p.yMeters,p.zMeters].every(Number.isFinite)&&
  Math.abs(Math.hypot(p.xMeters,p.yMeters,p.zMeters)-6370000)<35000;
const point=p=>({xMeters:p.xMeters,yMeters:p.yMeters,zMeters:p.zMeters});
const axes=['xMeters','yMeters','zMeters'];
const count=n=>Number.isSafeInteger(n)&&n>=0&&n<=72;
export function restoredSectors(data){
  if(!Number.isInteger(data?.day)||data.day<1||data.day>10000||!Array.isArray(data.groups)||data.groups.length!==4)return;
  if(data.groups.some(g=>!vector(g?.at)||!count(g.left)||!count(g.initial)||g.left>g.initial))return;
  return {day:data.day,groups:data.groups.map(({at,left,initial})=>({at:point(at),left,initial}))};
}
export function hordeSize(day,outcome){
  const wave=day%7===0||day===22;
  return Math.max(12,(wave?38:18)+Math.min(14,Math.floor(day/2))+(outcome==='beacon'?8:outcome==='silence'?-6:0));
}
export function archetype(day,index){
  if(day<3)return ['sleeper','walker','runner'][index%3];
  const order=['sleeper','walker','runner','screamer','walker','crawler','runner','stalker','walker','brute'];
  return order[index%(day<5?6:day<7?8:10)];
}
export class Sectors{
  constructor(day,at,outcome,saved){
    this.day=day;
    const total=hordeSize(day,outcome);
    const radial=Math.hypot(at.xMeters,at.yMeters)||1;
    const east=[-at.yMeters/radial,at.xMeters/radial,0];
    const r=Math.hypot(at.xMeters,at.yMeters,at.zMeters);
    const north=[-east[1]*at.zMeters/r,east[0]*at.zMeters/r,radial/r];
    this.groups=(saved?.day===day?restoredSectors(saved)?.groups:null)??Array.from({length:4},(_,i)=>{
      const angle=day*2.39+i*Math.PI/2,range=[14,40,74,108][i];
      const pos=point(at);
      axes.forEach((key,k)=>pos[key]+=range*(Math.cos(angle)*east[k]+Math.sin(angle)*north[k]));
      const initial=Math.floor(total/4)+(i<total%4?1:0);
      return {at:pos,initial,left:initial};
    });
    this.busy=[0,0,0,0];
    this.wait=0;
  }
  tick(dt,player){
    this.wait+=dt;
    if(this.wait<1)return;
    for(const g of this.groups){
      const meters=Math.sqrt(sq(g.at,player));
      if(!g.left||meters<15)continue;
      const ratio=Math.min(1,this.wait*(this.day%7===0?2.45:1.04)/meters);
      for(const key of axes)g.at[key]+=(player[key]-g.at[key])*ratio;
    }
    this.wait=0;
  }
  take(player,range=54){
    let best=-1,dist=range*range;
    this.groups.forEach((g,i)=>{
      if(g.left<=this.busy[i])return;
      const d=sq(g.at,player);
      if(d<dist){best=i;dist=d;}
    });
    if(best<0)return;
    this.busy[best]++;
    return {sector:best};
  }
  release(ticket,dead=false,at){
    if(!ticket||ticket.closed)return;
    ticket.closed=true;
    const i=ticket.sector;
    this.busy[i]--;
    if(dead)this.groups[i].left--;
    else if(vector(at)&&!this.busy[i])this.groups[i].at=point(at);
  }
  snapshot(){return restoredSectors(this);}
}
