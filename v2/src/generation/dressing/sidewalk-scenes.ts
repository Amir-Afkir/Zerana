import type { BuildingSemantics } from '../buildings/model.js';

// Height, frontage and depth in metres. The same envelope is used to reserve
// sidewalk space in the worker and to install collision in the live cell.
export const SIDEWALK_SCENES = {
  'street-delivery':[.94,1.35,.76], 'street-waste':[.87,1.55,.86],
  'street-bike':[1.09,1.86,.52], 'street-scooter':[1.08,1.25,.48],
  'street-coffee':[1.02,2.14,.91], 'street-suitcase':[1.06,1.1,.69],
  'street-vending':[1.91,1.04,.81], 'street-meter':[1.52,.34,.31],
  'street-works':[1.14,2.07,.78], 'street-aid':[1.12,1.34,.82],
  'street-scaffold':[3.24,2.94,1.08], 'street-subway':[2.7,3.54,1.65],
} as const;
export type SidewalkScene=keyof typeof SIDEWALK_SCENES;
export const sidewalkKinds=Object.keys(SIDEWALK_SCENES) as SidewalkScene[];

export function sidewalkScene(seed:number,venue?:BuildingSemantics):SidewalkScene {
  if(venue){
    if(venue.use==='healthcare'||venue.venue==='hospital')return 'street-aid';
    if(venue.typology==='station'||venue.typology==='hotel'||venue.use==='transport')return 'street-suitcase';
    if(venue.use==='education')return seed%2?'street-bike':'street-scooter';
    if(['cafe','dining','bakery'].includes(venue.storefrontCategory??''))return 'street-coffee';
    if(venue.storefrontCategory==='grocer'||venue.use==='industrial')return 'street-delivery';
  }
  const ordinary:SidewalkScene[]=['street-waste','street-meter','street-bike','street-scooter',
    'street-delivery','street-works','street-waste','street-suitcase','street-meter'];
  const shop:SidewalkScene[]=['street-delivery','street-vending','street-scaffold','street-works'];
  const choices=venue?.groundFloorUse==='retail'&&seed%3!==0?shop:ordinary;
  return choices[(seed>>>8)%choices.length]!;
}

type MapPoint = readonly [number,number];

/** The mapped point is the head of the stairs. Try extending the closed
 * landing along the nearest curb in either direction, leaving a clear aisle. */
export function stairLanding(head:MapPoint, curbs:readonly (readonly MapPoint[])[],
  mx:number, mz:number, free:(p:MapPoint)=>boolean) {
  const [,width,depth]=SIDEWALK_SCENES['street-subway'];
  let best=14**2,axis;
  for(const ring of curbs){
    for(let i=0;i<ring.length;i++){
      const a=ring[i]!,b=ring[(i+1)%ring.length]!;
      const ax=(a[0]-head[0])*mx,az=(a[1]-head[1])*mz;
      const dx=(b[0]-a[0])*mx,dz=(b[1]-a[1])*mz,len=Math.hypot(dx,dz);
      if(len<2)continue;
      const t=Math.max(0,Math.min(1,-(dx*ax+dz*az)/(len*len)));
      const d=(ax+dx*t)**2+(az+dz*t)**2;
      if(d<best){best=d;axis=[dx/len,dz/len] as const;}
    }
  }
  if(!axis)return;
  const [x,z]=axis;
  const at=(s:number,d:number):MapPoint=>[head[0]+(x*s-z*d)/mx,head[1]+(z*s+x*d)/mz];
  const half=depth/2+.12;
  for(const span of [width/2,-width/2,0]){
    const offsets=[-width/2-.1,-width/4,0,width/4,width/2+.1];
    if(!offsets.every(s=>[-half,0,half].every(d=>free(at(s+span,d)))))continue;
    if(![-1,1].some(side=>offsets.every(s=>free(at(s+span,side*(half+1.35))))))continue;
    return {map:at(span,0),bearingRad:Math.atan2(-z,x)};
  }
  return undefined;
}
