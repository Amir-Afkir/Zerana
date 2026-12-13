import { flatironLevels } from './flatiron.mjs';
import polygonClipping from 'polygon-clipping';
import { BUILDING_LIMITS, buildingSeed } from '../../src/generation/buildings/model.ts';
import { pointInRing } from '../../src/generation/environment/kernel.ts';
import { fraction } from '../../src/generation/roads/exact.ts';
import { buildingSite, normalizeBuildingProperties } from './properties.mjs';
import { gradeOutline, signedArea, simplifyOutline } from './simplify-outline.mjs';

export { normalizeBuildingProperties } from './properties.mjs';

const MAX_FEATURES = 6000;
const MAX_POINTS = 24000;
const MAX_PARENT_POINTS = 8192;
const MAX_ELEVATED_POINTS = 12000;
const MAX_POI_FEATURES = 4096;
const MAX_SITE_POINTS = 512;
const MAX_SCHOOL_AREA_POINTS = 8192;
const SCHOOL_COVERAGE = .85;
const SITE_GRID = 16;
const SITE_STRIDE = SITE_GRID*3+1;
const EMPTY_SITES = [];
const siteKey = (x,y) => y*SITE_STRIDE+x;
const empty = (buildingError = null) => ({ buildings: [], buildingBytes: 0, buildingError });
const normalize = p => ((p % 1) + 1) % 1;
const exactPoint = (x,y,extent=1) => ({u:fraction(x,extent),v:fraction(y,extent)});
const mappedId = value => Number.isSafeInteger(value)&&value>=0 || typeof value==='string'&&/^\d{1,20}$/.test(value)
  ? String(value) : undefined;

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
    layer.extent<1 || layer.extent>65536 || layer.length>MAX_POI_FEATURES) return undefined;
  const points=[],buckets=new Map(),step=buildingExtent/SITE_GRID;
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
      if (points.length===MAX_SITE_POINTS) return undefined;
      const sample={site,point:exactPoint(x,y,extent),x:x*buildingExtent/extent,y:y*buildingExtent/extent};
      const key=siteKey(Math.floor(sample.x/step),Math.floor(sample.y/step));
      let bucket=buckets.get(key);
      if(!bucket){bucket=[];buckets.set(key,bucket);}
      bucket.push(sample);
      points.push(sample);
    }
  } catch { return undefined; }
  return points.length?{points,buckets,step}:undefined;
}

function nearbySites({points,buckets,step},west,north,east,south){
  const x0=Math.floor(west/step),x1=Math.floor(east/step),y0=Math.floor(north/step),y1=Math.floor(south/step);
  if(x0===x1&&y0===y1)return buckets.get(siteKey(x0,y0))??EMPTY_SITES;
  if((x1-x0+1)*(y1-y0+1)>=points.length)return points;
  const candidates=[];
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    const bucket=buckets.get(siteKey(x,y));
    if(bucket)candidates.push(...bucket);
  }
  return candidates;
}

function containedSiteUse(index,outer,holes,extent,west,north,east,south) {
  let match,rings;
  for (const {x,y,point,site} of nearbySites(index,west,north,east,south)) {
    if (x<=west||x>=east||y<=north||y>=south) continue;
    rings??=[outer,...holes].map(ring=>ring.map(([u,v])=>exactPoint(u,v,extent)));
    if (pointInRing(point,rings[0])!=='inside'||rings.slice(1).some(ring=>pointInRing(point,ring)!=='outside')) continue;
    if (!match) match=site;
    else {
      if (match.groundFloorUse!=='retail'||site.groundFloorUse!=='retail') return undefined;
      if (match.kiosk!==site.kiosk||match.storefrontCategory!==site.storefrontCategory) match={groundFloorUse:'retail'};
    }
  }
  return match;
}

