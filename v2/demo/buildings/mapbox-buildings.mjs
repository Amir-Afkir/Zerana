import { BUILDING_LIMITS, buildingSeed } from '../../src/generation/buildings/model.ts';
import { pointInRing } from '../../src/generation/environment/kernel.ts';
import { fraction } from '../../src/generation/roads/exact.ts';
import { buildingSite, normalizeBuildingProperties } from './properties.mjs';

export { normalizeBuildingProperties } from './properties.mjs';

const MAX_FEATURES = 6000;
const MAX_POINTS = 24000;
const MAX_POI_FEATURES = 4096;
const MAX_SITE_POINTS = 512;
const empty = (buildingError = null) => ({ buildings: [], buildingBytes: 0, buildingError });
const normalize = p => ((p % 1) + 1) % 1;
const exactPoint = (x,y,extent=1) => ({u:fraction(x,extent),v:fraction(y,extent)});

function area2(path) {
  let sum = 0;
  for (let i = 0; i < path.length; i++) {
    const [x,y] = path[i], [xx,yy] = path[(i+1)%path.length];
    sum += x*yy-xx*y;
  }
  return sum;
}

// Normalize the start of each ring before deriving identity from the global
// coordinates. MVT feature indices and byte hashes can change on republishing.
function ringKey(ring) {
  const points = ring.map(([u,v])=>`${Math.round(normalize(u)*2**39)},${Math.round(v*2**39)}`);
  let index=0;
  for (let i=1;i<points.length;i++) if (points[i]<points[index]) index=i;
  return [...points.slice(index),...points.slice(0,index)].join(';');
}

function clipped(outer, extent) {
  return outer.some(([x,y],i)=>{
    const [u,v]=outer[(i+1)%outer.length];
    return (x===u&&(x===0||x===extent))||(y===v&&(y===0||y===extent));
  });
}

function sitePoints(layer, buildingExtent) {
  if (!layer || ![1,2].includes(layer.version) || !Number.isInteger(layer.extent) ||
    layer.extent<1 || layer.extent>65536 || layer.length>MAX_POI_FEATURES) return [];
  const result=[];
  try {
    for (let i=0;i<layer.length;i++) {
      const feature=layer.feature(i);
      if (feature.type!==1) continue;
      const site=buildingSite(feature.properties.type);
      if (!site) continue;
      const p=feature._pbf;
      if (!p||!Number.isInteger(feature._geometry)||feature._geometry<0) continue;
      p.pos=feature._geometry;
      const size=p.readVarint(),end=p.pos+size;
      if (!Number.isSafeInteger(size)||size<3||end>p.length||p.readVarint()!==9) continue; // a single MoveTo
      const x=p.readSVarint(),y=p.readSVarint(),extent=layer.extent;
      if (p.pos!==end||![x,y].every(Number.isSafeInteger)||[x,y].some(n=>n < -extent||n>2*extent)) continue;
      if (result.length===MAX_SITE_POINTS) return [];
      result.push({site,point:exactPoint(x,y,extent),x:x*buildingExtent/extent,y:y*buildingExtent/extent});
    }
  } catch { return []; }
  return result;
}

function containedSiteUse(sites,outer,holes,extent,west,north,east,south) {
  let match,rings;
  for (const {x,y,point,site} of sites) {
    if (x<=west||x>=east||y<=north||y>=south) continue;
    rings??=[outer,...holes].map(ring=>ring.map(([u,v])=>exactPoint(u,v,extent)));
    if (pointInRing(point,rings[0])!=='inside'||rings.slice(1).some(ring=>pointInRing(point,ring)!=='outside')) continue;
    if (match && !(match.groundFloorUse === 'retail' && site.groundFloorUse === 'retail')) return undefined;
    match=site;
  }
  return match;
}

/**
 * Reuse the already parsed Streets tile and its bounded polygon-command
 * reader. The core owner of a complete buffered footprint is unique.
 * A source-core cut is deferred rather than presenting two half buildings.
 */
