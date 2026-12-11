import { compileElevationSurvey, elevationSurveyTiles } from '../../../hydro/elevation-survey.mjs';
import { metricAt } from '../../../../src/generation/roads/footprint.ts';
import { value } from '../../../../src/generation/roads/exact.ts';
import { regionalMercator } from '../../contract.mjs';
import { fetchSurveyAsset } from '../../survey-download.mjs';

const KEY = 'saint-vincent-lidar';
const ASSET = new URL('./catalog/saint-vincent-lidar.json', import.meta.url);
const tiles = elevationSurveyTiles([...regionalMercator([1.91392,47.91331]), ...regionalMercator([1.91686,47.91144])]);
const MATCH_METERS = .85;
let loading;

export const SAINT_VINCENT_ELEVATION_CREDIT = '<a href="https://geoservices.ign.fr/lidarhd">© IGN · LiDAR HD</a>';
export const saintVincentReliefTouches = evidence => evidence.some(({layer,tile}) => layer === 'elevation' && tiles.has(tile));

function loadSurvey() {
  return loading ??= fetchSurveyAsset(ASSET, document => ({
    elevation: compileElevationSurvey(document, {key:KEY, featherMeters:22}),
    decks: document.bridges.map(({id,category,matchPath,replacedFootways,sidewalks,stations,...deck}) => ({
      category, path:matchPath.map(regionalMercator), footways:replacedFootways.map(path => path.map(regionalMercator)),
      profile:{...deck,key:`${KEY}/${id}`,structuralStyle:'beam',markedRoadway:false,supports:[],
        ...(sidewalks?.length ? {sidewalkWidthsMeters:sidewalks} : {}),
        stations:stations.map(([lon,lat,heightMeters,distanceMeters]) => {
          const [u,v] = regionalMercator([lon,lat]);
          return {u,v,heightMeters,distanceMeters};
        })},
    })),
  }));
}

export function preloadSaintVincentSurvey(context) {
  if (context.some(({z,x,y}) => {
    const scale = 2 ** (z - 15);
    return tiles.has(`15/${Math.floor(x/scale)}/${Math.floor(y/scale)}`);
  })) void loadSurvey();
}

export async function applySaintVincentElevation(source,evidence) {
  if (!saintVincentReliefTouches(evidence)) return source;
  const survey = await loadSurvey();
  const measured = survey?.elevation.apply(source,evidence) ?? source;
  return measured === source ? source : {...measured,saintVincentDecks:survey.decks,
    saintVincentDatumOffsetMeters:measured.surveyDatumOffsetMeters};
}

function axisMatch(path) {
  const [u,v] = path[0], [east,south] = metricAt([u,v]);
  const local = ([x,y]) => [(x-u)*east,(y-v)*south];
  const points = path.map(local);
  const segments = points.slice(1).map(([x,y],i) => {
    const [a,b] = points[i];
    return [a,b,x-a,y-b];
  });
  const inside = ([x,y]) => segments.some(([a,b,dx,dy]) => {
    const t = Math.max(0,Math.min(1,((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy)));
    return Math.hypot(x-a-t*dx,y-b-t*dy) <= MATCH_METERS;
  });
  return {local,inside,joins:ends => [points[0],points.at(-1)].every(([x,y]) =>
    ends.some(([a,b]) => Math.hypot(x-a,y-b) <= MATCH_METERS))};
}

/** Use the surveyed deck only when both mapped ends exist in the source region. */
export function applySaintVincentBridgeSurvey(source,graph) {
  if (!source.saintVincentDecks) return {graph,profiles:[]};
  const edges = graph.edges.filter(edge => edge.attributes.structure === 'bridge' && edge.attributes.layer === 1);
  const ends = edge => [edge.a,edge.b].map(point => [value(point.u),value(point.v)]);
  const profiles = [], replaced = new Set();
  for (const {category,path,footways,profile} of source.saintVincentDecks) {
    const axis = axisMatch(path);
    const matches = edges.filter(edge => edge.attributes.category === category && ends(edge).map(axis.local).every(axis.inside));
    if (!axis.joins(matches.flatMap(edge => ends(edge).map(axis.local)))) continue;
    for (const edge of matches) replaced.add(edge.key);
    for (const path of footways) {
      const sidewalk = axisMatch(path);
      for (const edge of edges) if (['FOOTWAY','CYCLEWAY'].includes(edge.attributes.category) &&
        ends(edge).map(sidewalk.local).every(sidewalk.inside)) replaced.add(edge.key);
    }
    profiles.push({...profile,attributes:matches[0].attributes,stations:profile.stations.map(station => ({...station,
      heightMeters:station.heightMeters+source.saintVincentDatumOffsetMeters,
    }))});
  }
  return {graph:replaced.size ? {...graph,edges:graph.edges.filter(edge => !replaced.has(edge.key))} : graph,profiles};
}
