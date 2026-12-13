import { cachedStreetSurvey } from '../regional/streets/survey.mjs';
import { surveyParts } from '../regional/streets/layout.mjs';
import earcut from 'earcut';
import { ecefToGeodetic, geodeticToEcef } from '../../src/geo/ecef.ts';
import { createGeoAnchor } from '../../src/geo/enu.ts';
import { frameTransform, transformDirection, transformPoint } from '../../src/geo/floating-origin.ts';
import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { cellId } from '../../src/geo/mercator-cell-scheme.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal, threeLocalToEcef } from '../../src/geo/three-frame.ts';
import { meters } from '../../src/geo/units.ts';
import { clipEnvironmentCell, environmentAt } from '../../src/generation/environment/kernel.ts';
import { buildLandCover, LAND_COVER_SIZE, LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { royaleAvignonStreet } from '../regional/sites/orleans/royale-avignon-street.mjs';
import { mappedPedestrianPlazas } from '../../src/generation/environment/street-frontages.ts';
import { catalogParcels, surveyedStoneBankCover } from '../regional/assembly.mjs';
import { buildBuildingPacket, buildingGradeSampler, buildingVisualStyle, pedestrianAreaQuery, pedestrianFrontageScore,
  plazaFrontageBuilding, previewBuildingAllowed } from '../../src/generation/buildings/generator.ts';
import { BUILDING_LIMITS, HIGH_RISE_MIN_HEIGHT_METERS, isHighRise, neighborhoodBaySpacing, profiledRoofStyles } from '../../src/generation/buildings/model.ts';
import { pitchedRoofFrame } from '../../src/generation/buildings/roof.ts';
import { splitStoreyStep } from '../../src/generation/buildings/storey-step.ts';
import { facadeLevels } from '../../src/generation/buildings/storeys.ts';
import { buildingRoofFaces, lowerStoreyRoof } from '../buildings/roof-planes.mjs';
import { semoyShopRoof } from '../regional/sites/semoy/shop-roof.mjs';
import { semoyShopPart, semoyShopVolume } from '../regional/sites/semoy/shop-survey.mjs';
import { highHall, hallPanels } from '../buildings/high-hall.mjs';
import { sceneryVolumes } from '../buildings/scenery-envelopes.mjs';
import { sceneryWindowGrid } from '../buildings/scenery-grid.mjs';
import { planHouseFacades } from '../buildings/house-facades.mjs';
import { canPlanBalconies } from '../../src/generation/buildings/balcony-frontage.ts';
import { paintSceneryBalconies } from './scenery-balconies.mjs';
import { DISTRICT_GRID, syntheticBuildingFootprints } from '../../src/generation/buildings/synthetic.ts';
import { districtStreetDressing, streetTreeShape, treePlotCandidates, woodlandTreeAt, woodlandSpecies } from '../../src/generation/dressing/street-greenery.ts';
import { canopyPreview } from './canopy-preview.mjs';
import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';
import { haramPavingAt, makkahClockBaseAt, nearMakkah } from '../../src/generation/landmarks/catalog.ts';
import { DEFAULT_ROAD_WIDTHS, QUAY_WATERLINE_OFFSET, ROAD_MATERIAL_MODE, resolveRoadSurfaceStyle } from '../../src/generation/roads/surface-style.ts';
import { fraction } from '../../src/generation/roads/exact.ts';
import { ROAD_SIDEWALK_WIDTH_METERS } from '../../src/generation/roads/street-layout.ts';
import { buildRetainingWallGeometry } from '../../src/generation/bridges/retaining-wall-mesh.ts';
import { masonryVaultStrips } from '../../src/generation/bridges/profiles.ts';
import { loireQuaysInCell } from './loire-elevation.mjs';
import { buildTerrainCell } from '../../src/generation/terrain/terrain-builder.ts';
import { syntheticElevation } from '../../src/generation/terrain/synthetic-elevation.ts';
import { TerrainSampler } from '../../src/generation/terrain/terrain-sampler.ts';

const LAYER_VERTICES = { cover: 4225, road: 7600, water: 2200, buildings: 12200 };
const MAX_PARENT_LEVEL_GAP = 2;
const MAX_SECTORS = 16;
const GROUND_LIFT = .08;
const ROAD_CATEGORIES = ['MOTORWAY','TRUNK','PRIMARY','SECONDARY','TERTIARY','STREET','CYCLEWAY','PEDESTRIAN','FOOTWAY','TRACK','SERVICE','TRAIL'];
const FRONTAGE_ROADS = new Set(['PRIMARY','SECONDARY','TERTIARY','STREET','PEDESTRIAN']);
const FRONTAGE_REACH = 26;
const FRONTAGE_BIN = 36;
const linear = channel => channel < .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
const colorsOf = hex => [16,8,0].map(shift => linear(((hex >> shift) & 255) / 255));
const interpolate = (a, b, t) => a.map((value, axis) => value + t * (b[axis] - value));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const point = (u, v, h) => {
  const { longitudeRad, latitudeRad } = unprojectMercator({ u, v });
  return geodeticRadians(longitudeRad, latitudeRad, meters(h));
};

function findRelief(id, relief) {
  return relief.find(tile => {
    const delta = id.level - tile.id.level;
    if (delta < 0 || delta > MAX_PARENT_LEVEL_GAP) return false;
    const factor = 2 ** delta;
    return Math.floor(id.x / factor) === tile.id.x && Math.floor(id.y / factor) === tile.id.y;
  });
}

function sectorFrame(id, relief, source) {
  const base = findRelief(id, relief);
  if (!base) return null;
  const scale = 2 ** id.level, parentScale = 2 ** base.id.level;
  const centreU = (id.x + .5) / scale, centreV = (id.y + .5) / scale;
  const divisions = base.subdivisions, width = divisions + 1;
  const factor = scale / parentScale, steps = divisions / factor;
  const anchor = createGeoAnchor(point(centreU, centreV, base.anchor.geodetic.ellipsoidHeightMeters));
  const transform = frameTransform(base.anchor, anchor);
  const toUV = (u, v) => [(u + Math.round(centreU - u)) * scale - id.x, v * scale - id.y];
  const geographic = ([u,v]) => [(u + id.x) / scale, (v + id.y) / scale];
  const metric = metricFactors(centreV).map(value => value / scale);
  const origin = [id.x / factor - base.id.x, id.y / factor - base.id.y];
  const atHeight = (uv, elevation) => ecefToThreeLocal(geodeticToEcef(point(...geographic(uv), elevation)), anchor);
  const sample = ([u,v], lift = 0, field = base.positions) => {
    const x = (origin[0] + u / factor) * divisions, y = (origin[1] + v / factor) * divisions;
    if (x < 0 || y < 0 || x > divisions || y > divisions) {
      // Buildings may own an entire footprint extending into the next DEM tile.
      if (!source || field !== base.positions) return null;
      try {
        const h = source.heightAt(point(...geographic([u,v]),0));
        return Number.isFinite(h) ? atHeight([u,v],h+lift) : null;
      } catch { return null; }
    }
    const col = Math.min(divisions - 1, Math.floor(x)), row = Math.min(divisions - 1, Math.floor(y));
    const dx = x - col, dy = y - row, a = row * width + col;
    const weights = dx + dy <= 1 ? [[a,1-dx-dy],[a+1,dx],[a+width,dy]]
      : [[a+1,1-dy],[a+width,1-dx],[a+width+1,dx+dy-1]];
    if (weights.some(([index, weight]) => weight > 1e-8 && !base.valid[index])) return null;
    const vec = [0,0,0];
    for (const [index, weight] of weights) for (let axis = 0; axis < 3; axis++) vec[axis] += weight * field[index * 3 + axis];
    if (field === base.normals) return transformDirection(vec, transform);
    const local = transformPoint(vec, transform);
    return [local[0], local[1] + lift, local[2]];
  };
  const gradeAt = ([u,v]) => {
    const uv=toUV(u,v);
    if (!source) return sample(uv)?.[1]??NaN;
    const height=source.heightAt(point(...geographic(uv),0));
    return atHeight(uv,height)[1];
  };
  return { id, anchor, steps, sample, toUV, geographic, atHeight, gradeAt, metric, base };
}

function layerBuilder(kind, withFacades = false, capacity = LAYER_VERTICES[kind]) {
  const positions = [], normals = [], colors = [], uvs = [], indices = [];
  const facades = withFacades ? [] : null;
  let hasWindows = false;
  const room = count => positions.length / 3 + count <= capacity;
  const vertex = (p, uv, color, n, wall) => {
    const index = positions.length / 3;
    positions.push(...p); uvs.push(...uv); normals.push(...n);
    colors.push(...color.map(value => Math.round(clamp(value * 255, 0, 255))));
    if (facades) facades.push(...(wall ?? [0,0,0]));
    return index;
  };
  const face = (points, coords, color, upward = false, windowGrid) => {
    if (points.length < 3 || !room(points.length) || points.some(p => !p)) return;
    const b = points[1].map((v,i) => v - points[0][i]);
    let c, n, length = 0;
    for (const p of points.slice(2)) {
      c = p.map((v,i) => v - points[0][i]);
      n = [b[1]*c[2]-b[2]*c[1], b[2]*c[0]-b[0]*c[2], b[0]*c[1]-b[1]*c[0]];
      length = Math.hypot(...n);
      if (length >= 1e-6) break;
    }
    if (length < 1e-6) return;
    hasWindows ||= !!facades && !!windowGrid;
    const reverse = upward && n[1] < 0;
    n = n.map(value => value / (reverse ? -length : length));
    const start = positions.length / 3;
    points.forEach((point,i) => vertex(point, coords[i], color, n, windowGrid?.[i]));
    for (let i = 1; i + 1 < points.length; i++) {
      if (reverse) indices.push(start,start+i+1,start+i);
      else indices.push(start,start+i,start+i+1);
    }
  };
  return { indices, room, vertex, face,
    finish: () => indices.length ? { kind, positions: Float32Array.from(positions), normals: Float32Array.from(normals),
      uvs: Float32Array.from(uvs), colors: Uint8Array.from(colors), indices: Uint16Array.from(indices),
      ...(hasWindows && {facades: Uint16Array.from(facades)}) } : null };
}

function clip(points, axis, boundary, keepBelow) {
  let previous = points.at(-1);
  const result = [], factor = keepBelow ? 1 : -1;
  for (const next of points) {
    const from = (axis(previous) - boundary) * factor;
    const to = (axis(next) - boundary) * factor;
    if (from * to < 0) result.push(interpolate(previous, next, from / (from - to)));
    if (to <= 0) result.push(next);
    previous = next;
  }
  return result;
}

const axisX = p => p[0], axisY = p => p[1], diagonal = p => p[0] + p[1];
function boxClip(points, west, north, east, south) {
  return clip(clip(clip(clip(points,axisX,west,false),axisX,east,true),axisY,north,false),axisY,south,true);
}

function footprintBounds(points) {
  return points.reduce(([west,north,east,south],[x,y]) =>
    [Math.min(west,x),Math.min(north,y),Math.max(east,x),Math.max(south,y)], [Infinity,Infinity,-Infinity,-Infinity]);
}

/** Cut thin overlays on the actual background facets so a crest cannot hide a road. */
function drape(builder, frame, polygon, color, lift, elevation) {
  const { steps, sample } = frame;
  const [west,north,east,south] = footprintBounds(polygon);
  if (east <= 0 || west >= 1 || south <= 0 || north >= 1) return;
  const rowEnd = Math.min(steps, Math.ceil(south * steps));
  for (let row = Math.max(0, Math.floor(north * steps)); row < rowEnd; row++) {
    // Clip once across the row so long diagonal footways and ramps do not
    // visit every refined terrain cell in their full bounding box.
    const strip=clip(clip(polygon,axisY,row/steps,false),axisY,(row+1)/steps,true);
    if(strip.length<3)continue;
    const [left,,right]=footprintBounds(strip);
    const colEnd=Math.min(steps,Math.ceil(right*steps));
    for (let col = Math.max(0, Math.floor(left * steps)); col < colEnd; col++) {
      if (!builder.room(8)) return;
      const cell=clip(clip(strip,axisX,col/steps,false),axisX,(col+1)/steps,true);
      for (const below of [true,false]) {
        const face = clip(cell,diagonal,(col+row+1)/steps,below);
        if (face.length < 3) continue;
        const positions = face.map(uv => sample(uv, lift));
        if (elevation) for (let i = 0; i < positions.length; i++) {
          if (positions[i]) positions[i] = [positions[i][0], Math.max(positions[i][1],elevation(face[i])),positions[i][2]];
        }
        builder.face(positions, face, color, true);
      }
    }
  }
}

/** Several adjacent mapped footprints suggest a built street block. Soften
 * only the unknown ground texels between them, with a bounded metric reach. */
function urbanGround(frame, cover, footprints) {
  if (footprints.length < 6) return cover;
  const size = cover?.size ?? LAND_COVER_SIZE;
  const classes = cover?.materialIds ?? new Uint8Array(size ** 2);
  const strength = new Float32Array(size ** 2);
  const [mx,mz] = frame.metric.map(value=>value/size);
  const reach = 26, maxX = reach/mx, maxY = reach/mz;
  for (const building of footprints.slice(0,1024)) {
    const [west,north,east,south] = footprintBounds(building.outer.map(p=>frame.toUV(...p)).map(p=>p.map(v=>v*size)));
    if ((east-west)*mx>180 || (south-north)*mz>180) continue;
    for (let y=Math.max(0,Math.ceil(north-maxY-.5)); y<Math.min(size,Math.ceil(south+maxY-.5)); y++) {
      for (let x=Math.max(0,Math.ceil(west-maxX-.5)); x<Math.min(size,Math.ceil(east+maxX-.5)); x++) {
        const index=(size-1-y)*size+x;
        if (classes[index]!==LAND_SURFACE_IDS.UNKNOWN) continue;
        const distance=Math.hypot(Math.max(west-x-.5,x+.5-east,0)*mx,Math.max(north-y-.5,y+.5-south,0)*mz);
        strength[index]+=Math.max(0,1-distance/reach);
      }
    }
  }
  if (!strength.some(value=>value>1.2)) return cover;
  const { id } = frame, rgba = cover?.rgba.slice() ?? new Uint8Array(size ** 2 * 4);
  const desert = nearMakkah(...frame.geographic([.5,.5]),4500);
  const bare = desert ? [155,136,118,255] : [115,120,80,255];
  const pavement = desert ? [170,153,137] : [147,140,121];
  for (let i=0; i<strength.length; i++) {
    if (!cover) rgba.set(bare,i*4);
    const blend=clamp((strength[i]-1.2)/3.4,0,.92);
    if (blend===0) continue;
    for (let color=0; color<3; color++) rgba[i*4+color]=Math.round(rgba[i*4+color]*(1-blend)+pavement[color]*blend);
  }
  return {size,rgba,materialIds:classes,cellKey:`web-mercator/${id.level}/${id.x}/${id.y}`};
}

function groundCover(frame, cover, tint = [1,1,1], lift = GROUND_LIFT) {
  const builder = layerBuilder('cover'), grid = frame.steps, width = grid + 1;
  const valid = [];
  for (let row = 0; row <= grid; row++) for (let column = 0; column <= grid; column++) {
    const uv = [column / grid, row / grid], p = frame.sample(uv, lift);
    const normal = frame.sample(uv,0,frame.base.normals);
    valid.push(!!p);
    builder.vertex(p ?? [0,0,0], uv, tint, normal ?? [0,1,0]);
  }
  for (let row = 0; row < grid; row++) for (let column = 0; column < grid; column++) {
    const a = row * width + column, b = a + 1, c = a + width, d = c + 1;
    if (valid[a] && valid[c] && valid[b]) builder.indices.push(a,c,b);
    if (valid[b] && valid[c] && valid[d]) builder.indices.push(b,c,d);
  }
  const layer = builder.finish();
  if (!layer) return null;
  if (!cover) return {...layer,complete:valid.every(Boolean)};
  const stride = cover.size * 4, rgba = new Uint8Array(cover.rgba.length);
  // The scenery UV and coverage mask both start at the northern edge.
  for (let row = 0; row < cover.size; row++) {
    const source = (cover.size - 1 - row) * stride;
    rgba.set(cover.rgba.subarray(source,source+stride),row*stride);
  }
  const water = cover.materialIds.includes(LAND_SURFACE_IDS.WATER);
  if (water) for (let y = 0; y < cover.size; y++) for (let x = 0; x < cover.size; x++) {
    const material = cover.materialIds[(cover.size - 1 - y) * cover.size + x];
    rgba[(y * cover.size + x) * 4 + 3] = material === LAND_SURFACE_IDS.WATER ? 255 : 0;
  }
  return { ...layer, complete: valid.every(Boolean), map: { size: cover.size, rgba, water } };
}

function ribbon(a,b,width,metric) {
  const dx = (b[0]-a[0])*metric[0], dz = (b[1]-a[1])*metric[1], length = Math.hypot(dx,dz);
  if (length < .03) return null;
  const side = [-dz / length * width / 2 / metric[0], dx / length * width / 2 / metric[1]];
  return [[a[0]+side[0],a[1]+side[1]],[a[0]-side[0],a[1]-side[1]],
    [b[0]-side[0],b[1]-side[1]],[b[0]+side[0],b[1]+side[1]]];
}

function roadLayer(frame, tile, bridgeProfiles, cover, quays, measuredOnly=false) {
  const walls=quays.length ? buildRetainingWallGeometry(frame,quays) : null;
  const wallVertices=walls ? walls.positions.length/3 : 0;
  const road = layerBuilder('road',false,LAYER_VERTICES.road*(frame.steps>16?2:1)+wallVertices);
  if(walls){
    for(let i=0;i<wallVertices;i++){
      const xyz=i*3,uv=i*2;
      road.vertex(walls.positions.slice(xyz,xyz+3),[walls.uvs[uv],1-walls.uvs[uv+1]],
        walls.colors.slice(xyz,xyz+3),walls.normals.slice(xyz,xyz+3));
    }
    for(const index of walls.indices)road.indices.push(index);
  }
  const finish=()=>{
    const layer=road.finish();
    if(!wallVertices)return layer;
    const quay=new Float32Array(layer.positions.length/3*2);
    for(let i=0;i<wallVertices;i++){
      quay[2*i]=walls.paintCoordinates[3*i];
      const wet=walls.paintCoordinates[3*i+2]===ROAD_MATERIAL_MODE.wetQuay;
      quay[2*i+1]=(wet?QUAY_WATERLINE_OFFSET:1)+walls.paintCoordinates[3*i+1];
    }
    return {...layer,quay};
  };
  const bridgeStrip=(from,to,width,upper,lowerFrom,lowerTo,masonry=false)=>{
    const endpoints = [from,to].map(s => frame.toUV(s.u,s.v));
    const strip = ribbon(...endpoints,width,frame.metric);
    if (!strip) return;
    const [west,north,east,south] = footprintBounds(strip);
    if (west > 1 || east < 0 || north > 1 || south < 0) return;
    const deck = boxClip(strip,0,0,1,1);
    const [a,b] = endpoints, dx=b[0]-a[0], dz=b[1]-a[1];
    const along=p=>clamp(((p[0]-a[0])*dx+(p[1]-a[1])*dz)/(dx*dx+dz*dz),0,1);
    const atDeck=(p,lift,t)=>frame.atHeight(p,from.heightMeters*(1-t)+to.heightMeters*t+lift);
    const points=deck.map(uv=>atDeck(uv,upper,along(uv)));
    if(!masonry)road.face(points,deck,[.11,.12,.13],true);
    const low=(p,t)=>atDeck(p,lowerFrom*(1-t)+lowerTo*t,t);
    for (let j = 0; j < deck.length; j++) {
      const k = (j+1) % deck.length, u = deck[j], v = deck[k];
      // The vertical faces belong to the deck sides, not to sector boundaries.
      if (u.some((coord,axis) => (coord === 0 || coord === 1) && coord === v[axis])) continue;
      const first=along(u),last=along(v);
      if(masonry&&Math.abs(first-last)<1e-6)continue;
      road.face([points[j],points[k],low(v,last),low(u,first)], [u,v,v,u],[.33,.30,.25]);
    }
  };
  for(const bridge of bridgeProfiles){
    const {stations,widthMeters,thicknessMeters,masonryVault}=bridge;
    for(let i=1;i<stations.length;i++)bridgeStrip(stations[i-1],stations[i],widthMeters,.1,-thicknessMeters,-thicknessMeters);
    if(!masonryVault)continue;
    const at=distance=>{
      const right=stations.findIndex(s=>s.distanceMeters>=distance);
      if(right<=0)return stations[right===0?0:stations.length-1];
      const a=stations[right-1],b=stations[right],t=(distance-a.distanceMeters)/(b.distanceMeters-a.distanceMeters);
      const [u,v,heightMeters]=interpolate([a.u,a.v,a.heightMeters],[b.u,b.v,b.heightMeters],t);
      return {u,v,heightMeters};
    };
    for(const {from,to,fromDepth,toDepth} of masonryVaultStrips(bridge,stations.at(-1).distanceMeters)){
      bridgeStrip(at(from),at(to),widthMeters,-thicknessMeters,-fromDepth,-toDepth,true);
    }
  }
  // Share the resident outlines with the interactive mesh. A coarse
  // sampling grid limits distant geometry without moving the kerb line.
  const survey=cachedStreetSurvey(frame.id)?.query(frame.id)??[];
  const measured=survey.map(({kind,rings})=>{
    const local=rings.map(r=>r.map(p=>frame.toUV(...p)));
    return {kind,rings:local,bounds:footprintBounds(local[0])};
  });
  const covered=([x,y])=>measured.some(({rings,bounds:[w,n,e,s]})=>{
    if(x<w||x>e||y<n||y>s)return false;
    let inside=false;
    for(const ring of rings){
      let a=ring.at(-1);
      for(const b of ring){
        if((a[1]>y)!==(b[1]>y)&&x<a[0]+(b[0]-a[0])*(y-a[1])/(b[1]-a[1]))inside=!inside;
        a=b;
      }
    }
    return inside;
  });
  const coarse={...frame,steps:Math.min(8,frame.steps)};
  for(const {kind,rings} of measured){
    if(!road.room(8))break;
    surveyParts(rings,part=>drape(road,coarse,part,kind===2?[.325,.307,.274]:[.065,.074,.085],
      GROUND_LIFT+(kind===2 ? .14 : .18)));
  }
  if(measuredOnly)return finish();
  const usable = tile.features.map(({ attributes, lines }) => ({ attributes, lines, style: resolveRoadSurfaceStyle(attributes) }))
    .filter(({style,attributes}) => style && ROAD_CATEGORIES.includes(attributes.category))
    .sort((a,b) => ROAD_CATEGORIES.indexOf(a.attributes.category)-ROAD_CATEGORIES.indexOf(b.attributes.category));
  for (const { lines, style, attributes } of usable) for (const line of lines) for (let i = 1; i < line.length; i++) {
    if (!road.room(12)) return finish();
    const a = line[i-1].map(v=>v/tile.extent), b = line[i].map(v=>v/tile.extent);
    const strip = ribbon(a,b,style.widthMeters,frame.metric);
    if (!strip) continue;
    const middle = interpolate(a,b,.5), [u,v] = frame.geographic(middle);
    if (measured.length&&covered(middle)) continue;
    if (haramPavingAt(u,v) || makkahClockBaseAt(u,v)) continue;
    if (attributes.structure !== 'ford' && cover && [a,middle,b].every(uv => coverClass(cover,uv) === LAND_SURFACE_IDS.WATER)) continue;
    const lift = GROUND_LIFT + (style.material === 'asphalt' ? .18 : .13);
    drape(road,frame,strip,style.color,lift);
    // Cover the tiny wedge between straight strokes around a bend.
    if (i + 1 < line.length && b.every(value=>value >= 0 && value <= 1)) {
      const ring = Array.from({length:6}, (_,j) => [b[0]+Math.cos(j*Math.PI/3)*style.widthMeters/2/frame.metric[0],
        b[1]+Math.sin(j*Math.PI/3)*style.widthMeters/2/frame.metric[1]]);
      drape(road,frame,ring,style.color,lift);
    }
  }
  return finish();
}

function triangulate(rings) {
  const points = rings.flat(), holes = [];
  let offset = rings[0].length;
  for (const ring of rings.slice(1)) { holes.push(offset); offset += ring.length; }
  return { points, indices: earcut(points.flat(),holes,2) };
}

function waterWidth(rings) {
  let area = 0, perimeter = 0;
  for (const [index, ring] of rings.entries()) {
    let cross = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x,y] = ring[i], [u,v] = ring[(i+1)%ring.length];
      cross += x*v - y*u;
      perimeter += Math.hypot(u-x,v-y);
    }
    area += index === 0 ? Math.abs(cross) : -Math.abs(cross);
  }
  return perimeter > 0 ? area/perimeter : 0;
}

