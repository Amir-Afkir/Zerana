import type { BuildingFootprint, BuildingPoint, BuildingProfile, BuildingStoreyStep, BuildingVertex, RoofOrientation, SurveyRoofHeightGrid, WallStation } from './model.js';
import { splitStoreyStep } from './storey-step.js';
import { minimumFacadeHeight, validStoreyStepHeight } from './storeys.js';

interface RoofSurveySamples {
  readonly grid:SurveyRoofHeightGrid;
  readonly holes:BuildingFootprint['holes'];
  readonly extent:readonly [number,number,number,number];
  readonly regular:Map<number,Float64Array>;
  classified?:{u:number;v:number;height:number}[];
}

// Footprints and survey revisions are immutable. Reuse the geographic
// observations between the near and far meshes, each with its own local frame.
const roofSurveySamples=new WeakMap<BuildingFootprint['outer'],RoofSurveySamples>();

function surveySamples(footprint:BuildingFootprint,grid:SurveyRoofHeightGrid):RoofSurveySamples {
  const cached=roofSurveySamples.get(footprint.outer);
  if(cached?.grid===grid&&cached.holes===footprint.holes)return cached;
  const us=footprint.outer.map(p=>p[0]),vs=footprint.outer.map(p=>p[1]);
  const result:RoofSurveySamples={grid,holes:footprint.holes,
    extent:[Math.min(...us),Math.min(...vs),Math.max(...us),Math.max(...vs)],regular:new Map()};
  roofSurveySamples.set(footprint.outer,result);
  return result;
}

export function surveyRoofSamples(footprint:BuildingFootprint,outer:readonly BuildingVertex[]){
  const grid=footprint.surveyedRoofHeights;
  if(!grid)return [];
  const observations=surveySamples(footprint,grid);
  const [u0,v0,u1,v1]=observations.extent;
  const xs=outer.map(p=>p[0]), zs=outer.map(p=>p[2]);
  const x0=Math.min(...xs),z0=Math.min(...zs);
  const mx=(Math.max(...xs)-x0)/(u1-u0),mz=(Math.max(...zs)-z0)/(v1-v0);
  if(!observations.classified){
    const [west,north,east,south]=grid.bounds;
    const step=Math.max(1,Math.floor(Math.max(grid.columns,grid.rows)/24));
    const classified:NonNullable<RoofSurveySamples['classified']>=[];
    for(let row=0;row<grid.rows;row+=step)for(let col=0;col<grid.columns;col+=step){
      const height=grid.heights[row*grid.columns+col]!;
      if(!height)continue;
      const u=west+(east-west)*col/(grid.columns-1),v=north+(south-north)*row/(grid.rows-1);
      if(contains([u,v],footprint.outer)&&!footprint.holes.some(hole=>contains([u,v],hole)))
        classified.push({u,v,height:height/10});
    }
    observations.classified=classified;
  }
  return observations.classified.map(({u,v,height}):{point:BuildingPoint;height:number}=>
    ({point:[x0+mx*(u-u0),z0+mz*(v-v0)],height}));
}

export interface PitchedRoofFrame {
  readonly points: readonly [BuildingVertex, BuildingVertex, BuildingVertex, BuildingVertex];
  readonly ridgeLength: number;
  readonly span: number;
}

export function roofDownhill(directionDegrees: number): readonly [number, number] {
  const angle = directionDegrees * Math.PI / 180;
  return [Math.sin(angle), -Math.cos(angle)];
}

/** Group near-parallel walls by their perpendicular. Straight walls split
 * across several segments still carry the same weight as an unbroken wall. */
