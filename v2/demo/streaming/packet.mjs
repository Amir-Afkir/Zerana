import { streetPackKey, STREET_SURVEY_VERSION } from '../regional/streets/survey.mjs';
import { HYDRO_VERSION } from '../../src/generation/hydro/conditioned-elevation.ts';
import { validateHydroCohort } from '../hydro/cohort.mjs';
import { waterPacketBytes } from '../../src/generation/water/surface.ts';
import { WATER_VERSION } from '../../src/generation/water/model.ts';
import { environmentPacketBytes } from '../../src/generation/environment/debug-packet.ts';
import { LAND_COVER_SIZE, LAND_COVER_TEXEL, LAND_COVER_VERSION, LAND_SURFACE_IDS } from '../../src/generation/environment/land-cover.ts';
import { SPORT_COURTS } from '../../src/generation/environment/sport-court.ts';
import { PARKING_PAINT } from '../../src/generation/environment/parking-layout.ts';
import { validateRoadSurface, roadSurfaceBytes } from '../../src/generation/roads/surface.ts';
import { ROAD_STYLE_VERSION } from '../../src/generation/roads/surface-style.ts';
import { canonicalReadSet } from '../../src/generation/roads/snapshot-readset.ts';
import { REAL_ENGINEERING_VERSION } from '../../src/generation/roads/real-engineering.ts';
import { streamCellKey, STREAM_LIMITS } from '../../src/streaming/selection.ts';
import { buildingPacketBytes, validateBuildingPacket } from '../../src/generation/buildings/model.ts';
import { streetDressingPacketBytes,validateStreetDressingPacket } from '../../src/generation/dressing/street-greenery.ts';
import { inManhattan, MANHATTAN_STREET_REVISION } from '../../src/generation/dressing/manhattan.ts';
import { colliderArrays } from '../../src/physics/geometry.ts';

const MAX_LAND_SURFACE_ID=Math.max(...Object.values(LAND_SURFACE_IDS));

