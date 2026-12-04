import { projectMercator } from '../../geo/mercator.js';
import { degrees, toRadians } from '../../geo/units.js';
import { metricAt } from '../roads/footprint.js';
import { inRing } from '../hydro/conditioned-elevation.js';

type Form = 'tower' | 'amphitheatre' | 'pyramid' | 'haram' | 'clock-complex' | 'fountain' | 'barge';
function site(id:string,name:string,form:Form,lon:number,lat:number,width:number,depth:number,height:number,
  rotation:number,baseEstimate:number) {
  const {u,v}=projectMercator(toRadians(degrees(lon)),toRadians(degrees(lat)));
  const [mx,mz]=metricAt([u,v]);
  return {id,name,form,lon,lat,width,depth,height,rotation,baseEstimate,u,v,mx,mz};
}

// Local metres east and south of the Kaaba. The model uses a simplified site
// plan anchored to the Kaaba and the position of the southern entrance.
export const MAKKAH_HARAM = {
  bounds:[-220,-340,205,175],
  outline:[[-218,-250],[-154,-331],[58,-333],[109,-301],[109,-201],[151,-201],[176,-140],[176,52],
    [155,119],[96,162],[14,175],[-78,175],[-154,163],[-220,145],[-220,54],[-172,-21],[-218,-110]],
  apron:[-58,152,-12,198],
  gate:{x:-35,z:161.5,width:12},
  kaaba:{width:10.18,depth:12.04,height:13,rotation:Math.PI*.2},
  matafRadius:60,
} as const;
export const MAKKAH_HARAM_SITE = site('Q428858','Masjid al-Haram','haram',39.8261756249,21.4224978703,440,680,139,0,300);
export const MAKKAH_CLOCK_SITE = site('Q189476','Abraj Al Bait','clock-complex',39.82556896,21.41818134,360,340,601,0,308);
export const PASTEUR_FOUNTAIN_SITE = site('Q56795354','La Source humaine','fountain',
  1.911884,47.907866,10.4,8.6,5.9,-.21,111.42);
// The municipality records the 27.68 × 2.64 m hull. The IGN aerial image
// locates the berth in front of the Salle du Canal, stern to the northwest.
export const COMBLEUX_SUAVE_SITE = site('combleux-le-suave','Le Suave','barge',
  1.986672294,47.899428037,2.64,27.68,3.56,1.005,0);
export const SUAVE_HULL = [
  [-13.84,.32,.27],[-13.73,.63,.24],[-13.49,.94,.18],[-13.07,1.16,.11],[-12.48,1.27,.06],[-11.55,1.32,0],
  [10.78,1.32,0],[11.68,1.26,.04],[12.52,1.11,.09],[13.17,.88,.14],[13.62,.52,.21],[13.84,.18,.24],
] as const;
export const MAKKAH_CLOCK_TOWERS = [
  {x:0,z:0,width:74,depth:76,height:601},
  {x:-129,z:-29,width:56,depth:60,height:232},
  {x:-61,z:-12,width:52,depth:54,height:279},
  {x:-58,z:-139,width:50,depth:58,height:232},
  {x:55,z:-132,width:50,depth:58,height:232},
  {x:79,z:-8,width:52,depth:54,height:276},
  {x:148,z:-21,width:56,depth:60,height:232},
] as const;
// Width and depth are ground dimensions in metres. Base estimates are only
// used for the distant preview until terrain beside the monument is sampled.
export const LANDMARKS = [
  site('Q243','Tour Eiffel','tower',2.29450,48.85826,125,125,330,Math.PI/4,33),
  site('Q10285','Colisée','amphitheatre',12.49223,41.89021,189,156,48,-.53,22),
  site('Q37200','Pyramide de Khéops','pyramid',31.13420,29.97920,230.33,230.33,138.5,0,60),
  site('Q208358','Pyramide de Khéphren','pyramid',31.13081,29.97598,215.25,215.25,136.4,0,72),
  site('Q238623','Pyramide de Mykérinos','pyramid',31.12830,29.97250,102.2,104.6,61,0,75),
  MAKKAH_HARAM_SITE,
  MAKKAH_CLOCK_SITE,
  PASTEUR_FOUNTAIN_SITE,
] as const;
export const RENDERED_LANDMARKS = [...LANDMARKS, COMBLEUX_SUAVE_SITE] as const;
export type Landmark=typeof RENDERED_LANDMARKS[number];

export const EIFFEL_FOOTING = { offset:52.5, halfSpan:10, height:2 } as const;
export const EIFFEL_FIRST_DECK = { height:57, halfSpan:34.5 } as const;

export function siteLocal(site:Landmark,u:number,v:number):readonly [number,number] {
  const x=(u-site.u)*site.mx,z=(v-site.v)*site.mz;
  const c=Math.cos(site.rotation),s=Math.sin(site.rotation);
  return [c*x-s*z,s*x+c*z];
}

export function siteMercator(site:Landmark,x:number,z:number):{u:number;v:number} {
  const c=Math.cos(site.rotation),s=Math.sin(site.rotation);
  return {u:site.u+(c*x+s*z)/site.mx,v:site.v+(-s*x+c*z)/site.mz};
}

export function nearMakkah(u:number,v:number,radius:number):boolean {
  const {u:originU,v:originV,mx,mz}=MAKKAH_HARAM_SITE;
  return ((u-originU)*mx)**2+((v-originV)*mz)**2<=radius**2;
}

export function haramPavingAt(u:number,v:number):boolean {
  if(!nearMakkah(u,v,430))return false;
  const [x,z]=siteLocal(MAKKAH_HARAM_SITE,u,v);
  const [west,north,east,south]=MAKKAH_HARAM.apron;
  return inRing([x,z],MAKKAH_HARAM.outline)||x>=west&&x<=east&&z>=north&&z<=south;
}

export function makkahClockBaseAt(u:number,v:number):boolean {
  if(!nearMakkah(u,v,700))return false;
  const [x,z]=siteLocal(MAKKAH_CLOCK_SITE,u,v);
  return MAKKAH_CLOCK_TOWERS.some(tower=>Math.abs(tower.x-x)<=tower.width/2&&Math.abs(tower.z-z)<=tower.depth/2);
}

