import { BUILDING_LIMITS } from '../../src/generation/buildings/model.ts';

const groups = [
  ['residential', 'house', 'house detached bungalow cabin hut houseboat farm maison pavillon'],
  ['residential', 'terraced', 'terrace terraced semi_detached'],
  ['residential', 'apartment', 'apartments apartment dormitory immeuble'],
  ['residential', undefined, 'residential residentiel habitation'],
  ['commercial', 'shop', 'retail supermarket kiosk market mall shop store restaurant cafe bakery commerce'],
  ['commercial', 'office', 'office bureau bureaux'],
  ['commercial', 'hotel', 'hotel motel hostel'],
  ['commercial', undefined, 'commercial commercial_et_services commercial_ou_services commercial_ou_de_services services'],
  ['industrial', 'warehouse', 'warehouse hangar storage_tank depot entrepot'],
  ['industrial', 'workshop', 'factory manufacture manufacturing workshop atelier usine'],
  ['industrial', undefined, 'industrial industriel'],
  ['religious', 'place-of-worship', 'cathedral temple chapel church mosque synagogue shrine place_of_worship eglise lieu_de_culte'],
  ['religious', undefined, 'religious religieux'],
  ['education', 'institutional', 'school university college kindergarten library ecole enseignement'],
  ['healthcare', 'institutional', 'hospital clinic dentist doctors pharmacy health healthcare sante hopital'],
  ['civic', 'institutional', 'government courthouse townhall town_hall public civic fire_station police police_station post_office mairie administratif'],
  ['transport', 'station', 'transport transportation train_station bus_station airport_terminal ferry_terminal gare'],
  ['transport', 'garage', 'parking garage garages carport'],
  ['recreation', 'recreation-hall', 'stadium sports_hall gym swimming_pool theatre cinema clubhouse community_centre grandstand pavilion leisure sportif sportif_ou_de_loisirs'],
  ['agricultural', 'farm-building', 'barn farm_auxiliary stable greenhouse grange agricole agricultural'],
  ['cultural', 'institutional', 'museum gallery attraction zoo aquarium landmark ruins musee culturel'],
  ['utility', 'shed', 'shed boathouse storage roof construction bunker garbage_shed transformer_tower water_tower conservatory bridge service annexe'],
  ['mixed', undefined, 'mixed mixed_use mixte'],
];

const types = new Map(groups.flatMap(([use, typology, keys]) =>
  keys.split(' ').map(key => [key, { use, typology }])));
const typologies = new Set(groups.map(([, typology]) => typology).filter(Boolean));
const siteLabels = new Set(['townhall','town_hall','courthouse','fire_station','police_station','library','school','university',
  'college','kindergarten','hospital','place_of_worship','church','mosque','synagogue','cathedral','museum',
  'train_station','airport_terminal','stadium','sports_hall']);
const kindFromUse = {
  residential: 'residential', commercial: 'commercial', industrial: 'industrial', agricultural: 'industrial',
  religious: 'civic', education: 'civic', healthcare: 'civic', civic: 'civic', transport: 'civic',
  recreation: 'civic', cultural: 'civic',
};
const groundFloors = new Map([
  ['retail','retail'], ['shop','retail'], ['commerce','retail'], ['commercial','retail'], ['restaurant','retail'],
  ['cafe','retail'], ['fast_food','retail'], ['pub','retail'], ['bar','retail'], ['bakery','retail'],
  ['office','office'], ['bureau','office'], ['residential','residential'], ['residentiel','residential'],
  ['lobby','lobby'], ['hall','lobby'], ['loading','loading'], ['industrial','loading'], ['public','public'],
  ['education','public'], ['healthcare','public'], ['service','service'], ['utility','service'], ['unknown','unknown'],
]);
const roofs = new Map([
  ['gable','gable'], ['gabled','gable'], ['hip','hip'], ['hipped','hip'], ['flat','flat'],
  ['terrace','terrace'], ['terrasse','terrace'], ['skillion','shed'], ['shed','shed'], ['lean_to','shed'],
  ['pyramidal','pyramid'], ['pyramid','pyramid'], ['mansard','mansard'], ['mansarde','mansard'],
  ['half_hipped','half-hip'], ['half_hip','half-hip'], ['gambrel','gambrel'], ['saltbox','saltbox'],
  ['butterfly','butterfly'], ['sawtooth','sawtooth'], ['round','barrel'], ['barrel','barrel'],
]);
const wallMaterials = new Map([
  ['stone','stone'], ['pierre','stone'], ['plaster','plaster'], ['stucco','plaster'], ['render','plaster'],
  ['enduit','plaster'], ['brick','brick'], ['brique','brick'], ['concrete','concrete'], ['beton','concrete'],
  ['wood','wood'], ['timber','wood'], ['bois','wood'], ['metal','metal'], ['steel','metal'], ['zinc','metal'],
  ['sheet_metal','metal'], ['glass','glass'], ['verre','glass'],
]);
const roofMaterials = new Map([
  ['tile','tile'], ['tiles','tile'], ['roof_tiles','tile'], ['tuile','tile'], ['tuiles','tile'],
  ['slate','slate'], ['ardoise','slate'], ['ardoises','slate'], ['metal','metal'], ['steel','metal'],
  ['sheet_metal','metal'], ['zinc','metal'], ['concrete','concrete'], ['beton','concrete'],
  ['gravel','gravel'], ['gravier','gravel'], ['bitumen','gravel'],
]);
const wallMaterialCodes = {1:'stone',2:'stone',3:'concrete',4:'brick',5:'concrete',6:'wood'};
const roofMaterialCodes = {1:'tile',2:'slate',3:'metal',4:'concrete'};
const compass = 'n nne ne ene e ese se sse s ssw sw wsw w wnw nw nnw'.split(' ');

