import { entranceWall } from './mapped-entrances.js';
import { BUILDING_LIMITS, validPublicEntrance } from './model.js';
import type { BuildingFootprint, BuildingPoint, BuildingVertex, PublicEntrance, PublicEntranceObservation } from './model.js';

export function planPublicEntrances(footprint: BuildingFootprint, outer: readonly BuildingPoint[],
  local: readonly BuildingVertex[], metric: BuildingPoint, blocked: readonly number[] = [],
  inferred: readonly PublicEntranceObservation[] = []): PublicEntrance[] {
  const mapped: PublicEntranceObservation[] = (footprint.mappedEntrances ?? [])
    .filter(marker => marker.kind === 'main' || marker.kind === 'yes')
    .map(marker => ({ id: `osm-${marker.id}`, position: marker.position, width: 1.45, authority: 'observed',
      ...(marker.kind === 'main' ? { primary: true } : {}) }));
  const candidates = [...(footprint.publicEntrances ?? []), ...mapped, ...inferred].filter(validPublicEntrance);
  candidates.sort((a,b) => Number(a.authority==='estimated')-Number(b.authority==='estimated') ||
    Number(!!b.primary)-Number(!!a.primary));

  const entrances: PublicEntrance[] = [];
  let preferred: PublicEntrance | undefined;
  for (const candidate of candidates) {
    if (entrances.length >= BUILDING_LIMITS.maxPublicEntrances) break;
    const match = entranceWall(candidate.position, outer, metric);
    if (!match || blocked.includes(match.edge)) continue;
    const {edge,fraction}=match;
    const [x,,z]=local[edge]!, [nextX,,nextZ]=local[(edge+1)%local.length]!;
    const length=Math.hypot(nextX-x,nextZ-z);
    const width=Math.min(candidate.width,2*(Math.min(fraction,1-fraction)*length-.16));
    if (width<.93||entrances.some(previous=>previous.id===candidate.id||previous.edge===edge&&
      Math.abs(previous.fraction-fraction)*length<(previous.width+width)/2+.24)) continue;
    const entrance={id:candidate.id,edge,fraction,width,authority:candidate.authority};
    entrances.push(entrance);
    if (candidate.primary) preferred??=entrance;
  }
  const primary=preferred??entrances[0];
  return entrances.map(entrance=>entrance===primary?{...entrance,primary:true}:entrance);
}