function waterLayer(frame, profile, cover) {
  if (!profile) return null;
  const water = layerBuilder('water',false,LAYER_VERTICES.water*(frame.steps>16?2:1));
  const { id } = frame, n = 2 ** id.level;
  for (const footprint of profile.footprints) {
    const { core, rings, level, kind } = footprint;
    if (Math.floor(core[0]*n) !== id.x || Math.floor(core[1]*n) !== id.y || !rings[0] || rings.flat().length > 2048) continue;
    const localRings = rings.map(ring => ring.map(p => frame.toUV(...p)));
    // Wide water uses the continuous cover. Keep polygon geometry when the
    // cover is too coarse to retain a thin channel or a small outlined body.
    if (cover?.water && (kind === 'FLOWING_WATER' || kind === 'COASTAL_OPEN_WATER') &&
      waterWidth(localRings)*cover.size >= 3) continue;
    const { points, indices } = triangulate(localRings);
    const color = [.09,.19,.22];
    const height = Number.isFinite(level) ? uv => frame.atHeight(uv,level+.05)[1] : null;
    for (let i = 0; i < indices.length; i += 3) {
      if (!water.room(8)) return water.finish();
      drape(water,frame,[points[indices[i]],points[indices[i+1]],points[indices[i+2]]],color,GROUND_LIFT+.16,height);
    }
  }
  return water.finish();
}

