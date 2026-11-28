import * as THREE from 'three';
import earcut from 'earcut';
import { BUILDING_LIMITS, BUILDING_USE_COLORS, buildingSeed } from '../../src/generation/buildings/model.ts';
import { pitchedRoofFrame, roofDownhill } from '../../src/generation/buildings/roof.ts';

const MAX_DETAILED_BAYS = 120;
const MAX_BAYS_PER_EDGE = 10;
const MIN_EDGE_METERS = 0.15;
const FINISH = { smooth: 0, plaster: 1, stone: 2, tile: 3, gravel: 4, glass: 5, brick: 6,
  wood: 7, metal: 8, slate: 9, concrete: 10, shutter: 11 };
const SHOP_ACCENTS = [0x355754,0x783f3f,0x3d4d64,0x66634b,0x4f453d];

const ENTRANCE_DETAILS = {
  stoneFrame: { jamb: .16, head: .20, depth: .16, overhang: .18, finish: FINISH.stone },
  lintel: { jamb: 0, head: .14, depth: .13, overhang: .21, finish: FINISH.concrete },
  canopy: { jamb: 0, head: .13, depth: .63, overhang: .30, finish: FINISH.metal },
};

const FACADE_STYLES = {
  house: { bay: 2.8, width: 0.47, sill: 0.29, lintel: 0.75 },
  apartments: { bay: 2.45, width: 0.49, sill: 0.23, lintel: 0.79 },
  office: { bay: 2.9, width: 0.74, sill: 0.21, lintel: 0.82 },
  industrial: { bay: 5.6, width: 0.62, sill: 0.47, lintel: 0.73 },
  service: { bay: 4.6, width: 0.35, sill: 0.53, lintel: 0.76 },
  civic: { bay: 3.25, width: 0.41, sill: 0.18, lintel: 0.86, entrance: ENTRANCE_DETAILS.stoneFrame },
  education: { bay: 3.55, width: 0.76, sill: 0.27, lintel: 0.82, entrance: ENTRANCE_DETAILS.lintel },
  healthcare: { bay: 2.8, width: 0.65, sill: 0.34, lintel: 0.75, entrance: ENTRANCE_DETAILS.canopy },
  religious: { bay: 4.15, width: 0.29, sill: 0.26, lintel: 0.87, entrance: ENTRANCE_DETAILS.stoneFrame },
  cultural: { bay: 4.1, width: 0.47, sill: 0.21, lintel: 0.84, entrance: ENTRANCE_DETAILS.stoneFrame },
  transport: { bay: 4.5, width: 0.73, sill: 0.16, lintel: 0.82, entrance: ENTRANCE_DETAILS.canopy },
  recreation: { bay: 4.8, width: 0.64, sill: 0.43, lintel: 0.76, entrance: ENTRANCE_DETAILS.canopy },
};

function facadeStyle(building) {
  const { typology, use, kind } = building;
  if (typology === 'garage' || typology === 'shed') return FACADE_STYLES.service;
  if (typology === 'office') return FACADE_STYLES.office;
  if (typology === 'place-of-worship') return FACADE_STYLES.religious;
  if (kind === 'civic' && use && Object.hasOwn(FACADE_STYLES,use)) return FACADE_STYLES[use];
  if (kind === 'industrial') return FACADE_STYLES.industrial;
  if (kind === 'civic' && use !== 'unknown') return FACADE_STYLES.civic;
  const apartment = typology === 'apartment' || typology === 'hotel' || (typology === 'unknown' && building.floors >= 3);
  return apartment ? FACADE_STYLES.apartments : FACADE_STYLES.house;
}

function area(ring) {
  return ring.reduce((sum, p, i) => {
    const next = ring[(i + 1) % ring.length];
    return sum + p[0] * next[2] - next[0] * p[2];
  }, 0) / 2;
}

