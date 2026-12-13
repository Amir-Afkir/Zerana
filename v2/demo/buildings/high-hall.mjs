// Fictional tracery for high, single-storey masonry halls. Only the envelope
// and elevation are geographic data. No aperture, entrance or collision is
// generated here. Use the same proportions on both sides of the LOD switch.
export function highHall(b){
  return b.use==='religious'&&b.typology==='place-of-worship'&&b.floors===1&&
    b.height>=18&&b.height<=75&&b.profile==='loire'&&b.minHeightMeters===undefined&&
    !b.storeyStep&&!b.roofTower&&b.wallMaterial!=='glass'&&b.wallMaterial!=='metal';
}

export function hallPanels(span,height,foot,detailed,emit){
  if(span<5.4||span>64)return;
  const dark=0x323234,glass=0x243945,stone=0xd4c4a4,shade=0x978369,light=0xe6d7b8;
  const panel=(vertices,depth,color)=>emit(vertices.map(([x,y])=>[x,y,depth]),color);
  const strip=(x,y,w,h,d,c)=>panel([[x-w/2,y],[x-w/2,y+h],[x+w/2,y+h],[x+w/2,y]],d,c);
  const arch=(x,y,r,spring,depth,color)=>{
    strip(x,y,r*2,spring-y,depth,color);
    panel([[x-r,spring],[x,spring+r*1.35],[x+r,spring]],depth,color);
  };
  const n=Math.max(1,Math.min(8,Math.round(span/5.6))), bay=span/n;
  const portrait=span>=10&&span<=17.5&&height>span*1.4;
  const rise=height*.265;
  const footY=Math.max(-7,Math.min(foot,0))+.25;
  const band=(y,h)=>{
    strip(span/2,y,span,h,.082,shade);
    strip(span/2,y+h*.68,span,h*.32,.113,light);
  };
  band(rise,.44);
  band(height*.72,.52);
  band(height-.86,.54);
  for(let i=0;i<n;i++){
    const x=bay*(i+.5),r=Math.min(bay*.325,height*.09),base=height*.32;
    const port=Math.min(2.15,bay*.375,height*.084);
    arch(x,footY,port*1.16,rise-port*1.65,.046,shade);
    arch(x,footY,port,rise-port*1.72,.083,dark);
    if(!detailed)arch(x,footY+.86,port*.84,rise-port*1.95,.107,0x645544);
    if(detailed){
      // Blind, panelled recesses stay visibly distinct from playable doors.
      const sill=footY+.86, head=rise-port*1.95;
      arch(x,sill,port*.84,head,.107,0x786955);
      strip(x,footY+.14,port*1.93,.63,.127,shade);
      const step=(head-sill)/3;
      for(const k of [-1,1]){
        strip(x+k*port*.95,footY,.15,rise-footY-port*1.72,.135,stone);
        if(step>.28)for(let j=0;j<3;j++){
          const left=x+k*port*.395;
          strip(left,sill+step*j+.088,port*.69,step-.16,.121,0x473e35);
          strip(left,sill+step*j+.117,port*.62,step-.25,.131,0x655947);
        }
      }
      for(const k of [-.57,0,.57]){
        strip(x+k*port*.91,head,.13,port*(.94-Math.abs(k)),.137,shade);
      }
    }
    const spring=height*.95-r*1.5;
    if(detailed)arch(x,height*.749,r*1.12,spring+.075,.036,stone);
    arch(x,height*.76,r,spring,.056,dark);
    if(detailed){
      for(const k of [-.46,.46])arch(x+k*r,height*.764,r*.36,spring,.084,0x56514c);
      strip(x,height*.754,.095,spring-height*.754+r*.57,.115,light);
      for(let j=0;j<4;j++)strip(x,height*(.77+j*.027),r*1.84,.095,.096,shade);
    }
    if(portrait){
      const count=detailed?4:2;
      for(let j=0;j<count;j++){
        const station=bay*(i+(j+.5)/count),r=Math.min(.46,bay/count*.35);
        arch(station,height*.285,r,height*.338-r*1.37,.069,shade);
        if(detailed)arch(station,height*.288,r*.79,height*.335-r*1.37,.084,0x4c4945);
      }
    }else{
      arch(x,base,r,height*.68-r*1.46,.052,glass);
      if(detailed){
        for(const k of [-1,0,1])strip(x+k*r*.58,base,.105,height*.35-r*1.53,.1,stone);
        for(let j=0;j<3;j++)strip(x,base+height*.069*(1+j),r*2,.09,.092,shade);
      }
    }
  }
  if(portrait){
    const x=span/2,y=height*.515,r=Math.min(span*.36,height*.152);
    const pt=(i,radius)=>[x+radius*Math.sin(i*Math.PI/12),y+radius*Math.cos(i*Math.PI/12)];
    const count=detailed?24:12, step=24/count;
    for(let i=0;i<24;i+=step){
      panel([[x,y],pt(i,r),pt(i+step,r)],.059,i%4?glass:0x493342);
      if(!detailed){
        panel([pt(i,.17*r),pt(i,r),pt(i+.17,r),pt(i+.17,.17*r)],.09,stone);
        panel([pt(i,.95*r),pt(i,1.08*r),pt(i+2,1.08*r),pt(i+2,.95*r)],.075,shade);
        continue;
      }
      for(const [a,b,d,c] of [[1,1.12,.084,shade],[.94,1,.112,light],[.57,.62,.096,stone],[.18,.25,.108,light]]){
        panel([pt(i,a*r),pt(i,b*r),pt(i+1,b*r),pt(i+1,a*r)],d,c);
      }
      panel([pt(i,.2*r),pt(i,.95*r),pt(i+.14,.95*r),pt(i+.14,.2*r)],.115,stone);
      if(i%2===0)for(const step of [0,2]){
        panel([pt(i+step,.6*r),pt(i+1,.92*r),pt(i+1,.81*r)],.117,stone);
      }
    }
  }
  for(let i=0;i<=n;i++){
    const x=i===0?.34:i===n?span-.34:i*bay;
    const sections=portrait&&i>0&&i<n?[[footY,rise],[height*.73,height-.2]]:[[footY,height-.2]];
    for(const [a,b] of sections){
      strip(x,a,.62,b-a,.153,shade);
      if(detailed){
        strip(x-.07,a,.39,b-a,.165,light);
        for(const k of [.1,.52,.94])strip(x,a+(b-a)*k,.67,.22,.174,stone);
        emit([[x+.31,a,.153],[x+.31,b,.153],[x+.31,b,0],[x+.31,a,0]],shade);
        emit([[x-.31,a,0],[x-.31,b,0],[x-.31,b,.153],[x-.31,a,.153]],stone);
      }
    }
  }
}
