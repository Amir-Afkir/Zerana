export const REGIONAL_MANIFEST = 'zerana-regional-manifest-v1';
export const REGIONAL_CELL = 'zerana-regional-cell-v1';
export const REGIONAL_COLLECTIONS = ['buildings', 'landCover', 'trees', 'hedges', 'bridges', 'parcels'];
export const REGIONAL_LIMITS = Object.freeze({
  manifestBytes: 256 * 1024,
  cellBytes: 2 * 1024 * 1024,
  decodedCellBytes: 16 * 1024 * 1024,
  featuresPerCell: 2500,
  pointsPerFeature: 12000,
  bridgePointsPerFeature: 256,
  cells: 10000,
  sources: 32,
  maxLevel: 24,
});

const geometries = {
  buildings: ['Polygon', 'MultiPolygon'],
  parcels: ['Polygon', 'MultiPolygon'],
  landCover: ['Polygon', 'MultiPolygon'],
  trees: ['Point', 'LineString', 'MultiLineString'],
  hedges: ['LineString', 'MultiLineString'],
  bridges: ['LineString', 'MultiLineString'],
};
const roles = {
  landCover: ['WOOD', 'SCRUB', 'GRASS', 'CROPS', 'ROCK', 'SAND', 'ICE', 'ASPHALT', 'CONCRETE', 'PAVERS', 'GRAVEL', 'DIRT'],
  trees: ['tree', 'tree_row'], hedges: ['hedge'],
  bridges: ['beam', 'arch', 'cable-stayed', 'suspension', 'viaduct', 'lift', 'bascule'],
};
const maxLatitude = 180 / Math.PI * Math.atan(Math.sinh(Math.PI));
export const featureCollection = features => ({type: 'FeatureCollection', features});
export const regionalBridgeStyle = value => roles.bridges.includes(value) ? value : undefined;
export const objectValue = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value) && value !== '.' && value !== '..';
export const cellKey = ({level, x, y}) => `${level}/${x}/${y}`;
export const validCell = ({level, x, y}) => Number.isInteger(level) && level >= 0 && level <= REGIONAL_LIMITS.maxLevel &&
  Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < 2 ** level && y < 2 ** level;

export function observedDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function validProvider(source) {
  return objectValue(source) && identifier(source.sourceId) &&
    typeof source.provider === 'string' && source.provider.length > 0 && source.provider.length <= 160 &&
    typeof source.attribution === 'string' && source.attribution.length > 0 && source.attribution.length <= 512 &&
    observedDate(source.observedAt) && REGIONAL_COLLECTIONS.includes(source.collection);
}

export function regionalMercator([lon, lat]) {
  const phi = lat * Math.PI / 180;
  return [(lon + 180) / 360, Math.max(0, Math.min(1, (1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2))];
}

export function scanRegionalGeometry(geometry, collection) {
  if (!geometries[collection]?.includes(geometry?.type)) throw new Error('REGIONAL_GEOMETRY_TYPE');
  const {type, coordinates} = geometry;
  let points = 0;
  const maxPoints = collection === 'bridges' ? REGIONAL_LIMITS.bridgePointsPerFeature : REGIONAL_LIMITS.pointsPerFeature;
  const read = (path, minLength, closed = false) => {
    if (!Array.isArray(path) || path.length < minLength) throw new Error('REGIONAL_GEOMETRY_PATH');
    const bounds = [Infinity, Infinity, -Infinity, -Infinity];
    let previous;
    for (const position of path) {
      if (!Array.isArray(position) || position.length < 2 || position.length > 3 || !position.every(Number.isFinite) ||
          Math.abs(position[0]) > 180 || Math.abs(position[1]) > maxLatitude) throw new Error('REGIONAL_COORDINATE');
      if (++points > maxPoints) throw new Error('REGIONAL_GEOMETRY_BUDGET');
      if (previous && Math.abs(position[0] - previous[0]) > 180) throw new Error('REGIONAL_SPLIT_ANTIMERIDIAN');
      bounds[0] = Math.min(bounds[0], position[0]); bounds[1] = Math.min(bounds[1], position[1]);
      bounds[2] = Math.max(bounds[2], position[0]); bounds[3] = Math.max(bounds[3], position[1]);
      previous = position;
    }
    if (closed && (path[0][0] !== previous[0] || path[0][1] !== previous[1])) throw new Error('REGIONAL_OPEN_RING');
    return bounds;
  };
  const polygon = rings => {
    if (!Array.isArray(rings) || !rings.length) throw new Error('REGIONAL_GEOMETRY_POLYGON');
    const [outer, ...holes] = rings;
    const bounds = read(outer, 4, true);
    for (const hole of holes) {
      const [west, south, east, north] = read(hole, 4, true);
      if (west < bounds[0] || south < bounds[1] || east > bounds[2] || north > bounds[3]) throw new Error('REGIONAL_GEOMETRY_HOLE');
    }
    return bounds;
  };
  if (type === 'Point') return {bounds: [read([coordinates], 1)], points};
  if (type === 'LineString') return {bounds: [read(coordinates, 2)], points};
  if (type === 'Polygon') return {bounds: [polygon(coordinates)], points};
  if (!Array.isArray(coordinates) || !coordinates.length) throw new Error('REGIONAL_GEOMETRY_MULTI');
  const bounds = coordinates.map(part => type === 'MultiPolygon' ? polygon(part) : read(part, 2));
  return {bounds, points};
}

export function validateRegionalFeature(feature, collection, sources) {
  const properties = feature?.properties, origin = properties?._zerana;
  const source = sources.get(origin?.sourceId);
  if (feature?.type !== 'Feature' || typeof feature.id !== 'string' || feature.id.length > 512 ||
      !objectValue(properties) || !source || source.collection !== collection || source.provider !== origin.provider ||
      typeof origin.sourceKey !== 'string' || !origin.sourceKey || !observedDate(origin.observedAt) ||
      feature.id !== `${origin.sourceId}/${encodeURIComponent(origin.sourceKey)}` ||
      (roles[collection] && !roles[collection].includes(properties.kind))) throw new Error('REGIONAL_FEATURE');
  if (collection === 'trees' && (properties.kind === 'tree') !== (feature.geometry?.type === 'Point')) throw new Error('REGIONAL_TREE_GEOMETRY');
  return scanRegionalGeometry(feature.geometry, collection).points;
}

export function estimateRegionalBytes(wireBytes, points, features, sources) {
  return 4 * wireBytes + 64 * points + 384 * features + 512 * sources + 1024;
}
