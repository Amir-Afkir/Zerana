import { insideBuilding } from '../buildings/portal-plan.mjs';

// A clear disk is conservative for an oriented machine room and handles
// concave lots, shafts and internal courtyards without a bounding-box fit.
export function roofPad(building,radius){
  const {outer,holes}=building;
  const centre=outer.reduce(([x,z],[a,,b])=>[x+a/outer.length,z+b/outer.length],[0,0]);
  const positions=[centre,...outer.slice(0,12).map(([x,,z])=>[(centre[0]+x)*.5,(centre[1]+z)*.5])];
  const edges=[outer,...holes].flatMap(ring=>ring.map(([x,,z],i)=>{
    const [u,,v]=ring[(i+1)%ring.length],dx=u-x,dz=v-z;
    return {x,z,dx,dz,d2:dx*dx+dz*dz};
  }));
  const main=edges.reduce((a,b)=>a.d2>b.d2?a:b);
  for(const [x,z] of positions){
    if(!insideBuilding(x,z,building))continue;
    if(edges.some(e=>{
      const a=x-e.x,b=z-e.z;
      const t=Math.max(0,Math.min(1,(a*e.dx+b*e.dz)/(e.d2||1)));
      return (a-t*e.dx)**2+(b-t*e.dz)**2<radius**2;
    }))continue;
    const length=Math.sqrt(main.d2);
    return {x,z,dx:main.dx/length,dz:main.dz/length};
  }
}

export function roofInstallations(data,b,palette,finish,color){
  if(b.roofStyle!=='flat'||b.roofAuthority!=='estimated'||b.roofProfile||b.roofTower||
    b.minHeightMeters!==undefined||b.storeyStep||b.height<7||palette.flatiron||data.roofUnits.length>=3)return;
  const seed=palette.seed;
  const terrace=seed%5===3&&b.kind==='residential'&&b.height<42&&roofPad(b,3.8);
  if(seed%5===3&&!terrace)return;
  const deco=palette.tower&&b.height>=48&&b.heightAuthority!=='mapped'&&
    b.wallMaterial!=='glass'&&(b.constructionYear===undefined?seed%3===0:
      b.constructionYear>=1920&&b.constructionYear<=1941);
  const crown=deco&&roofPad(b,7.35);
  const tank=b.height>16&&b.height<72&&seed%4===0&&b.wallMaterial!=='glass';
  const hut=!tank&&seed%3===0;
  const pad=crown||terrace||roofPad(b,tank?2.36:hut?3.2:1.75);
  if(!pad)return;
  const {dx,dz,x,z}=pad, deck=b.baseY+b.height+b.roofHeight;
  const point=(u,y,v)=>[x+dx*u-dz*v,deck+y,z+dz*u+dx*v];
  const metal=color(0x697077),tar=color(0x343b3c),zinc=color(0xa6a7a1),wood=color(0x815e44);
  const stack=(bottom,top,tint,material,cap=true)=>{
    for(let i=0;i<bottom.length;i++){
      const j=(i+1)%bottom.length;
      data.polygon([bottom[i],top[i],top[j],bottom[j]],tint,material);
    }
    if(cap)for(let i=2;i<top.length;i++)data.top(top[0],top[i-1],top[i],tint,material);
  };
  const block=(u,v,y,w,d,h,tint,material=finish.metal)=>{
    const row=height=>[[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j])=>point(u+i*w/2,height,v+j*d/2));
    stack(row(y),row(y+h),tint,material);
  };
  if(crown){
    // Recessed mechanical penthouse. The real street perimeter and
    // measured buildings are never scaled to fit a rectangular template.
    let y=0;
    for(const [w,d,h] of [[11.3,8.52,3.54],[8.46,6.35,2.87],[5.76,4.23,1.93]]){
      block(0,0,y,w,d,h,palette.wall,palette.wallFinish);
      block(0,0,y+h,w+.24,d+.24,.17,palette.cornice,finish.stone);
      for(const s of [-1,1]){
        block(0,s*d/2,y+.46,w*.75,.04,h-.86,tar);
        for(let i=-2;i<=2;i++)block(w*i*.146,s*(d/2+.065),y+.21,.21,.114,h-.25,palette.trim,finish.stone);
        block(s*w/2,0,y+.53,.05,d*.46,h-.93,metal);
      }
      y+=h+.17;
    }
    block(0,0,y,.145,.145,3.14,zinc);
    data.roofUnits.push('stepped-crown');
    return;
  }
  if(terrace){
    block(0,0,.01,5.6,4.4,.15,wood,finish.wood);
    for(const s of [-1,1]){
      block(0,2.1*s,1.14,5.5,.047,.061,metal);
      block(2.71*s,0,1.14,.047,4.2,.061,metal);
      for(const q of [-1,0,1])block(2.71*s,2.1*q,.16,.058,.058,1,metal);
      block(0,2.1*s,.16,.058,.058,1,metal);
      block(1.69*s,.25,.16,.55,2.3,.49,tar);
      block(1.69*s,.25,.65,.62,2.4,.09,wood,finish.wood);
      block(1.94*s,.25,.74,.1,2.4,.48,wood,finish.wood);
    }
    block(0,0,.16,.13,.13,.73,metal);
    block(0,0,.89,1.2,1.6,.083,zinc);
    data.roofUnits.push('terrace');
    return;
  }
  if(tank){
    const ring=(y,r)=>Array.from({length:12},(_,i)=>point(Math.cos(i*Math.PI/6)*r,y,Math.sin(i*Math.PI/6)*r));
    for(const a of [-1,1])for(const c of [-1,1])block(a*.86,c*.86,0,.146,.146,1.66,tar);
    block(0,0,1.61,2.95,2.95,.16,metal);
    stack(ring(1.77,1.49),ring(5.17,1.49),wood,finish.wood);
    for(const y of [2.26,3.54,4.87])stack(ring(y,1.505),ring(y+.065,1.505),tar,finish.metal,false);
    stack(ring(5.17,1.65),ring(6.14,.097),metal,finish.metal);
    block(-1.59,0,0,.089,.089,4.93,metal);
  }else if(hut){
    block(0,0,0,4.74,3.2,2.54,palette.wall,palette.wallFinish);
    block(0,0,2.54,4.89,3.34,.15,metal);
    block(-.95,1.61,.02,1.03,.045,2.17,tar);
    block(.94,1.61,.79,1.16,.07,.63,metal);
    block(1.25,0,2.68,.09,.09,3.21,zinc);
    for(const y of [4.67,5.21,5.74])block(1.25,0,y,1.9,.05,.05,metal);
  }else{
    block(0,0,0,2.36,1.64,.21,tar);
    block(0,0,.21,2.18,1.48,1.14,zinc);
    for(const v of [-.745,.745])block(0,v,.42,1.74,.026,.64,tar);
    for(const u of [-.54,.54])block(u,0,1.35,.86,.86,.056,metal);
    if(seed%2)block(.8,-.52,1.35,.32,.32,1.54,metal);
  }
  data.roofUnits.push(tank?'tank':hut?'plant-room':'hvac');
}