function perimeterEdges(ring, exterior, entryEdge) {
  const reverse = (area(ring) > 0) !== exterior;
  return ring.map((point, index) => {
    const next = ring[(index + 1) % ring.length];
    const [a, b] = reverse ? [next, point] : [point, next];
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const length = Math.hypot(dx, dz);
    return { a, b, length, dx: dx / length, dz: dz / length,
      isEntrance: exterior && index === entryEdge, exterior };
  }).filter(edge => edge.length >= MIN_EDGE_METERS);
}

function fadedColor(hex, intensity = 1) {
  return new THREE.Color(hex).multiplyScalar(intensity);
}

function meshData() {
  const positions = [], normals = [], colors = [], indices = [], metricUvs = [], finishes = [];
  let roofX = 1, roofZ = 0;
  // A facade panel shares a hard normal across its four vertices. Adjacent
  // panels can also change material tint independently within the same draw.
  function polygon(points, color, finish = FINISH.smooth, isRoof = false) {
    const [a, b, c] = points;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-8) return;
    const offset = positions.length / 3;
    const horizontal = Math.hypot(nx, nz) || 1;
    const uX = isRoof ? roofX : -nz / horizontal;
    const uZ = isRoof ? roofZ : nx / horizontal;
    const normalX = nx / length, normalY = ny / length, normalZ = nz / length;
    for (const point of points) {
      const [x, y, z] = point;
      positions.push(x, y, z);
      normals.push(normalX, normalY, normalZ);
      colors.push(color.r, color.g, color.b);
      metricUvs.push(uX * x + uZ * z, isRoof ? roofX * z - roofZ * x : y);
      finishes.push(finish);
    }
    indices.push(offset, offset + 1, offset + 2);
    if (points.length === 4) indices.push(offset, offset + 2, offset + 3);
  }
  function top(a, b, c, color, finish) {
    const cross = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (cross < 0) polygon([a, c, b], color, finish, true);
    else polygon([a, b, c], color, finish, true);
  }
  function setRoofAxis(a, b) {
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const length = Math.hypot(dx, dz) || 1;
    roofX = dx / length;
    roofZ = dz / length;
  }
  return { positions, normals, colors, indices, metricUvs, finishes, polygon, top, setRoofAxis };
}

function wallPoint(edge, distance, height, offset = 0) {
  return [edge.a[0] + distance * edge.dx + offset * edge.dz,
    height, edge.a[2] + distance * edge.dz - offset * edge.dx];
}

function wall(data, edge, start, end, low, high, color, offset = 0, finish = FINISH.smooth) {
  if (end - start < 0.001 || high - low < 0.001) return;
  data.polygon([wallPoint(edge, start, low, offset), wallPoint(edge, start, high, offset),
    wallPoint(edge, end, high, offset), wallPoint(edge, end, low, offset)], color, finish);
}

function buildFoundation(data, edge, baseY, color) {
  const bottomA = Math.min(baseY, edge.a[1] - 0.12);
  const bottomB = Math.min(baseY, edge.b[1] - 0.12);
  const a = wallPoint(edge, 0, bottomA), b = wallPoint(edge, edge.length, bottomB);
  const topA = wallPoint(edge, 0, baseY), topB = wallPoint(edge, edge.length, baseY);
  // Triangles keep the foundation attached when only one end of this edge is downhill.
  data.polygon([a, topA, topB], color, FINISH.stone);
  data.polygon([a, topB, b], color, FINISH.stone);
}

