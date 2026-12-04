import { smoothQuintic } from '../../src/generation/hydro/conditioned-elevation.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import survey from '../regional/catalog/combleux-stone-banks.json';
import { regionalMercator } from '../regional/contract.mjs';

const WET_REACH_METERS=1.65;
const PATH_REACH_METERS=3.8;
const DRY_BLEND_METERS=4.2;
const END_BLEND_METERS=8.5;
const NORMAL_SAMPLE_HALO_METERS=2.5;

const banks=survey.features.flatMap(({geometry:{coordinates:[closed]}})=>{
  // The paired edges of each surveyed ribbon run along the water first,
  // then in the opposite direction along the mapped break in slope.
  const ring=closed.slice(0,-1).map(regionalMercator),half=ring.length/2;
  const toe=ring.slice(0,half),crest=ring.slice(half).reverse();
  return toe.slice(1).map(([u,v],i)=>{
    const [a,b]=toe[i], [mx,mz]=metricAt([(a+u)/2,(b+v)/2]);
    const x=(u-a)*mx,z=(v-b)*mz,length=Math.hypot(x,z),ex=x/length,ez=z/length;
    const width=([c,d],[e,f])=>ex*(d-f)*mz-ez*(c-e)*mx;
    const left=width(crest[i],toe[i]),right=width(crest[i+1],toe[i+1]),side=Math.sign(left+right);
    const reach=Math.max(Math.abs(left),Math.abs(right),WET_REACH_METERS)+PATH_REACH_METERS+DRY_BLEND_METERS+
      END_BLEND_METERS+NORMAL_SAMPLE_HALO_METERS;
    return {a,b,mx,mz,ex,ez,length,side,width:Math.abs(left),endWidth:Math.abs(right),
      west:Math.min(a,u)-reach/mx,east:Math.max(a,u)+reach/mx,
      north:Math.min(b,v)-reach/mz,south:Math.max(b,v)+reach/mz};
  });
});

/** Reuse the surveyed grade on the path side of a perré. The shore mesh
 * clips the restored terrain to the water surface after this adjustment. */
export function surveyedStoneBankGrade({level,x,y}) {
  const n=2**level,west=x/n,east=(x+1)/n,north=y/n,south=(y+1)/n;
  const rows=banks.filter(row=>row.west<=east&&row.east>=west&&row.north<=south&&row.south>=north);
  if(!rows.length)return null;
  return (u,v,base,observed)=>{
    if(observed<=base)return base;
    let influence=0;
    for(const {a,b,mx,mz,ex,ez,length,side,width,endWidth} of rows){
      const x=(u-a)*mx,z=(v-b)*mz,along=x*ex+z*ez;
      const overrun=Math.max(-along,along-length,0);
      if(overrun>=END_BLEND_METERS)continue;
      const across=(ex*z-ez*x)*side;
      const center=Math.min(length,Math.max(0,along))/length;
      const crest=width+(endWidth-width)*center;
      if(across<=-WET_REACH_METERS||across>=crest+PATH_REACH_METERS+DRY_BLEND_METERS)continue;
      const seaward=smoothQuintic((across+WET_REACH_METERS)/WET_REACH_METERS);
      const inland=1-smoothQuintic((across-crest-PATH_REACH_METERS)/DRY_BLEND_METERS);
      const ends=1-smoothQuintic(overrun/END_BLEND_METERS);
      influence=Math.max(influence,seaward*inland*ends);
    }
    return base+(observed-base)*influence;
  };
}
