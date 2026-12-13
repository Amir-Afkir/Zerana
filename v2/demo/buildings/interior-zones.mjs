// Furniture and partitions are fictional. Coordinates are metres in the door
// frame. Build a floor only once its actual slab and stair routes are known.
import { PLAYER } from '../../src/runtime/metric-player.ts';
import { SLAB_DEPTH } from '../../src/generation/buildings/storeys.ts';
import { splitStoreyStep } from '../../src/generation/buildings/storey-step.ts';
import { roofEquipment, roofPad } from './refuge-equipment.mjs';
import { PROP } from './shelter-layout.mjs';

const radius=PLAYER.radiusMeters;
const programs={
  apartment:[['Cuisine','sink','cooler'],['Séjour','sofa','desk'],['Chambre','bed','dresser'],['Sanitaires','basin','linen']],
  school:[['Infirmerie','cabinet','bed'],['Cantine','cooler','sink'],['Classe','blackboard','schoolDesk'],['Sanitaires','basin','linen']],
  hospital:[['Urgences','bed','cabinet'],['Soins','sink','cabinet'],['Chambre','bed','dresser'],['Accueil','desk','keys']],
  hotel:[['Chambre','bed','dresser'],['Lingerie','linen','sink'],['Chambre','bed','desk'],['Sanitaires','basin','linen']],
  market:[['Réserve','shelving','cooler'],['Caisse','counter','desk'],['Épicerie','shelving','shelving'],['Frais','cooler','sink']],
  pharmacy:[['Réserve','cabinet','cooler'],['Consultation','desk','cabinet'],['Accueil','counter','shelving'],['Soins','sink','cabinet']],
  office:[['Archives','shelving','dresser'],['Réunion','desk','pinboard'],['Bureau','desk','desk'],['Accueil','counter','keys']],
  industrial:[['Atelier','workbench','toolbox'],['Expédition','shelving','desk'],
    ['Stock','shelving','shelving'],['Vestiaire','basin','linen']],
  parking:[['Atelier','workbench','toolbox'],['Local technique','shelving','toolbox']],
};
const pairs=([a,b,c,d])=>[[a,b],[a,d],[c,d],[c,b]];
const bounds=points=>{
  const x=points.map(p=>p[0]),z=points.map(p=>p[1]);
  return [Math.min(...x),Math.min(...z),Math.max(...x),Math.max(...z)];
};
const overlaps=([a,b,c,d],[x,z,u,v],margin=0)=>x<c+margin&&u>a-margin&&z<d+margin&&v>b-margin;
const rect=(x,z,w,d)=>[x-w/2,z-d/2,x+w/2,z+d/2];
function intersects([x,z],[u,v],[a,b,c,d]){
  let lo=0,hi=1;
  for(const [p,q,left,right] of [[x,u,a,c],[z,v,b,d]]){
    const len=q-p;
    if(Math.abs(len)<1e-8){
      if(p<left||p>right)return false;
    }else{
      const t=(left-p)/len,s=(right-p)/len;
      lo=Math.max(lo,Math.min(t,s));
      hi=Math.min(hi,Math.max(t,s));
      if(lo>hi)return false;
    }
  }
  return true;
}
function frame({hinge,dx,dz,width}){
  const u=hinge[0]+dx*width/2,v=hinge[2]+dz*width/2;
  const local=([x,,z])=>[(x-u)*dx+(z-v)*dz,(z-v)*dx-(x-u)*dz];
  const world=(x,y,z)=>[u+dx*x-dz*z,y,v+dz*x+dx*z];
  return {local,world};
}
export function floorHeights(plan){
  if(plan.cellarAccess)return [plan.floor,plan.cellarAccess.height];
  return [plan.floor,...(plan.room?.interior.stairs?.routes??[]).map(route=>route.at(-1)[1])];
}