function roofFaces(builder, frame, rings, ground, top, style, owner, roofReserve=0) {
  const roofColor = colorsOf(style.roofColor);
  const volume={...style,outer:ground[0],holes:ground.slice(1)};
  const profiles=semoyShopRoof(volume,top,frame.anchor)??buildingRoofFaces(volume,top);
  if(profiles&&builder.room(roofReserve+profiles.reduce((sum,survey)=>sum+
    [...survey.surface,...survey.walls,...survey.clerestories,...survey.towerOpenings]
      .reduce((vertices,face)=>vertices+face.length,0),0))){
    const wall=colorsOf(style.wallColor);
    for(const survey of profiles){
      const color=survey.flat&&style.roofMaterialAuthority!=='tagged'?colorsOf(0x75716a):roofColor;
      for(const panel of survey.surface)builder.face(panel,panel.map(()=>owner),color,true);
      for(const face of survey.walls)builder.face(face,face.map(()=>owner),wall);
      for(const face of survey.clerestories)builder.face(face,face.map(()=>owner),colorsOf(0x475d6a));
      for(const face of survey.towerOpenings)builder.face(face,face.map(()=>owner),colorsOf(0x221f1c));
    }
    return;
  }
  const roof = style.roofHeight > .1 && pitchedRoofFrame(ground[0],style.roofOrientation,style.roofDirectionDegrees);
  if (!style.roofWings&&roof && ['gable','hip','mansard','pyramid'].includes(style.roofStyle) && ground.length === 1) {
    const corners = roof.points.map(point => rings[0][ground[0].indexOf(point)]);
    let [a,b,c,d] = corners;
    const edgeHeight = height => uv => {
      const p = frame.sample(uv);
      return p && [p[0],height,p[2]];
    };
    let eave = edgeHeight(top);
    const ridge = edgeHeight(top+style.roofHeight);
    if (style.roofStyle==='mansard') {
      const center=interpolate(interpolate(a,b,.5),interpolate(c,d,.5),.5);
      const shoulders=corners.map(uv=>interpolate(uv,center,.24));
      const shoulder=edgeHeight(top+style.roofHeight*.78);
      for(let i=0;i<4;i++){
        const j=(i+1)%4;
        builder.face([eave(corners[i]),eave(corners[j]),shoulder(shoulders[j]),shoulder(shoulders[i])],
          [owner,owner,owner,owner],roofColor,true);
      }
      [a,b,c,d]=shoulders;
      eave=shoulder;
    }
    const left = interpolate(a,d,.5), right = interpolate(b,c,.5);
    const centre = interpolate(left,right,.5);
    const inset = style.roofStyle === 'gable' ? 0 : style.roofStyle === 'pyramid' ? 1 :
      2*Math.min(.34,roof.span/(2.4*roof.ridgeLength));
    const ridgeA = interpolate(left,centre,inset), ridgeB = interpolate(right,centre,inset);
    const wall = inset === 0 ? colorsOf(style.wallColor) : roofColor;
    builder.face([eave(a),eave(b),ridge(ridgeB),ridge(ridgeA)],[owner,owner,owner,owner],roofColor,true);
    builder.face([eave(c),eave(d),ridge(ridgeA),ridge(ridgeB)],[owner,owner,owner,owner],roofColor,true);
    builder.face([eave(d),eave(a),ridge(ridgeA)],[owner,owner,owner],wall,true);
    builder.face([eave(b),eave(c),ridge(ridgeB)],[owner,owner,owner],wall,true);
    return;
  }
  const { indices } = triangulate(rings);
  const flat = ground.flat().map(p => [p[0],top+(style.roofFitted||profiles?0:style.roofHeight),p[2]]);
  for (let i = 0; i < indices.length; i += 3) {
    const face = indices.slice(i,i+3);
    builder.face(face.map(i=>flat[i]),[owner,owner,owner],roofColor,true);
  }
}

