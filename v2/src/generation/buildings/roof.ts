import type { BuildingVertex, RoofOrientation } from './model.js';

export interface PitchedRoofFrame {
  readonly points: readonly [BuildingVertex, BuildingVertex, BuildingVertex, BuildingVertex];
  readonly ridgeLength: number;
  readonly span: number;
}

export function roofDownhill(directionDegrees: number): readonly [number, number] {
  const angle = directionDegrees * Math.PI / 180;
  return [Math.sin(angle), -Math.cos(angle)];
}

/** Select a ridge along one of the edge pairs of a roughly rectangular plan. */
export function pitchedRoofFrame(
  ring: readonly BuildingVertex[], orientation?: RoofOrientation, directionDegrees?: number,
): PitchedRoofFrame | null {
  if (ring.length !== 4) return null;
  const signedArea = ring.reduce((sum, [x,,z], index) => {
    const next = ring[(index + 1) % 4]!;
    return sum + x * next[2] - z * next[0];
  }, 0);
  const points = signedArea > 0 ? ring : [...ring].reverse();
  const edges = points.map(([x,,z], index) => {
    const next = points[(index + 1) % 4]!;
    const dx = next[0] - x, dz = next[2] - z, length = Math.hypot(dx, dz);
    return { x: dx / length, z: dz / length, length };
  });
  if (edges.some((edge,i) => {
    const next = edges[(i + 1) % 4]!;
    return edge.length < 0.5 || edge.x * next.z - edge.z * next.x < 0.8;
  })) return null;

  const lengths = [(edges[0]!.length + edges[2]!.length) / 2, (edges[1]!.length + edges[3]!.length) / 2] as const;
  const along = Math.abs(lengths[0] - lengths[1]) >= 0.01
    ? Number(lengths[0] < lengths[1]) : Number(Math.abs(edges[0]!.x) < Math.abs(edges[1]!.x));
  let axis = orientation === 'across' ? 1 - along : along;
  if (directionDegrees !== undefined) {
    const [x,z] = roofDownhill(directionDegrees);
    const acrossSlope = edges.slice(0,2).map(edge => Math.abs(edge.x * z - edge.z * x));
    if (Math.abs(acrossSlope[0]! - acrossSlope[1]!) > 1e-8) axis = Number(acrossSlope[0]! < acrossSlope[1]!);
  }
  return {
    points: [points[axis]!,points[(axis + 1) % 4]!,points[(axis + 2) % 4]!,points[(axis + 3) % 4]!],
    ridgeLength: lengths[axis]!, span: lengths[1 - axis]!,
  };
}
