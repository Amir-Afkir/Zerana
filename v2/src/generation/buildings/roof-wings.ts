import { inRing } from '../hydro/conditioned-elevation.js';
import type { BuildingFootprint, BuildingPoint, BuildingRoofWing, BuildingRoofWings, BuildingVertex, WallStation } from './model.js';
import { roofWallAxes, surveyRoofSamples } from './roof.js';
import { splitBuildingOutline } from './storey-step.js';
import { validStoreyStepHeight } from './storeys.js';

type Samples=ReturnType<typeof surveyRoofSamples>;
const cross=([x,z]:BuildingPoint,[u,v]:BuildingPoint)=>x*v-z*u;
const delta=([x,z]:BuildingPoint,[u,v]:BuildingPoint):BuildingPoint=>[x-u,z-v];
const area=(ring:readonly BuildingPoint[])=>ring.reduce((sum,p,i)=>sum+cross(p,ring[(i+1)%ring.length]!),0)*.5;
const plan=(ring:readonly BuildingVertex[])=>ring.map(([x,,z]):BuildingPoint=>[x,z]);

function cutFromCorner(outline:readonly BuildingPoint[],corner:number,dir:BuildingPoint):WallStation|undefined {
  const origin=outline[corner]!;
  let end:WallStation|undefined, distance=Infinity;
  for(const [edge,p] of outline.entries()){
    const next=(edge+1)%outline.length;
    if(edge===corner||next===corner)continue;
    const q=delta(outline[next]!,p), offset=delta(p,origin), det=cross(dir,q);
    if(Math.abs(det)<1e-6)continue;
    const t=cross(offset,q)/det, f=cross(offset,dir)/det;
    if(t<2.8||t>=distance||f<-.00001||f>1.00001)continue;
    if(![.08,.3,.6,.92].every(s=>inRing([origin[0]+t*s*dir[0],origin[1]+t*s*dir[1]],outline)))continue;
    end=f>.9999 ? [next,0] : [edge,Math.max(0,f)];
    distance=t;
  }
  return end;
}

interface SectionObservation { readonly at:number; readonly across:number; readonly height:number; }

function measuredStepAt(sides: readonly (readonly SectionObservation[])[], station:number, direction:number) {
  // Compare across the cut at comparable positions along it. A steep gable
  // may have a wide height distribution without any discontinuity at its base.
  const acrossStrips=(side: readonly SectionObservation[])=>{
    const closest=new Map<number,SectionObservation>();
    for(const point of side){
      // An oblique survey grid can put the same sample column on both sides.
      if(Math.abs(point.at-station)<.25)continue;
      const strip=Math.floor(point.across/1.5);
      const previous=closest.get(strip);
      if(!previous||Math.abs(point.at-station)<Math.abs(previous.at-station))closest.set(strip,point);
    }
    return closest;
  };
  let matches=0,jumps=0;
  const before=acrossStrips(sides[0]!),after=acrossStrips(sides[1]!);
  for(const [strip,left] of before){
    const right=after.get(strip);
    if(!right||Math.abs(right.across-left.across)>1.05)continue;
    matches++;
    const continuousRise=Math.hypot(right.at-left.at,right.across-left.across);
    if(direction*(left.height-right.height)>Math.max(1.65,continuousRise+.5))jumps++;
  }
  return matches>=4&&jumps>=Math.max(4,matches*.75);
}

