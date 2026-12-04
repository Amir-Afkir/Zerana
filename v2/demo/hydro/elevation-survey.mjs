import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { meters } from '../../src/geo/units.ts';
import { metricFactors, smoothQuintic } from '../../src/generation/hydro/conditioned-elevation.ts';
import { regionalMercator } from '../regional/contract.mjs';

const scale=2**15;
const tileAt=(u,v)=>`15/${Math.floor(u*scale)}/${Math.floor(v*scale)}`;
const interpolate=(a,b,t)=>a+(b-a)*t;
const inside=(w,n,e,s,box)=>w>=box[0]&&n>=box[1]&&e<=box[2]&&s<=box[3];

export function elevationSurveyTiles([west,north,east,south]){
  const tiles=new Set();
  for(let y=Math.floor(north*scale);y<=Math.floor(south*scale);y++)
    for(let x=Math.floor(west*scale);x<=Math.floor(east*scale);x++)tiles.add(`15/${x}/${y}`);
  return tiles;
}

function knots(min,max,start,end,divisions){
  const step=(end-start)/divisions,axis=[min,max];
  for(let i=Math.floor((min-start)/step)+1;i<divisions;i++){
    const coordinate=start+i*step;
    if(coordinate>=max)break;
    axis.push(coordinate);
  }
  return axis;
}

function decodePredictiveGrid(encoded,cols,rows){
  const bytes=atob(encoded),grid=new Int16Array(cols*rows);
  let offset=0;
  for(let i=0;i<grid.length;i++){
    if(offset>=bytes.length)throw new Error('ELEVATION_SURVEY_FORMAT');
    const code=bytes.charCodeAt(offset++);
    let height;
    if(code===128){
      if(offset+2>bytes.length)throw new Error('ELEVATION_SURVEY_FORMAT');
      const centimeters=bytes.charCodeAt(offset++)|(bytes.charCodeAt(offset++)<<8);
      height=(centimeters<<16)>>16;
    }else{
      // Predict from the previous column and row. Escape values carry an
      // absolute Int16 sample so steep breaks retain centimetre precision.
      const firstColumn=i%cols===0;
      const left=firstColumn?0:grid[i-1],above=i<cols?0:grid[i-cols];
      const diagonal=firstColumn||i<cols?0:grid[i-cols-1];
      height=left+above-diagonal+((code<<24)>>24);
    }
    if(height< -32768||height>32767)throw new Error('ELEVATION_SURVEY_FORMAT');
    grid[i]=height;
  }
  if(offset!==bytes.length)throw new Error('ELEVATION_SURVEY_FORMAT');
  return grid;
}

