// Only mount fictional equipment on low, single-volume decks, away from
// all exterior edges. The pad is centred above the existing shelter mat.
export function roofPad({building:b,shelter}){
  if(!shelter?.camp||!['flat','terrace'].includes(b.roofStyle)||b.holes.length||
    b.floors>2||b.storeyStep||b.roofTower||b.roofWings||b.roofFitted)return;
  const [x,,z]=shelter.camp;
  let inside=false;
  for(const [i,[u,,v]] of b.outer.entries()){
    const [a,,c]=b.outer[(i+1)%b.outer.length];
    const dx=a-u,dz=c-v;
    if((v>z)!==(c>z)&&x<u+dx*(z-v)/dz)inside=!inside;
    const t=Math.max(0,Math.min(1,((x-u)*dx+(z-v)*dz)/(dx*dx+dz*dz||1)));
    if(Math.hypot(x-u-t*dx,z-v-t*dz)<1.62)return;
  }
  if(!inside)return;
  return [x,b.baseY+b.height+(b.roofStyle==='terrace'?0:b.roofHeight),z];
}

// Shared door-frame offsets in metres, used for both navigation and meshes.
export const roofEquipment=[
  {gear:'solar',kind:'solarArray',x:0,z:-.48,size:[1.37,.145,.844]},
  {gear:'rain',kind:'barrel',x:.876,z:.439,size:[.553,.71,.555]},
  {gear:'garden',kind:'gardenBed',x:-.32,z:.49,size:[1.34,.19,.55]},
];

export function equipmentParts(box){
  const zinc=0x9b9f97,pine=0x9e7950;
  return {
    solarArray:[box(1.37,.063,.844,0,.097,0,zinc),
      ...[-.5,.5].map(x=>box(.052,.073,.68,x,.036,0,0x474945)),
      ...Array.from({length:24},(_,i)=>box(.209,.019,.185,(i%6-2.5)*.222,.135,(Math.floor(i/6)-1.5)*.198,0x233349))],
    barrel:[box(.517,.664,.516,0,.332,0,0x376464),box(.553,.054,.555,0,.676,0,zinc),box(.463,.01,.46,0,.705,0,0x242f2f),...[.12,.53].map(y=>box(.528,.029,.528,0,y,0,zinc))],
    gardenBed:[box(1.34,.182,.55,0,.091,0,pine),box(1.27,.016,.48,0,.182,0,0x49382d),
      ...Array.from({length:12},(_,i)=>[-1,1].map(s=>box(.086,.145,.107,(i%6-2.5)*.211+s*.046,
        .231,(Math.floor(i/6)-.5)*.225,i%3?0x59753a:0x788e44,s*.68))).flat()],
    storage:[box(1.02,.04,.22,0,-.153,.103,pine),...[-.429,.429].map(x=>box(.034,.28,.036,x,-.103,.034,zinc)),
      ...[-.32,-.17,-.02].map(x=>box(.135,.177,.146,x,-.047,.096,0x6d804e)),
      box(.339,.226,.199,.23,-.025,.107,0xa28859),box(.043,.235,.204,.23,-.023,.107,0x735938)],
  };
}
