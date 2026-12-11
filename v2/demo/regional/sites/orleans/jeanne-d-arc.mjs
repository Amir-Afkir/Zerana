import { geodeticDegrees } from '../../../../src/geo/geodetic.ts';
import { geodeticToEcef } from '../../../../src/geo/ecef.ts';
import { ecefToThreeLocal } from '../../../../src/geo/three-frame.ts';

// The street ends come from OpenStreetMap ways 23108359 and 802446542.
// Align the axis with the tram reservation (181007726, 1561809291,
// 202883260). The named traffic lane runs close to the south frontage.
// © OpenStreetMap contributors (ODbL), https://www.openstreetmap.org/copyright
const limits = [[1.9029944,47.901300],[1.9090352,47.901820]]
  .map(([lon,lat])=>geodeticToEcef(geodeticDegrees(lon,lat,0)));
const MAX_SETBACK=21;

export function jeanneDArcFrontage(anchor) {
  if(!anchor)return;
  const [[x,,z],[endX,,endZ]]=limits.map(point=>ecefToThreeLocal(point,anchor));
  // Only an anchor near this street needs the edge tests.
  if(Math.abs(x+endX)>1000||Math.abs(z+endZ)>700)return;
  const length=Math.hypot(endX-x,endZ-z), dx=(endX-x)/length, dz=(endZ-z)/length;
  const along=([a,,b])=>(a-x)*dx+(b-z)*dz;
  return edge=>{
    if(edge.partyWall||edge.length<1.6||edge.crossingDoor||edge.timber)return false;
    if(Math.abs(edge.dx*dx+edge.dz*dz)<.92)return false;
    const a=along(edge.a), b=along(edge.b);
    const lower=Math.max(0,Math.min(a,b)), upper=Math.min(length,Math.max(a,b));
    if(upper-lower<.55*Math.abs(b-a))return false;
    const mid=(lower+upper)*.5, fraction=(mid-a)/(b-a);
    const wallX=edge.a[0]+(edge.b[0]-edge.a[0])*fraction;
    const wallZ=edge.a[2]+(edge.b[2]-edge.a[2])*fraction;
    const outward=(x+mid*dx-wallX)*edge.dz-(z+mid*dz-wallZ)*edge.dx;
    return outward>0.5&&outward<=MAX_SETBACK;
  };
}