export function roofWallAxes(ring:readonly BuildingPoint[],minimumWall:number,capacity:number,
  edges?:readonly number[]) {
  const walls=ring.flatMap(([x,z],i)=>{
    if(edges?.[i]===-1)return [];
    const [u,v]=ring[(i+1)%ring.length]!,dx=u-x,dz=v-z,length=Math.hypot(dx,dz);
    if(length<minimumWall)return [];
    const [nx,nz]=dx<0||Math.abs(dx)<1e-8&&dz<0?[dz/length,-dx/length]:[-dz/length,dx/length];
    return [{x:nx,z:nz,length}];
  }).sort((a,b)=>b.length-a.length||a.x-b.x||a.z-b.z);
  const groups:{axis:typeof walls[number];x:number;z:number;length:number}[]=[];
  for(const wall of walls){
    const group=groups.find(({axis})=>Math.abs(axis.x*wall.x+axis.z*wall.z)>.991);
    if(!group){
      groups.push({axis:wall,x:wall.x*wall.length,z:wall.z*wall.length,length:wall.length});
      continue;
    }
    const sign=Math.sign(group.axis.x*wall.x+group.axis.z*wall.z);
    group.x+=sign*wall.x*wall.length;
    group.z+=sign*wall.z*wall.length;
    group.length+=wall.length;
  }
  return groups.sort((a,b)=>b.length-a.length||a.axis.x-b.axis.x||a.axis.z-b.axis.z)
    .slice(0,capacity).map(({x,z,length})=>{
      const norm=Math.hypot(x,z);
      return {x:x/norm,z:z/norm,length};
    });
}

/** Select a ridge along one of the edge pairs of a roughly rectangular plan. */
export function pitchedRoofFrame(
  ring: readonly BuildingVertex[], orientation?: RoofOrientation, directionDegrees?: number,
): PitchedRoofFrame | null {
  if (ring.length !== 4) return null;
  const signedArea = ring.reduce((sum, [x,,z], index) => {
    const next = ring[(index + 1) % 4]!;
    return sum + x * next[2] - z * next[0];
  }, 0);
  const points = signedArea > 0 ? ring : [...ring].reverse();
  const edges = points.map(([x,,z], index) => {
    const next = points[(index + 1) % 4]!;
    const dx = next[0] - x, dz = next[2] - z, length = Math.hypot(dx, dz);
    return { x: dx / length, z: dz / length, length };
  });
  if (edges.some((edge,i) => {
    const next = edges[(i + 1) % 4]!;
    return edge.length < 0.5 || edge.x * next.z - edge.z * next.x < 0.8;
  })) return null;

  const lengths = [(edges[0]!.length + edges[2]!.length) / 2, (edges[1]!.length + edges[3]!.length) / 2] as const;
  const along = Math.abs(lengths[0] - lengths[1]) >= 0.01
    ? Number(lengths[0] < lengths[1]) : Number(Math.abs(edges[0]!.x) < Math.abs(edges[1]!.x));
  let axis = orientation === 'across' ? 1 - along : along;
  if (directionDegrees !== undefined) {
    const [x,z] = roofDownhill(directionDegrees);
    const acrossSlope = edges.slice(0,2).map(edge => Math.abs(edge.x * z - edge.z * x));
    if (Math.abs(acrossSlope[0]! - acrossSlope[1]!) > 1e-8) axis = Number(acrossSlope[0]! < acrossSlope[1]!);
  }
  return {
    points: [points[axis]!,points[(axis + 1) % 4]!,points[(axis + 2) % 4]!,points[(axis + 3) % 4]!],
    ridgeLength: lengths[axis]!, span: lengths[1 - axis]!,
  };
}

/** Recover the roof axes of a compact polygon whose mapped edges have extra
 * nodes. The walls still follow the original, unsimplified outline. */
export function compactRoofAxis(ring: readonly BuildingVertex[], orientation?: RoofOrientation, directionDegrees?: number):
  { direction: number; span: number } | null {
  if (ring.length<5 || ring.length>24) return null;
  const [ox,,oz]=ring[0]!, points=ring.map(([x,,z])=>[x-ox,z-oz] as const);
  const area=Math.abs(points.reduce((sum,[x,z],i)=> {
    const [a,b]=points[(i+1)%points.length]!;
    return sum+x*b-z*a;
  },0))*.5;
  const extent=(x:number,z:number):number=>{
    const values=points.map(point=>point[0]*x+point[1]*z);
    return Math.max(...values)-Math.min(...values);
  };
  let best: { x:number; z:number; length:number; span:number } | undefined;
  for (const [i,[x,z]] of points.entries()) {
    const [a,b]=points[(i+1)%points.length]!, dx=a-x, dz=b-z, size=Math.hypot(dx,dz);
    if(size<1.4)continue;
    const u=dx/size,v=dz/size, length=extent(u,v),span=extent(-v,u);
    if(!best||length*span<best.length*best.span-1e-6)best={x:u,z:v,length,span};
  }
  if(!best||area<.88*best.length*best.span||Math.min(best.length,best.span)<3.15||
    Math.max(best.length,best.span)>Math.min(best.length,best.span)*3.1)return null;
  if(directionDegrees!==undefined){
    const [dx,dz]=roofDownhill(directionDegrees);
    return {direction:directionDegrees,span:extent(dx,dz)};
  }
  const across=(best.length<best.span)!==(orientation==='across');
  const [x,z]=across ? [-best.z,best.x] : [best.x,best.z];
  const span=across ? best.length : best.span;
  const direction=(Math.atan2(-z,-x)*180/Math.PI+360)%360;
  return {direction,span};
}

