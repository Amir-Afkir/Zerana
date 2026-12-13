// Fixed items can be searched but never carried. Stable slots keep previous
// save keys independent of whether the optional bed or counter fits a lot.
export const FIXTURES={
  partition:{size:[1,1,1],label:'la cloison',fixed:true},
  sofa:{size:[1.92,.88,.84],label:'le canapé',fixed:true},
  dresser:{size:[.98,.89,.49],label:'la commode',fixed:true,search:true},
  linen:{size:[.82,1.66,.47],label:'la lingerie',fixed:true,search:true},
  basin:{size:[.76,1.16,.52],label:'le lavabo',fixed:true,search:true},
  mailboxes:{size:[1.12,1.42,.34],label:'les boîtes aux lettres',fixed:true,search:true},
  privacyScreen:{size:[1.86,1.82,.38],label:'le paravent',fixed:true},
  blackboard:{size:[2.24,1.95,.47],label:'le tableau',fixed:true},
  pinboard:{size:[1.86,1.82,.38],label:'la cloison',fixed:true},
  cooler:{size:[1.40,1.92,.65],label:'le réfrigérateur',search:true,fixed:true},
  keys:{size:[1.42,1.72,.39],label:'le casier à clés',fixed:true},
  sink:{size:[1.56,1.17,.60],label:'le meuble sous l’évier',search:true,fixed:true},
  workbench:{size:[1.9,1.66,.68],label:'l’établi',search:true,fixed:true},
  counter:{size:[1.62,1.08,.62],label:'le comptoir',search:true,fixed:true},
  desk:{size:[1.24,1.19,.67],label:'le bureau',search:true,fixed:true},
  diningTable:{size:[1.28,.96,.78],label:'la table de cantine',fixed:true},
  toilet:{size:[.48,.88,.71],label:'les toilettes',fixed:true},
  schoolSeat:{size:[.47,.8,.50],label:'la chaise d’école',fixed:true},
  schoolDesk:{size:[1.12,.76,.56],label:'le pupitre',search:true,fixed:true},
  shelving:{size:[1.55,1.72,.51],label:'le rayon',search:true,fixed:true},
  cabinet:{size:[1.12,1.77,.44],label:'l’armoire médicale',search:true,fixed:true},
  bed:{size:[1.18,.86,2.1],label:'le lit',fixed:true},
  toolbox:{size:[1.14,1.10,.66],label:'la servante',search:true,fixed:true},
};
const programs={
  pharmacy:['cabinet','counter','cabinet','box','shelving','bag'],
  market:['shelving','counter','shelving','crate','shelving','box','box','bag'],
  hospital:['cabinet','bed','counter','bed','stool','bag'],
  school:['schoolDesk','schoolDesk','schoolDesk','schoolDesk','desk','bag','cabinet'],
  office:['desk','desk','shelving','desk','box','bag'],
  hotel:['counter','shelving','bed','desk','bed','bag'],
  industrial:['toolbox','crate','box','toolbox','bag','shelving','crate'],
  parking:['toolbox','crate','box','toolbox','bag'],
  apartment:['bed','counter','desk'],
};

// Secondary stations occupy their own saved slots (20–21). A larger
// venue gains a second zone without changing any existing loot keys.
const stations={
  pharmacy:['privacyScreen','cooler'], hospital:['privacyScreen','privacyScreen'],
  school:['blackboard','pinboard'], office:['pinboard','pinboard'],
  hotel:['keys','privacyScreen'], apartment:['sink','privacyScreen'],
  industrial:['workbench','pinboard'],
  parking:['workbench'], market:['cooler','cooler'],
};

export function roomProgram(b){
  if(b.venue==='hospital')return 'hospital';
  if(b.use==='healthcare')return 'pharmacy';
  if(b.use==='education')return 'school';
  if(b.typology==='garage')return 'parking';
  if(b.kind==='industrial'||b.groundFloorUse==='loading'||['warehouse','workshop'].includes(b.typology))return 'industrial';
  if(b.typology==='hotel')return 'hotel';
  if(b.groundFloorUse==='retail'||b.typology==='shop')return 'market';
  if(b.typology==='office'||b.groundFloorUse==='office')return 'office';
  if(b.kind==='residential'||['house','terraced','apartment'].includes(b.typology))return 'apartment';
}

