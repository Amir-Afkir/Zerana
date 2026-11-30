import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {featureCollection, regionalMercator, REGIONAL_LIMITS, REGIONAL_MANIFEST} from '../../demo/regional/contract.mjs';
import {RegionalSource} from '../../demo/regional/regional-source.mjs';
import {catalogLandCover, regionalBridgeHints} from '../../demo/regional/assembly.mjs';
import {buildLandCover, LAND_SURFACE_IDS as S} from '../../src/generation/environment/land-cover.ts';
import {prepareRegionalData} from '../../scripts/regional-data.mjs';

const baseUrl = 'https://test.example/regional';
const polygon = [[[-.0001, .0001], [.0001, .0001], [.0001, .0002], [-.0001, .0002], [-.0001, .0001]]];
const makeFeature = (type, coordinates, properties) => ({type: 'Feature', properties, geometry: {type, coordinates}});
const json = (dir, file, value) => writeFile(join(dir, file), JSON.stringify(value));
const packConfig = sources => ({revision: 'test-1', levels: [16], haloMeters: 0, sources});
const source = (id, collection, extra = {}) => ({
  id, collection, input: `${id}.geojson`, provider: 'Test data', observedAt: '2024-06-05', ...extra,
});

test('Semoy mapped public surfaces paint the parvis and preserve its smaller green islands', () => {
  const level=19, scale=2**level;
  const surfaceAt = (lon,lat) => {
    const [u,v]=regionalMercator([lon,lat]);
    const id={level,x:Math.floor(u*scale),y:Math.floor(v*scale)};
    const {coverAreas,attributions,pedestrianAreas}=catalogLandCover(id);
    assert.ok(pedestrianAreas?.length);
    assert.match(attributions[0],/openstreetmap\.org\/copyright/);
    const cover=buildLandCover({cellKey:'semoy',fragments:[]},id,coverAreas);
    const col=Math.floor((u*scale-id.x)*cover.size),row=Math.floor((v*scale-id.y)*cover.size);
    return cover.materialIds[(cover.size-1-row)*cover.size+col];
  };
  assert.equal(surfaceAt(1.949705,47.93213),S.CONCRETE);
  assert.equal(surfaceAt(1.94937,47.932064),S.ASPHALT);
  assert.equal(surfaceAt(1.949345,47.93224),S.GRASS);
  assert.deepEqual(catalogLandCover({level,x:0,y:0}),{coverAreas:[],attributions:[]});
});