function opening(data, edge, left, right, low, high, palette, type, variant) {
  const glazedEntry = type === 'shop' || type === 'public';
  const depth = glazedEntry ? 0.075 : 0.13;
  const point = (s, y, offset = 0) => wallPoint(edge, s, y, offset);
  const a = point(left, low), b = point(left, high), c = point(right, high), d = point(right, low);
  const e = point(left, low, -depth), f = point(left, high, -depth);
  const g = point(right, high, -depth), h = point(right, low, -depth);
  data.polygon([a, b, f, e], palette.reveal);
  data.polygon([d, h, g, c], palette.reveal);
  data.polygon([a, e, h, d], palette.trim);
  data.polygon([b, c, g, f], palette.reveal);

  if (type === 'loading') {
    wall(data, edge, left, right, low, high, palette.frame, -depth);
    wall(data, edge, left + .075, right - .075, low, high - .085, palette.shutter, -depth + .008, FINISH.shutter);
    return;
  }
  const frame = glazedEntry ? 0.045 : 0.065;
  const glazing = high - low;
  const tint = palette.glass.clone().multiplyScalar(0.78 + 0.28 * variant);
  const topTint = tint.clone().multiplyScalar(1.35);
  const divider = low + glazing * (type === 'door' ? 0.50 : 0.62);
  const frameColor = type === 'door' ? palette.door : palette.frame;
  wall(data, edge, left, right, low, high, frameColor, -depth);
  wall(data, edge, left + frame, right - frame, low + frame, divider,
    type === 'door' ? palette.door : tint, -depth + 0.008, type === 'door' ? FINISH.smooth : FINISH.glass);
  wall(data, edge, left + frame, right - frame, divider + frame * 0.72, high - frame, topTint, -depth + 0.008, FINISH.glass);
  if (type !== 'door' && right - left >= 0.9) {
    const mid = (left + right) / 2;
    wall(data, edge, mid - frame * 0.33, mid + frame * 0.33, low + frame, high - frame, frameColor, -depth + 0.013);
  }
  if (type === 'window') {
    const ledgeStart = Math.max(0, left - 0.05), ledgeEnd = Math.min(edge.length, right + 0.05);
    wall(data, edge, ledgeStart, ledgeEnd, low - 0.065, low, palette.trim, 0.065);
    data.polygon([point(ledgeStart, low, 0.065), point(ledgeStart, low),
      point(ledgeEnd, low), point(ledgeEnd, low, 0.065)], palette.trim);
  }
}

function storeThreshold(data, edge, left, right, low, color) {
  const t = (left + right) / (2 * edge.length);
  const ground = edge.a[1] + (edge.b[1] - edge.a[1]) * t;
  const rise = low - ground;
  if (rise < .09 || rise > .36) return;
  const a = wallPoint(edge, left, low), b = wallPoint(edge, left, low, .28);
  const c = wallPoint(edge, right, low, .28), d = wallPoint(edge, right, low);
  data.top(a,b,c,color,FINISH.stone);
  data.top(a,c,d,color,FINISH.stone);
  wall(data,edge,left,right,ground-.045,low,color,.28,FINISH.stone);
  const leftBottom = wallPoint(edge,left,ground-.045,.28), rightBottom = wallPoint(edge,right,ground-.045,.28);
  const leftBack = wallPoint(edge,left,ground-.045), rightBack = wallPoint(edge,right,ground-.045);
  data.polygon([leftBack,a,b,leftBottom],color,FINISH.stone);
  data.polygon([rightBottom,c,d,rightBack],color,FINISH.stone);
}

function facadeBlock(data, edge, left, right, low, high, depth, color, finish) {
  const a = wallPoint(edge,left,low), b = wallPoint(edge,left,high);
  const c = wallPoint(edge,right,high), d = wallPoint(edge,right,low);
  const e = wallPoint(edge,left,low,depth), f = wallPoint(edge,left,high,depth);
  const g = wallPoint(edge,right,high,depth), h = wallPoint(edge,right,low,depth);
  for (const points of [[e,f,g,h],[a,b,f,e],[d,h,g,c],[b,c,g,f],[a,e,h,d]]) {
    data.polygon(points,color,finish);
  }
}

function entranceDetail(data, edge, left, right, bottom, top, maxHead, sideRoom, trim, detail) {
  const { jamb, head, overhang, depth, finish } = detail;
  const height = Math.min(head, maxHead - top - .06);
  const extra = Math.min(overhang, sideRoom);
  if (height < .06 || extra < .065) return;
  // Keep a deep canopy above the threshold. Low entrances use a shallow lintel.
  const projection = top - bottom > 2 ? depth : Math.min(.14,depth);
  facadeBlock(data, edge, left - extra,right + extra,top,top + height,projection,trim,finish);
  const side = Math.min(jamb,extra);
  if (side > .05) {
    facadeBlock(data,edge,left - side,left,bottom,top,projection,trim,finish);
    facadeBlock(data,edge,right,right + side,bottom,top,projection,trim,finish);
  }
}

