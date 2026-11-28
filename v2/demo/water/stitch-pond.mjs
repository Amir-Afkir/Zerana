import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';
import { add, compare, fraction, mul, value } from '../../src/generation/roads/exact.ts';
import { area2, bounds, clean, intersect, rectangle } from '../../src/generation/water/geometry.ts';

const SEAM_TOLERANCE_METERS=0.25;
const MAX_POND_SPAN_METERS=220;
const same=(a,b)=>compare(a,b)===0;

function shorePath(tile,ring,axis,seam){
  const clipped=intersect(ring,rectangle(tile.core));
  if(clipped.length<3)return null;
  const across=axis==='u'?['west','east']:['north','south'];
  const along=axis==='u'?['north','south']:['west','east'];
  const otherAxis=axis==='u'?'v':'u';
  // Restrict this reconstruction to an outline crossing exactly one well-
  // defined source border. Multiple seams or disjoint runs stay unresolved.
  if(clipped.some(p=>across.some(k=>!same(tile.core[k],seam)&&same(p[axis],tile.core[k]))||
    along.some(k=>same(p[otherAxis],tile.core[k]))))return null;
  const cuts=clipped.map((p,i)=>same(p[axis],seam)&&same(clipped[(i+1)%clipped.length][axis],seam)?i:-1).filter(i=>i>=0);
  if(cuts.length!==1||clipped.filter(p=>same(p[axis],seam)).length!==2)return null;
  const begin=cuts[0]+1;
  return [...clipped.slice(begin),...clipped.slice(0,begin)];
}

/** Merge two clipped views of a small pond only when opposing seam endpoints
 * agree within source quantization and the assembled outline is compact. */
export function stitchPondOutlines(aTile,aRing,bTile,bRing){
  if(aTile.z!==bTile.z||Math.abs(aTile.x-bTile.x)+Math.abs(aTile.y-bTile.y)!==1||
    aRing.length+bRing.length>256)return null;
  const axis=aTile.x!==bTile.x?'u':'v';
  const seam=axis==='u'?(aTile.x<bTile.x?aTile.core.east:bTile.core.east):
    (aTile.y<bTile.y?aTile.core.south:bTile.core.south);
  const a=shorePath(aTile,aRing,axis,seam),b=shorePath(bTile,bRing,axis,seam);
  if(!a||!b)return null;
  const metric=metricFactors((value(a[0].v)+value(a.at(-1).v))/2);
  const distance=(p,q)=>Math.hypot((value(p.u)-value(q.u))*metric[0],(value(p.v)-value(q.v))*metric[1]);
  if(distance(a[0],a.at(-1))<2||distance(a[0],b.at(-1))>SEAM_TOLERANCE_METERS||
    distance(a.at(-1),b[0])>SEAM_TOLERANCE_METERS)return null;
  const half=fraction(1,2);
  const midpoint=(p,q)=>({u:mul(add(p.u,q.u),half),v:mul(add(p.v,q.v),half)});
  const ring=clean([midpoint(a[0],b.at(-1)),...a.slice(1,-1),midpoint(a.at(-1),b[0]),...b.slice(1,-1)]);
  if(!ring.length)return null;
  const box=bounds(ring),width=(value(box.east)-value(box.west))*metric[0],height=(value(box.south)-value(box.north))*metric[1];
  const area=Math.abs(value(area2(ring)))*metric[0]*metric[1]/2;
  if(Math.max(width,height)>MAX_POND_SPAN_METERS||Math.max(width,height)>3.5*Math.min(width,height)||
    area<20||area<width*height*0.22)return null;
  return ring;
}
