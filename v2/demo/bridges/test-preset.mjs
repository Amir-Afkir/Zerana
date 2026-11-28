import { geodeticToEcef } from '../../src/geo/ecef.ts';
import { geodeticRadians } from '../../src/geo/geodetic.ts';
import { projectMercator, unprojectMercator } from '../../src/geo/mercator.ts';
import { ecefToThreeLocal } from '../../src/geo/three-frame.ts';
import { meters } from '../../src/geo/units.ts';
import { prepareBridgeMeshes } from '../../src/generation/bridges/mesh.ts';
import { buildBridgeProfiles } from '../../src/generation/bridges/profiles.ts';
import { metricFactors } from '../../src/generation/hydro/conditioned-elevation.ts';
import { box, fraction } from '../../src/generation/roads/exact.ts';
import { buildRoadGraph } from '../../src/generation/roads/kernel.ts';
import { buildRoadSurface } from '../../src/generation/roads/surface.ts';
import { rectangle } from '../../src/generation/water/geometry.ts';
import { buildWaterSurface } from '../../src/generation/water/surface.ts';
import { TriangleIndex } from '../../src/physics/geometry.ts';
import { normalizeMapboxRoad } from '../../src/providers/vectors/mapbox-roads.ts';

export const BRIDGE_PRESET_LEVEL = 19;
export const BRIDGE_PRESET_SUBDIVISIONS = 32;
const n = 2 ** BRIDGE_PRESET_LEVEL;
const centerU = (n / 2 + 4.5) / n, centerV = (n / 2 - 3.5) / n;
const [metresU, metresV] = metricFactors(centerV);
const waterLevel = -1.25;
const bankHeight = 2.2;
const sourceZoom = 16;
const sourceScale = 2 ** sourceZoom;
const sourceX = Math.floor(centerU * sourceScale), sourceY = Math.floor(centerV * sourceScale);
const extent = 8192;
const sourceTile = `${sourceZoom}/${sourceX}/${sourceY}`;

export const BRIDGE_PRESETS = Object.freeze({
  beam: { title: 'Pont à poutres', style: 'beam', span: 82 },
  overpass: { title: 'Passage routier supérieur', style: 'beam', span: 96, dry: true },
  footbridge: { title: 'Passerelle piétonne', style: 'beam', span: 72, use: 'footway' },
  railway: { title: 'Pont ferroviaire', style: 'beam', span: 104, use: 'railway' },
  arch: { title: 'Pont en arc', style: 'arch', span: 106 },
  'cable-stayed': { title: 'Pont à haubans', style: 'cable-stayed', span: 134 },
  suspension: { title: 'Pont suspendu', style: 'suspension', span: 152 },
  viaduct: { title: 'Viaduc', style: 'viaduct', span: 172 },
  lift: { title: 'Pont levant', style: 'lift', span: 92 },
  bascule: { title: 'Pont basculant', style: 'bascule', span: 82 },
});

const mercator = (x, south) => [centerU + x / metresU, centerV + south / metresV];
function coordinate(x, south, height = 0) {
  const [u, v] = mercator(x, south);
  const {longitudeRad, latitudeRad} = unprojectMercator({u, v});
  return geodeticRadians(longitudeRad, latitudeRad, meters(height));
}
function tilePoint([x, south]) {
  const [u, v] = mercator(x, south);
  return [Math.round(extent * (u * sourceScale - sourceX)), Math.round(extent * (v * sourceScale - sourceY))];
}
function fixtureFeature(line, use, structure = 'none', style) {
  const [sourceClass, type] = use === 'railway' ? ['major_rail', 'rail'] : use === 'footway' ? ['path', 'footway'] : ['primary', 'primary'];
  const attributes = normalizeMapboxRoad({class: sourceClass, type, structure, layer: structure === 'bridge' ? 1 : 0,
    oneway: false, surface: 'paved', ...(style === 'lift' || style === 'bascule' ? {'bridge:movable': style} :
      style === 'viaduct' ? {bridge: style} : style ? {'bridge:structure': style} : {})});
  return {attributes, lines: [line.map(tilePoint)]};
}

