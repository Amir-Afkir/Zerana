import { geodeticToEcef } from '../../../../src/geo/ecef.ts';
import { geodeticDegrees } from '../../../../src/geo/geodetic.ts';
import { ecefToThreeLocal } from '../../../../src/geo/three-frame.ts';
import { storefrontKit } from '../../../render/modular-facade-kit.mjs';

// Fictional storefronts on the mapped envelopes at Rue Royale / Rue d’Avignon.
// Street points identify public faces independently of the provider's vertex order.
const STOREFRONTS = new Map([
  ['113997647', { category:'bakery', ...storefrontKit('bakery'),
    faces:[[1.904020,47.899725],[1.903886,47.899839]] }],
  ['113997802', { category:'cafe', ...storefrontKit('cafe'), faces:[[1.904020,47.899977]] }],
  ['113998202', { ...storefrontKit('closed'),
    faces:[[1.904034,47.899572]] }],
]);

function streetFace(edges, [x,,z]) {
  let best, nearest=9;
  for(const edge of edges){
    if(edge.partyWall||edge.length<3||edge.crossingDoor||edge.garageFraction!==undefined)continue;
    const dx=x-edge.a[0], dz=z-edge.a[2];
    if(dx*edge.dz-dz*edge.dx<=0)continue;
    const along=Math.max(.15,Math.min(edge.length-.15,dx*edge.dx+dz*edge.dz));
    const distance=Math.hypot(dx-along*edge.dx,dz-along*edge.dz);
    if(distance<nearest){best=edge;nearest=distance;}
  }
  return best;
}

// Surveyed outlines sometimes split one return into short segments. Continue
// the trim through those segments without adding undersized shop windows.
function cornerReturns(edges, first, last) {
  const returns=[];
  let end=first.b, length=0;
  while(end!==last.a){
    const edge=edges.find(candidate=>candidate.a===end);
    if(!edge||edge===first||edge.partyWall||edge.length>2.5)return [];
    length+=edge.length;
    if(length>4.5)return [];
    returns.push(edge);
    end=edge.b;
  }
  return returns;
}

export function orleansShopCorner(building, anchor, edges) {
  const providerId=/^mapbox\.mapbox-streets-v8\/building\/(\d+)\//.exec(building.id)?.[1];
  const shop=STOREFRONTS.get(providerId);
  if(!shop||!anchor||building.windowlessShaft)return;
  const publicFaces=new Set(shop.faces.map(([longitude,latitude])=>
    streetFace(edges,ecefToThreeLocal(geodeticToEcef(geodeticDegrees(longitude,latitude,0)),anchor))).filter(Boolean));
  const [first,second]=publicFaces;
  const returns=second ? [...cornerReturns(edges,first,second),...cornerReturns(edges,second,first)] : [];
  const faces=[...publicFaces,...returns];
  for(const edge of faces){
    const miter=point=>{
      const neighbour=faces.find(other=>other!==edge&&(other.a===point||other.b===point)&&
        other.dx*edge.dx+other.dz*edge.dz>-.75);
      if(neighbour)return (edge.dx*neighbour.dz-edge.dz*neighbour.dx)/(1+edge.dx*neighbour.dx+edge.dz*neighbour.dz);
    };
    edge.shopCorner={...shop,trimOnly:!publicFaces.has(edge),startMiter:miter(edge.a),endMiter:miter(edge.b)};
  }
}