async function temporary(testContext) {
  const dir = await mkdtemp(join(tmpdir(), 'zerana-regional-test-'));
  testContext.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

test('compiled exports keep provenance and full geometry across a boundary', async t => {
  const dir = await temporary(t), output = join(dir, 'pack');
  const buildings = source('ign', 'buildings', {
    idProperty: 'CLEABS', featureDateProperty: 'date_creation', buildingHeightReference: 'eave',
  });
  const cover = source('cover', 'landCover', {kindProperty: 'class_code', kindValues: {'44': 'WOOD'}});
  const trees = source('osm', 'trees'), hedges = source('hedges', 'hedges');
  const building = makeFeature('Polygon', polygon, {
    CLEABS: 'A/1', USAGE1: 'Résidentiel', HAUTEUR: 7.5, MAT_MURS: '46', MAT_TOITS: '02', date_creation: '2023-01-20T00:01:00Z',
  });
  const tree = makeFeature('Point', [.0002, .0001], {tags: {height: '7.5 m', diameter_crown: '6'}});
  const row = makeFeature('LineString', [[-.0001, .0001], [.0001, .0001]], {name: 'Alignement'});
  await Promise.all([
    json(dir, 'config.json', packConfig([buildings, cover, trees, hedges])),
    json(dir, buildings.input, featureCollection([building, structuredClone(building)])),
    json(dir, cover.input, featureCollection([
      makeFeature('Polygon', polygon, {class_code: 44}), makeFeature('Polygon', polygon, {classe: 'Bâtiment'}),
    ])),
    json(dir, trees.input, featureCollection([tree, row])),
    json(dir, hedges.input, featureCollection([row])),
  ]);
  const summary = await prepareRegionalData(join(dir, 'config.json'), output);
  assert.deepEqual({features: summary.features, skipped: summary.skipped, cells: summary.cells}, {features: 5, skipped: 1, cells: 2});
  const requests = [];
  const client = new RegionalSource({baseUrl, fetchImpl: async url => {
    requests.push(url.href);
    const body = await readFile(join(output, url.pathname.replace('/regional/', '')));
    return new Response(body);
  }});
  const parentWest = {level: 16, x: 32767, y: 32767};
  const [west, east] = await Promise.all([
    client.load({...parentWest, level: 19, x: 32767 * 8, y: 32767 * 8}),
    client.load({...parentWest, x: 32768}),
  ]);
  assert.equal(requests.filter(url => url.endsWith('/manifest.json')).length, 1);
  assert.deepEqual(west.cell, parentWest);
  assert.deepEqual(west.buildings, east.buildings);
  const feature = west.buildings.features[0];
  assert.equal(feature.id, 'ign/A%2F1');
  assert.deepEqual(feature.geometry.coordinates, polygon);
  assert.deepEqual(feature.properties._zerana, {
    sourceId: 'ign', sourceKey: 'A/1', provider: 'Test data', observedAt: '2023-01-20',
  });
  assert.equal(feature.properties.use, 'Résidentiel');
  assert.equal(feature.properties.height, 7.5);
  assert.equal(feature.properties.height_reference, 'eave');
  assert.equal(feature.properties.facade_material, '46');
  assert.equal(feature.properties.roof_material, '02');
  assert.equal(west.landCover.features[0].properties.kind, 'WOOD');
  assert.equal(east.hedges.features[0].properties.kind, 'hedge');
  assert.equal(west.trees.features[0].properties.kind, 'tree_row');
  assert.equal(east.trees.features.find(f => f.properties.kind === 'tree').properties.radiusMeters, 3);
  assert.equal(await client.load({...parentWest, x: 100}), null);
  assert.equal(await client.load(parentWest), west);
  assert.equal(requests.length, 3);
  assert.ok(client.accountedBytes > west.decodedBytes + east.decodedBytes);
  client.clear();
  assert.equal(client.accountedBytes, 0);
});

test('compiled regional cover preserves explicit surfaces from OSM tags and custom classifications', async t => {
  const dir = await temporary(t), output = join(dir, 'pack');
  const osm = source('osm', 'landCover', {idProperty: 'id'});
  const survey = source('survey', 'landCover', {kindProperty: 'cover_code', kindValues: {'4': 'Béton'}});
  const tagged = (id, surface, properties = {}) => makeFeature('Polygon', polygon, {id, tags: {surface}, ...properties});
  await Promise.all([
    json(dir, 'config.json', packConfig([osm, survey])),
    json(dir, osm.input, featureCollection([
      tagged('place', 'paving_stones', {kind: 'WOOD'}), tagged('road', 'asphalt'), tagged('path', 'compacted'),
      tagged('court', 'ground'), tagged('beach', 'sand'), tagged('park', 'paved', {kind: 'GRASS'}),
      tagged('unknown', 'paved', {kind: 'parking'}),
    ])),
    json(dir, survey.input, featureCollection([makeFeature('Polygon', polygon, {cover_code: 4})])),
  ]);
  const summary = await prepareRegionalData(join(dir, 'config.json'), output);
  assert.equal(summary.skipped, 1);
  const pack = JSON.parse(await readFile(join(output, '16/32767/32767.json'), 'utf8'));
  const covers = Object.fromEntries(pack.landCover.features.map(({properties}) => [properties.id ?? properties._zerana.sourceId, properties.kind]));
  assert.deepEqual(covers, {place: 'PAVERS', road: 'ASPHALT', path: 'GRAVEL', court: 'DIRT', beach: 'SAND', park: 'GRASS', survey: 'CONCRETE'});
});

test('regional bridge descriptions keep complete traces and provenance, and old packs remain usable', async t => {
  const dir = await temporary(t), output = join(dir, 'pack');
  const osm = source('osm-bridges', 'bridges', {idProperty: 'id', attribution:'© OpenStreetMap contributors'});
  const axis = [[-.0001, .0001], [.0001, .0001]];
  await Promise.all([
    json(dir, 'config.json', packConfig([osm])),
    json(dir, osm.input, featureCollection([
      makeFeature('LineString', axis, {id: 'known', tags: {bridge:'movable', 'bridge:movable':'lift'}}),
      makeFeature('LineString', axis, {id: 'unknown', tags: {bridge:'yes'}}),
    ])),
  ]);
  const summary = await prepareRegionalData(join(dir, 'config.json'), output);
  assert.equal(summary.features, 1);
  assert.equal(summary.skipped, 1);
  const cells = {west:{level:16,x:32767,y:32767},east:{level:16,x:32768,y:32767}};
  const client = new RegionalSource({baseUrl, fetchImpl: async url => {
    const body = await readFile(join(output, url.pathname.replace('/regional/', '')));
    return new Response(body);
  }});
  const [west,east] = await Promise.all([client.load(cells.west),client.load(cells.east)]);
  const hints = regionalBridgeHints(west);
  assert.deepEqual(hints, [{key:'osm-bridges/known',style:'lift',paths:[axis.map(regionalMercator)]}]);
  assert.deepEqual(regionalBridgeHints(east),hints);
  assert.equal(west.sources[0].attribution,'© OpenStreetMap contributors');

  const pack = JSON.parse(await readFile(join(output, '16/32767/32767.json'), 'utf8'));
  pack.bridges.features[0].properties.kind = 'arbitrary-style';
  const read = () => new RegionalSource({baseUrl, fetchImpl: url => Response.json(url.pathname.endsWith('/manifest.json') ?
    {schema:REGIONAL_MANIFEST,revision:'test-1',levels:[16],cells:['16/32767/32767']} : pack)});
  await assert.rejects(read().load(cells.west), /REGIONAL_FEATURE/);
  delete pack.bridges;
  pack.sources[0].collection = 'buildings';
  assert.deepEqual(regionalBridgeHints(await read().load(cells.west)), []);
});

test('compiler refuses conflicting source identities and leaves no pack on failure', async t => {
  const dir = await temporary(t), entry = source('trees', 'trees', {idProperty: 'cleabs'});
  await json(dir, 'config.json', packConfig([entry]));
  await json(dir, entry.input, featureCollection([
    makeFeature('Point', [1, 2], {cleabs: '42'}), makeFeature('Point', [1, 3], {cleabs: '42'}),
  ]));
  await assert.rejects(prepareRegionalData(join(dir, 'config.json'), join(dir, 'pack')), /REGIONAL_CONFLICTING_FEATURE_ID/);
  assert.deepEqual((await readdir(dir)).sort(), ['config.json', 'trees.geojson']);
});

test('regional loads share work across callers and keep the other caller when one cancels', async () => {
  const first = new AbortController();
  let requested = 0;
  const {promise: wait, resolve: allowFetch} = Promise.withResolvers();
  const {promise: starting, resolve: started} = Promise.withResolvers();
  const client = new RegionalSource({baseUrl, fetchImpl: async (_, {signal}) => {
    requested++;
    started();
    await wait;
    signal.throwIfAborted();
    return Response.json({schema: REGIONAL_MANIFEST, revision: 'test-1', levels: [16], cells: ['16/0/0']});
  }});
  const id = {level: 16, x: 1, y: 1};
  const cancelled = assert.rejects(client.load(id, first.signal), {name: 'AbortError'});
  const stillWaiting = client.load(id);
  await starting;
  first.abort();
  allowFetch();
  await cancelled;
  assert.equal(await stillWaiting, null);
  assert.equal(requested, 1);
});

test('disabled mode makes no network calls and invalid or oversized assets stay uncached', async () => {
  const id = {level: 16, x: 0, y: 0};
  const client = new RegionalSource({fetchImpl: () => assert.fail('disabled source made a network request')});
  assert.equal(await client.load(id), null);
  let corrupt = true, cellAttempts = 0;
  const invalid = new RegionalSource({baseUrl, fetchImpl: url => {
    if (url.pathname.endsWith('manifest.json')) {
      return Response.json({schema: REGIONAL_MANIFEST, revision: 'test-1', levels: [16], cells: ['16/0/0']});
    }
    cellAttempts++;
    if (corrupt) return Response.json({revision: 'stale'});
    return new Response(new Uint8Array(REGIONAL_LIMITS.cellBytes + 1));
  }});
  await assert.rejects(invalid.load(id), /REGIONAL_CELL/);
  corrupt = false;
  await assert.rejects(invalid.load(id), /REGIONAL_RESPONSE_BUDGET/);
  assert.equal(cellAttempts, 2);
});

test('an unavailable deployment cools down before trying the same asset again', async () => {
  let attempts = 0;
  const client = new RegionalSource({baseUrl, fetchImpl: () => {
    attempts++;
    return new Response(null, {status: 503});
  }});
  const cell = {level: 16, x: 0, y: 0};
  await assert.rejects(client.load(cell), /REGIONAL_HTTP_503/);
  await assert.rejects(client.load(cell), /REGIONAL_HTTP_503/);
  assert.equal(attempts, 1);
  client.clear();
  await assert.rejects(client.load(cell), /REGIONAL_HTTP_503/);
  assert.equal(attempts, 2);
});