export function compileElevationSurvey(survey,{key,featherMeters}){
  const [westLongitude,southLatitude,eastLongitude,northLatitude]=survey.bounds;
  const [west,north]=regionalMercator([westLongitude,northLatitude]);
  const [east,south]=regionalMercator([eastLongitude,southLatitude]);
  const [westRad,southRad,eastRad,northRad]=survey.bounds.map(angle=>angle*Math.PI/180);
  const [metersU,metersV]=metricFactors((north+south)/2);
  const inner=[west+featherMeters/metersU,north+featherMeters/metersV,
    east-featherMeters/metersU,south-featherMeters/metersV];
  const {cols,rows,centimeters,predictiveCentimeters,baseHeightMeters,revision}=survey;
  if(!(east>west&&south>north)||!Number.isInteger(cols)||!Number.isInteger(rows)||
    cols<2||rows<2||cols*rows>100000||!Number.isFinite(baseHeightMeters))
    throw new Error('ELEVATION_SURVEY_FORMAT');
  let grid;
  if(typeof predictiveCentimeters==='string'){
    grid=decodePredictiveGrid(predictiveCentimeters,cols,rows);
  }else if(typeof centimeters==='string'){
    const bytes=Uint8Array.from(atob(centimeters),c=>c.charCodeAt(0));
    if(bytes.length!==cols*rows*2)throw new Error('ELEVATION_SURVEY_FORMAT');
    const view=new DataView(bytes.buffer);
    grid=Int16Array.from({length:cols*rows},(_,i)=>view.getInt16(i*2,true));
  }else{
    if(centimeters.length!==rows||centimeters.some(row=>row.length!==cols||!row.every(Number.isFinite)))
      throw new Error('ELEVATION_SURVEY_FORMAT');
    grid=centimeters.flat();
  }
  const anchors=survey.calibration?.map(regionalMercator)??Array.from({length:5},(_,i)=>i/4).flatMap(t=>[
    [interpolate(west,east,t),north],[interpolate(west,east,t),south],
    ...(t>0&&t<1?[[west,interpolate(north,south,t)],[east,interpolate(north,south,t)]]:[]),
  ]);
  if(anchors.length<2||anchors.some(([u,v])=>!inside(u,v,u,v,[west,north,east,south])))
    throw new Error('ELEVATION_SURVEY_CALIBRATION');
  const samples=anchors.map(([u,v])=>{
    const {longitudeRad,latitudeRad}=unprojectMercator({u,v});
    return geodeticRadians(longitudeRad,latitudeRad,meters(0));
  });
  const calibrationTiles=new Set(survey.calibration ? anchors.map(([u,v])=>tileAt(u,v)) :
    [tileAt(west,north),tileAt(east,south)]);
  const affected=elevationSurveyTiles([west,north,east,south]);
  const touches=evidence=>evidence.some(row=>row.layer==='elevation'&&affected.has(row.tile));

  function sample(u,v){
    const x=(u-west)/(east-west)*(cols-1),y=(v-north)/(south-north)*(rows-1);
    const c=Math.max(0,Math.min(cols-2,Math.floor(x))),r=Math.max(0,Math.min(rows-2,Math.floor(y)));
    const i=r*cols+c;
    const top=interpolate(grid[i],grid[i+1],x-c),bottom=interpolate(grid[i+cols],grid[i+cols+1],x-c);
    return baseHeightMeters+interpolate(top,bottom,y-r)/100;
  }

  function surveyBounds(w,n,e,s,offset){
    const xs=knots(w,e,west,east,cols-1),ys=knots(n,s,north,south,rows-1);
    let min=Infinity,max=-Infinity;
    // The clipped corners of bilinear cells bound the entire measured patch.
    for(const v of ys)for(const u of xs){
      const height=sample(u,v)+offset;
      min=Math.min(min,height);max=Math.max(max,height);
    }
    return {minimumMeters:min,maximumMeters:max};
  }

  function apply(base,evidence){
    if(base?.verticalReference!=='UNRESOLVED_DATUM_PREVIEW'||!base.heightBounds||!touches(evidence))return base;
    const tiles=new Map(evidence.filter(row=>row.layer==='elevation'&&calibrationTiles.has(row.tile))
      .map(row=>[row.tile,row.sha256]));
    if(tiles.size!==calibrationTiles.size)return base;
    // Match the native scene's offset without changing its datum authority.
    // Every region uses the same terrain observations and calibration reads.
    const offsets=samples.map((p,i)=>Number(base.heightAt(p))-sample(...anchors[i])).sort((a,b)=>a-b);
    const middle=(offsets.length-1)/2,offset=(offsets[Math.floor(middle)]+offsets[Math.ceil(middle)])/2;
    const evidenceId=`${key}/${revision}/${[...tiles].sort().map(([,digest])=>digest).join('/')}`;
    return {...base,id:`${base.id}/${evidenceId}`,evidenceId,surveyDatumOffsetMeters:offset,
      heightAt(position){
        const {longitudeRad,latitudeRad}=position;
        if(longitudeRad<=westRad||longitudeRad>=eastRad||latitudeRad<=southRad||latitudeRad>=northRad)
          return base.heightAt(position);
        const {u,v}=projectMercator(longitudeRad,latitudeRad),measured=sample(u,v)+offset;
        if(inside(u,v,u,v,inner))return meters(measured);
        const distance=Math.min((u-west)*metersU,(east-u)*metersU,(v-north)*metersV,(south-v)*metersV);
        return meters(interpolate(Number(base.heightAt(position)),measured,smoothQuintic(distance/featherMeters)));
      },
      heightBounds(w,n,e,s){
        if(e<=west||w>=east||s<=north||n>=south)return base.heightBounds(w,n,e,s);
        if(inside(w,n,e,s,inner))return surveyBounds(w,n,e,s,offset);
        const native=base.heightBounds(w,n,e,s);
        const measured=surveyBounds(Math.max(w,west),Math.max(n,north),Math.min(e,east),Math.min(s,south),offset);
        // The seam is a convex blend and stays inside the union of both envelopes.
        return {minimumMeters:Math.min(native.minimumMeters,measured.minimumMeters),
          maximumMeters:Math.max(native.maximumMeters,measured.maximumMeters)};
      },
    };
  }
  return {touches,apply};
}
