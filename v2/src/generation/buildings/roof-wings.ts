import { inRing } from '../hydro/conditioned-elevation.js';
import type { BuildingFootprint, BuildingPoint, BuildingRoofWing, BuildingRoofWings, BuildingVertex, WallStation } from './model.js';
import { surveyRoofSamples } from './roof.js';
import { splitBuildingOutline } from './storey-step.js';

type Samples=ReturnType<typeof surveyRoofSamples>;
const cross=([x,z]:BuildingPoint,[u,v]:BuildingPoint)=>x*v-z*u;
const delta=([x,z]:BuildingPoint,[u,v]:BuildingPoint):BuildingPoint=>[x-u,z-v];
const area=(ring:readonly BuildingPoint[])=>ring.reduce((sum,p,i)=>sum+cross(p,ring[(i+1)%ring.length]!),0)*.5;
const plan=(ring:readonly BuildingVertex[])=>ring.map(([x,,z]):BuildingPoint=>[x,z]);

function wallAxes(ring:readonly BuildingPoint[]){
  const walls=ring.map((p,i)=>{
    const [dx,dz]=delta(ring[(i+1)%ring.length]!,p), length=Math.hypot(dx,dz);
    const [x,z]=dx<0||Math.abs(dx)<1e-8&&dz<0 ? [dz/length,-dx/length] : [-dz/length,dx/length];
    return {x,z,length};
  }).filter(wall=>wall.length>=2.6).sort((a,b)=>b.length-a.length||a.x-b.x||a.z-b.z);
  const axes:typeof walls=[];
  for(const wall of walls){
    if(!axes.some(other=>Math.abs(other.x*wall.x+other.z*wall.z)>.987))axes.push(wall);
    if(axes.length===3)break;
  }
  return axes;
}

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

function fitPart(ring:readonly BuildingPoint[],samples:Samples,base:number,residential:boolean){
  const loss=(error:number)=>Math.abs(error)<=.55 ? error*error : 1.10*Math.abs(error)-.3025;
  const center=samples.map(p=>p.height).sort((a,b)=>a-b)[Math.floor(samples.length*.5)]!;
  const meanLoss=(eave:number,rise:number,weights:readonly number[])=>samples.reduce((sum,p,i)=>
    sum+loss(p.height-eave-rise*(weights[i]??0)),0)/samples.length;
  const flatBase=Math.max(base,Math.min(base+2.6,center));
  let best:{wing:BuildingRoofWing;error:number}={wing:{style:'flat',direction:0,eave:flatBase-base,rise:0},
    error:meanLoss(flatBase,0,[])};
  for(const {x,z} of wallAxes(ring)){
    const us=ring.map(([a,b])=>-a*z+b*x),vs=ring.map(([a,b])=>a*x+b*z);
    const u0=Math.min(...us),v0=Math.min(...vs),length=Math.max(...us)-u0,span=Math.max(...vs)-v0;
    if(Math.min(length,span)<3.15)continue;
    const direction=(Math.atan2(x,-z)*180/Math.PI+360)%360, hipEnd=Math.min(.34,span/(2.4*length));
    const coordinates=samples.map(({point:[a,b]})=>[(-a*z+b*x-u0)/length,(a*x+b*z-v0)/span]);
    const candidates=[
      {style:'gable',direction,unit:([,v]:number[])=>2*Math.min(v!,1-v!),penalty:length<span*.75?.13:0},
      {style:'hip',direction,unit:([u,v]:number[])=>Math.min(2*Math.min(v!,1-v!),Math.min(u!,1-u!)/hipEnd),penalty:.075},
      {style:'shed',direction,unit:([,v]:number[])=>1-v!,penalty:residential?.17:.07},
      {style:'shed',direction:(direction+180)%360,unit:([,v]:number[])=>v!,penalty:residential?.17:.07},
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
        eave=Math.min(base+2.6,Math.max(base,(h-slope*f)/n));
        rise=Math.max(0,Math.min(5.5,span*(shape.style==='shed'?.65:.68),(fh-eave*f)/ff));
      }
      if(rise<.65)continue;
      const error=meanLoss(eave,rise,weights)+shape.penalty;
      if(error<best.error)best={wing:{style:shape.style,direction:shape.direction,eave:eave-base,rise},error};
    }
  }
  return best;
}