function rowFacade(data, edge, low, high, bays, palette, building, floor, style) {
  const storey = high - low;
  const width = edge.length / bays;
  const groundFloor = building.groundFloorUse ?? (building.kind === 'commercial' ? 'retail' : 'unknown');
  const front = floor === 0 && edge.isEntrance;
  const seed = palette.seed;
  for (let bay = 0; bay < bays; bay++) {
    const start = bay * width, end = start + width;
    const entrance = front && bay === Math.floor(bays / 2);
    const shop = front && groundFloor === 'retail';
    const loading = entrance && ['loading','service'].includes(groundFloor) && width >= 2.1;
    const publicDoor = entrance && ['retail','office','lobby','public'].includes(groundFloor);
    const openingWidth = Math.min(width * (loading ? .84 : shop ? .85 : publicDoor ? .72 : entrance ? .59 : style.width),
      loading ? 5.2 : entrance && !shop ? 2.25 : 3.5);
    const left = start + (width - openingWidth) / 2;
    const right = left + openingWidth;
    const bottom = low + (entrance ? 0.035 : storey * (shop ? .10 : style.sill));
    const openingHeight = loading ? Math.min(5.2,storey * .86) : shop ? Math.min(3.5,storey * .72)
      : entrance ? Math.min(publicDoor ? 3.2 : 2.6,storey * .82) : storey * style.lintel;
    const top = low + openingHeight;
    const wallTint = floor === 0 ? palette.groundFloor : palette.wall;
    const finish = floor === 0 ? palette.groundFinish : palette.wallFinish;

    wall(data, edge, start, left, low, high, wallTint, 0, finish);
    wall(data, edge, right, end, low, high, wallTint, 0, finish);
    wall(data, edge, left, right, low, bottom, wallTint, 0, finish);
    wall(data, edge, left, right, top, high, wallTint, 0, finish);
    opening(data, edge, left, right, bottom, top, palette,
      loading ? 'loading' : publicDoor ? 'public' : entrance ? 'door' : shop ? 'shop' : 'window',
      ((seed + bay * 7 + floor * 11 + Math.floor(edge.length * 13)) % 17) / 17);
    if (shop) {
      const signTop = Math.min(high - .1,top + .38);
      wall(data,edge,start + .055,end - .055,top + .025,signTop,palette.accent,.055);
      wall(data,edge,start + .055,end - .055,signTop - .04,signTop,palette.trim,.061);
    }
    if (publicDoor && !shop && style.entrance) {
      entranceDetail(data,edge,left,right,bottom,top,high,left - start - .04,palette.trim,style.entrance);
    }
    if (entrance && !loading) storeThreshold(data,edge,left,right,bottom,palette.trim);
  }
}

function buildFacade(data, building, edge, top, palette, remainingBays) {
  const { baseY, floors, profile } = building;
  const style = facadeStyle(building);
  const rows = Math.min(12, Math.max(1, floors));
  const storey = (top - baseY) / rows;
  const wantedBays = Math.max(1, Math.min(MAX_BAYS_PER_EDGE, Math.round(edge.length / style.bay)));
  const bays = Math.min(wantedBays, Math.max(1, remainingBays));
  const detailRows = edge.exterior && storey > 1.55 && edge.length / bays > 1.08
    ? Math.min(rows, Math.floor(remainingBays / bays)) : 0;
  buildFoundation(data, edge, baseY, palette.foundation);
  for (let floor = 0; floor < detailRows; floor++) {
    const low = baseY + floor * storey, high = low + storey;
    rowFacade(data, edge, low, high, bays, palette, building, floor, style);
  }
  const groundFloorTop = baseY + storey;
  if (!detailRows) wall(data, edge, 0, edge.length, baseY, groundFloorTop, palette.groundFloor, 0, palette.groundFinish);
  wall(data, edge, 0, edge.length, baseY + Math.max(1, detailRows) * storey, top, palette.wall, 0, palette.wallFinish);
  if (rows > 1 && profile !== 'modern') {
    wall(data, edge, 0, edge.length, groundFloorTop - Math.min(0.10, storey * 0.06), groundFloorTop, palette.trim, 0.028);
  }
  wall(data, edge, 0, edge.length, top - Math.min(0.15, storey * 0.11), top, palette.cornice, 0.046);
  return detailRows * bays;
}

