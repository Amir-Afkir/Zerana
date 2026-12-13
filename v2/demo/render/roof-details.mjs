// Each roof shares the opaque building mesh. Finish a whole fitting or skip it
// when the cell is full, so a busy street never gets half a dormer.
export const MAX_ROOF_DETAIL_TRIANGLES=600;
// Both surveyed wings and their fittings must fit even when ordinary roofs come first.
const ORDINARY_LIMIT=MAX_ROOF_DETAIL_TRIANGLES-280;
function reserve(data,count,priority=false){
  const used=data.roofDetailTriangles??0;
  if(used+count>(priority?MAX_ROOF_DETAIL_TRIANGLES:ORDINARY_LIMIT))return false;
  data.roofDetailTriangles=used+count;
  return true;
}

const length=(a,b)=>Math.hypot(b[0]-a[0],b[2]-a[2]);
const raise=(p,h)=>[p[0],p[1]+h,p[2]];
const blend=(a,b,t)=>[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t];
function unit(a,b){
  const span=length(a,b);
  return [(b[0]-a[0])/span,(b[2]-a[2])/span];
}
const shift=(p,[dx,dz],across,out,up)=>[p[0]+dx*across+dz*out,p[1]+up,p[2]+dz*across-dx*out];

// Intersect the two outward offset lines once at each corner. The two
// adjoining folds share the same top AND underside vertex on a sloping verge.
function miter(left,right){
  const [u,v]=left.axis,[x,z]=right.axis;
  const det=u*z-v*x;
  const p=left.b;
  let joint=left.d;
  if(Math.abs(det)>.02){
    joint=[p[0]+(u*right.depth-x*left.depth)/det,p[1]-.014,p[2]+(v*right.depth-z*left.depth)/det];
    if(length(p,joint)>2.7*Math.max(left.depth,right.depth))return;
  }else if(u*x+v*z<0)return;
  left.d=right.c=joint;
  left.endJoined=right.startJoined=true;
}

function verges(data,segments,tint,shade,metal,priority=false,thickness=.083){
  if(!segments.length)return;
  const runs=segments.map(([a,b,depth=.104,color=tint])=>{
    const axis=unit(a,b);
    return {a,b,axis,depth,color,c:shift(a,axis,0,depth,-.014),d:shift(b,axis,0,depth,-.014)};
  });
  for(const left of runs){
    const right=runs.find(other=>other!==left&&length(other.a,left.b)<.035&&Math.abs(other.a[1]-left.b[1])<.035);
    if(right)miter(left,right);
  }
  const count=runs.reduce((n,r)=>n+6+(r.startJoined?0:2)+(r.endJoined?0:2),0);
  if(!reserve(data,count,priority))return;
  for(const {a,b,c,d,color,startJoined,endJoined} of runs){
    const e=raise(c,-thickness),f=raise(d,-thickness);
    const lowA=raise(a,-thickness),lowB=raise(b,-thickness);
    data.polygon([a,b,d,c],color,metal,true);
    data.polygon([e,c,d,f],color,metal);
    data.polygon([e,f,lowB,lowA],shade,metal,true);
    if(!startJoined)data.polygon([a,c,e,lowA],color,metal);
    if(!endJoined)data.polygon([b,lowB,f,d],color,metal);
  }
}

// Fold the cover over the crest, following each roof panel separately. The
// height of the ridge stays exact, even on a skewed or asymmetric survey.
function ridge(data,face,peak,tint,shade,metal,priority){
  for(let i=0;i<face.length;i++){
    const a=face[i],b=face[(i+1)%face.length];
    if(Math.abs(a[1]-peak)>.001||Math.abs(b[1]-peak)>.001||length(a,b)<.65)continue;
    const c=face[(i+face.length-1)%face.length],d=face[(i+2)%face.length];
    const axis=unit(a,b);
    const depth=p=>axis[0]*(p[2]-a[2])-axis[1]*(p[0]-a[0]);
    const width=Math.min(.155,.37*Math.min(Math.abs(depth(c)),Math.abs(depth(d))));
    if(width<.055||peak-Math.max(c[1],d[1])<.24)continue;
    const left=blend(a,c,width/Math.abs(depth(c))),right=blend(b,d,width/Math.abs(depth(d)));
    const lift=Math.min(.046,(peak-Math.max(left[1],right[1]))*.7);
    if(lift<.011||!reserve(data,4,priority))continue;
    const l=raise(left,lift),r=raise(right,lift);
    const crown=[a,b,r,l],hem=[left,l,r,right];
    if(depth(c)>0){crown.reverse();hem.reverse();}
    data.polygon(crown,tint,metal,true);
    data.polygon(hem,shade,metal);
  }
}

