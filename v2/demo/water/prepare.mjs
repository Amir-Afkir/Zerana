import earcut from 'earcut';
import { WATER_LIMITS as L } from '../../src/generation/water/model.ts';
import { bounds,area2,intersect,rectangle,overlaps,cross,partition } from '../../src/generation/water/geometry.ts';
import { ZERO,ONE,fraction,value,sub,mul,add,div,compare,interpolate,key as fractionKey } from '../../src/generation/roads/exact.ts';
import { pointInRing } from '../../src/generation/environment/kernel.ts';
import { canonicalBasinRings } from '../../src/generation/hydro/profiles.ts';
import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';
import { stitchPondOutlines } from './stitch-pond.mjs';
import { reconcilePondContours } from './reconcile-ponds.mjs';
import { loireCurrentAxes } from '../regional/loire-current.mjs';

const WIDTH={RIVER:6,CANAL:4,STREAM:1.5,DRAIN:1,DITCH:.8};
const VISUAL_FLOW={RIVER:[240,.86],CANAL:[26,.37],STREAM:[9,.94],DRAIN:[5,.48],DITCH:[4,.32]};
function inside(rings,p){return pointInRing(p,rings[0])!=='outside'&&rings.slice(1).every(r=>pointInRing(p,r)==='outside');}

function waterVisualContext(tiles){
  const visualAxes=[],visualBanks=[],surveyedAxes=new Set();
  for(const tile of tiles){
    const [west,north,east,south]=['west','north','east','south'].map(key=>value(tile.core[key]));
    const masks=(tile.surveyedWaterBounds??[]).map(box=>['west','north','east','south'].map(key=>value(box[key])));
    const epsilon=2**(-tile.z-15);
    const coordinates=p=>[value(p.u),value(p.v)];
    for(const shape of tile.features){
      if(shape.attributes.layer==='waterway'&&!shape.attributes.intermittent){
        const kind=shape.attributes.water,flow=shape.surveyedCurrent??VISUAL_FLOW[kind];
        if(!flow)continue;
        if(shape.surveyedCurrent){
          if(surveyedAxes.has(shape.key))continue;
          surveyedAxes.add(shape.key);
        }
        const optics=kind==='STREAM'?'stream':kind==='CANAL'?'canal':undefined;
        const [reach,strength,directed]=flow;
        for(const path of shape.paths) for(let i=1;i<path.length && visualAxes.length<L.maxSourcePoints;i++)
          visualAxes.push([...coordinates(path[i-1]),...coordinates(path[i]),reach,strength,directed,optics]);
      }
      if(shape.attributes.layer!=='water')continue;
      for(const polygon of shape.polygons) for(const ring of polygon) for(let i=0;i<ring.length && visualBanks.length<L.maxSourcePoints;i++){
        const [u,v]=coordinates(ring[i]),[x,y]=coordinates(ring[(i+1)%ring.length]);
        // A cap at the source tile or its buffer is not an actual shoreline.
        if(u===x&&(u<=west+epsilon||u>=east-epsilon)||v===y&&(v<=north+epsilon||v>=south-epsilon))continue;
        if(masks.some(([w,n,e,s])=>u===x&&(u===w||u===e)&&Math.min(v,y)>=n&&Math.max(v,y)<=s||
          v===y&&(v===n||v===s)&&Math.min(u,x)>=w&&Math.max(u,x)<=e))continue;
        visualBanks.push([u,v,x,y]);
      }
    }
  }
  return {visualAxes,visualBanks};
}

function contained(b,core) {
  return compare(b.west,core.west)>0&&compare(b.east,core.east)<0&&
    compare(b.north,core.north)>0&&compare(b.south,core.south)<0;
}