function groupPolygons(paths) {
  const polygons=[];
  for (const path of paths) {
    const ring=path.filter(([x,y],i)=>{
      const [u,v]=path[(i+path.length-1)%path.length];
      return x!==u||y!==v;
    });
    const area=signedArea(ring);
    if (ring.length<3||!area) continue;
    if (area>0) polygons.push([ring]);
    else if (polygons.length) polygons.at(-1).push(ring);
  }
  return polygons;
}

function schoolAreas(layer,extent,readPaths) {
  if (!layer||![1,2].includes(layer.version)||!Number.isInteger(layer.extent)||
    layer.extent<1||layer.extent>65536||layer.length>MAX_POI_FEATURES) return [];
  const areas=[],scale=extent/layer.extent;
  let points=0;
  for (let i=0;i<layer.length&&points<MAX_SCHOOL_AREA_POINTS;i++) {
    try {
      const feature=layer.feature(i);
      if (feature.type!==3||feature.properties.class!=='school') continue;
      const decoded=readPaths(feature,Math.min(1024,MAX_SCHOOL_AREA_POINTS-points));
      points+=decoded.points;
      for (const rings of groupPolygons(decoded.paths)) {
        const outer=rings[0];
        const x=outer.map(point=>point[0]*scale),y=outer.map(point=>point[1]*scale);
        areas.push({rings:scale===1?rings:rings.map(ring=>ring.map(([u,v])=>[u*scale,v*scale])),
          west:Math.min(...x),north:Math.min(...y),east:Math.max(...x),south:Math.max(...y)});
      }
    } catch { /* Optional campus evidence cannot invalidate a building. */ }
  }
  return areas;
}

const polygonArea=([outer,...holes])=>Math.abs(signedArea(outer))-
  holes.reduce((total,hole)=>total+Math.abs(signedArea(hole)),0);

function onSchoolGround(areas,polygon,west,north,east,south) {
  const nearby=areas.filter(a=>a.west<east&&a.east>west&&a.north<south&&a.south>north);
  if (!nearby.length) return false;
  const required=polygonArea(polygon)*SCHOOL_COVERAGE;
  if (required<=0) return false;
  const patches=[];
  for (const {rings} of nearby) {
    try {
      const overlap=polygonClipping.intersection(polygon,rings);
      if (overlap.reduce((area,part)=>area+polygonArea(part),0)>=required) return true;
      if (overlap.length) patches.push(overlap);
    } catch { /* Ignore malformed campus boundaries. */ }
  }
  // One building can span several mapped school parcels. Count each patch once.
  if (patches.length<2) return false;
  try { return polygonClipping.union(...patches).reduce((area,part)=>area+polygonArea(part),0)>=required; }
  catch { return false; }
}

function inheritedPartProperties(attributes, parent) {
  return {
    ...attributes,
    ...(attributes.use==='unknown' ? {kind:parent.kind,use:parent.use} : {}),
    ...(attributes.typology==='unknown' ? {typology:parent.typology} : {}),
    ...(attributes.countryCode===undefined && parent.countryCode ? {countryCode:parent.countryCode} : {}),
    ...(attributes.regionCode===undefined && parent.regionCode ? {regionCode:parent.regionCode} : {}),
    ...(attributes.wallMaterial===undefined && parent.wallMaterial ? {wallMaterial:parent.wallMaterial} : {}),
  };
}

/**
 * Reuse the already parsed Streets tile and its bounded polygon-command
 * reader. Keep boundary fragments with a provider identity for assembly
 * after the neighbouring tiles have been read.
 */
