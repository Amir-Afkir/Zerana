import catalogue from './catalog/loire-current.json';
import { regionalMercator } from './contract.mjs';
import { value } from '../../src/generation/roads/exact.ts';
import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';

export const LOIRE_CURRENT_REVISION=catalogue.revision;
export const LOIRE_CURRENT_CREDIT='<a href="https://geoservices.ign.fr/bdtopo">© IGN · BD TOPO Hydrographie</a>';

const axes=catalogue.reaches.flatMap(([,widthClass,path])=>{
  const coordinates=path.map(regionalMercator);
  return coordinates.slice(1).map((end,i)=>{
    // Broader channels carry the visual current to the banks. This reach
    // controls the blend between surveyed traces, independently of water level.
    return [...coordinates[i],...end,widthClass===120?164:widthClass===50?60:26,.9,true];
  });
});

export function loireCurrentAxes(core){
  const west=value(core.west),east=value(core.east),north=value(core.north),south=value(core.south);
  const [mx,my]=metricFactors(Math.abs(north-.5)>Math.abs(south-.5)?north:south);
  return axes.filter(([u,v,x,y,reach])=>Math.max(u,x)>=west-reach/mx&&Math.min(u,x)<=east+reach/mx&&
    Math.max(v,y)>=north-reach/my&&Math.min(v,y)<=south+reach/my);
}
