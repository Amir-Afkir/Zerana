import type { TerrainCellPacket } from '../terrain/terrain-builder.js';
import type { WaterPacket } from '../water/surface.js';
import { HYDRO_POLICY } from './conditioned-elevation.js';

type P = readonly [number, number];
export type HydroContact = readonly [P,P];
interface Triangle {p:readonly P[];height:(p:P)=>number;bounds:readonly [number,number,number,number]}
export interface HydroCertificate {
  readonly testedIntersections:number;
  readonly testedVertices:number;
  readonly waterProjectedAreaSquareMeters:number;
  readonly coveredProjectedAreaSquareMeters:number;
  readonly boundaryProjectionToleranceMeters:number;
  readonly maxTerrainAboveWaterMeters:number|null;
  readonly minClearanceMeters:number|null;
  readonly maxWaterAboveTerrainMeters:number|null;
  readonly maxOpenWaterAboveTerrainMeters?:number|null;
  readonly maxBankContactWidthMeters?:number;
  readonly toleranceMeters:number;
  readonly passed:boolean;
}
function triangleDeterminant(pos: Float32Array, a: number, b: number, c: number): number {
  const ax = pos[3*a]!, az = pos[3*a+2]!;
  const den = (pos[3*b]! - ax) * (pos[3*c+2]! - az) - (pos[3*b+2]! - az) * (pos[3*c]! - ax);
  if(!Number.isFinite(den)||Math.abs(den)<1e-12)throw new Error('HYDRO_PROOF_DEGENERATE');
  return den;
}
function triangle(pos:Float32Array, a:number,b:number,c:number):Triangle {
  const den = triangleDeterminant(pos, a, b, c);
  const pa: P = [pos[3*a]!, pos[3*a+2]!], pb: P = [pos[3*b]!, pos[3*b+2]!], pc: P = [pos[3*c]!, pos[3*c+2]!];
  return {p:den>0?[pa,pb,pc]:[pa,pc,pb],bounds:[Math.min(pa[0],pb[0],pc[0]),Math.min(pa[1],pb[1],pc[1]),
    Math.max(pa[0],pb[0],pc[0]),Math.max(pa[1],pb[1],pc[1])],
    height:q=>{
      const x=q[0]-pa[0],z=q[1]-pa[1],u=(x*(pc[1]-pa[1])-z*(pc[0]-pa[0]))/den,v=((pb[0]-pa[0])*z-(pb[1]-pa[1])*x)/den;
      return pos[3*a+1]!*(1-u-v)+pos[3*b+1]!*u+pos[3*c+1]!*v;
    }};
}
function cross(a:P,b:P,p:P):number{return (b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);}
function clip(subject:readonly P[],boundary:readonly P[]):readonly P[]{
  let output=subject;
  for(let i=0;i<boundary.length&&output.length;i++){
    const a=boundary[i]!,b=boundary[(i+1)%boundary.length]!,input=output,next:P[]=[];
    for(let j=0;j<input.length;j++){
      const p=input[j]!,q=input[(j+1)%input.length]!,cp=cross(a,b,p),cq=cross(a,b,q);
      if(cp>=0)next.push(p);
      if((cp>=0)!==(cq>=0)){const t=cp/(cp-cq);next.push([p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t]);}
    }
    output=next;
  }
  return output;
}
function distanceToContact(p:P,[a,b]:HydroContact):number {
  const x=p[0]-a[0],z=p[1]-a[1],dx=b[0]-a[0],dz=b[1]-a[1];
  const t=Math.max(0,Math.min(1,(x*dx+z*dz)/(dx*dx+dz*dz||1)));
  return Math.hypot(x-t*dx,z-t*dz);
}
/** Certifies the ACTUAL uploaded Float32 triangles in their common ENU frame,
 * not merely the analytic source, samples, triangle centroids or raster pixels.
 * On a convex overlap h_terrain - h_water is affine, so its maximum occurs at
 * an overlap vertex. Every positive-area overlap is covered, via a bounded
 * broad phase; there is no statistical sampling and no mesh modification.
 */
