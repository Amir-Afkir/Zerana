const LEVELS=[
  {name:'high',width:96,rows:60,samples:4},
  {name:'balanced',width:72,rows:45,samples:4},
  {name:'economy',width:48,rows:30,samples:3},
];

const WINDOW_FRAMES=36;

/** Ignore isolated slow frames and recover more slowly than we degrade. */
export class RadianceQuality {
  constructor(fixed){
    this.level=0;
    this.fixed=LEVELS.findIndex(level=>level.name===fixed);
    if(this.fixed>=0)this.level=this.fixed;
    this.clear();
  }

  get settings(){return LEVELS[this.level];}

  clear(){
    this.frames=[];
    this.slow=0;
    this.fast=0;
    this.lastChange=-Infinity;
  }

  observe(ms,now){
    if(this.fixed>=0||!Number.isFinite(ms)||ms<4||ms>180)return false;
    this.frames.push(ms);
    if(this.frames.length<WINDOW_FRAMES)return false;
    this.frames.sort((a,b)=>a-b);
    const p90=this.frames[Math.ceil(.9*WINDOW_FRAMES)-1];
    this.frames.length=0;
    this.slow=p90>=27?this.slow+1:0;
    this.fast=p90<=19?this.fast+1:0;
    if(now-this.lastChange<2200)return false;
    const next=this.slow>=2?Math.min(LEVELS.length-1,this.level+1):this.fast>=5?Math.max(0,this.level-1):this.level;
    if(next===this.level)return false;
    this.level=next;
    this.lastChange=now;
    this.slow=0;
    this.fast=0;
    return true;
  }
}
