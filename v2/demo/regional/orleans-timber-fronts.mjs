import { geodeticDegrees } from '../../src/geo/geodetic.ts';
import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';

// The municipal heritage survey inventories these fronts. The addresses
// match two provider footprints. 264 and 266 share one mapped envelope.
// The point on the street identifies the public face of each envelope.
const streetFronts = new Map([
  ['113977822', { street:[1.907450,47.899992], color:0x594637 }],
  ['113978176', { street:[1.907215,47.899972], color:0x554237 }],
]);

export function orleansTimberFront(building, anchor, edges) {
  const providerId=/^mapbox\.mapbox-streets-v8\/building\/(\d+)\//.exec(building.id)?.[1];
  const frontage=streetFronts.get(providerId);
  if(!frontage||!anchor||building.minHeightMeters!==undefined||building.floors<2)return undefined;
  const [x,,z]=ecefToThreeLocal(geodeticToEcef(geodeticDegrees(...frontage.street,0)),anchor);
  let face, nearest=12;
  for(const edge of edges){
    if(edge.partyWall||edge.length<2.8)continue;
    const dx=x-edge.a[0],dz=z-edge.a[2];
    const along=dx*edge.dx+dz*edge.dz,outward=dx*edge.dz-dz*edge.dx;
    if(outward<=0||along<.12||along>edge.length-.12||outward>=nearest)continue;
    face=edge;
    nearest=outward;
  }
  return face&&{index:face.index,color:frontage.color};
}