function measuredCrossSections(outline:readonly BuildingPoint[],samples:Samples,totalArea:number,allowUpperStorey:boolean){
  const sections:{start:WallStation;end:WallStation;contrast:number;measuredStep:boolean}[]=[];
  for(const {x,z} of roofWallAxes(outline,2.4,2)){
    const edgeAxis=outline.map(([u,v])=>u*x+v*z),widthAxis=outline.map(([u,v])=>u*z-v*x);
    const low=Math.min(...edgeAxis),span=Math.max(...edgeAxis)-low;
    if(span<9)continue;
    const compact=totalArea>span*(Math.max(...widthAxis)-Math.min(...widthAxis))*.92;
    const acrossOrigin=Math.min(...widthAxis);
    const points=samples.map(({point:[u,v],height})=>({at:u*x+v*z,across:u*z-v*x-acrossOrigin,height}));
    for(let i=3;i<=13;i++){
      const station=low+span*i/16;
      const halves=[points.filter(p=>p.at<station),points.filter(p=>p.at>=station)];
      if(halves.some(side=>side.length<10))continue;
      const byHeight=halves.map(side=>side.map(p=>p.height).sort((a,b)=>a-b));
      const median=byHeight.map(side=>side[Math.floor(side.length/2)]!);
      const contrast=Math.abs(median[0]!-median[1]!);
      if(contrast<1.6)continue;
      let measuredStep=false;
      if(compact){
        // A compact plan needs a break close to the proposed cut. Its low side
        // may be flat or carry a pitched roof with its own continuous profile.
        const lowSide=byHeight[median[0]!<median[1]!?0:1]!;
        const near=halves.map(side=>side.filter(p=>Math.abs(p.at-station)<1.9));
        if(near.some(side=>side.length<3))continue;
        const heightDirection=Math.sign(median[0]!-median[1]!);
        const stable=lowSide[Math.floor((lowSide.length-1)*.8)]!-lowSide[Math.floor((lowSide.length-1)*.2)]!<=1.3;
        measuredStep=(!stable||allowUpperStorey)&&measuredStepAt(near,station,heightDirection);
        if(!stable&&!measuredStep)continue;
        const local=near.map(side=>side.map(p=>p.height).sort((a,b)=>a-b)[Math.floor(side.length/2)]!);
        if(heightDirection*(local[0]!-local[1]!)<1.65)continue;
      }
      const crossings:WallStation[]=[];
      for(const [j,position] of edgeAxis.entries()){
        const next=edgeAxis[(j+1)%edgeAxis.length]!;
        if((position<station)===(next<station))continue;
        const fraction=(station-position)/(next-position);
        const edgeLength=Math.hypot(...delta(outline[(j+1)%edgeAxis.length]!,outline[j]!));
        if(Math.min(fraction,1-fraction)*edgeLength<.27){crossings.length=0;break;}
        crossings.push([j,fraction]);
      }
      if(crossings.length!==2)continue;
      const [start,end]=crossings as [WallStation,WallStation];
      sections.push({start,end,contrast,measuredStep});
    }
  }
  return sections.sort((a,b)=>b.contrast-a.contrast).slice(0,8);
}

function fitPart(ring:readonly BuildingPoint[],samples:Samples,base:number,minimumEave:number,residential:boolean,
  maximumEave=base+2.6){
  const loss=(error:number)=>Math.abs(error)<=.55 ? error*error : 1.10*Math.abs(error)-.3025;
  const center=samples.map(p=>p.height).sort((a,b)=>a-b)[Math.floor(samples.length*.5)]!;
  const meanLoss=(eave:number,rise:number,weights:readonly number[])=>samples.reduce((sum,p,i)=>
    sum+loss(p.height-eave-rise*(weights[i]??0)),0)/samples.length;
  const flatBase=Math.max(minimumEave,Math.min(maximumEave,center));
  const flatError=meanLoss(flatBase,0,[]);
  let best:{wing:BuildingRoofWing;error:number}={wing:{style:'flat',direction:0,eave:flatBase-base,rise:0},
    error:flatError};
  for(const {x,z} of roofWallAxes(ring,1.3,3)){
    const us=ring.map(([a,b])=>-a*z+b*x),vs=ring.map(([a,b])=>a*x+b*z);
    const u0=Math.min(...us),v0=Math.min(...vs),length=Math.max(...us)-u0,span=Math.max(...vs)-v0;
    if(Math.min(length,span)<3.15)continue;
    const direction=(Math.atan2(x,-z)*180/Math.PI+360)%360, hipEnd=Math.min(.34,span/(2.4*length));
    const coordinates=samples.map(({point:[a,b]})=>[(-a*z+b*x-u0)/length,(a*x+b*z-v0)/span]);
    const candidates=[
      {style:'gable',direction,unit:([,v]:number[])=>2*Math.min(v!,1-v!),penalty:length<span*.75?.13:0},
      {style:'hip',direction,unit:([u,v]:number[])=>Math.min(2*Math.min(v!,1-v!),Math.min(u!,1-u!)/hipEnd),penalty:.075},
      {style:'shed',direction,unit:([,v]:number[])=>1-v!,penalty:residential ? .095 : .05},
      {style:'shed',direction:(direction+180)%360,unit:([,v]:number[])=>v!,penalty:residential ? .095 : .05},
    ] as const;
    for(const shape of candidates){
      const weights=coordinates.map(p=>Math.max(0,shape.unit(p)));
      let rise=.9,eave=base;
      for(let pass=0;pass<3;pass++){
        let n=0,f=0,h=0,ff=0,fh=0;
        for(const [i,t] of weights.entries()){
          const value=samples[i]!.height;
          const influence=pass===0?1:Math.min(1,.8/Math.max(.001,Math.abs(value-eave-rise*t)));
          n+=influence;f+=influence*t;h+=influence*value;ff+=influence*t*t;fh+=influence*t*value;
        }
        if(n*ff-f*f<.01)break;
        const slope=(n*fh-f*h)/(n*ff-f*f);
        eave=Math.min(maximumEave,Math.max(minimumEave,(h-slope*f)/n));
        rise=Math.max(0,Math.min(5.5,span*(shape.style==='shed'?.65:.68),(fh-eave*f)/ff));
      }
      const positions=weights.filter(t=>t<=.4).length;
      const crests=weights.filter(t=>t>=.6).length;
      // A low appentis is credible only when the survey covers both ends
      // and the change in height is larger than the noise floor.
      if(rise<(shape.style==='shed'?Math.max(.26,span*.045):.65)||positions<3||crests<3)continue;
      const loss=meanLoss(eave,rise,weights);
      const shallow=shape.style==='shed'&&rise<.65;
      if(shallow&&loss>=flatError*.64)continue;
      const error=loss+(shallow?.012:shape.penalty);
      if(error<best.error)best={wing:{style:shape.style,direction:shape.direction,eave:eave-base,rise},error};
    }
  }
  return best;
}

