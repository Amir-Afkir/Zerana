import { isPublicMapboxToken } from '../site-token.mjs';

const FORWARD = 'https://api.mapbox.com/search/geocode/v6/forward';
const MAX_RESULTS = 5;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_MERCATOR_LATITUDE = Math.atan(Math.sinh(Math.PI)) * 180 / Math.PI;

export const ADDRESS_MAX_LENGTH = 256;

function coordinates(longitude,latitude) {
  if (!Number.isFinite(longitude) || Math.abs(longitude)>180 ||
      !Number.isFinite(latitude) || Math.abs(latitude)>MAX_MERCATOR_LATITUDE) return undefined;
  return {longitude,latitude};
}

function text(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,420) : '';
}

function closeArrival(points,location) {
  if (!Array.isArray(points)) return undefined;
  for (const point of points) {
    if (point?.name !== 'default') continue;
    const arrival = coordinates(point.longitude,point.latitude);
    if (!arrival) continue;
    const deltaLongitude = ((arrival.longitude-location.longitude+540)%360)-180;
    const east = deltaLongitude * Math.cos(location.latitude*Math.PI/180);
    if (111200*Math.hypot(east,arrival.latitude-location.latitude)<=35) return arrival;
  }
}

function unpack(payload) {
  if (payload?.type !== 'FeatureCollection' || !Array.isArray(payload.features)) throw new Error('ADDRESS_RESPONSE');
  const results = [], seen = new Set();
  for (const feature of payload.features) {
    const {geometry,properties} = feature ?? {};
    if (geometry?.type!=='Point' || !Array.isArray(geometry.coordinates)) continue;
    const location = coordinates(...geometry.coordinates.slice(0,2));
    if (!location) continue;
    const name = text(properties?.name_preferred) || text(properties?.name);
    const context = text(properties?.place_formatted);
    const label = text(properties?.full_address) || [name,context].filter(Boolean).join(', ');
    if (!label) continue;
    const key = `${label}/${location.longitude}/${location.latitude}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const arrival = closeArrival(properties?.coordinates?.routable_points,location);
    results.push({...location,label,...(arrival ? {arrival} : {})});
    if (results.length === MAX_RESULTS) break;
  }
  return results;
}

async function readJson(response,signal) {
  if (!response.body || Number(response.headers.get('content-length'))>MAX_RESPONSE_BYTES) throw new Error('ADDRESS_RESPONSE');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let body = '', bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const {value,done} = await reader.read();
      if (done) return JSON.parse(body+decoder.decode());
      bytes += value.byteLength;
      if (bytes>MAX_RESPONSE_BYTES) throw new Error('ADDRESS_RESPONSE');
      body += decoder.decode(value,{stream:true});
    }
  } catch (error) {
    void reader.cancel().catch(()=>{});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/** One temporary v6 request per submitted search. Returned coordinates and
 * labels are for use in the current Mapbox world session. */
export async function forwardGeocode(query,token,{signal,fetchImpl=globalThis.fetch,autocomplete=false}={}) {
  const q = typeof query === 'string' ? query.trim() : '';
  const words = q.match(/[\p{L}\p{N}\p{M}]+/gu)?.length ?? 0;
  if (!words || words>20 || q.length>ADDRESS_MAX_LENGTH || /[;\u0000-\u001f\u007f]/.test(q)) throw new Error('ADDRESS_QUERY');
  if (!isPublicMapboxToken(token)) throw new Error('PUBLIC_MAPBOX_TOKEN_REQUIRED');
  const timeout = AbortSignal.timeout(12000);
  const requestSignal = signal ? AbortSignal.any([signal,timeout]) : timeout;
  const url = new URL(FORWARD);
  url.search = new URLSearchParams({
    q, access_token:token.trim(), autocomplete:String(autocomplete), permanent:'false', language:'fr',
    types:'address,street,place,locality,district,postcode,neighborhood', limit:String(MAX_RESULTS),
  }).toString();
  let response;
  try {
    requestSignal.throwIfAborted();
    response = await fetchImpl(url,{signal:requestSignal,cache:'no-store',credentials:'omit',redirect:'error',
      referrerPolicy:'strict-origin-when-cross-origin',headers:{Accept:'application/geo+json, application/json'}});
    requestSignal.throwIfAborted();
  } catch {
    if (signal?.aborted) throw new DOMException('Recherche annulée','AbortError');
    throw new Error(timeout.aborted?'ADDRESS_TIMEOUT':'ADDRESS_NETWORK');
  }
  if (!response.ok) {
    if (response.status===401 || response.status===403) throw new Error('ADDRESS_AUTH');
    if (response.status===429) throw new Error('ADDRESS_RATE_LIMIT');
    if (response.status===422) throw new Error('ADDRESS_QUERY');
    throw new Error('ADDRESS_HTTP');
  }
  let results;
  try {
    results = unpack(await readJson(response,requestSignal));
    requestSignal.throwIfAborted();
  } catch {
    if (signal?.aborted) throw new DOMException('Recherche annulée','AbortError');
    throw new Error(timeout.aborted?'ADDRESS_TIMEOUT':'ADDRESS_RESPONSE');
  }
  return results;
}
