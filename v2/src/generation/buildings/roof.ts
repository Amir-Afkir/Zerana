import { MAX_ROOF_GRID_SIDE } from './model.js';
import type { BuildingFootprint, BuildingPoint, BuildingVertex, RoofHeightGrid, RoofOrientation, SurveyRoofHeightGrid } from './model.js';

export interface PitchedRoofFrame {
  readonly points: readonly [BuildingVertex, BuildingVertex, BuildingVertex, BuildingVertex];
  readonly ridgeLength: number;
  readonly span: number;
}

export function roofDownhill(directionDegrees: number): readonly [number, number] {
  const angle = directionDegrees * Math.PI / 180;
  return [Math.sin(angle), -Math.cos(angle)];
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

function contains([x,z]:BuildingPoint, ring:readonly BuildingPoint[]): boolean {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [a,b]=ring[i]!,[c,d]=ring[j]!;
    if((b>z)!==(d>z) && x<(c-a)*(z-b)/(d-b)+a)inside=!inside;
  }
  return inside;
}

/** Use class-filtered heights only where they cover the mapped building. The
 * roof starts above the occupied facade, so the existing floors still fit. */
export function surveyedRoofRelief(footprint:BuildingFootprint, outer:readonly BuildingVertex[], eave:number):
  { roofHeight:number; roofRelief:RoofHeightGrid } | null {
  const grid=footprint.surveyedRoofHeights;
  if(!grid||footprint.roofHint||footprint.minHeightMeters!==undefined||eave>22)return null;
  const xs=footprint.outer.map(p=>p[0]), zs=footprint.outer.map(p=>p[1]);
  const west=Math.min(...xs),north=Math.min(...zs),east=Math.max(...xs),south=Math.max(...zs);
  const localX=outer.map(p=>p[0]),localZ=outer.map(p=>p[2]);
  const width=Math.max(...localX)-Math.min(...localX), depth=Math.max(...localZ)-Math.min(...localZ);
  if(Math.min(width,depth)<3.5||Math.max(width,depth)>100)return null;
  const columns=Math.min(MAX_ROOF_GRID_SIDE,Math.max(3,Math.ceil(width/2.1)+1));
  const rows=Math.min(MAX_ROOF_GRID_SIDE,Math.max(3,Math.ceil(depth/2.1)+1));
  const heights=new Uint8Array(columns*rows);
  let samples=0, observed=0, high=0, raised=0;
  for(let row=0;row<rows;row++)for(let col=0;col<columns;col++){
    const u=west+(east-west)*col/(columns-1),v=north+(south-north)*row/(rows-1);
    const inside=contains([u,v],footprint.outer)&&!footprint.holes.some(ring=>contains([u,v],ring));
    const actual=roofHeightAt(grid,u,v);
    const rise=Math.round(Math.max(0,Math.min(5.5,actual-eave))*10);
    heights[row*columns+col]=rise;
    if(inside){
      samples++;
      observed+=Number(actual>0);
      raised+=Number(rise>=6);
      high=Math.max(high,rise);
    }
  }
  if(samples<5||observed<.80*samples||raised<Math.max(2,.13*samples)||high<10)return null;
  for(let i=0;i<heights.length;i++)heights[i]=Math.min(high,heights[i]!);
  return {roofHeight:high/10,roofRelief:{columns,rows,heights}};
}
