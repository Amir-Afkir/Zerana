import type { BuildingStoreyStep, BuildingVertex, WallStation } from './model.js';

export function wallStationPoint(outer:readonly BuildingVertex[],[edge,fraction]:WallStation):BuildingVertex {
  const [a,b]=[outer[edge]!,outer[(edge+1)%outer.length]!];
  return [a[0]+(b[0]-a[0])*fraction,a[1]+(b[1]-a[1])*fraction,a[2]+(b[2]-a[2])*fraction];
}

function perimeterPath(outer:readonly BuildingVertex[],start:WallStation,end:WallStation){
  const ring=[wallStationPoint(outer,start)], edges=[start[0]];
  let edge=(start[0]+1)%outer.length;
  while(edge!==end[0]){
    ring.push(outer[edge]!);
    edges.push(edge);
    edge=(edge+1)%outer.length;
  }
  ring.push(outer[edge]!);
  if(end[1]>0){ring.push(wallStationPoint(outer,end));edges.push(edge);}
  edges.push(-1);
  return {ring,edges};
}

/** Close both parts with the same chord. The original ground floor is the
 * union of the two, including its whole original facade and all its doors. */
export function splitStoreyStep(outer:readonly BuildingVertex[],step:BuildingStoreyStep){
  const [lower,upper]=splitBuildingOutline(outer,step.start,step.end);
  return {lower,upper};
}

export function splitBuildingOutline(outer:readonly BuildingVertex[],start:WallStation,end:WallStation){
  return [perimeterPath(outer,start,end),perimeterPath(outer,end,start)] as const;
}

export function upperEdgeRange(step:BuildingStoreyStep, edge:number, perimeter:number):readonly [number,number] | null {
  if(edge===step.start[0])return [0,step.start[1]];
  if(edge===step.end[0])return [step.end[1],1];
  const station=(edge-step.start[0]+perimeter)%perimeter;
  const last=(step.end[0]-step.start[0]+perimeter)%perimeter;
  return station<last?null:[0,1];
}