// Recess the glazed section within a projecting, bevelled sash. Input order is
// the same as a wall panel (bottom left, top left, top right, bottom right).
function sash(data,[a,b,c,d],palette,metal){
  const axis=unit(a,d);
  const pane=[a,b,c,d],outer=pane.map(p=>shift(p,axis,0,.079,0));
  const inner=pane.map((p,i)=>shift(p,axis,i<2 ? .048 : -.048,0,i===0||i===3 ? .048 : -.048));
  for(let i=0;i<4;i++){
    const j=(i+1)%4;
    data.polygon([outer[i],outer[j],inner[j],inner[i]],palette.frame,metal);
    data.polygon([pane[i],pane[j],outer[j],outer[i]],palette.trim,metal);
  }
  if(b[1]-a[1]>.62){
    const l=shift(blend(a,b,.70),axis,.029,.031,0),r=shift(blend(d,c,.70),axis,-.029,.031,0);
    data.polygon([l,raise(l,.042),raise(r,.042),r],palette.frame,metal);
  }
}

function surveyedOpenings(data,survey,palette,metal){
  for(const {roof,panes} of survey.dormers){
    if(!reserve(data,36,true))continue;
    const [a,b,c,d]=roof;
    // The survey runs west to east. Reverse the front edge to face the square.
    verges(data,[[b,a,.177,palette.trim],[a,d,.068],[c,b,.068]],palette.frame,palette.reveal,metal,true,.114);
    for(const pane of panes)sash(data,pane,palette,metal);
    verges(data,[[panes[1][0],panes[0][3],.161]],palette.trim,palette.frame,metal,true,.075);
  }
  for(const {curb,glass} of survey.roofLights){
    if(!reserve(data,16,true))continue;
    const raised=curb.map(p=>raise(p,.072));
    for(let i=0;i<4;i++){
      const j=(i+1)%4;
      data.polygon([raise(curb[i],-.035),raise(curb[j],-.035),raised[j],raised[i]],palette.roofSide,metal);
      data.polygon([raised[i],raised[j],glass[j],glass[i]],palette.frame,metal,true);
    }
  }
}

export function fittedRoofDetails(data,survey,building,top,palette,metal){
  const shop=!!survey.dormers;
  if(survey.flat||building.roofTower||building.roofWings||building.roofRim||building.roofHeight<.6||
      !shop&&data.roofDetailTriangles>=ORDINARY_LIMIT||
      !['gable','hip','half-hip','saltbox','gambrel'].includes(building.roofStyle))return;
  if(shop)surveyedOpenings(data,survey,palette,metal);
  const cover=palette.roof.clone().lerp(palette.trim,.21);
  for(const face of survey.surface)ridge(data,face,top+building.roofHeight,cover,palette.roofSide,metal,shop);
  if(!shop)return;
  // A party-line split is intentionally absent from the outer wall list.
  const edges=[];
  for(const face of survey.walls){
    if(Math.abs(face[0][1]-top)>.001||Math.abs(face.at(-1)[1]-top)>.001)continue;
    const a=face[1][1]>top&&length(face[0],face[1])<.001?face[1]:face[0];
    const b=length(face.at(-1),face.at(-2))<.001?face.at(-2):face.at(-1);
    if(length(a,b)>.25)edges.push([a,b,.143]);
  }
  verges(data,edges,cover,palette.roofSide,metal,true,.119);
}

export function pitchedRoofDetails(data,building,[a,b,c,d],p,q,palette,metal){
  if(building.roofHeight<.6||palette.highRise||building.roofStyle==='mansard'||building.storeyStep||
      building.minHeightMeters!==undefined||data.roofDetailTriangles>=ORDINARY_LIMIT)return;
  const cover=palette.roof.clone().lerp(palette.trim,.17);
  ridge(data,[a,b,q,p],p[1],cover,palette.roofSide,metal,false);
  ridge(data,[c,d,p,q],p[1],cover,palette.roofSide,metal,false);
  const edges=building.roofStyle==='gable'?
    [[a,b],[c,d],[b,q],[q,c],[d,p],[p,a]]:[[a,b],[c,d],[b,c],[d,a]];
  const party=building.partyWallEdges;
  const exposed=edges.filter(([u,v])=>{
    if(length(u,v)<1.25)return false;
    return !party?.some(i=>{
      const from=building.outer[i],to=building.outer[(i+1)%4];
      const axis=unit(from,to);
      const onEdge=x=>Math.abs(axis[0]*(x[2]-from[2])-axis[1]*(x[0]-from[0]))<.01;
      return onEdge(u)&&onEdge(v);
    });
  });
  verges(data,exposed,cover,palette.roofSide,metal);
}

export function dormerTrim(data,[left,peak,right],pane,palette,metal){
  verges(data,[[left,peak,.102],[peak,right,.102]],palette.roofSide,palette.frame,metal,false,.057);
  if(reserve(data,16))sash(data,pane,palette,metal);
}
