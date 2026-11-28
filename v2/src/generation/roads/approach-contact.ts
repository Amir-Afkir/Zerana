import { cross2, intersectConvex, signedArea } from './convex.js';
import type { ConvexPolygon, Point2 } from './convex.js';

export type HeightTriangle = readonly [HeightVertex, HeightVertex, HeightVertex];
type HeightVertex = readonly [x: number, y: number, upMeters: number];

/** Emitted upper face of an open roadway, with normalized Web Mercator coordinates unwrapped
 * relative to the cell and altitude in the terrain cell's local frame. */
export type RoadApproachTriangle = HeightTriangle;

const MAX_CONTACT_GAP_METERS = .08;
export const MAX_GROUND_ABOVE_ROAD_METERS = .12;

function heightAt([a, b, c]: HeightTriangle, area: number, point: Point2): number {
  const origin: Point2 = [a[0], a[1]];
  const bWeight = cross2(origin, point, [c[0], c[1]]) / area;
  const cWeight = cross2(origin, [b[0], b[1]], point) / area;
  return a[2] + (b[2] - a[2]) * bWeight + (c[2] - a[2]) * cWeight;
}

function clipByHeight(polygon: ConvexPolygon, distance: (point: Point2) => number): ConvexPolygon {
  const result: Point2[] = [];
  let previous = polygon[polygon.length - 1]!;
  let previousDistance = distance(previous);
  for (const point of polygon) {
    const currentDistance = distance(point);
    if ((previousDistance < 0 && currentDistance > 0) || (previousDistance > 0 && currentDistance < 0)) {
      const ratio = previousDistance / (previousDistance - currentDistance);
      result.push([
        previous[0] + (point[0] - previous[0]) * ratio,
        previous[1] + (point[1] - previous[1]) * ratio,
      ]);
    }
    if (currentDistance >= 0) result.push(point);
    previous = point;
    previousDistance = currentDistance;
  }
  return result;
}

/** Reserve the open road footprint where it reaches the ground. Lower roads
 * under an elevated top keep their own surface. */
export function approachContactFootprint(ground: HeightTriangle, approach: HeightTriangle): ConvexPolygon {
  const groundPolygon = ground.map(([x, y]): Point2 => [x, y]);
  const approachPolygon = approach.map(([x, y]): Point2 => [x, y]);
  const approachArea = 2 * signedArea(approachPolygon);
  if (Math.abs(approachArea) <= 1e-18) return [];
  if (approachArea < 0) approachPolygon.reverse();
  const intersection = intersectConvex(groundPolygon, approachPolygon);
  if (!intersection.length) return [];
  const groundArea = 2 * signedArea(groundPolygon);
  const gap = (point: Point2) => heightAt(approach, approachArea, point) - heightAt(ground, groundArea, point);
  const belowUpperLimit = clipByHeight(intersection, p => MAX_CONTACT_GAP_METERS - gap(p));
  if (!belowUpperLimit.length) return [];
  const contact = clipByHeight(belowUpperLimit, p => MAX_GROUND_ABOVE_ROAD_METERS + gap(p));
  return signedArea(contact) > 1e-18 ? contact : [];
}