export function certifyHydroTriangles(terrain:TerrainCellPacket,water:WaterPacket,openWaterTriangles?:readonly boolean[],
  banks?:readonly HydroContact[]):HydroCertificate {
  if(water.terrainSourceId!==terrain.sourceId)throw new Error('HYDRO_PROOF_REVISION_MISMATCH');
  if (openWaterTriangles && openWaterTriangles.length!==water.indices.length/3) throw new Error('HYDRO_PROOF_PROVENANCE');
  const ts:Triangle[]=[];
  const hasWater = water.indices.length > 0;
  for (let i = 0; i < terrain.indices.length; i += 3) {
    const a = terrain.indices[i]!, b = terrain.indices[i + 1]!, c = terrain.indices[i + 2]!;
    // Dry cells keep the same validation without building an overlap index.
    if (hasWater) ts.push(triangle(terrain.positions, a, b, c));
    else triangleDeterminant(terrain.positions, a, b, c);
  }
  const bins: number[][] = [], size = 16;
  const bx=terrain.bounds.min[0],bz=terrain.bounds.min[2],sx=(terrain.bounds.max[0]-bx)/size,sz=(terrain.bounds.max[2]-bz)/size;
  if(!(sx>0&&sz>0))throw new Error('HYDRO_PROOF_DEGENERATE');
  const range=(b:Triangle['bounds'])=>[Math.max(0,Math.min(size-1,Math.floor((b[0]-bx)/sx))),Math.max(0,Math.min(size-1,Math.floor((b[1]-bz)/sz))),
    Math.max(0,Math.min(size-1,Math.floor((b[2]-bx)/sx))),Math.max(0,Math.min(size-1,Math.floor((b[3]-bz)/sz)))];
  ts.forEach((t,i)=>{const [x0=0,z0=0,x1=0,z1=0]=range(t.bounds);
    for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++)(bins[z*size+x] ??= []).push(i);
  });
  let operations=0,testedVertices=0,testedIntersections=0,max=-Infinity,min=Infinity,openMin=Infinity,waterArea=0,coveredArea=0,bankWidth=0;
  const boundaryTolerance=.001; // ECEF heights shift the ENU boundary projection slightly.
  for(let i=0;i<water.indices.length;i+=3){
    const openWater=openWaterTriangles?.[i/3]===true;
    const w=triangle(water.positions,water.indices[i]!,water.indices[i+1]!,water.indices[i+2]!);
    const expectedArea=Math.abs(cross(w.p[0]!,w.p[1]!,w.p[2]!))/2;let covered=0;
    const perimeter=w.p.reduce((s,p,i)=>s+Math.hypot(p[0]-w.p[(i+1)%3]![0],p[1]-w.p[(i+1)%3]![1]),0);
    const [x0=0,z0=0,x1=0,z1=0]=range(w.bounds),ids=new Set<number>();
    for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++){
      const bin = bins[z*size+x];
      if (bin) for (const id of bin) ids.add(id);
    }
    for(const id of ids){
      if(++operations>150000)throw new Error('HYDRO_PROOF_BUDGET');
      const t=ts[id]!,b=t.bounds,c=w.bounds;
      if(b[0]>c[2]||b[2]<c[0]||b[1]>c[3]||b[3]<c[1])continue;
      const intersection=clip(w.p,t.p);if(intersection.length<3)continue;
      let area=0;for(let k=1;k+1<intersection.length;k++)area+=Math.abs(cross(intersection[0]!,intersection[k]!,intersection[k+1]!))/2;
      if(area<1e-12)continue;
      covered+=area;testedIntersections++;
      const profile=intersection.map(p=>t.height(p)-w.height(p));
      if(profile.some(d=>!Number.isFinite(d)))throw new Error('HYDRO_PROOF_NONFINITE');
      const tolerance=HYDRO_POLICY.numericalToleranceMeters;
      let contact=false;
      if(banks&&profile.some(d=>d>tolerance)){
        // Check the complete positive part of the intersection. A segment's
        // millimetre-wide buffer is convex, so checking its vertices suffices.
        const above:P[]=[];
        for(let j=0;j<intersection.length;j++){
          const k=(j+1)%intersection.length,a=intersection[j]!,b=intersection[k]!;
          const d=profile[j]!,e=profile[k]!;
          if(d>tolerance)above.push(a);
          if((d>tolerance)!==(e>tolerance)){
            const r=(tolerance-d)/(e-d);
            above.push([a[0]+(b[0]-a[0])*r,a[1]+(b[1]-a[1])*r]);
          }
        }
        // The partition is cut directly against uploaded water triangles.
        // Independently rounded ground vertices can also cross their internal
        // cut edges. Permit that only inside the same metric precision band.
        const waterEdges=w.p.map((p,j)=>[p,w.p[(j+1)%w.p.length]!] as const);
        for(const bank of [...waterEdges,...banks]){
          if(++operations>150000)throw new Error('HYDRO_PROOF_BUDGET');
          const width=Math.max(...above.map(p=>distanceToContact(p,bank)));
          if(width<=boundaryTolerance){bankWidth=Math.max(bankWidth,width);contact=true;break;}
        }
      }
      for(const delta of profile){
        if(!contact||delta<=tolerance)max=Math.max(max,delta);
        min=Math.min(min,delta);
        if(openWater)openMin=Math.min(openMin,delta);
        testedVertices++;
      }
    }
    if(Math.abs(covered-expectedArea)>Math.max(1e-8,perimeter*boundaryTolerance))throw new Error('HYDRO_PROOF_COVERAGE');
    waterArea+=expectedArea;coveredArea+=covered;
  }
  if(water.triangleCount>0&&!testedIntersections)throw new Error('HYDRO_PROOF_NO_OVERLAP');
  return {testedIntersections,testedVertices,waterProjectedAreaSquareMeters:waterArea,coveredProjectedAreaSquareMeters:coveredArea,boundaryProjectionToleranceMeters:boundaryTolerance,maxTerrainAboveWaterMeters:max===-Infinity?null:max,minClearanceMeters:max===-Infinity?null:-max,maxWaterAboveTerrainMeters:min===Infinity?null:-min,
    ...(openWaterTriangles?{maxOpenWaterAboveTerrainMeters:openMin===Infinity?null:-openMin}:{}),
    ...(banks?{maxBankContactWidthMeters:bankWidth}:{}),
    toleranceMeters:HYDRO_POLICY.numericalToleranceMeters,passed:max<=HYDRO_POLICY.numericalToleranceMeters};
}
