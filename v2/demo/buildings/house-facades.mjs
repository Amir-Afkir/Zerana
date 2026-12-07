import { doorKey, facadeLevels, facadeWindowBand, insideBuilding, portalDimensions } from './portal-plan.mjs';
import { FINISHED_FLOOR_OFFSET } from '../../src/generation/buildings/storeys.ts';
import { buildingSeed } from '../../src/generation/buildings/model.ts';

const minimumPier=.24, minimumWindow=.56;
const traditions={
  loire:[2.65,.27,.77], alpine:[2.75,.28,.76], japanese:[2.35,.25,.79],
  maghreb:[3.05,.34,.78], masonry:[2.65,.26,.78], modern:[2.95,.23,.81],
};

/** Distances follow the original footprint edge, heights the finished volume.
 * The interactive and distant meshes consume the same apertures. */
export function planHouseFacades(building) {
  if(!building.houseAccess||building.storeyStep||building.minHeightMeters!==undefined)return null;
  const garageOnly=building.typology==='garage';
  const use=building.groundFloorUse??'residential';
  const levels=facadeLevels(building,building.height,use);
  const [spacing,sill,head]=traditions[building.profile]??[2.8,.29,.76];
  const seed=buildingSeed(building.id);
  const traditional=building.constructionYear!==undefined&&building.constructionYear<1948;
  const outer=building.outer;
  const frontage=outer[building.entryEdge], frontageEnd=outer[(building.entryEdge+1)%outer.length];
  const facing=frontage&&frontageEnd?[frontageEnd[0]-frontage[0],frontageEnd[2]-frontage[2]]:[1,0];
  const frontLength=Math.max(.01,Math.hypot(...facing));
  const windingOf=ring=>Math.sign(ring.reduce((sum,[x,,z],i)=>{
    const [u,,v]=ring[(i+1)%ring.length];
    return sum+x*v-z*u;
  },0));
  const planRing=(ring,ringIndex)=>{
    const courtyard=ringIndex>0;
    const winding=windingOf(ring)*(courtyard?-1:1);
    const walls=[];
    for(let edge=0;edge<ring.length;edge++){
      const [x,,z]=ring[edge], [u,,v]=ring[(edge+1)%ring.length];
      const dx=u-x,dz=v-z,length=Math.hypot(dx,dz);
      const openings=[];
      walls.push(openings);
      const partyHeight=courtyard?undefined:building.partyWallHeights?.find(([index])=>index===edge)?.[1];
      if(length<1.1 || (!courtyard&&building.partyWallEdges?.includes(edge)&&partyHeight===undefined))continue;
      const alignment=(dx*facing[0]+dz*facing[1])/(length*frontLength);
      const side=!courtyard&&Math.abs(alignment)<=.72;
      const front=!courtyard&&(edge===building.entryEdge||alignment>.72);
      const existingGarage=!courtyard&&building.garageAccess?.edge===edge?building.garageAccess:null;
      const extra=!courtyard&&building.secondaryEntrance?.edge===edge?building.secondaryEntrance:null;
      const at=(d,inset)=>[x+(dx*d-winding*dz*inset)/length,z+(dz*d+winding*dx*inset)/length];
      const fitsRoom=(left,right)=>[left+.06,(left+right)*.5,right-.06].every(a=>
        insideBuilding(...at(a,.58),building));
      const conflicts=(left,right,floor)=>openings.some(opening=>
        opening.floor===floor&&opening.left<right+minimumPier&&opening.right>left-minimumPier);
      const placePortal=(kind,fraction,{decorative=false,id,service=false}={})=>{
        if(partyHeight||fraction===undefined)return;
        const garage=kind==='garage';
        const nominal=garage?Math.min(3,2*(Math.min(fraction,1-fraction)*length-minimumPier)):.93;
        if(garage&&nominal<2.35)return;
        const dimensions=portalDimensions(0,levels.roomHeight,length,nominal,service?'residential':use,garage);
        if(!dimensions||garage&&dimensions.width<2.35)return;
        const width=dimensions.width;
        const left=Math.max(minimumPier,Math.min(length-minimumPier-width,fraction*length-width/2));
        const right=left+width;
        if(right>length-minimumPier||conflicts(left,right,0)||!fitsRoom(left,right))return;
        openings.push({kind,id:doorKey(building,garage,id),marker:id,left,right,floor:0,
          bottom:dimensions.floor,top:dimensions.lintel,dimensions,decorative,service});
      };
      if(existingGarage)placePortal('garage',existingGarage.fraction,{decorative:existingGarage.decorative===true});
      if(!courtyard&&edge===building.entryEdge&&!building.entryBlocked&&!garageOnly){
        const base=building.entryFraction??.5;
        const alternatives=building.entryFraction===undefined?[base,.33,.67]:[base];
        for(const fraction of alternatives){placePortal('entry',fraction);if(openings.some(row=>row.kind==='entry'))break;}
      }
      if(extra&&!garageOnly)placePortal('secondary',extra.fraction,{id:extra.id,service:extra.service});
      if(!garageOnly)for(let floor=0;floor<levels.rows;floor++){
        const base=floor===0?0:levels.first+(floor-1)*levels.upper;
        const storey=floor===0?levels.first:levels.upper;
        const band=facadeWindowBand(storey,{sill:sill+(side ? .10 : 0),lintel:head,domestic:true,
          ...(floor===0?{roomHeight:levels.roomHeight,use}:{})});
        if(!band||(partyHeight!==undefined&&partyHeight>base+band.bottom-.10))continue;
        const bays=Math.max(1,Math.min(10,Math.round(length/(spacing*(traditional&&front ? .94 : 1)))));
        const bayWidth=length/bays;
        const reserve=existingGarage&&floor===0?existingGarage.fraction*length:undefined;
        for(let bay=0;bay<bays;bay++){
          if(side&&bays>1&&(bay+seed+edge)%2!==0)continue;
          const centre=(bay+.5)*bayWidth;
          if(reserve!==undefined&&Math.abs(centre-reserve)<1.9)continue;
          const width=Math.min(side ? 1.03 : 1.55,bayWidth*(side ? .38 : .47),bayWidth-.4);
          if(width<minimumWindow)continue;
          const left=centre-width/2,right=centre+width/2;
          if(conflicts(left,right,floor)||!fitsRoom(left,right))continue;
          if(courtyard&&[.25,1.35,2.4].some(depth=>insideBuilding(...at(centre,-depth),building)))continue;
          const role=side?'service':floor===0?'living':'bedroom';
          const bottom=base+band.bottom,top=base+band.top;
          if(top-bottom>=.50)openings.push({kind:'window',role,left,right,floor,bottom,top,
            id:`${doorKey(building)}/window/${ringIndex}/${edge}/${floor}/${bay}`,
            guardTop:floor>0&&band.bottom-FINISHED_FLOOR_OFFSET<.9 ? base+FINISHED_FLOOR_OFFSET+1 : undefined});
        }
      }
      openings.sort((a,b)=>a.floor-b.floor||a.left-b.left);
    }
    return walls;
  };
  return {levels,walls:planRing(outer,0),courtyards:building.holes.map((ring,i)=>planRing(ring,i+1))};
}
