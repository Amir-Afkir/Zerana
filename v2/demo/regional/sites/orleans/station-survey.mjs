import { compileElevationSurvey, elevationSurveyTiles } from '../../../hydro/elevation-survey.mjs';
import { regionalMercator } from '../../contract.mjs';
import { fetchSurveyAsset } from '../../survey-download.mjs';

const ASSET = new URL('./catalog/orleans-station.json', import.meta.url);
export const stationSurveyBounds = [1.90330935355, 47.90660150454, 1.90748913399, 47.90935269464];
const [west, south, east, north] = stationSurveyBounds;
const affected = elevationSurveyTiles([...regionalMercator([west,north]), ...regionalMercator([east,south])]);
let loading;

export const STATION_OSM_CREDIT = '<a href="https://www.openstreetmap.org/copyright">© Contributeurs OpenStreetMap</a>';
export const stationReliefTouches = evidence => evidence.some(row => row.layer === 'elevation' && affected.has(row.tile));

export function loadStationSurvey() {
  return loading ??= fetchSurveyAsset(ASSET, document => ({
    stations: document.stations,
    elevation: compileElevationSurvey(document.elevation, {key:'orleans-station-lidar', featherMeters:28}),
  }));
}

export function preloadStationSurvey(context) {
  if (context.some(({z,x,y}) => affected.has(`15/${Math.floor(x/2**(z-15))}/${Math.floor(y/2**(z-15))}`)))
    void loadStationSurvey();
}

export async function applyStationElevation(source,evidence) {
  if (source.verticalReference !== 'UNRESOLVED_DATUM_PREVIEW' || !stationReliefTouches(evidence)) return source;
  return (await loadStationSurvey())?.elevation.apply(source,evidence) ?? source;
}
