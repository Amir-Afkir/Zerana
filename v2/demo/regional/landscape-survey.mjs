import { LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { regionalMercator } from './contract.mjs';
import { coversSemoySurvey } from './roof-survey.mjs';
import { fetchSurveyAsset } from './survey-download.mjs';

const lidarCredit='<a href="https://geoservices.ign.fr/cosia">© IGN · LiDAR HD et CoSIA</a>';
const lidarTopoCredit='<a href="https://geoservices.ign.fr/cosia">© IGN · LiDAR HD, BD TOPO et CoSIA</a>';
const semoyCredit=`${lidarTopoCredit} · <a href="https://cadastre.data.gouv.fr/datasets/cadastre-etalab">Cadastre Etalab</a>`;
const loireCredit='<a href="https://geoservices.ign.fr/cosia">© IGN · LiDAR HD, CoSIA, BD TOPO</a> · <a href="https://geoservices.ign.fr/bdortho">© IGN · BD ORTHO</a> · <a href="https://cadastre.data.gouv.fr/datasets/cadastre-etalab">Cadastre Etalab</a>';
const osmCredit='<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors · ODbL</a>';
function coversRectangle(northwest,southeast){
  const [west,north]=regionalMercator(northwest),[east,south]=regionalMercator(southeast);
  return ({z,x,y})=>{
    const n=2**z;
    return x/n<east&&(x+1)/n>west&&y/n<south&&(y+1)/n>north;
  };
}
const surveys=[
  {asset:new URL('./catalog/semoy-landscape.json',import.meta.url),revision:'ign-semoy-landscape-v2',
    credit:semoyCredit,covers:coversSemoySurvey},
  {asset:new URL('./catalog/pasteur-landscape.json',import.meta.url),revision:'ign-pasteur-landscape-v1',
    credit:lidarCredit,covers:coversRectangle([1.90968,47.90864],[1.91297,47.90571])},
  {asset:new URL('./catalog/loire-landscape.json',import.meta.url),revision:'ign-loire-orleans-landscape-v2',
    credit:loireCredit,covers:coversRectangle([1.9000,47.89885],[1.9142,47.89360])},
  {asset:new URL('./catalog/combleux-landscape.json',import.meta.url),revision:'ign-combleux-landscape-v1',
    credit:loireCredit,covers:coversRectangle([1.98232,47.90294],[1.99298,47.89570])},
  {asset:new URL('./catalog/bionne-landscape.json',import.meta.url),revision:'ign-bionne-landscape-v1',
    credit:lidarTopoCredit,covers:coversRectangle([1.98920,47.91426],[1.99586,47.90374])},
  {asset:new URL('./catalog/tetouan-osm-trees.json?no-inline',import.meta.url),revision:'osm-tetouan-trees-v1',
    credit:osmCredit,covers:coversRectangle([-5.37462,35.57046],[-5.37394,35.56990]),compile:compileMappedTrees},
];
const loads=new Map();
const FEATURE_LEVEL=16;
const FEATURE_SCALE=2**FEATURE_LEVEL;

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
    const variant=['street','conifer','scrub','woodland','scrub'][plantData.getUint8(i+7)]??'street';
    crowns.push({id:`ign-crown/${lon}/${lat}`,kind:'tree',coordinates:[regionalMercator([lon/1e6,lat/1e6])],
      heightMeters,radiusMeters,variant,surveyed:true});
  }
  const boundaries=hedges.map(([id,path,heightMeters,radiusMeters])=>{
    const estimated=id.startsWith('parcel/');
    return {id:`${estimated?'parcel-hedge':'ign-hedge'}/${id}`,kind:'hedge',
      coordinates:path.map(([lon,lat])=>regionalMercator([lon/1e6,lat/1e6])),heightMeters,radiusMeters,
      surveyed:estimated};
  });
  return compileFeatures([...crowns,...boundaries],bounds,{revision,credit},sample);
}

