import type { BridgeStructuralStyle,RoadAttributes,RoadCategory } from '../../generation/roads/model.js';

function text(v:unknown):string { return typeof v==='string'?v.slice(0,96):''; }
const namedStyles:readonly (readonly [BridgeStructuralStyle,RegExp])[]=[
  ['lift',/\b(?:pont levant|vertical lift bridge|lift bridge)\b/],
  ['bascule',/\b(?:pont basculant|bascule bridge)\b/],
  ['cable-stayed',/\b(?:pont a haubans|cable stayed bridge)\b/],
  ['suspension',/\b(?:pont suspendu|suspension bridge)\b/],
  ['arch',/\b(?:pont en arc|arch bridge)\b/],
  ['viaduct',/\b(?:viaduc|viaduct)\b/],
];
/** Streets v8 supplies the presence of a bridge and sometimes a descriptive
 * name. Optional OSM structural tags take precedence over name hints. */
export function normalizeBridgeStyle(p:Readonly<Record<string,unknown>>):BridgeStructuralStyle|undefined {
  const movable=p['bridge:movable'],style=p['bridge:structure'],bridge=p['bridge'];
  if(movable==='lift'||movable==='bascule')return movable;
  if(bridge==='viaduct')return 'viaduct';
  if(style==='beam'||style==='arch'||style==='cable-stayed'||style==='suspension')return style;
  if(bridge==='cable-stayed'||bridge==='suspension')return bridge;
  if(text(movable)||text(style))return undefined;
  const name=text(p['name']).toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[-‐‑–]+/g,' ').replace(/\s+/g,' ');
  return namedStyles.find(([,pattern])=>pattern.test(name))?.[0];
}

/** Preserve Streets v8 semantics and any recognized enrichment. Missing tags
 * stay unknown, including widths, elevations and routing rights. */
export function normalizeMapboxRoad(p:Readonly<Record<string,unknown>>):RoadAttributes|null {
  const c=text(p['class']),t=text(p['type']);
  if(['ferry','aerialway','golf'].includes(c))return null;
  const categories:Record<string,RoadCategory>={motorway:'MOTORWAY',motorway_link:'MOTORWAY',trunk:'TRUNK',trunk_link:'TRUNK',primary:'PRIMARY',primary_link:'PRIMARY',secondary:'SECONDARY',secondary_link:'SECONDARY',tertiary:'TERTIARY',tertiary_link:'TERTIARY',street:'STREET',street_limited:'STREET',service:'SERVICE',track:'TRACK',pedestrian:'PEDESTRIAN',construction:'CONSTRUCTION',major_rail:'RAILWAY',minor_rail:'RAILWAY',service_rail:'RAILWAY'};
  const paths:Record<string,RoadCategory>={cycleway:'CYCLEWAY',footway:'FOOTWAY',sidewalk:'FOOTWAY',crossing:'FOOTWAY',steps:'STEPS',path:'TRAIL',hiking:'TRAIL',trail:'TRAIL',bridleway:'TRAIL',mountain_bike:'TRAIL'};
  const category=c==='path'?(paths[t]??'UNKNOWN'):(categories[c]??'UNKNOWN');
  const s=p['structure'],bikeLane=p['bike_lane'],surface=p['surface'];
  const stoneSetts=typeof surface==='string'&&['sett','cobblestone','paving_stones'].includes(surface);
  const bridgeStyle=s==='bridge'?normalizeBridgeStyle(p):undefined;
  return Object.freeze({category,sourceClass:c,sourceType:t,
    structure:s==='none'?'ground':s==='bridge'||s==='tunnel'||s==='ford'?s:'unknown',
    layer:Number.isInteger(p['layer'])&&Math.abs(Number(p['layer']))<=100?Number(p['layer']):null,
    oneway:p['oneway']==='true'||p['oneway']===true?'forward':p['oneway']==='false'||p['oneway']===false?'both':'unknown',
    surface:surface==='paved'||stoneSetts?'paved':surface==='unpaved'?'unpaved':'unknown',
    access:p['access']==='restricted'?'restricted':'unknown',widthMeters:null,widthProvenance:'unknown',
    ...(c==='path'&&(t==='sidewalk'||t==='crossing')?{pedestrianRole:t}:{}),
    ...(stoneSetts&&(category==='PEDESTRIAN'||category==='FOOTWAY')?{pedestrianFinish:'stone-setts' as const}:{}),
    ...(bikeLane==='left'||bikeLane==='right'||bikeLane==='both'||bikeLane==='yes'||bikeLane==='no'?{bikeLane}:{}),
    ...(bridgeStyle?{bridgeStyle}:{})});
}