function key(value) {
  if (typeof value !== 'string' || value.length > 128) return '';
  return value.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[ -]+/g,'_');
}

const venues = new Map([
  ...['townhall','town_hall','city_hall','hotel_de_ville','mairie'].map(k => [k,'town-hall']),
  ...['hospital','hopital','centre_hospitalier'].map(k => [k,'hospital']),
]);
const retailLabels = new Map([
  ['restaurant','dining'],['fast_food','dining'],['bar','cafe'],['cafe','cafe'],
  ['bakery','bakery'],['pastry','bakery'],['supermarket','grocer'],['convenience','grocer'],
  ['butcher','grocer'],['grocery','grocer'],['greengrocer','grocer'],['hairdresser','salon'],
  ['clothes','apparel'],['florist','flowers'],['bookshop','books'],['books','books'],
]);

export function buildingSite(type) {
  const label = key(type), venue = venues.get(label);
  if (venue) return { use:venue === 'hospital' ? 'healthcare' : 'civic', venue };
  if(label==='kiosk')return {groundFloorUse:'retail',kiosk:true};
  const storefrontCategory=retailLabels.get(label);
  if (storefrontCategory) return { groundFloorUse:'retail', storefrontCategory };
  if (siteLabels.has(label)) return { use:types.get(label).use };
}

function firstMatch(table, ...values) {
  for (const value of values) {
    const result = table.get(key(value));
    if (result !== undefined) return result;
  }
}

function number(value, min, max) {
  const parsed = typeof value === 'string' ? value.trim().match(/^([0-9]+(?:[.,][0-9]+)?)\s*(m|ft|°)?$/i) : null;
  const n = typeof value === 'number' ? value : parsed ? Number(parsed[1].replace(',','.')) : NaN;
  const measured = parsed?.[2]?.toLowerCase() === 'ft' ? n * 0.3048 : n;
  return Number.isFinite(measured) && measured >= min && measured <= max ? measured : null;
}

function direction(value) {
  const cardinal = compass.indexOf(key(value));
  if (cardinal >= 0) return cardinal * 22.5;
  const degrees = number(value,0,360);
  return degrees === null ? undefined : degrees % 360;
}

// BD TOPO inherits the two-character Cerema dmatgm and dmatto codes.
function codedMaterial(raw, codes) {
  const code = Number.isInteger(raw) ? String(raw) : key(raw);
  if (code === 'tl') return 'metal';
  if (!/^[0-9]{1,2}$/.test(code)) return undefined;
  return Array.from(code).map(value => codes[value]).find(Boolean);
}

/** Streets, OSM and prepared sources use the same field resolution. A historic
 * building type and the activity it houses can describe different things. */