function roofHeightAt(grid: SurveyRoofHeightGrid, u: number, v: number): number {
  const [west,north,east,south]=grid.bounds;
  const x=(u-west)/(east-west)*(grid.columns-1), z=(v-north)/(south-north)*(grid.rows-1);
  const col=Math.round(x), row=Math.round(z);
  let total=0, weight=0;
  for(let j=Math.max(0,row-1);j<=Math.min(grid.rows-1,row+1);j++){
    for(let i=Math.max(0,col-1);i<=Math.min(grid.columns-1,col+1);i++){
      const height=grid.heights[j*grid.columns+i]!;
      if(!height)continue;
      const factor=Math.max(0,1.8-Math.hypot(i-x,j-z))**3;
      total+=height*factor;
      weight+=factor;
    }
  }
  return weight>.02 ? total/weight/10 : 0;
}

function regularSurveyHeights(samples:RoofSurveySamples,columns:number,rows:number){
  const key=columns*32+rows,existing=samples.regular.get(key);
  if(existing)return existing;
  // Keep the near/far sampling grids and a few alternative resolutions.
  if(samples.regular.size>=6)samples.regular.delete(samples.regular.keys().next().value!);
  const heights=new Float64Array(columns*rows).fill(NaN);
  samples.regular.set(key,heights);
  return heights;
}

export function surveyRoofHeightAt(footprint:BuildingFootprint,[u,v]:BuildingPoint):number|undefined {
  const grid=footprint.surveyedRoofHeights;
  return grid?roofHeightAt(grid,u,v)||undefined:undefined;
}

function contains([x,z]:BuildingPoint, ring:readonly BuildingPoint[]): boolean {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [a,b]=ring[i]!,[c,d]=ring[j]!;
    if((b>z)!==(d>z) && x<(c-a)*(z-b)/(d-b)+a)inside=!inside;
  }
  return inside;
}

type PlanarRoof = 'flat'|'gable'|'hip'|'shed';

interface SurveyPlanarRoof {
  height?:number;
  roofStyle:PlanarRoof;
  roofHeight:number;
  roofDirectionDegrees?:number;
  roofSection?:readonly [number,number];
  roofAuthority:'surveyed';
  roofFitted:true;
}

export function canFitRoofPlanes(footprint:BuildingFootprint):boolean {
  const {roofHint,roofDirectionDegrees,roofOrientation,roofPitchDegrees,roofHeightMeters,minHeightMeters}=footprint;
  return minHeightMeters===undefined&&roofDirectionDegrees===undefined&&roofOrientation===undefined&&
    roofPitchDegrees===undefined&&roofHeightMeters===undefined&&
    (roofHint===undefined||roofHint==='gable'||roofHint==='hip'||roofHint==='shed');
}

function measuredEaveAndRise(heights:readonly number[], weights:readonly number[]) {
  let eave=0,rise=0;
  for(let pass=0;pass<3;pass++){
    let count=0,x=0,y=0,xx=0,xy=0;
    for(const [i,t] of weights.entries()){
      const observed=heights[i]!;
      const influence=pass===0?1:Math.min(1,.70/Math.max(.001,Math.abs(observed-eave-t*rise)));
      count+=influence;
      x+=influence*t;
      y+=influence*observed;
      xx+=influence*t*t;
      xy+=influence*t*observed;
    }
    if(count*xx-x*x<.01)return null;
    rise=(count*xy-x*y)/(count*xx-x*x);
    eave=(y-x*rise)/count;
  }
  return {eave,rise};
}

/** Use class-filtered heights to fit a small set of roof forms. Samples never
 * become rendered vertices. The same planes cover both scene levels. */