/** Separate attached wings only when corners and measured roof heights agree
 * on a cut. The shared floor plan, foundation and entrances use the full outline. */
export function fitSurveyWings(footprint:BuildingFootprint,outer:readonly BuildingVertex[],height:number,minimumEave=height){
  if(footprint.holes.length||outer.length<4||outer.length>32||height>12||
    footprint.kind==='civic'||footprint.kind==='industrial')return null;
  const samples=surveyRoofSamples(footprint,outer);
  const residential=footprint.kind==='residential';
  return fitWingParts(outer,samples,height,minimumEave,residential,footprint.levels!==1);
}

function fitWingParts(outer:readonly BuildingVertex[],samples:Samples,height:number,minimumEave:number,residential:boolean,
  allowUpperStorey=false){
  if(samples.length<28||outer.length<4)return null;
  const outline=plan(outer), signedArea=area(outline), totalArea=Math.abs(signedArea);
  if(totalArea<42||totalArea>2200)return null;
  const winding=Math.sign(signedArea);
  const candidates:{start:WallStation;end:WallStation;a:BuildingPoint[];b:BuildingPoint[];aArea:number;bArea:number;
    measuredStep:boolean}[]=[];
  const addCut=(start:WallStation,end:WallStation,measuredStep=false)=>{
    const [a,b]=splitBuildingOutline(outer,start,end).map(part=>plan(part.ring)) as [BuildingPoint[],BuildingPoint[]];
    const aArea=Math.abs(area(a)),bArea=Math.abs(area(b));
    if(Math.min(aArea,bArea)<Math.max(15,totalArea*.13)||Math.abs(aArea+bArea-totalArea)>.01)return;
    candidates.push({start,end,a,b,aArea,bArea,measuredStep});
  };
  for(const [i,p] of outline.entries()){
    const incoming=delta(p,outline[(i+outline.length-1)%outline.length]!);
    const outgoing=delta(p,outline[(i+1)%outline.length]!);
    const one=Math.hypot(...incoming),two=Math.hypot(...outgoing);
    if(Math.min(one,two)<1.8||winding*cross(incoming,outgoing)<.68*one*two)continue;
    for(const dir of [[incoming[0]/one,incoming[1]/one],[outgoing[0]/two,outgoing[1]/two]] as const){
      const start=[i,0] as const, end=cutFromCorner(outline,i,dir);
      if(!end||end[0]===i)continue;
      addCut(start,end);
    }
  }
  const single=fitPart(outline,samples,height,minimumEave,residential);
  const fitCuts=(cuts:typeof candidates)=>{
    let error=Infinity, best:BuildingRoofWings|undefined;
    for(const {start,end,a,b,aArea,bArea,measuredStep} of cuts){
      const first=samples.filter(p=>inRing(p.point,a)), second=samples.filter(p=>inRing(p.point,b));
      const minimumCoverage=.55*samples.length/totalArea;
      if(first.length<Math.max(9,minimumCoverage*aArea)||second.length<Math.max(9,minimumCoverage*bArea))continue;
      const maximumEave=height+(allowUpperStorey&&measuredStep?4.4:2.6);
      const left=fitPart(a,first,height,minimumEave,residential,maximumEave);
      const right=fitPart(b,second,height,minimumEave,residential,maximumEave);
      const w=left.wing,z=right.wing;
      const [low,upper]=w.eave<=z.eave?[w,z]:[z,w];
      if(maximumEave>height+2.6&&upper.eave>2.6&&(!validStoreyStepHeight(height+low.eave,height+upper.eave)||low.eave+low.rise>upper.eave-.25||
        upper.style==='shed'||upper.style==='flat'))continue;
      const directional=w.style!=='flat'&&z.style!=='flat'&&Math.abs(Math.sin((w.direction-z.direction)*Math.PI/180))>.53;
      if(!directional&&w.style===z.style&&Math.abs(w.rise-z.rise)<.95&&Math.abs(w.eave-z.eave)<.8)continue;
      const score=(left.error*first.length+right.error*second.length)/(first.length+second.length)+.11;
      if(score>=error||score>=single.error*(directional?.93:.80)||score>1.15)continue;
      best={start,end,wings:[w,z]}; error=score;
    }
    return best;
  };
  let best=fitCuts(candidates.sort((p,q)=>Math.min(q.aArea,q.bArea)-Math.min(p.aArea,p.bArea)).slice(0,6));
  if(!best&&samples.length>=48){
    candidates.length=0;
    for(const {start,end,measuredStep} of measuredCrossSections(outline,samples,totalArea,allowUpperStorey))addCut(start,end,measuredStep);
    best=fitCuts(candidates);
  }
  if(!best)return null;
  const lowest=Math.min(...best.wings.map(wing=>wing.eave));
  // Use the lower eave as the common wall top. When both fit above the
  // estimated walls, restore the shared facade and interior storey height.
  const wallOffset=lowest<-.10||lowest>.60?lowest:0;
  const [a,b]=best.wings.map(wing=>({...wing,eave:Math.max(0,wing.eave-wallOffset)})) as [BuildingRoofWing,BuildingRoofWing];
  const main=a.eave+a.rise>=b.eave+b.rise?a:b;
  return {height:height+wallOffset,roofWings:{...best,wings:[a,b] as const},roofStyle:main.style,
    roofHeight:Math.max(a.eave+a.rise,b.eave+b.rise),roofDirectionDegrees:main.direction,
    roofAuthority:'surveyed' as const,roofFitted:true as const};
}

