import { LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { regionalMercator } from './contract.mjs';
import { coversSemoySurvey } from './roof-survey.mjs';

const lidarCredit='<a href="https://geoservices.ign.fr/cosia">© IGN · LiDAR HD et CoSIA</a>';
const semoyCredit='<a href="https://geoservices.ign.fr/cosia">© IGN · LiDAR HD, BD TOPO et CoSIA</a> · <a href="https://cadastre.data.gouv.fr/datasets/cadastre-etalab">Cadastre Etalab</a>';
const [pasteurWest,pasteurNorth]=regionalMercator([1.90968,47.90864]);
const [pasteurEast,pasteurSouth]=regionalMercator([1.91297,47.90571]);
const surveys=[
  {asset:new URL('./catalog/semoy-landscape.json',import.meta.url),revision:'ign-semoy-landscape-v2',
    credit:semoyCredit,covers:coversSemoySurvey},
  {asset:new URL('./catalog/pasteur-landscape.json',import.meta.url),revision:'ign-pasteur-landscape-v1',
    credit:lidarCredit,covers({z,x,y}){
      const n=2**z;
      return x/n<pasteurEast&&(x+1)/n>pasteurWest&&y/n<pasteurSouth&&(y+1)/n>pasteurNorth;
    }},
];
const loads=new Map();

export function compileLandscapeSurvey({version,bounds,width,height,runs,classes,plantOrigin,plants,hedges},{revision,credit}) {
  if(version!==2||!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||
    !Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width*height>750000||
    !Array.isArray(classes)||classes.length>127||typeof plants!=='string'||plants.length>88000||
    !Array.isArray(plantOrigin)||plantOrigin.length!==2||!plantOrigin.every(Number.isSafeInteger)||
    !Array.isArray(hedges)||hedges.length>768||typeof runs!=='string')throw new Error('LANDSCAPE_SURVEY_FORMAT');
  const [west,north,east,south]=bounds;
  if(east<=west||south<=north)throw new Error('LANDSCAPE_SURVEY_BOUNDS');
  const code=atob(runs), pixels=new Uint8Array(width*height);
  const palette=classes.map(name=>LAND_SURFACE_IDS[name]??0);
  let offset=0;
  if(code.length%2)throw new Error('LANDSCAPE_SURVEY_RUNS');
  for(let i=0;i<code.length;i+=2){
    const packed=code.charCodeAt(i+1), end=offset+code.charCodeAt(i)+1;
    if(end>pixels.length||(packed&127)>=palette.length)throw new Error('LANDSCAPE_SURVEY_RUNS');
    pixels.fill((packed&128)|palette[packed&127],offset,end);
    offset=end;
  }
  if(offset!==pixels.length)throw new Error('LANDSCAPE_SURVEY_RUNS');

  const spanU=east-west,spanV=south-north;
  const sample=(u,v)=>u>=west&&u<east&&v>=north&&v<south
    ? pixels[Math.floor((v-north)/spanV*height)*width+Math.floor((u-west)/spanU*width)]??0 : 0;
  const plantData=new DataView(Uint8Array.from(atob(plants),char=>char.charCodeAt(0)).buffer);
  if(plantData.byteLength%8)throw new Error('LANDSCAPE_SURVEY_PLANTS');
  const crowns=[];
  for(let i=0;i<plantData.byteLength;i+=8){
    const lon=plantOrigin[0]+plantData.getUint16(i,true),lat=plantOrigin[1]+plantData.getUint16(i+2,true);
    const heightMeters=plantData.getUint16(i+4,true)/10,radiusMeters=plantData.getUint8(i+6)/20;
    const code=plantData.getUint8(i+7),variant=code===1?'conifer':code===2?'scrub':'street';
    crowns.push({id:`ign-crown/${lon}/${lat}`,kind:'tree',coordinates:[regionalMercator([lon/1e6,lat/1e6])],
      heightMeters,radiusMeters,variant,surveyed:true});
  }
  const boundaries=hedges.map(([id,path,heightMeters,radiusMeters])=>{
    const estimated=id.startsWith('parcel/');
    return {id:`${estimated?'parcel-hedge':'ign-hedge'}/${id}`,kind:'hedge',
      coordinates:path.map(([lon,lat])=>regionalMercator([lon/1e6,lat/1e6])),heightMeters,radiusMeters,
      surveyed:estimated};
  });
  const features=[...crowns,...boundaries].map(feature=>{
    const u=feature.coordinates.map(point=>point[0]), v=feature.coordinates.map(point=>point[1]);
    return { feature,bounds:[Math.min(...u),Math.min(...v),Math.max(...u),Math.max(...v)] };
  });
  return {
    revision,credit,
    surfaces:(u,v)=>sample(u,v)&127,
    vegetationObserved:(u,v)=>(sample(u,v)&128)!==0,
    intersects({level,x,y}){
      const n=2**level;
      return x/n<east&&(x+1)/n>west&&y/n<south&&(y+1)/n>north;
    },
    featuresAt({level,x,y}){
      const n=2**level,west=x/n,east=(x+1)/n,north=y/n,south=(y+1)/n;
      return features.filter(({bounds:[w,t,e,b]})=>w<east&&e>=west&&t<south&&b>=north).map(row=>row.feature);
    },
  };
}

export function loadLandscapeSurvey({z,x,y}) {
  // Load early when the survey can enter any of the neighbouring sectors.
  const survey=surveys.find(({covers})=>[-1,0,1].some(dx=>[-1,0,1].some(dy=>covers({z,x:x+dx,y:y+dy}))));
  if(!survey)return null;
  if(!loads.has(survey.revision)){
    const pending=fetch(survey.asset,{signal:AbortSignal.timeout(2400)})
      .then(async response=>response.ok?compileLandscapeSurvey(await response.json(),survey):null)
      .catch(()=>null);
    loads.set(survey.revision,pending);
  }
  return loads.get(survey.revision);
}