export function compileMappedTrees({version,bounds,trees},source){
  if(version!==1||!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isFinite)||
    !Array.isArray(trees)||trees.length>2048)throw Error('MAPPED_TREES_FORMAT');
  const [west,south,east,north]=bounds;
  if(west< -180||east>180||south< -85||north>85||west>=east||south>=north)throw Error('MAPPED_TREES_BOUNDS');
  const [u0,v0]=regionalMercator([west,north]),[u1,v1]=regionalMercator([east,south]);
  const variants=new Map([['palm','palm'],['needleleaved','conifer'],['broadleaved','street']]);
  const seen=new Set();
  const points=trees.map(([id,lon,lat,leafType])=>{
    if(!Number.isSafeInteger(id)||id<1||seen.has(id)||!Number.isFinite(lon)||!Number.isFinite(lat)||
      lon<west||lon>=east||lat<=south||lat>north||!variants.has(leafType))throw Error('MAPPED_TREE_POINT');
    seen.add(id);
    return {id:`osm-node/${id}`,kind:'tree',coordinates:[regionalMercator([lon,lat])],variant:variants.get(leafType)};
  });
  return compileFeatures(points,[u0,v0,u1,v1],source,()=>0);
}

function compileFeatures(entries,[west,north,east,south],{revision,credit},sample){
  const features=entries.map(feature=>{
    const u=feature.coordinates.map(point=>point[0]), v=feature.coordinates.map(point=>point[1]);
    return { feature,bounds:[Math.min(...u),Math.min(...v),Math.max(...u),Math.max(...v)] };
  });
  // Both the playable cells and the wider scenery query the same survey.
  // Keep the original order within each source tile, including hedges that straddle a seam.
  let featureTiles=new Map();
  for(const entry of features){
    const [west,north,east,south]=entry.bounds.map(value=>Math.floor(value*FEATURE_SCALE));
    const span=(east-west+1)*(south-north+1);
    if(!Number.isSafeInteger(span)||span>32||west<0||north<0||east>=FEATURE_SCALE||south>=FEATURE_SCALE){
      featureTiles=null;
      break;
    }
    for(let y=north;y<=south;y++)for(let x=west;x<=east;x++){
      const key=y*FEATURE_SCALE+x;
      const tile=featureTiles.get(key);
      if(tile)tile.push(entry);
      else featureTiles.set(key,[entry]);
    }
  }
  const intersects=({level,x,y})=>{
    const n=2**level;
    return x/n<east&&(x+1)/n>west&&y/n<south&&(y+1)/n>north;
  };
  return {
    revision,credit,
    intersects,
    revisionAt:id=>intersects(id)?revision:null,
    surfaces:(u,v)=>sample(u,v)&127,
    vegetationObserved:(u,v)=>(sample(u,v)&128)!==0,
    featuresAt({level,x,y}){
      const n=2**level,west=x/n,east=(x+1)/n,north=y/n,south=(y+1)/n;
      const sourceKey=Math.floor(north*FEATURE_SCALE)*FEATURE_SCALE+Math.floor(west*FEATURE_SCALE);
      const candidates=level<FEATURE_LEVEL||!featureTiles?features:featureTiles.get(sourceKey)??[];
      return candidates.filter(({bounds:[w,t,e,b]})=>w<east&&e>=west&&t<south&&b>=north).map(row=>row.feature);
    },
  };
}

function loadSurvey(survey){
  if(!loads.has(survey.revision)){
    const compile=survey.compile??compileLandscapeSurvey;
    loads.set(survey.revision,fetchSurveyAsset(survey.asset,document=>compile(document,survey)));
  }
  return loads.get(survey.revision);
}

function combineSurveys(parts){
  if(parts.length<2)return parts[0]??null;
  return {
    credit:[...new Set(parts.map(part=>part.credit))].join(' · '),
    revision:parts.map(part=>part.revision).join('+'),
    revisionAt:id=>parts.map(part=>part.revisionAt(id)).filter(Boolean).join('+')||null,
    intersects:id=>parts.some(part=>part.intersects(id)),
    surfaces:(u,v)=>parts.reduce((color,part)=>color||part.surfaces(u,v),0),
    vegetationObserved:(u,v)=>parts.some(part=>part.vegetationObserved(u,v)),
    featuresAt:id=>[...new Map(parts.flatMap(part=>part.featuresAt(id))
      .map(feature=>[feature.id,feature])).values()],
  };
}

export function loadLandscapeSurvey({z,x,y}) {
  // Neighbouring scenery must use the same surveys as the playable cells
  // that will later replace it, including where two survey areas are close.
  const nearby=surveys.filter(({covers})=>[-1,0,1].some(dx=>[-1,0,1].some(dy=>covers({z,x:x+dx,y:y+dy}))));
  if(!nearby.length)return null;
  if(nearby.length===1)return loadSurvey(nearby[0]);
  const key=nearby.map(survey=>survey.revision).join('+');
  if(!loads.has(key))loads.set(key,Promise.all(nearby.map(loadSurvey)).then(parts=>combineSurveys(parts.filter(Boolean))));
  return loads.get(key);
}