export function decodeBuildingLayer(tile,id,metadata,readPaths) {
  const layer=tile.layers.building;
  if (!layer) return empty();
  if (![1,2].includes(layer.version)||!Number.isInteger(layer.extent)||layer.extent<1||
    layer.extent>65536||layer.length>MAX_FEATURES) return empty('BUILDING_MVT_LAYER');
  const buildings=[],buildingFragments=[],seen=new Set(),extent=layer.extent, denominator=extent*2**id.z;
  const metresPerUnit=2*Math.PI*6378137/(denominator*Math.cosh(Math.PI*(1-2*(id.y+.5)/2**id.z)));
  const sites=sitePoints(tile.layers.poi_label,extent);
  const campuses=schoolAreas(tile.layers.landuse,extent,readPaths);
  const sourceKey=`${metadata.providerId}/${metadata.version}/${id.z}/${id.x}/${id.y}@${metadata.digest}`;
  const geo=path=>path.map(([x,y])=>[(id.x*extent+x)/denominator,(id.y*extent+y)/denominator]);
  let count=0, elevatedPoints=0, parentPoints=0, bytes=128, buildingFragmentBytes=0;
  try {
    const features=[], potentialParents=new Map();
    for (let i=0;i<layer.length;i++) {
      const feature=layer.feature(i);
      if (feature.type!==3) continue;
      const props=feature.properties;
      if (props.underground===true||props.underground==='true') continue;
      const featureId=mappedId(feature.id), parentFeatureId=mappedId(props.building_id);
      if (featureId!==undefined && parentFeatureId===undefined && props.type!=='building:part') potentialParents.set(featureId,feature);
      if (props.extrude===false||props.extrude==='false') continue;
      features.push({feature,featureId,parentFeatureId});
    }
    const parents=new Map();
    function parentFor(parentId) {
      if (parentId===undefined) return;
      if (parents.has(parentId)) return parents.get(parentId);
      const source=potentialParents.get(parentId);
      if (!source) return;
      const parent={attributes:normalizeBuildingProperties(source.properties)};
      parents.set(parentId,parent);
      if (parentPoints>=MAX_PARENT_POINTS) return parent;
      try {
        const {paths,points}=readPaths(source,MAX_PARENT_POINTS-parentPoints);
        parentPoints+=points;
        // A complete parent in the source buffer supplies the same ground
        // reference to parts whose centres fall into different render cells.
        const shells=paths.filter(path=>path.length>=3&&signedArea(path)>0);
        if (shells.length!==1||clipped(shells[0],extent)) return parent;
        const shell=shells[0];
        parent.gradeOutline=geo(gradeOutline(shell));
        bytes+=parent.gradeOutline.length*32;
      } catch { parentPoints=MAX_PARENT_POINTS; }
      return parent;
    }
    for (const {feature,featureId,parentFeatureId} of features) {
      const props=feature.properties;
      const tagged=normalizeBuildingProperties(props);
      if(tagged.levels===null)tagged.levels=flatironLevels(id,featureId,parentFeatureId)??null;
      const lift=tagged.minHeightMeters;
      if (lift!==undefined ? tagged.heightMeters===null||tagged.heightMeters-lift<BUILDING_LIMITS.minElevatedThicknessMeters : Number(props.min_height??0)>1.5) continue;
      let d;
      if (lift===undefined) {
        d=readPaths(feature,MAX_POINTS-count);
        count+=d.points;
      } else {
        if (elevatedPoints>=MAX_ELEVATED_POINTS) continue;
        try {d=readPaths(feature,MAX_ELEVATED_POINTS-elevatedPoints);}
        catch { elevatedPoints=MAX_ELEVATED_POINTS; continue; }
        elevatedPoints+=d.points;
      }
      const parent=parentFor(parentFeatureId);
      const attributes=parent ? inheritedPartProperties(tagged,parent.attributes) : tagged;
      for (const polygon of groupPolygons(d.paths)) {
        // Ownership and stable IDs use the source outline so reductions never
        // shift a building into another streaming cell or invalidate a saved door.
        const xs=polygon[0].map(p=>p[0]),ys=polygon[0].map(p=>p[1]);
        const west=Math.min(...xs),north=Math.min(...ys),east=Math.max(...xs),south=Math.max(...ys);
        const x=(west+east)/2,y=(north+south)/2;
        const owned=x>=0&&x<extent&&y>=0&&y<extent&&!clipped(polygon[0],extent);
        const boundary=featureId!==undefined&&(west<=0||north<=0||east>=extent||south>=extent);
        if (!owned&&!boundary) continue;
        const simplified=simplifyOutline(polygon,metresPerUnit);
        if (!simplified) continue;
        const [outer,...holes]=simplified;
        const n=outer.length+holes.reduce((sum,ring)=>sum+ring.length,0);
        const exterior=geo(outer),interiors=holes.map(geo);
        const [identity,...courts]=simplified===polygon?[exterior,...interiors]:polygon.map(geo);
        const signature=[ringKey(identity),...courts.map(ringKey).sort()].join('/');
        const key=`${metadata.providerId}/building/${featureId??'geometry'}/${buildingSeed(signature).toString(36)}-${buildingSeed(signature.split('').reverse().join('')).toString(36)}`+
          (lift===undefined?'':`/${lift}-${tagged.heightMeters}`);
        if (seen.has(key)) continue;
        seen.add(key);
        // A venue's point can supply the use of a generic shell. Keep explicit
        // building and tenant tags, and decline ambiguous or courtyard matches.
        const pointSite=lift===undefined&&sites ? containedSiteUse(sites,outer,holes,extent,west,north,east,south) : undefined;
        const genericGround=attributes.groundFloorUse===undefined||attributes.groundFloorUse==='unknown'||attributes.groundFloorUse==='public';
        const campusSite=!pointSite&&lift===undefined&&attributes.use==='unknown'&&
          attributes.typology==='unknown'&&genericGround&&campuses.length&&onSchoolGround(campuses,simplified,west,north,east,south);
        const site=pointSite??(campusSite ? {use:'education'} : undefined);
        let activity;
        if (site?.groundFloorUse && ['unknown','residential','commercial','mixed'].includes(attributes.use)
          && [undefined,'unknown'].includes(attributes.groundFloorUse)) activity={groundFloorUse:'retail'};
        if (site?.storefrontCategory && !attributes.storefrontCategory && (activity?.groundFloorUse??attributes.groundFloorUse)==='retail') {
          activity={...activity,storefrontCategory:site.storefrontCategory};
        }
        if (site?.use && (attributes.use === 'unknown' || attributes.use === site.use) && genericGround) {
          activity={use:site.use,kind:'civic',...(site.venue && !attributes.venue ? {venue:site.venue} : {})};
        }
        // A kiosk tenant in an office tower should never turn the tower
        // into one shop. Infer one open volume only for a small generic shell.
        if(site?.kiosk&&activity?.groundFloorUse==='retail'&&attributes.use==='unknown'&&
           attributes.typology==='unknown'&&attributes.levels===null&&
           (attributes.heightMeters??3.55)<=5.8&&Math.max(east-west,south-north)*metresPerUnit<=10&&
           !holes.length&&!parentFeatureId){
          activity={...activity,kind:'commercial',use:'commercial',typology:'shop',levels:1};
        }
        const building={id:key,sourceKey,outer:exterior,holes:interiors,...attributes,
          ...activity,
          ...(parentFeatureId!==undefined?{parentFeatureId}:{}),
          ...(parent?.gradeOutline?{gradeOutline:parent.gradeOutline}:{}),
          ...(featureId!==undefined?{featureId}:{})};
        const size=48*n+512+(parentFeatureId?.length??0)*2+(lift===undefined?0:8)+((attributes.storefrontCategory||activity?.storefrontCategory)?24:0);
        if (owned) {
          buildings.push(building);
          bytes+=size;
        }
        if (boundary) {
          buildingFragments.push({building,owned});
          buildingFragmentBytes+=owned?48:size+48;
        }
      }
    }
  } catch {
    // Optional architectural detail never invalidates the shared road or hydro tile.
    return empty('BUILDING_MVT_DECODE');
  }
  return {buildings,buildingBytes:bytes,buildingError:null,
    ...(buildingFragments.length?{buildingFragments,buildingFragmentBytes}:{})};
}