function elevated(point, y) { return [point[0], y, point[2]]; }
function mixPoint(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function buildPitchedRoof(data, building, y, palette) {
  const { outer, holes, roofStyle, roofHeight } = building;
  if (holes.length || roofHeight < 0.12 || !['gable','hip','pyramid','mansard'].includes(roofStyle)) return false;
  const frame = pitchedRoofFrame(outer,building.roofOrientation,building.roofDirectionDegrees);
  if (!frame) return false;
  let [a,b,c,d] = frame.points.map(point => elevated(point,y));
  data.setRoofAxis(a,b);
  const centre = mixPoint(mixPoint(a,c,.5),mixPoint(b,d,.5),.5);
  const finish = palette.roofFinish;
  if (roofStyle === 'pyramid') {
    const peak = elevated(centre,y + roofHeight);
    for (const [p,q,tint] of [[a,b,palette.roof],[b,c,palette.roofSide],[c,d,palette.roofSide],[d,a,palette.roof]]) {
      data.top(p,q,peak,tint,finish);
    }
    return true;
  }
  if (roofStyle === 'mansard') {
    const eaves = [a,b,c,d];
    const shoulder = eaves.map(point => elevated(mixPoint(point,centre,.24),y + roofHeight * .78));
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4, tint = i === 0 ? palette.roof : palette.roofSide;
      data.top(eaves[i],eaves[j],shoulder[j],tint,finish);
      data.top(eaves[i],shoulder[j],shoulder[i],tint,finish);
    }
    [a,b,c,d] = shoulder;
  }
  const p0 = elevated(mixPoint(a, d, 0.5), y + roofHeight);
  const q0 = elevated(mixPoint(b, c, 0.5), y + roofHeight);
  const inset = roofStyle === 'gable' ? 0 : Math.min(.34,frame.span / (2.4 * frame.ridgeLength));
  const p = mixPoint(p0, q0, inset), q = mixPoint(q0, p0, inset);
  data.top(a,b,q,palette.roof,finish);
  data.top(a,q,p,palette.roof,finish);
  data.top(c,d,p,palette.roofSide,finish);
  data.top(c,p,q,palette.roofSide,finish);
  if (roofStyle !== 'gable') {
    data.top(b,c,q,palette.roofSide,finish);
    data.top(d,a,p,palette.roofSide,finish);
  } else {
    data.polygon([b, q, c], palette.wall, palette.wallFinish);
    data.polygon([d, p, a], palette.wall, palette.wallFinish);
  }
  return true;
}

function shedElevation(building, top, outer) {
  const [x,z] = roofDownhill(building.roofDirectionDegrees ?? 180);
  const project = point => point[0] * x + point[2] * z;
  const projections = outer.map(project);
  const high = Math.max(...projections);
  const span = Math.max(.001,high - Math.min(...projections));
  return point => top + building.roofHeight * (high - project(point)) / span;
}