function frontageSegments(frame,tile) {
  const [mx,mz]=frame.metric, bins=new Map();
  const bin=value=>Math.floor(value/FRONTAGE_BIN);
  const search=(minX,minZ,maxX,maxZ,accept)=>{
    for(let row=bin(minZ);row<=bin(maxZ);row++)for(let col=bin(minX);col<=bin(maxX);col++){
      if(bins.get(`${col}/${row}`)?.some(accept))return true;
    }
    return false;
  };
  let count=0;
  for(const {attributes,lines} of tile.features){
    if(attributes.structure!=='ground'||attributes.access==='restricted'||!FRONTAGE_ROADS.has(attributes.category))continue;
    for(const line of lines)for(let i=1;i<line.length;i++){
      if(count>=1800)return search;
      const [a,b]=line[i-1], [u,v]=line[i], x=a*mx/tile.extent,z=b*mz/tile.extent;
      const dx=(u-a)*mx/tile.extent,dz=(v-b)*mz/tile.extent;
      const squared=dx*dx+dz*dz;
      if(squared<1)continue;
      const road={x,z,dx,dz,squared};
      count++;
      const minX=bin(Math.min(x,x+dx)-FRONTAGE_REACH),maxX=bin(Math.max(x,x+dx)+FRONTAGE_REACH);
      const minZ=bin(Math.min(z,z+dz)-FRONTAGE_REACH),maxZ=bin(Math.max(z,z+dz)+FRONTAGE_REACH);
      for(let row=minZ;row<=maxZ;row++)for(let col=minX;col<=maxX;col++){
        const key=`${col}/${row}`;
        if(!bins.has(key))bins.set(key,[]);
        bins.get(key).push(road);
      }
    }
  }
  return count ? search : null;
}

