import earcut from 'earcut';
import polygonClipping from 'polygon-clipping';
import { clipRoofPlane } from '../../../buildings/roof-planes.mjs';
import { semoyShopFrame, semoyShopPart, semoyShopSurvey } from './shop-survey.mjs';

const east=[1,0,0], north=[0,1,0], level=y=>[0,0,y];
const value=([a,b,c],[x,n])=>a*x+b*n+c;
function roofBands({height:{rise},roof:{front:frontEave,ridge,rear,west,returnRidge,inner,east:eastEnd,hipStart}}){
  const plane=(from,to,axis)=>{
    const slope=rise/(to-from), intercept=rise-to*slope;
    return axis==='north'?[0,slope,intercept]:[slope,0,intercept];
  };
  const front=plane(frontEave,ridge,'north'), back=plane(rear,ridge,'north');
  const wings=[plane(west,returnRidge,'east'),plane(inner,returnRidge,'east')],hip=plane(eastEnd,hipStart,'east');
  const southHalf=[[north,level(ridge)]], northHalf=[[level(ridge),north]];
  const spans=[{plane:front,cuts:southHalf}];
  for(const [index,wing] of wings.entries()){
    const boundary=[east,level(returnRidge)];
    const cuts=[...northHalf,index===0?boundary:boundary.reverse()];
    spans.push({plane:back,cuts:[...cuts,[wing,back]]},{plane:wing,cuts:[...cuts,[back,wing]]});
  }
  // The junction uses the higher of the front and return slopes. The east
  // end rolls down over the party-line-independent mass, forming a hip.
  const bands=spans.flatMap(({plane,cuts})=>[
    {plane,cuts:[...cuts,[plane,hip]]},
    {plane:hip,cuts:[...cuts,[hip,plane]]},
  ]).map(band=>({...band,domain:band.cuts.reduce(
    (polygon,[a,b])=>clipRoofPlane(polygon,a,b),block)})).filter(({domain})=>Math.abs(area(domain))>1e-6);
  return {front,bands};
}

const block=[[0,0],[40,0],[40,45],[0,45]];
const outlineFor=({x,width,north,depth})=>[
  [x-width/2,north],[x+width/2,north],[x+width/2,north+depth],[x-width/2,north+depth],
];
const area=ring=>ring.reduce((sum,[x,y],i)=>{
  const [u,v]=ring[(i+1)%ring.length];
  return sum+x*v-y*u;
},0);
const original=roofBands(semoyShopSurvey);

function dormerFaces(survey, dormer, at, front) {
  const [a,b,c,d]=outlineFor(dormer);
  const lip=dormer.head, foot=value(front,a), join=value(front,d);
  const [left,right]=[a[0],b[0]], n=a[1];
  const rim=.14, glazedLow=foot+.28, glazedHigh=lip-.22;
  const panel=(x0,x1,y0,y1,offset=0)=>[
    at([x1,n+offset],y0),at([x1,n+offset],y1),at([x0,n+offset],y1),at([x0,n+offset],y0),
  ];
  const roof=[at(a,lip),at(b,lip),at(c,join),at(d,join)];
  survey.surface.push(roof);
  survey.walls.push([at(a,foot),at(a,lip),at(d,join)], [at(b,foot),at(c,join),at(b,lip)]);
  survey.walls.push(panel(left,right,foot,glazedLow),panel(left,right,glazedHigh,lip),
    panel(left,left+rim,glazedLow,glazedHigh),panel(right-rim,right,glazedLow,glazedHigh));
  const mid=(left+right)/2;
  for(const [x0,x1] of [[left+rim,mid-.035],[mid+.035,right-rim]])
    survey.clerestories.push(panel(x0,x1,glazedLow,glazedHigh,.012));
  survey.walls.push(panel(mid-.035,mid+.035,glazedLow,glazedHigh));
  survey.dormers.push({roof,panes:survey.clerestories.slice(-2)});
}

function roofLight(survey,[x,n,width,depth],at,front){
  const pane=(w,d,offset)=>outlineFor({x,width:w,north:n-d/2,depth:d})
    .map(point=>at(point,value(front,point)+offset));
  const curb=pane(width,depth,.028), glass=pane(width-.105,depth-.115,.035);
  survey.walls.push(curb);
  survey.clerestories.push(glass);
  survey.roofLights.push({curb,glass});
}

export function semoyShopRoof(building,top,anchor,plan=semoyShopSurvey){
  const part=semoyShopPart(building.id,plan);
  if(!part||!anchor||!building.storeyStep||building.roofStyle!=='gable')return null;
  const frame=semoyShopFrame(anchor);
  const {front,bands}=plan===semoyShopSurvey?original:roofBands(plan);
  const outline=building.outer.map(frame.project);
  const at=(p,h)=>frame.at(p,top+h);
  const cuts=part.dormers.map(dormer=>[outlineFor(dormer)]);
  const footprint=polygonClipping.difference([outline],...cuts);
  const survey={axis:[1,0,0],flat:false,surface:[],walls:[],clerestories:[],towerOpenings:[],dormers:[],roofLights:[]};
  const boundary=area(outline)<0?outline:[...outline].reverse();
  for(const {plane,cuts,domain} of bands){
    for(const rings of polygonClipping.intersection(footprint,[domain])){
      const points=[], holes=[];
      for(const ring of rings){
        if(points.length)holes.push(points.length);
        points.push(...ring.slice(0,-1));
      }
      const triangles=earcut(points.flat(),holes);
      for(let i=0;i<triangles.length;i+=3)
        survey.surface.push(triangles.slice(i,i+3).map(index=>at(points[index],value(plane,points[index]))));
    }
    for(const [index,a] of boundary.entries()){
      const b=boundary[(index+1)%boundary.length];
      // The cadastral split through the middle of the main nave is internal.
      if([a,b].every(([x,n])=>x>19.5&&x<20.1&&n<plan.roof.rear+.01))continue;
      let first=0,last=1;
      for(const [p,q] of cuts){
        const from=value(p,a)-value(q,a), to=value(p,b)-value(q,b);
        if(from>0&&to>0){last=-1;break;}
        if(from>0)first=Math.max(first,from/(from-to));
        if(to>0)last=Math.min(last,from/(from-to));
      }
      if(last-first<.00001)continue;
      const along=t=>a.map((x,j)=>x+(b[j]-x)*t);
      const p=along(first), q=along(last);
      const yp=value(plane,p), yq=value(plane,q);
      if(Math.max(yp,yq)<.008)continue;
      const wall=[at(p,0)];
      if(yp>.008)wall.push(at(p,yp));
      if(yq>.008)wall.push(at(q,yq));
      wall.push(at(q,0));
      survey.walls.push(wall);
    }
  }
  for(const dormer of part.dormers)dormerFaces(survey,dormer,at,front);
  for(const light of part.lights)roofLight(survey,light,at,front);
  return [survey];
}