// Through-flow requires two bank crossings on one continuous path.
// Touches and coinciding segments leave the inside state unchanged.
function crossesBothBanks(path,ring,spend) {
  let previous=null, crossings=0;
  for(let i=1;i<path.length;i++) {
    const a=path[i-1],b=path[i],taps=new Map([['0',ZERO],['1',ONE]]);
    for(let j=0;j<ring.length;j++) {
      if(!spend())return true; // Unresolved topology keeps the variable profile.
      const c=ring[j],d=ring[(j+1)%ring.length];
      const x=cross(c,d,a),y=cross(c,d,b),p=cross(a,b,c),q=cross(a,b,d);
      if(x.n>0n&&y.n>0n||x.n<0n&&y.n<0n||p.n>0n&&q.n>0n||p.n<0n&&q.n<0n||compare(x,y)===0)continue;
      const at=div(x,sub(x,y));
      if(compare(at,ZERO)>0&&compare(at,ONE)<0)taps.set(fractionKey(at),at);
    }
    const cuts=[...taps.values()].sort(compare);
    for(let j=1;j<cuts.length;j++) {
      if(!spend(ring.length))return true;
      const next=pointInRing(interpolate(a,b,div(add(cuts[j-1],cuts[j]),fraction(2))),ring);
      if(next==='boundary')continue;
      if(previous&&previous!==next&&++crossings===2)return true;
      previous=next;
    }
  }
  return false;
}

function permitsStandingWater(rings,lines) {
  const ring=rings[0], b=bounds(ring), north=value(b.north),south=value(b.south);
  const metric=metricFactors((north+south)/2), width=(value(b.east)-value(b.west))*metric[0],depth=(south-north)*metric[1];
  const aspect=Math.max(width,depth)/Math.min(width,depth);
  const area=value(area2(ring))*metric[0]*metric[1]/2;
  // A wide, compact impoundment may carry the narrow mapped stream which
  // supplies and drains it. A river/canal or elongated channel stays flowing.
  const compact=Math.min(width,depth)>=20&&Math.max(width,depth)<=300&&aspect<=2.5&&area>=width*depth*.35;
  let remaining=L.maxOperations;
  const spend=(n=1)=>(remaining-=n)>=0;
  for(const line of lines) {
    const kind=line.attributes.water;
    if(!WIDTH[kind]||line.attributes.intermittent||!overlaps(line.bounds,b)||compact&&kind==='STREAM')continue;
    if(line.paths.some(path=>crossesBothBanks(path,ring,spend)))return false;
  }
  return true;
}

function completeCopies(group) {
  const { b, tile }=group[0],n=2**tile.z;
  if(group.some(p=>contained(p.b,p.tile.core)))return true;
  const west=value(b.west)*n,east=value(b.east)*n,north=value(b.north)*n,south=value(b.south)*n;
  if(west<=0||east>=n||north<=0||south>=n||[west,east,north,south].some(Number.isInteger))return false;
  const spanX=Math.floor(east)-Math.floor(west),spanY=Math.floor(south)-Math.floor(north);
  if(spanX+spanY!==1)return false;
  const voters=new Set(group.map(p=>`${p.tile.x}/${p.tile.y}`));
  return voters.has(`${Math.floor(west)}/${Math.floor(north)}`)&&voters.has(`${Math.floor(east)}/${Math.floor(south)}`);
}

/** Reconcile a verified closed contour, its neighbouring fragments and any
 * overlapping copies. Tile-local rendering clips the shared outline. */