function buildRoof(data, building, top, palette) {
  if (buildPitchedRoof(data, building, top, palette)) return;
  const { outer, holes, roofStyle, roofHeight } = building;
  data.setRoofAxis(outer[0], outer[1]);
  // Use flat decks on complex outlines while preserving courtyards. A short
  // parapet on terrace roofs occupies only the allotted roof-height band.
  const rings = [outer, ...holes], positions = [], coordinates = [], holeIndices = [];
  const deck = roofStyle === 'shed' ? shedElevation(building,top,outer)
    : () => top + (roofStyle === 'terrace' ? 0 : roofHeight);
  for (const ring of rings) {
    if (positions.length) holeIndices.push(positions.length);
    for (const p of ring) {
      positions.push(elevated(p,deck(p)));
      coordinates.push(p[0], p[2]);
    }
  }
  const triangles = earcut(coordinates, holeIndices, 2);
  for (let i = 0; i < triangles.length; i += 3) {
    data.top(positions[triangles[i]], positions[triangles[i + 1]], positions[triangles[i + 2]], palette.roof, palette.roofFinish);
  }
  if (!roofHeight) return;
  for (const [index, ring] of rings.entries()) {
    for (const edge of perimeterEdges(ring, index === 0, -1)) {
      if (roofStyle === 'shed') {
        const a = elevated(edge.a,top), b = elevated(edge.b,top), c = elevated(edge.a,deck(edge.a)), d = elevated(edge.b,deck(edge.b));
        data.polygon([a,c,d],palette.wall,palette.wallFinish);
        data.polygon([a,d,b],palette.wall,palette.wallFinish);
        continue;
      }
      const band = roofHeight;
      wall(data, edge, 0, edge.length, top, top + band, palette.cornice);
      if (roofStyle === 'terrace') {
        const low = top, high = low + band;
        const a = wallPoint(edge, 0, low, -0.15), b = wallPoint(edge, 0, high, -0.15);
        const c = wallPoint(edge, edge.length, high, -0.15), d = wallPoint(edge, edge.length, low, -0.15);
        data.polygon([d, c, b, a], palette.roofSide);
        data.top(wallPoint(edge, 0, high), wallPoint(edge, edge.length, high), c, palette.trim);
        data.top(wallPoint(edge, 0, high), c, b, palette.trim);
      }
    }
  }
}

function validBuilding(building) {
  if (!building) return false;
  const { outer, holes, baseY, height, floors, roofHeight } = building;
  if (![baseY, height, roofHeight].every(Number.isFinite) || height < 1 || roofHeight < 0 ||
      !Number.isInteger(floors) || !Array.isArray(outer) || !Array.isArray(holes)) return false;
  return [outer, ...holes].every(ring => Array.isArray(ring) && ring.length >= 3 &&
    ring.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) && Math.abs(area(ring)) > 0.15);
}