export function fitSurveyRoof(footprint:BuildingFootprint, outer:readonly BuildingVertex[], eave:number,
  profile:BuildingProfile, step:BuildingStoreyStep|null):SurveyPlanarRoof|null {
  const grid=footprint.surveyedRoofHeights;
  if(!grid||!canFitRoofPlanes(footprint)||eave>22)return null;
  const observations=surveySamples(footprint,grid);
  const [west,north,east,south]=observations.extent;
  const localX=outer.map(p=>p[0]),localZ=outer.map(p=>p[2]),westX=Math.min(...localX),northZ=Math.min(...localZ);
  const width=Math.max(...localX)-westX, depth=Math.max(...localZ)-northZ;
  if(Math.min(width,depth)<3.5||Math.max(width,depth)>100)return null;
  const stepped=step?splitStoreyStep(outer,step).upper:null;
  const ring=stepped?.ring??outer;
  const outline=ring.map(([x,,z]):BuildingPoint=>[x,z]);
  const columns=Math.min(13,Math.max(5,Math.ceil(width/1.7)+1)),rows=Math.min(13,Math.max(5,Math.ceil(depth/1.7)+1));
  const heightsOnGrid=regularSurveyHeights(observations,columns,rows);
  const samples:{x:number;z:number;height:number;rise:number}[]=[];
  let contained=0;
  for(let row=0;row<rows;row++)for(let col=0;col<columns;col++){
    const a=(col+.5)/columns,b=(row+.5)/rows;
    const x=westX+width*a,z=northZ+depth*b,u=west+(east-west)*a,v=north+(south-north)*b;
    if(!contains([x,z],outline)||footprint.holes.some(ring=>contains([u,v],ring)))continue;
    contained++;
    const index=row*columns+col;
    const previous=heightsOnGrid[index]!;
    const actual=Number.isNaN(previous)?heightsOnGrid[index]=roofHeightAt(grid,u,v):previous;
    if(actual>0)samples.push({x,z,height:actual,rise:Math.max(0,Math.min(5.5,actual-eave))});
  }
  if(samples.length<9||samples.length<.80*contained)return null;
  const rises=samples.map(p=>p.rise).sort((a,b)=>a-b), crest=rises[Math.floor((rises.length-1)*.86)]!;
  if(crest<.45)return footprint.roofHint ? null :
    {roofStyle:'flat' as const,roofHeight:0,roofAuthority:'surveyed' as const,roofFitted:true as const};
  const utility=footprint.kind==='industrial'||['warehouse','workshop','garage','shed','station'].includes(footprint.typology??'');
  const terraceContext=profile==='modern'||profile==='maghreb'||profile==='makkah';
  const residentialMain=footprint.kind==='residential'&&!utility&&eave>=5&&Math.min(width,depth)>=7;
  const distinct=roofWallAxes(outline,1.3,8,stepped?.edges);
  if(!distinct.length)return null;
  const penalty:Record<PlanarRoof,number>={flat:0,gable:utility ? .09 : terraceContext ? .13 : 0,
    hip:utility ? .15 : terraceContext ? .13 : .035,shed:utility ? 0 : residentialMain ? .48 : .15};
  const loss=(error:number)=> error<=.55 ? error*error : 1.10*error-.3025;
  const flat=samples.reduce((sum,p)=>sum+loss(p.rise),0)/samples.length;
  let best:{style:PlanarRoof;rise:number;direction?:number;error:number}={style:'flat',rise:0,error:flat};
  // Revisit a low estimated wall line when the scan has enough headroom to
  // support another storey. Keep tagged eaves and storey cuts authoritative.
  const canRefitEave=!step&&!utility&&!footprint.heightReference&&!footprint.roofHint&&
    footprint.levels!==1&&(footprint.levels===null||eave<minimumFacadeHeight(footprint.levels))&&
    eave<8&&samples.length>=18&&crest>=3.2;
  const heights=samples.map(p=>p.height);
  let measured:{style:'gable'|'hip';eave:number;rise:number;direction:number;ridge:number;error:number}|undefined;
  for(const [index,axis] of distinct.entries()){
    const [x,z]=[axis.x,axis.z];
    const limits=(axisX:number,axisZ:number)=>{
      const values=outline.map(([u,v])=>u*axisX+v*axisZ);
      return [Math.min(...values),Math.max(...values)] as const;
    };
    const [v0,v1]=limits(x,z),[u0,u1]=limits(-z,x), span=v1-v0,length=u1-u0;
    if(Math.min(span,length)<2.6)continue;
    const direction=(Math.atan2(x,-z)*180/Math.PI+360)%360;
    const projected=samples.map(p=>[(p.x*x+p.z*z-v0)/span,(-p.x*z+p.z*x-u0)/length]);
    const hipInset=Math.min(.34,span/(2.4*length));
    const candidates=[
      {style:'gable',direction,unit:([v]:number[])=>2*Math.min(v!,1-v!)},
      {style:'hip',direction,unit:([v,u]:number[])=>Math.min(2*Math.min(v!,1-v!),Math.min(u!,1-u!)/hipInset)},
      {style:'shed',direction,unit:([v]:number[])=>1-v!},
      {style:'shed',direction:(direction+180)%360,unit:([v]:number[])=>v!},
    ] as const;
    for(const {style,direction,unit} of candidates){
      if(footprint.roofHint&&footprint.roofHint!==style)continue;
      const weights=projected.map(point=>Math.max(0,unit(point)));
      const norm=weights.reduce((sum,w)=>sum+w*w,0);
      if(norm<.2)continue;
      const estimate=weights.reduce((sum,w,i)=>sum+w*samples[i]!.rise,0)/norm;
      let sum=0, weightedNorm=0;
      for(const [i,w] of weights.entries()){
        const observed=samples[i]!.rise;
        const influence=Math.min(1,.70/Math.max(.001,Math.abs(observed-w*estimate)));
        sum+=w*observed*influence;
        weightedNorm+=w*w*influence;
      }
      const rise=Math.min(5.5,span*(style==='shed'?1.05:.61),sum/weightedNorm);
      if(rise<.60)continue;
      const error=weights.reduce((sum,w,i)=>sum+loss(Math.abs(samples[i]!.rise-w*rise)),0)/samples.length;
      const score=error+penalty[style]+.08*index/Math.max(1,distinct.length-1);
      if(score<best.error)best={style,rise,direction,error:score};
    }
    if(!canRefitEave)continue;
    for(const ridge of [.5,.42,.58,.34,.66]){
      const onSide=(side:number)=>projected.filter(([v])=>side*(v!-ridge)>.18).length;
      if(Math.min(onSide(-1),onSide(1))<Math.max(3,.13*samples.length))continue;
      for(const style of ridge===.5 ? ['gable','hip'] as const : ['gable'] as const){
        const weights=projected.map(([v,u])=>{
          const across=Math.min(v!/ridge,(1-v!)/(1-ridge));
          return Math.max(0,style==='hip'?Math.min(across,Math.min(u!,1-u!)/hipInset):across);
        });
        const fit=measuredEaveAndRise(heights,weights);
        if(!fit||fit.eave<eave+.60||fit.eave>eave+4.4||fit.rise<.75||
          fit.rise>5.5||fit.rise>span*Math.min(ridge,1-ridge)*1.25)continue;
        const error=weights.reduce((sum,w,i)=>sum+loss(Math.abs(heights[i]!-fit.eave-w*fit.rise)),0)/samples.length;
        const score=error+(style==='hip'?.04:0)+Math.abs(ridge-.5)*.28+.08*index/Math.max(1,distinct.length-1);
        if(score<(measured?.error??.56))measured={style,...fit,direction,ridge,error:score};
      }
    }
  }
  if(measured&&measured.error<best.error*.66)return {
    height:Math.round(measured.eave*100)/100,roofStyle:measured.style,
    roofHeight:Math.round(measured.rise*100)/100,roofDirectionDegrees:measured.direction,
    ...(measured.ridge===.5?{}:{roofSection:[measured.ridge,0] as const}),
    roofAuthority:'surveyed' as const,roofFitted:true as const,
  };
  if(best.style==='flat'||best.error>=flat*.87)return null;
  return {roofStyle:best.style,roofHeight:Math.round(best.rise*100)/100,roofDirectionDegrees:best.direction!,
    roofAuthority:'surveyed' as const,roofFitted:true as const};
}