export function prepareHydroWaterGeometries(tiles) {
  const visual=waterVisualContext(tiles);
  const lines=tiles.flatMap(tile=>tile.features.filter(f=>f.attributes.layer==='waterway'));
  const groups=new Map(),byTile=new Map(),stood=new Map(),partners=new Map();
  for(const tile of tiles) {
    const bodies=[];
    byTile.set(`${tile.x}/${tile.y}`,bodies);
    for(const shape of tile.features)if(shape.attributes.layer==='water'&&!shape.openWater)for(const [i,rings] of shape.polygons.entries()) {
      const b=bounds(rings[0]);
      if(!overlaps(b,tile.core))continue;
      const body={tile,rings,b,key:`${shape.key}/polygon/${i}`};
      const identity=canonicalBasinRings(rings).key;
      const members=groups.get(identity)||[];
      members.push(body);groups.set(identity,members);bodies.push(body);
    }
  }
  for(const group of groups.values())if(completeCopies(group)&&permitsStandingWater(group[0].rings,lines)) {
    const {rings}=canonicalBasinRings(group[0].rings);
    for(const p of group)stood.set(p.key,rings);
  }
  const record=(k,other,rings)=>{const found=partners.get(k)||[];found.push({other,rings});partners.set(k,found);};
  let comparisons=0;
  for(const tile of tiles)for(const [x,y] of [[tile.x+1,tile.y],[tile.x,tile.y+1]]) {
    const local=byTile.get(`${tile.x}/${tile.y}`),adjacent=byTile.get(`${x}/${y}`)||[];
    for(const a of local)for(const b of adjacent) {
      if(++comparisons>L.maxOperations)return tiles.map(tile=>prepare(tile,stood,visual));
      if(stood.has(a.key)||stood.has(b.key)||a.rings.length!==1||b.rings.length!==1)continue;
      const ring=stitchPondOutlines(a.tile,a.rings[0],b.tile,b.rings[0]);
      if(!ring)continue;
      const {rings}=canonicalBasinRings([ring]);
      record(a.key,b.key,rings);record(b.key,a.key,rings);
    }
  }
  for(const [k,options] of partners)if(options.length===1) {
    const {other,rings}=options[0];
    if(partners.get(other).length!==1||stood.has(k)||!permitsStandingWater(rings,lines))continue;
    stood.set(k,rings);stood.set(other,rings);
  }
  const roadContourSources=reconcilePondContours([...byTile.values()].flat(),stood,rings=>permitsStandingWater(rings,lines));
  return tiles.map(tile=>prepare(tile,stood,visual,roadContourSources));
}

/** Uses the already locked Earcut adapter, then restores ORIGINAL exact source
 * vertices. It never confuses a clipped tile boundary with a natural bank. */