/** Separate attached wings only when corners and measured roof heights agree
 * on a cut. The shared floor plan, foundation and entrances use the full outline. */
export function fitSurveyWings(footprint:BuildingFootprint,outer:readonly BuildingVertex[],height:number){
  if(footprint.holes.length||outer.length<6||outer.length>32||height>12||
    footprint.kind==='civic'||footprint.kind==='industrial')return null;
  const outline=plan(outer), signedArea=area(outline), totalArea=Math.abs(signedArea);
  if(totalArea<42||totalArea>2200)return null;
  const winding=Math.sign(signedArea), candidates=[];
  for(const [i,p] of outline.entries()){
    const incoming=delta(p,outline[(i+outline.length-1)%outline.length]!);
    const outgoing=delta(p,outline[(i+1)%outline.length]!);
    const one=Math.hypot(...incoming),two=Math.hypot(...outgoing);
    if(Math.min(one,two)<1.8||winding*cross(incoming,outgoing)<.68*one*two)continue;
    for(const dir of [[incoming[0]/one,incoming[1]/one],[outgoing[0]/two,outgoing[1]/two]] as const){
      const start=[i,0] as const, end=cutFromCorner(outline,i,dir);
      if(!end||end[0]===i)continue;
      const [a,b]=splitBuildingOutline(outer,start,end).map(part=>plan(part.ring)) as [BuildingPoint[],BuildingPoint[]];
      const aArea=Math.abs(area(a)),bArea=Math.abs(area(b));
      if(Math.min(aArea,bArea)<Math.max(15,totalArea*.13)||Math.abs(aArea+bArea-totalArea)>.01)continue;
      candidates.push({start,end,a,b,aArea,bArea});
    }
  }
  if(!candidates.length)return null;
  const samples=surveyRoofSamples(footprint,outer);
  if(samples.length<28)return null;
  const residential=footprint.kind==='residential';
  const single=fitPart(outline,samples,height,residential);
  let error=Infinity, best:BuildingRoofWings|undefined;
  for(const {start,end,a,b,aArea,bArea} of candidates.sort((p,q)=>Math.min(q.aArea,q.bArea)-Math.min(p.aArea,p.bArea)).slice(0,6)){
    const first=samples.filter(p=>inRing(p.point,a)), second=samples.filter(p=>inRing(p.point,b));
    const minimumCoverage=.55*samples.length/totalArea;
    if(first.length<Math.max(9,minimumCoverage*aArea)||second.length<Math.max(9,minimumCoverage*bArea))continue;
    const left=fitPart(a,first,height,residential),right=fitPart(b,second,height,residential);
    const w=left.wing,z=right.wing;
    const directional=w.style!=='flat'&&z.style!=='flat'&&Math.abs(Math.sin((w.direction-z.direction)*Math.PI/180))>.53;
    if(!directional&&w.style===z.style&&Math.abs(w.rise-z.rise)<.95&&Math.abs(w.eave-z.eave)<.8)continue;
    const score=(left.error*first.length+right.error*second.length)/(first.length+second.length)+.11;
    if(score>=error||score>=single.error*(directional?.93:.80)||score>1.15)continue;
    best={start,end,wings:[w,z]}; error=score;
  }
  if(!best)return null;
  const [a,b]=best.wings, main=a.rise>=b.rise?a:b;
  return {roofWings:best,roofStyle:main.style,roofHeight:Math.max(a.eave+a.rise,b.eave+b.rise),roofDirectionDegrees:main.direction,
    roofAuthority:'surveyed' as const,roofFitted:true as const};
}