const surveyAxes=Array.from({length:18},(_,i)=>[Math.cos(i*Math.PI/18),Math.sin(i*Math.PI/18)] as const);

function storeyCut(ring:readonly BuildingVertex[], along:readonly number[], boundary:number, lowBelow:boolean, height:number) {
  let start:WallStation|undefined, end:WallStation|undefined;
  for(let i=0;i<ring.length;i++){
    const next=(i+1)%ring.length, a=along[i]!-boundary,b=along[next]!-boundary;
    if((a<0)===(b<0))continue;
    const t=a/(a-b), [x,,z]=ring[i]!,[u,,v]=ring[next]!;
    if(Math.min(t,1-t)*Math.hypot(u-x,v-z)<.30)return null;
    if((b<0)===lowBelow){if(start)return null;start=[i,t];}
    else {if(end)return null;end=[i,t];}
  }
  if(!start||!end)return null;
  return validStoreyCut(ring,{start,end,height});
}

function validStoreyCut(ring:readonly BuildingVertex[],step:BuildingStoreyStep) {
  const {lower,upper}=splitStoreyStep(ring,step);
  const area=(outline:readonly BuildingVertex[])=>Math.abs(outline.reduce((sum,[x,,z],i)=>{
    const [u,,v]=outline[(i+1)%outline.length]!;
    return sum+x*v-z*u;
  },0))*.5;
  const bottom=area(lower.ring),top=area(upper.ring);
  const a=lower.ring[0]!,b=lower.ring.at(-1)!;
  return Math.hypot(b[0]-a[0],b[2]-a[2])>=4 && Math.min(bottom,top)>=Math.max(20,.22*(bottom+top)) ? step : null;
}

