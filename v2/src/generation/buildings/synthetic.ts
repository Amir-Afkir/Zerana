import { geodeticRadians } from '../../geo/geodetic.js';
import type { GeodeticPosition } from '../../geo/geodetic.js';
import { projectMercator, unprojectMercator } from '../../geo/mercator.js';
import type { WorldCellId } from '../../geo/cell-scheme.js';
import { metricAt } from '../roads/footprint.js';
import { DEFAULT_ROAD_WIDTHS } from '../roads/surface-style.js';
import { ROAD_SIDEWALK_WIDTH_METERS } from '../roads/street-layout.js';
import type { StreetCrossingPoint } from '../roads/street-layout.js';
import { buildingSeed } from './model.js';
import type { BuildingFootprint } from './model.js';

export const DISTRICT_GRID = Object.freeze({ sourceLevel: 16, extent: 4096, step: 512, arterialStep: 2048 });
export const DISTRICT_SCENERY_LEVEL = DISTRICT_GRID.sourceLevel + 1;
const { sourceLevel, extent, step, arterialStep } = DISTRICT_GRID;
const period = extent * 2 ** sourceLevel;

export function syntheticDistrictRoadLines(): ReadonlyArray<{
  readonly lines: readonly (readonly (readonly [number, number])[])[];
  readonly primary: boolean;
}> {
  const roads = [];
  for (let q = 0; q < extent; q += step) {
    const primary = q % arterialStep === 0;
    roads.push({ primary, lines: [[[-step, q], [extent + step, q]]] as const });
    roads.push({ primary, lines: [[[q, -step], [q, extent + step]]] as const });
  }
  return roads;
}

/** Arterial junctions have a crossing on each approach beyond the curb return. */
export function syntheticDistrictCrossings(id: WorldCellId): StreetCrossingPoint[] {
  const cell=period/2**id.level;
  const first=(i:number)=>Math.floor(i*cell/step)*step;
  const last=(i:number)=>Math.ceil((i+1)*cell/step)*step;
  const crossingOffset=(axis:number)=>{
    const width=axis%arterialStep===0 ? DEFAULT_ROAD_WIDTHS.PRIMARY! : DEFAULT_ROAD_WIDTHS.STREET!;
    return width/2+ROAD_SIDEWALK_WIDTH_METERS+1.6;
  };
  const crossings: StreetCrossingPoint[]=[];
  for(let y=Math.max(step,first(id.y));y<=Math.min(period-step,last(id.y));y+=step) {
    for(let x=first(id.x);x<=last(id.x);x+=step) {
      if(x%arterialStep!==0 && y%arterialStep!==0) continue;
      const u=x/period,v=y/period;
      const [east,south]=metricAt([u,v]);
      for(const sign of [-1,1]) {
        crossings.push({u:u+sign*crossingOffset(x)/east,v},
          {u,v:v+sign*crossingOffset(y)/south});
      }
    }
  }
  return crossings;
}

/** A location in the street grid for the explicit district walk-through. */
export function syntheticDistrictStreetStart(position: GeodeticPosition): GeodeticPosition {
  const {u, v} = projectMercator(position.longitudeRad, position.latitudeRad);
  const x = Math.floor(u * period / step) * step + .38 * step;
  const y = Math.min(period - step, Math.max(0, Math.round(v * period / step) * step));
  const p = unprojectMercator({ u: x / period, v: y / period });
  return geodeticRadians(p.longitudeRad, p.latitudeRad, position.ellipsoidHeightMeters);
}

interface DistrictLot {
  readonly key: string;
  readonly vacant: boolean;
  readonly corner: boolean;
  readonly primary: boolean;
  readonly southSide: boolean;
  readonly seed: number;
  readonly outer: BuildingFootprint['outer'];
}

/** Buildings and gardens share a parcel plan with one owner per centre. */
function districtLots(id: WorldCellId): DistrictLot[] {
  if (id.level < 17) return [];
  const cell = period / 2 ** id.level;
  const x0 = id.x * cell, x1 = (id.x + 1) * cell, y0 = id.y * cell, y1 = (id.y + 1) * cell;
  const out: DistrictLot[] = [];
  for (let y = Math.floor(y0 / step) * step; y < y1; y += step) {
    const [east, south] = metricAt([(id.x + .5) / 2 ** id.level, (y + step / 2) / period]);
    const eastPerUnit = east / period, southPerUnit = south / period;
    if (step * eastPerUnit < 25 || step * southPerUnit < 26) continue;
    const setback = (axis: number): number => axis % arterialStep === 0 ? 10 : 7;
    const depth = Math.min(step * .23, 14 / southPerUnit);
    for (let x = Math.floor(x0 / step) * step; x < x1; x += step) {
      const left = x + setback(x) / eastPerUnit, right = x + step - setback(x + step) / eastPerUnit;
      const usable = right - left, slots = Math.min(6, Math.floor(usable * eastPerUnit / 7));
      if (slots < 1) continue;
      const lot = usable / slots;
      for (const southSide of [false, true]) {
        const axis = southSide ? y + step : y;
        const front = axis + (southSide ? -1 : 1) * setback(axis) / southPerUnit;
        for (let slot = 0; slot < slots; slot++) {
          const stable = `${x / step}/${y / step}/${southSide ? 1 : 0}/${slot}`;
          const key = `zerana-synthetic-district/v1/${stable}`;
          const seed = buildingSeed(key);
          const w = lot * (.72 + .17 * ((seed >>> 8) % 11) / 10);
          const d = depth * (.65 + .32 * ((seed >>> 12) % 11) / 10);
          const a = left + slot * lot + (lot - w) / 2;
          const b = a + w;
          const c = southSide ? front - d : front, e = c + d;
          if ((a + b) / 2 < x0 || (a + b) / 2 >= x1 || (c + e) / 2 < y0 || (c + e) / 2 >= y1) continue;
          out.push({ key,seed,vacant:seed%13===0,corner:slot===0||slot===slots-1,primary:axis%arterialStep===0,southSide,
            outer:[[a/period,c/period],[b/period,c/period],[b/period,e/period],[a/period,e/period]] });
        }
      }
    }
  }
  return out;
}

export function syntheticBuildingFootprints(id: WorldCellId): readonly BuildingFootprint[] {
  return districtLots(id).filter(lot=>!lot.vacant).map(({key,seed,corner,primary,southSide,outer})=>{
    const retail=corner&&(primary||seed%3===0);
    const levels=2+(seed>>>16)%(corner?3:2);
    return {
      id:key,sourceKey:'zerana-synthetic-district/v1',
      kind:retail?'commercial':'residential',use:retail?'mixed':'residential',
      typology:retail||levels>=3?'apartment':'terraced',groundFloorUse:retail?'retail':'residential',
      outer,holes:[],heightMeters:null,levels,entryEdge:southSide?2:0,
    };
  });
}

export function syntheticDistrictGardens(id: WorldCellId): readonly DistrictLot[] {
  return districtLots(id).filter(lot=>lot.vacant);
}