/** Project an exposed wall towards nearby street axes without adding windows
 * to every side of a distant footprint. Coordinates are sector-local metres. */
function streetFacade(a,b,winding,roads,frame,plazas) {
  const [mx,mz]=frame.metric;
  const dx=(b[0]-a[0])*mx,dz=(b[1]-a[1])*mz,length=Math.hypot(dx,dz);
  if(length<3)return false;
  const tx=dx/length,tz=dz/length;
  if(plazas){
    const sample=(fraction,depth)=>frame.geographic([
      a[0]+(b[0]-a[0])*fraction+winding*tz*depth/mx,
      a[1]+(b[1]-a[1])*fraction-winding*tx*depth/mz,
    ]);
    if(pedestrianFrontageScore(plazas,sample,true)!==undefined)return true;
  }
  if(!roads)return false;
  const x=(a[0]+b[0])*mx*.5,z=(a[1]+b[1])*mz*.5;
  // Extend the candidate wall by the same five percent as the exact test.
  // The index already accounts for the sideways reach of the road.
  const halfX=.55*Math.abs(dx),halfZ=.55*Math.abs(dz);
  return roads(x-halfX,z-halfZ,x+halfX,z+halfZ,road=>{
    const ox=road.x-x,oz=road.z-z;
    if(Math.max(Math.abs(ox),Math.abs(oz))>30+Math.max(Math.abs(road.dx),Math.abs(road.dz)))return false;
    const along=Math.abs(road.dx*tx+road.dz*tz);
    if(along*along<.69*road.squared)return false;
    const t=clamp(-(ox*road.dx+oz*road.dz)/road.squared,0,1);
    const east=ox+t*road.dx,south=oz+t*road.dz;
    const outward=winding*(east*tz-south*tx);
    return outward>=1&&outward<=FRONTAGE_REACH&&Math.abs(east*tx+south*tz)<=length*.55;
  });
}