export function prepareWaterGeometry(tile){
  return prepare(tile,null,waterVisualContext([tile]));
}
function prepare(tile,standing,visual,roadContourSources){
  const primitives=[],basins=[],byOutline=new Map(),core=rectangle(tile.core);let count=0,deferredWaterways=0;
  const surveyCuts=(tile.surveyedWaterBounds??[]).map(box=>({box,polygon:rectangle(box)}));
  const append=(polygon,key,kind,basinKey=null,cutSurvey=false)=>{
    const ccw=area2(polygon).n<0n?[...polygon].reverse():polygon;
    const cut=intersect(ccw,core);if(!cut.length)return;
    let pieces=[cut];
    if(cutSurvey)for(const mask of surveyCuts)if(overlaps(mask.box,bounds(cut)))
      pieces=pieces.flatMap(piece=>partition(piece,mask.polygon).outside);
    for(const [index,piece] of pieces.entries()){
      if(primitives.length>=L.maxSourceTriangles)throw new Error('WATER_SOURCE_TRIANGLE_BUDGET');
      primitives.push({polygon:piece,bounds:bounds(piece),key:pieces.length===1?key:`${key}/survey/${index}`,kind,basinKey});
    }
  };
  const lines=tile.features.filter(f=>f.attributes.layer==='waterway');
  for(const shape of tile.features.filter(f=>f.attributes.layer==='water')){
    for(let k=0;k<shape.polygons.length;k++){
      const key=`${shape.key}/polygon/${k}`, corrected=standing?.get(key);
      const existing=corrected&&byOutline.get(corrected);
      if(existing){existing.aliases.push(key);continue;}
      const rings=corrected||shape.polygons[k],points=[],flat=[],holes=[];
      for(let i=0;i<rings.length;i++){
        if(i)holes.push(points.length);
        for(const p of rings[i]){
          if(++count>L.maxSourcePoints)throw new Error('WATER_SOURCE_POINT_BUDGET');
          points.push(p);flat.push(value(mul(sub(p.u,tile.core.west),fraction(2**tile.z))),value(mul(sub(p.v,tile.core.north),fraction(2**tile.z))));
        }
      }
      const indices=earcut(flat,holes,2);
      if(!indices.length||earcut.deviation(flat,holes,2,indices)>1e-9)throw new Error('WATER_TRIANGULATION_UNRESOLVED');
      const b=bounds(rings[0]);
      // A complete enclosed footprint is a LEVEL preview, not a certified lake.
      // Open bodies and bodies with mapped flowing axes retain regional profiles.
      const enclosed=!shape.openWater&&(standing?!!corrected:contained(b,tile.core)&&!lines.some(l=>overlaps(l.bounds,b)));
      const basinKey=enclosed?key:null,samples=[];
      for(let i=0;i<indices.length;i+=3){
        const triangle=indices.slice(i,i+3).map(j=>points[j]),weight=Math.abs(value(area2(triangle)));
        const center={u:div(triangle.reduce((s,p)=>add(s,p.u),fraction(0)),fraction(3)),v:div(triangle.reduce((s,p)=>add(s,p.v),fraction(0)),fraction(3))};
        if(!inside(rings,center))throw new Error('WATER_TRIANGULATION_UNRESOLVED');
        if(weight>0)samples.push({point:center,weight});
        append(triangle,`${key}/${i/3}`,'area',basinKey);
      }
      if(basinKey){
        const basin={key,rings,samples,...(corrected?{aliases:[]}:{}),
          ...(roadContourSources?.has(rings)?{roadContourSources:roadContourSources.get(rings)}:{})};
        if(corrected)byOutline.set(corrected,basin);
        basins.push(basin);
      }
    }
  }
  // Polygonal areas win during the later union. Waterways never double-fill a
  // river polygon. Widths are horizontal metres estimated by explicit policy.
  for(const shape of lines){
    if(shape.surveyedCurrent)continue;
    const kind=shape.attributes.water,width=WIDTH[kind],cutSurvey=surveyCuts.length>0&&(kind==='RIVER'||kind==='CANAL');
    if(!width||shape.attributes.intermittent){deferredWaterways++;continue;}
    for(const path of shape.paths)for(let i=1;i<path.length;i++){
      const a=path[i-1],b=path[i],u=(value(a.u)+value(b.u))/2,v=(value(a.v)+value(b.v))/2;
      const lat=Math.atan(Math.sinh(Math.PI*(1-2*v))),sin=Math.sin(lat),q=1-0.0066943799901413165*sin*sin;
      const east=2*Math.PI*6378137/Math.sqrt(q)*Math.cos(lat),south=2*Math.PI*6378137*(1-0.0066943799901413165)/q**1.5*Math.cos(lat);
      const dx=value(sub(b.u,a.u))*east,dy=value(sub(b.v,a.v))*south,len=Math.hypot(dx,dy);if(len<1e-8)continue;
      const du=-dy/len*width/2/east,dv=dx/len*width/2/south,scale=2**40;
      const offset=(p,ox,oy)=>({u:add(p.u,fraction(Math.round(ox*scale),scale)),v:add(p.v,fraction(Math.round(oy*scale),scale))});
      append([offset(a,du,dv),offset(a,-du,-dv),offset(b,-du,-dv),offset(b,du,dv)],`${shape.key}/${i}`,'waterway',null,cutSurvey);
      // Bounded round joins. Coordinate quantisation <= 0.04 mm at the equator.
      for(const [j,p] of [[0,a],[1,b]]){
        const ring=Array.from({length:12},(_,k)=>offset(p,Math.cos(k*Math.PI/6)*width/2/east,Math.sin(k*Math.PI/6)*width/2/south));
        append(ring,`${shape.key}/${i}/cap/${j}`,'waterway',null,cutSurvey);
      }
    }
  }
  const currents=primitives.length?loireCurrentAxes(tile.core):[];
  return {sourceKey:tile.sourceKey,core:tile.core,z:tile.z,x:tile.x,y:tile.y,primitives,basins,deferredWaterways,...visual,
    ...(currents.length?{loireCurrent:true,visualAxes:[...currents,...visual.visualAxes]}:{})};
}