// A padded raster guarantees that a four-connected path also has room for
// the swept player capsule between samples. No grid can extend past a slab.
function raster(rings,origin){
  const [a,b,c,d]=bounds(rings[0]);
  // A school entrance may be close to one end of a 60 m wing. Cover all
  // its exits, even on the opposite side. Bound the total raster work on
  // exceptional footprints without changing sampling on ordinary houses.
  const extent=Math.max(40,Math.min(126,Math.ceil(Math.max(c-a,d-b))+1));
  const x0=Math.max(Math.floor(a),Math.min(Math.floor(c-extent+1),Math.floor(origin[0]-extent/2)));
  const z0=Math.max(Math.floor(b),Math.min(Math.floor(d-extent+1),Math.floor(origin[1]-extent/2)));
  const step=Math.max(.25,Math.sqrt(Math.min(c-x0,extent)*Math.min(d-z0,extent)/30000));
  const edgeRadius=Math.hypot(radius,step/2)+.012;
  const w=Math.ceil((Math.min(c,x0+extent)-x0)/step)+3,h=Math.ceil((Math.min(d,z0+extent)-z0)/step)+3;
  const n=w*h,solid=new Uint8Array(n).fill(1),queue=new Int32Array(n);
  const xy=i=>[x0+(i%w-1)*step,z0+(Math.floor(i/w)-1)*step];
  const edges=rings.flatMap(ring=>ring.map((p,i)=>[p,ring[(i+1)%ring.length]]));
  const inside=(x,z)=>{
    let ok=false;
    for(const [[a,b],[c,d]] of edges)if((b>z)!==(d>z)&&x<a+(z-b)*(c-a)/(d-b))ok=!ok;
    return ok;
  };
  const fits=([a,b,c,d],gap)=>{
    if(a<x0||b<z0||c>x0+extent||d>z0+extent||!inside((a+c)/2,(b+d)/2))return false;
    const padded=[a-gap,b-gap,c+gap,d+gap];
    return !edges.some(([p,q])=>intersects(p,q,padded));
  };
  function visit([a,b,c,d],fn){
    const l=Math.max(1,1+Math.ceil((a-x0)/step)),r=Math.min(w-2,1+Math.floor((c-x0)/step));
    const top=Math.max(1,1+Math.ceil((b-z0)/step)),end=Math.min(h-2,1+Math.floor((d-z0)/step));
    for(let k=top;k<=end;k++)for(let j=l;j<=r;j++)fn(k*w+j,x0+(j-1)*step,z0+(k-1)*step);
  }
  for(let k=1;k<h-1;k++){
    const z=z0+(k-1)*step,cuts=[];
    for(const [[a,b],[c,d]] of edges)if((b>z)!==(d>z))cuts.push(a+(z-b)*(c-a)/(d-b));
    cuts.sort((a,b)=>a-b);
    for(let j=0;j+1<cuts.length;j+=2){
      const start=Math.max(1,Math.ceil((cuts[j]-x0)/step)+1),end=Math.min(w-1,Math.ceil((cuts[j+1]-x0)/step)+1);
      if(end>start)solid.fill(0,k*w+start,k*w+end);
    }
  }
  for(const [[a,b],[c,d]] of edges){
    const dx=c-a,dz=d-b,den=dx*dx+dz*dz||1,r=edgeRadius;
    visit([Math.min(a,c)-r,Math.min(b,d)-r,Math.max(a,c)+r,Math.max(b,d)+r],(i,x,z)=>{
      const t=Math.max(0,Math.min(1,((x-a)*dx+(z-b)*dz)/den));
      if((x-a-t*dx)**2+(z-b-t*dz)**2<r*r)solid[i]=1;
    });
  }
  const mask=solid.slice(),prev=new Int32Array(n);
  function block([a,b,c,d]){
    const r=edgeRadius;
    visit([a-r,b-r,c+r,d+r],(i,x,z)=>{
      if(Math.max(0,a-x,x-c)**2+Math.max(0,b-z,z-d)**2<=r*r)mask[i]=1;
    });
  }
  function nearest([x,z],range=.7,connected=false){
    let best=-1,dist=range*range;
    visit([x-range,z-range,x+range,z+range],(i,u,v)=>{
      const dd=(x-u)**2+(z-v)**2;
      if(dd<=dist&&!mask[i]&&(!connected||prev[i]>=0)){best=i;dist=dd;}
    });
    return best;
  }
  function flood(start){
    prev.fill(-1);
    if(start<0)return false;
    queue[0]=start;prev[start]=start;
    let tail=1;
    for(let k=0;k<tail;k++){
      const i=queue[k];
      // The solid border guards all four reads. Preserve tie-breaking
      // order when two shortest paths through furniture have equal cost.
      if(!mask[i+1]&&prev[i+1]<0){prev[i+1]=i;queue[tail++]=i+1;}
      if(!mask[i-1]&&prev[i-1]<0){prev[i-1]=i;queue[tail++]=i-1;}
      if(!mask[i+w]&&prev[i+w]<0){prev[i+w]=i;queue[tail++]=i+w;}
      if(!mask[i-w]&&prev[i-w]<0){prev[i-w]=i;queue[tail++]=i-w;}
    }
    return true;
  }
  let goal;
  function check(boxes,targets){
    goal=undefined;
    mask.set(solid);
    boxes.forEach(block);
    // A disconnected or buried target can reject a placement before
    // touching the full floor. Only the connected component counts.
    for(const [point,range] of targets)if(nearest(point,range)<0)return false;
    return flood(nearest(origin))&&targets.every(([point,range])=>nearest(point,range,true)>=0);
  }
  function guide(start,end){
    const from=nearest(start),to=nearest(end,1);
    if(from<0||to<0||from===to)return;
    if(to!==goal){flood(to);goal=to;}
    if(prev[from]<0)return;
    let i=prev[from];
    const delta=i-from;
    for(let k=0;k<4&&i!==to&&prev[i]-i===delta;k++)i=prev[i];
    return xy(i);
  }
  // Summed-area table of forbidden capsule centres, built only for
  // large venues. Interior candidates can reject empty streets, holes and
  // occupied areas in constant time before exact segment checks.
  function clearance(boxes,targets){
    if(!check(boxes,targets))return ()=>false;
    const prefix=new Uint32Array(n);
    for(let i=0;i<n;i++){
      const left=i%w?prefix[i-1]:0;
      prefix[i]=left+(i>=w?prefix[i-w]:0)-(i>w&&i%w?prefix[i-w-1]:0)+Number(mask[i]||prev[i]<0);
    }
    return ([a,b,c,d])=>{
      const l=Math.floor((a-x0)/step),r=1+Math.ceil((c-x0)/step);
      const t=Math.floor((b-z0)/step),end=1+Math.ceil((d-z0)/step);
      if(l<0||t<0||r>=w||end>=h)return false;
      return prefix[end*w+r]-prefix[t*w+r]-prefix[end*w+l]+prefix[t*w+l]===0;
    };
  }
  // Even on the largest sites the nearest sample of an unobstructed
  // point can be half a grid diagonal away. Keep capsule padding intact.
  return {fits,check,guide,edges,clearance,sampleRadius:Math.SQRT1_2*step+.01};
}