function buildingLayer(frame, footprints, waterFootprints, district = false, streets = null, plazas, houses, skyline=false, towersOnly=false) {
  const withFacades=district||!!streets||!!plazas||footprints.some(footprint=>
    (footprint.heightMeters??(footprint.levels??0)*3.3+.5)>=HIGH_RISE_MIN_HEIGHT_METERS);
  const buildings = layerBuilder('buildings',withFacades), seen = new Set(), deferredRoofs=[];
  const balconyCandidates=[],houseOpenings=[];
  const gradeFor=buildingGradeSampler(frame.gradeAt);
  const shopReference=footprints.find(footprint=>semoyShopPart(footprint.id)?.datum);
  const shopGrade=shopReference?.outer.map(p=>frame.sample(frame.toUV(...p))?.[1]);
  const shopDatum=shopGrade?.every(Number.isFinite)?Math.max(...shopGrade):undefined;
  let elevatedBuildings=0, roofReserve=0;
  // Resolve overlapping shells against the entire tile, before dropping
  // smaller neighbours from the distant preview.
  const volumes=sceneryVolumes(footprints,frame);
  const ordered = (towersOnly?volumes.filter(b=>(b.heightMeters??(b.levels??0)*3.3)>=15):[...volumes]).sort((a,b) => (b.heightMeters??0) - (a.heightMeters??0) || a.id.localeCompare(b.id));
  for (const footprint of ordered) {
    if (!buildings.room(32+roofReserve)) break;
    const rings = [footprint.outer,...footprint.holes].map(ring => ring.map(p=>frame.toUV(...p)));
    const pointCount = rings.reduce((count,ring)=>count+ring.length,0);
    if (seen.has(footprint.id) || pointCount > BUILDING_LIMITS.maxFootprintPoints || rings[0].length < 3 || !buildings.room(pointCount*9+roofReserve)) continue;
    const [west,north,east,south] = footprintBounds(rings[0]), owner = [(west+east)/2,(north+south)/2];
    if (!owner.every(value=>value>=0&&value<1)) continue;
    const width = (east-west)*frame.metric[0], depth = (south-north)*frame.metric[1];
    if (Math.min(width,depth) < BUILDING_LIMITS.minFootprintSpanMeters || Math.max(width,depth) > BUILDING_LIMITS.maxFootprintSpanMeters) continue;
    const geographicRings = rings.map(ring=>ring.map(frame.geographic));
    if (!district && !previewBuildingAllowed(footprint,geographicRings[0],geographicRings.slice(1),waterFootprints)) continue;
    const ground = rings.map(ring=>ring.map(uv=>frame.sample(uv)));
    const points = ground.flat();
    if (points.some(p=>!p)) continue;
    const heights = points.map(p=>p[1]), high = Math.max(...heights), low = Math.min(...heights);
    if (high-low > BUILDING_LIMITS.maxFoundationDropMeters) continue;
    const lift=footprint.minHeightMeters;
    const reference=gradeFor(footprint,high);
    const grade=lift===undefined?high:reference;
    if (Math.max(grade-low,high-grade)>BUILDING_LIMITS.maxFoundationDropMeters) continue;
    const baseY=grade+(lift??0);
    const soffit=lift===undefined?null:triangulate(rings).indices;
    if (soffit&&!buildings.room(pointCount*9+soffit.length+roofReserve)) continue;
    let style=buildingVisualStyle(footprint,frame.geographic(owner),ground,high,low,Math.min(width,depth),reference);
    if(semoyShopPart(footprint.id))style=semoyShopVolume({...style,id:footprint.id,baseY,outer:ground[0],
      holes:ground.slice(1),minHeightMeters:lift},frame.anchor,shopDatum);
    const top = baseY + style.height, wallColor = colorsOf(style.wallColor);
    const volume=lift===undefined?style:{...style,minHeightMeters:lift};
    const levels = facadeLevels(volume,style.height,style.groundFloorUse);
    const stepped=style.storeyStep&&buildings.room(7*pointCount+32+roofReserve)
      ? splitStoreyStep(ground[0],style.storeyStep) : null;
    const lowerHeight=stepped?style.storeyStep.height:style.height;
    const lowerTop=baseY+lowerHeight;
    const lowerLevels=stepped ? {...levels,rows:1} : levels;
    const windowed=['residential','commercial','mixed','office'].includes(style.use)
      || style.use==='unknown'&&style.kind==='residential'&&style.floors>=2;
    const highRise=withFacades&&(isHighRise(volume)||
      footprint.parentFeatureId!==undefined&&style.floors>=4&&windowed);
    const streetWindows=!!streets&&windowed;
    const plazaWindows=lift===undefined&&plazas&&plazaFrontageBuilding(style) ? plazas : undefined;
    const baySpacing=2.7*(levels.rows>1 ? neighborhoodBaySpacing(style.neighborhood) : 1);
    // The shader shares one quad for masonry windows, modern bays and shop fronts.
    const retail=lift===undefined&&style.groundFloorUse==='retail';
    const facadeType=district?1:style.wallMaterial==='glass'?(retail?6:5):retail?4:
      (style.kind==='residential'&&(style.floors<=3||(style.constructionYear??2000)<1948))?2:3;
    const hall=highHall(volume);
    const winding=hall||streetWindows||plazaWindows?Math.sign(rings[0].reduce((area,p,i)=>{
      const next=rings[0][(i+1)%rings[0].length];
      return area+p[0]*next[1]-next[0]*p[1];
    },0)):0;
    const mass={...volume,id:footprint.id,sourceKey:footprint.sourceKey,entryEdge:footprint.entryEdge,
      outer:ground[0],holes:ground.slice(1),baseY:baseY+.03,stationEntrances:footprint.stationEntrances};
    const house=stepped?undefined:houses?.get(footprint.id);
    const publicFaces=new Set();
    const planBalconies=!skyline&&canPlanBalconies(mass);
    // The foundations overlap the coarse terrain and the roof uses the same height authority as the detailed model.
    for (const [index, ring] of rings.entries()) for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length, a = ground[index][i], b = ground[index][j];
      const middle = lift===undefined?frame.sample(interpolate(ring[i],ring[j],.5)):null;
      const base = lift===undefined?Math.min(a[1],b[1],middle?.[1]??a[1])-.3:baseY;
      const bays=Math.max(1,Math.round(Math.hypot(b[0]-a[0],b[2]-a[2])/baySpacing));
      const streetFace=!(skyline&&highRise)&&index===0&&(streetWindows||plazaWindows)&&
        streetFacade(ring[i],ring[j],winding,streetWindows?streets:null,frame,plazaWindows);
      if(planBalconies&&streetFace)publicFaces.add(i);
      const windows=!house&&!style.windowlessShaft&&(district||index===0&&(highRise||streetFace));
      const bottom=(base-baseY)*lowerLevels.rows/lowerHeight;
      buildings.face([[a[0],base,a[2]],[b[0],base,b[2]],[b[0],lowerTop,b[2]],[a[0],lowerTop,a[2]]],
        [owner,owner,owner,owner],wallColor,false,windows?sceneryWindowGrid(bays,bottom,facadeType,lowerLevels,lowerHeight):undefined);
      if(hall&&!index&&i!==footprint.entryEdge&&!footprint.partyWallEdges?.includes(i)&&
          buildings.room(340+roofReserve+pointCount*9)){
        const dx=b[0]-a[0],dz=b[2]-a[2],length=Math.hypot(dx,dz);
        hallPanels(length,top-baseY,Math.max(a[1],b[1])-baseY,false,(vertices,tint)=>{
          const points=vertices.map(([x,y,d])=>[a[0]+(x*dx+winding*d*dz)/length,baseY+y,a[2]+(x*dz-winding*d*dx)/length]);
          buildings.face(winding<0?points.reverse():points,points.map(()=>owner),colorsOf(tint));
        });
      }
      const openings=house&&(index===0?house.walls:house.courtyards[index-1])[i];
      if(openings?.length)houseOpenings.push({a,b,baseY,top,owner,
        openings,winding:(index===0?1:-1)*Math.sign(ring.reduce((area,p,i)=>{
          const next=ring[(i+1)%ring.length];
          return area+p[0]*next[1]-next[0]*p[1];
        },0))});
    }
    if(stepped){
      const groundStep=splitStoreyStep(rings[0].map(([u,v])=>[u,0,v]),style.storeyStep);
      const upper=stepped.upper.ring, upperRings=[groundStep.upper.ring.map(([u,,v])=>[u,v])];
      const upperHeight=top-lowerTop,upperLevels={rows:levels.rows-1,first:levels.upper,upper:levels.upper};
      for(let i=0;i<upper.length;i++){
        const [a,b]=[upper[i],upper[(i+1)%upper.length]];
        const length=Math.hypot(b[0]-a[0],b[2]-a[2]);
        const bays=Math.max(1,Math.round(length/baySpacing));
        buildings.face([[a[0],lowerTop,a[2]],[b[0],lowerTop,b[2]],[b[0],top,b[2]],[a[0],top,a[2]]],
          [owner,owner,owner,owner],wallColor,false,windowed&&length>2.6 ?
            sceneryWindowGrid(bays,0,style.kind==='residential'?2:3,upperLevels,upperHeight) : undefined);
      }
      const lowerRings=[groundStep.lower.ring.map(([u,,v])=>[u,v])];
      const lower=lowerStoreyRoof(style,stepped.lower.ring);
      roofFaces(buildings,frame,lowerRings,[stepped.lower.ring],lowerTop,
        lower.roofStyle==='flat'?{...lower,roofColor:0x75716a}:lower,owner,roofReserve);
      const base=3*(upper.length-2);
      roofReserve+=base;
      deferredRoofs.push({rings:upperRings,ground:[upper],top,style,owner,base});
    }else if(style.roofFitted||profiledRoofStyles.includes(style.roofStyle)){
      const base=3*(pointCount+2*footprint.holes.length-2);
      roofReserve+=base;
      deferredRoofs.push({rings,ground,top,style,owner,base});
    }else roofFaces(buildings,frame,rings,ground,top,style,owner);
    if (soffit) {
      const underside=wallColor.map(channel=>channel*.62);
      for (let i=0;i<soffit.length;i+=3) {
        const face=soffit.slice(i,i+3).map(index=>[points[index][0],baseY,points[index][2]]);
        const [a,b,c]=face;
        const y=(b[2]-a[2])*(c[0]-a[0])-(b[0]-a[0])*(c[2]-a[2]);
        if (y>0) face.reverse();
        buildings.face(face,[owner,owner,owner],underside);
      }
      elevatedBuildings++;
    }
    if(planBalconies)balconyCandidates.push({building:mass,levels,publicFaces,owner,stepped});
    seen.add(footprint.id);
  }
  for(const {rings,ground,top,style,owner,base} of deferredRoofs){
    roofReserve-=base;
    roofFaces(buildings,frame,rings,ground,top,style,owner,roofReserve);
  }
  for(const {a,b,baseY,top,owner,openings,winding} of houseOpenings){
    const dx=b[0]-a[0],dz=b[2]-a[2],length=Math.hypot(dx,dz);
    if(length<.1)continue;
    const at=(d,h)=>[a[0]+(dx*d+winding*.021*dz)/length,baseY+h,a[2]+(dz*d-winding*.021*dx)/length];
    for(const {kind,left,right,bottom,top:head,guardTop} of openings){
      if(right>length+.05||baseY+head>top+.015)continue;
      const color=colorsOf(kind==='window'?0x566367:kind==='garage'?0x5d5e59:0x493d32);
      buildings.face([at(left,bottom),at(right,bottom),at(right,head),at(left,head)],[owner,owner,owner,owner],color);
      if(guardTop!==undefined){
        buildings.face([at(left,guardTop-.025),at(right,guardTop-.025),at(right,guardTop),at(left,guardTop)],
          [owner,owner,owner,owner],colorsOf(0x333632));
      }
    }
  }
  const balconyGroups=paintSceneryBalconies(buildings,frame,balconyCandidates,footprints);
  const layer=buildings.finish();
  return layer&&{...layer,elevatedBuildings,balconyGroups};
}