export function packetCacheKey(job) {
  // Every change of formula/format/source/LOD creates a separate namespace.
  const version=job.source==='mapbox'&&job.streetDetails?'stream-packet-v5-street':'stream-packet-v3-bvh';
  const scale=2**job.id.level;
  const survey=job.source==='mapbox'&&job.hydro&&streetPackKey(job.id)?STREET_SURVEY_VERSION+'/':'';
  const regional=job.source==='mapbox'&&inManhattan((job.id.x+.5)/scale,(job.id.y+.5)/scale) ? MANHATTAN_STREET_REVISION+'/' : '';
  return `${version}/WGS84-ECEF/terrain-v1/${job.source}/${job.profile}/` +
    `${job.source === 'mapbox' ? 'unresolved-preview' : 'ellipsoidal'}/${job.hydro?`${HYDRO_VERSION}/${WATER_VERSION}/${LAND_COVER_VERSION}/${ROAD_STYLE_VERSION}/`:''}${job.engineering?'real-engineering-v1/':''}${regional}${survey}${streamCellKey(job.id)}/N${job.subdivisions}`;
}
export function packetBytes(bundle) {
  const p = bundle.packet;
  return p.positions.byteLength + p.normals.byteLength + p.uvs.byteLength + p.indices.byteLength +
    p.heightsMeters.byteLength + (bundle.texture?.rgba.byteLength || 0) + (bundle.landCover?.rgba.byteLength || 0) +
    (bundle.landCover?.materialIds?.byteLength || 0) +
    (bundle.landCover?.parkingPaint?.byteLength || 0) +
    (bundle.landCover?.sportCourts ? bundle.landCover.sportCourts.mask.byteLength+bundle.landCover.sportCourts.layouts.byteLength : 0) +
    (bundle.roadSurface ? roadSurfaceBytes(bundle.roadSurface) : 0) +
    (bundle.water ? waterPacketBytes(bundle.water) : 0) +
    (bundle.environment ? environmentPacketBytes(bundle.environment) : 0) +
    (bundle.buildings ? buildingPacketBytes(bundle.buildings) : 0) +
    (bundle.dressing ? streetDressingPacketBytes(bundle.dressing) : 0) +
    (bundle.rawHeightsMeters?.byteLength || 0) +
    (p.waterPhotograph ? 128+p.waterPhotograph.segments.length*96 : 0) +
    (bundle.hydro ? JSON.stringify(bundle.hydro).length*2+4096 : 0) +
    (bundle.engineering ? JSON.stringify(bundle.engineering).length*2+4096 : 0) +
    (bundle.collider ? colliderArrays(bundle.collider).reduce((n,a)=>n+a.byteLength,0) : 0) +
    (bundle.streetCollider ? colliderArrays(bundle.streetCollider).reduce((n,a)=>n+a.byteLength,0) : 0) +
    p.sampleKeys.reduce((n,k) => n + 48 + k.length * 2, 0) + 8192;
}
export function validatePacket(bundle, job) {
  const p = bundle?.packet, n = job.subdivisions, count = (n + 1) ** 2;
  const cut = job.hydro===true && p?.wallStart!==undefined;
  const vertexCount=p?.positions?.length/3;
  if (!p || streamCellKey(p.id) !== streamCellKey(job.id) || p.subdivisions !== n ||
      !(p.positions instanceof Float32Array) || !Number.isInteger(vertexCount) ||
      (cut?vertexCount<count||vertexCount>=65536:vertexCount!==count) ||
      !(p.normals instanceof Float32Array) || p.normals.length !== vertexCount * 3 ||
      !(p.uvs instanceof Float32Array) || p.uvs.length !== vertexCount * 2 ||
      !(p.indices instanceof Uint16Array) ||
      (cut?!Number.isInteger(p.wallStart)||p.wallStart%3||p.wallStart<=0||p.wallStart>p.indices.length||
        p.indices.length%3||p.indices.length>22000:p.indices.length!==n*n*6||p.wallStart!==undefined) ||
      !(p.heightsMeters instanceof Float64Array) || p.heightsMeters.length !== count ||
      !Array.isArray(p.sampleKeys) || p.sampleKeys.length !== count ||
      p.sampleKeys.some(k => typeof k !== 'string' || k.length > 100) ||
      p.indices.some(i => i >= vertexCount) || ![p.positions,p.normals,p.uvs,p.heightsMeters].every(a => a.every(Number.isFinite)))
    throw new Error('INVALID_STREAM_PACKET');
  if(p.shoreMaterial!==undefined&&(!cut||p.wallStart===(p.retainingStart??p.indices.length)||p.shoreMaterial!=='earth'))
    throw new Error('HYDRO_SHORE_MATERIAL_CONTRACT');
  if(p.retainingStart!==undefined&&(!cut||!Number.isInteger(p.retainingStart)||p.retainingStart%3||
      p.retainingStart<p.wallStart||p.retainingStart>=p.indices.length))throw new Error('STREAM_RETAINING_CONTRACT');
  if(p.waterPhotograph){
    const {meters,segments}=p.waterPhotograph;
    if(job.hydro!==true||!Array.isArray(meters)||meters.length!==2||meters.some(v=>!Number.isFinite(v)||v<=0)||
      !Array.isArray(segments)||segments.length>12||segments.some(s=>!Array.isArray(s)||s.length!==5||!s.every(Number.isFinite)||s[4]<=0))
      throw new Error('HYDRO_PHOTOGRAPH_CONTRACT');
  }
  if (job.source === 'synthetic' && (p.sourceId !== `synthetic-${job.profile}-v1` ||
      p.altitudeAuthority !== 'ellipsoidal' || p.verticalReference !== 'ELLIPSOIDAL_WGS84')) throw new Error('INVALID_STREAM_AUTHORITY');
  if (job.source === 'mapbox' && (job.allowPreview !== true || p.altitudeAuthority !== 'preview-only' ||
      p.verticalReference !== 'UNRESOLVED_DATUM_PREVIEW' || !p.sourceId.startsWith('mapbox.terrain-rgb/'))) throw new Error('INVALID_STREAM_AUTHORITY');
  if(job.hydro===true){
    if(job.source!=='mapbox')throw new Error('HYDRO_COHORT_CONTRACT');
    validateHydroCohort(bundle);
  }
  if(job.engineering===true){
    const e=bundle.engineering;
    if(job.source!=='mapbox'||!e||e.version!==REAL_ENGINEERING_VERSION||e.qualifiedForDriving!==false||
      e.boundaryMode!=='fixed-raw-collar'||!Array.isArray(e.regions)||e.regions.length<1||e.regions.length>4||
      !Number.isFinite(e.maxDeltaMeters)||e.maxDeltaMeters<0||e.maxDeltaMeters>3+1e-9||
      !Number.isSafeInteger(e.modifiedSamples)||e.modifiedSamples<0||
      (!job.hydro&&!p.sourceId.startsWith(`mapbox.terrain-rgb/${REAL_ENGINEERING_VERSION}/`)))throw new Error('ROAD_ENGINEERING_PACKET_CONTRACT');
    const reads=canonicalReadSet(e.readSet);
    if(job.hydro&&JSON.stringify(reads)!==JSON.stringify(canonicalReadSet(bundle.hydro.readSet.map(row=>({...row,layer:row.layer==='vector'?'road':row.layer})))))
      throw new Error('ROAD_ENGINEERING_COHORT_READSET');
    if(!job.hydro)validateRoadSurface(bundle.roadSurface,p);
  } else if(bundle.engineering||(!job.hydro&&bundle.roadSurface))throw new Error('ROAD_ENGINEERING_UNEXPECTED_PACKET');
  if(!job.hydro&&(bundle.hydro||bundle.water||bundle.environment||bundle.rawHeightsMeters))throw new Error('HYDRO_UNEXPECTED_PACKET');
  if (bundle.texture) {
    const t = bundle.texture;
    if (!(t.rgba instanceof Uint8Array) || !Number.isInteger(t.width) || t.width < 2 || t.width > 512 ||
      t.rgba.length !== t.width ** 2 * 4 || !Number.isFinite(t.uvScale) || !Number.isFinite(t.uvOffset) ||
      t.cellKey !== `${p.id.level}/${p.id.x}/${p.id.y}`) throw new Error('INVALID_STREAM_TEXTURE');
  }
  if (bundle.landCover) {
    const cover=bundle.landCover;
    if(job.source!=='mapbox'||cover.cellKey!==streamCellKey(p.id)||cover.size!==LAND_COVER_SIZE||
      !(cover.rgba instanceof Uint8Array)||cover.rgba.length!==LAND_COVER_SIZE**2*4||
      (cover.materialIds!==undefined&&(!(cover.materialIds instanceof Uint8Array)||
        cover.materialIds.length!==LAND_COVER_SIZE**2||cover.materialIds.some(value=>value>MAX_LAND_SURFACE_ID)))||
      cover.rgba.some((value,index)=>index%4===3&&value!==LAND_COVER_TEXEL.opaque&&
        (!cover.materialIds||value>LAND_COVER_TEXEL.sampleMask||(value&LAND_COVER_TEXEL.surfaceMask)>MAX_LAND_SURFACE_ID)))
      throw new Error('INVALID_STREAM_LAND_COVER');
    if (cover.sportCourts) {
      const {mask,layouts}=cover.sportCourts, stride=SPORT_COURTS.valuesPerCourt;
      const courts=layouts?.length/stride;
      if(!cover.materialIds || !(mask instanceof Uint8Array) || mask.length!==LAND_COVER_SIZE**2 ||
        !(layouts instanceof Float32Array) || !Number.isInteger(courts) || courts<1 || courts>SPORT_COURTS.maxPerCell ||
        mask.some(index=>index>courts) || layouts.some(value=>!Number.isFinite(value)))
        throw new Error('INVALID_STREAM_SPORT_COURT');
      for (let i=0;i<layouts.length;i+=stride) {
        const [kind,scale,stroke]=layouts.subarray(i+8,i+11);
        if(!Number.isInteger(kind)||kind<1||kind>4||scale<=0||scale>1||stroke<=0||stroke>.12||
          layouts[i+3]<=0||layouts[i+7]<=0)throw new Error('INVALID_STREAM_SPORT_COURT');
      }
    }
    if (cover.parkingPaint!==undefined) {
      const paint=cover.parkingPaint, stride=PARKING_PAINT.valuesPerRow;
      if(!cover.materialIds||!(paint instanceof Float32Array)||!paint.length||paint.length%stride||
        paint.length>stride*PARKING_PAINT.maxRowsPerCell||paint.some(value=>!Number.isFinite(value)))
        throw new Error('INVALID_STREAM_PARKING_PAINT');
      for(let i=0;i<paint.length;i+=stride){
        const bays=paint[i+3]/PARKING_PAINT.bayWidth;
        if(!Number.isInteger(bays)||bays<PARKING_PAINT.minBays||bays>PARKING_PAINT.maxBaysPerRow||
          Math.abs(paint[i+7]-PARKING_PAINT.bayDepth)>.001)throw new Error('INVALID_STREAM_PARKING_PAINT');
      }
    }
  }
  if(bundle.buildings){
    if(!job.visuals||(!job.hydro&&!job.engineering))throw new Error('UNEXPECTED_BUILDING_PACKET');
    validateBuildingPacket(bundle.buildings,p);
  }
  if(bundle.dressing){
    if(!job.visuals||!job.hydro)throw new Error('DRESSING_UNEXPECTED_PACKET');
    validateStreetDressingPacket(bundle.dressing,p);
  }
  if(Boolean(bundle.roadSurface?.walkableIndices?.length)!==Boolean(bundle.streetCollider))
    throw new Error('ROAD_STREET_COLLIDER_CONTRACT');
  if (packetBytes(bundle) > STREAM_LIMITS.reservedCellBytes) throw new Error('STREAM_PACKET_BUDGET');
  return bundle;
}
export function transferBuffers(bundle) {
  const p = bundle.packet;
  return [p.positions.buffer,p.normals.buffer,p.uvs.buffer,p.indices.buffer,p.heightsMeters.buffer,
    ...(bundle.texture ? [bundle.texture.rgba.buffer] : []),
    ...(bundle.landCover ? [bundle.landCover.rgba.buffer] : []),
    ...(bundle.landCover?.materialIds ? [bundle.landCover.materialIds.buffer] : []),
    ...(bundle.landCover?.parkingPaint ? [bundle.landCover.parkingPaint.buffer] : []),
    ...(bundle.landCover?.sportCourts ? [bundle.landCover.sportCourts.mask.buffer,bundle.landCover.sportCourts.layouts.buffer] : []),
    ...(bundle.roadSurface ? [bundle.roadSurface.positions.buffer,bundle.roadSurface.normals.buffer,bundle.roadSurface.colors.buffer,bundle.roadSurface.uvs.buffer,bundle.roadSurface.paintCoordinates.buffer,bundle.roadSurface.indices.buffer] : []),
    ...(bundle.roadSurface?.walkableIndices?[bundle.roadSurface.walkableIndices.buffer]:[]),
    ...(bundle.water ? [bundle.water.positions.buffer,bundle.water.normals.buffer,bundle.water.uvs.buffer,bundle.water.indices.buffer,
      bundle.water.shoreInfluence.buffer,bundle.water.flowAxis.buffer,...(bundle.water.flowCurrent?[bundle.water.flowCurrent.buffer]:[]),
      ...(bundle.water.opticalFlow?[bundle.water.opticalFlow.buffer]:[])] : []),
    ...(bundle.environment ? [bundle.environment.positions.buffer,bundle.environment.colors.buffer] : []),
    ...(bundle.rawHeightsMeters ? [bundle.rawHeightsMeters.buffer] : []),
    ...(bundle.collider ? colliderArrays(bundle.collider).map(a=>a.buffer) : []),
    ...(bundle.streetCollider ? colliderArrays(bundle.streetCollider).map(a=>a.buffer) : [])];
}
export async function packetDigest(bundle) {
  const p = bundle.packet;
  const header = new TextEncoder().encode(JSON.stringify({ id:p.id, source:p.sourceId,
    vertical:p.verticalReference, authority:p.altitudeAuthority, anchor:p.anchor,
    engineering:bundle.engineering||null,hydro:bundle.hydro||null,buildings:bundle.buildings||null,dressing:bundle.dressing||null,
    bridges:bundle.roadSurface?.bridges??null,
    subdivisions:p.subdivisions, keys:p.sampleKeys, bounds:p.bounds, wallStart:p.wallStart, retainingStart:p.retainingStart, shoreMaterial:p.shoreMaterial, waterPhotograph:p.waterPhotograph,
    texture:bundle.texture ? {width:bundle.texture.width,cellKey:bundle.texture.cellKey,
      uvScale:bundle.texture.uvScale,uvOffset:bundle.texture.uvOffset} : null,
    landCover:bundle.landCover ? {size:bundle.landCover.size,cellKey:bundle.landCover.cellKey} : null }));
  const bytes = await new Blob([header,...transferBuffers(bundle)]).arrayBuffer();
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2,'0')).join('');
}
