import trail from './catalog/loire-trail.json';
import { regionalMercator } from './contract.mjs';
import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';

const trailPoints=trail.coordinates.map(regionalMercator);
const [originU,originV]=trailPoints[0];
const [metricU,metricV]=metricFactors(originV);
const metres=([u,v])=>[(u-originU)*metricU,(v-originV)*metricV];
const positions=trailPoints.map(metres);
const [west,north,east,south]=positions.reduce(([w,n,e,s],[x,y])=>
  [Math.min(w,x),Math.min(n,y),Math.max(e,x),Math.max(s,y)],[Infinity,Infinity,-Infinity,-Infinity]);
const segments=positions.slice(1).map(([x,y],i)=>{
  const [a,b]=positions[i],dx=x-a,dy=y-b;
  return {a,b,dx,dy,lengthSquared:dx*dx+dy*dy};
});
// Published horizontal accuracy is 3 m. Allow for both providers' trace
// generalisation, and require a shared direction, even on a short connector.
const tolerance=4.5;
const near=(x,y)=>x>=west-tolerance&&x<=east+tolerance&&y>=north-tolerance&&y<=south+tolerance;

export const LOIRE_TRAIL_CREDIT='<a href="https://geoservices.ign.fr/bdtopo">© IGN · BD TOPO</a> · <a href="https://geoservices.ign.fr/bdortho">© IGN · BD ORTHO</a>';

function matches([ax,ay],[bx,by]){
  const vx=bx-ax,vy=by-ay,length=Math.hypot(vx,vy);
  if(length<.1)return false;
  let hits=0;
  for(const sample of [.18,.5,.82]){
    const x=ax+sample*vx,y=ay+sample*vy;
    if(!near(x,y))continue;
    if(segments.some(({a,b,dx,dy,lengthSquared})=>{
      if(lengthSquared===0||Math.abs(vx*dx+vy*dy)<.81*length*Math.sqrt(lengthSquared))return false;
      const t=Math.max(0,Math.min(1,((x-a)*dx+(y-b)*dy)/lengthSquared));
      return (x-a-t*dx)**2+(y-b-t*dy)**2<tolerance**2;
    }))hits++;
  }
  return hits>=2;
}

/** Recover the narrow riverside footpath from the IGN trace while keeping the
 * streamed road graph and its existing joins on the provider's source grid. */
export function applyLoireTrailSurvey(tile){
  const {z,x,y,extent}=tile,n=2**z,from=metres([x/n,y/n]),to=metres([(x+1)/n,(y+1)/n]);
  const buffer=(to[0]-from[0])/8;
  if(from[0]>east+buffer||to[0]<west-buffer||from[1]>south+buffer||to[1]<north-buffer)return tile;
  const features=[];
  let newFeatures=0;
  for(const feature of tile.features){
    const {attributes}=feature;
    if(attributes.category!=='FOOTWAY'||attributes.pedestrianRole||attributes.sourceType!=='footway'||
       attributes.surface!=='unknown'||attributes.structure!=='ground'){
      features.push(feature);
      continue;
    }
    const original=[],surveyed=[];
    for(const line of feature.lines){
      const points=line.map(([u,v])=>metres([(x+u/extent)/n,(y+v/extent)/n]));
      let start=0,kind=matches(points[0],points[1]);
      for(let i=1;i<points.length;i++){
        const next=i+1<points.length&&matches(points[i],points[i+1]);
        if(i+1===points.length||kind!==next){
          (kind?surveyed:original).push(line.slice(start,i+1));
          start=i;
          kind=next;
        }
      }
    }
    if(!surveyed.length){features.push(feature);continue;}
    if(original.length)features.push({...feature,lines:original});
    features.push({...feature,lines:surveyed,attributes:{...attributes,pedestrianFinish:'compacted-trail'}});
    newFeatures++;
  }
  if(!newFeatures)return tile;
  // Split endpoints are shared references. Charge the extra line and feature views.
  const extraBytes=newFeatures*512+(features.length-tile.features.length)*256;
  return {...tile,features,trailSurveyRevision:trail.revision,
    decodedBytes:tile.decodedBytes+extraBytes,roadDecodedBytes:(tile.roadDecodedBytes??tile.decodedBytes)+extraBytes};
}