function coverClass(cover, [u,v]) {
  const x = Math.floor(u * cover.size), y = Math.floor(v * cover.size);
  return x < 0 || y < 0 || x >= cover.size || y >= cover.size ? 0 : cover.materialIds[(cover.size-1-y)*cover.size+x];
}

function treeLayer(frame, cover, landscape, mappedTrees, environment) {
  const trees=canopyPreview();
  const measured=landscape?.featuresAt(frame.id)??[];
  const place=(plant,uv)=>{
    if(uv.some(value=>value<0||value>=1)||cover&&coverClass(cover,uv)===LAND_SURFACE_IDS.WATER)return false;
    const position=frame.sample(uv);
    if(!position)return false;
    const tree=streetTreeShape(`mapped/tree/${plant.id}`,plant.variant??'street',1,plant);
    trees.add(uv,position,tree,true);
    return true;
  };
  const mappedPositions=[];
  for(const plant of mappedTrees){
    if(plant.kind!=='tree'||plant.variant==='scrub')continue;
    const uv=frame.toUV(...plant.coordinates[0]);
    if(place(plant,uv))mappedPositions.push(uv);
  }
  for(const plant of measured){
    if(plant.kind!=='tree')continue;
    const [u,v]=frame.toUV(...plant.coordinates[0]);
    const [mx,mz]=frame.metric;
    if(mappedPositions.some(([x,z])=>Math.hypot((u-x)*mx,(v-z)*mz)<1.8))continue;
    place(plant,[u,v]);
  }
  if (frame.id.level<16||!cover?.materialIds.includes(LAND_SURFACE_IDS.WOOD)) return trees.finish();
  const [west,north]=frame.geographic([0,0]),[east,south]=frame.geographic([1,1]);
  const [du,dv]=frame.metric.map(extent=>8/extent);
  const typed=environment?.fragments.filter(({shape:{attributes}})=>attributes.leafType==='mixed'||
    woodlandSpecies([attributes],'')==='conifer');
  const forests=typed?.length?{...environment,fragments:typed}:null;
  const exact=n=>fraction(Math.round(n*2**48),2**48);
  for (const {point,id,priority} of treePlotCandidates(west,north,east,south)) {
    const uv=frame.toUV(...point);
    if (coverClass(cover,uv)!==LAND_SURFACE_IDS.WOOD||!woodlandTreeAt(point,id,priority)||
        landscape?.vegetationObserved(...point)) continue;
    const [u,v]=uv;
    const depth=[[u-du,v],[u+du,v],[u,v-dv],[u,v+dv]]
      .filter(neighbour=>coverClass(cover,neighbour)===LAND_SURFACE_IDS.WOOD).length/4;
    const species=forests?woodlandSpecies(environmentAt(forests,{u:exact(point[0]),v:exact(point[1])}),id):'woodland';
    trees.add(uv,frame.sample(uv),streetTreeShape(id,species,depth));
  }
  return trees.finish();
}