function buildGeometry(packet, showUses) {
  const data = meshData();
  const buildings = packet.buildings.slice(0, BUILDING_LIMITS.maxBuildingsPerCell).filter(validBuilding);
  const detailedBaysPerBuilding = Math.floor(MAX_DETAILED_BAYS / Math.max(1, buildings.length));
  const renderedBuildings = [];
  let ringPoints = 0, detailedBays = 0;
  for (const building of buildings) {
    const points = building.outer.length + building.holes.reduce((sum, ring) => sum + ring.length, 0);
    if (ringPoints + points > BUILDING_LIMITS.maxCellPoints) continue;
    ringPoints += points;
    const indicesBefore = data.indices.length;
    const top = building.baseY + building.height;
    const seed = buildingSeed(building.id);
    const wallTint = showUses ? BUILDING_USE_COLORS[building.use ?? building.kind] : building.wallColor;
    const wallFinish = FINISH[building.wallMaterial] ?? (building.profile === 'masonry' ? FINISH.stone : FINISH.plaster);
    const roofFinish = FINISH[building.roofMaterial] ??
      (['flat','terrace'].includes(building.roofStyle) ? FINISH.gravel : FINISH.tile);
    const palette = {
      seed, wall: fadedColor(wallTint), groundFloor: fadedColor(wallTint,0.83),
      wallFinish, roofFinish, groundFinish: wallFinish === FINISH.glass ? FINISH.concrete : wallFinish,
      foundation: fadedColor(wallTint,0.52),
      trim: fadedColor(building.trimColor, 0.89), cornice: fadedColor(building.trimColor, 0.76),
      reveal: fadedColor(wallTint,0.66),
      frame: fadedColor(building.trimColor, building.profile === 'coastal' ? 0.7 : 0.54),
      door: fadedColor(building.profile === 'coastal' ? 0x336b6d : 0x5b4540),
      glass: fadedColor(building.profile === 'modern' ? 0x475d6a : 0x364d59),
      roof: fadedColor(building.roofColor), roofSide: fadedColor(building.roofColor, 0.87),
      accent: fadedColor(SHOP_ACCENTS[seed % SHOP_ACCENTS.length]),
      shutter: fadedColor(0x818780),
    };
    let remainingBays = detailedBaysPerBuilding;
    const facadeEdges = perimeterEdges(building.outer, true, building.entryEdge);
    facadeEdges.sort((a, b) => Number(b.isEntrance) - Number(a.isEntrance));
    for (const edge of facadeEdges) {
      const edgeBudget = Math.min(remainingBays, Math.ceil(detailedBaysPerBuilding * (edge.isEntrance ? 0.65 : 0.35)));
      const used = buildFacade(data, building, edge, top, palette, edgeBudget);
      remainingBays -= used;
      detailedBays += used;
    }
    for (const hole of building.holes) {
      for (const edge of perimeterEdges(hole, false, -1)) buildFacade(data, building, edge, top, palette, 0);
    }
    buildRoof(data, building, top, palette);
    if (data.indices.length > indicesBefore) renderedBuildings.push(building);
  }
  if (!data.indices.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(data.colors, 3));
  geometry.setAttribute('buildingMetricUv', new THREE.Float32BufferAttribute(data.metricUvs, 2));
  geometry.setAttribute('buildingFinish', new THREE.Uint8BufferAttribute(data.finishes, 1));
  geometry.setIndex(data.indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const bytes = geometry.index.array.byteLength + Object.values(geometry.attributes).reduce((sum, attr) => sum + attr.array.byteLength, 0);
  return { geometry, renderedBuildings,
    stats: { buildingCount: renderedBuildings.length, detailedBays, triangles: data.indices.length / 3, bytes } };
}

function buildingMaterial(detailTexture) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
  if (!detailTexture) return material;

  // Reuse the terrain's tiny mipmapped detail texture. Metric UVs keep the
  // finish fixed on the mesh, including while the terrain anchor rebases.
  material.customProgramCacheKey = () => 'zerana-building-finish-v2';
  material.onBeforeCompile = shader => {
    shader.uniforms.zeranaBuildingGrain = { value: detailTexture };
    shader.vertexShader = /* glsl */`
      attribute vec2 buildingMetricUv;
      attribute float buildingFinish;
      varying vec2 vBuildingMetricUv;
      varying float vBuildingFinish;
      ${shader.vertexShader}
    `.replace('#include <begin_vertex>', /* glsl */`
      #include <begin_vertex>
      vBuildingMetricUv = buildingMetricUv;
      vBuildingFinish = buildingFinish;
    `);
    shader.fragmentShader = /* glsl */`
      uniform sampler2D zeranaBuildingGrain;
      varying vec2 vBuildingMetricUv;
      varying float vBuildingFinish;
      ${shader.fragmentShader}
    `.replace('#include <color_fragment>', /* glsl */`
      #include <color_fragment>
      float finish = floor(vBuildingFinish + 0.5);
      vec2 meters = vBuildingMetricUv;
      vec2 pixelWidth = max(fwidth(meters), vec2(.001));
      float closeDetail = 1.0 - smoothstep(18.0, 75.0, length(vViewPosition));
      float materialRoughness = roughness;
      if (finish == 5.0) {
        materialRoughness = .27;
      } else if (finish > .5 && closeDetail > .001) {
        vec2 grain = texture2D(zeranaBuildingGrain, meters * vec2(.54, .41)).rg - .5;
        float contrast = .22 * grain.r + .13 * grain.g;
        if (finish == 2.0 || finish == 6.0) {
          vec2 moduleSize = finish == 2.0 ? vec2(.64, .29) : vec2(.235, .078);
          vec2 course = meters / moduleSize;
          course.x += .5 * mod(floor(course.y), 2.0);
          vec2 gap = abs(fract(course + .5) - .5);
          vec2 aa = clamp(pixelWidth / moduleSize, vec2(.004), vec2(.12));
          float mortar = 1.0 - min(smoothstep(.018, .018 + aa.x, gap.x),
            smoothstep(.028, .028 + aa.y, gap.y));
          contrast -= .17 * mortar * (1.0 - smoothstep(.2, .65, max(aa.x, aa.y) / .16));
          materialRoughness = .89 + .08 * grain.g;
        } else if (finish == 3.0 || finish == 9.0) {
          float pitch = finish == 3.0 ? .26 : .19;
          float row = abs(fract(meters.y / pitch + .5) - .5);
          float line = 1.0 - smoothstep(.029, .029 + min(.15, pixelWidth.y / pitch), row);
          contrast -= .17 * line * (1.0 - smoothstep(.11, .54, pixelWidth.y / pitch));
          materialRoughness = .83 + .14 * grain.g;
        } else if (finish == 7.0 || finish == 8.0 || finish == 11.0) {
          bool rollup = finish == 11.0;
          float pitch = rollup ? .095 : (finish == 7.0 ? .18 : .38);
          float seam = abs(fract((rollup ? meters.y : meters.x) / pitch + .5) - .5);
          float aa = (rollup ? pixelWidth.y : pixelWidth.x) / pitch;
          float line = 1.0 - smoothstep(.024, .024 + min(.15, aa), seam);
          contrast -= .24 * line * (1.0 - smoothstep(.09, .44, aa));
          materialRoughness = finish == 7.0 ? .80 : .52;
        } else if (finish == 4.0 || finish == 10.0) {
          contrast += .16 * grain.g;
          materialRoughness = .90 + .08 * grain.g;
        }
        diffuseColor.rgb *= 1.0 + closeDetail * contrast;
      }
    `).replace('#include <roughnessmap_fragment>', /* glsl */`
      #include <roughnessmap_fragment>
      roughnessFactor = materialRoughness;
    `);
  };
  return material;
}