// Restoring a checkpoint needs a complete floor immediately. Approaching
// from outside can spread the identical calculation over several frames.
export function planZones(...args){
  const task=stageZones(...args);
  let result;
  do result=task.next();while(!result.done);
  return result.value;
}

export function* stageZones(plan,doors,level,existing=[],allowStudios=true,options={}){
  const heights=floorHeights(plan),y=heights[level];
  if(y===undefined)return;
  const {building,room,shelter}=plan;
  const cellar=level===1&&plan.cellarAccess;
  const top=cellar?plan.floor-SLAB_DEPTH:level===0?plan.ceiling:level+1<heights.length?heights[level+1]-SLAB_DEPTH:plan.interiorTop;
  if(top-y<PLAYER.heightMeters+.06)return;
  const {local,world}=frame(plan);
  const route=room?.interior.stairs?.routes??[];
  const stepUp=building.storeyStep&&y>=building.baseY+building.storeyStep.height-.08;
  const rings=(cellar?[cellar.ring]:stepUp?[splitStoreyStep(building.outer,building.storeyStep).upper.ring]:[building.outer,...building.holes]).map(r=>r.map(local));
  const origin=level?local(cellar?route[0][0]:route[level-1].at(-1)):[0,.8];
  const nav=raster(rings,origin);
  yield;
  const parking=[],reserved=[],targets=[[origin,.58]],fixed=[],items=[],zones=[];
  const ramp=level<2&&plan.parkingRamp;
  if(ramp){
    const {half,start,end,lane}=ramp;
    reserved.push(lane);
    fixed.push([-half,start,half,end]);
    const area=level?[ -1.18,end+1.15,1.18,end+6.03 ]:[-half,start,half,end];
    if(level){
      parking.push({area,position:world(0,y+.006,end+3.59),yaw:shelter.azimuth});
      targets.push([[0,end+3.59],.56]);
    }
    zones.push({id:level+'/lane',label:level?'Parking · étage 1':'Rampe du parking',area});
  }
  let stairVoid;
  const stair=shelter.stairClearance;
  if(stair){
    const {origin:[x,,z],axes:[ux,uz,vx,vz],reserved:area}=stair;
    const box=coords=>bounds(pairs(coords).map(([a,b])=>local([x+a*ux+b*vx,y,z+a*uz+b*vz])));
    reserved.push(box(area));
    // Keep the landing walkable but exclude the open shaft from navigation.
    const [a,b,c,d]=area;
    const straight=c-a<1.2,turn=!straight&&c-a>2.3;
    stairVoid=box([a,b+1.05,turn?c-1.05:c,straight?d-1.05:d]);
    fixed.push(stairVoid);
  }
  if(route[level])targets.push([local(plan.cellarAccess?route[level].at(-1):route[level][0]),.62]);
  for(const door of doors){
    if(Math.abs(door.floor-y)>.28)continue;
    const p=frame(door),w=door.width;
    const bay=!ramp&&!level&&door.loading&&w>=2.35&&(door.id?.endsWith('/garage')||shelter.program==='parking');
    const doorBox=(half,front,back)=>bounds(pairs([-half,front,half,back]).map(([x,z])=>local(p.world(x,y,z))));
    const opening=bay?doorBox(Math.max(1.36,w/2+.12),-.35,5.15):doorBox(w/2+.28,-.35,Math.max(1.65,w));
    if(bay){
      const area=doorBox(1.18,.16,5.04);
      // Mark only whole spaces, never cut across a courtyard or stairwell.
      if(nav.fits(area,.045)&&!reserved.some(o=>overlaps(o,area,.05))){
        parking.push({area,position:p.world(0,y+.006,2.60),yaw:Math.atan2(-door.dz,door.dx)});
        targets.push([local(p.world(0,y,4.52)),.55]);
        zones.push({id:'0/bay/'+parking.length,label:'Stationnement',area});
      }
    }
    reserved.push(opening);
    targets.push([local(p.world(0,y,.82)),.68]);
  }
  if(!level&&shelter.camp){
    const camp=local(shelter.camp);
    reserved.push(rect(...camp,2.4,2.1));
    // Keep room to back away carrying the two items that cover the mat.
    reserved.push(rect(camp[0]-.42,camp[1]+2.18,2.28,3.54));
    targets.push([camp,1.42]);
  }
  const boxOf=item=>{
    const [w,,d]=item.size??PROP[item.kind].size,angle=item.yaw-shelter.azimuth;
    const c=Math.abs(Math.cos(angle)),s=Math.abs(Math.sin(angle));
    return rect(...local(item.position),w*c+d*s,d*c+w*s);
  };
  const useful=item=>item.kind!=='partition'&&!PROP[item.kind].litter;
  const old=existing.filter(i=>!PROP[i.kind].litter&&Math.abs(i.position[1]-y)<.14);
  let obstacles=old.map(boxOf);
  const access=item=>[local(item.position),Math.min(1.72,Math.max(...PROP[item.kind].size)*.5+.79)];
  // Small footprints can be cut in two by legacy clutter. Reserve the
  // mission, doors and landings first, then reintroduce each optional item.
  const essentials=old.filter(item=>shelter.camp&&existing.indexOf(item)<2);
  const omit=new Set();
  let all=[...targets,...old.filter(useful).map(access)];
  let accessible=nav.check([...fixed,...obstacles],all);
  if(!accessible&&old.length){
    const keep=essentials.map(boxOf);
    const critical=[...targets,...essentials.map(access)];
    if(nav.check([...fixed,...keep],critical)){
      for(const item of old){
        if(essentials.includes(item))continue;
        const box=boxOf(item),point=access(item);
        if(nav.check([...fixed,...keep,box],[...critical,point])){
          keep.push(box);
          critical.push(point);
        }else omit.add(item.slot??existing.indexOf(item));
      }
      accessible=true;
      obstacles=keep;
      all=critical;
    }
  }
  yield;
  const valid=(box,gap=.09)=>nav.fits(box,gap)&&![...reserved,...obstacles].some(o=>overlaps(o,box,.1));
  function add(kind,x,z,turn,slot,label,size){
    const item={kind,slot,zone:label,level,yaw:shelter.azimuth+turn*Math.PI/2,position:world(x,y,z),size};
    const box=boxOf(item);
    if(!valid(box,kind==='partition'?.08:PROP[kind].size[1]>1.2?.72:.16))return false;
    const points=kind==='partition'?[-1,1].map(s=>[turn?[x+s*.74,z]:[x,z+s*.74],.42]):[access(item)];
    if(!nav.check([...fixed,...obstacles,box],[...all,...points]))return false;
    items.push(item);obstacles.push(box);all.push(...points);
    return true;
  }
  const [a,b,c,d]=bounds(rings[0]);
  const layout=programs[shelter.program]??programs.apartment;
  const offset=cellar?4000:32+level*32;
  // Put two compact studios behind a common landing where a complete
  // rectangle fits. Keep the existing layout for every other floor. All
  // positions below use the same local axes as the stair reservation.
  const passages=[];
  function studios(){
    if(!level||building.typology!=='apartment'||shelter.program!=='apartment'||top-y<2.26)return false;
    const width=4.2,depth=5.6,half=width/2;
    const height=top-y-.012;
    for(const swap of [false,true]){
      const [left,near,right,far]=swap?[b,a,d,c]:[a,b,c,d];
      if(right-left<2*width+.48||far-near<depth+1.9)continue;
      // In an L-shaped block the far corners can be courtyards. Try
      // intermediate rows before falling back to the original floor.
      const inset=.82;
      const travel=far-near-depth-inset-1.6;
      if(travel<0)continue;
      for(const sign of [1,-1]){
        for(const shift of [0,.5,1]){
          const v=(sign>0?far-depth-inset:near+depth+inset)-sign*shift*travel;
          for(const u of [(left+right)/2,left+width+inset,right-width-inset]){
            const xy=(x,z)=>swap?[v+sign*z,u+x]:[u+x,v+sign*z];
            const area=(x,z,w,d)=>rect(...xy(x,z),swap?d:w,swap?w:d);
            const footprint=area(0,depth/2,width*2+.13,depth+.13);
            if(!nav.fits(footprint,.08)||reserved.some(box=>overlaps(box,footprint,.11))||
              !nav.fits(area(0,-.8,width*2,1.26),.05))continue;
            const kit=[],units=[],entries=[];
            // Keep the search slots of the old dresser, basin, sink and desk
            // when a legacy room expands. Reserve the unused tail for unit 2.
            const slots=[0,1,4,5,6,2,21,14,3,8,7,10,11,12,16,24,25,26,27,17];
            const part=(kind,x,z,r,slot,label,size)=>{
              const turn=swap?(sign>0?1-r:r-1):sign>0?r:2-r;
              const p=xy(x,z);
              kit.push({kind,slot:offset+slots[slot],zone:label,level,yaw:shelter.azimuth+turn*Math.PI/2,
                position:world(p[0],y,p[1]),size});
            };
            const wall=(x,z,run,r,slot)=>part('partition',x,z,r,slot,'Cloison',[run,height,.118]);
            wall(0,depth/2,depth,1,0);
            wall(0,depth,width*2+.118,0,1);
            for(const [index,s] of [-1,1].entries()){
              const n=2+index*9,center=s*half;
              const label='Studio '+(level*100+index+1);
              units.push({label,area:area(center,depth/2,width,depth),id:level+'/studio/'+index});
              wall(s*width,depth/2,depth,1,n);
              // 1.26 m opening between jambs. Reserve the landing on both sides.
              wall(s*.36,0,.72,0,n+1);
              wall(s*3.09,0,2.22,0,n+2);
              for(const z of [-.68,.64])entries.push([xy(s*1.35,z),.32]);
              part('bed',s*3.32,3.98,2,n+3,label);
              part('desk',s*3.52,1.11,-s,n+4,label);
              part('sink',s*1.24,5.08,2,n+5,label);
              part('dresser',s*3.55,2.36,-s,n+6,label);
              part('basin',s*.55,3.03,s,n+7,label);
              wall(s*.71,2.14,1.42,0,n+8);
            }
            const boxes=kit.map(boxOf);
            if(kit.some((item,i)=>item.kind!=='partition'&&boxes.some((box,j)=>i!==j&&overlaps(box,boxes[i],.055))))continue;
            const points=[...entries,...kit.filter(useful).map(access)];
            if(!nav.check([...fixed,...obstacles,...boxes],[...all,...points]))continue;
            for(const [index,s] of [-1,1].entries()){
              const center=xy(s*1.35,0),inside=xy(s*1.35,1);
              const [x,,z]=world(center[0],y,center[1]);
              const [u,,v]=world(inside[0],y,inside[1]);
              const dx=v-z,dz=x-u,width=1.26;
              const {label,id,area:bounds}=units[index];
              const threshold=area(s*1.35,0,width,.13);
              reserved.push(area(s*1.35,0,width+.14,1.98));
              passages.push({label,id,threshold,dx,dz,width,floor:y,
                hinge:[x-dx*width/2,y,z-dz*width/2],height,
                contains(point){
                  if(Math.abs(point[1]-y)>.52)return false;
                  const [a,b,c,d]=bounds,[u,v]=local(point);
                  return u>=a&&u<=c&&v>=b&&v<=d;
                }});
            }
            items.push(...kit);
            obstacles.push(...boxes);
            targets.push(...entries);all.push(...points);zones.push(...units);
            return true;
          }
        }
      }
    }
    return false;
  }
  const deck=level===plan.roofAccess?.level;
  if(deck||cellar){
    const label=cellar?'Cave':'Toit-terrasse';
    // Leave the central roof pad available for the player's installations.
    const pad=local(shelter.camp);
    if(deck)reserved.push(rect(...pad,2.96,2.96));
    // Keep a route even after the player installs all three modules.
    if(deck&&roofPad(plan))for(const {x,z,size:[w,,d]} of roofEquipment){
      fixed.push(rect(pad[0]+x,pad[1]+z,w,d));
    }
    if(accessible&&cellar){
      // Along the walls, with space to face each shelf and to back away.
      const places=[];
      for(const q of [.5,.23,.77]){
        const x=a+(c-a)*q,z=b+(d-b)*q;
        places.push([x,b+1.06,0],[x,d-1.06,2],[a+1.06,z,1],[c-1.06,z,3]);
      }
      for(const [x,z,turn] of places){
        if(items.length===3)break;
        const stand=[x+1.23*Math.sin(turn*Math.PI/2),z+1.23*Math.cos(turn*Math.PI/2)];
        const reach=[stand,.25];
        all.push(reach);
        const [kind,supply]=[['shelving','cannedFood'],['dresser','cloth'],['shelving','water']][items.length];
        if(add(kind,x,z,turn,offset+items.length,label)){
          targets.push(reach);
          items.at(-1).supply=supply;
        }else all.pop();
      }
    }else if(accessible){
      const sites=[];
      for(let x=Math.ceil(a+1.18);x<c-1.17;x+=1.3)for(let z=Math.ceil(b+.91);z<d-.91;z+=1.3){
        const dist=Math.hypot(x-origin[0],z-origin[1]);
        if(dist>1.75&&dist<8)sites.push({x,z,score:Math.abs(dist-3.6)});
      }
      sites.sort((p,q)=>p.score-q.score);
      sites:for(const {x,z} of sites.slice(0,32)){
        // A reachable side is insufficient when the front opens over a
        // courtyard, the stairwell or the parapet. Reserve a standing spot.
        const options=[0,1,2,3].map(turn=>{
          const u=x+1.37*Math.sin(turn*Math.PI/2),v=z+1.37*Math.cos(turn*Math.PI/2);
          return {turn,stand:[u,v],dist:Math.hypot(u-origin[0],v-origin[1])};
        }).sort((p,q)=>p.dist-q.dist);
        for(const {turn,stand} of options){
          const area=rect(...stand,.78,.78);
          if(!nav.fits(area,.05)||fixed.some(o=>overlaps(o,area,.07)))continue;
          const reach=[stand,.24];
          all.push(reach);
          if(add('toolbox',x,z,turn,offset+30,label)){
            targets.push(reach);
            items.at(-1).supply='parts';
            break sites;
          }
          all.pop();
        }
      }
    }
    zones.push({id:cellar?'cellar':level+'/roof',label,area:[a,b,c,d]});
  }
  const paired=!deck&&!cellar&&accessible&&allowStudios&&studios();
  if(accessible&&!paired&&!deck&&!cellar){
    const narrow=c-a<6;
    const mid=Math.min(c-1.2,Math.max(a+1.2,origin[0]));
    const start=Math.max(b,Math.min(d-3.1,origin[1]-1));
    const sides=mid-a>=c-mid?[-1,1]:[1,-1];
    let index=0;
    for(const depth of [start,start+4.4,start+8.8,start-4.4,start+13.2]){
      for(const side of narrow?[sides[0]]:sides){
        if(index>=4||depth+2.55>d||depth<b-.15)continue;
        const span=narrow?c-a:(side<0?mid-a:c-mid)-.87;
        if(span<1.85)continue;
        const width=Math.min(5.3,span),length=Math.min(4.4,d-depth);
        const inner=narrow?(side<0?c:a):mid+side*.87;
        const cx=inner+side*width*.5,cz=depth+length*.5;
        if(!nav.fits(rect(cx,cz,1.24,1.35),.02))continue;
        const slot=offset+index*6;
        const name=layout[(index+(level?2:0))%layout.length];
        const [label,first,second]=name;
        const area=rect(cx,cz,width,length);
        const id=level+'/'+index++;
        const before=items.length;
        // Leave an opening on the hall side and daylight along the facade.
        if(!narrow&&width>2.65){
          const wall=length-1.68;
          add('partition',inner,depth+wall/2+.16,1,slot,label,[wall,top-y-.012,.118]);
        }
        if(depth+length+.4<d&&width>2.75){
          const wall=width-(narrow?1.72:.39);
          add('partition',inner+side*(width-.22-wall/2),depth+length,0,slot+1,label,[wall,top-y-.012,.118]);
        }
        for(const [j,kind] of [first,second].entries()){
          const [w,,l]=PROP[kind].size;
          const inset=PROP[kind].size[1]>1.2?.82:.27;
          const placements=[
            [inner+side*(width-l/2-inset),cz+(j?1:-1)*Math.max(0,(length-w)*.36),-side],
            [cx,depth+l/2+(depth<=b+.2?inset:.28),0],
            [cx,depth+length-l/2-(depth+length>=d-.2?inset:.27),2],
            [inner+side*(width-l/2-inset),cz,-side],
            [cx,cz,0],
          ];
          for(const [x,z,r] of placements){
            if(add(kind,x,z,r,slot+2+j,label))break;
          }
        }
        if(items.length>before)zones.push({id,label,area});
        yield;
      }
    }
    if(!level&&building.typology==='apartment')for(const s of [-1,1]){
      if(add('mailboxes',s*(plan.width/2+1.15),1,0,offset+29,'Hall'))break;
    }
  }
  // The legacy entrance kit uses 32 slots per storey. Slots 2048–3967
  // are separate so a new wing never changes a previous search or roof key.
  // Reserve all corridors, entrances and landings before a complete kit
  // can be admitted. Readable from either end of a gallery.
  const extensions=[];
  if(accessible&&!paired&&!deck&&!cellar&&level<12&&heights.length<=63&&top-y>=2.31&&Math.max(c-a,d-b)>=22&&
     ['school','office','hospital','hotel','industrial','market','pharmacy'].includes(shelter.program)){
    const base=2048+level*160, reach=Math.max(.32,nav.sampleRadius);
    const height=top-y-.012;
    const candidates=[];
    const width=5.28,depth=4.58;
    const fits=(area,margin)=>nav.fits(area,margin)&&!reserved.some(r=>overlaps(r,area,.12))&&
      !obstacles.some(r=>overlaps(r,area,.15));
    // Bound the search even on large concave public sites. Quarter turns
    // are in the door frame, not world axes.
    const clear=nav.clearance([...fixed,...obstacles],all);
    yield;
    const spacing=Math.max(1.42,Math.sqrt((c-a)*(d-b)/3000));
    for(let x=a+2.7;x<c-2.5;x+=spacing)for(let z=b+2.7;z<d-2.5;z+=spacing){
      if(!clear(rect(x,z,4,4)))continue;
      for(let turn=0;turn<4;turn++){
        const s=[0,1,0,-1][turn],t=[1,0,-1,0][turn];
        const xy=(u,v)=>[x+t*u+s*v,z-s*u+t*v];
        const area=(u,v,w,d)=>rect(...xy(u,v),s?d:w,s?w:d);
        const box=area(0,0,width+.14,depth+.14);
        if(!clear(box))continue;
        const front=area(0,-depth/2-.83,width,1.39);
        if(!clear(front))continue;
        const distance=Math.hypot(x-origin[0],z-origin[1]);
        const [u,v]=xy(0,-3);
        const preference=.08*(distance-Math.hypot(u-origin[0],v-origin[1]));
        candidates.push({x,z,turn,xy,box,front,distance,preference});
      }
    }
    yield;
    const selected=[];
    // Farthest first covers remote wings. Rooms may share the same hall.
    let remaining=candidates;
    for(let k=0;k<10;k++){
      let best,score=0;
      while(remaining.length){
        for(const site of remaining){
          const cost=site.distance+site.preference;
          if(cost>score){best=site;score=cost;}
        }
        if(!best||fits(best.box,.105)&&fits(best.front,.05))break;
        remaining=remaining.filter(p=>p!==best);
        best=undefined;score=0;
      }
      if(!best)break;
      selected.push(best);
      yield;
      remaining=remaining.filter(site=>{
        if(overlaps(best.front,site.box,.02)||overlaps(best.box,site.box,.74)||overlaps(best.box,site.front,.02))return false;
        site.distance=Math.min(site.distance,Math.hypot(site.x-best.x,site.z-best.z));
        return true;
      });
    }
    const kind=shelter.program;
    const labels={school:'Classe',hospital:'Chambre',hotel:'Chambre',office:'Bureau',
      market:'Réserve',industrial:'Atelier',pharmacy:'Soins'};
    function proposal({xy,turn,box,front},index,service){
      const label=service??(labels[kind]+' '+(level*100+index+1).toString().padStart(2,'0'));
      const id=level+'/wing/'+index,kit=[],entries=[[xy(0,-3),reach],[xy(0,-1.62),reach]];
      const put=(kind,u,v,r=0,size)=>{
        const slot=base+16*index+kit.length;
        const [x,z]=xy(u,v);
        kit.push({kind,slot,level,zone:label,wing:id,position:world(x,y,z),
          yaw:shelter.azimuth+(turn+r)*Math.PI/2,size});
      };
      // A low rear spandrel lets daylight in. The side walls and two
      // jambs frame a 1.52 m opening onto the checked corridor.
      for(const s of [-1,1]){
        put('partition',s*2.58,0,1,[4.58,height,.115]);
        put('partition',s*1.64,-2.23,0,[1.76,height,.115]);
      }
      put('partition',0,2.23,0,[5.04,Math.min(height,2.06),.115]);
      // Only slots 14 and 15 are used for new searchables. The old
      // classroom's four desks occupy 6, 8, 10 and 12 in the same block.
      const storage=(type,u,v,r,n)=>{
        put(type,u,v,r);
        kit.at(-1).slot=base+16*index+14+n;
      };
      if(service==='Cantine'){
        for(const s of [-1,1]){
          put('diningTable',s*1.52,-.67);
          put('schoolSeat',s*1.52,-1.38);
          if(nav.sampleRadius<.28)put('schoolSeat',s*1.52,.04,2);
        }
        storage('cooler',-1.42,1.80,2,0);
        storage('sink',1.31,1.82,2,1);
      }else if(service==='Sanitaires'){
        for(const s of [-1,1]){
          put('toilet',s*1.72,1.66,2);
          put('partition',s*.95,1.41,1,[1.42,1.92,.1]);
        }
        put('privacyScreen',0,1.90,2);
        for(const s of [-1,1])storage('basin',s*2.08,-1.13,-s,s>0?1:0);
      }else if(service==='Infirmerie'){
        put('bed',-1.65,.76,2);
        put('privacyScreen',-2.27,-.98,1);
        put('schoolSeat',1.88,-1.25,-1);
        storage('cabinet',0,1.8,2,0);
        storage('basin',2.08,.67,-1,1);
      }else if(kind==='school'){
        put('blackboard',0,1.82,2);
        for(const s of [-1,1]){
          for(const row of [.78,-.55]){
            put('schoolDesk',s*1.30,row,2);
            put('schoolSeat',s*1.30,row-.62,0);
          }
        }
        put('pinboard',-2.27,.52,1);
      }else if(kind==='hospital'||kind==='hotel'){
        put('bed',-1.67,.85,2);put('bed',1.67,.85,2);
        put(kind==='hospital'?'cabinet':'dresser',0,1.77,2);
        put('basin',1.6,-1.65,0);
      }else if(kind==='office'){
        put('desk',-1.39,.42,2);put('desk',1.39,.42,2);
        put('schoolSeat',-1.39,-.4);put('schoolSeat',1.39,-.4);
        put('pinboard',0,1.8,2);
      }else{
        put(kind==='industrial'?'workbench':kind==='pharmacy'?'cabinet':'cooler',0,1.67,2);
        put('shelving',-2,-.34,1);put(kind==='industrial'?'toolbox':'shelving',2,-.34,-1);
      }
      const boxes=kit.map(boxOf);
      const points=kit.filter(useful).map(access);
      // A person must be able to stand in front of a searchable unit, on
      // the same side of each wall. For a table, either long side works.
      for(let i=0;i<kit.length;i++){
        const item=kit[i];
        if(!PROP[item.kind].search)continue;
        const [x,z]=local(item.position),angle=item.yaw-shelter.azimuth;
        const reach=PROP[item.kind].size[2]*.5+.72;
        const side=kind==='office'?-1:1;
        // The middle aisle serves both rows of classroom desks.
        const cx=(box[0]+box[2])*.5,cz=(box[1]+box[3])*.5;
        const point=item.kind==='schoolDesk'?(turn%2?[x,cz]:[cx,z]):
          [x+side*reach*Math.sin(angle),z+side*reach*Math.cos(angle)];
        entries.push([point,Math.max(.3,nav.sampleRadius)]);
      }
      const center=xy(0,-2.23),inside=xy(0,-1.23);
      const [x,,z]=world(center[0],y,center[1]),[u,,v]=world(inside[0],y,inside[1]);
      const dx=v-z,dz=x-u,width=1.52;
      const gate={id,label,dx,dz,width,floor:y,height,hinge:[x-dx*width/2,y,z-dz*width/2],
        threshold:rect(...center,turn%2?.13:width,turn%2?width:.13),
        contains(point){
          const [a,b,c,d]=box,[u,v]=local(point);
          return Math.abs(point[1]-y)<.52&&a<=u&&u<=c&&b<=v&&v<=d;
        }};
      return {id,label,area:box,front,kit,boxes,entries,points,gate,index};
    }
    const proposals=selected.map((site,index)=>proposal(site,index));
    const accepted=[];
    function* accept(group){
      if(!group.length)return;
      const boxes=group.flatMap(r=>r.boxes),points=group.flatMap(r=>[...r.entries,...r.points]);
      const connected=nav.check([...fixed,...obstacles,...boxes],[...all,...points]);
      yield;
      if(!connected){
        if(group.length>1){
          const half=group.length>>1;
          yield* accept(group.slice(0,half));yield* accept(group.slice(half));
        }
        return;
      }
      obstacles.push(...boxes);all.push(...points);
      accepted.push(...group);
    }
    // A previous save can contain a relocated object. Do not shift other
    // slot numbers or insert partial rooms if the cell budget runs out.
    let remainingItems=(options.capacity??Infinity)-items.length;
    const occupied=(options.blockers??[]).filter(i=>Math.abs(i.position[1]-y)<.14).map(boxOf);
    const obstacleCount=obstacles.length,pointCount=all.length;
    const school=kind==='school'&&!level;
    const available=({area,front,kit})=>{
      if(remainingItems<kit.length||occupied.some(box=>overlaps(box,area,.4)||overlaps(box,front,.4)))return false;
      remainingItems-=kit.length;
      return true;
    };
    // Assign functions only to rooms with a valid approach. Do it before
    // applying saved furniture and streaming budgets to keep identities
    // stable when a single doorway becomes unavailable.
    yield* accept(school?proposals:proposals.filter(available));
    const rooms=accepted.slice();
    if(school&&accepted.length>1){
      // Keep at least one full classroom. Give the shortest remaining
      // approaches to the shared facilities. Reuse an old classroom if a
      // previously searched desk may still be a radio destination.
      const distance=room=>{
        const [x,z]=room.entries[0][0];
        return Math.hypot(x-origin[0],z-origin[1]);
      };
      const near=accepted.slice(1).sort((a,b)=>distance(a)-distance(b));
      const variants=[];
      for(const [rank,service] of ['Sanitaires','Cantine','Infirmerie'].entries()){
        const room=near[rank];
        if(!room||room.kit.some(i=>i.kind==='schoolDesk'&&options.searched?.(i.slot)))continue;
        variants.push([rooms.indexOf(room),proposal(selected[room.index],room.index,service)]);
      }
      const clearLayout=()=>nav.check(
        [...fixed,...obstacles.slice(0,obstacleCount),...rooms.flatMap(r=>r.boxes)],
        [...all.slice(0,pointCount),...rooms.flatMap(r=>[...r.entries,...r.points])]);
      // Usually one flood covers all three. A coarse or irregular slab
      // can reject just one workstation. Keep every other feasible room.
      for(const [i,r] of variants)rooms[i]=r;
      if(variants.length&&!clearLayout()){
        for(const [i] of variants)rooms[i]=accepted[i];
        for(const [i,r] of variants){
          yield;
          rooms[i]=r;
          if(!clearLayout())rooms[i]=accepted[i];
        }
      }
    }
    obstacles.length=obstacleCount;
    all.length=pointCount;
    for(const room of rooms){
      // Do not turn a school into just a washroom when the last cell
      // slots cannot fund even its first full classroom.
      if(school&&room===accepted[0]&&remainingItems<room.kit.length)break;
      if(school&&!available(room))continue;
      const {id,label,area,front,kit,entries,gate,boxes,points}=room;
      obstacles.push(...boxes);all.push(...entries,...points);
      targets.push(...entries);
      reserved.push(front);
      extensions.push({id,label,area,kit,front});
      passages.push(gate);
      items.push(...kit);zones.unshift({id,label,area});
    }
  }
  let walls=items.filter(i=>i.kind==='partition').map(boxOf);
  function refresh(contents){
    const live=contents.filter(i=>i.mesh?.visible!==false&&!PROP[i.kind].litter&&Math.abs(i.position[1]-y)<.14);
    walls=live.filter(i=>i.kind==='partition').map(boxOf);
    return nav.check([...fixed,...live.map(boxOf)],[...targets,...live.filter(useful).map(access)]);
  }
  nav.check([...fixed,...obstacles],all);
  return {level,y,items,zones,accessible,refresh,omit,paired,passages,parking,extensions,
    blocksParking(item){return !!ramp&&overlaps(boxOf(item),ramp.lane,.08)||parking.some(({area})=>overlaps(boxOf(item),area,.08));},
    allows(item){const box=boxOf(item);return nav.fits(box,.065)&&!reserved.slice(0,reserved.length-(!level&&shelter.camp?2:0)).some(o=>overlaps(o,box,.06));},
    clear(from,to){const p=local(from),q=local(to);return (!stairVoid||!intersects(p,q,stairVoid))
      &&!passages.some(g=>g.door&&!g.door.broken&&g.door.progress<.93&&intersects(p,q,g.threshold))
      &&!walls.some(box=>intersects(p,q,box))&&!nav.edges.some(([a,b])=>intersects(a,b,bounds([p,q]))&&
      ((q[0]-p[0])*(a[1]-p[1])-(q[1]-p[1])*(a[0]-p[0]))*((q[0]-p[0])*(b[1]-p[1])-(q[1]-p[1])*(b[0]-p[0]))<=0);},
    label(point){const [x,z]=local(point);return zones.find(({area:[a,b,c,d]})=>x>=a&&x<=c&&z>=b&&z<=d)?.label??(paired?'Palier commun':undefined);},
    guide(start,end){const p=nav.guide(local(start),local(end));return p&&world(p[0],y,p[1]);},
  };
}
