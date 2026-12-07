import { isHighRise, type BuildingKind, type BuildingPoint, type BuildingTypology } from './model.js';

export const MAX_BALCONY_CLEARANCE_METERS = 4;

export function canPlanBalconies(building: {kind:BuildingKind; typology?:BuildingTypology; floors:number; height:number; sourceKey:string;
  minHeightMeters?:number; windowlessShaft?:boolean; stationEntrances?:readonly unknown[]}):boolean {
  return building.kind==='residential'&&building.floors>=2&&building.minHeightMeters===undefined&&
    !building.windowlessShaft&&!isHighRise({height:building.height,floors:building.floors})&&
    !building.stationEntrances?.length&&!building.sourceKey.startsWith('regional/')&&
    (building.typology==='apartment'||building.typology==='unknown'&&building.floors>=3);
}

/** Free distance across the usable width of a facade, in the footprint's frame. */
export function balconyClearance(a: BuildingPoint, b: BuildingPoint, winding: number, metric: BuildingPoint,
  rings: readonly (readonly BuildingPoint[])[]): number {
  const dx=(b[0]-a[0])*metric[0], dz=(b[1]-a[1])*metric[1];
  const length=Math.hypot(dx,dz);
  if(length<2)return 0;
  const tx=dx/length, tz=dz/length;
  const project=([u,v]:BuildingPoint):BuildingPoint=>{
    const x=(u-a[0])*metric[0], z=(v-a[1])*metric[1];
    return [x*tx+z*tz,winding*(x*tz-z*tx)];
  };
  const margin=.34;
  let clearance=MAX_BALCONY_CLEARANCE_METERS;
  for(const ring of rings){
    if(!ring.length)continue;
    let previous=project(ring[ring.length-1]!);
    for(const vertex of ring){
      const current=project(vertex);
      const [x,y]=previous, [u,v]=current;
      previous=current;
      if(Math.max(x,u)<margin||Math.min(x,u)>length-margin||Math.max(y,v)<.004)continue;
      const lo=x===u ? 0 : Math.max(0,Math.min((margin-x)/(u-x),(length-margin-x)/(u-x)));
      const hi=x===u ? 1 : Math.min(1,Math.max((margin-x)/(u-x),(length-margin-x)/(u-x)));
      const from=y+(v-y)*lo, to=y+(v-y)*hi;
      if(Math.max(from,to)>=.004)clearance=Math.min(clearance,Math.max(0,Math.min(from,to)));
    }
  }
  return Math.floor(clearance*20+1e-6)/20;
}