export function normalizeBuildingProperties(properties = {}) {
  const physicalValues = [properties.typology, properties.building, properties.type, properties.nature];
  const parkingDeck = key(properties.parking)==='multi_storey' &&
    (key(properties.amenity)==='parking'||key(properties.building)==='parking');
  const typology = physicalValues.map(key).map(value => {
    const canonical = value.replace(/_/g,'-');
    return typologies.has(canonical) ? canonical : types.get(value)?.typology;
  }).find(Boolean) ?? (parkingDeck?'garage':'unknown');
  const church=typology==='place-of-worship'&&physicalValues.some(value=>['church','chapel','cathedral','eglise'].includes(key(value)));
  const explicitUse = firstMatch(types,properties.use,properties['building:use'],properties.usage_1);
  const shop = key(properties.shop);
  const mappedRetail = firstMatch(groundFloors,properties.amenity) === 'retail' ||
    Boolean(shop && !['no','vacant','closed'].includes(shop));
  const taggedUse = firstMatch(types,mappedRetail ? undefined : properties.amenity,
    properties.type,properties.building,properties.class,properties.subtype,properties.typology) ??
    (mappedRetail ? types.get('retail') : undefined);
  const venue = firstMatch(venues,properties.amenity,properties.healthcare,properties.type,properties.building,properties.use);
  const venueUse = venue === 'town-hall' ? 'civic' : venue === 'hospital' ? 'healthcare' : undefined;
  const use = explicitUse?.use ?? venueUse ?? taggedUse?.use ?? 'unknown';
  const kind = kindFromUse[use] ?? kindFromUse[taggedUse?.use] ?? 'residential';
  const groundFloorUse = firstMatch(groundFloors,properties.ground_floor_use,
    properties['building:ground_floor:use'],properties['building:use:ground'],properties['ground_floor:use']) ??
    (mappedRetail ? 'retail' : undefined);
  const storefrontCategory=groundFloorUse==='retail' || groundFloorUse===undefined&&typology==='shop'
    ? firstMatch(retailLabels,properties.shop,properties.amenity,properties.building,properties.type) : undefined;
  const facadeMaterial = properties.facade_material ?? properties.materiaux_des_murs ?? properties.MAT_MURS;
  const roofCover = properties.roof_material ?? properties.materiaux_de_la_toiture ?? properties.MAT_TOITS;
  const wallMaterial = firstMatch(wallMaterials,facadeMaterial,properties.wall_material,properties['building:material']) ??
    codedMaterial(facadeMaterial,wallMaterialCodes);
  const roofMaterial = firstMatch(roofMaterials,roofCover,properties['roof:material']) ?? codedMaterial(roofCover,roofMaterialCodes);
  const roofHint = firstMatch(roofs,properties.roof_shape,properties['roof:shape']);
  const roofHeightMeters = number(properties.roof_height ?? properties['roof:height'],0,30);
  const angle = properties.roof_angle ?? properties['roof:angle'];
  const roofPitchDegrees = typeof angle === 'number' || typeof angle === 'string' && /^\d+(?:[.,]\d+)?\s*°?$/.test(angle.trim())
    ? number(angle,1,85) : null;
  const roofOrientation = key(properties.roof_orientation ?? properties['roof:orientation']);
  const roofDirectionDegrees = direction(properties.roof_direction ?? properties['roof:direction']);
  const heightMeters = number(properties.height ?? properties.height_meters,1.8,BUILDING_LIMITS.maxBuildingHeightMeters);
  const minHeightMeters = number(properties.min_height ?? properties['building:min_height'],0,BUILDING_LIMITS.maxBuildingHeightMeters);
  const parkingLevels = parkingDeck && typology==='garage' ? properties['parking:levels'] : undefined;
  const levelValue = number(properties.levels ?? properties.num_floors ?? properties['building:levels'] ??
    parkingLevels,1,BUILDING_LIMITS.maxStoreys);
  return {
    ...(/^[A-Z]{2}$/.test(properties.iso_3166_1 ?? '') ? { countryCode:properties.iso_3166_1 } : {}),
    ...(/^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(properties.iso_3166_2 ?? '') ? { regionCode:properties.iso_3166_2 } : {}),
    kind, typology, use, heightMeters, levels: levelValue === null ? null : Math.round(levelValue),
    ...(church ? {church:true} : {}),
    ...(minHeightMeters ? {minHeightMeters} : {}),
    ...(venue && use === venueUse ? {venue} : {}),
    ...(groundFloorUse === undefined ? {} : {groundFloorUse}),
    ...(storefrontCategory === undefined ? {} : {storefrontCategory}),
    ...(wallMaterial === undefined ? {} : {wallMaterial}),
    ...(roofMaterial === undefined ? {} : {roofMaterial}),
    ...(roofHint === undefined ? {} : {roofHint}),
    ...(roofHeightMeters === null ? {} : {roofHeightMeters}),
    ...(roofPitchDegrees === null ? {} : {roofPitchDegrees}),
    ...(['along','across'].includes(roofOrientation) ? {roofOrientation} : {}),
    ...(roofDirectionDegrees === undefined ? {} : {roofDirectionDegrees}),
    ...(properties.height_reference === 'eave' ? {heightReference:'eave'} : {}),
  };
}