// Two furnishing strips with a 2.4 m central aisle. Reserve door swings,
// stair runs and any existing shelter items before accepting a module.
export function roomFixtures(program,placement,azimuth,props,existing=[]){
  const {fits,point,local}=placement;
  const occupied=existing.map(item=>{
    const [x,z]=local(item.position);
    return {x,z,w:.55,d:.55};
  });
  const result=[];
  for(const [slot,kind] of programs[program].entries()){
    const [width,,depth]=props[kind].size,w=width/2,d=depth/2;
    for(let i=0;i<12;i++){
      const side=(slot+i)%2?-1:1;
      const x=side*(2.25+(i>=8?2.54:0)),z=1.94+(Math.floor(i/2)%4)*2.59;
      if(occupied.some(o=>Math.abs(x-o.x)<w+o.w+.36&&Math.abs(z-o.z)<d+o.d+.77)||
        !fits(x,z,w+.14,d+.16))continue;
      occupied.push({x,z,w,d});
      const supply=kind==='cabinet'?'medicine':kind==='toolbox'?'wood':
        kind==='shelving'&&program==='market'?(slot%4===0?'water':'cannedFood'):undefined;
      result.push({kind,position:point(x,z),yaw:azimuth,supply,slot:12+slot});
      break;
    }
  }
  if(!result.length){
    // Compact stores. Keep a free 1.5 m aisle, without displacing a shelter
    // item or claiming a full-size station's persistent search key.
    if(existing.length||program==='apartment')return result;
    const supply=({market:'water',school:'cells',office:'cells',hotel:'cloth',
      hospital:'medicine',pharmacy:'medicine',parking:'parts',industrial:'wood'})[program];
    for(const z of [2.2,3.35,4.5])for(const x of [1.08,-1.08]){
      if(fits(x,z,.34,.31))return [{kind:'box',position:point(x,z),yaw:azimuth,supply,slot:22}];
    }
    return result;
  }
  for(const [index,kind] of stations[program].entries()){
    const [width,,depth]=props[kind].size,w=width/2,d=depth/2;
    const side=(index===0?1:-1)*(program==='hotel'?-1:1);
    const rows=kind==='keys'?[3.28,5.87]:kind==='blackboard'?[10.96,8.37,5.78]:[5.85,8.44,3.26,10.96];
    for(const z of rows){
      const x=side*(1.46+w);
      if(occupied.some(o=>Math.abs(x-o.x)<w+o.w+.24&&Math.abs(z-o.z)<d+o.d+.57)||
         !fits(x,z,w+.14,d+.16))continue;
      occupied.push({x,z,w,d});
      const supply=kind==='cooler'?(program==='pharmacy'?'medicine':'water'):kind==='workbench'?'wood':undefined;
      result.push({kind,position:point(x,z),yaw:azimuth,supply,slot:20+index});
      break;
    }
  }
  return result;
}