function bentStoreyCut(ring:readonly BuildingVertex[],outline:readonly BuildingPoint[],projected:readonly BuildingPoint[],
  corner:BuildingPoint,boundary:BuildingPoint,sign:BuildingPoint,normal:BuildingPoint,height:number) {
  let start:WallStation|undefined, end:WallStation|undefined;
  for(const [i,p] of projected.entries()){
    const q=projected[(i+1)%ring.length]!;
    const a=p.map((n,j)=>(n-boundary[j]!)*sign[j]!);
    const b=q.map((n,j)=>(n-boundary[j]!)*sign[j]!);
    for(let axis=0;axis<2;axis++){
      if((a[axis]!<0)===(b[axis]!<0))continue;
      const t=a[axis]!/(a[axis]!-b[axis]!), other=1-axis;
      if(a[other]!+t*(b[other]!-a[other]!)<.20)continue;
      const [x,z]=outline[i]!,[u,v]=outline[(i+1)%ring.length]!;
      const wall:[number,number]=[x+(u-x)*t,z+(v-z)*t];
      if(Math.min(t,1-t)*Math.hypot(u-x,v-z)<.30||Math.hypot(wall[0]-corner[0],wall[1]-corner[1])<2.8||
        ![.15,.45,.75,.93].every(s=>contains([wall[0]+(corner[0]-wall[0])*s,wall[1]+(corner[1]-wall[1])*s],outline)))return null;
      if(b[axis]!<0){if(start)return null;start=[i,t];}
      else {if(end)return null;end=[i,t];}
    }
  }
  if(!start||!end||start[0]===end[0])return null;
  return validStoreyCut(ring,{start,end,height,corner:normal});
}

/** Fit a change of storey where two substantial bands of classified
 * roof heights separate cleanly. The ground-storey floor plan stays whole. */
