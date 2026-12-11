import { regionalMercator } from '../../contract.mjs';
import { metricAt } from '../../../../src/generation/roads/footprint.ts';
import { projectMercator } from '../../../../src/geo/mercator.ts';

// IGN LiDAR HD MNS, Lambert-93. Median of the five central samples across
// the deck. Approach stations extend the surveyed abutments onto dry ground.
const NORTH = [1.904226, 47.898034];
const SOUTH = [1.904500, 47.894878];
const [u, v] = regionalMercator(NORTH);
const [endU, endV] = regionalMercator(SOUTH);
const [mx, my] = metricAt([u, (v + endV) / 2]);
const length = Math.hypot((endU - u) * mx, (endV - v) * my);
const heights = [
  101.60, 101.73, 101.90, 102.05, 102.20, 102.37, 102.52, 102.67,
  102.81, 102.95, 103.13, 103.26, 103.17, 103.05, 102.93, 102.78,
  102.60, 102.41, 102.21, 102.02, 101.85, 101.66,
];

export const georgeVDeck = {
  key: 'loire-bridge/george-v',
  widthMeters: 15.20,
  roadwayWidthMeters: 10.50,
  thicknessMeters: .88,
  structuralStyle: 'viaduct',
  spanStartMeters: 15,
  spanEndMeters: 339.88,
  // Historic widths taper symmetrically away from the central opening.
  masonryVault: {
    openingsMeters: [29.88, 30.53, 31.18, 31.83, 32.48, 31.83, 31.18, 30.53, 29.88],
    springingDepthMeters: 9.0,
    crownDepthMeters: 2.4,
    foundationDepthMeters: 18,
  },
  railOffsetsMeters: [-.60, 2.25],
  stations: [...heights.map((height, index) => {
    const distanceMeters = index * 16;
    const t = distanceMeters / length;
    return {u: u + (endU - u) * t, v: v + (endV - v) * t, heightMeters: height, distanceMeters};
  }), {u: endU, v: endV, heightMeters: 101.41, distanceMeters: length}],
};

// Mapbox locates the roadway on the east side of the shared deck.
export const georgeVRoadEnds = [
  regionalMercator([1.9042826, 47.8979002]),
  regionalMercator([1.9045307, 47.8950210]),
];

const [roadNorth,roadSouth]=georgeVRoadEnds;
const roadEast=(roadSouth[0]-roadNorth[0])*mx,roadDown=(roadSouth[1]-roadNorth[1])*my;
const roadLength=Math.hypot(roadEast,roadDown),southbound=Math.atan2(roadEast,-roadDown);

export function georgeVApproachHeading(position,heading){
  const {u,v}=projectMercator(position.longitudeRad,position.latitudeRad);
  const east=(u-roadNorth[0])*mx,south=(v-roadNorth[1])*my;
  const across=(east*roadDown-south*roadEast)/roadLength;
  if(Math.abs(across)>15)return undefined;
  const along=(east*roadEast+south*roadDown)/roadLength;
  // Keep the first band ready along the last stretch of either approach.
  if(Math.abs(along)<=70&&Math.cos(heading-southbound)>=Math.SQRT1_2)return southbound;
  const northbound=southbound-Math.PI;
  if(Math.abs(along-roadLength)<=70&&Math.cos(heading-northbound)>=Math.SQRT1_2)return northbound;
}