/** One batched opaque draw per visible cell. Meshes follow the terrain root's
 * rebase, admission and disposal. The building layer leaves physics unchanged. */
export class BuildingView {
  constructor(view, showUses = new URLSearchParams(globalThis.location?.search).get('building-colors') === 'use') {
    this.view = view;
    this.showUses = showUses;
  }

  stage(cell, packet) {
    if (!packet?.buildings?.length) return null;
    if (!cell || packet.terrainSourceId !== cell.packet.sourceId) throw new Error('BUILDING_RENDER_SOURCE_MISMATCH');
    const result = buildGeometry(packet,this.showUses);
    if (!result) return null;
    const { geometry, renderedBuildings, stats } = result;
    const material = buildingMaterial(this.view.surfaceDetail);
    try {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'procedural-buildings';
      mesh.visible = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      cell.root.add(mesh);
      for (const resource of [geometry, material]) {
        this.view.own(resource);
        cell.resources.add(resource);
      }
      return { cell, packet, mesh, geometry, material, renderedBuildings, stats, disposed: false };
    } catch (error) {
      geometry.dispose();
      material.dispose();
      throw error;
    }
  }

  compile(handle) {
    if (handle) return this.view.renderer.compileAsync(handle.mesh, this.view.camera, this.view.scene);
    return Promise.resolve();
  }

  warm(handle) { if (handle) this.view.warmMesh(handle.mesh); }

  commit(handle) {
    if (!handle) return;
    const { cell, mesh } = handle;
    if (handle.disposed || this.view.findCell(cell.packet.id) !== cell) throw new Error('BUILDING_STALE_RENDER_CELL');
    if (cell.buildingSurface !== handle) this.remove(cell.buildingSurface);
    cell.buildingSurface = handle;
    mesh.visible = true;
  }

  remove(handle) {
    if (!handle || handle.disposed) return;
    handle.disposed = true;
    handle.mesh.removeFromParent();
    for (const resource of [handle.geometry, handle.material]) {
      if (handle.cell.resources.has(resource) && this.view.resources.has(resource)) resource.dispose();
      handle.cell.resources.delete(resource);
      this.view.resources.delete(resource);
    }
    if (handle.cell.buildingSurface === handle) handle.cell.buildingSurface = null;
  }
}