function canalRegion(halfWidth) {
  const [west, north] = mercator(-119, -halfWidth), [east, south] = mercator(119, halfWidth);
  const scale = 2 ** 46;
  const exact = value => fraction(Math.round(value * scale), scale);
  const bounds = {west: exact(west), north: exact(north), east: exact(east), south: exact(south)};
  const polygon = rectangle(bounds);
  return {key: sourceTile, z: sourceZoom, x: sourceX, y: sourceY, levels: new Float64Array(17 * 17).fill(waterLevel),
    basinLevels: new Map(), sourceTiles: [sourceTile], verticalReference: 'ELLIPSOIDAL_WGS84', heightAuthority: 'estimated-not-hydraulically-qualified',
    geometry: {sourceKey: sourceTile, core: box(sourceZoom, sourceX, sourceY), z: sourceZoom, x: sourceX, y: sourceY,
      primitives: [{key: 'bridge-preset-canal', kind: 'area', basinKey: null, bounds, polygon}], basins: [], deferredWaterways: 0}};
}

export function bridgeTestPreset(type, open) {
  const preset = Object.hasOwn(BRIDGE_PRESETS, type) ? BRIDGE_PRESETS[type] : BRIDGE_PRESETS.beam;
  const {span, dry, use, style} = preset;
  const half = span / 2, canalHalf = span * .32;
  const source = Object.freeze({id: `synthetic-bridge-${type}-v1`, verticalReference: 'ELLIPSOIDAL_WGS84', provenance: 'synthetic',
    heightAt(position) {
      if (dry) return meters(0);
      const south = (projectMercator(position.longitudeRad, position.latitudeRad).v - centerV) * metresV;
      const slope = Math.max(0, Math.min(1, (Math.abs(south) - canalHalf + 3) / 7));
      return meters(-5.8 + (bankHeight + 5.8) * slope * slope * (3 - 2 * slope));
    }});
  const graph = buildRoadGraph([{z: sourceZoom, x: sourceX, y: sourceY, extent, providerId: 'zerana-preset', version: '1',
    digest: '0'.repeat(64), features: [
      fixtureFeature([[0, -111], [0, -half]], use), fixtureFeature([[0, -half], [0, half]], use, 'bridge', style),
      fixtureFeature([[0, half], [0, 111]], use),
      ...(dry ? [fixtureFeature([[-109, 0], [109, 0]], 'road')] : []),
    ]}]);
  const water = {revision: 'bridge-preset', verticalReference: source.verticalReference, authority: 'estimated-not-hydraulically-qualified',
    footprints: dry ? [] : [{key: 'bridge-preset-canal', kind: 'FLOWING_WATER', level: waterLevel,
      core: [sourceX / sourceScale, sourceY / sourceScale, (sourceX + 1) / sourceScale, (sourceY + 1) / sourceScale],
      rings: [[mercator(-119, -canalHalf), mercator(119, -canalHalf), mercator(119, canalHalf), mercator(-119, canalHalf)]]}],
    levelAt: () => waterLevel};
  const profiles = buildBridgeProfiles(graph, source, water);
  if (profiles.length !== 1) throw new Error('BRIDGE_PRESET_PROFILE');
  const isOpen = open && ['lift', 'bascule'].includes(style);
  const model = isOpen ? {...profiles[0], openFraction: 1} : profiles[0];
  const region = dry ? null : canalRegion(canalHalf + 2);
  return {
    title: preset.title, span, isOpen, source, center: coordinate(0, 0), position: coordinate(use === 'footway' ? .28 : .60, Math.min(106, half + 18)),
    makeBundle(packet) {
      const bridge = prepareBridgeMeshes(packet, [model]);
      const roadSurface = bridge.appendTo(buildRoadSurface(graph, packet, undefined, undefined, bridge.contacts));
      const streetIndex = roadSurface.walkableIndices.length ? new TriangleIndex(roadSurface.positions, roadSurface.walkableIndices) : null;
      return {packet, roadSurface, streetIndex, water: region ? buildWaterSurface(region, packet) : null,
        texture: null, evidence: [], attributions: []};
    },
  };
}

export function frameBridgePreview(view, frame, preset) {
  const [x, y, z] = ecefToThreeLocal(geodeticToEcef(preset.center), frame);
  const scale = Math.max(preset.span, preset.span / view.camera.aspect);
  view.camera.up.set(0, 1, 0);
  view.camera.position.set(x + scale * .97, y + scale * .53, z + scale * .63);
  view.controls.target.set(x, y + 3, z);
  view.controls.update();
}
