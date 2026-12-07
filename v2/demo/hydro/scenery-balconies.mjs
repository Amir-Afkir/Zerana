import { balconyClearance, MAX_BALCONY_CLEARANCE_METERS } from '../../src/generation/buildings/balcony-frontage.ts';
import { WINDOW_RHYTHMS, balconyFrontages, balconyGeometry, balconyProfile, balconyRecessFits, balconyRows,
  balconyTerraceFits, balconyWallPoint, balconyWindowSpan, sceneryBalconyLayout, terraceRow } from '../buildings/balcony-plan.mjs';

function edgesFor(outer, entry, winding){
  return outer.map((vertex,index)=>{
    const next=outer[(index+1)%outer.length];
    const [a,b]=winding>0 ? [vertex,next] : [next,vertex];
    const x=b[0]-a[0],z=b[2]-a[2],length=Math.hypot(x,z);
    return {a,b,length,dx:x/length,dz:z/length,index,exterior:true,isEntrance:index===entry};
  }).filter(edge=>edge.length>=1);
}

function ringBounds(ring){
  let west=Infinity,north=Infinity,east=-Infinity,south=-Infinity;
  for(const [x,z] of ring){west=Math.min(west,x);north=Math.min(north,z);east=Math.max(east,x);south=Math.max(south,z);}
  return {west,north,east,south};
}

export function paintSceneryBalconies(mesh, frame, candidates, footprints){
  if(!candidates.length)return 0;
  const profile=balconyProfile(frame);
  const volumes=footprints.filter(footprint=>footprint.minHeightMeters===undefined).map(footprint=>{
    const ring=footprint.outer.map(point=>frame.toUV(...point));
    return {id:footprint.id,ring,...ringBounds(ring)};
  });
  const volumesById=new Map(volumes.map(volume=>[volume.id,volume]));
  const reach=frame.metric.map(value=>(MAX_BALCONY_CLEARANCE_METERS+.2)/value);
  const rail=[.12,.14,.15], reveal=[.15,.17,.18];
  let groups=0;
  for(const {building,levels,publicFaces,owner,stepped} of candidates){
    if(!mesh.room(24)||groups>=64)break;
    const volume=volumesById.get(building.id);
    if(!volume)continue;
    const outer=volume.ring;
    const winding=Math.sign(outer.reduce((area,[x,z],i)=>{
      const [u,v]=outer[(i+1)%outer.length];
      return area+x*v-z*u;
    },0));
    if(!winding)continue;
    const rings=volumes.filter(other=>other.east>=volume.west-reach[0]&&other.west<=volume.east+reach[0]&&
      other.south>=volume.north-reach[1]&&other.north<=volume.south+reach[1]).map(other=>other.ring);
    const face=(points,color)=>mesh.face(points,points.map(()=>owner),color);
    if(stepped){
      const upper=edgesFor(stepped.upper.ring,-1,winding).find(edge=>stepped.upper.edges[edge.index]===-1);
      if(!upper)continue;
      upper.face='side';
      const layout=sceneryBalconyLayout(building,upper,levels.upper,true);
      const boundary=edgesFor(stepped.lower.ring,-1,winding).filter(edge=>stepped.lower.edges[edge.index]!==-1);
      const plan=terraceRow(layout,profile,boundary,bay=>balconyTerraceFits(
        {...building,outer:stepped.lower.ring},upper,layout,bay)).get(0)?.[0];
      if(!plan||!mesh.room(4*(1+boundary.length)))continue;
      const floor=building.baseY+building.storeyStep.height;
      const [left,right]=balconyWindowSpan(layout.width,layout.windows.width,WINDOW_RHYTHMS[layout.rhythm],plan.bays[0]);
      face([[left,floor+plan.threshold],[left,floor+layout.windows.top],
        [right,floor+layout.windows.top],[right,floor+plan.threshold]].map(([x,y])=>balconyWallPoint(upper,x,y,.006)),reveal);
      for(const rim of boundary)face([[0,floor+.055],[0,floor+.015+plan.guardHeight],
        [rim.length,floor+.015+plan.guardHeight],[rim.length,floor+.055]].map(([x,y])=>balconyWallPoint(rim,x,y,-.035)),rail);
      groups++;
      continue;
    }
    const provisional=edgesFor(building.outer,building.entryEdge,winding);
    const entry=provisional.find(edge=>edge.isEntrance)??provisional.filter(edge=>publicFaces.has(edge.index))
      .sort((a,b)=>b.length-a.length||a.index-b.index)[0];
    const edges=provisional.map(edge=>{
      const align=entry ? edge.dx*entry.dx+edge.dz*entry.dz : 1;
      return {...edge,isEntrance:edge===entry,face:align>.72?'front':align<-.72?'rear':'side'};
    });
    const frontage=edges.filter(edge=>edge.length>=4.5).map(({index})=>[index,
      balconyClearance(outer[index],outer[(index+1)%outer.length],winding,frame.metric,rings),publicFaces.has(index)]);
    const contexts=balconyFrontages({...building,balconyFrontages:frontage},edges,profile);
    for(const edge of edges){
      const context=contexts.get(edge.index);
      if(!context)continue;
      const layout=sceneryBalconyLayout(building,edge,levels.upper);
      const rows=balconyRows(building,edge,layout,levels,context,profile,
        bay=>balconyRecessFits(building,edge,layout,bay));
      for(const [floor,plans] of rows)for(const plan of plans){
        const base=building.baseY+levels.first+(floor-1)*levels.upper;
        const {a,b,surface,lip,railTop,sides,hasDeck}=balconyGeometry(plan,layout,base);
        const vertices=plan.bays.length*4+(hasDeck?20:0)+(sides.length-1)*4;
        if(!mesh.room(vertices)||groups>=64)return groups;
        const height=base+plan.threshold;
        const point=(x,y,z)=>balconyWallPoint(edge,x,y,z);
        for(const bay of plan.bays){
          const [left,right]=balconyWindowSpan(layout.width,layout.windows.width,WINDOW_RHYTHMS[layout.rhythm],bay);
          face([[left,height],[left,base+layout.windows.top],[right,base+layout.windows.top],[right,height]]
            .map(([x,y])=>point(x,y,.006)),reveal);
        }
        if(hasDeck){
          const color=plan.modern?[.36,.35,.32]:[.40,.36,.29];
          const [A,B,C,D]=[point(a,surface,0),point(b,surface,0),point(b,lip,plan.depth),point(a,lip,plan.depth)];
          const [E,F,G,H]=[A,B,C,D].map(([x,y,z])=>[x,y-plan.thickness,z]);
          for(const section of [[A,B,C,D],[H,G,F,E],[H,D,C,G],[E,A,D,H],[G,C,B,F]])face(section,color);
        }
        for(let i=1;i<sides.length;i++){
          const [x,z]=sides[i-1],[u,w]=sides[i];
          const bottom=surface+.04-(hasDeck?Math.max(z,w)*plan.slope:0);
          face([point(x,bottom,z+.008),point(x,railTop,z+.008),
            point(u,railTop,w+.008),point(u,bottom,w+.008)],rail);
        }
        groups++;
      }
    }
  }
  return groups;
}
