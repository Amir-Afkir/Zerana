import { inRing } from '../hydro/conditioned-elevation.js';
import type { BuildingFootprint, BuildingPoint, BuildingVertex } from './model.js';

type Sample={point:BuildingPoint;height:number};
type Frame={x:number;z:number;uv:(point:BuildingPoint)=>BuildingPoint;u0:number;v0:number;
  along:number;across:number;wall:number};

function towerBase(outline:readonly BuildingPoint[],frame:Frame,u:number,v:number,width:number){
  const {x,z,u0,v0,along,across}=frame;
  let best:{center:BuildingPoint;width:number;error:number}|undefined;
  for(const size of [width,width*.9,width*.8]){
    if(size<3)continue;
    for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++){
      const a=u+i*.4,b=v+j*.4, error=Math.hypot(i,j)*.4+(width-size)*.9;
      if(best&&best.error<=error)continue;
      const half=size*.5;
      const contained=([[-1,-1],[1,-1],[1,1],[-1,1]] as const).every(([du,dv])=>{
        const p=a+du*half,q=b+dv*half;
        return inRing([-z*p+x*q,x*p+z*q],outline);
      });
      if(contained)best={center:[(a-u0)/along,(b-v0)/across],width:size,error};
    }
  }
  return best;
}

function measuredSamples(footprint:BuildingFootprint,outer:readonly BuildingVertex[]):Sample[]{
  const grid=footprint.surveyedRoofHeights!;
  const [west,north,east,south]=grid.bounds;
  const us=footprint.outer.map(p=>p[0]), vs=footprint.outer.map(p=>p[1]);
  const xs=outer.map(p=>p[0]), zs=outer.map(p=>p[2]);
  const u0=Math.min(...us),v0=Math.min(...vs),x0=Math.min(...xs),z0=Math.min(...zs);
  const mx=(Math.max(...xs)-x0)/(Math.max(...us)-u0), mz=(Math.max(...zs)-z0)/(Math.max(...vs)-v0);
  const step=Math.max(1,Math.floor(Math.max(grid.columns,grid.rows)/24));
  const samples:Sample[]=[];
  for(let row=0;row<grid.rows;row+=step)for(let col=0;col<grid.columns;col+=step){
    const height=grid.heights[row*grid.columns+col]!;
    if(!height)continue;
    const u=west+(east-west)*col/(grid.columns-1),v=north+(south-north)*row/(grid.rows-1);
    if(inRing([u,v],footprint.outer))samples.push({point:[x0+mx*(u-u0),z0+mz*(v-v0)],height:height/10});
  }
  return samples;
}

function fitNave(samples:readonly {unit:number;height:number}[]){
  let eave=5,rise=5;
  for(let pass=0;pass<4;pass++){
    let total=0,x=0,y=0,xx=0,xy=0;
    for(const {unit,height} of samples){
      const error=height-eave-rise*unit;
      const weight=pass===0&&(height<4||height>14)
        ? .12 : Math.min(1,1.35/Math.max(.001,Math.abs(error)));
      total+=weight; x+=weight*unit; y+=weight*height; xx+=weight*unit*unit; xy+=weight*unit*height;
    }
    const denominator=total*xx-x*x;
    if(denominator<.01)return null;
    rise=(total*xy-x*y)/denominator;
    eave=(y-rise*x)/total;
  }
  const supported=samples.filter(({unit,height})=>Math.abs(height-eave-rise*unit)<1.25);
  if(eave<3.6||eave>16||rise<1.6||rise>12||supported.length<.65*samples.length)return null;
  const error=samples.reduce((sum,{unit,height})=>sum+Math.min(2.5,Math.abs(height-eave-rise*unit)),0)/samples.length;
  return {eave,rise,error};
}

/** Fit a steep nave on the principal wall axes. A compact, higher cluster
 * supports a separate tower only where it sits inside the measured shell. */
export function fitSurveyChurch(footprint:BuildingFootprint,outer:readonly BuildingVertex[]){
  if(!footprint.church||!footprint.surveyedRoofHeights||footprint.holes.length)return null;
  const outline=outer.map(([x,,z]):BuildingPoint=>[x,z]);
  const axes=outline.map(([x,z],i)=>{
    const [u,v]=outline[(i+1)%outline.length]!;
    return {dx:u-x,dz:v-z,length:Math.hypot(u-x,v-z)};
  }).filter(axis=>axis.length>=4).sort((a,b)=>b.length-a.length);
  if(!axes.length)return null;
  const samples=measuredSamples(footprint,outer);
  if(samples.length<45)return null;
  const frames:Frame[]=[];
  for(const {dx,dz,length} of axes){
    const sign=dx<0||Math.abs(dx)<1e-8&&dz<0?-1:1, x=-dz/length*sign,z=dx/length*sign;
    if(frames.some(axis=>Math.abs(axis.x*x+axis.z*z)>.996))continue;
    const uv=([a,b]:BuildingPoint):BuildingPoint=>[-a*z+b*x,a*x+b*z];
    const positions=outline.map(uv), us=positions.map(p=>p[0]), vs=positions.map(p=>p[1]);
    const u0=Math.min(...us),v0=Math.min(...vs),along=Math.max(...us)-u0,across=Math.max(...vs)-v0;
    if(along<14||across<6||along<across*1.35)continue;
    frames.push({x,z,uv,u0,v0,along,across,wall:length});
    if(frames.length===4)break;
  }
  const candidates=frames.flatMap(frame=>{
    const projected=samples.map(({point,height})=>{
      const [u,v]=frame.uv(point);
      return {u,v,vFraction:(v-frame.v0)/frame.across,height};
    });
    return [.42,.5,.58,.64].flatMap(ridge=>{
      const section=projected.map(p=>({...p,unit:Math.max(0,Math.min(p.vFraction/ridge,(1-p.vFraction)/(1-ridge)))}));
      const fit=fitNave(section);
      return fit ? [{frame,ridge,section,...fit,score:fit.error+.18*(1-frame.wall/axes[0]!.length)}] : [];
    });
  }).sort((a,b)=>a.score-b.score);
  const best=candidates[0];
  if(!best||best.error>1.3)return null;
  const {frame,ridge,section,eave,rise}=best;
  const {x,z}=frame;
  const top=eave+rise;
  const raised=section.filter(p=>p.height-eave-rise*p.unit>3&&p.height>=top+1);
  let roofTower;
  if(raised.length>=8&&raised.length<=.24*section.length){
    const us=raised.map(p=>p.u),vs=raised.map(p=>p.v),ys=raised.map(p=>p.height).sort((a,b)=>a-b);
    const loU=Math.min(...us),hiU=Math.max(...us),loV=Math.min(...vs),hiV=Math.max(...vs);
    const peak=ys.at(-1)!, width=Math.max(3,Math.min(8.5,Math.max(hiU-loU,hiV-loV)+1.15));
    const near=ys[Math.floor(ys.length*.16)]!;
    const towerEave=Math.max(top+.65,Math.min(peak-2.6,near));
    if(peak>=top+4&&peak-near>=2.6&&Math.max(hiU-loU,hiV-loV)<10){
      const base=towerBase(outline,frame,(loU+hiU)/2,(loV+hiV)/2,width);
      if(base)roofTower={center:base.center,width:base.width,eave:towerEave,peak};
    }
  }
  return {roofStyle:'gable' as const,height:eave,roofHeight:rise,roofSection:[ridge,0] as const,
    roofDirectionDegrees:(Math.atan2(x,-z)*180/Math.PI+360)%360,roofAuthority:'surveyed' as const,roofFitted:true as const,
    ...(roofTower?{roofTower}:{})};
}