export function furnishingShapes(box){
  const steel=0x465159,oak=0x916945,cream=0xd6cbb9,teal=0x486769;
  const table=(w,d)=>[box(w,.07,d,0,.725,0,oak),...[-1,1].flatMap(a=>[-1,1].map(b=>
    box(.047,.69,.047,a*(w*.5-.09),.345,b*(d*.5-.08),steel)))];
  const rack=(medical,w,d,stocked=true)=>[
    ...[-1,1].map(s=>box(.053,1.72,d,s*(w/2-.027),.86,0,medical?cream:steel)),
    box(w-.1,1.69,.035,0,.85,-d/2+.02,medical?teal:0x746753),
    ...[.18,.57,.97,1.38,1.695].map(y=>box(w-.1,.042,d,0,y,0,cream)),
    ...(stocked?[.32,.71,1.11,1.52]:[]).flatMap((y,i)=>Array.from({length:6},(_,j)=>{
      if((j+2*i)%5===0)return [];
      const x=(j-2.5)*w/7;
      return [box(w/9,.24,d*.54,x,y,0,medical?cream:[teal,0x964d34,0xcca656][(i+j)%3]),
        box(w/10,.061,.018,x,y+.015,d*.27,medical?0x9a3931:cream)];
    }).flat()),
  ];
  // Use one merged mesh while closed. The separate movable leaf and
  // cabinet body use these same parts, avoiding a pop during searches.
  const coldDoor=()=>[
    box(.657,1.46,.046,-.335,.902,.263,0x354e53),
    box(.594,1.37,.012,-.335,.902,.288,0x192f35),
    ...[.52,.88,1.24].map(y=>box(.58,.018,.012,-.335,y,.296,0x4c696a)),
    box(.032,.39,.05,-.066,.94,.299,0xc3c9c4),
    box(.58,1.37,.018,-.335,.902,.235,cream),
    ...[.39,.93].map(y=>box(.52,.063,.078,-.335,y,.19,teal)),
  ];
  const coldBody=(stocked=true)=>[
    box(1.40,1.9,.05,0,.95,-.30,cream),
    ...[-1,1].map(s=>box(.04,1.89,.55,.68*s,.945,-.04,cream)),
    box(1.32,.17,.55,0,.085,-.04,teal),
    box(1.39,.28,.59,0,1.78,-.015,teal),
    box(.08,.038,.016,.54,1.78,.284,stocked?0xe2bf68:0x303636),
    box(.63,1.46,.54,.33,.903,-.015,0x192f35),
    box(.032,.39,.05,.066,.94,.299,0xc3c9c4),
    ...[.52,.88,1.24].map(y=>box(.58,.018,.012,.335,y,.26,0x4c696a)),
    ...[.195,.546,.897,1.248].flatMap((y,i)=>[
      box(.68,.026,.415,-.32,y,-.066,0xb3c3b9),
      ...(stocked?[-.5,-.285]:[]).flatMap((x,k)=>(i===1&&k===1)?[]:[
        box(.153,.224,.16,x,y+.125,-.028,i%2?0xa9c6c7:0xd9c899),
        box(.137,.069,.014,x,y+.136,.053,k?teal:0x9a4735),
        box(.096,.03,.096,x,y+.251,-.028,cream)])]),
  ];
  const linenBody=(stocked=true)=>[
    box(.82,1.65,.044,0,.825,-.212,oak),
    ...[-1,1].map(s=>box(.04,1.65,.418,s*.39,.825,-.026,oak)),
    ...[.045,.56,1.08,1.61].map(y=>box(.76,.064,.412,0,y,-.025,oak)),
    ...(stocked?[.60,.68,.76]:[]).map((y,i)=>box(.59,.074,.31,.03,y+.032,-.01,i===1?teal:cream)),
  ];
  const linenDoor=()=>[box(.75,1.53,.036,0,.83,.195,cream),box(.032,.19,.042,.25,.86,.213,steel)];
  const medicineDoor=()=>[
    ...[-.49,.49].map(s=>box(.049,1.62,.03,s,.86,.182,teal)),
    ...[.076,.92,1.644].map(y=>box(.955,.047,.03,0,y,.182,teal)),
    box(.038,.211,.05,.427,.855,.192,steel),
    box(.19,.19,.028,-.34,.92,.19,cream),
    ...[0,1].map(i=>box(i?.05:.136,i?.136:.05,.012,-.34,.92,.21,0xad352a)),
  ];
  const stand=(w,h,d)=>[-1,1].flatMap(side=>[
    box(.054,h,.048,side*(w*.5-.072),h/2,0,steel),
    box(.11,.055,d,side*(w*.5-.072),.03,0,steel),
  ]);
  const notes=[[-.55,1.21,.19,.28],[-.16,1.43,.31,.17],[.09,1.11,.22,.33],[.48,1.23,.29,.2]];
  return {
    partition:[box(1,.944,.82,0,.528,0,0xccc6b6),box(1,.056,1,0,.028,0,0x716352),
      box(1,.016,.95,0,.989,0,cream),...[-.492,.492].map(x=>box(.016,.944,.94,x,.528,0,oak))],
    sofa:[box(1.86,.19,.78,0,.184,0,0x424641),box(1.91,.73,.19,0,.5,-.32,teal),
      ...[-1,1].flatMap(s=>[box(.16,.49,.82,s*.88,.39,0,teal),box(.774,.16,.63,s*.397,.357,.09,0x648383),
        box(.758,.376,.13,s*.398,.643,-.15,0x587778,.012*s)])],
    dresser:[box(.97,.82,.43,0,.41,-.03,oak),box(.98,.047,.49,0,.844,0,0x755034),
      ...[.18,.43,.68].flatMap(y=>[box(.89,.232,.029,0,y,.194,0xac825b),box(.18,.022,.035,0,y,.226,steel)])],
    basin:[box(.69,.78,.45,0,.39,0,teal),box(.76,.108,.52,0,.827,0,cream),
      box(.55,.008,.28,0,.884,.04,0xa0aaa6),box(.041,.27,.04,0,1,-.19,steel),box(.04,.04,.16,0,1.115,-.13,steel)],
    linen:[...linenBody(),...linenDoor()],
    mailboxes:[box(1.12,1.42,.26,0,.71,-.04,steel),...Array.from({length:12},(_,i)=>{
      const x=(i%3-1)*.36,y=.51+Math.floor(i/3)*.25;
      return [box(.344,.235,.05,x,y,.113,teal),box(.233,.024,.021,x,y+.04,.145,0x172125),
        box(.113,.041,.016,x-.04,y-.03,.144,cream)];
    }).flat()],
    privacyScreen:[...stand(1.86,1.82,.38),box(1.74,.043,.05,0,1.78,0,steel),
      ...Array.from({length:16},(_,i)=>box(.106,1.49,.045,(i-7.5)*.103,1.01,i%2?.02:0,i%2?0x789c95:0x9abdb0))],
    blackboard:[...stand(2.24,1.95,.47),box(2.24,1.21,.067,0,1.34,0,oak),
      box(2.15,1.12,.069,0,1.34,0,0x233d34),box(2.12,.04,.16,0,.762,0,oak),
      box(.092,.014,.016,-.71,.789,.055,cream),box(.15,.054,.06,.64,.809,.048,0x6f8080)],
    pinboard:[...stand(1.86,1.82,.38),box(1.7,1.63,.042,0,.99,0,0x485558),
      ...[-.026,.026].flatMap(z=>notes.flatMap(([x,y,w,h],j)=>[
        box(w,h,.012,x,y,z,[cream,0xe5b369,0x96b7bf,cream][j],.07*(j-2)),
        box(.018,.018,.02,x,y+h*.38,z,0xa64032),
        box(w*.64,.012,.015,x,y+h*.11,z,steel,.07*(j-2))]))],
    cooler:[...coldBody(),...coldDoor()],
    coolerOpen:coldBody(),
    coolerEmpty:[...coldBody(false),...coldDoor()],
    coolerLeaf:coldDoor(),
    linenOpen:linenBody(),
    linenEmpty:[...linenBody(false),...linenDoor()],
    linenLeaf:linenDoor(),
    cabinetOpen:rack(true,1.12,.44),
    cabinetEmpty:[...rack(true,1.12,.44,false),...medicineDoor()],
    cabinetLeaf:medicineDoor(),
    keys:[...stand(1.42,1.72,.39),box(1.33,1.28,.13,0,1.06,0,oak),
      ...Array.from({length:18},(_,i)=>box(.18,.23,.16,(i%6-2.5)*.21,.71+Math.floor(i/6)*.34,0,0x49392e)),
      ...[1,3,7,10,11,14,16].map(i=>box(.046,.098,.19,(i%6-2.5)*.21,.7+Math.floor(i/6)*.34,0,0xd1ac5c))],
    sink:[box(1.54,.87,.56,0,.435,0,oak),box(1.56,.075,.60,0,.9,0,cream),
      box(.63,.026,.41,.19,.94,0,steel),box(.032,.22,.032,.19,1.06,-.22,steel),
      box(.032,.03,.19,.19,1.15,-.14,steel),...[-.42,.42].map(x=>box(.20,.034,.588,x,.75,0,steel))],
    workbench:[box(1.86,.90,.63,0,.45,0,steel),box(1.9,.09,.68,0,.95,0,oak),
      box(1.83,.66,.065,0,1.33,-.28,steel),
      ...[-.65,-.23,.19,.61].map(x=>box(.36,.23,.24,x,1.12,.03,0x93422c))],
    desk:[...table(1.24,.67),box(.11,.18,.12,0,.85,-.13,steel),
      box(.53,.32,.052,0,1.025,-.13,steel),box(.49,.27,.012,0,1.025,-.1,0x16252a),box(.42,.027,.15,.02,.78,.13,0x333333)],
    diningTable:[...table(1.28,.78),box(1.28,.04,.78,0,.76,0,0x849e8a),
      ...[-1,1].flatMap(s=>[
        box(.39,.024,.285,s*.275,.793,-s*.104,0xb05538),
        box(.226,.016,.205,s*.275,.812,-s*.104,cream),
        box(.073,.092,.073,s*.477,.826,s*.148,0xc8d7ce),
        box(.064,.006,.064,s*.477,.872,s*.148,0x485958)]),
      box(.13,.165,.074,0,.863,0,0xd1ae68),box(.12,.08,.08,0,.864,0,cream)],
    toilet:[box(.36,.34,.47,0,.17,.008,cream),
      box(.43,.39,.166,0,.653,-.261,0xe5e6da),box(.47,.032,.20,0,.861,-.25,cream),
      box(.074,.042,.016,0,.77,-.172,steel),
      box(.46,.13,.55,0,.367,.061,0xe1e2d9),
      box(.31,.018,.37,0,.433,.076,0x667376),
      ...[-1,1].map(s=>box(.06,.046,.505,s*.19,.45,.069,cream)),
      ...[-1,1].map(s=>box(.36,.046,.071,0,.45,.071+s*.22,cream))],
    schoolSeat:[box(.44,.038,.39,0,.427,0,0x597c79),box(.43,.198,.034,0,.691,-.218,0x739595),
      ...[-1,1].flatMap(s=>[box(.027,.78,.025,s*.18,.39,-.192,steel),
        box(.027,.403,.025,s*.18,.201,.166,steel),box(.03,.025,.386,s*.18,.28,-.01,steel)])],
    schoolDesk:[...table(1.12,.56),box(1.06,.083,.46,0,.652,0,0x705038),
      box(.28,.023,.20,-.21,.772,0,0x456980),box(.26,.011,.18,-.21,.788,0,cream),
      box(.21,.003,.006,-.208,.795,-.038,0x9ca8a7),box(.14,.003,.006,-.24,.795,-.006,0x9ca8a7),
      box(.16,.012,.013,-.012,.766,.10,0xdb8d42)],
    counter:[box(1.55,.91,.56,0,.46,0,teal),box(1.62,.08,.62,0,.95,0,cream),
      box(.38,.09,.28,.42,1.035,-.03,steel)],
    shelving:rack(false,1.55,.51), cabinet:[...rack(true,1.12,.44),...medicineDoor()],
    bed:[box(1.18,.37,2.07,0,.22,0,steel),box(1.17,.23,2,0,.51,0,cream),
      box(1.17,.052,1.24,0,.64,.376,teal),box(.76,.116,.34,0,.68,-.68,cream),box(1.18,.85,.076,0,.426,-1,oak)],
    toolbox:[box(1.09,.93,.56,0,.545,-.022,0x692c25),box(1.14,.065,.66,0,1.04,0,steel),
      box(1.04,.018,.58,0,1.081,0,0x3f4544),box(1.075,.064,.58,0,.092,0,0x353838),
      ...[-.45,.45].flatMap(x=>[-.225,.225].map(z=>box(.094,.074,.086,x,.037,z,0x242625))),
      ...[-.514,.514].map(x=>box(.049,.889,.038,x,.565,.275,0x933f32)),
      ...[.242,.461,.68,.899].flatMap((y,i)=>[
        box(.967,.208,.036,0,y,.27,i===1?0x84392f:0x9c4333),
        box(.838,.027,.039,0,y+.045,.308,0xb4b3a5),
        box(.102,.039,.006,-.34,y-.039,.29,i===3?0xcb9b4a:cream)])],
  };
}