export function surveyedStoreyStep(footprint:BuildingFootprint,outer:readonly BuildingVertex[],height:number,eave:number): BuildingStoreyStep|null {
  const grid=footprint.surveyedRoofHeights;
  if(!grid||footprint.holes.length||!validStoreyStepHeight(height,eave)||outer.length!==footprint.outer.length)return null;
  const xs=outer.map(p=>p[0]),zs=outer.map(p=>p[2]),west=Math.min(...xs),north=Math.min(...zs);
  const width=Math.max(...xs)-west,depth=Math.max(...zs)-north;
  if(Math.min(width,depth)<6||Math.max(width,depth)>46)return null;
  const observations=surveySamples(footprint,grid);
  const [minU,minV,maxU,maxV]=observations.extent,du=maxU-minU,dv=maxV-minV;
  const side=Math.min(16,Math.max(7,Math.ceil(Math.max(width,depth)/1.6)));
  const heightsOnGrid=regularSurveyHeights(observations,side,side);
  const samples:{x:number;z:number;kind:-1|0|1}[]=[];
  let lower=0,upper=0;
  for(let j=0;j<side;j++)for(let i=0;i<side;i++){
    const a=(i+.5)/side,b=(j+.5)/side,x=minU+a*du,z=minV+b*dv;
    if(!contains([x,z],footprint.outer))continue;
    const index=j*side+i;
    const previous=heightsOnGrid[index]!;
    const elevation=Number.isNaN(previous)?heightsOnGrid[index]=roofHeightAt(grid,x,z):previous;
    const kind=elevation>=Math.max(height+1.6,eave-.65)?1:elevation>=height-1.10&&elevation<=height+.62?-1:0;
    samples.push({x:west+a*width,z:north+b*depth,kind});
    lower+=Number(kind===-1);upper+=Number(kind===1);
  }
  const total=samples.length;
  if(Math.min(lower,upper)<Math.max(9,total*.18)||lower+upper<total*.66)return null;
  const ring=outer.map(([x,,z]):BuildingPoint=>[x,z]);
  const structuralAxes=roofWallAxes(ring,3,3);
  const scorePartition=(count:number,low:number,high:number)=>{
    if(Math.min(count,total-count)<total*.23)return 0;
    const recallLow=low/lower,recallHigh=high/upper;
    const precisionLow=low/count,precisionHigh=high/(total-count);
    if(Math.min(recallLow,recallHigh)<.82||Math.min(precisionLow,precisionHigh)<.69)return 0;
    return Math.min(recallLow,recallHigh)+.25*(recallLow+recallHigh+precisionLow+precisionHigh);
  };
  let best:BuildingStoreyStep|null=null, bestScore=0;
  for(const [x,z] of surveyAxes){
    const projected=outer.map(p=>p[0]*x+p[2]*z),lo=Math.min(...projected),span=Math.max(...projected)-lo;
    const values=samples.map(p=>p.x*x+p.z*z);
    const alignment=structuralAxes.length?Math.max(...structuralAxes.map(axis=>Math.abs(axis.x*x+axis.z*z))):1;
    const diagonalPenalty=.19*Math.min(1,(1-alignment)/.25);
    for(let i=4;i<=16;i++){
      const boundary=lo+span*i/20;
      let a=0,low=0,high=0;
      for(let j=0;j<total;j++)if(values[j]!<boundary){a++;low+=Number(samples[j]!.kind===-1);high+=Number(samples[j]!.kind===1);}
      if(Math.min(a,total-a)<total*.23)continue;
      const lowBelow=low/lower>high/upper;
      const score=(lowBelow?scorePartition(a,low,upper-high):scorePartition(total-a,lower-low,high))-diagonalPenalty;
      if(score<=bestScore)continue;
      const step=storeyCut(outer,projected,boundary,lowBelow,height);
      if(step){best=step;bestScore=score;}
    }
  }
  if(bestScore>1.91||outer.length<6||total<76)return best;
  // Test corners against the longest wall directions. The high patch has
  // to fit both lines measurably better than a single diagonal.
  for(const {x,z} of structuralAxes.slice(0,2)){
    const project=([u,v]:BuildingPoint):BuildingPoint=>[u*x+v*z,-u*z+v*x];
    const outline=ring.map(project),cloud=samples.map(p=>project([p.x,p.z]));
    for(const sign of [[1,1],[1,-1],[-1,1],[-1,-1]] as const){
      const limits=[0,1].map(axis=>{
        const heights=cloud.filter((_,j)=>samples[j]!.kind===1).map(p=>p[axis]!*sign[axis]!).sort((a,b)=>a-b);
        const edge=heights[Math.floor((heights.length-1)*.07)]!;
        return [-2.4,-1.6,-.8,0,.8,1.6].map(offset=>(edge+offset)*sign[axis]!);
      });
      for(const u of limits[0]!)for(const v of limits[1]!){
        const cx=u*x-v*z,cz=u*z+v*x;
        if(!contains([cx,cz],ring))continue;
        let count=0,low=0,high=0;
        for(const [j,[a,b]] of cloud.entries()){
          const inUpper=(a-u)*sign[0]>=0&&(b-v)*sign[1]>=0;
          if(inUpper){high+=Number(samples[j]!.kind===1);continue;}
          count++;low+=Number(samples[j]!.kind===-1);
        }
        const score=scorePartition(count,low,high)-.065;
        if(score<=bestScore)continue;
        const step=bentStoreyCut(outer,ring,outline,[cx,cz],[u,v],sign,[(cx-west)/width,(cz-north)/depth],height);
        if(step){best=step;bestScore=score;}
      }
    }
  }
  return best;
}