/** When the survey supports an entire extra floor, keep its facade and
 * floor plan inside the upper outline. Refit the lower roof on its own samples. */
export function fitSurveyStoreyFromWings(footprint:BuildingFootprint,outer:readonly BuildingVertex[],
  fitted:NonNullable<ReturnType<typeof fitSurveyWings>>) {
  const {height,roofWings}=fitted;
  const [a,b]=roofWings.wings;
  const lowIndex=a.eave<=b.eave?0:1;
  const [low,upper]=lowIndex===0?[a,b]:[b,a];
  const lowEave=height+low.eave,upperEave=height+upper.eave;
  if(footprint.levels===1||!validStoreyStepHeight(lowEave,upperEave)||lowEave+low.rise>upperEave-.25||
    upper.style==='shed'||upper.style==='flat')return null;
  const [start,end]=lowIndex===0?[roofWings.start,roofWings.end]:[roofWings.end,roofWings.start];
  const [lower]=splitBuildingOutline(outer,start,end);
  const outline=plan(lower.ring);
  const samples=surveyRoofSamples(footprint,outer).filter(p=>
    inRing(p.point,outline)&&p.height<upperEave-.25);
  const residential=footprint.kind==='residential';
  const compound=fitWingParts(lower.ring,samples,lowEave,lowEave,residential);
  let roof:BuildingRoofWing & {wings?:BuildingRoofWings}={...low,eave:0};
  if(compound&&lowEave+compound.roofHeight<upperEave-.12){
    roof={style:compound.roofStyle,direction:compound.roofDirectionDegrees,eave:0,
      rise:compound.roofHeight,wings:compound.roofWings};
  }else if(samples.length>=10){
    const simple=fitPart(outline,samples,lowEave,lowEave,residential).wing;
    if(lowEave+simple.eave+simple.rise<upperEave-.12)roof=simple;
  }
  return {height:upperEave,roofStyle:upper.style,roofHeight:upper.rise,roofDirectionDegrees:upper.direction,
    roofAuthority:'surveyed' as const,roofFitted:true as const,
    storeyStep:{start,end,height:lowEave,lowerRoof:roof}};
}
