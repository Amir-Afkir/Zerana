import { STREET_GUIDE } from '../../src/generation/roads/street-guide.ts';

const circumference = 2 * Math.PI * 6378137;
const wrap = u => u - Math.floor(u);
const offset = (a,b) => a-b-Math.round(a-b);
export const cityNodeKey = ([u,v]) => `${Math.round(wrap(u)*1e10)%1e10}/${Math.round(v*1e10)}`;
export const cityAxis = (a,b) => [offset(b[0],a[0]),b[1]-a[1]];
export const metricAtPoint = ([,v]) => circumference / Math.cosh(Math.PI*(1-2*v));
export const cityDistance = (a,b) => Math.hypot(offset(a[0],b[0]),a[1]-b[1])*metricAtPoint(a);
export const cityPoint = (a,b,t) => [wrap(a[0]+offset(b[0],a[0])*t),a[1]+(b[1]-a[1])*t];

export function streetSegments(guides) {
  const segments=[];
  for(const guide of guides) {
    for(let i=0;i<guide.length;i+=STREET_GUIDE.stride){
      segments.push({a:[guide[i],guide[i+1]],b:[guide[i+2],guide[i+3]],mode:guide[i+4],oneway:guide[i+5]===1,width:guide[i+6]});
    }
  }
  return segments;
}

function roadNodes(segments, vehicle) {
  const nodes=new Map();
  function get(point) {
    const key=cityNodeKey(point);
    if(!nodes.has(key))nodes.set(key,{point,links:new Map()});
    return nodes.get(key);
  }
  for(const {a,b,mode,oneway} of segments){
    if(vehicle&&!(mode&STREET_GUIDE.drive))continue;
    const length=cityDistance(a,b);
    if(length<.1)continue;
    const pieces=Math.ceil(length/20);
    let previous=get(a);
    for(let i=1;i<=pieces;i++){
      const next=get(cityPoint(a,b,i/pieces));
      if(previous!==next){
        previous.links.set(next,length/pieces);
        if(!vehicle||!oneway)next.links.set(previous,length/pieces);
      }
      previous=next;
    }
  }
  return [...nodes.values()];
}

function shortestPaths(start,limit) {
  const dist=new Map([[start,0]]), previous=new Map(), queue=[[start,0]], visited=new Set();
  while(queue.length){
    let best=0;
    for(let i=1;i<queue.length;i++)if(queue[i][1]<queue[best][1])best=i;
    const [node,cost]=queue[best];
    queue[best]=queue.at(-1);
    queue.pop();
    if(visited.has(node))continue;
    visited.add(node);
    for(const [next,length] of node.links){
      const total=cost+length;
      if(total>limit||total>=(dist.get(next)??Infinity))continue;
      dist.set(next,total);
      previous.set(next,node);
      queue.push([next,total]);
    }
  }
  return {dist,previous};
}

export function planCityRoute(segments,position,{vehicle,distance,stops,approach=0},turn=0) {
  const nodes=roadNodes(segments,vehicle);
  const closest=nodes.filter(node=>node.links.size)
    .map(node=>({node,distance:cityDistance(node.point,position)}))
    .sort((a,b)=>a.distance-b.distance).slice(0,5);
  for(const {node:start,distance:gap} of closest){
    if(gap>115)break;
    const {dist,previous}=shortestPaths(start,distance*1.50);
    const targets=[...dist].filter(([node,length])=>length>=Math.max(46,distance*.50)&&
      cityDistance(start.point,node.point)>=Math.min(35,distance*.38))
      .sort(([,a],[,b])=>Math.abs(a-distance)-Math.abs(b-distance));
    if(!targets.length)continue;
    const [destination]=targets[turn%Math.min(5,targets.length)];
    const chain=[];
    for(let node=destination;node;node=previous.get(node))chain.push(node.point);
    const route=chain.reverse();
    const lengths=route.map((point,i)=>i?cityDistance(route[i-1],point):0);
    const total=lengths.reduce((sum,n)=>sum+n,0);
    const firstGate=Math.min(approach,total*.24);
    const gates=Array.from({length:stops},(_,index)=>{
      const wanted=firstGate+(total-firstGate)*index/(stops-1);
      let travelled=0;
      for(let i=1;i<route.length;i++){
        if(wanted<=travelled+lengths[i]+1e-8)
          return cityPoint(route[i-1],route[i],Math.min(1,(wanted-travelled)/lengths[i]));
        travelled+=lengths[i];
      }
      return route.at(-1);
    });
    return {route,gates,meters:Math.round(total+gap)};
  }
  return null;
}