export function decodeBuildingLayer(tile,id,metadata,readPaths) {
  const layer=tile.layers.building;
  if (!layer) return empty();
  if (![1,2].includes(layer.version)||!Number.isInteger(layer.extent)||layer.extent<1||
    layer.extent>65536||layer.length>MAX_FEATURES) return empty('BUILDING_MVT_LAYER');
  const buildings=[],seen=new Set(),extent=layer.extent, denominator=extent*2**id.z;
  const sites=sitePoints(tile.layers.poi_label,extent);
  const sourceKey=`${metadata.providerId}/${metadata.version}/${id.z}/${id.x}/${id.y}@${metadata.digest}`;
  let count=0, bytes=128;
  try {
    for (let i=0;i<layer.length;i++) {
      const feature=layer.feature(i);
      if (feature.type!==3) continue;
      const props=feature.properties;
      if (props.underground===true||props.underground==='true'||Number(props.min_height??0)>1.5||
        props.extrude===false||props.extrude==='false') continue;
      const d=readPaths(feature,MAX_POINTS-count);
      count+=d.points;
      const polygons=[];
      for (const path of d.paths) {
        const deduped=path.filter(([x,y],i)=>{const [u,v]=path[(i+path.length-1)%path.length];return x!==u||y!==v;});
        const area=area2(deduped);
        if (!area||deduped.length<3) continue;
        if (area>0) polygons.push([deduped]);
        else if (polygons.length) polygons.at(-1).push(deduped);
      }
      const attributes=normalizeBuildingProperties(props);
      for (const [outer,...holes] of polygons) {
        const n=outer.length+holes.reduce((sum,ring)=>sum+ring.length,0);
        if (n>BUILDING_LIMITS.maxFootprintPoints||outer.length>BUILDING_LIMITS.maxOuterPoints||clipped(outer,extent)) continue;
        const xs=outer.map(p=>p[0]),ys=outer.map(p=>p[1]);
        const west=Math.min(...xs),north=Math.min(...ys),east=Math.max(...xs),south=Math.max(...ys);
        const x=(west+east)/2,y=(north+south)/2;
        if (x<0||x>=extent||y<0||y>=extent) continue;
        const geo=path=>path.map(([x,y])=>[(id.x*extent+x)/denominator,(id.y*extent+y)/denominator]);
        const exterior=geo(outer),interiors=holes.map(geo);
        const signature=[ringKey(exterior),...interiors.map(ringKey).sort()].join('/');
        const featureId=Number.isSafeInteger(feature.id)&&feature.id>=0?String(feature.id):undefined;
        const key=`${metadata.providerId}/building/${featureId??'geometry'}/${buildingSeed(signature).toString(36)}-${buildingSeed(signature.split('').reverse().join('')).toString(36)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        // A venue's point can supply the use of a generic shell. Keep explicit
        // building and tenant tags, and decline ambiguous or courtyard matches.
        const site=sites.length ? containedSiteUse(sites,outer,holes,extent,west,north,east,south) : undefined;
        let activity;
        if (site?.groundFloorUse && ['unknown','residential','commercial','mixed'].includes(attributes.use)
          && [undefined,'unknown'].includes(attributes.groundFloorUse)) activity={groundFloorUse:'retail'};
        if (site?.use && (attributes.use === 'unknown' || attributes.use === site.use)
          && [undefined,'unknown','public'].includes(attributes.groundFloorUse)) {
          activity={use:site.use,kind:'civic',...(site.venue && !attributes.venue ? {venue:site.venue} : {})};
        }
        buildings.push({id:key,sourceKey,outer:exterior,holes:interiors,...attributes,
          ...activity,
          ...(featureId!==undefined?{featureId}:{})});
        bytes+=48*n+512;
      }
    }
  } catch {
    // Optional architectural detail never invalidates the shared road or hydro tile.
    return empty('BUILDING_MVT_DECODE');
  }
  return {buildings,buildingBytes:bytes,buildingError:null};
}