// Build the initial skyline from the same stitched footprint owners, DEM and
// vertical datum as the later sectors. No parcel lookup, terrain jobs or new
// network reads. Full sectors replace these render-only layers atomically.
export function buildSkyline({tiles,relief,source,profile,revision,position}){
  const origin=projectMercator(position.longitudeRad,position.latitudeRad);
  const [mx,mz]=metricFactors(origin.v);
  const near=[];
  for(const tile of tiles){
    if(!tile.buildings?.length)continue;
    const size=2**tile.z;
    const dx=Math.abs((tile.x+.5)/size-origin.u);
    const dz=Math.abs((tile.y+.5)/size-origin.v);
    const distance=Math.hypot(Math.max(0,Math.min(dx,1-dx)-.5/size)*mx,Math.max(0,dz-.5/size)*mz);
    if(distance<=480)near.push({tile,distance});
  }
  const sectors=[];
  for(const {tile,distance} of near.sort((a,b)=>a.distance-b.distance).slice(0,9)){
    const id=cellId(tile.z,tile.x,tile.y),frame=sectorFrame(id,relief,source);
    if(!frame)continue;
    const streets=frontageSegments(frame,tile);
    const plazas=pedestrianAreaQuery(mappedPedestrianPlazas(tile.streetGround),frame.geographic([.5,.5])[0]);
    const layer=buildingLayer(frame,tile.buildings,profile?.footprints,false,streets,plazas,undefined,true,distance>=240);
    if(!layer)continue;
    const layers=[layer];
    // Carry measured sidewalks into the first frame where a street survey
    // is resident. Avoid projecting estimated roads over unevaluated water.
    if(distance<240&&cachedStreetSurvey(id)){
      const road=roadLayer(frame,tile,[],null,[],true);
      if(road)layers.push(road);
    }
    sectors.push({id,revision:'skyline/'+revision,skyline:true,anchor:frame.anchor,layers});
  }
  return sectors;
}

/** Bounded, render-only geometry reusing the vector mosaic and drawn DEM. */
export function buildSceneryPreview({ tiles = [], relief = [], source, revision, profile, landscape, bridgeProfiles = [] }) {
  const packets = [];
  for (const tile of tiles.slice(0,MAX_SECTORS)) {
    const id = cellId(tile.z,tile.x,tile.y), frame = sectorFrame(id,relief,source);
    if (!frame) continue;
    const environment = tile.environment && clipEnvironmentCell([tile.environment],id);
    const footprints = tile.buildings??[];
    const survey=landscape?.intersects(id)?landscape:null;
    const coverAreas = [...surveyedStoneBankCover(id),...(royaleAvignonStreet(id)?.coverAreas??[])];
    const cover = urbanGround(frame,environment ? buildLandCover(environment,id,coverAreas,
      [],profile?.footprints,undefined,survey?.surfaces,tile.streetGround) : null,footprints.filter(b=>b.minHeightMeters===undefined));
    const ground = cover&&groundCover(frame,cover);
    const streets=footprints.length ? frontageSegments(frame,tile) : null;
    const plazas=footprints.length ? pedestrianAreaQuery(mappedPedestrianPlazas(tile.streetGround),frame.geographic([.5,.5])[0]) : undefined;
    let houses;
    if(source&&tile.facadeContext&&footprints.some(b=>b.kind==='residential'||b.typology==='garage'))try{
      const sampler=new TerrainSampler(source,undefined,{allowUnresolvedDatumPreview:true});
      const terrain=buildTerrainCell(id,sampler,8);
      const {roadGraph,accessBarriers,footprints:contextFootprints}=tile.facadeContext;
      const {buildings}=buildBuildingPacket(terrain,contextFootprints,source,{
        roadGraph,accessBarriers,waterFootprints:profile?.footprints,parcels:catalogParcels(id),housePreview:true});
      houses=new Map(buildings.flatMap(building=>{
        const plan=planHouseFacades(building);
        return plan?[[building.id,plan]]:[];
      }));
    }catch{/* Coarse terrain can remain visible during a cache miss. */}
    const layers = [ground,roadLayer(frame,tile,bridgeProfiles,cover,loireQuaysInCell(source,id)),waterLayer(frame,profile,ground?.map),
      buildingLayer(frame,footprints,profile?.footprints,false,streets,plazas,houses),treeLayer(frame,cover,survey,tile.dressingFeatures??[],environment)].filter(Boolean);
    if (layers.length) packets.push({ id, revision: tile.sceneryRevision??revision, anchor: frame.anchor, layers });
  }
  return packets;
}

function districtRoadLayer(frame) {
  const road=layerBuilder('road');
  const {id,metric}=frame;
  const blocks=DISTRICT_GRID.extent*2**DISTRICT_GRID.sourceLevel/DISTRICT_GRID.step/2**id.level;
  const arterialEvery=DISTRICT_GRID.arterialStep/DISTRICT_GRID.step;
  for(const [extra,color,lift] of [[ROAD_SIDEWALK_WIDTH_METERS*2,[.28,.27,.25],.045],[0,[.061,.069,.077],.075]]){
    for(let offset=0;offset<=blocks;offset++)for(const axis of [0,1]){
      const coordinate=offset/blocks;
      const [a,b]=axis===0?[[coordinate,0],[coordinate,1]]:[[0,coordinate],[1,coordinate]];
      const arterial=(((axis===0?id.x:id.y)*blocks+offset)%arterialEvery)===0;
      const width=arterial?DEFAULT_ROAD_WIDTHS.PRIMARY:DEFAULT_ROAD_WIDTHS.STREET;
      const strip=ribbon(a,b,width+extra,metric);
      if(strip)drape(road,frame,strip,color,lift);
    }
  }
  return road.finish();
}

function districtTrees(frame,sampler) {
  const trees=canopyPreview();
  const {id}=frame;
  const subdivisions=4;
  for(let y=0;y<4;y++)for(let x=0;x<4;x++){
    const child=cellId(id.level+2,id.x*4+x,id.y*4+y);
    const terrain=buildTerrainCell(child,sampler,subdivisions);
    const buildings=buildBuildingPacket(terrain,syntheticBuildingFootprints(child));
    const transform=frameTransform(terrain.anchor,frame.anchor);
    for (const tree of districtStreetDressing(terrain,buildings).trees) {
      if (!tree.variant || tree.variant==='street') continue;
      const {longitudeRad,latitudeRad}=ecefToGeodetic(threeLocalToEcef(tree.position,terrain.anchor));
      const {u,v}=projectMercator(longitudeRad,latitudeRad);
      trees.add(frame.toUV(u,v),transformPoint(tree.position,transform),tree);
    }
  }
  return trees.finish();
}

/** Match the procedural district beyond the interactive grid at a bounded cost. */
export function buildDistrictScenery(id) {
  const source=syntheticElevation('district');
  const sampler=new TerrainSampler(source);
  const coarse=buildTerrainCell(id,sampler,8);
  const relief={...coarse,valid:new Uint8Array(coarse.positions.length/3).fill(1)};
  const frame=sectorFrame(id,[relief],source);
  const layers=[groundCover(frame,null,colorsOf(0x696d4c),-.015),districtRoadLayer(frame),
    buildingLayer(frame,syntheticBuildingFootprints(id),[],true),districtTrees(frame,sampler)].filter(Boolean);
  return {id,revision:'district-horizon-v2',anchor:frame.anchor,layers};
}

export function sceneryTransfer(packets) {
  return packets.flatMap(packet=>packet.layers.flatMap(layer=>layer.canopies?[layer.canopies.buffer]:[layer.positions.buffer,layer.normals.buffer,
    layer.uvs.buffer,layer.colors.buffer,layer.indices.buffer,...(layer.map?[layer.map.rgba.buffer]:[]),
    ...(layer.facades?[layer.facades.buffer]:[]),...(layer.quay?[layer.quay.buffer]:[])]));
}
