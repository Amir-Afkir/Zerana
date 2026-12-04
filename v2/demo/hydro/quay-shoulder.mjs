import { smoothQuintic } from '../../src/generation/hydro/conditioned-elevation.ts';
import { metricAt } from '../../src/generation/roads/footprint.ts';

const DRY_REACH_METERS=2.7;
const END_BLEND_METERS=1.65;
const SURVEY_GRADE_REACH_METERS=10.4;
const SURVEY_GRADE_BLEND_START_METERS=5.8;
const SURVEY_END_REACH_METERS=3.6;

/** Restore the narrow dry shoulder hidden by the raster's averaged wall
 * edge. The wet bed is clipped separately at the mapped water boundary. */
export function surveyedQuayShoulder(id,subdivisions,walls){
  if(!walls.length)return null;
  const scale=2**id.level,west=id.x/scale,north=id.y/scale,east=(id.x+1)/scale,south=(id.y+1)/scale;
  const [mx,my]=metricAt([(west+east)/2,(north+south)/2]);
  const wetHalo=Math.min(1.7,Math.max(mx,my)/(scale*subdivisions));
  const support=SURVEY_GRADE_REACH_METERS+SURVEY_END_REACH_METERS+wetHalo;
  const haloX=support/mx,haloY=support/my;
  const segments=[];
  for(const wall of walls){
    if(wall.material!=='stone')continue;
    const side=wall.stations.map(station=>{
      const left=station.leftWaterlineMeters!==undefined,right=station.rightWaterlineMeters!==undefined;
      return left===right?0:left?1:-1;
    });
    for(let i=1;i<wall.stations.length;i++){
      if(!side[i]||side[i]!==side[i-1])continue;
      const a=wall.stations[i-1],b=wall.stations[i];
      const ax=a.u+Math.round((west+east)/2-a.u),bx=b.u+Math.round(ax-b.u);
      const dx=(bx-ax)*mx,dz=(b.v-a.v)*my,length=Math.hypot(dx,dz);
      if(length<.025||Math.max(ax,bx)+haloX<west||Math.min(ax,bx)-haloX>east||
        Math.max(a.v,b.v)+haloY<north||Math.min(a.v,b.v)-haloY>south)continue;
      segments.push({ax,ay:a.v,ex:dx/length,ez:dz/length,length,side:side[i],a:a.topMeters,b:b.topMeters,
        startFade:side[i-2]!==side[i],endFade:side[i+1]!==side[i]});
    }
  }
  if(!segments.length)return null;
  return (u,v,baseHeight,observedHeight=baseHeight)=>{
    let height=baseHeight;
    for(const segment of segments){
      const {ax,ay,ex,ez,length,side,a,b,startFade,endFade}=segment;
      const x=(u-ax)*mx,z=(v-ay)*my;
      const along=x*ex+z*ez;
      const beyond=Math.max(-along,along-length,0);
      if(beyond>=SURVEY_END_REACH_METERS)continue;
      const dry=(ex*z-ez*x)*side;
      if(dry<-wetHalo||dry>SURVEY_GRADE_REACH_METERS)continue;
      const back=smoothQuintic((dry+wetHalo)/Math.max(.38,wetHalo*.56));
      // The hydro collar lowers some dry samples to support Water triangles.
      // Supply the original surveyed grade to the dry faces behind the quay.
      const surveyGrade=back*(1-smoothQuintic((dry-SURVEY_GRADE_BLEND_START_METERS)/
        (SURVEY_GRADE_REACH_METERS-SURVEY_GRADE_BLEND_START_METERS)))*(1-smoothQuintic(beyond/SURVEY_END_REACH_METERS));
      const grade=baseHeight+Math.max(0,observedHeight-baseHeight)*surveyGrade;
      height=Math.max(height,grade);
      if(dry>DRY_REACH_METERS||beyond>wetHalo)continue;
      const station=Math.max(0,Math.min(length,along));
      const crest=a+(b-a)*station/length-.18;
      if(crest<=grade)continue;
      const transverse=back*(1-smoothQuintic((dry-.24)/(DRY_REACH_METERS-.24)));
      const ends=(startFade?smoothQuintic(along/END_BLEND_METERS):1)*
        (endFade?smoothQuintic((length-along)/END_BLEND_METERS):1);
      height=Math.max(height,grade+(crest-grade)*transverse*ends);
    }
    return height;
  };
}
