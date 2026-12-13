import { contained } from './footprint-clearance.mjs';
import { chooseStairs, extraDoorClearances } from './interior-stairs.mjs';

// A straight single-lane ramp needs a clear line from a vehicle opening
// to the stopping bay. Keep the existing pedestrian core independent.
export function parkingRamp(b,at,width,levels,elevations,budget){
  if(b.typology!=='garage'||width<2.6||b.storeyStep||b.minHeightMeters!==undefined||
     b.garageAccess?.decorative||b.stationEntrances||b.publicEntrances?.length||
     !levels||levels.rows!==elevations.length||elevations.length<2||
     levels.upper<2.48||levels.roomHeight<2.55||budget<100)return;
  const [low,high]=elevations;
  const rise=high-low;
  if(rise<2.7||rise>4.5)return;
  const point=(x,y,z)=>at(width/2+x,y,-z);
  const [x,,z]=point(0,0,0),[u,,v]=point(1,0,0),[s,,t]=point(0,0,1);
  const local=([a,,c])=>[(a-x)*(u-x)+(c-z)*(v-z),(a-x)*(s-x)+(c-z)*(t-z)];
  const half=1.94,start=4.25,ease=2.4;
  const end=start+Math.ceil(rise/.15*4)/4+ease;
  const lane=[-half-.25,.025,half+.25,end+6.8];
  if(!contained(lane,b.outer.map(local)))return;
  // Conservative overlap also catches a small courtyard entirely within the lane,
  // or a secondary landing covering it without a corner inside.
  const overlaps=ring=>{
    const pts=ring.map(local);
    return !pts.every(p=>p[0]<lane[0])&&!pts.every(p=>p[0]>lane[2])&&
      !pts.every(p=>p[1]<lane[1])&&!pts.every(p=>p[1]>lane[3]);
  };
  if(b.holes.some(overlaps)||extraDoorClearances({...b,garageAccess:undefined})
    .some(c=>overlaps(c.corners)))return;
  const corners=([a,c,d,e])=>[[a,c],[d,c],[d,e],[a,e]].map(([x,z])=>point(x,low,z));
  const keep=corners(lane);
  const stair=chooseStairs(b,at,width,elevations,[b.outer,...b.holes],[keep]);
  if(!stair||stair.elevations.length!==elevations.length)return;
  const opening=corners([-half,start,half,end]);
  const grade=rise/(end-start-ease);
  const profile=[[start,low],[start+ease,low+grade*ease/2],[end-ease,high-grade*ease/2],[end,high]];
  const road=[],walls=[],markings=[],caps=[];
  const quad=(dest,a,b,c,d)=>dest.push(a,b,c,a,c,d);
  for(let i=1;i<profile.length;i++){
    const [a,y]=profile[i-1],[c,h]=profile[i];
    const strip=(dest,l,r,dy)=>quad(dest,point(l,y+dy,a),point(l,h+dy,c),point(r,h+dy,c),point(r,y+dy,a));
    strip(road,-half,half,0);
    for(const dir of [-1,1]){
      const x=dir*(half-.19);
      strip(markings,x-.048,x+.048,.009);
    }
  }
  // Fill the sides of the raised lane to the top of its parapet. Nothing
  // can enter the wedge beneath the slope or fall off the upper slab.
  const rail=high+1.02;
  for(const sign of [-1,1]){
    const x=sign*half,inset=x-sign*.11;
    quad(walls,point(x,low,start),point(x,low,end),point(x,rail,end),point(x,rail,start));
    quad(caps,point(x,rail,start),point(x,rail,end),point(inset,rail,end),point(inset,rail,start));
  }
  // Across the low end, close only the edge of the upper deck.
  quad(walls,point(-half,low,end),point(half,low,end),point(half,high,end),point(-half,high,end));
  quad(walls,point(-half,high,start),point(half,high,start),point(half,rail,start),point(-half,rail,start));
  quad(caps,point(-half,rail,start),point(-half,rail,start+.1),point(half,rail,start+.1),point(half,rail,start));
  // Paint on the constant-grade segment only, clear of the eased joints.
  const paint=(x,z)=>point(x,low+grade*(z-start-ease/2)+.012,z);
  for(const distance of [start+5,end-5]){
    for(const dir of [-1,1]){
      const arm=(x,z)=>paint(x*dir,distance+z);
      quad(markings,arm(0,.5),arm(.84,-.25),arm(.84,-.65),arm(0,.1));
    }
  }
  // Facing the driver at the back of the bay, beyond the longest vehicle.
  const board=[],letters=[];
  const panel=(dest,left,bottom,right,top,z)=>quad(dest,point(left,high+bottom,z),
    point(right,high+bottom,z),point(right,high+top,z),point(left,high+top,z));
  panel(walls,-1.62,0,1.62,2.1,end+6.53);
  panel(board,-1.62,0,1.62,2.1,end+6.52);
  const stroke=(x,y,r,t)=>panel(letters,-r,y,-x,t,end+6.509);
  stroke(-1.62,.49,1.62,.63);
  stroke(-.55,.9,-.41,1.83);
  stroke(-.41,1.7,.05,1.83);
  stroke(-.41,1.29,.05,1.42);
  stroke(-.09,1.42,.05,1.7);
  stroke(.36,.9,.51,1.83);
  stroke(.23,1.63,.36,1.76);
  return {stair,geometry:{road,walls,markings,caps,board,letters},opening,layout:{half,start,end,grade,low,high,lane}};
}
