import { regionalMercator } from './contract.mjs';
import { metricAt } from '../../src/generation/roads/footprint.ts';
import { normalizeMapboxRoad } from '../../src/providers/vectors/mapbox-roads.ts';

// BD TOPO TRONROUT0000000130579769, at grade. The ground view shows
// a gravel access lane leading to a residential forecourt.
const observations=[{
  revision:'ign-semoy-access-lane-v2',
  coordinates:[[1.95188806,47.93142772],[1.95172556,47.93117966],[1.95162856,47.93093759]],
},{
  // Separate driveway visible in the IGN orthophoto, west of the surveyed lane.
  revision:'ign-semoy-west-driveway-v1',
  coordinates:[[1.95166471,47.93150313],[1.95165235,47.93145052],[1.95162321,47.93134375],[1.95160376,47.93125508],[1.951607,47.931231]],
}].map(({revision,coordinates})=>({revision,points:coordinates.map(regionalMercator)}));
const attributes=normalizeMapboxRoad({class:'track',type:'track',structure:'none',surface:'unpaved'});
// The separation visible from the lane follows the adjoining cadastral edge.
const laneFence={id:'semoy-access-separation-v1',kind:'wood_fence',heightMeters:1.10,
  radiusMeters:.07,parcelBoundary:true,coordinates:[
    [1.9517727,47.931409],[1.9516977,47.9312521],[1.9517101,47.9311982],
    [1.9516791,47.9311242],[1.9516464,47.9310462],
  ].map(regionalMercator)};

function onSurvey([x,z],points){
  return points.slice(1).some(([bx,bz],i)=>{
    const [ax,az]=points[i],dx=bx-ax,dz=bz-az;
    const t=Math.max(0,Math.min(1,((x-ax)*dx+(z-az)*dz)/(dx*dx+dz*dz)));
    return (x-ax-t*dx)**2+(z-az-t*dz)**2<2.8**2;
  });
}

/** Replace provider traces of the same access lane with the complete survey.
 * Both source tiles use the same world coordinates through their shared edge. */
export function applyAccessLaneSurvey(tile){
  const {z,x,y,extent}=tile,n=2**z,scale=n*extent;
  let features=tile.features;
  const revisions=[];
  let addedBytes=0;
  for(const survey of observations){
    const u=survey.points.map(p=>p[0]*n-x),v=survey.points.map(p=>p[1]*n-y);
    if(Math.min(...u)>1.05||Math.max(...u)<-.05||Math.min(...v)>1.05||Math.max(...v)<-.05)continue;
    const [mx,mz]=metricAt(survey.points[0]);
    const [originU,originV]=survey.points[0];
    const local=([u,v])=>[(u-originU)*mx,(v-originV)*mz];
    const points=survey.points.map(local);
    features=features.flatMap(feature=>{
      if(!['TRACK','SERVICE'].includes(feature.attributes.category)||['bridge','tunnel','ford'].includes(feature.attributes.structure))return [feature];
      const kept=feature.lines.filter(line=>!line.every(([u,v])=>onSurvey(local([(x+u/extent)/n,(y+v/extent)/n]),points)));
      return kept.length?[{...feature,lines:kept}]:[];
    });
    const line=survey.points.map(([u,v])=>[Math.round(u*scale)-x*extent,Math.round(v*scale)-y*extent]);
    features.push({attributes,lines:[line]});
    revisions.push(survey.revision);
    addedBytes+=512+line.length*48;
  }
  if(!revisions.length)return tile;
  const fence=tile.dressingFeatures&&laneFence.coordinates.some(([u,v])=>
    u*n>=x-.05&&u*n<=x+1.05&&v*n>=y-.05&&v*n<=y+1.05);
  if(fence)addedBytes+=384+laneFence.coordinates.length*48;
  return {...tile,features,...(fence?{dressingFeatures:[...tile.dressingFeatures,laneFence]}:{}),
    trailSurveyRevision:[tile.trailSurveyRevision,...revisions].filter(Boolean).join('+'),
    decodedBytes:tile.decodedBytes+addedBytes,roadDecodedBytes:(tile.roadDecodedBytes??tile.decodedBytes)+addedBytes};
}
