import { buildingSeed, isHighRise, neighborhoodBaySpacing } from '../../src/generation/buildings/model.ts';
import { canPlanBalconies } from '../../src/generation/buildings/balcony-frontage.ts';
import { FINISHED_FLOOR_OFFSET } from '../../src/generation/buildings/storeys.ts';
import { facadeWindowBand, insideBuilding } from './portal-plan.mjs';
import { orleansBalconyProfile } from '../regional/sites/orleans/balcony-profile.mjs';
import { orleansSiteEnabled } from '../regional/sites/orleans/options.mjs';

const DEFAULT_PROFILE = Object.freeze({ id:'generic-v1', bayGuardDepth:.12, guardHeight:1.04 });
const DECK_SLOPE = .02;
const RAIL_INSET = .038;
export const APARTMENT_FACADE = { bay:2.45,width:.49,sill:.23,lintel:.79 };
export const WINDOW_RHYTHMS = [[0],[.10,-.10],[-.08,.08],[.08,0,-.08]];
const MASONRY_APARTMENTS = [
  {bay:.89,width:.84,sill:.20,lintel:.82,rhythm:0},
  {bay:1.06,width:.92,sill:.23,lintel:.81,rhythm:1},
  {bay:.97,width:.92,sill:.20,lintel:.81,rhythm:0,heavyBase:true},
  {bay:1.13,width:1.12,sill:.24,lintel:.76,rhythm:3},
];
export const CONTEMPORARY_FACADE = [
  {bay:.94,width:.91,rhythm:0},{bay:1.12,width:.97,rhythm:1},{bay:1.03,width:1.13,rhythm:2},
];

export function apartmentComposition(building,seed) {
  const {profile,wallMaterial}=building;
  const options=profile==='masonry'&&!['concrete','glass','metal'].includes(wallMaterial) ? MASONRY_APARTMENTS :
    ['modern','masonry','temperate','loire'].includes(profile) ? CONTEMPORARY_FACADE : null;
  return options ? options[(seed>>>8)%options.length] : null;
}

export function balconyWindowSpan(width, nominalWidth, shifts, bay) {
  const margin=Math.min(.18,(width-nominalWidth)*.5);
  const x=width*(.5+shifts[bay%shifts.length])-nominalWidth*.5;
  const left=bay*width+Math.max(margin,Math.min(width-margin-nominalWidth,x));
  return [left,left+nominalWidth];
}

export function balconySpan(width,first,last,left,right,extension){
  return [Math.max(first*width+.07,left-extension),Math.min((last+1)*width-.07,right+extension)];
}

export function balconyWallPoint(edge,x,y,z) {
  return [edge.a[0]+edge.dx*x+edge.dz*z,y,edge.a[2]+edge.dz*x-edge.dx*z];
}

export function balconyGeometry(plan, layout, floor) {
  const first=plan.bays[0],last=plan.bays.at(-1),shifts=WINDOW_RHYTHMS[layout.rhythm];
  const [left]=balconyWindowSpan(layout.width,layout.windows.width,shifts,first);
  const [,right]=balconyWindowSpan(layout.width,layout.windows.width,shifts,last);
  const guard=plan.family==='bay-guard', loggia=plan.family==='loggia';
  const [a,b]=balconySpan(layout.width,first,last,left,right,loggia?0:guard?.065:.30);
  const surface=floor+plan.threshold-.006;
  const lip=surface-plan.depth*plan.slope;
  const railFront=loggia?0:plan.depth-RAIL_INSET;
  return {a,b,left,right,surface,lip,railFront,railTop:surface+plan.guardHeight,
    sides:loggia ? [[a+.035,railFront],[b-.035,railFront]]
      : [[a+.035,0],[a+.035,railFront],[b-.035,railFront],[b-.035,0]],
    hasDeck:plan.family==='projecting'||plan.family==='continuous'};
}

export function balconyRailSpacing(length) {
  const intervals = Math.ceil(length/.117);
  const postHalf = Math.min(.022, length*.09);
  return { intervals, postHalf, clearSpan: length/intervals-postHalf*1.08 };
}

export function balconyRecessFits(building,edge,layout,bay){
  const [left,right]=balconyWindowSpan(layout.width,layout.windows.width,WINDOW_RHYTHMS[layout.rhythm],bay);
  return [left,(left+right)*.5,right].every(x=>[-1.,-2.85].every(depth=>{
    const [a,,b]=balconyWallPoint(edge,x,building.baseY,depth);
    return insideBuilding(a,b,building);
  }));
}

export function balconyTerraceFits(podium,edge,layout,bay){
  const [left,right]=balconyWindowSpan(layout.width,layout.windows.width,WINDOW_RHYTHMS[layout.rhythm],bay);
  return [left,right,(left+right)*.5].every(x=>[.20,1.05].every(depth=>{
    const [a,,b]=balconyWallPoint(edge,x,podium.baseY,depth);
    return insideBuilding(a,b,podium);
  }));
}

