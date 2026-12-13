// Profiles in metres. The surveyed wall and its openings remain the anchors
// for every piece, including on the short segments of a street corner.
const STOREFRONTS = {
  grocer: {
    family:'aluminium', frame:0x737a73, fascia:0x626760, stone:0xcebc9c,
    detail:{depth:.207, stile:.058, kick:.15, transom:.34, mullion:.68, panel:0x889087, fillet:0xc0ad8e},
  },
  bakery: {
    family:'timber', frame:0x32594e, fascia:0x294a3e, stone:0xd9c4a0,
    detail:{depth:.225, stile:.085, kick:.33, transom:.30, mullion:.5, panel:0x567565, fillet:0xc29d63},
  },
  cafe: {
    family:'aluminium', frame:0x673c33, fascia:0x5b302a, stone:0xcbbb9e,
    awning:0xa25249, stripe:0xe6cf9e,
    detail:{depth:.187, stile:.055, kick:.11, transom:.39, mullion:.70, panel:0x87554a, fillet:0xc3a77a},
  },
  closed: {
    family:'shutter', frame:0x434d52, fascia:0x525b60, stone:0xb6ab94, shutter:0x747f83,
    detail:{depth:.188, stile:.073, kick:.12, transom:.19, panel:0x657077, fillet:0x98a0a0},
  },
  retail: {
    family:'timber', frame:0x51616d, fascia:0x45535d, stone:0xcebc9c,
    detail:{depth:.207, stile:.068, kick:.27, transom:.32, mullion:.54, panel:0x647988, fillet:0xbb9f77},
  },
};

export function storefrontKit(category) {
  return STOREFRONTS[category];
}

const RETAIL_COLORS=[0x51616d,0x64504a,0x535f50,0x635d4f];
const STONE_COLORS=[0xd4c09c,0xdac6a6,0xcbbb9f];

export function streetFacadeKit(category,seed,closed) {
  const stone=STONE_COLORS[(seed>>>9)%STONE_COLORS.length];
  if(category===undefined)return {stone};
  const named=storefrontKit(closed?'closed':category==='dining'?'cafe':category);
  const color=RETAIL_COLORS[(seed>>>15)%RETAIL_COLORS.length];
  const shop=named??{...STOREFRONTS.retail,frame:color,fascia:color};
  return {stone,shop};
}

export function storefrontInsert(left,right,bottom,top,kit,bay) {
  const width=right-left,height=top-bottom;
  const stile=Math.min(kit.stile,width*.12);
  const kick=Math.min(kit.kick,height*.26);
  const transom=top-stile-Math.min(kit.transom,height*.23);
  const mullion=kit.mullion!==undefined&&width>=1.14&&(bay%3!==1||kit.mullion===.5)
    ? left+width*(bay%2===0 ? kit.mullion : 1-kit.mullion) : undefined;
  return {stile,kick,transom,mullion};
}

export const SURVEY_WINDOW_PROFILE = {
  jamb:.082, head:.104, sill:.115, sillDepth:.17, trim:0xcbbba1, frame:0x9ca49a,
};

// An inferred street style, never a substitute for tagged cladding or
// measured storeys. Outside Paris require a dated, French street frontage.
export function haussmannFacade(building,rows,origin){
  if(rows<4||rows>7||building.neighborhood!=='compact'||building.windowlessShaft||
     building.profile==='modern'||building.venue||
     !['stone','plaster'].includes(building.wallMaterial)||
     !(building.kind==='residential'||building.typology==='apartment'))return false;
  const year=building.constructionYear;
  if(year!=null&&(year<1850||year>1914))return false;
  const lon=origin?.longitudeRad*180/Math.PI,lat=origin?.latitudeRad*180/Math.PI;
  return (lon>=2.25&&lon<=2.42&&lat>=48.815&&lat<=48.91)||
    (building.storefrontLocale==='fr'&&year!=null);
}

// A small, non-walkable limestone surround for regular street bays. Keep
// recent buildings, schools, party walls and measured shop corners intact.
export function limestoneOrder(building,edge,rows,seed){
  if(!edge.streetRelief||edge.shopCorner||edge.timber||edge.partyWall||!edge.exterior||
     rows<2||rows>7||edge.length<3.6||edge.length>38||building.venue||
     building.profile!=='loire'||building.constructionYear>=1948||
     !['stone','plaster'].includes(building.wallMaterial))return;
  return {guard:seed%4!==1,brackets:seed%3!==0,keys:seed%4!==2};
}

// Locations in wall space. Both detailed and recessed rows use the actual
// opening, so staggered bays can never leave a guard over an adjacent door.
export function limestoneBay(order,left,right,low,high,bottom,ceiling,row){
  if(!order||row<1||high-low<1.12||low-bottom<.53||right-left<.72||right-left>2.42)return;
  const guard=order.guard&&row===1&&low-bottom<1.12;
  const brackets=order.brackets&&row===1;
  const key=order.keys&&ceiling-high>.49;
  if(!guard&&!brackets&&!key)return;
  return {guard,brackets,key};
}
