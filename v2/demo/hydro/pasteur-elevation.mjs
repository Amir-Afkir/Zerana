import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { meters } from '../../src/geo/units.ts';
import { metricFactors, smoothQuintic } from '../../src/generation/hydro/conditioned-elevation.ts';
import { regionalMercator } from '../regional/contract.mjs';
import survey from '../regional/catalog/pasteur-elevation.json';

const [westLongitude,southLatitude,eastLongitude,northLatitude]=survey.bounds;
const [west,north]=regionalMercator([westLongitude,northLatitude]);
const [east,south]=regionalMercator([eastLongitude,southLatitude]);
const [westRad,southRad,eastRad,northRad]=survey.bounds.map(angle=>angle*Math.PI/180);
const [metersU,metersV]=metricFactors((north+south)/2);
const featherMeters=16;
const inner=[west+featherMeters/metersU,north+featherMeters/metersV,east-featherMeters/metersU,south-featherMeters/metersV];
const rasterScale=2**15;
const rasters=new Set([
  `15/${Math.floor(west*rasterScale)}/${Math.floor(north*rasterScale)}`,
  `15/${Math.floor(east*rasterScale)}/${Math.floor(south*rasterScale)}`,
]);
const {cols,rows,centimeters}=survey;
const interpolate=(a,b,t)=>a+(b-a)*t;
const inside=(w,n,e,s,box)=>w>=box[0]&&n>=box[1]&&e<=box[2]&&s<=box[3];

const anchors=Array.from({length:5},(_,i)=>i/4).flatMap(t=>[
  [interpolate(west,east,t),north],[interpolate(west,east,t),south],
  ...(t>0&&t<1?[[west,interpolate(north,south,t)],[east,interpolate(north,south,t)]]:[]),
]);
const anchorSites=anchors.map(([u,v])=>{
  const {longitudeRad,latitudeRad}=unprojectMercator({u,v});
  return geodeticRadians(longitudeRad,latitudeRad,meters(0));
});
export const PASTEUR_ELEVATION_CREDIT=`<a href="${survey.citation}">© IGN · RGE ALTI</a>`;

function sample(u,v) {
  const x=(u-west)/(east-west)*(cols-1),y=(v-north)/(south-north)*(rows-1);
  const c=Math.max(0,Math.min(cols-2,Math.floor(x))),r=Math.max(0,Math.min(rows-2,Math.floor(y)));
  const top=interpolate(centimeters[r][c],centimeters[r][c+1],x-c);
  const bottom=interpolate(centimeters[r+1][c],centimeters[r+1][c+1],x-c);
  return survey.baseHeightMeters+interpolate(top,bottom,y-r)/100;
}

function knots(min,max,start,end,divisions) {
  const step=(end-start)/divisions, axis=[min,max];
  for(let i=Math.floor((min-start)/step)+1;i<divisions;i++){
    const coordinate=start+i*step;
    if(coordinate>=max)break;
    axis.push(coordinate);
  }
  return axis;
}

function surveyBounds(w,n,e,s,offset) {
  const xs=knots(w,e,west,east,cols-1),ys=knots(n,s,north,south,rows-1);
  let min=Infinity,max=-Infinity;
  // A bilinear cell has no interior maximum/minimum. The clipped corners
  // bound it exactly, including narrow queries through a single grid square.
  for(const v of ys)for(const u of xs){
    const height=sample(u,v)+offset;
    min=Math.min(min,height);
    max=Math.max(max,height);
  }
  return {minimumMeters:min,maximumMeters:max};
}

export function pasteurReliefTouches(evidence) {
  return evidence.some(entry=>entry.layer==='elevation'&&rasters.has(entry.tile));
}

/** Calibrate only the offset against the surrounding scene. Native datum
 * authority stays unresolved. Both raster tiles are required so streamed
 * cells fit the same survey, even when requests arrive in a different order. */
export function applyPasteurElevation(base,evidence) {
  if(base?.verticalReference!=='UNRESOLVED_DATUM_PREVIEW'||!base.heightBounds)return base;
  const tiles=new Map(evidence.filter(entry=>entry.layer==='elevation'&&rasters.has(entry.tile))
    .map(entry=>[entry.tile,entry.sha256]));
  if(tiles.size!==rasters.size)return base;
  const offsets=anchorSites.map((p,i)=>Number(base.heightAt(p))-sample(...anchors[i])).sort((a,b)=>a-b);
  const middle=offsets.length/2,offset=(offsets[middle-1]+offsets[middle])/2;
  const evidenceId=`pasteur-rge-alti/${survey.revision}/${[...tiles].sort().map(([,digest])=>digest).join('/')}`;
  return {...base,id:`${base.id}/${evidenceId}`,evidenceId,
    heightAt(position){
      const {longitudeRad,latitudeRad}=position;
      if(longitudeRad<=westRad||longitudeRad>=eastRad||latitudeRad<=southRad||latitudeRad>=northRad)
        return base.heightAt(position);
      const {u,v}=projectMercator(longitudeRad,latitudeRad);
      const measured=sample(u,v)+offset;
      if(inside(u,v,u,v,inner))return meters(measured);
      const distance=Math.min((u-west)*metersU,(east-u)*metersU,(v-north)*metersV,(south-v)*metersV);
      return meters(interpolate(Number(base.heightAt(position)),measured,smoothQuintic(distance/featherMeters)));
    },
    heightBounds(w,n,e,s){
      if(e<=west||w>=east||s<=north||n>=south)return base.heightBounds(w,n,e,s);
      if(inside(w,n,e,s,inner))return surveyBounds(w,n,e,s,offset);
      const native=base.heightBounds(w,n,e,s);
      const measured=surveyBounds(Math.max(w,west),Math.max(n,north),Math.min(e,east),Math.min(s,south),offset);
      // The seam is a convex blend, so the union encloses every blended point.
      return {minimumMeters:Math.min(native.minimumMeters,measured.minimumMeters),
        maximumMeters:Math.max(native.maximumMeters,measured.maximumMeters)};
    },
  };
}