export function sceneryBalconyLayout(building, edge, upper, groundOnly = false) {
  const style=APARTMENT_FACADE, composition=apartmentComposition(building,buildingSeed(building.id));
  const spacing=style.bay*(composition?.bay??1);
  const ground=Math.max(1,Math.min(10,Math.round(edge.length/spacing)));
  const tower=isHighRise(building);
  const bays=groundOnly ? ground : Math.max(tower?ground:1,Math.min(tower?127:10,
    Math.round(edge.length/(spacing*neighborhoodBaySpacing(building.neighborhood)))));
  const width=edge.length/bays;
  const side=edge.face==='side',rear=edge.face==='rear';
  const band=facadeWindowBand(upper,{sill:(composition?.sill??style.sill)+(side?.11:rear?-.04:0),
    lintel:composition?.lintel??style.lintel});
  const glass=Math.min(width*style.width*(composition?.width??1)*(side?.75:rear?.91:1),width-.28,3.5);
  return {bays,width,rhythm:composition?.rhythm??0,windows:band?{...band,width:glass}:null};
}

export function balconyProfile(terrain) {
  return (orleansSiteEnabled ? orleansBalconyProfile(terrain) : undefined) ?? DEFAULT_PROFILE;
}

export function balconyFrontages(building, edges, profile) {
  if(!canPlanBalconies(building)||building.storeyStep)return new Map();
  const observations=new Map(building.balconyFrontages?.map(([edge,depth,publicFront])=>[edge,{depth,publicFront}]));
  const candidates=edges.filter(edge=>edge.length>=4.5&&!edge.partyWall&&edge.exterior).map(edge=>{
    const observed=observations.get(edge.index);
    const publicFront=observed?.publicFront ?? (profile.preferStreetFrontage&&(edge.isEntrance||edge.shopFront));
    const depth=observed?.depth??(observations.size ? 0 : 4);
    const score=Math.min(20,edge.length)+(edge.isEntrance?7:0)+(edge.shopFront?3:0)+(edge.face==='rear'?2:0);
    return {edge,depth,publicFront,score,evidence:observed ? 'buffered-footprints' : 'estimated'};
  }).filter(candidate=>candidate.depth>=.27);
  candidates.sort((a,b)=>b.score-a.score||a.edge.index-b.edge.index);
  const front=candidates.find(candidate=>candidate.publicFront);
  const sheltered=candidates.find(candidate=>!candidate.publicFront&&candidate.depth>=1.27);
  const chosen=[front,sheltered].filter(Boolean);
  if(!chosen.length&&candidates.length)chosen.push(candidates[0]);
  return new Map(chosen.map(candidate=>[candidate.edge.index,candidate]));
}

export function balconyRows(building, edge, layout, levels, context, profile, canRecess) {
  const {bays,width,windows}=layout;
  if(!context||levels.rows<2||levels.upper<2.42||bays<2||width<1.6||
    !windows||windows.width<.78||windows.top<1.95)return new Map();

  const seed=buildingSeed(`${building.id}/balcony/${edge.index}`);
  const modern=building.profile==='modern'||['concrete','glass','metal'].includes(building.wallMaterial);
  const year=building.constructionYear;
  const generous=width>=1.95&&context.depth>=1.65;
  const center=Math.min(bays-1,Math.floor(bays*.5));
  const canBeRecessed=modern&&generous&&canRecess?.(center) && (year===undefined ? seed%3===0 : year>=1948&&year<1985);
  const targetDepth=modern ? 1.12 : .85;
  const available=Math.min(targetDepth,context.depth-.38);
  const canProject=!context.publicFront&&context.evidence!=='estimated'&&available>=.79;
  const family=canBeRecessed ? 'loggia' : !canProject ? 'bay-guard' :
    bays>=5&&generous&&seed%3===1 ? 'continuous' : 'projecting';
  const depth=family==='loggia' ? .92 : family==='bay-guard' ? profile.bayGuardDepth : available;
  const floorCount=family==='bay-guard'||family==='continuous' ? 1 :
    Math.min(levels.rows-1,modern ? 3 : 2);
  const columns=family==='continuous' ? [[center-1,center]] : [[center]];
  const rows=new Map();
  for(let floor=1;floor<=floorCount;floor++){
    const groups=columns.map(bays=>({
      id:`${building.id}/${edge.index}/${floor}/${bays[0]}`,family,bays,depth,modern,profile:profile.id,mode:'scenery',
      evidence:context.evidence, alignment:'unknown', parcel:'unknown',
      fallback:family==='bay-guard' ? (context.publicFront ? 'public-alignment-unknown' :
        context.evidence==='estimated' ? 'missing-clearance-evidence' : 'shallow-clearance') : undefined,
      guardHeight:profile.guardHeight,slope:family==='bay-guard' ? 0 : DECK_SLOPE,
      drainage:family==='projecting'||family==='continuous' ? {outlet:.82,fall:.13} : undefined,
      threshold:FINISHED_FLOOR_OFFSET,thickness:modern?.18:.15,
    }));
    rows.set(floor,groups);
  }
  return rows;
}

export function terraceRow(layout, profile, boundary, fits) {
  const {bays,width,windows}=layout;
  const bay=Math.floor(bays*.5);
  if(width<1.60||!windows||windows.width<.79||windows.top<1.98||!fits(bay))return new Map();
  return new Map([[0,[{
    family:'terrace',bays:[bay],boundary,depth:0,modern:true,profile:profile.id,
    evidence:'storey-step',mode:'scenery',guardHeight:profile.guardHeight,slope:0,threshold:FINISHED_FLOOR_OFFSET,
  }]]]);
}
