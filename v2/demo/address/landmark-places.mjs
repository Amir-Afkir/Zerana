import {haramPavingAt,LANDMARKS,makkahClockBaseAt,MAKKAH_HARAM,MAKKAH_HARAM_SITE,siteLocal,siteMercator} from '../../src/generation/landmarks/catalog.ts';
import {MERCATOR_MAX_LATITUDE_RAD,projectMercator,unprojectMercator} from '../../src/geo/mercator.ts';
import {cellId} from '../../src/geo/mercator-cell-scheme.ts';
import {degrees,toRadians} from '../../src/geo/units.ts';

function makkahArrival(x,z){
  const {longitudeRad,latitudeRad}=unprojectMercator(siteMercator(MAKKAH_HARAM_SITE,x,z));
  return [longitudeRad*180/Math.PI,latitudeRad*180/Math.PI];
}

// Walking arrivals and curated searches. Ordinary addresses still use the geocoder.
export const LANDMARK_PLACES={
  eiffel:{id:'Q243',arrival:[2.29765,48.8558],city:'Paris',label:'Tour Eiffel',names:['tour eiffel','tour eiffeil','eiffel tower']},
  colisee:{id:'Q10285',arrival:[12.49333,41.89063],city:'Rome',label:'Colisée',names:['colisee','colosseum','colosseo']},
  gizeh:{id:'Q37200',arrival:[31.13565,29.97915],city:'Gizeh',label:'Pyramides de Gizeh',names:['pyramides de gizeh','pyramides','giza pyramids']},
  makkah:{id:MAKKAH_HARAM_SITE.id,arrival:makkahArrival(MAKKAH_HARAM.gate.x,191),city:'La Mecque',label:'Masjid al-Haram',
    names:['la mecque','mecque','mecca','makkah','masjid al haram','al masjid al haram','grande mosquee de la mecque','مكة','مكة المكرمة','المسجد الحرام']},
  mataf:{id:MAKKAH_HARAM_SITE.id,arrival:makkahArrival(-17,31),city:'La Mecque',label:'Kaaba · Mataf',
    names:['kaaba','ka bah','mataf','kaaba mataf','الكعبة','الكعبة المشرفة','المطاف']},
};

export function landmarkDestination(place,lon,lat){
  if(place!=='custom')return LANDMARKS.find(s=>s.id===LANDMARK_PLACES[place]?.id);
  if(!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lon)>180)return;
  const latitude=toRadians(degrees(lat));
  if(Math.abs(latitude)>MERCATOR_MAX_LATITUDE_RAD)return;
  const {u,v}=projectMercator(toRadians(degrees(lon)),latitude);
  return LANDMARKS.find(site=>{
    if(site.form==='haram')return haramPavingAt(u,v);
    if(site.form==='clock-complex')return makkahClockBaseAt(u,v);
    const [x,z]=siteLocal(site,u,v), a=x/(site.width/2), b=z/(site.depth/2);
    return site.form==='amphitheatre' ? a*a+b*b<=1 : Math.abs(a)<=1 && Math.abs(b)<=1;
  });
}

export function landmarkArrival(site,lon,lat){
  if(site?.form==='fountain')return [1.91172,47.90743];
  if(site?.form==='haram'){
    const {u,v}=projectMercator(toRadians(degrees(lon)),toRadians(degrees(lat)));
    if(Math.hypot(...siteLocal(site,u,v))<18)return LANDMARK_PLACES.mataf.arrival;
  }
  return [lon,lat];
}

export function haramApproachCells(site,position,level){
  if(site?.form!=='haram')return [];
  const {u,v}=projectMercator(position.longitudeRad,position.latitudeRad);
  const [x,z]=siteLocal(site,u,v),{gate,apron}=MAKKAH_HARAM;
  if(z<gate.z||z>apron[3]||Math.abs(x-gate.x)>gate.width/2-1)return [];
  // Level 21 can stage the gate within the same bounded initial patch.
  const end=level===21?gate.z-21:34,scale=2**level;
  const x0=Math.floor(siteMercator(site,x-.4,z).u*scale),x1=Math.floor(siteMercator(site,x+.4,z).u*scale);
  const from=Math.floor(siteMercator(site,x,z+.4).v*scale),to=Math.floor(siteMercator(site,x,end-.4).v*scale);
  const cells=[];
  for(let y=from;y>=to;y--)for(let column=x0;column<=x1;column++)cells.push(cellId(level,column,y));
  return cells;
}

export function findLandmarkPlace(query){
  const words=query.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[.,·-]+/g,' ').trim().replace(/\s+/g,' ');
  if(['manhattan','new york','new york city','nyc','flatiron','flatiron district','flatiron building','manhattan new york'].includes(words)){
    return {label:'New York · Manhattan, Flatiron District',longitude:-73.989742,latitude:40.741560};
  }
  if(/^5 avenue anatole france (champ de mars )?75007 paris( france)?$/.test(words)){
    return {label:'Paris · Tour Eiffel',longitude:2.2945,latitude:48.8585};
  }
  for(const [preset,place] of Object.entries(LANDMARK_PLACES)){
    const city=place.city.toLowerCase();
    if(place.names.some(name=>words===name || words===city+' '+name || words===name+' '+city)){
      const [longitude,latitude]=place.arrival;
      return {preset,label:place.city+' · '+place.label,longitude,latitude};
    }
  }
  return null;
}
